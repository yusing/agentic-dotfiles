use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, PermissionsExt};
#[cfg(unix)]
use std::os::unix::io::AsRawFd;

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
static REFLINK_UNSUPPORTED: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MaterializePref {
    Auto,
    Reflink,
    ReflinkOrCopy,
    Hardlink,
    Copy,
}

impl MaterializePref {
    pub fn from_env() -> Self {
        match std::env::var("CARGO_CAS_MATERIALIZE")
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str()
        {
            "reflink" | "clone" => Self::Reflink,
            "hardlink" | "link" => Self::Hardlink,
            "copy" => Self::Copy,
            _ => Self::Auto,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MaterializeMode {
    Reflink,
    Hardlink,
    Copy,
}

impl MaterializeMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Reflink => "reflink",
            Self::Hardlink => "hardlink",
            Self::Copy => "copy",
        }
    }
}

#[cfg(unix)]
const LOCK_SH: i32 = 1;
#[cfg(unix)]
const LOCK_EX: i32 = 2;
#[cfg(unix)]
const LOCK_UN: i32 = 8;

#[cfg(unix)]
extern "C" {
    fn flock(fd: i32, operation: i32) -> i32;
}

#[cfg(target_os = "linux")]
extern "C" {
    fn ioctl(fd: i32, request: std::ffi::c_ulong, ...) -> i32;
}

#[cfg(target_os = "macos")]
extern "C" {
    fn clonefile(
        src: *const std::ffi::c_char,
        dst: *const std::ffi::c_char,
        flags: u32,
    ) -> i32;
}

pub struct FileLock {
    #[cfg(unix)]
    file: File,
}

impl FileLock {
    pub fn shared(path: &Path) -> io::Result<Self> {
        Self::acquire(path, false)
    }

    pub fn exclusive(path: &Path) -> io::Result<Self> {
        Self::acquire(path, true)
    }

    #[cfg(unix)]
    fn acquire(path: &Path, exclusive: bool) -> io::Result<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(path)?;
        let op = if exclusive { LOCK_EX } else { LOCK_SH };
        loop {
            let rc = unsafe { flock(file.as_raw_fd(), op) };
            if rc == 0 {
                return Ok(Self { file });
            }
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(err);
        }
    }

    #[cfg(not(unix))]
    fn acquire(_path: &Path, _exclusive: bool) -> io::Result<Self> {
        Ok(Self {})
    }
}

#[cfg(unix)]
impl Drop for FileLock {
    fn drop(&mut self) {
        unsafe {
            let _ = flock(self.file.as_raw_fd(), LOCK_UN);
        }
    }
}

pub fn unique_temp_path(dir: &Path, prefix: &str) -> PathBuf {
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    dir.join(format!(".{prefix}.{pid}.{nanos}.{seq}.tmp"))
}

pub fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        fs::metadata(path)
            .map(|m| (m.permissions().mode() & 0o111) != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        false
    }
}

pub fn nlink_count(path: &Path) -> u64 {
    #[cfg(unix)]
    {
        fs::metadata(path).map(|m| m.nlink()).unwrap_or(0)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        1
    }
}

pub fn allocated_bytes(meta: &fs::Metadata) -> u64 {
    #[cfg(unix)]
    {
        meta.blocks().saturating_mul(512)
    }
    #[cfg(not(unix))]
    {
        meta.len()
    }
}

pub fn set_readonly_cas_mode(path: &Path, executable: bool) -> io::Result<()> {
    #[cfg(unix)]
    {
        let mode = if executable { 0o555 } else { 0o444 };
        fs::set_permissions(path, fs::Permissions::from_mode(mode))
    }
    #[cfg(not(unix))]
    {
        let _ = (path, executable);
        Ok(())
    }
}

pub fn set_writable_mode(path: &Path, executable: bool) -> io::Result<()> {
    #[cfg(unix)]
    {
        let mode = if executable { 0o755 } else { 0o644 };
        fs::set_permissions(path, fs::Permissions::from_mode(mode))
    }
    #[cfg(not(unix))]
    {
        let _ = (path, executable);
        Ok(())
    }
}

pub fn touch_mtime(path: &Path) {
    #[cfg(unix)]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        if let Ok(cstr) = CString::new(path.as_os_str().as_bytes()) {
            unsafe {
                #[cfg(target_os = "linux")]
                const AT_FDCWD: i32 = -100;
                #[cfg(target_os = "macos")]
                const AT_FDCWD: i32 = -2;
                extern "C" {
                    fn utimensat(
                        dirfd: i32,
                        pathname: *const std::ffi::c_char,
                        times: *const std::ffi::c_void,
                        flags: i32,
                    ) -> i32;
                }
                let _ = utimensat(AT_FDCWD, cstr.as_ptr(), std::ptr::null(), 0);
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

#[cfg(unix)]
fn reflink_marker_path(src: &Path, dst_dir: &Path) -> Option<PathBuf> {
    use std::os::unix::fs::MetadataExt;
    let src_dev = fs::metadata(src).ok()?.dev();
    let dst_dev = fs::metadata(dst_dir).ok()?.dev();
    // Derive CAS root when src is <cas_dir>/objects/<xx>/<sha> or dst_dir is <cas_dir>/tmp.
    let cas_root = if let Some(p) = src.parent().and_then(Path::parent).and_then(Path::parent) {
        if p.join("objects").is_dir() {
            Some(p)
        } else {
            dst_dir.parent().filter(|d| d.join("objects").is_dir())
        }
    } else {
        dst_dir.parent().filter(|d| d.join("objects").is_dir())
    }?;
    Some(cas_root.join(format!(".no-reflink-{src_dev}-{dst_dev}")))
}

#[cfg(target_os = "linux")]
fn is_permanent_reflink_err(err: &io::Error) -> bool {
    matches!(
        err.raw_os_error(),
        Some(1 | 18 | 22 | 38 | 95) // EPERM, EXDEV, EINVAL, ENOSYS, EOPNOTSUPP
    )
}

#[cfg(target_os = "linux")]
fn try_reflink(src: &Path, dst: &Path, executable: bool) -> io::Result<()> {
    if REFLINK_UNSUPPORTED.load(Ordering::Relaxed) {
        return Err(io::Error::new(io::ErrorKind::Unsupported, "reflink cached unsupported"));
    }
    let marker = dst.parent().and_then(|d| reflink_marker_path(src, d));
    if let Some(ref m) = marker {
        if m.exists() {
            REFLINK_UNSUPPORTED.store(true, Ordering::Relaxed);
            return Err(io::Error::new(io::ErrorKind::Unsupported, "reflink cached unsupported"));
        }
    }
    const FICLONE: std::ffi::c_ulong = 0x4004_9409;
    let src_file = File::open(src)?;
    let dst_file = OpenOptions::new().create_new(true).write(true).open(dst)?;
    let rc = unsafe { ioctl(dst_file.as_raw_fd(), FICLONE, src_file.as_raw_fd()) };
    if rc == 0 {
        drop(dst_file);
        let _ = set_writable_mode(dst, executable);
        Ok(())
    } else {
        let err = io::Error::last_os_error();
        drop(dst_file);
        let _ = fs::remove_file(dst);
        if is_permanent_reflink_err(&err) {
            REFLINK_UNSUPPORTED.store(true, Ordering::Relaxed);
            if let Some(ref m) = marker {
                let _ = OpenOptions::new().create(true).write(true).truncate(false).open(m);
            }
        }
        Err(err)
    }
}

#[cfg(target_os = "macos")]
fn try_reflink(src: &Path, dst: &Path, executable: bool) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c_src = CString::new(src.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "nul in src path"))?;
    let c_dst = CString::new(dst.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "nul in dst path"))?;
    let rc = unsafe { clonefile(c_src.as_ptr(), c_dst.as_ptr(), 0) };
    if rc == 0 {
        let _ = set_writable_mode(dst, executable);
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn try_reflink(_src: &Path, _dst: &Path, _executable: bool) -> io::Result<()> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "reflink unsupported"))
}

pub fn materialize_object(
    src: &Path,
    dst: &Path,
    executable: bool,
    pref: MaterializePref,
) -> io::Result<MaterializeMode> {
    let dst_dir = dst
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "dst has no parent"))?;
    fs::create_dir_all(dst_dir)?;
    let tmp = unique_temp_path(dst_dir, "cas-mat");

    let result = match pref {
        MaterializePref::Reflink | MaterializePref::Auto => {
            if try_reflink(src, &tmp, executable).is_ok() {
                Ok(MaterializeMode::Reflink)
            } else if fs::hard_link(src, &tmp).is_ok() {
                Ok(MaterializeMode::Hardlink)
            } else {
                fs::copy(src, &tmp)?;
                let _ = set_writable_mode(&tmp, executable);
                Ok(MaterializeMode::Copy)
            }
        }
        MaterializePref::ReflinkOrCopy => {
            if try_reflink(src, &tmp, executable).is_ok() {
                Ok(MaterializeMode::Reflink)
            } else {
                fs::copy(src, &tmp)?;
                let _ = set_writable_mode(&tmp, executable);
                Ok(MaterializeMode::Copy)
            }
        }
        MaterializePref::Hardlink => {
            if fs::hard_link(src, &tmp).is_ok() {
                Ok(MaterializeMode::Hardlink)
            } else {
                fs::copy(src, &tmp)?;
                let _ = set_writable_mode(&tmp, executable);
                Ok(MaterializeMode::Copy)
            }
        }
        MaterializePref::Copy => {
            fs::copy(src, &tmp)?;
            let _ = set_writable_mode(&tmp, executable);
            Ok(MaterializeMode::Copy)
        }
    };

    match result {
        Ok(mode) => {
            if let Err(e) = fs::rename(&tmp, dst) {
                let _ = fs::remove_file(&tmp);
                return Err(e);
            }
            Ok(mode)
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

pub fn publish_object(
    src: &Path,
    cas_obj: &Path,
    cas_tmp_dir: &Path,
    executable: bool,
    pref: MaterializePref,
) -> io::Result<()> {
    if let Some(parent) = cas_obj.parent() {
        fs::create_dir_all(parent)?;
    }
    if !cas_obj.exists() {
        fs::create_dir_all(cas_tmp_dir)?;
        let tmp = unique_temp_path(cas_tmp_dir, "cas-pub");
        if try_reflink(src, &tmp, executable).is_err() {
            fs::copy(src, &tmp)?;
        }
        let _ = set_readonly_cas_mode(&tmp, executable);
        if fs::hard_link(&tmp, cas_obj).is_err() && !cas_obj.exists() {
            let _ = fs::rename(&tmp, cas_obj);
        }
        let _ = fs::remove_file(&tmp);
    }
    let _ = materialize_object(cas_obj, src, executable, pref);
    Ok(())
}

pub fn write_file_atomic(dst: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = dst
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "dst has no parent"))?;
    fs::create_dir_all(dir)?;
    let tmp = unique_temp_path(dir, "cas-wr");
    fs::write(&tmp, bytes)?;
    if let Err(e) = fs::rename(&tmp, dst) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

pub fn unlink_stale_outputs(
    out_dir: Option<&Path>,
    explicit_o: Option<&Path>,
    crate_name: Option<&str>,
    extra_filename: Option<&str>,
) {
    if let Some(o_path) = explicit_o {
        maybe_unlink_protected(o_path);
    }
    let (Some(dir), Some(crate_name)) = (out_dir, crate_name) else {
        return;
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let lib_prefix = format!("lib{crate_name}");
    let extra = extra_filename.unwrap_or("");
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        let matches_crate = if !extra.is_empty() {
            (name.starts_with(&lib_prefix) || name.starts_with(crate_name)) && name.contains(extra)
        } else {
            name == crate_name
                || name.starts_with(&format!("{crate_name}."))
                || name.starts_with(&format!("{lib_prefix}."))
        };
        if matches_crate {
            maybe_unlink_protected(&entry.path());
        }
    }
}

fn maybe_unlink_protected(path: &Path) {
    #[cfg(unix)]
    {
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.is_file() {
                let readonly = (meta.permissions().mode() & 0o200) == 0;
                if readonly || meta.nlink() > 1 {
                    let _ = fs::remove_file(path);
                }
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}
