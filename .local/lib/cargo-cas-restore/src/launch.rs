use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::io::AsRawFd;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::manifest::json_escape;
use crate::sha256::hash_bytes;

const OWNER_FILE: &str = ".cargo-worktree-owner";
const CACHEDIR_SIG: &str = "Signature: 8a477f597d28d172789f06886806bc55";

const LOCK_SH: i32 = 1;
const LOCK_EX: i32 = 2;
const F_SETFD: i32 = 2;

extern "C" {
    fn flock(fd: i32, operation: i32) -> i32;
    fn fcntl(fd: i32, cmd: i32, ...) -> i32;
    fn getuid() -> u32;
}

pub fn run_launch(args: &[String]) -> i32 {
    let Some(real_cargo) = find_real_cargo() else {
        eprintln!("cargo: rustup not found");
        return 127;
    };

    let mut held_lock_dir: Option<File> = None;
    let final_args = match resolve_managed_target(&real_cargo, args) {
        Some((target_str, lock_file)) => {
            held_lock_dir = Some(lock_file);
            let cfg = format!("build.target-dir={}", json_escape(&target_str));
            let mut out = Vec::with_capacity(args.len() + 2);
            if args.first().is_some_and(|a| a.starts_with('+')) {
                out.push(args[0].clone());
                out.push("--config".to_string());
                out.push(cfg);
                out.extend(args[1..].iter().cloned());
            } else {
                out.push("--config".to_string());
                out.push(cfg);
                out.extend(args.iter().cloned());
            }
            out
        }
        None => args.to_vec(),
    };

    // Keep held_lock_dir alive until exec replaces this process image.
    if let Some(ref f) = held_lock_dir {
        unsafe {
            let _ = fcntl(f.as_raw_fd(), F_SETFD, 0);
        }
    }

    let mut cmd = Command::new(&real_cargo);
    cmd.args(&final_args);
    maybe_enable_ccache(&mut cmd);
    let err = cmd.exec();
    drop(held_lock_dir);
    eprintln!("cargo: failed to exec {}: {err}", real_cargo.display());
    127
}

fn is_executable_file(p: &Path) -> bool {
    fs::metadata(p)
        .map(|m| m.is_file() && (m.permissions().mode() & 0o111) != 0)
        .unwrap_or(false)
}

fn find_on_path(bin: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let cand = dir.join(bin);
        if is_executable_file(&cand) {
            return Some(cand);
        }
    }
    None
}

fn find_real_cargo() -> Option<PathBuf> {
    if let Ok(home) = env::var("HOME") {
        let cand = PathBuf::from(home).join(".cargo/bin/cargo");
        if is_executable_file(&cand) {
            return Some(cand);
        }
    }
    let rustup = find_on_path("rustup")?;
    if let Some(dir) = rustup.parent() {
        let cand = dir.join("cargo");
        if is_executable_file(&cand) {
            return Some(cand);
        }
    }
    let real_rustup = fs::canonicalize(&rustup).ok()?;
    let cand = real_rustup.parent()?.join("cargo");
    if is_executable_file(&cand) {
        return Some(cand);
    }
    None
}

fn resolve_managed_target(real_cargo: &Path, args: &[String]) -> Option<(String, File)> {
    if env::var_os("CARGO_TARGET_DIR").is_some() || env::var_os("CARGO_BUILD_TARGET_DIR").is_some() {
        return None;
    }

    let mut idx = 0;
    let mut toolchain: Option<&str> = None;
    if let Some(first) = args.first() {
        if first.starts_with('+') {
            toolchain = Some(first.as_str());
            idx = 1;
        }
    }

    let mut manifest_arg: Option<String> = None;
    let mut subcommand: Option<&str> = None;
    while idx < args.len() {
        let a = args[idx].as_str();
        match a {
            "--" => break,
            "--target-dir" | "--version" | "-V" | "--list" | "--help" | "-h" => return None,
            _ if a.starts_with("--target-dir=") || a.starts_with("-C") => return None,
            "--manifest-path" | "-m" => {
                idx += 1;
                if idx >= args.len() {
                    return None;
                }
                manifest_arg = Some(args[idx].clone());
            }
            _ if a.starts_with("--manifest-path=") => {
                manifest_arg = Some(a["--manifest-path=".len()..].to_string());
            }
            _ if a.starts_with("-m=") => {
                manifest_arg = Some(a["-m=".len()..].to_string());
            }
            "--config" | "--color" | "-Z" => {
                idx += 1;
                if idx >= args.len() {
                    return None;
                }
            }
            _ if a.starts_with('-') => {}
            _ => {
                if subcommand.is_none() {
                    subcommand = Some(a);
                }
            }
        }
        idx += 1;
    }

    match subcommand? {
        "" | "help" | "version" | "locate-project" | "install" | "uninstall" | "new" | "init"
        | "search" | "info" | "login" | "logout" | "owner" | "yank" => return None,
        _ => {}
    }

    let cwd = env::current_dir().ok()?;
    let start_dir = match manifest_arg.as_deref() {
        Some(m) => {
            let p = Path::new(m);
            let abs = if p.is_absolute() {
                p.to_path_buf()
            } else {
                cwd.join(p)
            };
            abs.parent().unwrap_or(&cwd).to_path_buf()
        }
        None => cwd.clone(),
    };

    // Only spawn 'cargo version' to probe build.target-dir when an ancestor or
    // CARGO_HOME config file actually mentions 'target-dir'.
    if any_cargo_config_mentions_target_dir(&start_dir)
        && !probe_target_dir_unset(real_cargo, toolchain)
    {
        return None;
    }

    let manifest = locate_workspace_manifest(real_cargo, toolchain, manifest_arg.as_deref(), &cwd)?;
    let parent = manifest.parent()?;
    let real_parent = fs::canonicalize(parent).ok()?;
    let file_name = manifest.file_name()?;
    let canonical_manifest = real_parent.join(file_name);
    let canonical_str = canonical_manifest.to_string_lossy().into_owned();

    let digest = hash_bytes(canonical_str.as_bytes());
    let home = env::var("HOME").ok()?;
    let target_dir = PathBuf::from(&home)
        .join(".cache/rust/targets")
        .join(&digest);
    fs::create_dir_all(&target_dir).ok()?;

    let real_target = fs::canonicalize(&target_dir).ok()?;
    let meta = fs::symlink_metadata(&target_dir).ok()?;
    let my_uid = unsafe { getuid() };
    if real_target != target_dir || meta.uid() != my_uid {
        eprintln!("Refusing unsafe worktree target: {}", target_dir.display());
        std::process::exit(1);
    }

    let dir_file = File::open(&target_dir).ok()?;
    let fd = dir_file.as_raw_fd();

    let owner_path = target_dir.join(OWNER_FILE);
    if fs::symlink_metadata(&owner_path).is_err() {
        maybe_record_worktree_owner(&real_parent, &canonical_str, &target_dir, &owner_path, fd);
    }

    if unsafe { flock(fd, LOCK_SH) } != 0 {
        eprintln!("Cannot pin worktree cache");
        std::process::exit(1);
    }

    Some((target_dir.to_string_lossy().into_owned(), dir_file))
}

fn file_mentions_target_dir(p: &Path) -> bool {
    fs::read_to_string(p)
        .map(|s| s.contains("target-dir"))
        .unwrap_or(false)
}

fn any_cargo_config_mentions_target_dir(start_dir: &Path) -> bool {
    let mut cur = Some(start_dir);
    while let Some(dir) = cur {
        if file_mentions_target_dir(&dir.join(".cargo/config.toml"))
            || file_mentions_target_dir(&dir.join(".cargo/config"))
        {
            return true;
        }
        cur = dir.parent();
    }
    let cargo_home = env::var("CARGO_HOME")
        .ok()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::var("HOME").ok().map(|h| PathBuf::from(h).join(".cargo")));
    if let Some(ch) = cargo_home {
        if file_mentions_target_dir(&ch.join("config.toml"))
            || file_mentions_target_dir(&ch.join("config"))
        {
            return true;
        }
    }
    false
}

fn probe_target_dir_unset(real_cargo: &Path, toolchain: Option<&str>) -> bool {
    let mut cmd = Command::new(real_cargo);
    if let Some(tc) = toolchain {
        cmd.arg(tc);
    }
    cmd.args(["--config", "build.target-dir=[]", "version"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn toml_has_workspace_header(content: &str) -> bool {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed == "[workspace]" || trimmed.starts_with("[workspace.") {
            return true;
        }
    }
    false
}

fn toml_has_key(content: &str, key: &str) -> bool {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('#') {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix(key) {
            let r = rest.trim_start();
            if r.starts_with('=') {
                return true;
            }
        }
    }
    false
}

fn locate_workspace_manifest(
    real_cargo: &Path,
    toolchain: Option<&str>,
    manifest_arg: Option<&str>,
    cwd: &Path,
) -> Option<PathBuf> {
    let pkg_manifest = match manifest_arg {
        Some(m) => {
            let p = Path::new(m);
            let abs = if p.is_absolute() {
                p.to_path_buf()
            } else {
                cwd.join(p)
            };
            if abs.is_file() {
                abs
            } else {
                return locate_project_via_cargo(real_cargo, toolchain, manifest_arg);
            }
        }
        None => {
            let mut cur = Some(cwd);
            let mut found = None;
            while let Some(dir) = cur {
                let cand = dir.join("Cargo.toml");
                if cand.is_file() {
                    found = Some(cand);
                    break;
                }
                cur = dir.parent();
            }
            found?
        }
    };

    let content = fs::read_to_string(&pkg_manifest).ok()?;
    if toml_has_workspace_header(&content) {
        return Some(pkg_manifest);
    }
    if toml_has_key(&content, "workspace") {
        return locate_project_via_cargo(real_cargo, toolchain, manifest_arg);
    }

    // Walk up looking for an enclosing [workspace] Cargo.toml.
    let mut cur = pkg_manifest.parent().and_then(Path::parent);
    while let Some(dir) = cur {
        let cand = dir.join("Cargo.toml");
        if cand.is_file() {
            if let Ok(ws_content) = fs::read_to_string(&cand) {
                if toml_has_workspace_header(&ws_content) {
                    if toml_has_key(&ws_content, "exclude") {
                        return locate_project_via_cargo(real_cargo, toolchain, manifest_arg);
                    }
                    return Some(cand);
                }
            }
        }
        cur = dir.parent();
    }

    Some(pkg_manifest)
}

fn locate_project_via_cargo(
    real_cargo: &Path,
    toolchain: Option<&str>,
    manifest_arg: Option<&str>,
) -> Option<PathBuf> {
    let mut cmd = Command::new(real_cargo);
    if let Some(tc) = toolchain {
        cmd.arg(tc);
    }
    cmd.args(["locate-project", "--workspace", "--message-format", "plain"]);
    if let Some(m) = manifest_arg {
        cmd.args(["--manifest-path", m]);
    }
    let out = cmd.stderr(Stdio::null()).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(PathBuf::from(s))
    }
}

fn find_nearest_dot_git(start: &Path) -> Option<PathBuf> {
    let mut cur = Some(start);
    while let Some(dir) = cur {
        let dot_git = dir.join(".git");
        if fs::symlink_metadata(&dot_git).is_ok() {
            return Some(dot_git);
        }
        cur = dir.parent();
    }
    None
}

fn maybe_record_worktree_owner(
    manifest_dir: &Path,
    manifest_str: &str,
    target_dir: &Path,
    owner_path: &Path,
    lock_fd: i32,
) {
    // Fast path: in a primary checkout, .git is a directory (not a gitfile),
    // so it is never a linked worktree and never needs an owner file.
    let Some(dot_git) = find_nearest_dot_git(manifest_dir) else {
        return;
    };
    if fs::symlink_metadata(&dot_git).map(|m| m.is_dir()).unwrap_or(false) {
        return;
    }

    let git = |args: &[&str]| {
        Command::new("git")
            .args(args)
            .current_dir(manifest_dir)
            .stderr(Stdio::null())
            .output()
            .ok()
    };

    let Some(root_out) = git(&["rev-parse", "--show-toplevel"]) else {
        return;
    };
    if !root_out.status.success() {
        return;
    }
    let worktree = String::from_utf8_lossy(&root_out.stdout)
        .trim_end_matches('\n')
        .to_string();

    let Some(list_out) = git(&["worktree", "list", "--porcelain", "-z"]) else {
        return;
    };
    if !list_out.status.success() {
        return;
    }
    let list_str = String::from_utf8_lossy(&list_out.stdout);
    if !list_str.starts_with("worktree ") {
        return;
    }
    let mut parts = list_str.split(' ');
    let first = parts.next().unwrap_or("");
    let second = parts.next().unwrap_or("");
    let first_path = &first["worktree ".len()..];
    if first_path == worktree {
        return;
    }

    let primary_differs = if second == "bare" {
        true
    } else {
        match git(&["-C", first_path, "rev-parse", "--show-toplevel"]) {
            Some(p) if p.status.success() => {
                let p_root = String::from_utf8_lossy(&p.stdout)
                    .trim_end_matches('\n')
                    .to_string();
                p_root != worktree
            }
            _ => false,
        }
    };
    if !primary_differs {
        return;
    }

    if unsafe { flock(lock_fd, LOCK_EX) } != 0 {
        return;
    }
    if fs::symlink_metadata(owner_path).is_ok() {
        return;
    }
    let is_empty = fs::read_dir(target_dir)
        .map(|mut rd| rd.next().is_none())
        .unwrap_or(false);
    if !is_empty && !is_cargo_target(target_dir) {
        return;
    }

    let payload = format!(
        "{{\"worktree\":{},\"manifest\":{}}}",
        json_escape(&worktree),
        json_escape(manifest_str)
    );
    if let Ok(mut f) = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(owner_path)
    {
        let _ = f.write_all(payload.as_bytes());
    }
}

fn is_cargo_target(target: &Path) -> bool {
    if !fs::symlink_metadata(target.join(".rustc_info.json"))
        .map(|m| m.is_file())
        .unwrap_or(false)
    {
        return false;
    }
    let tag = target.join("CACHEDIR.TAG");
    if fs::symlink_metadata(&tag).map(|m| m.is_file()).unwrap_or(false)
        && fs::read_to_string(&tag)
            .map(|s| s.starts_with(CACHEDIR_SIG))
            .unwrap_or(false)
    {
        return true;
    }
    if let Ok(entries) = fs::read_dir(target) {
        for e in entries.flatten() {
            if !e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            let p = e.path();
            if fs::symlink_metadata(p.join(".cargo-lock"))
                .map(|m| m.is_file())
                .unwrap_or(false)
            {
                return true;
            }
            if let Ok(sub) = fs::read_dir(&p) {
                for se in sub.flatten() {
                    if se.file_type().map(|t| t.is_dir()).unwrap_or(false)
                        && fs::symlink_metadata(se.path().join(".cargo-lock"))
                            .map(|m| m.is_file())
                            .unwrap_or(false)
                    {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn is_ccache_masquerade(path: &Path) -> bool {
    if !is_executable_file(path) {
        return false;
    }
    fs::canonicalize(path)
        .ok()
        .and_then(|p| p.file_name().map(|n| n == "ccache"))
        .unwrap_or(false)
}

fn find_ccache_masquerade_dir(ccache_bin: &Path) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    for bin_path in [
        Some(ccache_bin.to_path_buf()),
        fs::canonicalize(ccache_bin).ok(),
    ]
    .into_iter()
    .flatten()
    {
        if let Some(prefix) = bin_path.parent().and_then(Path::parent) {
            candidates.push(prefix.join("libexec"));
            candidates.push(prefix.join("lib/ccache/bin"));
            candidates.push(prefix.join("lib/ccache"));
        }
    }
    for dir in [
        "/usr/lib/ccache/bin",
        "/usr/lib/ccache",
        "/usr/lib64/ccache",
        "/opt/homebrew/opt/ccache/libexec",
        "/usr/local/opt/ccache/libexec",
        "/home/linuxbrew/.linuxbrew/opt/ccache/libexec",
    ] {
        candidates.push(PathBuf::from(dir));
    }
    for dir in candidates {
        if is_ccache_masquerade(&dir.join("cc")) || is_ccache_masquerade(&dir.join("c++")) {
            return Some(dir);
        }
    }
    None
}

fn maybe_enable_ccache(cmd: &mut Command) {
    if env::var("CARGO_CAS_DISABLE").ok().as_deref() == Some("1")
        || env::var("CARGO_CAS_NO_CCACHE").ok().as_deref() == Some("1")
    {
        return;
    }
    let Some(ccache_bin) = find_on_path("ccache") else {
        return;
    };

    // Prefer single-word ccache masquerade symlinks (e.g., /usr/lib/ccache/bin/cc or
    // Homebrew's ccache/libexec/cc) so CMake, openssl-src, and autotools build scripts
    // never trip over multi-word CC or double-wrap with CMAKE_*_COMPILER_LAUNCHER.
    if let Some(masq_dir) = find_ccache_masquerade_dir(&ccache_bin) {
        let cc_masq = masq_dir.join("cc");
        let cxx_masq = masq_dir.join("c++");
        if env::var_os("CC").is_none() && is_ccache_masquerade(&cc_masq) {
            cmd.env("CC", &cc_masq);
        }
        if env::var_os("CXX").is_none() && is_ccache_masquerade(&cxx_masq) {
            cmd.env("CXX", &cxx_masq);
        }
        return;
    }

    if env::var_os("CC").is_none() && find_on_path("cc").is_some() {
        cmd.env("CC", "ccache cc");
    } else if env::var_os("CMAKE_C_COMPILER_LAUNCHER").is_none() {
        cmd.env("CMAKE_C_COMPILER_LAUNCHER", "ccache");
    }
    if env::var_os("CXX").is_none() && find_on_path("c++").is_some() {
        cmd.env("CXX", "ccache c++");
    } else if env::var_os("CMAKE_CXX_COMPILER_LAUNCHER").is_none() {
        cmd.env("CMAKE_CXX_COMPILER_LAUNCHER", "ccache");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn detects_prefix_relative_ccache_masquerade_dir() {
        let root = env::temp_dir().join(format!("cas-launch-ccache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let bin_dir = root.join("bin");
        let libexec_dir = root.join("libexec");
        fs::create_dir_all(&bin_dir).unwrap();
        fs::create_dir_all(&libexec_dir).unwrap();

        let fake_ccache = bin_dir.join("ccache");
        fs::write(&fake_ccache, "#!/bin/sh
exit 0
").unwrap();
        fs::set_permissions(&fake_ccache, fs::Permissions::from_mode(0o755)).unwrap();

        let cc_link = libexec_dir.join("cc");
        symlink(&fake_ccache, &cc_link).unwrap();

        assert!(is_ccache_masquerade(&cc_link));
        assert_eq!(find_ccache_masquerade_dir(&fake_ccache), Some(libexec_dir));

        let _ = fs::remove_dir_all(&root);
    }
}
