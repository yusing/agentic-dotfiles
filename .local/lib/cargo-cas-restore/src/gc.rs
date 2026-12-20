use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::fs_ops::{allocated_bytes, nlink_count, FileLock};
use crate::manifest::Manifest;
use crate::wrapper::{cas_object_path, default_cas_dir};

const DEFAULT_MAX_SIZE_BYTES: u64 = 20 * 1024 * 1024 * 1024; // 20 GiB
const DEFAULT_GRACE_SECS: u64 = 3600; // 1 hour

#[derive(Debug)]
pub struct GcOptions {
    pub cas_dir: PathBuf,
    pub max_size: u64,
    pub max_age_secs: Option<u64>,
    pub grace_secs: u64,
    pub purge_unreferenced: bool,
    pub dry_run: bool,
    pub json: bool,
}

struct ManifestInfo {
    path: PathBuf,
    mtime_secs: u64,
    object_hashes: Vec<String>,
    has_live_hardlink: bool,
}

struct ObjectInfo {
    path: PathBuf,
    sha256: String,
    alloc_bytes: u64,
    nlink: u64,
    mtime_secs: u64,
}

pub fn parse_size(s: &str) -> Result<u64, String> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Err("empty size".to_string());
    }
    let upper = trimmed.to_ascii_uppercase();
    let (num_str, mult): (&str, u64) = if let Some(v) = upper.strip_suffix("TIB").or_else(|| upper.strip_suffix('T')) {
        (v, 1024u64.pow(4))
    } else if let Some(v) = upper.strip_suffix("GIB").or_else(|| upper.strip_suffix('G')) {
        (v, 1024u64.pow(3))
    } else if let Some(v) = upper.strip_suffix("MIB").or_else(|| upper.strip_suffix('M')) {
        (v, 1024u64.pow(2))
    } else if let Some(v) = upper.strip_suffix("KIB").or_else(|| upper.strip_suffix('K')) {
        (v, 1024u64)
    } else if let Some(v) = upper.strip_suffix('B') {
        (v, 1)
    } else {
        (upper.as_str(), 1)
    };
    let n: u64 = num_str
        .trim()
        .parse()
        .map_err(|_| format!("invalid size: {s}"))?;
    n.checked_mul(mult)
        .ok_or_else(|| format!("size overflow: {s}"))
}

pub fn run_gc_cli(args: &[String]) -> i32 {
    let mut cas_dir = default_cas_dir();
    let mut max_size = env::var("CARGO_CAS_MAX_SIZE")
        .ok()
        .and_then(|v| parse_size(&v).ok())
        .unwrap_or(DEFAULT_MAX_SIZE_BYTES);
    let mut max_age_secs: Option<u64> = None;
    let mut grace_secs = env::var("CARGO_CAS_GRACE_SECS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_GRACE_SECS);
    let mut purge_unreferenced = false;
    let mut dry_run = false;
    let mut json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--cas-dir" if i + 1 < args.len() => {
                cas_dir = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            "--max-size" if i + 1 < args.len() => match parse_size(&args[i + 1]) {
                Ok(v) => {
                    max_size = v;
                    i += 2;
                }
                Err(e) => {
                    eprintln!("cargo-cas-restore gc: {e}");
                    return 2;
                }
            },
            "--max-age-secs" if i + 1 < args.len() => match args[i + 1].parse() {
                Ok(v) => {
                    max_age_secs = Some(v);
                    i += 2;
                }
                Err(_) => {
                    eprintln!("cargo-cas-restore gc: invalid --max-age-secs");
                    return 2;
                }
            },
            "--grace-secs" if i + 1 < args.len() => match args[i + 1].parse() {
                Ok(v) => {
                    grace_secs = v;
                    i += 2;
                }
                Err(_) => {
                    eprintln!("cargo-cas-restore gc: invalid --grace-secs");
                    return 2;
                }
            },
            "--live-target" if i + 1 < args.len() => {
                // Accepted for compatibility; live hardlinks are detected directly via nlink > 1.
                i += 2;
            }
            "--purge-unreferenced" => {
                purge_unreferenced = true;
                i += 1;
            }
            "--dry-run" => {
                dry_run = true;
                i += 1;
            }
            "--json" => {
                json = true;
                i += 1;
            }
            other => {
                eprintln!("cargo-cas-restore gc: unknown argument: {other}");
                return 2;
            }
        }
    }

    let opts = GcOptions {
        cas_dir,
        max_size,
        max_age_secs,
        grace_secs,
        purge_unreferenced,
        dry_run,
        json,
    };
    run_gc(&opts)
}

pub fn run_gc(opts: &GcOptions) -> i32 {
    let start = Instant::now();
    if !opts.cas_dir.exists() {
        if opts.json {
            println!(
                "{{\"manifests_removed\":0,\"objects_removed\":0,\"bytes_reclaimed\":0,\"bytes_remaining\":0,\"dry_run\":{},\"elapsed_ms\":0}}",
                opts.dry_run
            );
        } else {
            println!("CAS store {} does not exist; nothing to clean.", opts.cas_dir.display());
        }
        return 0;
    }

    let lock_path = opts.cas_dir.join("gc.lock");
    let _lock = match FileLock::exclusive(&lock_path) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("cargo-cas-restore gc: failed to acquire lock: {e}");
            return 1;
        }
    };

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    // 1. Scan all objects.
    let mut objects: HashMap<String, ObjectInfo> = HashMap::new();
    let objects_root = opts.cas_dir.join("objects");
    if objects_root.is_dir() {
        for shard in read_dirs(&objects_root) {
            for entry in read_files(&shard) {
                let Some(sha) = entry.file_name().and_then(|s| s.to_str()).map(str::to_string) else {
                    continue;
                };
                let Ok(meta) = fs::metadata(&entry) else {
                    continue;
                };
                let mtime_secs = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                objects.insert(
                    sha.clone(),
                    ObjectInfo {
                        path: entry,
                        sha256: sha,
                        alloc_bytes: allocated_bytes(&meta),
                        nlink: nlink_count_from_meta(&meta),
                        mtime_secs,
                    },
                );
            }
        }
    }

    // 2. Scan all manifests.
    let mut manifests: Vec<ManifestInfo> = Vec::new();
    let mut corrupt_manifests: Vec<PathBuf> = Vec::new();
    let manifests_root = opts.cas_dir.join("manifests");
    if manifests_root.is_dir() {
        for shard in read_dirs(&manifests_root) {
            for key_dir in read_dirs(&shard) {
                for m_path in read_files(&key_dir) {
                    if m_path.extension().and_then(|s| s.to_str()) != Some("manifest") {
                        continue;
                    }
                    let mtime_secs = fs::metadata(&m_path)
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let Ok(raw) = fs::read_to_string(&m_path) else {
                        corrupt_manifests.push(m_path);
                        continue;
                    };
                    let Ok(parsed) = Manifest::deserialize(&raw) else {
                        corrupt_manifests.push(m_path);
                        continue;
                    };
                    let mut obj_hashes = Vec::with_capacity(parsed.outputs.len());
                    let mut has_live = false;
                    let mut all_present = true;
                    for o in &parsed.outputs {
                        if !o.is_dep_info {
                            let obj_p = cas_object_path(&opts.cas_dir, &o.sha256);
                            let nl = objects
                                .get(&o.sha256)
                                .map(|oi| oi.nlink)
                                .unwrap_or_else(|| nlink_count(&obj_p));
                            if nl == 0 {
                                all_present = false;
                            }
                            if nl > 1 {
                                has_live = true;
                            }
                        } else if !objects.contains_key(&o.sha256) {
                            all_present = false;
                        }
                        obj_hashes.push(o.sha256.clone());
                    }
                    if !all_present {
                        corrupt_manifests.push(m_path);
                        continue;
                    }
                    manifests.push(ManifestInfo {
                        path: m_path,
                        mtime_secs,
                        object_hashes: obj_hashes,
                        has_live_hardlink: has_live,
                    });
                }
            }
        }
    }

    // Sort manifests oldest-first (LRU by mtime).
    manifests.sort_by_key(|m| m.mtime_secs);

    let mut manifests_to_remove: Vec<PathBuf> = corrupt_manifests;
    let mut surviving_manifests: Vec<&ManifestInfo> = Vec::new();

    // Phase A: Purge unreferenced / aged-out manifests (sparing live hardlinks & grace window).
    for m in &manifests {
        let age = now_secs.saturating_sub(m.mtime_secs);
        let in_grace = age < opts.grace_secs;
        let aged_out = opts.max_age_secs.is_some_and(|max_age| age >= max_age);
        if !m.has_live_hardlink && !in_grace && (opts.purge_unreferenced || aged_out) {
            manifests_to_remove.push(m.path.clone());
        } else {
            surviving_manifests.push(m);
        }
    }

    // Phase B: Enforce max_size cap by evicting oldest non-live manifests outside grace window.
    let mut referenced_objects: HashSet<String> = HashSet::new();
    for m in &surviving_manifests {
        for h in &m.object_hashes {
            referenced_objects.insert(h.clone());
        }
    }
    let mut current_bytes: u64 = objects
        .values()
        .filter(|o| o.nlink > 1 || referenced_objects.contains(&o.sha256))
        .map(|o| o.alloc_bytes)
        .sum();

    if current_bytes > opts.max_size {
        // Build refcounts across surviving manifests.
        let mut refcounts: HashMap<&str, usize> = HashMap::new();
        for m in &surviving_manifests {
            for h in &m.object_hashes {
                *refcounts.entry(h.as_str()).or_insert(0) += 1;
            }
        }
        let mut next_surviving: Vec<&ManifestInfo> = Vec::new();
        for m in surviving_manifests {
            let age = now_secs.saturating_sub(m.mtime_secs);
            if current_bytes > opts.max_size && !m.has_live_hardlink && age >= opts.grace_secs {
                manifests_to_remove.push(m.path.clone());
                for h in &m.object_hashes {
                    if let Some(rc) = refcounts.get_mut(h.as_str()) {
                        *rc = rc.saturating_sub(1);
                        if *rc == 0 {
                            if let Some(obj) = objects.get(h) {
                                if obj.nlink <= 1 {
                                    current_bytes = current_bytes.saturating_sub(obj.alloc_bytes);
                                }
                            }
                        }
                    }
                }
            } else {
                next_surviving.push(m);
            }
        }
        referenced_objects.clear();
        for m in &next_surviving {
            for h in &m.object_hashes {
                referenced_objects.insert(h.clone());
            }
        }
    }

    // Phase C: Identify unreferenced objects with nlink <= 1 outside grace window.
    let mut objects_to_remove: Vec<&ObjectInfo> = Vec::new();
    let mut bytes_reclaimed = 0u64;
    let mut bytes_remaining = 0u64;
    for obj in objects.values() {
        let age = now_secs.saturating_sub(obj.mtime_secs);
        if obj.nlink <= 1 && !referenced_objects.contains(&obj.sha256) && age >= opts.grace_secs {
            bytes_reclaimed = bytes_reclaimed.saturating_add(obj.alloc_bytes);
            objects_to_remove.push(obj);
        } else {
            bytes_remaining = bytes_remaining.saturating_add(obj.alloc_bytes);
        }
    }

    if !opts.dry_run {
        for m_path in &manifests_to_remove {
            let _ = fs::remove_file(m_path);
            if let Some(parent) = m_path.parent() {
                let _ = fs::remove_dir(parent);
            }
        }
        for obj in &objects_to_remove {
            let _ = fs::remove_file(&obj.path);
        }
        // Sweep stale temp files (> 1 hour old).
        let tmp_dir = opts.cas_dir.join("tmp");
        if tmp_dir.is_dir() {
            for f in read_files(&tmp_dir) {
                let mtime = fs::metadata(&f)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                if now_secs.saturating_sub(mtime) >= 3600 {
                    let _ = fs::remove_file(f);
                }
            }
        }
    }

    let elapsed_ms = start.elapsed().as_millis() as u64;
    if opts.json {
        println!(
            "{{\"manifests_removed\":{},\"objects_removed\":{},\"bytes_reclaimed\":{},\"bytes_remaining\":{},\"dry_run\":{},\"elapsed_ms\":{}}}",
            manifests_to_remove.len(),
            objects_to_remove.len(),
            bytes_reclaimed,
            bytes_remaining,
            opts.dry_run,
            elapsed_ms
        );
    } else {
        let verb = if opts.dry_run { "eligible" } else { "removed" };
        println!(
            "CAS {}: {} manifests {}, {} objects {} ({} reclaimed, {} remaining, {} ms)",
            opts.cas_dir.display(),
            manifests_to_remove.len(),
            verb,
            objects_to_remove.len(),
            verb,
            format_bytes(bytes_reclaimed),
            format_bytes(bytes_remaining),
            elapsed_ms
        );
    }
    0
}

pub fn run_stats_cli(args: &[String]) -> i32 {
    let mut cas_dir = default_cas_dir();
    let mut json = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--cas-dir" if i + 1 < args.len() => {
                cas_dir = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            "--json" => {
                json = true;
                i += 1;
            }
            other => {
                eprintln!("cargo-cas-restore stats: unknown argument: {other}");
                return 2;
            }
        }
    }

    let mut object_count = 0u64;
    let mut shared_objects = 0u64;
    let mut total_bytes = 0u64;
    let objects_root = cas_dir.join("objects");
    if objects_root.is_dir() {
        for shard in read_dirs(&objects_root) {
            for f in read_files(&shard) {
                if let Ok(meta) = fs::metadata(&f) {
                    object_count += 1;
                    total_bytes = total_bytes.saturating_add(allocated_bytes(&meta));
                    if nlink_count_from_meta(&meta) > 1 {
                        shared_objects += 1;
                    }
                }
            }
        }
    }

    let mut manifest_count = 0u64;
    let manifests_root = cas_dir.join("manifests");
    if manifests_root.is_dir() {
        for shard in read_dirs(&manifests_root) {
            for key_dir in read_dirs(&shard) {
                for f in read_files(&key_dir) {
                    if f.extension().and_then(|s| s.to_str()) == Some("manifest") {
                        manifest_count += 1;
                    }
                }
            }
        }
    }

    if json {
        println!(
            "{{\"cas_dir\":\"{}\",\"manifests\":{},\"objects\":{},\"shared_objects\":{},\"allocated_bytes\":{}}}",
            cas_dir.display(),
            manifest_count,
            object_count,
            shared_objects,
            total_bytes
        );
    } else {
        println!(
            "CAS {}: {} manifests, {} objects ({} linked in live targets), {}",
            cas_dir.display(),
            manifest_count,
            object_count,
            shared_objects,
            format_bytes(total_bytes)
        );
    }
    0
}

fn nlink_count_from_meta(meta: &fs::Metadata) -> u64 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.nlink()
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        1
    }
}

fn read_dirs(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    rd.flatten()
        .filter_map(|e| e.file_type().ok().filter(|t| t.is_dir()).map(|_| e.path()))
        .collect()
}

fn read_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    rd.flatten()
        .filter_map(|e| e.file_type().ok().filter(|t| t.is_file()).map(|_| e.path()))
        .collect()
}

fn format_bytes(bytes: u64) -> String {
    const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MIB: f64 = 1024.0 * 1024.0;
    const KIB: f64 = 1024.0;
    let b = bytes as f64;
    if b >= GIB {
        format!("{:.2} GiB", b / GIB)
    } else if b >= MIB {
        format!("{:.2} MiB", b / MIB)
    } else if b >= KIB {
        format!("{:.1} KiB", b / KIB)
    } else {
        format!("{bytes} B")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_human_sizes() {
        assert_eq!(parse_size("100").unwrap(), 100);
        assert_eq!(parse_size("10K").unwrap(), 10 * 1024);
        assert_eq!(parse_size("500M").unwrap(), 500 * 1024 * 1024);
        assert_eq!(parse_size("20G").unwrap(), 20 * 1024 * 1024 * 1024);
        assert_eq!(parse_size("1GiB").unwrap(), 1024 * 1024 * 1024);
    }
}
