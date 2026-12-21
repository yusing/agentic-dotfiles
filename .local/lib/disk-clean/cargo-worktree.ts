import { spawnSync } from "node:child_process";
import { closeSync, constants, copyFileSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { cargoTarget, targetKey, ownerFile, targetFlock } from "./rust-cache";

const VERSION = "1.2.0";

function directories(path: string): string[] {
  return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(path, entry.name));
}

const STALE_HASH_WINDOW_MS = 24 * 60 * 60 * 1000;

// Copy only finished library units whose source stays in the same place across
// checkouts. Cargo rechecks features, compiler flags and transitive dependencies.
function seedProfile(source: string, dest: string, cargoHome: string): void {
  const fingerprints = join(source, ".fingerprint");
  if (!lstatSync(fingerprints, { throwIfNoEntry: false })?.isDirectory()) return;
  const entries: { group: string; crate: string; hash: string; unit: string; marker: string; ino: bigint; ctimeNs: bigint; mtimeMs: number }[] = [];
  const newestByCrate = new Map<string, number>();
  for (const group of directories(fingerprints)) {
    const match = /^(.+)-([a-f0-9]{16})$/.exec(basename(group));
    if (!match) continue;
    const crate = match[1], hash = match[2];
    try {
      const unit = readdirSync(group).find(name => /^lib-[\w-]+$/.test(name));
      if (!unit) continue;
      const marker = join(group, unit);
      const before = lstatSync(marker, { bigint: true });
      if (!before.isFile() || before.size === 0n) continue; // Cargo truncates this before rebuilding.
      const mtimeMs = Number(before.mtimeNs / 1_000_000n);
      entries.push({ group, crate, hash, unit, marker, ino: before.ino, ctimeNs: before.ctimeNs, mtimeMs });
      if (mtimeMs > (newestByCrate.get(crate) ?? -1)) newestByCrate.set(crate, mtimeMs);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  for (const { group, crate, hash, unit, marker, ino, ctimeNs, mtimeMs } of entries) {
    if ((newestByCrate.get(crate) ?? mtimeMs) - mtimeMs > STALE_HASH_WINDOW_MS) continue;
    try {
      const stem = unit.slice(4) + "-" + hash;
      const deps = join(source, "deps"), output = join(dest, "deps");
      // Proc macros can read checkout-relative files without reporting them to
      // Cargo. Rebuild these host libraries so Cargo rebuilds their consumers.
      if (["so", "dylib"].some(ext => lstatSync(join(deps, "lib" + stem + "." + ext), { throwIfNoEntry: false }))) continue;
      const depInfo = join(deps, stem + ".d");
      const fd = openSync(depInfo, constants.O_RDONLY | constants.O_NOFOLLOW);
      const prefix = Buffer.alloc(8192);
      let line: string;
      try { line = prefix.toString("utf8", 0, readSync(fd, prefix)); }
      finally { closeSync(fd); }
      const inputs = line.slice(line.indexOf(": ") + 2);
      if (!["registry/src", "git/checkouts"].some(path => inputs.startsWith(join(cargoHome, path).replaceAll(" ", "\\ ") + "/"))) continue;

      const fingerprint = join(dest, ".fingerprint", basename(group));
      mkdirSync(output, { recursive: true });
      mkdirSync(fingerprint, { recursive: true });
      function copy(path: string, to: string): void {
        const st = lstatSync(path);
        if (!st.isFile()) throw new Error("Not a regular Cargo artifact: " + path);
        const file = join(to, basename(path));
        copyFileSync(path, file, constants.COPYFILE_FICLONE);
        utimesSync(file, st.atimeMs / 1000, st.mtimeMs / 1000);
      }
      for (const ext of ["rlib", "rmeta"]) {
        const path = join(deps, "lib" + stem + "." + ext);
        if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) copy(path, output);
      }
      copy(depInfo, output);
      for (const name of ["dep-" + unit, unit + ".json", "invoked.timestamp"]) copy(join(group, name), fingerprint);
      // Never publish a fingerprint for a unit modified during the copy.
      const contents = readFileSync(marker);
      const after = lstatSync(marker, { bigint: true });
      if (ino === after.ino && ctimeNs === after.ctimeNs && contents.length)
        writeFileSync(join(fingerprint, unit), contents);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

// Seeding is optional. Leave commands and routing we cannot identify to Cargo.
function seedPaths(args: string[]): string[] {
  let command = "", profile = "";
  const triples: string[] = [];
  const cargoHome = resolve(process.env.CARGO_HOME || join(homedir(), ".cargo"));
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (i === 0 && arg.startsWith("+")) continue;
    const equal = arg.indexOf("=");
    const flag = equal === -1 ? arg : arg.slice(0, equal);
    if (flag === "--release" || flag === "-r") profile = "release";
    else if (flag === "--profile" || flag === "--target" || flag === "--config"
      || flag === "--manifest-path" || flag === "--color" || flag === "-m" || flag === "-Z") {
      const value = (equal === -1 ? args[++i] : arg.slice(equal + 1)) || "";
      if (flag === "--profile") profile = value;
      else if (flag === "--target") triples.push(value);
      else if (flag === "--config" && !/^(?:profile\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|build\.incremental)=/.test(value))
        return [];
    } else if (!command && !arg.startsWith("-")) command = arg;
  }
  if (!["build", "b", "check", "c", "test", "t", "run", "r", "bench", "clippy"].includes(command)) return [];
  if (triples.length === 0 && process.env.CARGO_BUILD_TARGET) triples.push(process.env.CARGO_BUILD_TARGET);
  if (process.env.CARGO_BUILD_BUILD_DIR
    || triples.some(triple => triple === "host-tuple" || !/^[a-zA-Z0-9_-]+$/.test(triple))) return [];
  if (!profile) profile = command === "bench" ? "release" : "debug";
  if (profile === "dev" || profile === "test") profile = "debug";
  if (profile === "bench") profile = "release";
  if (!/^[a-zA-Z0-9_-]+$/.test(profile)) return [];

  // Skip redundant seeding when cargo-cas-restore handles cross-worktree reuse.
  const casEnabled = process.env.CARGO_CAS_DISABLE !== "1";
  const envWrapper = process.env.RUSTC_WRAPPER;
  if (casEnabled && envWrapper && /(?:^|\/)cargo-cas-restore$/.test(envWrapper)) return [];

  // Stable Cargo has no public merged-config query. Detect possible configured
  // routing (including includes) conservatively instead of copying a guess.
  const configDirs = new Set([cargoHome]);
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    configDirs.add(join(dir, ".cargo"));
    if (dirname(dir) === dir) break;
  }
  for (const dir of configDirs) {
    for (const name of ["config", "config.toml"]) {
      const file = join(dir, name);
      if (!lstatSync(file, { throwIfNoEntry: false })) continue;
      const text = readFileSync(file, "utf8");
      if (/\b(?:target|build-dir|include)["']?\s*=/.test(text)) return [];
      if (casEnabled && envWrapper === undefined && /\brustc-wrapper["']?\s*=\s*["'][^"']*cargo-cas-restore["']/.test(text)) return [];
    }
  }
  // With --target, Cargo still puts host build dependencies in the host profile.
  return [...triples.map(triple => join(triple, profile)), profile];
}

function prepare(manifest: string, target: string, paths: string[]): void {
  if (realpathSync(target) !== target || lstatSync(target).uid !== process.getuid!())
    throw new Error("Refusing unsafe worktree target: " + target);
  const owner = join(target, ownerFile);
  const needsOwner = !lstatSync(owner, { throwIfNoEntry: false });
  const needsSeed = paths.some(path => !lstatSync(join(target, path), { throwIfNoEntry: false }));
  if (needsOwner || needsSeed) {
    const cwd = dirname(manifest);
    const git = (...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });
    const root = git("rev-parse", "--show-toplevel");
    if (root.status !== 0) return;
    const worktree = root.stdout.replace(/\n$/, "");
    const list = git("worktree", "list", "--porcelain", "-z");
    if (list.status !== 0 || !list.stdout.startsWith("worktree ")) return;
    const [first, type] = list.stdout.split("\0", 2);
    if (first.slice(9) === worktree) return;
    // For an absorbed submodule Git lists its administration directory, not
    // the checkout containing the workspace manifest.
    const primary = type === "bare" ? undefined : git("-C", first.slice(9), "rev-parse", "--show-toplevel");
    if (primary && primary.status !== 0) return;
    const primaryRoot = primary?.stdout.replace(/\n$/, "");
    if (primaryRoot === worktree) return;
    // An active Cargo (including a parent of this invocation) already pins
    // the target. Never block waiting to add an optional seed in that case.
    if (targetFlock(9, needsOwner ? 2 : 2 | 4)) {
      if (!lstatSync(owner, { throwIfNoEntry: false })) {
        // Upgrade an existing target only when Cargo identifies it as one.
        if (readdirSync(target).length !== 0 && !cargoTarget(target)) return;
        writeFileSync(owner, JSON.stringify({ worktree, manifest }), { flag: "wx" });
      }
      if (primaryRoot && needsSeed) {
        const mainManifest = join(primaryRoot, relative(worktree, manifest));
        const managed = join(dirname(target), targetKey(mainManifest));
        const source = lstatSync(managed, { throwIfNoEntry: false })?.isDirectory() ? managed : join(dirname(mainManifest), "target");
        try {
          const cargoHome = resolve(process.env.CARGO_HOME || join(homedir(), ".cargo"));
          for (const path of paths) {
            const dest = join(target, path);
            // Once a profile exists, Cargo owns its contents.
            const parent = dirname(dest);
            const stat = lstatSync(parent, { throwIfNoEntry: false });
            if ((!stat || (stat.isDirectory() && stat.uid === process.getuid!()))
              && !lstatSync(dest, { throwIfNoEntry: false }))
              seedProfile(join(source, path), dest, cargoHome);
          }
        } catch (error) { console.error("cargo: skipped remaining cache seed:", (error as Error).message); }
      }
    }
  }
  // fd 9 belongs to the calling shell and remains open across exec of Cargo.
  if (!targetFlock(9, 1)) throw new Error("Cannot pin worktree cache");
}

if (process.argv[2] === "--version") console.log(VERSION);
else {
  const manifest = process.argv[2];
  const target = join(homedir(), ".cache/rust/targets", targetKey(manifest));
  let paths: string[] = [];
  try { paths = seedPaths(process.argv.slice(3)); }
  catch (error) { console.error("cargo: skipped cache seed:", (error as Error).message); }
  prepare(manifest, target, paths);
  console.log("build.target-dir=" + JSON.stringify(target).replaceAll("\x7f", "\u007f"));
}
