import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { additionalContext } from "./lib/hook_response.ts";
import { asString, handleVersion, isRecord, readEvent, runCommand, runMain, writeJson } from "./lib/hook_runtime.ts";
import { tryWithLockedFile, withLockedFile } from "./lib/locked_state.ts";
import { eventSessionId, pruneOldEntries, sessionStateFile } from "./lib/session_scope.ts";

export const VERSION = "1.1.1";

const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;
const THRESHOLD_250M = 250 * MIB;
const THRESHOLD_500M = 500 * MIB;
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type Threshold = {
  level: number;
  label: string;
};

export type LowFreeTier = {
  tier: number;
  label: string;
};

const SCAN_INTERVAL_MS = 30_000;
const RECOVERY_MARGIN = 128 * MIB;

export function sessionThresholdForBytes(usedBytes: number): Threshold | null {
  if (!Number.isFinite(usedBytes) || usedBytes <= THRESHOLD_250M) {
    return null;
  }
  if (usedBytes <= THRESHOLD_500M) {
    return { level: THRESHOLD_250M, label: "250 MiB" };
  }
  if (usedBytes <= GIB) {
    return { level: THRESHOLD_500M, label: "500 MiB" };
  }
  const gib = Math.floor((usedBytes - 1) / GIB);
  return { level: gib * GIB, label: `${gib} GiB` };
}

export function lowFreeTierForBytes(availBytes: number): LowFreeTier | null {
  if (!Number.isFinite(availBytes) || availBytes >= 2 * GIB) {
    return null;
  }
  if (availBytes >= GIB) {
    return { tier: 1, label: "2 GiB" };
  }
  if (availBytes >= THRESHOLD_500M) {
    return { tier: 2, label: "1 GiB" };
  }
  if (availBytes >= THRESHOLD_250M) {
    return { tier: 3, label: "500 MiB" };
  }
  return { tier: 4, label: "250 MiB" };
}

function formatBytes(bytes: number): string {
  if (bytes >= GIB) {
    return `${(bytes / GIB).toFixed(2)} GiB`;
  }
  return `${Math.round(bytes / MIB)} MiB`;
}

function resolveTmpDir(): string {
  const configured = process.env.TMP_STORAGE_WARN_DIR || process.env.TMPDIR;
  if (configured && configured.length > 0) {
    return configured;
  }
  return "/tmp";
}

function resolveSessionTmpDir(event: Record<string, unknown>, tmpDir: string): string | undefined {
  const envDir = process.env.SESSION_TMP;
  if (envDir && envDir.length > 0) {
    return envDir;
  }
  const sessionId = eventSessionId(event);
  if (sessionId && SAFE_SESSION_ID.test(sessionId)) {
    return path.join(tmpDir, `mekugi-session-${sessionId}`);
  }
  return undefined;
}

function dirSizeBytes(dir: string): number | null {
  // Count allocated blocks once per inode, without following symlinks.
  const result = runCommand(["du", "-sk", "--", dir]);
  const kib = Number.parseInt(result.stdout, 10);
  return result.status === 0 && Number.isFinite(kib) ? kib * 1024 : null;
}

function readSessionTmpBytes(event: Record<string, unknown>, tmpDir: string): { bytes: number | null; pathLabel: string } | null {
  const sessionDir = resolveSessionTmpDir(event, tmpDir);
  const overrideRaw = process.env.TMP_STORAGE_WARN_SESSION_BYTES;
  if (overrideRaw !== undefined && overrideRaw.length > 0) {
    const parsed = Number(overrideRaw);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return { bytes: parsed, pathLabel: sessionDir ?? "$SESSION_TMP" };
  }
  if (!sessionDir || !fs.existsSync(sessionDir)) return null;
  return { bytes: dirSizeBytes(sessionDir), pathLabel: sessionDir };
}

function readTmpDirFree(tmpDir: string): { availBytes: number; totalBytes?: number } | null {
  const overrideRaw = process.env.TMP_STORAGE_WARN_FREE_BYTES;
  if (overrideRaw !== undefined && overrideRaw.length > 0) {
    const parsed = Number(overrideRaw);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    const totalRaw = process.env.TMP_STORAGE_WARN_TOTAL_BYTES;
    const totalParsed = totalRaw !== undefined && totalRaw.length > 0 ? Number(totalRaw) : NaN;
    return {
      availBytes: parsed,
      totalBytes: Number.isFinite(totalParsed) && totalParsed > 0 ? totalParsed : undefined,
    };
  }
  try {
    const stat = fs.statfsSync(tmpDir);
    const totalBytes = stat.blocks * stat.bsize;
    const availBytes = stat.bavail * stat.bsize;
    return { availBytes, totalBytes };
  } catch {
    return null;
  }
}

function stateRootDir(): string {
  const stateHome = process.env.XDG_STATE_HOME
    || path.join(process.env.HOME || os.homedir(), ".local", "state");
  return path.join(stateHome, "tmp-storage-warn");
}

// The locked file is also the watermark. Don't replace its inode.
function readLevel(file: string): number {
  try {
    const level = Number(fs.readFileSync(file, "utf8"));
    if (Number.isSafeInteger(level) && level > 0) return level;
  } catch {
    // First observation or unavailable state.
  }
  return 0;
}

function checkSession(event: Record<string, unknown>, tmpDir: string, file: string): string | undefined {
  return tryWithLockedFile(file, () => {
    const stat = fs.statSync(file);
    const age = Date.now() - stat.mtimeMs;
    // A supplied measurement needs no directory walk.
    if (!process.env.TMP_STORAGE_WARN_SESSION_BYTES && stat.size > 0 && age >= 0 && age < SCAN_INTERVAL_MS) return;
    const usage = readSessionTmpBytes(event, tmpDir);
    if (!usage) return;
    const previous = readLevel(file);
    if (usage.bytes === null) {
      // A failed walk still costs a scan. Advance the clock, not the tier.
      fs.writeFileSync(file, String(previous));
      return;
    }
    const crossed = sessionThresholdForBytes(usage.bytes);
    const retained = sessionThresholdForBytes(usage.bytes + RECOVERY_MARGIN)?.level ?? 0;
    const next = Math.max(crossed?.level ?? 0, Math.min(previous, retained));
    fs.writeFileSync(file, String(next));
    if (crossed && crossed.level > previous) {
      return `Warning: SESSION_TMP (${usage.pathLabel}) exceeded ${crossed.label} (currently ${formatBytes(usage.bytes)}). Clean up unneeded temporary files in $SESSION_TMP.`;
    }
  });
}

function checkFreeSpace(tmpDir: string, root: string): string | undefined {
  // Sessions with different TMPDIRs can share the same filesystem.
  const file = path.join(root, "free-" + fs.statSync(tmpDir).dev + ".level");
  return withLockedFile(file, () => {
    const free = readTmpDirFree(tmpDir);
    if (!free) return;
    const previous = readLevel(file);
    const crossed = lowFreeTierForBytes(free.availBytes);
    // Worsening pressure always alerts immediately. To re-arm a tier,
    // space must first recover by more than boundary fluctuations.
    const retained = lowFreeTierForBytes(free.availBytes - RECOVERY_MARGIN)?.tier ?? 0;
    const next = Math.max(crossed?.tier ?? 0, Math.min(previous, retained));
    if (next !== previous) fs.writeFileSync(file, String(next));
    if (crossed && crossed.tier > previous) {
      const total = free.totalBytes !== undefined ? ` of ${formatBytes(free.totalBytes)}` : "";
      return `Warning: ${tmpDir} has less than ${crossed.label} free (currently ${formatBytes(free.availBytes)} free${total}). Clean up temporary files or run tmp_clean to avoid exhausting temporary storage.`;
    }
  });
}

function main(): number {
  if (handleVersion(VERSION)) return 0;
  const event = readEvent();
  if (!isRecord(event)) return 0;

  const eventName = asString(event.hook_event_name) ?? "PostToolUse";
  const tmpDir = resolveTmpDir();

  const root = stateRootDir();
  if (eventName === "SessionStart") {
    pruneOldEntries(root, { files: true, directories: false });
  }
  const warnings: string[] = [];
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const pressure = checkFreeSpace(tmpDir, root);
    if (pressure) warnings.push(pressure);
  } catch {
    // Missing mount or unavailable state must not block a tool.
  }
  const file = sessionStateFile(event, root, ".level");
  if (file) {
    try {
      const usage = checkSession(event, tmpDir, file);
      if (usage) warnings.push(usage);
    } catch {
      // Session sampling is independent of filesystem pressure.
    }
  }

  if (warnings.length === 0) {
    return 0;
  }

  writeJson(additionalContext(warnings.join("\n"), eventName));
  return 0;
}

runMain("tmp_storage_warn", main);
