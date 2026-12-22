use std::collections::{HashMap, HashSet};
use std::env;
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::fs_ops::{allocated_bytes, FileLock, MaterializeMode};
use crate::gc::{format_bytes, parse_size, DEFAULT_GRACE_SECS, DEFAULT_MAX_SIZE_BYTES};
use crate::manifest::{json_escape, Manifest};
use crate::sha256::inspect_stat_cache;
use crate::wrapper::default_cas_dir;

const STATS_MAGIC: [u8; 8] = *b"CCASSTAT";
const STATS_VERSION: u64 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MissCause {
    NoActionKey,
    EnvDepMismatch,
    DepFileMismatch,
    MissingObject,
    MaterializeError,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PublishOutcome {
    Published,
    SkippedLargeTest,
    SkippedNoArtifacts,
    Error,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PassthroughKind {
    Disabled,
    ProbeOrPrint,
    Incremental,
    NoDepOrJson,
    OutDirLimit,
    Other,
}

impl PassthroughKind {
    pub fn from_reason(reason: &str) -> Self {
        match reason {
            "disabled" => Self::Disabled,
            "probe_flag" | "print_flag" | "probe_crate" => Self::ProbeOrPrint,
            "incremental" => Self::Incremental,
            "no_dep_info" | "no_json_artifacts" | "no_out_dir" => Self::NoDepOrJson,
            "out_dir_too_large" | "out_dir_too_many_files" | "out_dir_read" => Self::OutDirLimit,
            _ => Self::Other,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub enum InvocationKind {
    Hit {
        mode: Option<MaterializeMode>,
        fresh_mtime_fallbacks: u64,
        files: u64,
        bytes: u64,
        saved_compile_ms: u64,
        key_ms: u64,
        elapsed_ms: u64,
    },
    Miss {
        cause: MissCause,
        publish: PublishOutcome,
        published_bytes: u64,
        key_ms: u64,
        rustc_ms: u64,
        publish_ms: u64,
        elapsed_ms: u64,
        mold_limited: bool,
    },
    MissFail {
        cause: MissCause,
        key_ms: u64,
        rustc_ms: u64,
        elapsed_ms: u64,
        mold_limited: bool,
    },
    Passthrough {
        kind: PassthroughKind,
        mold_limited: bool,
    },
}

#[derive(Clone, Copy, Debug)]
pub struct InvocationRecord {
    pub kind: InvocationKind,
    pub stat_cache_hits: u64,
    pub stat_cache_misses: u64,
    pub stat_cache_bypasses: u64,
}

#[derive(Clone, Copy, Debug)]
pub struct GcRecord {
    pub manifests_removed: u64,
    pub objects_removed: u64,
    pub bytes_reclaimed: u64,
    pub elapsed_ms: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StatsCounters {
    pub version: u64,
    pub since_secs: u64,
    pub hits: u64,
    pub misses: u64,
    pub miss_fails: u64,
    pub passthroughs: u64,
    pub mat_reflink: u64,
    pub mat_hardlink: u64,
    pub mat_copy: u64,
    pub mat_fresh_mtime_fallback: u64,
    pub hit_files_materialized: u64,
    pub hit_bytes_materialized: u64,
    pub miss_no_action_key: u64,
    pub miss_env_dep_mismatch: u64,
    pub miss_dep_file_mismatch: u64,
    pub miss_missing_object: u64,
    pub miss_materialize_err: u64,
    pub pub_ok: u64,
    pub pub_skip_large_test: u64,
    pub pub_skip_no_artifacts: u64,
    pub pub_err: u64,
    pub pub_bytes: u64,
    pub pt_disabled: u64,
    pub pt_probe_print: u64,
    pub pt_incremental: u64,
    pub pt_no_dep_or_json: u64,
    pub pt_out_dir_limit: u64,
    pub pt_other: u64,
    pub hit_elapsed_ms: u64,
    pub miss_elapsed_ms: u64,
    pub miss_rustc_ms: u64,
    pub miss_publish_ms: u64,
    pub hit_key_ms: u64,
    pub miss_key_ms: u64,
    pub stat_cache_hits: u64,
    pub stat_cache_misses: u64,
    pub stat_cache_bypasses: u64,
    pub mold_limited: u64,
    pub saved_compile_ms: u64,
    pub gc_runs: u64,
    pub last_gc_secs: u64,
    pub last_gc_manifests_removed: u64,
    pub last_gc_objects_removed: u64,
    pub last_gc_bytes_reclaimed: u64,
    pub last_gc_elapsed_ms: u64,
}

// Keep serialized layout explicit and fixed-width.
const SERIALIZED_U64_COUNT: usize = 45;
const SERIALIZED_LEN: usize = 8 + SERIALIZED_U64_COUNT * 8;

impl StatsCounters {
    fn new_at(now_secs: u64) -> Self {
        Self {
            version: STATS_VERSION,
            since_secs: now_secs,
            ..Self::default()
        }
    }

    fn encode(&self) -> [u8; SERIALIZED_LEN] {
        let vals: [u64; SERIALIZED_U64_COUNT] = [
            STATS_VERSION,
            self.since_secs,
            self.hits,
            self.misses,
            self.miss_fails,
            self.passthroughs,
            self.mat_reflink,
            self.mat_hardlink,
            self.mat_copy,
            self.mat_fresh_mtime_fallback,
            self.hit_files_materialized,
            self.hit_bytes_materialized,
            self.miss_no_action_key,
            self.miss_env_dep_mismatch,
            self.miss_dep_file_mismatch,
            self.miss_missing_object,
            self.miss_materialize_err,
            self.pub_ok,
            self.pub_skip_large_test,
            self.pub_skip_no_artifacts,
            self.pub_err,
            self.pub_bytes,
            self.pt_disabled,
            self.pt_probe_print,
            self.pt_incremental,
            self.pt_no_dep_or_json,
            self.pt_out_dir_limit,
            self.pt_other,
            self.hit_elapsed_ms,
            self.miss_elapsed_ms,
            self.miss_rustc_ms,
            self.miss_publish_ms,
            self.hit_key_ms,
            self.miss_key_ms,
            self.stat_cache_hits,
            self.stat_cache_misses,
            self.stat_cache_bypasses,
            self.mold_limited,
            self.saved_compile_ms,
            self.gc_runs,
            self.last_gc_secs,
            self.last_gc_manifests_removed,
            self.last_gc_objects_removed,
            self.last_gc_bytes_reclaimed,
            self.last_gc_elapsed_ms,
        ];
        let mut buf = [0u8; SERIALIZED_LEN];
        buf[0..8].copy_from_slice(&STATS_MAGIC);
        for (idx, val) in vals.iter().enumerate() {
            let off = 8 + idx * 8;
            buf[off..off + 8].copy_from_slice(&val.to_le_bytes());
        }
        buf
    }

    fn decode(buf: &[u8]) -> Option<Self> {
        if buf.len() != SERIALIZED_LEN || buf[0..8] != STATS_MAGIC {
            return None;
        }
        let get = |idx: usize| -> u64 {
            let off = 8 + idx * 8;
            u64::from_le_bytes(buf[off..off + 8].try_into().unwrap())
        };
        let version = get(0);
        if version != STATS_VERSION {
            return None;
        }
        Some(Self {
            version,
            since_secs: get(1),
            hits: get(2),
            misses: get(3),
            miss_fails: get(4),
            passthroughs: get(5),
            mat_reflink: get(6),
            mat_hardlink: get(7),
            mat_copy: get(8),
            mat_fresh_mtime_fallback: get(9),
            hit_files_materialized: get(10),
            hit_bytes_materialized: get(11),
            miss_no_action_key: get(12),
            miss_env_dep_mismatch: get(13),
            miss_dep_file_mismatch: get(14),
            miss_missing_object: get(15),
            miss_materialize_err: get(16),
            pub_ok: get(17),
            pub_skip_large_test: get(18),
            pub_skip_no_artifacts: get(19),
            pub_err: get(20),
            pub_bytes: get(21),
            pt_disabled: get(22),
            pt_probe_print: get(23),
            pt_incremental: get(24),
            pt_no_dep_or_json: get(25),
            pt_out_dir_limit: get(26),
            pt_other: get(27),
            hit_elapsed_ms: get(28),
            miss_elapsed_ms: get(29),
            miss_rustc_ms: get(30),
            miss_publish_ms: get(31),
            hit_key_ms: get(32),
            miss_key_ms: get(33),
            stat_cache_hits: get(34),
            stat_cache_misses: get(35),
            stat_cache_bypasses: get(36),
            mold_limited: get(37),
            saved_compile_ms: get(38),
            gc_runs: get(39),
            last_gc_secs: get(40),
            last_gc_manifests_removed: get(41),
            last_gc_objects_removed: get(42),
            last_gc_bytes_reclaimed: get(43),
            last_gc_elapsed_ms: get(44),
        })
    }

    fn apply_invocation(&mut self, rec: &InvocationRecord) {
        self.stat_cache_hits = self.stat_cache_hits.saturating_add(rec.stat_cache_hits);
        self.stat_cache_misses = self.stat_cache_misses.saturating_add(rec.stat_cache_misses);
        self.stat_cache_bypasses = self
            .stat_cache_bypasses
            .saturating_add(rec.stat_cache_bypasses);

        match rec.kind {
            InvocationKind::Hit {
                mode,
                fresh_mtime_fallbacks,
                files,
                bytes,
                saved_compile_ms,
                key_ms,
                elapsed_ms,
            } => {
                self.hits = self.hits.saturating_add(1);
                match mode {
                    Some(MaterializeMode::Reflink) => {
                        self.mat_reflink = self.mat_reflink.saturating_add(1);
                    }
                    Some(MaterializeMode::Hardlink) => {
                        self.mat_hardlink = self.mat_hardlink.saturating_add(1);
                    }
                    Some(MaterializeMode::Copy) => {
                        self.mat_copy = self.mat_copy.saturating_add(1);
                    }
                    None => {}
                }
                self.mat_fresh_mtime_fallback = self
                    .mat_fresh_mtime_fallback
                    .saturating_add(fresh_mtime_fallbacks);
                self.hit_files_materialized = self.hit_files_materialized.saturating_add(files);
                self.hit_bytes_materialized = self.hit_bytes_materialized.saturating_add(bytes);
                self.saved_compile_ms = self.saved_compile_ms.saturating_add(saved_compile_ms);
                self.hit_key_ms = self.hit_key_ms.saturating_add(key_ms);
                self.hit_elapsed_ms = self.hit_elapsed_ms.saturating_add(elapsed_ms);
            }
            InvocationKind::Miss {
                cause,
                publish,
                published_bytes,
                key_ms,
                rustc_ms,
                publish_ms,
                elapsed_ms,
                mold_limited,
            } => {
                self.misses = self.misses.saturating_add(1);
                self.apply_miss_cause(cause);
                match publish {
                    PublishOutcome::Published => {
                        self.pub_ok = self.pub_ok.saturating_add(1);
                        self.pub_bytes = self.pub_bytes.saturating_add(published_bytes);
                    }
                    PublishOutcome::SkippedLargeTest => {
                        self.pub_skip_large_test = self.pub_skip_large_test.saturating_add(1);
                    }
                    PublishOutcome::SkippedNoArtifacts => {
                        self.pub_skip_no_artifacts = self.pub_skip_no_artifacts.saturating_add(1);
                    }
                    PublishOutcome::Error => {
                        self.pub_err = self.pub_err.saturating_add(1);
                    }
                }
                self.miss_key_ms = self.miss_key_ms.saturating_add(key_ms);
                self.miss_rustc_ms = self.miss_rustc_ms.saturating_add(rustc_ms);
                self.miss_publish_ms = self.miss_publish_ms.saturating_add(publish_ms);
                self.miss_elapsed_ms = self.miss_elapsed_ms.saturating_add(elapsed_ms);
                if mold_limited {
                    self.mold_limited = self.mold_limited.saturating_add(1);
                }
            }
            InvocationKind::MissFail {
                cause,
                key_ms,
                rustc_ms,
                elapsed_ms,
                mold_limited,
            } => {
                self.miss_fails = self.miss_fails.saturating_add(1);
                self.apply_miss_cause(cause);
                self.miss_key_ms = self.miss_key_ms.saturating_add(key_ms);
                self.miss_rustc_ms = self.miss_rustc_ms.saturating_add(rustc_ms);
                self.miss_elapsed_ms = self.miss_elapsed_ms.saturating_add(elapsed_ms);
                if mold_limited {
                    self.mold_limited = self.mold_limited.saturating_add(1);
                }
            }
            InvocationKind::Passthrough { kind, mold_limited } => {
                self.passthroughs = self.passthroughs.saturating_add(1);
                match kind {
                    PassthroughKind::Disabled => {
                        self.pt_disabled = self.pt_disabled.saturating_add(1);
                    }
                    PassthroughKind::ProbeOrPrint => {
                        self.pt_probe_print = self.pt_probe_print.saturating_add(1);
                    }
                    PassthroughKind::Incremental => {
                        self.pt_incremental = self.pt_incremental.saturating_add(1);
                    }
                    PassthroughKind::NoDepOrJson => {
                        self.pt_no_dep_or_json = self.pt_no_dep_or_json.saturating_add(1);
                    }
                    PassthroughKind::OutDirLimit => {
                        self.pt_out_dir_limit = self.pt_out_dir_limit.saturating_add(1);
                    }
                    PassthroughKind::Other => {
                        self.pt_other = self.pt_other.saturating_add(1);
                    }
                }
                if mold_limited {
                    self.mold_limited = self.mold_limited.saturating_add(1);
                }
            }
        }
    }

    fn apply_miss_cause(&mut self, cause: MissCause) {
        match cause {
            MissCause::NoActionKey => {
                self.miss_no_action_key = self.miss_no_action_key.saturating_add(1);
            }
            MissCause::EnvDepMismatch => {
                self.miss_env_dep_mismatch = self.miss_env_dep_mismatch.saturating_add(1);
            }
            MissCause::DepFileMismatch => {
                self.miss_dep_file_mismatch = self.miss_dep_file_mismatch.saturating_add(1);
            }
            MissCause::MissingObject => {
                self.miss_missing_object = self.miss_missing_object.saturating_add(1);
            }
            MissCause::MaterializeError => {
                self.miss_materialize_err = self.miss_materialize_err.saturating_add(1);
            }
        }
    }

    fn apply_gc(&mut self, rec: &GcRecord, now_secs: u64) {
        self.gc_runs = self.gc_runs.saturating_add(1);
        self.last_gc_secs = now_secs;
        self.last_gc_manifests_removed = rec.manifests_removed;
        self.last_gc_objects_removed = rec.objects_removed;
        self.last_gc_bytes_reclaimed = rec.bytes_reclaimed;
        self.last_gc_elapsed_ms = rec.elapsed_ms;
    }
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn stats_file_path(cas_dir: &Path) -> PathBuf {
    cas_dir.join("stats.v1")
}

fn stats_lock_path(cas_dir: &Path) -> PathBuf {
    cas_dir.join("stats.lock")
}

fn update_counters(cas_dir: &Path, mutate: impl FnOnce(&mut StatsCounters, u64)) {
    let _ = fs::create_dir_all(cas_dir);
    let Ok(_lock) = FileLock::exclusive(&stats_lock_path(cas_dir)) else {
        return;
    };
    let path = stats_file_path(cas_dir);
    let Ok(mut f) = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&path)
    else {
        return;
    };
    let now = now_unix_secs();
    let mut raw = Vec::with_capacity(SERIALIZED_LEN);
    let mut counters = if f.read_to_end(&mut raw).is_ok() {
        StatsCounters::decode(&raw).unwrap_or_else(|| StatsCounters::new_at(now))
    } else {
        StatsCounters::new_at(now)
    };
    mutate(&mut counters, now);
    let encoded = counters.encode();
    if f.seek(SeekFrom::Start(0)).is_ok() {
        let _ = f.write_all(&encoded);
        let _ = f.set_len(encoded.len() as u64);
    }
}

pub fn record_invocation(cas_dir: &Path, rec: &InvocationRecord) {
    update_counters(cas_dir, |c, _| c.apply_invocation(rec));
}

pub fn record_gc(cas_dir: &Path, rec: &GcRecord) {
    update_counters(cas_dir, |c, now| c.apply_gc(rec, now));
}

pub fn read_counters(cas_dir: &Path) -> Option<StatsCounters> {
    let path = stats_file_path(cas_dir);
    if !path.is_file() {
        return None;
    }
    let _lock = FileLock::shared(&stats_lock_path(cas_dir)).ok();
    let raw = fs::read(&path).ok()?;
    StatsCounters::decode(&raw)
}

pub fn reset_counters(cas_dir: &Path) -> Result<StatsCounters, String> {
    fs::create_dir_all(cas_dir).map_err(|e| format!("failed to create {}: {e}", cas_dir.display()))?;
    let _lock = FileLock::exclusive(&stats_lock_path(cas_dir))
        .map_err(|e| format!("failed to lock stats: {e}"))?;
    let now = now_unix_secs();
    let path = stats_file_path(cas_dir);
    let existing = fs::read(&path).ok().and_then(|r| StatsCounters::decode(&r));
    let mut fresh = StatsCounters::new_at(now);
    // Preserve last GC metadata across invocation counter resets.
    if let Some(prev) = existing {
        fresh.gc_runs = prev.gc_runs;
        fresh.last_gc_secs = prev.last_gc_secs;
        fresh.last_gc_manifests_removed = prev.last_gc_manifests_removed;
        fresh.last_gc_objects_removed = prev.last_gc_objects_removed;
        fresh.last_gc_bytes_reclaimed = prev.last_gc_bytes_reclaimed;
        fresh.last_gc_elapsed_ms = prev.last_gc_elapsed_ms;
    }
    let mut f = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&path)
        .map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    f.write_all(&fresh.encode())
        .map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    Ok(fresh)
}

struct ObjectSnap {
    alloc_bytes: u64,
    nlink: u64,
    mtime_secs: u64,
}

#[derive(Default)]
struct CrateAgg {
    manifests: u64,
    live_manifests: u64,
    logical_bytes: u64,
    unique_objects: HashSet<String>,
}

struct StoreSnapshot {
    exists: bool,
    max_size: u64,
    grace_secs: u64,
    manifests_total: u64,
    manifests_live: u64,
    manifests_corrupt: u64,
    oldest_manifest_secs: Option<u64>,
    newest_manifest_secs: Option<u64>,
    objects_total: u64,
    objects_live: u64,
    objects_referenced_cold: u64,
    objects_reclaimable: u64,
    objects_in_grace: u64,
    bytes_total: u64,
    bytes_live: u64,
    bytes_referenced_cold: u64,
    bytes_reclaimable: u64,
    bytes_in_grace: u64,
    logical_bytes: u64,
    toolchains: Vec<String>,
    stat_cache_bytes: u64,
    stat_cache_used_slots: usize,
    stat_cache_total_slots: usize,
    tmp_files: u64,
    tmp_bytes: u64,
    no_reflink_markers: usize,
    top_crates: Vec<(String, u64, u64, u64, u64)>, // (name, manifests, live, unique_bytes, logical_bytes)
}

fn inspect_store(cas_dir: &Path, max_size: u64, grace_secs: u64, want_detail: bool) -> StoreSnapshot {
    let now_secs = now_unix_secs();
    let mut snap = StoreSnapshot {
        exists: cas_dir.exists(),
        max_size,
        grace_secs,
        manifests_total: 0,
        manifests_live: 0,
        manifests_corrupt: 0,
        oldest_manifest_secs: None,
        newest_manifest_secs: None,
        objects_total: 0,
        objects_live: 0,
        objects_referenced_cold: 0,
        objects_reclaimable: 0,
        objects_in_grace: 0,
        bytes_total: 0,
        bytes_live: 0,
        bytes_referenced_cold: 0,
        bytes_reclaimable: 0,
        bytes_in_grace: 0,
        logical_bytes: 0,
        toolchains: Vec::new(),
        stat_cache_bytes: 0,
        stat_cache_used_slots: 0,
        stat_cache_total_slots: 0,
        tmp_files: 0,
        tmp_bytes: 0,
        no_reflink_markers: 0,
        top_crates: Vec::new(),
    };
    if !snap.exists {
        return snap;
    }

    // Scan objects.
    let mut objects: HashMap<String, ObjectSnap> = HashMap::new();
    let objects_root = cas_dir.join("objects");
    if objects_root.is_dir() {
        for shard in read_dirs(&objects_root) {
            for f in read_files(&shard) {
                let Some(sha) = f.file_name().and_then(|s| s.to_str()).map(str::to_string) else {
                    continue;
                };
                let Ok(meta) = fs::metadata(&f) else {
                    continue;
                };
                let alloc = allocated_bytes(&meta);
                let nlink = nlink_from_meta(&meta);
                let mtime_secs = mtime_secs_from_meta(&meta);
                snap.objects_total += 1;
                snap.bytes_total = snap.bytes_total.saturating_add(alloc);
                objects.insert(
                    sha,
                    ObjectSnap {
                        alloc_bytes: alloc,
                        nlink,
                        mtime_secs,
                    },
                );
            }
        }
    }

    // Scan manifests.
    let mut referenced: HashSet<String> = HashSet::new();
    let mut crates: HashMap<String, CrateAgg> = HashMap::new();
    let manifests_root = cas_dir.join("manifests");
    if manifests_root.is_dir() {
        for shard in read_dirs(&manifests_root) {
            for key_dir in read_dirs(&shard) {
                for m_path in read_files(&key_dir) {
                    if m_path.extension().and_then(|s| s.to_str()) != Some("manifest") {
                        continue;
                    }
                    snap.manifests_total += 1;
                    if let Ok(meta) = fs::metadata(&m_path) {
                        let mt = mtime_secs_from_meta(&meta);
                        if mt > 0 {
                            snap.oldest_manifest_secs = Some(
                                snap.oldest_manifest_secs.map_or(mt, |cur| cur.min(mt)),
                            );
                            snap.newest_manifest_secs = Some(
                                snap.newest_manifest_secs.map_or(mt, |cur| cur.max(mt)),
                            );
                        }
                    }
                    let Ok(raw) = fs::read_to_string(&m_path) else {
                        snap.manifests_corrupt += 1;
                        continue;
                    };
                    let Ok(parsed) = Manifest::deserialize(&raw) else {
                        snap.manifests_corrupt += 1;
                        continue;
                    };
                    let mut all_present = true;
                    let mut has_live = false;
                    let mut m_logical = 0u64;
                    for o in &parsed.outputs {
                        m_logical = m_logical.saturating_add(o.size);
                        if let Some(obj) = objects.get(&o.sha256) {
                            if !o.is_dep_info && obj.nlink > 1 {
                                has_live = true;
                            }
                        } else {
                            all_present = false;
                        }
                    }
                    if !all_present {
                        snap.manifests_corrupt += 1;
                        continue;
                    }
                    if has_live {
                        snap.manifests_live += 1;
                    }
                    snap.logical_bytes = snap.logical_bytes.saturating_add(m_logical);
                    for o in &parsed.outputs {
                        referenced.insert(o.sha256.clone());
                    }
                    if want_detail {
                        let entry = crates.entry(parsed.crate_name).or_default();
                        entry.manifests += 1;
                        if has_live {
                            entry.live_manifests += 1;
                        }
                        entry.logical_bytes = entry.logical_bytes.saturating_add(m_logical);
                        for o in parsed.outputs {
                            entry.unique_objects.insert(o.sha256);
                        }
                    }
                }
            }
        }
    }

    // Categorize objects.
    for (sha, obj) in &objects {
        if obj.nlink > 1 {
            snap.objects_live += 1;
            snap.bytes_live = snap.bytes_live.saturating_add(obj.alloc_bytes);
        } else if referenced.contains(sha) {
            snap.objects_referenced_cold += 1;
            snap.bytes_referenced_cold = snap.bytes_referenced_cold.saturating_add(obj.alloc_bytes);
        } else {
            let age = now_secs.saturating_sub(obj.mtime_secs);
            if age >= grace_secs {
                snap.objects_reclaimable += 1;
                snap.bytes_reclaimable = snap.bytes_reclaimable.saturating_add(obj.alloc_bytes);
            } else {
                snap.objects_in_grace += 1;
                snap.bytes_in_grace = snap.bytes_in_grace.saturating_add(obj.alloc_bytes);
            }
        }
    }

    // Toolchains in rustc-id/.
    let rustc_id_dir = cas_dir.join("rustc-id");
    if rustc_id_dir.is_dir() {
        for f in read_files(&rustc_id_dir) {
            if let Ok(raw) = fs::read_to_string(&f) {
                let summary = raw
                    .lines()
                    .nth(1)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("unknown")
                    .to_string();
                snap.toolchains.push(summary);
            }
        }
        snap.toolchains.sort();
    }

    // stat-cache.v1.
    if let Some((bytes, used, total)) = inspect_stat_cache(cas_dir) {
        snap.stat_cache_bytes = bytes;
        snap.stat_cache_used_slots = used;
        snap.stat_cache_total_slots = total;
    }

    // tmp/ directory.
    let tmp_dir = cas_dir.join("tmp");
    if tmp_dir.is_dir() {
        for f in read_files(&tmp_dir) {
            if let Ok(meta) = fs::metadata(&f) {
                snap.tmp_files += 1;
                snap.tmp_bytes = snap.tmp_bytes.saturating_add(allocated_bytes(&meta));
            }
        }
    }

    // .no-reflink-* markers.
    if let Ok(rd) = fs::read_dir(cas_dir) {
        for entry in rd.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                if name.starts_with(".no-reflink-") {
                    snap.no_reflink_markers += 1;
                }
            }
        }
    }

    // Top crates by unique physical bytes.
    if want_detail {
        let mut list: Vec<(String, u64, u64, u64, u64)> = crates
            .into_iter()
            .map(|(name, agg)| {
                let unique_bytes: u64 = agg
                    .unique_objects
                    .iter()
                    .filter_map(|h| objects.get(h))
                    .map(|o| o.alloc_bytes)
                    .sum();
                (name, agg.manifests, agg.live_manifests, unique_bytes, agg.logical_bytes)
            })
            .collect();
        list.sort_by(|a, b| b.3.cmp(&a.3).then_with(|| a.0.cmp(&b.0)));
        list.truncate(10);
        snap.top_crates = list;
    }

    snap
}

pub fn run_stats_cli(args: &[String]) -> i32 {
    let mut cas_dir = default_cas_dir();
    let mut max_size = env::var("CARGO_CAS_MAX_SIZE")
        .ok()
        .and_then(|v| parse_size(&v).ok())
        .unwrap_or(DEFAULT_MAX_SIZE_BYTES);
    let mut grace_secs = env::var("CARGO_CAS_GRACE_SECS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_GRACE_SECS);
    let mut json = false;
    let mut detail = false;
    let mut zero = false;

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
                    eprintln!("cargo-cas-restore stats: {e}");
                    return 2;
                }
            },
            "--grace-secs" if i + 1 < args.len() => match args[i + 1].parse() {
                Ok(v) => {
                    grace_secs = v;
                    i += 2;
                }
                Err(_) => {
                    eprintln!("cargo-cas-restore stats: invalid --grace-secs");
                    return 2;
                }
            },
            "--detail" | "--adv" | "-v" | "--verbose" => {
                detail = true;
                i += 1;
            }
            "--zero" | "--reset" | "-z" => {
                zero = true;
                i += 1;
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

    if zero {
        match reset_counters(&cas_dir) {
            Ok(fresh) => {
                if json {
                    println!(
                        "{{\"cas_dir\":{},\"zeroed\":true,\"since_secs\":{}}}",
                        json_escape(&cas_dir.to_string_lossy()),
                        fresh.since_secs
                    );
                } else {
                    println!("Zeroed cargo-cas-restore invocation stats in {}", cas_dir.display());
                }
                return 0;
            }
            Err(e) => {
                eprintln!("cargo-cas-restore stats: {e}");
                return 1;
            }
        }
    }

    let counters = read_counters(&cas_dir);
    let snap = inspect_store(&cas_dir, max_size, grace_secs, detail);

    if json {
        print_json(&cas_dir, &snap, counters.as_ref(), detail);
    } else {
        print_human(&cas_dir, &snap, counters.as_ref(), detail);
    }
    0
}

fn print_human(cas_dir: &Path, snap: &StoreSnapshot, counters: Option<&StatsCounters>, detail: bool) {
    let now = now_unix_secs();

    if let Some(c) = counters {
        let total_req = c
            .hits
            .saturating_add(c.misses)
            .saturating_add(c.miss_fails)
            .saturating_add(c.passthroughs);
        let cacheable_req = c.hits.saturating_add(c.misses).saturating_add(c.miss_fails);
        let hit_pct = pct(c.hits, cacheable_req);

        row("Compile requests", &fmt_num(total_req));
        row("Compile requests executed", &fmt_num(cacheable_req));
        row("Cache hits", &format!("{} ({hit_pct:.1}%)", fmt_num(c.hits)));
        if c.hits > 0 || detail {
            sub_row("reflink", &fmt_num(c.mat_reflink));
            sub_row("hardlink", &fmt_num(c.mat_hardlink));
            sub_row("copy", &fmt_num(c.mat_copy));
            if c.mat_fresh_mtime_fallback > 0 || detail {
                sub_row("fresh-mtime copy fallbacks", &fmt_num(c.mat_fresh_mtime_fallback));
            }
            sub_row(
                "restored output",
                &format!(
                    "{} files ({})",
                    fmt_num(c.hit_files_materialized),
                    format_bytes(c.hit_bytes_materialized)
                ),
            );
        }

        row("Cache misses", &fmt_num(c.misses));
        if c.misses > 0 || c.miss_fails > 0 || detail {
            sub_row(
                "published",
                &format!("{} ({})", fmt_num(c.pub_ok), format_bytes(c.pub_bytes)),
            );
            if c.pub_skip_large_test > 0 || detail {
                sub_row("skipped (large_test_binary)", &fmt_num(c.pub_skip_large_test));
            }
            if c.pub_skip_no_artifacts > 0 || detail {
                sub_row("skipped (no_artifacts)", &fmt_num(c.pub_skip_no_artifacts));
            }
            if c.pub_err > 0 || detail {
                sub_row("publish errors", &fmt_num(c.pub_err));
            }
            if detail || c.miss_env_dep_mismatch > 0 || c.miss_missing_object > 0 || c.miss_materialize_err > 0 {
                sub_row("cause: action key new", &fmt_num(c.miss_no_action_key));
                sub_row("cause: dep file changed", &fmt_num(c.miss_dep_file_mismatch));
                if c.miss_env_dep_mismatch > 0 || detail {
                    sub_row("cause: env-dep mismatch", &fmt_num(c.miss_env_dep_mismatch));
                }
                if c.miss_missing_object > 0 || detail {
                    sub_row("cause: missing object", &fmt_num(c.miss_missing_object));
                }
                if c.miss_materialize_err > 0 || detail {
                    sub_row("cause: materialize error", &fmt_num(c.miss_materialize_err));
                }
            }
        }

        row("Compile failures", &fmt_num(c.miss_fails));
        row("Non-cacheable (passthrough)", &fmt_num(c.passthroughs));
        if c.passthroughs > 0 || detail {
            if c.pt_probe_print > 0 || detail {
                sub_row("probe / print / version", &fmt_num(c.pt_probe_print));
            }
            if c.pt_incremental > 0 || detail {
                sub_row("incremental", &fmt_num(c.pt_incremental));
            }
            if c.pt_disabled > 0 || detail {
                sub_row("disabled (CARGO_CAS_DISABLE)", &fmt_num(c.pt_disabled));
            }
            if c.pt_no_dep_or_json > 0 || detail {
                sub_row("no dep-info / json / out-dir", &fmt_num(c.pt_no_dep_or_json));
            }
            if c.pt_out_dir_limit > 0 || detail {
                sub_row("OUT_DIR limit exceeded", &fmt_num(c.pt_out_dir_limit));
            }
            if c.pt_other > 0 || detail {
                sub_row("other", &fmt_num(c.pt_other));
            }
        }

        let avg_hit_ms = avg(c.hit_elapsed_ms, c.hits);
        let miss_total = c.misses.saturating_add(c.miss_fails);
        let avg_miss_ms = avg(c.miss_elapsed_ms, miss_total);
        let avg_rustc_ms = avg(c.miss_rustc_ms, miss_total);
        let avg_pub_ms = avg(c.miss_publish_ms, c.misses);
        let avg_key_ms = avg(
            c.hit_key_ms.saturating_add(c.miss_key_ms),
            cacheable_req,
        );

        row(
            "Average hit / miss",
            &format!("{} / {}", fmt_ms(avg_hit_ms), fmt_ms(avg_miss_ms)),
        );
        if detail || miss_total > 0 {
            sub_row(
                "avg key / rustc / publish",
                &format!(
                    "{} / {} / {}",
                    fmt_ms(avg_key_ms),
                    fmt_ms(avg_rustc_ms),
                    fmt_ms(avg_pub_ms)
                ),
            );
        }

        if c.saved_compile_ms > 0 {
            let net_saved = c.saved_compile_ms.saturating_sub(c.hit_elapsed_ms);
            row("Compile time saved (measured)", &fmt_ms(net_saved));
        } else if c.hits > 0 && avg_rustc_ms > 0 {
            let est = c
                .hits
                .saturating_mul(avg_rustc_ms)
                .saturating_sub(c.hit_elapsed_ms);
            row("Compile time saved (est.)", &format!("~{}", fmt_ms(est)));
        }

        let sc_total = c
            .stat_cache_hits
            .saturating_add(c.stat_cache_misses)
            .saturating_add(c.stat_cache_bypasses);
        if sc_total > 0 || detail {
            row(
                "Stat-hash cache lookups",
                &format!(
                    "{} hits / {} misses ({:.1}% hit, {} recent-bypass)",
                    fmt_num(c.stat_cache_hits),
                    fmt_num(c.stat_cache_misses),
                    pct(c.stat_cache_hits, c.stat_cache_hits.saturating_add(c.stat_cache_misses)),
                    fmt_num(c.stat_cache_bypasses),
                ),
            );
        }
        if c.mold_limited > 0 || detail {
            row("Mold thread-limited links", &fmt_num(c.mold_limited));
        }
        row(
            "Counters since",
            &format!(
                "{} ago (reset: cargo-cas-restore stats --zero)",
                fmt_age(now.saturating_sub(c.since_secs))
            ),
        );
        println!();
    } else {
        row(
            "Invocation counters",
            "none yet (will populate on next rustc invocation)",
        );
        println!();
    }

    row("Cache location", &cas_dir.display().to_string());
    if !snap.exists {
        row("Cache state", "store directory does not exist yet");
        return;
    }

    let cap_pct = pct(snap.bytes_total, snap.max_size);
    row(
        "Cache size",
        &format!(
            "{} / {} ({cap_pct:.1}%)",
            format_bytes(snap.bytes_total),
            format_bytes(snap.max_size)
        ),
    );
    let referenced_phys = snap.bytes_live.saturating_add(snap.bytes_referenced_cold);
    if snap.logical_bytes > 0 && referenced_phys > 0 {
        let dedup = snap.logical_bytes as f64 / referenced_phys as f64;
        sub_row(
            "logical referenced",
            &format!("{} ({dedup:.2}x dedup)", format_bytes(snap.logical_bytes)),
        );
    }
    sub_row(
        "live hardlinked (pinned)",
        &format!(
            "{} objects ({})",
            fmt_num(snap.objects_live),
            format_bytes(snap.bytes_live)
        ),
    );
    sub_row(
        "referenced (cold)",
        &format!(
            "{} objects ({})",
            fmt_num(snap.objects_referenced_cold),
            format_bytes(snap.bytes_referenced_cold)
        ),
    );
    sub_row(
        "reclaimable (past grace)",
        &format!(
            "{} objects ({})",
            fmt_num(snap.objects_reclaimable),
            format_bytes(snap.bytes_reclaimable)
        ),
    );
    if snap.objects_in_grace > 0 || detail {
        sub_row(
            &format!("in grace window (<{})", fmt_age(snap.grace_secs)),
            &format!(
                "{} objects ({})",
                fmt_num(snap.objects_in_grace),
                format_bytes(snap.bytes_in_grace)
            ),
        );
    }

    row(
        "Manifests",
        &format!(
            "{} ({} live, {} corrupt)",
            fmt_num(snap.manifests_total),
            fmt_num(snap.manifests_live),
            fmt_num(snap.manifests_corrupt)
        ),
    );
    if let (Some(oldest), Some(newest)) = (snap.oldest_manifest_secs, snap.newest_manifest_secs) {
        sub_row(
            "manifest age range",
            &format!(
                "newest {} ago, oldest {} ago",
                fmt_age(now.saturating_sub(newest)),
                fmt_age(now.saturating_sub(oldest))
            ),
        );
    }

    row("Objects", &fmt_num(snap.objects_total));
    let reflink_str = if snap.no_reflink_markers > 0 {
        "no (cached unsupported)"
    } else {
        "available / untested"
    };
    let sc_desc = if snap.stat_cache_total_slots > 0 {
        format!(
            "{} ({}/{} slots, {:.1}%)",
            format_bytes(snap.stat_cache_bytes),
            fmt_num(snap.stat_cache_used_slots as u64),
            fmt_num(snap.stat_cache_total_slots as u64),
            pct(snap.stat_cache_used_slots as u64, snap.stat_cache_total_slots as u64)
        )
    } else {
        "none".to_string()
    };
    row(
        "Toolchains cached",
        &format!(
            "{} (reflink: {reflink_str})",
            snap.toolchains.len()
        ),
    );
    row("Stat-hash cache file", &sc_desc);
    if snap.tmp_files > 0 || detail {
        row(
            "Temp files (tmp/)",
            &format!("{} ({})", fmt_num(snap.tmp_files), format_bytes(snap.tmp_bytes)),
        );
    }

    if let Some(c) = counters {
        if c.gc_runs > 0 {
            row(
                "Last GC",
                &format!(
                    "{} ago ({} manifests, {} objects, {} reclaimed, {}, {} total runs)",
                    fmt_age(now.saturating_sub(c.last_gc_secs)),
                    fmt_num(c.last_gc_manifests_removed),
                    fmt_num(c.last_gc_objects_removed),
                    format_bytes(c.last_gc_bytes_reclaimed),
                    fmt_ms(c.last_gc_elapsed_ms),
                    fmt_num(c.gc_runs),
                ),
            );
        }
    }

    if detail {
        println!();
        let allow_inc = env::var("CARGO_CAS_ALLOW_INCREMENTAL").unwrap_or_else(|_| "unset".into());
        let mat_pref = env::var("CARGO_CAS_MATERIALIZE").unwrap_or_else(|_| "auto".into());
        let disabled = env::var("CARGO_CAS_DISABLE").unwrap_or_else(|_| "unset".into());
        let log_env = env::var("CARGO_CAS_LOG").unwrap_or_else(|_| "unset".into());
        row(
            "Active env",
            &format!(
                "materialize={mat_pref}, allow_incremental={allow_inc}, disable={disabled}, log={log_env}"
            ),
        );

        if !snap.toolchains.is_empty() {
            println!();
            println!("Cached toolchains:");
            let mut idx = 0;
            while idx < snap.toolchains.len() {
                let tc = &snap.toolchains[idx];
                let mut count = 1usize;
                while idx + count < snap.toolchains.len() && &snap.toolchains[idx + count] == tc {
                    count += 1;
                }
                if count > 1 {
                    println!("  {tc} ({count} wrapper/compiler ids)");
                } else {
                    println!("  {tc}");
                }
                idx += count;
            }
        }

        if !snap.top_crates.is_empty() {
            println!();
            println!("Top crates by physical CAS footprint:");
            for (name, m_cnt, live_cnt, phys, logical) in &snap.top_crates {
                println!(
                    "  {:<28} {:>10} physical  ({:>10} logical, {} manifests, {} live)",
                    name,
                    format_bytes(*phys),
                    format_bytes(*logical),
                    fmt_num(*m_cnt),
                    fmt_num(*live_cnt),
                );
            }
        }
    }
}

fn print_json(cas_dir: &Path, snap: &StoreSnapshot, counters: Option<&StatsCounters>, detail: bool) {
    let mut out = String::from("{");
    // Preserve legacy top-level keys for backwards compatibility.
    out.push_str(&format!(
        "\"cas_dir\":{},\"manifests\":{},\"objects\":{},\"shared_objects\":{},\"allocated_bytes\":{}",
        json_escape(&cas_dir.to_string_lossy()),
        snap.manifests_total,
        snap.objects_total,
        snap.objects_live,
        snap.bytes_total,
    ));
    out.push_str(&format!(
        ",\"store\":{{\"exists\":{},\"max_size_bytes\":{},\"grace_secs\":{},\"logical_bytes\":{},\"manifests_live\":{},\"manifests_corrupt\":{},\"oldest_manifest_secs\":{},\"newest_manifest_secs\":{},\"objects_live\":{},\"bytes_live\":{},\"objects_referenced_cold\":{},\"bytes_referenced_cold\":{},\"objects_reclaimable\":{},\"bytes_reclaimable\":{},\"objects_in_grace\":{},\"bytes_in_grace\":{},\"toolchains_count\":{},\"stat_cache_bytes\":{},\"stat_cache_used_slots\":{},\"stat_cache_total_slots\":{},\"tmp_files\":{},\"tmp_bytes\":{},\"reflink_unsupported\":{}}}",
        snap.exists,
        snap.max_size,
        snap.grace_secs,
        snap.logical_bytes,
        snap.manifests_live,
        snap.manifests_corrupt,
        opt_u64_json(snap.oldest_manifest_secs),
        opt_u64_json(snap.newest_manifest_secs),
        snap.objects_live,
        snap.bytes_live,
        snap.objects_referenced_cold,
        snap.bytes_referenced_cold,
        snap.objects_reclaimable,
        snap.bytes_reclaimable,
        snap.objects_in_grace,
        snap.bytes_in_grace,
        snap.toolchains.len(),
        snap.stat_cache_bytes,
        snap.stat_cache_used_slots,
        snap.stat_cache_total_slots,
        snap.tmp_files,
        snap.tmp_bytes,
        snap.no_reflink_markers > 0,
    ));

    if let Some(c) = counters {
        out.push_str(&format!(
            ",\"counters\":{{\"since_secs\":{},\"hits\":{},\"misses\":{},\"miss_fails\":{},\"passthroughs\":{},\"materialize\":{{\"reflink\":{},\"hardlink\":{},\"copy\":{},\"fresh_mtime_fallbacks\":{},\"files\":{},\"bytes\":{}}},\"miss_causes\":{{\"no_action_key\":{},\"dep_file_mismatch\":{},\"env_dep_mismatch\":{},\"missing_object\":{},\"materialize_error\":{}}},\"publish\":{{\"ok\":{},\"skip_large_test\":{},\"skip_no_artifacts\":{},\"errors\":{},\"bytes\":{}}},\"passthrough_reasons\":{{\"disabled\":{},\"probe_or_print\":{},\"incremental\":{},\"no_dep_or_json\":{},\"out_dir_limit\":{},\"other\":{}}},\"timing_ms\":{{\"hit_total\":{},\"miss_total\":{},\"miss_rustc\":{},\"miss_publish\":{},\"hit_key\":{},\"miss_key\":{},\"saved_compile\":{}}},\"stat_cache\":{{\"hits\":{},\"misses\":{},\"bypasses\":{}}},\"mold_limited\":{},\"gc\":{{\"runs\":{},\"last_secs\":{},\"last_manifests_removed\":{},\"last_objects_removed\":{},\"last_bytes_reclaimed\":{},\"last_elapsed_ms\":{}}}}}",
            c.since_secs,
            c.hits,
            c.misses,
            c.miss_fails,
            c.passthroughs,
            c.mat_reflink,
            c.mat_hardlink,
            c.mat_copy,
            c.mat_fresh_mtime_fallback,
            c.hit_files_materialized,
            c.hit_bytes_materialized,
            c.miss_no_action_key,
            c.miss_dep_file_mismatch,
            c.miss_env_dep_mismatch,
            c.miss_missing_object,
            c.miss_materialize_err,
            c.pub_ok,
            c.pub_skip_large_test,
            c.pub_skip_no_artifacts,
            c.pub_err,
            c.pub_bytes,
            c.pt_disabled,
            c.pt_probe_print,
            c.pt_incremental,
            c.pt_no_dep_or_json,
            c.pt_out_dir_limit,
            c.pt_other,
            c.hit_elapsed_ms,
            c.miss_elapsed_ms,
            c.miss_rustc_ms,
            c.miss_publish_ms,
            c.hit_key_ms,
            c.miss_key_ms,
            c.saved_compile_ms,
            c.stat_cache_hits,
            c.stat_cache_misses,
            c.stat_cache_bypasses,
            c.mold_limited,
            c.gc_runs,
            c.last_gc_secs,
            c.last_gc_manifests_removed,
            c.last_gc_objects_removed,
            c.last_gc_bytes_reclaimed,
            c.last_gc_elapsed_ms,
        ));
    } else {
        out.push_str(",\"counters\":null");
    }

    if detail {
        out.push_str(",\"toolchains\":[");
        for (idx, tc) in snap.toolchains.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str(&json_escape(tc));
        }
        out.push_str("],\"top_crates\":[");
        for (idx, (name, m_cnt, live_cnt, phys, logical)) in snap.top_crates.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str(&format!(
                "{{\"crate\":{},\"manifests\":{},\"live_manifests\":{},\"physical_bytes\":{},\"logical_bytes\":{}}}",
                json_escape(name),
                m_cnt,
                live_cnt,
                phys,
                logical
            ));
        }
        out.push(']');
    }

    out.push('}');
    println!("{out}");
}

fn opt_u64_json(v: Option<u64>) -> String {
    v.map_or_else(|| "null".to_string(), |n| n.to_string())
}

fn row(label: &str, value: &str) {
    println!("{label:<32} {value}");
}

fn sub_row(label: &str, value: &str) {
    println!("  {label:<30} {value}");
}

fn pct(num: u64, den: u64) -> f64 {
    if den == 0 {
        0.0
    } else {
        (num as f64 / den as f64) * 100.0
    }
}

fn avg(sum: u64, count: u64) -> u64 {
    sum.checked_div(count).unwrap_or(0)
}

fn fmt_num(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, ch) in s.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out.chars().rev().collect()
}

fn fmt_ms(ms: u64) -> String {
    if ms < 1_000 {
        format!("{ms} ms")
    } else if ms < 60_000 {
        format!("{:.2} s", ms as f64 / 1_000.0)
    } else if ms < 3_600_000 {
        let secs = ms / 1_000;
        format!("{}m {:02}s", secs / 60, secs % 60)
    } else {
        let secs = ms / 1_000;
        format!("{}h {:02}m {:02}s", secs / 3600, (secs % 3600) / 60, secs % 60)
    }
}

fn fmt_age(secs: u64) -> String {
    if secs < 60 {
        format!("{secs}s")
    } else if secs < 3600 {
        format!("{}m {}s", secs / 60, secs % 60)
    } else if secs < 86_400 {
        format!("{}h {}m", secs / 3600, (secs % 3600) / 60)
    } else {
        format!("{}d {}h", secs / 86_400, (secs % 86_400) / 3600)
    }
}

fn nlink_from_meta(meta: &fs::Metadata) -> u64 {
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

fn mtime_secs_from_meta(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counters_roundtrip_and_reset() {
        let dir = env::temp_dir().join(format!("cas-stats-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        record_invocation(
            &dir,
            &InvocationRecord {
                kind: InvocationKind::Hit {
                    mode: Some(MaterializeMode::Hardlink),
                    fresh_mtime_fallbacks: 1,
                    files: 3,
                    bytes: 4096,
                    saved_compile_ms: 1500,
                    key_ms: 4,
                    elapsed_ms: 9,
                },
                stat_cache_hits: 5,
                stat_cache_misses: 1,
                stat_cache_bypasses: 0,
            },
        );
        record_invocation(
            &dir,
            &InvocationRecord {
                kind: InvocationKind::Miss {
                    cause: MissCause::DepFileMismatch,
                    publish: PublishOutcome::SkippedLargeTest,
                    published_bytes: 0,
                    key_ms: 6,
                    rustc_ms: 2100,
                    publish_ms: 2,
                    elapsed_ms: 2110,
                    mold_limited: true,
                },
                stat_cache_hits: 2,
                stat_cache_misses: 3,
                stat_cache_bypasses: 1,
            },
        );
        record_gc(
            &dir,
            &GcRecord {
                manifests_removed: 4,
                objects_removed: 9,
                bytes_reclaimed: 1024 * 1024,
                elapsed_ms: 35,
            },
        );

        let c = read_counters(&dir).unwrap();
        assert_eq!(c.hits, 1);
        assert_eq!(c.misses, 1);
        assert_eq!(c.mat_hardlink, 1);
        assert_eq!(c.mat_fresh_mtime_fallback, 1);
        assert_eq!(c.hit_files_materialized, 3);
        assert_eq!(c.hit_bytes_materialized, 4096);
        assert_eq!(c.saved_compile_ms, 1500);
        assert_eq!(c.miss_dep_file_mismatch, 1);
        assert_eq!(c.pub_skip_large_test, 1);
        assert_eq!(c.mold_limited, 1);
        assert_eq!(c.stat_cache_hits, 7);
        assert_eq!(c.stat_cache_misses, 4);
        assert_eq!(c.stat_cache_bypasses, 1);
        assert_eq!(c.gc_runs, 1);
        assert_eq!(c.last_gc_objects_removed, 9);

        // Reset zeroes invocation counters but preserves GC metadata.
        let fresh = reset_counters(&dir).unwrap();
        assert_eq!(fresh.hits, 0);
        assert_eq!(fresh.misses, 0);
        assert_eq!(fresh.gc_runs, 1);
        assert_eq!(fresh.last_gc_objects_removed, 9);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn format_helpers_behave() {
        assert_eq!(fmt_num(0), "0");
        assert_eq!(fmt_num(999), "999");
        assert_eq!(fmt_num(12_345), "12,345");
        assert_eq!(fmt_num(1_234_567), "1,234,567");
        assert_eq!(fmt_ms(42), "42 ms");
        assert_eq!(fmt_ms(2450), "2.45 s");
        assert_eq!(fmt_ms(125_000), "2m 05s");
        assert_eq!(fmt_age(45), "45s");
        assert_eq!(fmt_age(3660), "1h 1m");
    }
}
