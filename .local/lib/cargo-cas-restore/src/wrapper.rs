use std::collections::BTreeMap;
use std::env;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::depinfo::parse_dep_info;
use crate::fs_ops::{
    is_executable, materialize_object, publish_object, touch_mtime, unlink_stale_outputs,
    write_file_atomic, FileLock, MaterializeMode, MaterializePref,
};
use crate::manifest::{
    json_escape, parse_artifact_messages, Manifest, OutputEntry, MANIFEST_VERSION,
};
use crate::sha256::{hash_bytes, hash_file, Sha256, StatHashCache};
use crate::stats::{
    record_invocation, InvocationKind, InvocationRecord, MissCause, PassthroughKind,
    PublishOutcome,
};

const MAX_OUT_DIR_HASH_BYTES: u64 = 128 * 1024 * 1024;
const MAX_OUT_DIR_HASH_FILES: usize = 2048;

pub fn default_cas_dir() -> PathBuf {
    if let Ok(dir) = env::var("CARGO_CAS_DIR") {
        if !dir.is_empty() {
            return PathBuf::from(dir);
        }
    }
    if let Ok(xdg) = env::var("XDG_CACHE_HOME") {
        if !xdg.is_empty() {
            return PathBuf::from(xdg).join("rust").join("cas");
        }
    }
    let home = env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    PathBuf::from(home).join(".cache").join("rust").join("cas")
}

pub fn run_wrapper(raw_args: &[String]) -> i32 {
    if raw_args.is_empty() {
        eprintln!("cargo-cas-restore: missing rustc path");
        return 2;
    }
    let start = Instant::now();
    let compiler = &raw_args[0];
    let (nested_compiler, rustc_args): (Option<&str>, &[String]) = if raw_args.len() >= 2
        && !is_rustc_binary(compiler)
        && is_rustc_binary(&raw_args[1])
    {
        (Some(raw_args[1].as_str()), &raw_args[2..])
    } else {
        (None, &raw_args[1..])
    };

    let cas_dir = default_cas_dir();
    if env::var("CARGO_CAS_DISABLE").ok().as_deref() == Some("1") {
        return passthrough(&cas_dir, compiler, nested_compiler, rustc_args, "disabled", start, None);
    }

    let allow_incremental = allow_incremental_cache();
    let parsed = match parse_invocation(rustc_args, allow_incremental) {
        Ok(p) => p,
        Err(reason) => {
            return passthrough(&cas_dir, compiler, nested_compiler, rustc_args, reason, start, None);
        }
    };

    let lock_path = cas_dir.join("gc.lock");
    let pref = MaterializePref::from_env();
    let norm = PathNorm::detect(&parsed);

    // Optionally inject canonical --remap-path-prefix for workspace/OUT_DIR parity across worktrees.
    let mut effective_args: Vec<String> = Vec::with_capacity(rustc_args.len() + 2);
    if let Some(ref remap_ws) = norm.remap_workspace_arg {
        if !rustc_args.iter().any(|a| a == remap_ws) {
            effective_args.push(remap_ws.clone());
        }
    }
    if let Some(ref remap_out) = norm.remap_out_dir_arg {
        if !rustc_args.iter().any(|a| a == remap_out) {
            effective_args.push(remap_out.clone());
        }
    }
    effective_args.extend(rustc_args.iter().cloned());

    let key_start = Instant::now();
    let compiler_id = match get_compiler_identity(&cas_dir, compiler, nested_compiler) {
        Ok(id) => id,
        Err(_) => {
            return passthrough(&cas_dir, compiler, nested_compiler, &effective_args, "compiler_id", start, None);
        }
    };

    let stat_cache = StatHashCache::open(&cas_dir);
    let action_key = match compute_action_key(
        &compiler_id,
        &effective_args,
        &norm,
        &stat_cache,
        parsed.uses_extern_metadata_only,
    ) {
        Ok(k) => k,
        Err(reason) => {
            return passthrough(
                &cas_dir,
                compiler,
                nested_compiler,
                &effective_args,
                reason,
                start,
                Some(&stat_cache),
            );
        }
    };
    let key_ms = key_start.elapsed().as_millis() as u64;

    let manifest_dir = cas_dir
        .join("manifests")
        .join(&action_key[..2])
        .join(&action_key);

    // Phase 1: Short shared-lock lookup and materialization.
    let newest_input_mtime = compute_newest_input_mtime(&effective_args, &norm);
    let miss_cause = {
        let _lock = FileLock::shared(&lock_path).ok();
        match try_restore(&cas_dir, &manifest_dir, &norm, pref, newest_input_mtime, &stat_cache) {
            Ok(hit) => {
                let elapsed_ms = start.elapsed().as_millis() as u64;
                let (sc_hits, sc_misses, sc_bypasses) = stat_cache.stats();
                record_invocation(
                    &cas_dir,
                    &InvocationRecord {
                        kind: InvocationKind::Hit {
                            mode: hit.mat_mode,
                            fresh_mtime_fallbacks: hit.fresh_mtime_fallbacks,
                            files: hit.mat_count as u64,
                            bytes: hit.mat_bytes,
                            saved_compile_ms: hit.saved_compile_ms,
                            key_ms,
                            elapsed_ms,
                        },
                        stat_cache_hits: sc_hits,
                        stat_cache_misses: sc_misses,
                        stat_cache_bypasses: sc_bypasses,
                    },
                );
                log_event(
                    "hit",
                    parsed.crate_name.as_deref().unwrap_or("unknown"),
                    &action_key,
                    hit.mat_count,
                    hit.mat_mode.map(|m| m.as_str()).unwrap_or("none"),
                    "",
                    elapsed_ms,
                );
                return 0;
            }
            Err(cause) => cause,
        }
    };

    // Phase 2: Cache miss. Unlink any pre-existing read-only or multi-linked outputs so rustc
    // never hits EACCES or mutates a shared CAS inode in place. Lock is NOT held during rustc.
    unlink_stale_outputs(
        parsed.out_dir.as_deref(),
        parsed.explicit_o.as_deref(),
        parsed.crate_name.as_deref(),
        parsed.extra_filename.as_deref(),
    );

    let rustc_start = Instant::now();
    let (mut cmd, mold_limited) = compiler_command(compiler, nested_compiler, &effective_args);
    let output = match cmd.output() {
        Ok(o) => o,
        Err(e) => {
            eprintln!("cargo-cas-restore: failed to spawn {compiler}: {e}");
            return 1;
        }
    };
    let rustc_ms = rustc_start.elapsed().as_millis() as u64;

    let _ = io::stdout().write_all(&output.stdout);
    let _ = io::stderr().write_all(&output.stderr);
    let code = output.status.code().unwrap_or(1);
    if code != 0 {
        let elapsed_ms = start.elapsed().as_millis() as u64;
        let (sc_hits, sc_misses, sc_bypasses) = stat_cache.stats();
        record_invocation(
            &cas_dir,
            &InvocationRecord {
                kind: InvocationKind::MissFail {
                    cause: miss_cause,
                    key_ms,
                    rustc_ms,
                    elapsed_ms,
                    mold_limited,
                },
                stat_cache_hits: sc_hits,
                stat_cache_misses: sc_misses,
                stat_cache_bypasses: sc_bypasses,
            },
        );
        log_event(
            "miss_fail",
            parsed.crate_name.as_deref().unwrap_or("unknown"),
            &action_key,
            0,
            "none",
            "rustc_failed",
            elapsed_ms,
        );
        return code;
    }

    // Phase 3: Short shared-lock publish of newly built artifacts.
    let stdout_str = String::from_utf8_lossy(&output.stdout);
    let stderr_str = String::from_utf8_lossy(&output.stderr);
    let publish_start = Instant::now();
    let publish_res = {
        let _lock = FileLock::shared(&lock_path).ok();
        publish_artifacts(
            &cas_dir,
            &manifest_dir,
            &parsed,
            &norm,
            &stdout_str,
            &stderr_str,
            pref,
            &stat_cache,
            rustc_ms,
        )
    };
    let publish_ms = publish_start.elapsed().as_millis() as u64;
    let (note, publish_outcome, published_bytes) = match publish_res {
        Ok(bytes) => ("published", PublishOutcome::Published, bytes),
        Err("large_test_binary") => ("large_test_binary", PublishOutcome::SkippedLargeTest, 0),
        Err("no_artifacts_emitted") => ("no_artifacts_emitted", PublishOutcome::SkippedNoArtifacts, 0),
        Err(reason) => (reason, PublishOutcome::Error, 0),
    };
    let elapsed_ms = start.elapsed().as_millis() as u64;
    let (sc_hits, sc_misses, sc_bypasses) = stat_cache.stats();
    record_invocation(
        &cas_dir,
        &InvocationRecord {
            kind: InvocationKind::Miss {
                cause: miss_cause,
                publish: publish_outcome,
                published_bytes,
                key_ms,
                rustc_ms,
                publish_ms,
                elapsed_ms,
                mold_limited,
            },
            stat_cache_hits: sc_hits,
            stat_cache_misses: sc_misses,
            stat_cache_bypasses: sc_bypasses,
        },
    );
    log_event(
        "miss",
        parsed.crate_name.as_deref().unwrap_or("unknown"),
        &action_key,
        0,
        "none",
        note,
        elapsed_ms,
    );
    0
}

fn is_rustc_binary(path: &str) -> bool {
    let name = Path::new(path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(path);
    name == "rustc" || name == "rustc.exe"
}

fn compiler_command(compiler: &str, nested: Option<&str>, args: &[String]) -> (Command, bool) {
    let mut cmd = Command::new(compiler);
    cmd.args(nested).args(args);
    // Link scheduling belongs outside both Cargo fingerprints and CAS keys.
    // Respect the last linker selection and explicit thread settings.
    let mold_limited = args.iter().rev().find_map(|arg| {
        arg.strip_prefix("link-arg=-fuse-ld=")
            .or_else(|| arg.strip_prefix("-Clink-arg=-fuse-ld="))
    }) == Some("mold")
        && !args.iter().any(|arg| {
            arg.contains("--thread-count") || arg.contains("--threads") || arg.contains("--no-threads")
        });
    if mold_limited {
        cmd.arg("-Clink-arg=-Wl,--thread-count=4");
    }
    (cmd, mold_limited)
}

fn passthrough(
    cas_dir: &Path,
    compiler: &str,
    nested_compiler: Option<&str>,
    args: &[String],
    reason: &str,
    start: Instant,
    stat_cache: Option<&StatHashCache>,
) -> i32 {
    let crate_name = extract_crate_name(args).unwrap_or_else(|| "unknown".to_string());
    let (mut cmd, mold_limited) = compiler_command(compiler, nested_compiler, args);
    cmd.stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    let code = match cmd.status() {
        Ok(s) => s.code().unwrap_or(1),
        Err(e) => {
            eprintln!("cargo-cas-restore: failed to spawn {compiler}: {e}");
            1
        }
    };
    let (sc_hits, sc_misses, sc_bypasses) = stat_cache.map(|s| s.stats()).unwrap_or((0, 0, 0));
    record_invocation(
        cas_dir,
        &InvocationRecord {
            kind: InvocationKind::Passthrough {
                kind: PassthroughKind::from_reason(reason),
                mold_limited,
            },
            stat_cache_hits: sc_hits,
            stat_cache_misses: sc_misses,
            stat_cache_bypasses: sc_bypasses,
        },
    );
    log_event(
        "passthrough",
        &crate_name,
        "",
        0,
        "none",
        reason,
        start.elapsed().as_millis() as u64,
    );
    code
}

fn extract_crate_name(args: &[String]) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--crate-name" && i + 1 < args.len() {
            return Some(args[i + 1].clone());
        }
        if let Some(v) = args[i].strip_prefix("--crate-name=") {
            return Some(v.to_string());
        }
        i += 1;
    }
    None
}

struct ParsedInvocation {
    crate_name: Option<String>,
    out_dir: Option<PathBuf>,
    explicit_o: Option<PathBuf>,
    extra_filename: Option<String>,
    is_test: bool,
    uses_extern_metadata_only: bool,
}

fn allow_incremental_cache() -> bool {
    matches!(
        env::var("CARGO_CAS_ALLOW_INCREMENTAL")
            .ok()
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("1" | "true" | "cache")
    )
}

fn parse_invocation(
    args: &[String],
    allow_incremental: bool,
) -> Result<ParsedInvocation, &'static str> {
    let mut crate_name: Option<String> = None;
    let mut out_dir: Option<PathBuf> = None;
    let mut explicit_o: Option<PathBuf> = None;
    let mut extra_filename: Option<String> = None;
    let mut has_dep_info_emit = false;
    let mut has_link_emit = false;
    let mut has_json_artifacts = false;
    let mut has_test_flag = false;
    let mut crate_types: Vec<String> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "-vV" || a == "-V" || a == "--version" || a == "-h" || a == "--help" || a == "-" {
            return Err("probe_flag");
        }
        if a == "--print" || a.starts_with("--print=") || a == "--explain" || a.starts_with("--explain=") {
            return Err("print_flag");
        }
        if a == "--test" {
            has_test_flag = true;
            i += 1;
            continue;
        }
        if a == "--crate-type" && i + 1 < args.len() {
            for ct in args[i + 1].split(',') {
                if !ct.is_empty() {
                    crate_types.push(ct.to_string());
                }
            }
            i += 2;
            continue;
        }
        if let Some(v) = a.strip_prefix("--crate-type=") {
            for ct in v.split(',') {
                if !ct.is_empty() {
                    crate_types.push(ct.to_string());
                }
            }
            i += 1;
            continue;
        }
        if a == "-C" && i + 1 < args.len() {
            let val = args[i + 1].as_str();
            if !allow_incremental && val.starts_with("incremental=") {
                return Err("incremental");
            }
            if let Some(ef) = val.strip_prefix("extra-filename=") {
                extra_filename = Some(ef.to_string());
            }
            i += 2;
            continue;
        }
        if let Some(val) = a.strip_prefix("-C") {
            if !allow_incremental && val.starts_with("incremental=") {
                return Err("incremental");
            }
            if let Some(ef) = val.strip_prefix("extra-filename=") {
                extra_filename = Some(ef.to_string());
            }
        }
        if a == "--crate-name" && i + 1 < args.len() {
            crate_name = Some(args[i + 1].clone());
            i += 2;
            continue;
        }
        if let Some(v) = a.strip_prefix("--crate-name=") {
            crate_name = Some(v.to_string());
        }
        if a == "--out-dir" && i + 1 < args.len() {
            out_dir = Some(PathBuf::from(&args[i + 1]));
            i += 2;
            continue;
        }
        if let Some(v) = a.strip_prefix("--out-dir=") {
            out_dir = Some(PathBuf::from(v));
        }
        if a == "-o" && i + 1 < args.len() {
            explicit_o = Some(PathBuf::from(&args[i + 1]));
            i += 2;
            continue;
        }
        if let Some(v) = a.strip_prefix("--emit=") {
            for part in v.split(',') {
                if part == "dep-info" || part.starts_with("dep-info=") {
                    has_dep_info_emit = true;
                }
                if part == "link" || part.starts_with("link=") {
                    has_link_emit = true;
                }
            }
        } else if a == "--emit" && i + 1 < args.len() {
            for part in args[i + 1].split(',') {
                if part == "dep-info" || part.starts_with("dep-info=") {
                    has_dep_info_emit = true;
                }
                if part == "link" || part.starts_with("link=") {
                    has_link_emit = true;
                }
            }
            i += 2;
            continue;
        }
        if let Some(v) = a.strip_prefix("--json=") {
            if v.split(',').any(|p| p == "artifacts") {
                has_json_artifacts = true;
            }
        } else if a == "--json" && i + 1 < args.len() {
            if args[i + 1].split(',').any(|p| p == "artifacts") {
                has_json_artifacts = true;
            }
            i += 2;
            continue;
        }
        i += 1;
    }

    if crate_name.as_deref() == Some("___") {
        return Err("probe_crate");
    }
    if !has_dep_info_emit {
        return Err("no_dep_info");
    }
    if !has_json_artifacts {
        return Err("no_json_artifacts");
    }
    if out_dir.is_none() && explicit_o.is_none() {
        return Err("no_out_dir");
    }
    // Non-linking library/check compilations only read metadata from upstream --extern
    // crates (the same invariant Cargo's pipelining relies on).
    let uses_extern_metadata_only = !has_test_flag
        && (!has_link_emit
            || (!crate_types.is_empty()
                && crate_types.iter().all(|ct| ct == "lib" || ct == "rlib")));
    Ok(ParsedInvocation {
        crate_name,
        out_dir,
        explicit_o,
        extra_filename,
        is_test: has_test_flag,
        uses_extern_metadata_only,
    })
}

struct PathNorm {
    target_root: Option<String>,
    workspace_root: Option<String>,
    out_dir_env: Option<String>,
    cargo_home: Option<String>,
    remap_workspace_arg: Option<String>,
    remap_out_dir_arg: Option<String>,
    pairs_desc: Vec<(String, &'static str)>,
}

impl PathNorm {
    fn detect(parsed: &ParsedInvocation) -> Self {
        let cargo_home = env::var("CARGO_HOME")
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                env::var("HOME")
                    .ok()
                    .map(|h| PathBuf::from(h).join(".cargo").to_string_lossy().into_owned())
            })
            .map(|s| trim_trailing_slash(&s));

        let target_root = parsed
            .out_dir
            .as_deref()
            .or_else(|| parsed.explicit_o.as_deref().and_then(Path::parent))
            .map(find_target_root)
            .map(|p| trim_trailing_slash(&p.to_string_lossy()));

        let out_dir_env = env::var("OUT_DIR")
            .ok()
            .filter(|s| !s.is_empty() && s.starts_with('/'))
            .map(|s| trim_trailing_slash(&s));

        let manifest_dir = env::var("CARGO_MANIFEST_DIR").ok().filter(|s| !s.is_empty());
        let is_external = match (&manifest_dir, &cargo_home) {
            (Some(md), Some(ch)) => {
                md.starts_with(&format!("{ch}/registry/")) || md.starts_with(&format!("{ch}/git/"))
            }
            _ => false,
        };

        let workspace_root = if is_external {
            env::current_dir()
                .ok()
                .map(|p| trim_trailing_slash(&p.to_string_lossy()))
        } else {
            manifest_dir
                .as_deref()
                .map(Path::new)
                .and_then(find_workspace_root)
                .or_else(|| env::current_dir().ok())
                .map(|p| trim_trailing_slash(&p.to_string_lossy()))
        };

        let pkg_id = match (env::var("CARGO_PKG_NAME").ok(), env::var("CARGO_PKG_VERSION").ok()) {
            (Some(n), Some(v)) if !n.is_empty() && !v.is_empty() => Some(format!("{n}-{v}")),
            _ => None,
        };
        let remap_workspace_arg = if !is_external {
            workspace_root
                .as_ref()
                .map(|ws| format!("--remap-path-prefix={ws}=/checkout"))
        } else {
            None
        };
        let remap_out_dir_arg = match (&out_dir_env, &pkg_id) {
            (Some(od), Some(pkg)) => Some(format!("--remap-path-prefix={od}=/cargo-generated/{pkg}")),
            _ => None,
        };

        let mut pairs: Vec<(String, &'static str)> = Vec::new();
        if let Some(ref s) = out_dir_env {
            pairs.push((s.clone(), "<OUT_DIR>"));
        }
        if let Some(ref s) = target_root {
            pairs.push((s.clone(), "<TARGET_ROOT>"));
        }
        if let Some(ref s) = workspace_root {
            pairs.push((s.clone(), "<WORKSPACE_ROOT>"));
        }
        if let Some(ref s) = cargo_home {
            pairs.push((s.clone(), "<CARGO_HOME>"));
        }
        pairs.sort_by_key(|a| std::cmp::Reverse(a.0.len()));

        Self {
            target_root,
            workspace_root,
            out_dir_env,
            cargo_home,
            remap_workspace_arg,
            remap_out_dir_arg,
            pairs_desc: pairs,
        }
    }

    fn normalize(&self, s: &str) -> String {
        let mut out = s.to_string();
        for (prefix, token) in &self.pairs_desc {
            if !prefix.is_empty() && out.contains(prefix.as_str()) {
                out = out.replace(prefix.as_str(), token);
            }
        }
        out
    }

    fn denormalize(&self, s: &str) -> Option<String> {
        let mut out = s.to_string();
        if out.contains("<OUT_DIR>") {
            let val = self.out_dir_env.as_deref()?;
            out = out.replace("<OUT_DIR>", val);
        }
        if out.contains("<TARGET_ROOT>") {
            let val = self.target_root.as_deref()?;
            out = out.replace("<TARGET_ROOT>", val);
        }
        if out.contains("<WORKSPACE_ROOT>") {
            let val = self.workspace_root.as_deref()?;
            out = out.replace("<WORKSPACE_ROOT>", val);
        }
        if out.contains("<CARGO_HOME>") {
            let val = self.cargo_home.as_deref()?;
            out = out.replace("<CARGO_HOME>", val);
        }
        Some(out)
    }
}

fn trim_trailing_slash(s: &str) -> String {
    if s.len() > 1 {
        s.trim_end_matches('/').to_string()
    } else {
        s.to_string()
    }
}

fn find_target_root(out_dir: &Path) -> PathBuf {
    let mut cur = out_dir;
    for _ in 0..6 {
        if cur.join("CACHEDIR.TAG").exists() || cur.join(".rustc_info.json").exists() {
            return cur.to_path_buf();
        }
        match cur.parent() {
            Some(p) if p != cur => cur = p,
            _ => break,
        }
    }
    out_dir.to_path_buf()
}

fn find_workspace_root(start: &Path) -> Option<PathBuf> {
    let home = env::var("HOME").ok().map(PathBuf::from);
    let mut cur = start;
    loop {
        if Some(cur) == home.as_deref() || cur == Path::new("/") || cur == Path::new("/tmp") {
            return None;
        }
        if cur.join(".git").exists() || cur.join("Cargo.lock").exists() {
            return Some(cur.to_path_buf());
        }
        match cur.parent() {
            Some(p) if p != cur => cur = p,
            _ => return None,
        }
    }
}

fn get_compiler_identity(
    cas_dir: &Path,
    compiler: &str,
    nested: Option<&str>,
) -> io::Result<String> {
    let mut h = Sha256::new();
    hash_binary_meta(&mut h, compiler)?;
    if let Some(n) = nested {
        hash_binary_meta(&mut h, n)?;
    }
    let meta_key = h.finalize_hex();
    let cache_path = cas_dir.join("rustc-id").join(&meta_key);
    if let Ok(cached) = fs::read_to_string(&cache_path) {
        if !cached.is_empty() {
            return Ok(cached);
        }
    }
    let mut cmd = Command::new(compiler);
    if let Some(n) = nested {
        cmd.arg(n);
    }
    let out = cmd.arg("-vV").output()?;
    if !out.status.success() {
        return Err(io::Error::other("rustc -vV failed"));
    }
    let id = format!("{meta_key}\n{}", String::from_utf8_lossy(&out.stdout));
    let _ = write_file_atomic(&cache_path, id.as_bytes());
    Ok(id)
}

fn hash_binary_meta(h: &mut Sha256, bin: &str) -> io::Result<()> {
    let path = resolve_executable(bin)?;
    let meta = fs::metadata(&path)?;
    h.update_str(&path.to_string_lossy());
    h.update(&meta.len().to_le_bytes());
    if let Ok(mtime) = meta.modified() {
        if let Ok(dur) = mtime.duration_since(UNIX_EPOCH) {
            h.update(&dur.as_secs().to_le_bytes());
            h.update(&dur.subsec_nanos().to_le_bytes());
        }
    }
    Ok(())
}

fn resolve_executable(bin: &str) -> io::Result<PathBuf> {
    let p = Path::new(bin);
    if p.components().count() > 1 {
        return fs::canonicalize(p).or_else(|_| Ok(p.to_path_buf()));
    }
    if let Ok(path_var) = env::var("PATH") {
        for dir in env::split_paths(&path_var) {
            let cand = dir.join(bin);
            if cand.is_file() {
                return fs::canonicalize(&cand).or(Ok(cand));
            }
        }
    }
    Err(io::Error::new(io::ErrorKind::NotFound, bin))
}

fn compute_action_key(
    compiler_id: &str,
    args: &[String],
    norm: &PathNorm,
    stat_cache: &StatHashCache,
    prefer_rmeta: bool,
) -> Result<String, &'static str> {
    let mut h = Sha256::new();
    h.update_str("cargo-cas-restore-v1");
    h.update_str(compiler_id);

    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        // Ignore -C incremental=<dir> when hashing so incremental and non-incremental
        // builds share CAS entries; on a miss rustc still receives the original flag.
        if arg == "-C" && i + 1 < args.len() && args[i + 1].starts_with("incremental=") {
            i += 2;
            continue;
        }
        if arg.starts_with("-Cincremental=") {
            i += 1;
            continue;
        }
        if arg == "--extern" && i + 1 < args.len() {
            h.update_str("--extern");
            hash_extern_spec(&mut h, &args[i + 1], norm, stat_cache, prefer_rmeta)?;
            i += 2;
            continue;
        }
        if let Some(spec) = arg.strip_prefix("--extern=") {
            h.update_str("--extern");
            hash_extern_spec(&mut h, spec, norm, stat_cache, prefer_rmeta)?;
            i += 1;
            continue;
        }
        if let Some(resp_path) = arg.strip_prefix('@') {
            let raw = fs::read_to_string(resp_path).map_err(|_| "response_file")?;
            h.update_str("@response");
            h.update_str(&norm.normalize(&raw));
            i += 1;
            continue;
        }
        h.update_str(&norm.normalize(arg));
        i += 1;
    }

    // Hash compile-relevant env vars in deterministic sorted order.
    let mut envs: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in env::vars() {
        if is_compile_relevant_env(&k) {
            envs.insert(k, norm.normalize(&v));
        }
    }
    for (k, v) in envs {
        h.update_str("ENV");
        h.update_str(&k);
        h.update_str(&v);
    }

    // Hash OUT_DIR generated files (build.rs outputs) so changes invalidate the key.
    if let Some(ref out_dir) = norm.out_dir_env {
        hash_out_dir_contents(&mut h, Path::new(out_dir), stat_cache)?;
    }

    Ok(h.finalize_hex())
}

fn hash_extern_spec(
    h: &mut Sha256,
    spec: &str,
    norm: &PathNorm,
    stat_cache: &StatHashCache,
    prefer_rmeta: bool,
) -> Result<(), &'static str> {
    if let Some((lhs, path_str)) = spec.split_once('=') {
        h.update_str(lhs);
        let path = Path::new(path_str);
        // For library/check compilations that only consume upstream metadata, hash the
        // sibling .rmeta when Cargo passes a .rlib so pipelined (.rmeta) and non-pipelined
        // (.rlib) builds share keys and non-deterministic incremental .rlib archives do not
        // cascade cache misses downstream.
        let hash_path = if prefer_rmeta
            && path.extension().and_then(|e| e.to_str()) == Some("rlib")
        {
            let rmeta = path.with_extension("rmeta");
            if rmeta.is_file() {
                rmeta
            } else {
                path.to_path_buf()
            }
        } else {
            path.to_path_buf()
        };
        let (file_hash, _) = stat_cache
            .hash_file(&hash_path, true)
            .map_err(|_| "extern_missing")?;
        h.update_str(&file_hash);
    } else {
        h.update_str(&norm.normalize(spec));
    }
    Ok(())
}

fn is_compile_relevant_env(k: &str) -> bool {
    if k.starts_with("DEP_") || k.starts_with("RUSTC_") {
        return true;
    }
    if k.starts_with("CARGO_") {
        // Exclude non-compile Cargo orchestration / terminal / wrapper env vars.
        // CARGO_PRIMARY_PACKAGE flips between -p selection and transitive dependency
        // builds; any crate reading option_env!("CARGO_PRIMARY_PACKAGE") is still
        // tracked via rustc's # env-dep in verify_manifest.
        if k.starts_with("CARGO_CAS_")
            || k.starts_with("CARGO_TERM_")
            || matches!(
                k,
                "CARGO_HOME"
                    | "CARGO_TARGET_DIR"
                    | "CARGO_BUILD_JOBS"
                    | "CARGO_MAKEFLAGS"
                    | "CARGO_ENCODED_RUSTFLAGS"
                    | "CARGO_CFG_TARGET_ARCH"
                    | "CARGO_INCREMENTAL"
                    | "CARGO_MANIFEST_DIR"
                    | "CARGO_MANIFEST_PATH"
                    | "CARGO_PRIMARY_PACKAGE"
            )
        {
            return false;
        }
        return true;
    }
    matches!(
        k,
        "OUT_DIR" | "TARGET" | "HOST" | "OPT_LEVEL" | "DEBUG" | "PROFILE" | "RUSTFLAGS"
    )
}

fn hash_out_dir_contents(
    h: &mut Sha256,
    out_dir: &Path,
    stat_cache: &StatHashCache,
) -> Result<(), &'static str> {
    if !out_dir.is_dir() {
        return Ok(());
    }
    let mut files: Vec<PathBuf> = Vec::new();
    collect_files_recursive(out_dir, &mut files, MAX_OUT_DIR_HASH_FILES)?;
    files.sort();
    let mut total_bytes = 0u64;
    h.update_str("OUT_DIR_FILES");
    for f in files {
        // Build scripts like eyre/autocfg compile probe.rs into $OUT_DIR/*.rmeta
        // without --remap-path-prefix, embedding the worktree path into a leftover
        // artifact that rustc never reads. Skip .rmeta so those crates hit across worktrees.
        if f.extension().and_then(|e| e.to_str()) == Some("rmeta") {
            continue;
        }
        let rel = f
            .strip_prefix(out_dir)
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let (digest, size) = stat_cache.hash_file(&f, false).map_err(|_| "out_dir_read")?;
        total_bytes = total_bytes.saturating_add(size);
        if total_bytes > MAX_OUT_DIR_HASH_BYTES {
            return Err("out_dir_too_large");
        }
        h.update_str(&rel);
        h.update_str(&digest);
    }
    Ok(())
}

fn collect_files_recursive(
    dir: &Path,
    out: &mut Vec<PathBuf>,
    limit: usize,
) -> Result<(), &'static str> {
    let entries = fs::read_dir(dir).map_err(|_| "out_dir_read")?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            collect_files_recursive(&path, out, limit)?;
        } else if ft.is_file() {
            if out.len() >= limit {
                return Err("out_dir_too_many_files");
            }
            out.push(path);
        }
    }
    Ok(())
}

fn compute_newest_input_mtime(args: &[String], norm: &PathNorm) -> Option<SystemTime> {
    let mut newest: Option<SystemTime> = None;
    let mut bump = |p: &Path| {
        if let Ok(mt) = fs::metadata(p).and_then(|m| m.modified()) {
            newest = Some(match newest {
                Some(cur) if cur >= mt => cur,
                _ => mt,
            });
        }
    };
    if let Some(ref od) = norm.out_dir_env {
        bump(Path::new(od));
    }
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--extern" && i + 1 < args.len() {
            if let Some((_, p)) = args[i + 1].split_once('=') {
                bump(Path::new(p));
            }
            i += 2;
            continue;
        }
        if let Some(spec) = args[i].strip_prefix("--extern=") {
            if let Some((_, p)) = spec.split_once('=') {
                bump(Path::new(p));
            }
        }
        i += 1;
    }
    newest
}

struct RestoreHit {
    mat_count: usize,
    mat_mode: Option<MaterializeMode>,
    fresh_mtime_fallbacks: u64,
    mat_bytes: u64,
    saved_compile_ms: u64,
}

fn try_restore(
    cas_dir: &Path,
    manifest_dir: &Path,
    norm: &PathNorm,
    pref: MaterializePref,
    newest_input_mtime: Option<SystemTime>,
    stat_cache: &StatHashCache,
) -> Result<RestoreHit, MissCause> {
    let Ok(entries) = fs::read_dir(manifest_dir) else {
        return Err(MissCause::NoActionKey);
    };
    let mut last_cause = MissCause::NoActionKey;
    for entry in entries.flatten() {
        let m_path = entry.path();
        if m_path.extension().and_then(|s| s.to_str()) != Some("manifest") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&m_path) else {
            continue;
        };
        let Ok(manifest) = Manifest::deserialize(&raw) else {
            continue;
        };
        if let Err(cause) = verify_manifest(&manifest, cas_dir, norm, stat_cache) {
            last_cause = cause;
            continue;
        }
        // All inputs and env-deps match! Materialize every output.
        let mut mat_count = 0usize;
        let mut mat_bytes = 0u64;
        let mut fresh_mtime_fallbacks = 0u64;
        let mut last_mode: Option<MaterializeMode> = None;
        let mut ok = true;
        for out in &manifest.outputs {
            let Some(dst_str) = norm.denormalize(&out.path) else {
                ok = false;
                break;
            };
            let dst = PathBuf::from(dst_str);
            let obj = cas_object_path(cas_dir, &out.sha256);
            if out.is_dep_info {
                let Ok(dep_norm) = fs::read_to_string(&obj) else {
                    ok = false;
                    break;
                };
                let Some(dep_real) = norm.denormalize(&dep_norm) else {
                    ok = false;
                    break;
                };
                if write_file_atomic(&dst, dep_real.as_bytes()).is_err() {
                    ok = false;
                    break;
                }
            } else {
                // If this crate ran a build.rs whose OUT_DIR is newer than the CAS object,
                // hardlinking would leave an output mtime older than Cargo's build-script
                // fingerprint (causing repeat builds to see the unit as dirty). Prefer reflink
                // or copy in that case so the restored file gets a fresh mtime without mutating
                // other targets' hardlinked inodes.
                let needs_fresh_mtime = newest_input_mtime.is_some_and(|in_mt| {
                    fs::metadata(&obj)
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .is_some_and(|obj_mt| obj_mt < in_mt)
                });
                let eff_pref = if needs_fresh_mtime && pref == MaterializePref::Auto {
                    MaterializePref::ReflinkOrCopy
                } else {
                    pref
                };
                match materialize_object(&obj, &dst, out.executable, eff_pref) {
                    Ok(mode) => {
                        if mode != MaterializeMode::Hardlink {
                            touch_mtime(&dst);
                        }
                        if needs_fresh_mtime && mode == MaterializeMode::Copy {
                            fresh_mtime_fallbacks += 1;
                        }
                        stat_cache.record_hex(&dst, &out.sha256);
                        mat_count += 1;
                        mat_bytes = mat_bytes.saturating_add(out.size);
                        last_mode = Some(mode);
                    }
                    Err(_) => {
                        ok = false;
                        break;
                    }
                }
            }
        }
        if !ok {
            last_cause = MissCause::MaterializeError;
            continue;
        }
        touch_mtime(&m_path);
        if !manifest.stdout_norm.is_empty() {
            if let Some(s) = norm.denormalize(&manifest.stdout_norm) {
                let _ = io::stdout().write_all(s.as_bytes());
            }
        }
        if !manifest.stderr_norm.is_empty() {
            if let Some(s) = norm.denormalize(&manifest.stderr_norm) {
                let _ = io::stderr().write_all(s.as_bytes());
            }
        }
        return Ok(RestoreHit {
            mat_count,
            mat_mode: last_mode,
            fresh_mtime_fallbacks,
            mat_bytes,
            saved_compile_ms: manifest.compile_ms,
        });
    }
    Err(last_cause)
}

fn normalize_env_dep_value(norm: &PathNorm, k: &str, val: &str) -> String {
    if k == "OUT_DIR" {
        return norm.normalize(val);
    }
    // Normalize build.rs-generated file paths inside OUT_DIR (e.g. MIME_TYPES_GENERATED_PATH)
    // while keeping runtime paths like CARGO_MANIFEST_DIR and CARGO_BIN_EXE_* exact so tests
    // restored across worktrees never point at another worktree's checkout.
    if let Some(ref od) = norm.out_dir_env {
        if val == od {
            return "<OUT_DIR>".to_string();
        }
        if let Some(rest) = val.strip_prefix(od.as_str()) {
            if rest.starts_with('/') {
                return format!("<OUT_DIR>{rest}");
            }
        }
    }
    val.to_string()
}

fn verify_manifest(
    manifest: &Manifest,
    cas_dir: &Path,
    norm: &PathNorm,
    stat_cache: &StatHashCache,
) -> Result<(), MissCause> {
    // Verify every # env-dep recorded by rustc.
    for (k, expected) in &manifest.env_deps {
        let actual = env::var(k)
            .ok()
            .map(|v| normalize_env_dep_value(norm, k, &v));
        if actual != *expected {
            return Err(MissCause::EnvDepMismatch);
        }
    }
    // Verify all CAS objects exist before checking input hashes.
    for out in &manifest.outputs {
        if !cas_object_path(cas_dir, &out.sha256).is_file() {
            return Err(MissCause::MissingObject);
        }
    }
    // Verify every input file recorded in .d dep-info has identical SHA-256.
    for (norm_path, expected_hash) in &manifest.dep_files {
        let Some(real_path) = norm.denormalize(norm_path) else {
            return Err(MissCause::DepFileMismatch);
        };
        let Ok((actual_hash, _)) = stat_cache.hash_file(Path::new(&real_path), false) else {
            return Err(MissCause::DepFileMismatch);
        };
        if actual_hash != *expected_hash {
            return Err(MissCause::DepFileMismatch);
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn publish_artifacts(
    cas_dir: &Path,
    manifest_dir: &Path,
    parsed: &ParsedInvocation,
    norm: &PathNorm,
    stdout_str: &str,
    stderr_str: &str,
    pref: MaterializePref,
    stat_cache: &StatHashCache,
    compile_ms: u64,
) -> Result<u64, &'static str> {
    let msgs = parse_artifact_messages(stderr_str);
    if msgs.is_empty() {
        return Err("no_artifacts_emitted");
    }
    // Skip the entire entry before hashing or publishing any of its outputs.
    if parsed.is_test {
        for msg in msgs.iter().filter(|msg| msg.emit == "link") {
            let size = fs::metadata(&msg.path).map_err(|_| "artifact_missing")?.len();
            if size > 128 * 1024 * 1024 {
                return Err("large_test_binary");
            }
        }
    }
    let dep_msg = msgs
        .iter()
        .find(|m| m.emit == "dep-info")
        .ok_or("no_dep_info_artifact")?;
    let dep_raw = fs::read_to_string(&dep_msg.path).map_err(|_| "dep_info_read")?;
    let dep_parsed = parse_dep_info(&dep_raw);

    let mut dep_files: Vec<(String, String)> = Vec::with_capacity(dep_parsed.deps.len());
    let mut inputs_hasher = Sha256::new();
    for dep in &dep_parsed.deps {
        let dep_path = Path::new(dep);
        let (digest, _) = stat_cache.hash_file(dep_path, false).map_err(|_| "dep_file_missing")?;
        let norm_dep = norm.normalize(dep);
        inputs_hasher.update_str(&norm_dep);
        inputs_hasher.update_str(&digest);
        dep_files.push((norm_dep, digest));
    }

    let mut env_deps: Vec<(String, Option<String>)> = Vec::with_capacity(dep_parsed.env_deps.len());
    for (k, v) in dep_parsed.env_deps {
        let stored_v = v.map(|val| normalize_env_dep_value(norm, &k, &val));
        inputs_hasher.update_str(&k);
        inputs_hasher.update_str(stored_v.as_deref().unwrap_or("<UNSET>"));
        env_deps.push((k, stored_v));
    }
    let inputs_id = inputs_hasher.finalize_hex();

    let cas_tmp = cas_dir.join("tmp");
    let mut outputs: Vec<OutputEntry> = Vec::with_capacity(msgs.len());
    for msg in &msgs {
        let p = Path::new(&msg.path);
        if !p.is_file() {
            return Err("artifact_missing");
        }
        if msg.emit == "dep-info" {
            let raw_d = fs::read_to_string(p).map_err(|_| "dep_info_read")?;
            let norm_d = norm.normalize(&raw_d);
            let sha = hash_bytes(norm_d.as_bytes());
            let obj = cas_object_path(cas_dir, &sha);
            if !obj.exists() {
                let _ = write_file_atomic(&obj, norm_d.as_bytes());
            }
            outputs.push(OutputEntry {
                path: norm.normalize(&msg.path),
                sha256: sha,
                executable: false,
                is_dep_info: true,
                size: norm_d.len() as u64,
            });
        } else {
            let (sha, size) = hash_file(p).map_err(|_| "artifact_hash")?;
            let exec = is_executable(p);
            let obj = cas_object_path(cas_dir, &sha);
            publish_object(p, &obj, &cas_tmp, exec, pref).map_err(|_| "publish_failed")?;
            stat_cache.record_hex(p, &sha);
            outputs.push(OutputEntry {
                path: norm.normalize(&msg.path),
                sha256: sha,
                executable: exec,
                is_dep_info: false,
                size,
            });
        }
    }

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let published_bytes: u64 = outputs.iter().map(|o| o.size).sum();
    let manifest = Manifest {
        version: MANIFEST_VERSION,
        created_secs: now_secs,
        compile_ms,
        crate_name: parsed
            .crate_name
            .clone()
            .unwrap_or_else(|| "unknown".to_string()),
        dep_files,
        env_deps,
        outputs,
        stdout_norm: norm.normalize(stdout_str),
        stderr_norm: norm.normalize(stderr_str),
    };
    let manifest_path = manifest_dir.join(format!("{}.manifest", &inputs_id[..32]));
    write_file_atomic(&manifest_path, manifest.serialize().as_bytes())
        .map_err(|_| "manifest_write")?;
    Ok(published_bytes)
}

pub fn cas_object_path(cas_dir: &Path, sha256: &str) -> PathBuf {
    cas_dir.join("objects").join(&sha256[..2]).join(sha256)
}

fn log_event(
    event: &str,
    crate_name: &str,
    action_key: &str,
    materialized: usize,
    mode: &str,
    reason: &str,
    elapsed_ms: u64,
) {
    let Ok(log_path) = env::var("CARGO_CAS_LOG") else {
        return;
    };
    if log_path.is_empty() {
        return;
    }
    let line = format!(
        "{{\"event\":{},\"crate\":{},\"key\":{},\"materialized\":{},\"mode\":{},\"reason\":{},\"elapsed_ms\":{}}}\n",
        json_escape(event),
        json_escape(crate_name),
        json_escape(&action_key[..action_key.len().min(16)]),
        materialized,
        json_escape(mode),
        json_escape(reason),
        elapsed_ms,
    );
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(log_path) {
        let _ = f.write_all(line.as_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(args: &[&str]) -> Vec<String> {
        args.iter().map(|a| (*a).to_string()).collect()
    }

    #[test]
    fn mold_limit_only_applies_to_implicit_thread_counts() {
        let mold = "-Clink-arg=-fuse-ld=mold";
        let (cmd, limited) = compiler_command("clippy-driver", Some("rustc"), &s(&[mold]));
        assert!(limited);
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            ["rustc", mold, "-Clink-arg=-Wl,--thread-count=4"]
        );
        for args in [
            vec!["--version"],
            vec![mold, "-C", "link-arg=-fuse-ld=lld"],
            vec![mold, "-Clink-arg=-Wl,--threads=2"],
            vec![mold, "-Clink-arg=-Wl,--no-threads"],
        ] {
            let (cmd, limited) = compiler_command("rustc", None, &s(&args));
            assert!(!limited);
            assert_eq!(cmd.get_args().collect::<Vec<_>>(), args);
        }
    }

    #[test]
    fn uses_extern_metadata_only_matches_target_kind() {
        let lib = parse_invocation(
            &s(&[
                "--crate-name", "foo", "--crate-type", "lib",
                "--emit=dep-info,metadata,link", "--json=artifacts", "--out-dir", "/tmp/out",
            ]),
            true,
        )
        .unwrap();
        assert!(lib.uses_extern_metadata_only);

        let check = parse_invocation(
            &s(&[
                "--crate-name", "foo", "--crate-type", "bin",
                "--emit=dep-info,metadata", "--json=artifacts", "--out-dir", "/tmp/out",
            ]),
            true,
        )
        .unwrap();
        assert!(check.uses_extern_metadata_only);

        let bin = parse_invocation(
            &s(&[
                "--crate-name", "foo", "--crate-type", "bin",
                "--emit=dep-info,link", "--json=artifacts", "--out-dir", "/tmp/out",
            ]),
            true,
        )
        .unwrap();
        assert!(!bin.uses_extern_metadata_only);

        let test = parse_invocation(
            &s(&[
                "--crate-name", "foo", "--test", "--crate-type", "lib",
                "--emit=dep-info,link", "--json=artifacts", "--out-dir", "/tmp/out",
            ]),
            true,
        )
        .unwrap();
        assert!(!test.uses_extern_metadata_only);

        let pm = parse_invocation(
            &s(&[
                "--crate-name", "pm", "--crate-type", "proc-macro",
                "--emit=dep-info,link", "--json=artifacts", "--out-dir", "/tmp/out",
            ]),
            true,
        )
        .unwrap();
        assert!(!pm.uses_extern_metadata_only);
    }

    #[test]
    fn normalize_env_dep_only_rewrites_out_dir_paths() {
        let norm = PathNorm {
            target_root: Some("/cache/targets/aaa".to_string()),
            workspace_root: Some("/work/wt1".to_string()),
            out_dir_env: Some("/cache/targets/aaa/dev-small/build/mime-123/out".to_string()),
            cargo_home: Some("/home/u/.cargo".to_string()),
            remap_workspace_arg: None,
            remap_out_dir_arg: None,
            pairs_desc: vec![
                ("/cache/targets/aaa/dev-small/build/mime-123/out".to_string(), "<OUT_DIR>"),
                ("/cache/targets/aaa".to_string(), "<TARGET_ROOT>"),
                ("/work/wt1".to_string(), "<WORKSPACE_ROOT>"),
            ],
        };
        assert_eq!(
            normalize_env_dep_value(&norm, "OUT_DIR", "/cache/targets/aaa/dev-small/build/mime-123/out"),
            "<OUT_DIR>"
        );
        assert_eq!(
            normalize_env_dep_value(
                &norm,
                "MIME_TYPES_GENERATED_PATH",
                "/cache/targets/aaa/dev-small/build/mime-123/out/mime_types_generated.rs"
            ),
            "<OUT_DIR>/mime_types_generated.rs"
        );
        // Runtime paths outside OUT_DIR must remain exact.
        assert_eq!(
            normalize_env_dep_value(&norm, "CARGO_MANIFEST_DIR", "/work/wt1/crates/core"),
            "/work/wt1/crates/core"
        );
        assert_eq!(
            normalize_env_dep_value(&norm, "CARGO_BIN_EXE_app", "/cache/targets/aaa/dev-small/app"),
            "/cache/targets/aaa/dev-small/app"
        );
    }

    #[test]
    fn large_test_skips_publication_before_reading_dep_info() {
        let dir = env::temp_dir().join(format!("cas-large-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let binary = dir.join("suite");
        let file = fs::File::create(&binary).unwrap();
        let messages = format!(
            r#"{{"$message_type":"artifact","artifact":"{}","emit":"link"}}"#,
            binary.display()
        );
        let cache = StatHashCache::open(&dir);
        let publish = |kind: &str| {
            let parsed = parse_invocation(&s(&[
                "--crate-name", "suite", kind, "--emit=dep-info,link",
                "--json=artifacts", "--out-dir", dir.to_str().unwrap(),
            ]), true).unwrap();
            publish_artifacts(
                &dir, &dir, &parsed, &PathNorm::detect(&parsed), "", &messages,
                MaterializePref::Copy, &cache, 100,
            )
        };
        file.set_len(128 * 1024 * 1024 + 1).unwrap();
        assert_eq!(publish("--test"), Err("large_test_binary"));
        assert_eq!(publish("--crate-type=bin"), Err("no_dep_info_artifact"));
        file.set_len(128 * 1024 * 1024).unwrap();
        assert_eq!(publish("--test"), Err("no_dep_info_artifact"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn hash_extern_spec_prefers_sibling_rmeta_when_requested() {
        let dir = env::temp_dir().join(format!("cas-rmeta-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let rmeta = dir.join("libdep-123.rmeta");
        let rlib = dir.join("libdep-123.rlib");
        fs::write(&rmeta, b"same-metadata").unwrap();
        fs::write(&rlib, b"rlib-build-a").unwrap();

        let cas = dir.join("cas");
        fs::create_dir_all(&cas).unwrap();
        let stat_cache = StatHashCache::open(&cas);
        let norm = PathNorm {
            target_root: None,
            workspace_root: None,
            out_dir_env: None,
            cargo_home: None,
            remap_workspace_arg: None,
            remap_out_dir_arg: None,
            pairs_desc: Vec::new(),
        };
        let spec = format!("dep={}", rlib.display());

        let mut h_meta_a = Sha256::new();
        hash_extern_spec(&mut h_meta_a, &spec, &norm, &stat_cache, true).unwrap();
        let mut h_link_a = Sha256::new();
        hash_extern_spec(&mut h_link_a, &spec, &norm, &stat_cache, false).unwrap();

        // Mutate the .rlib bytes while keeping .rmeta identical.
        fs::write(&rlib, b"rlib-build-b-different").unwrap();

        let mut h_meta_b = Sha256::new();
        hash_extern_spec(&mut h_meta_b, &spec, &norm, &stat_cache, true).unwrap();
        let mut h_link_b = Sha256::new();
        hash_extern_spec(&mut h_link_b, &spec, &norm, &stat_cache, false).unwrap();

        assert_eq!(h_meta_a.finalize_hex(), h_meta_b.finalize_hex());
        assert_ne!(h_link_a.finalize_hex(), h_link_b.finalize_hex());

        let _ = fs::remove_dir_all(&dir);
    }
}
