import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statfsSync } from "node:fs";
import { join, resolve } from "node:path";
import { intersectsMounts } from "../cleanup-safety";
import { formatBytes } from "./rust-cache";

const recognizedCacheScratch = /^(?:mekugi-(?:session-storage|core-tests|native-acceptance|protocol-tests)\.[A-Za-z0-9]+|mekugi-native-test-tmp(?:\.[A-Za-z0-9]+)?)$/;

function vanished(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ESRCH";
}

function collectProcessRefs(uid: number): string[] | null {
  const refs: string[] = [];
  for (const pid of readdirSync("/proc").filter(entry => /^\d+$/.test(entry))) {
    const base = join("/proc", pid);
    try {
      if (lstatSync(base).uid !== uid) continue;
      try { refs.push(readFileSync(join(base, "cmdline"), "utf8")); }
      catch (error) { if (!vanished(error) && (error as NodeJS.ErrnoException).code !== "EACCES") throw error; }
      for (const link of ["cwd", "exe"]) {
        try { refs.push(readlinkSync(join(base, link))); }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (!vanished(error) && code !== "EACCES" && code !== "EPERM") throw error;
        }
      }
      try {
        for (const fd of readdirSync(join(base, "fd"))) {
          try { refs.push(readlinkSync(join(base, "fd", fd))); }
          catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (!vanished(error) && code !== "EACCES" && code !== "EPERM") throw error;
          }
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!vanished(error) && code !== "EACCES" && code !== "EPERM") throw error;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (vanished(error) || code === "EACCES" || code === "EPERM") continue;
      return null;
    }
  }
  return refs;
}

function inspectScratchTree(path: string, uid: number, device: number, cutoff: number): number | null {
  const st = lstatSync(path);
  if (st.uid !== uid || st.dev !== device || st.mtimeMs >= cutoff) return null;
  let bytes = st.blocks * 512;
  if (st.isFile()) return bytes;
  if (!st.isDirectory()) return null;
  const names = readdirSync(path);
  if (names.includes(".git") || ["HEAD", "objects", "refs"].every(name => names.includes(name))) return null;
  for (const name of names) {
    const child = inspectScratchTree(join(path, name), uid, device, cutoff);
    if (child === null) return null;
    bytes += child;
  }
  return bytes;
}

export function cleanCacheScratch(
  cacheRoot: string,
  dryRun: boolean,
  idleMs = 2 * 60 * 60 * 1000,
  refsOverride?: string[],
): { removed: number; bytes: number } {
  const root = lstatSync(cacheRoot, { throwIfNoEntry: false });
  if (!root?.isDirectory() || realpathSync(cacheRoot) !== resolve(cacheRoot)) return { removed: 0, bytes: 0 };
  const uid = process.getuid!();
  if (root.uid !== uid) return { removed: 0, bytes: 0 };
  if (process.platform === "linux" && statfsSync(cacheRoot).type === 0x6969) return { removed: 0, bytes: 0 };
  const refs = refsOverride ?? (process.platform === "linux" ? collectProcessRefs(uid) : []);
  if (refs === null) return { removed: 0, bytes: 0 };
  const cutoff = Date.now() - idleMs;
  let removed = 0, bytes = 0;

  for (const name of readdirSync(cacheRoot)) {
    if (!recognizedCacheScratch.test(name)) continue;
    const path = join(cacheRoot, name);
    try {
      const st = lstatSync(path);
      if (!st.isDirectory() || st.uid !== uid || st.dev !== root.dev) continue;
      if (refs.some(ref => ref.includes(path))) continue;
      if (process.platform === "linux" && intersectsMounts(cacheRoot, path, readFileSync("/proc/self/mountinfo", "utf8"), false)) continue;
      const size = inspectScratchTree(path, uid, st.dev, cutoff);
      if (size === null) continue;
      if (process.platform === "linux" && intersectsMounts(cacheRoot, path, readFileSync("/proc/self/mountinfo", "utf8"), false)) continue;
      if (!dryRun) rmSync(path, { recursive: true });
      console.log(`${dryRun ? "Would remove" : "Removed"} stale cache scratch: ${path} (${formatBytes(size)})`);
      removed++;
      bytes += size;
    } catch (error) {
      if (vanished(error)) continue;
      throw error;
    }
  }
  return { removed, bytes };
}
