mod depinfo;
mod fs_ops;
mod gc;
mod launch;
mod manifest;
mod sha256;
mod stats;
mod wrapper;

use std::env;
use std::process;

const VERSION: &str = env!("CARGO_PKG_VERSION");

const HELP: &str = "\
cargo-cas-restore - Before-build exact-key CAS restoration RUSTC_WRAPPER

USAGE:
  RUSTC_WRAPPER=cargo-cas-restore cargo build ...
  cargo-cas-restore gc [--cas-dir DIR] [--max-size SIZE] [--max-age-secs N]
                       [--grace-secs N] [--purge-unreferenced] [--live-target DIR]
                       [--dry-run] [--json]
  cargo-cas-restore stats [--cas-dir DIR] [--max-size SIZE] [--grace-secs N]
                          [--detail] [--zero] [--json]
  cargo-cas-restore --show-stats [...] | --zero-stats [...]
  cargo-cas-restore --version | --help

ENVIRONMENT:
  CARGO_CAS_DIR          CAS store path (default: $XDG_CACHE_HOME/rust/cas or ~/.cache/rust/cas)
  CARGO_CAS_DISABLE=1    Pass through directly to rustc without caching
  CARGO_CAS_MATERIALIZE  auto (default: reflink->hardlink->copy) | reflink | hardlink | copy
  CARGO_CAS_MAX_SIZE     Default max size for gc (default: 20G)
  CARGO_CAS_GRACE_SECS   Default grace window for gc in seconds (default: 3600)
  CARGO_CAS_LOG          Optional JSONL file path for hit/miss/passthrough telemetry
";

fn main() {
    let mut raw = env::args();
    let argv0 = raw.next().unwrap_or_default();
    let args: Vec<String> = raw.collect();
    if std::path::Path::new(&argv0)
        .file_name()
        .and_then(|s| s.to_str())
        == Some("cargo-cas-launch")
    {
        process::exit(launch::run_launch(&args));
    }
    if args.is_empty() {
        eprintln!("{HELP}");
        process::exit(2);
    }
    let code = match args[0].as_str() {
        "--version" | "-V" => {
            println!("{VERSION}");
            0
        }
        "--help" | "-h" => {
            print!("{HELP}");
            0
        }
        "gc" => gc::run_gc_cli(&args[1..]),
        "stats" | "--show-stats" => stats::run_stats_cli(&args[1..]),
        "--zero-stats" => {
            let mut z_args = Vec::with_capacity(args.len());
            z_args.push("--zero".to_string());
            z_args.extend(args[1..].iter().cloned());
            stats::run_stats_cli(&z_args)
        }
        "launch" => launch::run_launch(&args[1..]),
        _ => wrapper::run_wrapper(&args),
    };
    process::exit(code);
}
