import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statfsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { intersectsMounts } from "../cleanup-safety";

export const ownerFile = ".cargo-worktree-owner";
export const targetKey = (manifest: string) => createHash("sha256").update(manifest).digest("hex");
declare function flock(fd: number, operation: number): number;
export const targetFlock = (fd: number, operation: number) => flock(fd, operation) === 0;

const signature = "Signature: 8a477f597d28d172789f06886806bc55";
const sessionName = /^s-[a-z0-9]+-[a-z0-9]+-working$/;
const profileLocks = [".cargo-lock", ".cargo-build-lock", ".cargo-artifact-lock"];

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function hasCacheTag(path: string): boolean {
  const tag = join(path, "CACHEDIR.TAG");
  return lstatSync(tag, { throwIfNoEntry: false })?.isFile() === true
    && readFileSync(tag, "utf8").startsWith(signature);
}

function hasProfileLock(path: string): boolean {
  const first = directories(path);
  return [...first, ...first.flatMap(directories)].some(profile =>
    lstatSync(join(profile, ".cargo-lock"), { throwIfNoEntry: false })?.isFile() === true
  );
}

export function cargoTarget(path: string): boolean {
  try {
    return lstatSync(join(path, ".rustc_info.json")).isFile()
      && (hasCacheTag(path) || hasProfileLock(path));
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

function directories(path: string): string[] {
  return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(path, entry.name));
}

export function discoverManagedRustTargets(root: string): string[] {
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory() || realpathSync(root) !== resolve(root)) return [];
  return directories(root).filter(cargoTarget);
}

export function discoverRustTargets(projects: string): string[] {
  const targets: string[] = [];
  function visit(path: string): void {
    if (cargoTarget(path)) { targets.push(path); return; }
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.isDirectory() && ![".git", "node_modules", ".venv"].includes(entry.name)) visit(join(path, entry.name));
    }
  }
  try { visit(projects); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return targets;
}

function removableTree(path: string, uid: number, device: number, cutoff?: number): boolean {
  const st = lstatSync(path);
  if (st.uid !== uid || st.dev !== device || (cutoff !== undefined && st.mtimeMs >= cutoff)) return false;
  if (st.isFile()) return true;
  if (!st.isDirectory()) return false;
  const names = readdirSync(path);
  return names.every(name => name !== ".git" && name !== "CACHEDIR.TAG" && !profileLocks.includes(name)
    && removableTree(join(path, name), uid, device, cutoff));
}

function lockFile(path: string, uid: number, device: number): number | undefined {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if (["ENOENT", "ELOOP", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
    throw error;
  }
  let held = false;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== uid || stat.dev !== device) return;
    if (!targetFlock(fd, 2 | 4)) return;
    const current = lstatSync(path);
    if (current.ino !== stat.ino || current.dev !== stat.dev) return;
    held = true;
    return fd;
  } finally { if (!held) closeSync(fd); }
}

function acquireProfileLocks(target: string, uid: number, device: number): number[] | undefined {
  const locks: number[] = [];
  const first = directories(target);
  const profiles = [...first, ...first.flatMap(directories)];
  try {
    for (const profile of profiles) {
      for (const name of profileLocks) {
        const path = join(profile, name);
        if (!lstatSync(path, { throwIfNoEntry: false })) continue;
        const fd = lockFile(path, uid, device);
        if (fd === undefined) {
          for (const held of locks) closeSync(held);
          return undefined;
        }
        locks.push(fd);
      }
    }
    return locks;
  } catch (error) {
    for (const held of locks) closeSync(held);
    throw error;
  }
}

function inspectRemovableTarget(path: string, uid: number, device: number, cutoff: number): number | null {
  const st = lstatSync(path);
  if (st.uid !== uid || st.dev !== device || st.mtimeMs >= cutoff) return null;
  let bytes = st.blocks * 512;
  if (st.isFile()) return bytes;
  if (!st.isDirectory()) return null;
  for (const name of readdirSync(path)) {
    if (name === ".git") return null;
    const child = inspectRemovableTarget(join(path, name), uid, device, cutoff);
    if (child === null) return null;
    bytes += child;
  }
  return bytes;
}

function depInfoTokens(content: string): string[] {
  const tokens: string[] = [];
  let current = "";
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === "\\" && i + 1 < content.length) {
      const next = content[i + 1];
      if (next === "\n" || next === "\r") {
        if (current) { tokens.push(current); current = ""; }
        i++;
      } else {
        current += next;
        i++;
      }
    } else if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      if (current) { tokens.push(current); current = ""; }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

export function inferManifestFromDepInfo(target: string, key: string): string | undefined {
  const first = directories(target);
  const profiles = [...first, ...first.flatMap(directories)];
  const scanDirs = [...profiles, ...profiles.map(profile => join(profile, "deps"))];
  const checkedDirs = new Set<string>();
  const buffer = Buffer.alloc(8192);
  let scanned = 0;
  for (const dir of scanDirs) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); }
    catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".d")) continue;
      if (++scanned > 500) return undefined;
      let fd: number | undefined;
      let text = "";
      try {
        fd = openSync(join(dir, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const read = readSync(fd, buffer, 0, buffer.length, 0);
        text = buffer.toString("utf8", 0, read);
      } catch { continue; }
      finally { if (fd !== undefined) closeSync(fd); }
      for (const raw of depInfoTokens(text)) {
        const token = raw.endsWith(":") ? raw.slice(0, -1) : raw;
        if (!token.startsWith("/") || token.includes("/.cargo/") || token.includes("/.cache/") || token.includes("/.rustup/")) continue;
        let cur = dirname(token);
        while (cur && cur !== "/" && !checkedDirs.has(cur)) {
          checkedDirs.add(cur);
          const candidate = join(cur, "Cargo.toml");
          if (targetKey(candidate) === key) return candidate;
          cur = dirname(cur);
        }
      }
    }
  }
  return undefined;
}

export function sweepLegacyCargoTarget(target: string, dryRun: boolean): void {
  const root = lstatSync(target, { throwIfNoEntry: false });
  if (!root) return;
  const uid = process.getuid!(), device = root.dev;
  const mounted = () => intersectsMounts(target, target, readFileSync("/proc/self/mountinfo", "utf8"));
  const skip = (reason: string) => console.log(`Skipped legacy Cargo target ${target}: ${reason}.`);
  if (!root.isDirectory() || root.uid !== uid || realpathSync(target) !== resolve(target)
    || !hasCacheTag(target) || mounted() || statfsSync(target).type === 0x6969) {
    return skip("not a safely identified local Cargo target");
  }
  const hash = /-([0-9a-f]{16})(?:\..*)?$/;
  const first = directories(target);
  for (const profile of [...first, ...first.flatMap(directories)]) {
    const fingerprint = join(profile, ".fingerprint");
    if (!lstatSync(fingerprint, { throwIfNoEntry: false })) continue;
    const locks: number[] = [];
    try {
      const names = readdirSync(profile);
      const buckets = [".fingerprint", "build", "deps", "native", "examples"]
        .filter(name => names.includes(name)).map(name => join(profile, name));
      if (realpathSync(profile) !== profile || [profile, ...buckets].some(path => {
        const stat = lstatSync(path);
        return !stat.isDirectory() || stat.uid !== uid || stat.dev !== device;
      })) {
        skip(`unsafe layout in ${profile}`);
        continue;
      }
      const requiredLocks = profileLocks.filter(name => name === ".cargo-lock" || names.includes(name));
      for (const name of requiredLocks) {
        const fd = lockFile(join(profile, name), uid, device);
        if (fd === undefined) break;
        locks.push(fd);
      }
      if (locks.length !== requiredLocks.length) {
        skip(`busy or indeterminate locks in ${profile}`);
        continue;
      }
      // A Cargo fingerprint identifies the group. The retired path is no
      // longer used by default, so only lock availability and safety matter.
      const groups = new Map<string, string[]>();
      for (const entry of readdirSync(fingerprint, { withFileTypes: true })) {
        const key = /^[\w-]+-([0-9a-f]{16})$/.exec(entry.name)?.[1];
        if (key && entry.isDirectory()) {
          const path = join(fingerprint, entry.name);
          const invoked = lstatSync(join(path, "invoked.timestamp"), { throwIfNoEntry: false })?.isFile()
            || (lstatSync(join(profile, "build", entry.name, "invoked.timestamp"), { throwIfNoEntry: false })?.isFile()
              && readdirSync(path).some(name => name.startsWith("run-build-script-") && lstatSync(join(path, name), { throwIfNoEntry: false })?.isFile()));
          if (!invoked) continue;
          const group = groups.get(key);
          if (group) group.push(path);
          else groups.set(key, [path]);
        }
      }
      for (const bucket of [profile, ...buckets.filter(path => path !== fingerprint)]) {
        const allowsDirectories = bucket === join(profile, "build") || bucket === join(profile, "native");
        for (const entry of readdirSync(bucket, { withFileTypes: true })) {
          const key = hash.exec(entry.name)?.[1];
          if (!key) continue;
          if (entry.isDirectory() && !allowsDirectories) groups.delete(key);
          else groups.get(key)?.push(join(bucket, entry.name));
        }
      }
      const eligible = [...groups.values()].filter(group => group.every(path => removableTree(path, uid, device)));
      if (mounted()) return skip("mount layout changed");
      for (const group of eligible) {
        // Keep the fingerprint if an artifact removal fails.
        for (const path of group.toReversed()) {
          if (!dryRun) rmSync(path, { recursive: true });
          console.log(`${dryRun ? "Would remove" : "Removed"}: ${path}`);
        }
      }
    } finally { for (const fd of locks) closeSync(fd); }
  }
}

function allocatedTreeBytes(path: string): number {
  const st = lstatSync(path);
  let bytes = st.blocks * 512;
  if (st.isDirectory()) {
    for (const name of readdirSync(path)) {
      bytes += allocatedTreeBytes(join(path, name));
    }
  }
  return bytes;
}

// Keep the newest fingerprint hash per (crate, unit kind) and anything used
// within maxAgeMs; prune older superseded hashes so active targets do not
// accumulate duplicate .rlib/.rmeta/test binaries or pin stale CAS hardlinks.
export function sweepStaleCargoArtifacts(
  target: string,
  dryRun: boolean,
  maxAgeMs = 24 * 60 * 60 * 1000,
): { removed: number; bytes: number; busy: number } {
  if (realpathSync(target) !== resolve(target) || !cargoTarget(target)) {
    throw new Error(`Refusing non-Cargo target: ${target}`);
  }
  const root = lstatSync(target);
  const uid = process.getuid!();
  const result = { removed: 0, bytes: 0, busy: 0 };
  if (!root.isDirectory() || root.uid !== uid) return result;
  if (process.platform === "linux" && statfsSync(target).type === 0x6969) return result;
  const device = root.dev;
  const cutoff = Date.now() - maxAgeMs;
  const hashRe = /-([0-9a-f]{16})(?:\..*)?$/;
  const unitRe = /^(?:lib|bin|test|bench|example|build-script|run-build-script)-.+$/;
  const mounted = (path: string) =>
    process.platform === "linux" && intersectsMounts(target, path, readFileSync("/proc/self/mountinfo", "utf8"));

  const first = directories(target);
  for (const profile of [...first, ...first.flatMap(directories)]) {
    const fingerprint = join(profile, ".fingerprint");
    if (!lstatSync(fingerprint, { throwIfNoEntry: false })?.isDirectory()) continue;
    const names = readdirSync(profile);
    const buckets = [".fingerprint", "build", "deps", "native", "examples"]
      .filter(name => names.includes(name))
      .map(name => join(profile, name));
    if (realpathSync(profile) !== profile || [profile, ...buckets].some(path => {
      const stat = lstatSync(path);
      return !stat.isDirectory() || stat.uid !== uid || stat.dev !== device;
    })) continue;
    const locks = lockProfile(profile, uid, device);
    if (!locks) { result.busy++; continue; }
    try {
      const byUnit = new Map<string, { hash: string; fpPath: string; lastUse: number }[]>();
      const fpByHash = new Map<string, string[]>();
      for (const entry of readdirSync(fingerprint, { withFileTypes: true })) {
        const match = /^([\w-]+)-([0-9a-f]{16})$/.exec(entry.name);
        if (!match || !entry.isDirectory()) continue;
        const crate = match[1], hash = match[2];
        const fpPath = join(fingerprint, entry.name);
        const directTs = lstatSync(join(fpPath, "invoked.timestamp"), { throwIfNoEntry: false });
        const buildTs = lstatSync(join(profile, "build", entry.name, "invoked.timestamp"), { throwIfNoEntry: false });
        const fpEntries = readdirSync(fpPath);
        const tsStat = directTs?.isFile()
          ? directTs
          : (buildTs?.isFile() && fpEntries.some(n => n.startsWith("run-build-script-") && lstatSync(join(fpPath, n), { throwIfNoEntry: false })?.isFile()))
            ? buildTs
            : undefined;
        if (!tsStat) continue;
        const unitKey = `${crate}\0${fpEntries.filter(n => unitRe.test(n)).sort().join(",")}`;
        const list = byUnit.get(unitKey) ?? [];
        list.push({ hash, fpPath, lastUse: tsStat.mtimeMs });
        byUnit.set(unitKey, list);
        const fps = fpByHash.get(hash) ?? [];
        fps.push(fpPath);
        fpByHash.set(hash, fps);
      }

      const keptHashes = new Set<string>();
      const staleHashes = new Set<string>();
      for (const variants of byUnit.values()) {
        variants.sort((a, b) => b.lastUse - a.lastUse);
        for (let i = 0; i < variants.length; i++) {
          if (i === 0 || variants[i].lastUse >= cutoff) keptHashes.add(variants[i].hash);
          else staleHashes.add(variants[i].hash);
        }
      }
      for (const hash of keptHashes) staleHashes.delete(hash);
      if (staleHashes.size === 0) continue;

      const groups = new Map<string, string[]>();
      for (const hash of staleHashes) groups.set(hash, [...(fpByHash.get(hash) ?? [])]);
      for (const bucket of [profile, ...buckets.filter(path => path !== fingerprint)]) {
        const allowsDirectories = bucket === join(profile, "build") || bucket === join(profile, "native");
        for (const entry of readdirSync(bucket, { withFileTypes: true })) {
          const key = hashRe.exec(entry.name)?.[1];
          if (!key || !groups.has(key)) continue;
          if (entry.isDirectory() && !allowsDirectories) groups.delete(key);
          else groups.get(key)!.push(join(bucket, entry.name));
        }
      }
      if (mounted(profile)) continue;
      for (const group of groups.values()) {
        if (!group.every(path => removableTree(path, uid, device) && !mounted(path))) continue;
        let groupBytes = 0;
        for (const path of group) groupBytes += allocatedTreeBytes(path);
        for (const path of group.toReversed()) {
          if (!dryRun) rmSync(path, { recursive: true });
        }
        result.removed++;
        result.bytes += groupBytes;
      }
    } finally { for (const fd of locks) closeSync(fd); }
  }
  return result;
}

export function cleanRustWorkingSessions(target: string, dryRun: boolean): { removed: number; locked: number } {
  if (realpathSync(target) !== resolve(target) || !cargoTarget(target)) throw new Error(`Refusing non-Cargo target: ${target}`);
  const uid = process.getuid!();
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  let removed = 0, locked = 0;
  // Cargo uses target/profile or target/triple/profile, including custom profiles.
  const first = directories(target);
  const profiles = [...first, ...first.flatMap(path => directories(path))];
  for (const profile of profiles) {
    const incremental = join(profile, "incremental");
    let crates: string[];
    try {
      if (!lstatSync(incremental).isDirectory()) continue;
      crates = directories(incremental);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const crate of crates) for (const name of readdirSync(crate)) {
      if (!sessionName.test(name)) continue;
      const path = join(crate, name);
      const before = lstatSync(path);
      if (!before.isDirectory() || before.uid !== uid || before.mtimeMs >= cutoff) continue;
      const lockPath = join(crate, `${name.slice(0, -"-working".length)}.lock`);
      const mountInfo = readFileSync("/proc/self/mountinfo", "utf8");
      if (intersectsMounts(target, path, mountInfo) || intersectsMounts(target, lockPath, mountInfo)) continue;
      const fd = lockFile(lockPath, uid, before.dev);
      if (fd === undefined) { locked++; continue; }
      try {
        const lock = fstatSync(fd);
        const current = lstatSync(path), currentLock = lstatSync(lockPath);
        if (current.ino !== before.ino || current.dev !== before.dev || currentLock.ino !== lock.ino || currentLock.dev !== lock.dev) continue;
        if (!removableTree(path, uid, before.dev, cutoff)) continue;
        const latestMountInfo = readFileSync("/proc/self/mountinfo", "utf8");
        if (intersectsMounts(target, path, latestMountInfo) || intersectsMounts(target, lockPath, latestMountInfo)) continue;
        if (!dryRun) rmSync(path, { recursive: true });
        console.log(`${dryRun ? "Would remove" : "Removed"} abandoned Rust session: ${path}`);
        removed++;
      } finally { closeSync(fd); }
    }
  }
  return { removed, locked };
}

// Cargo holds every present profile lock for a whole build, and rustc only
// writes incremental state while Cargo runs it, so holding them excludes writers.
function lockProfile(profile: string, uid: number, device: number): number[] | undefined {
  const names = profileLocks.filter(name => lstatSync(join(profile, name), { throwIfNoEntry: false }));
  if (!names.includes(".cargo-lock")) return;
  const locks: number[] = [];
  for (const name of names) {
    const fd = lockFile(join(profile, name), uid, device);
    if (fd === undefined) {
      for (const held of locks) closeSync(held);
      return;
    }
    locks.push(fd);
  }
  return locks;
}

function newestMtime(path: string): number {
  return readdirSync(path).reduce((newest, name) => {
    const st = lstatSync(join(path, name), { throwIfNoEntry: false });
    return Math.max(newest, st?.mtimeMs ?? 0);
  }, lstatSync(path).mtimeMs);
}

// Every feature set, flag set and checkout gets its own `<crate>-<id>` directory,
// and rustc only collects sessions inside the one it is using. Keep the newest
// four per crate (a library is built, checked, test-built and test-checked) and
// anything used within a day; the cost of a mistake is one non-incremental
// rebuild of that variant.
export function cleanStaleIncremental(target: string, dryRun: boolean): { removed: number; bytes: number; busy: number } {
  if (realpathSync(target) !== resolve(target) || !cargoTarget(target)) throw new Error(`Refusing non-Cargo target: ${target}`);
  const uid = process.getuid!();
  const keep = 4;
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const result = { removed: 0, bytes: 0, busy: 0 };
  const first = directories(target);
  for (const profile of [...first, ...first.flatMap(directories)]) {
    const incremental = join(profile, "incremental");
    const st = lstatSync(incremental, { throwIfNoEntry: false });
    if (!st?.isDirectory() || st.uid !== uid) continue;
    const locks = lockProfile(profile, uid, st.dev);
    if (!locks) { result.busy++; continue; }
    try {
      const crates = new Map<string, { path: string; lastUse: number }[]>();
      for (const path of directories(incremental)) {
        const name = /^(\w+)-[a-z0-9]+$/.exec(basename(path))?.[1];
        if (!name) continue;
        const variants = crates.get(name) ?? [];
        variants.push({ path, lastUse: newestMtime(path) });
        crates.set(name, variants);
      }
      for (const variants of crates.values()) {
        variants.sort((a, b) => b.lastUse - a.lastUse);
        for (const { path, lastUse } of variants.slice(keep)) {
          if (lastUse >= cutoff) continue;
          const size = inspectRemovableTarget(path, uid, st.dev, cutoff);
          if (size === null) continue;
          if (intersectsMounts(target, path, readFileSync("/proc/self/mountinfo", "utf8"))) continue;
          if (!dryRun) rmSync(path, { recursive: true });
          console.log(`${dryRun ? "Would remove" : "Removed"} stale Rust incremental cache: ${path} (${formatBytes(size)})`);
          result.removed++;
          result.bytes += size;
        }
      }
    } finally { for (const fd of locks) closeSync(fd); }
  }
  return result;
}

export function cleanOrphanWorktrees(root: string, dryRun: boolean): void {
  if (!lstatSync(root, { throwIfNoEntry: false }) || realpathSync(root) !== root) return;
  const uid = process.getuid!();
  for (const target of directories(root)) {
    const key = basename(target);
    if (!/^[a-f0-9]{64}$/.test(key)) continue;
    const marker = join(target, ownerFile);
    const st = lstatSync(marker, { throwIfNoEntry: false });
    if (!st?.isFile() || st.uid !== uid || st.size > 32768) continue;
    const fd = openSync(target, constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const dir = fstatSync(fd);
      if (dir.uid !== uid || !targetFlock(fd, 2 | 4)) continue; // busy, including a build in a just-removed checkout
      let value: unknown;
      try { value = JSON.parse(readFileSync(marker, "utf8")); }
      catch (error) { if (error instanceof SyntaxError) continue; throw error; }
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
      const owner = value as Record<string, unknown>;
      if (typeof owner.worktree !== "string" || typeof owner.manifest !== "string"
        || resolve(owner.worktree) !== owner.worktree || resolve(owner.manifest) !== owner.manifest
        || !owner.manifest.startsWith(owner.worktree + "/") || basename(owner.manifest) !== "Cargo.toml"
        || targetKey(owner.manifest) !== key) continue;
      const worktree = owner.worktree;
      function gone(): boolean {
        try {
          lstatSync(worktree);
          lstatSync(join(worktree, ".git"));
          return false;
        } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
      }
      if (!gone()) continue;
      const safe = (path: string): boolean => readdirSync(path, { withFileTypes: true }).every(entry => {
        const child = join(path, entry.name), stat = lstatSync(child);
        return entry.name !== ".git" && stat.uid === uid && stat.dev === dir.dev
          && (!stat.isDirectory() || safe(child));
      });
      const mounted = () => process.platform === "linux" && intersectsMounts(root, target, readFileSync("/proc/self/mountinfo", "utf8"));
      if (dir.dev !== lstatSync(root).dev || mounted() || !safe(target) || !gone() || mounted()) continue;
      if (!dryRun) rmSync(target, { recursive: true });
      console.log(`${dryRun ? "Would remove" : "Removed"} orphan worktree target: ${target} (checkout: ${owner.worktree})`);
    } finally { closeSync(fd); }
  }
}

function manifestMissing(manifest: string): boolean {
  try {
    lstatSync(manifest);
    return false;
  } catch (error) {
    return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
}

export function cleanDeadManagedTargets(
  root: string,
  dryRun: boolean,
  idleMs = 2 * 60 * 60 * 1000,
): { removed: number; bytes: number; targets: string[] } {
  const result = { removed: 0, bytes: 0, targets: [] as string[] };
  const rootStat = lstatSync(root, { throwIfNoEntry: false });
  if (!rootStat?.isDirectory() || realpathSync(root) !== resolve(root)) return result;
  const uid = process.getuid!();
  if (rootStat.uid !== uid) return result;
  if (process.platform === "linux" && statfsSync(root).type === 0x6969) return result;
  const cutoff = Date.now() - idleMs;

  for (const target of directories(root)) {
    const key = basename(target);
    if (!/^[a-f0-9]{64}$/.test(key)) continue;
    if (lstatSync(join(target, ownerFile), { throwIfNoEntry: false })) continue;
    if (!cargoTarget(target)) continue;
    const fd = openSync(target, constants.O_DIRECTORY | constants.O_NOFOLLOW);
    let locks: number[] | undefined;
    try {
      const dir = fstatSync(fd);
      if (dir.uid !== uid || dir.dev !== rootStat.dev || !targetFlock(fd, 2 | 4)) continue;
      if (dir.mtimeMs >= cutoff) continue;
      const infoStat = lstatSync(join(target, ".rustc_info.json"), { throwIfNoEntry: false });
      if (!infoStat?.isFile() || infoStat.mtimeMs >= cutoff) continue;
      locks = acquireProfileLocks(target, uid, dir.dev);
      if (!locks) continue;
      const manifest = inferManifestFromDepInfo(target, key);
      if (!manifest || !manifestMissing(manifest)) continue;
      const mounted = () => process.platform === "linux" && intersectsMounts(root, target, readFileSync("/proc/self/mountinfo", "utf8"));
      if (mounted()) continue;
      const size = inspectRemovableTarget(target, uid, dir.dev, cutoff);
      if (size === null || !manifestMissing(manifest) || mounted()) continue;
      if (!dryRun) rmSync(target, { recursive: true });
      console.log(`${dryRun ? "Would remove" : "Removed"} dead managed Rust target: ${target} (missing manifest: ${manifest}, ${formatBytes(size)})`);
      result.removed++;
      result.bytes += size;
      result.targets.push(target);
    } finally {
      if (locks) for (const lock of locks) closeSync(lock);
      closeSync(fd);
    }
  }
  return result;
}

export function cleanIdleInTreeTargets(
  roots: string[],
  dryRun: boolean,
  idleMs = 2 * 60 * 60 * 1000,
): { removed: number; bytes: number; skippedRecent: number; targets: string[] } {
  const result = { removed: 0, bytes: 0, skippedRecent: 0, targets: [] as string[] };
  const uid = process.getuid!();
  const cutoff = Date.now() - idleMs;
  const seen = new Set<string>();

  for (const root of roots) {
    for (const target of discoverRustTargets(root)) {
      let canonical: string;
      try { canonical = realpathSync(target); }
      catch { continue; }
      if (canonical !== resolve(target) || seen.has(canonical)) continue;
      seen.add(canonical);
      if (basename(target) !== "target") continue;
      if (lstatSync(join(dirname(target), "Cargo.toml"), { throwIfNoEntry: false })?.isFile() !== true) continue;
      const st = lstatSync(target, { throwIfNoEntry: false });
      if (!st?.isDirectory() || st.uid !== uid || !cargoTarget(target)) continue;
      if (process.platform === "linux" && statfsSync(target).type === 0x6969) continue;
      const mounted = () => process.platform === "linux" && intersectsMounts(target, target, readFileSync("/proc/self/mountinfo", "utf8"));
      if (mounted()) continue;
      const infoStat = lstatSync(join(target, ".rustc_info.json"), { throwIfNoEntry: false });
      if (st.mtimeMs >= cutoff || !infoStat?.isFile() || infoStat.mtimeMs >= cutoff) {
        result.skippedRecent++;
        continue;
      }
      const locks = acquireProfileLocks(target, uid, st.dev);
      if (!locks) continue;
      try {
        const size = inspectRemovableTarget(target, uid, st.dev, cutoff);
        if (size === null) {
          result.skippedRecent++;
          continue;
        }
        if (mounted()) continue;
        if (!dryRun) rmSync(target, { recursive: true });
        console.log(`${dryRun ? "Would remove" : "Removed"} idle in-tree Rust target: ${target} (${formatBytes(size)})`);
        result.removed++;
        result.bytes += size;
        result.targets.push(target);
      } finally { for (const lock of locks) closeSync(lock); }
    }
  }
  return result;
}
