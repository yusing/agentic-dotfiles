mod depinfo;
mod fs_ops;
mod gc;
mod manifest;
mod sha256;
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
  cargo-cas-restore stats [--cas-dir DIR] [--json]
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
    let args: Vec<String> = env::args().skip(1).collect();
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
        "stats" => gc::run_stats_cli(&args[1..]),
        _ => wrapper::run_wrapper(&args),
    };
    process::exit(code);
}
