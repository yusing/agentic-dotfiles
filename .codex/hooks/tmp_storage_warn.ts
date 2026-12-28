import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { additionalContext } from "./lib/hook_response.ts";
import { asString, handleVersion, isRecord, readEvent, runMain, writeJson } from "./lib/hook_runtime.ts";
import { eventSessionId, pruneOldEntries, sessionStateFile } from "./lib/session_scope.ts";

export const VERSION = "1.0.0";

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

type HookState = {
  lastSessionLevel: number;
  lastLowFreeTier: number;
};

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

function dirSizeBytes(root: string): number | null {
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(root);
  } catch {
    return null;
  }
  if (!rootStat.isDirectory()) {
    return rootStat.blocks > 0 ? rootStat.blocks * 512 : rootStat.size;
  }
  let total = 0;
  const stack: string[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let entries: string[];
    try {
      entries = fs.readdirSync(current);
    } catch {
      continue;
    }
    for (const name of entries) {
      const child = path.join(current, name);
      try {
        const st = fs.lstatSync(child);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          stack.push(child);
        } else if (st.isFile()) {
          total += st.blocks > 0 ? st.blocks * 512 : st.size;
        }
      } catch {
        continue;
      }
    }
  }
  return total;
}

function readSessionTmpBytes(event: Record<string, unknown>, tmpDir: string): { bytes: number; pathLabel: string } | null {
  const sessionDir = resolveSessionTmpDir(event, tmpDir);
  const overrideRaw = process.env.TMP_STORAGE_WARN_SESSION_BYTES;
  if (overrideRaw !== undefined && overrideRaw.length > 0) {
    const parsed = Number(overrideRaw);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return { bytes: parsed, pathLabel: sessionDir ?? "$SESSION_TMP" };
  }
  if (!sessionDir) return null;
  const bytes = dirSizeBytes(sessionDir);
  if (bytes === null) return null;
  return { bytes, pathLabel: sessionDir };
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

function readState(statePath: string): HookState {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(statePath, "utf8"));
    if (isRecord(parsed)) {
      const lastSessionLevel = typeof parsed.lastSessionLevel === "number" && Number.isFinite(parsed.lastSessionLevel)
        ? parsed.lastSessionLevel
        : 0;
      const lastLowFreeTier = typeof parsed.lastLowFreeTier === "number" && Number.isFinite(parsed.lastLowFreeTier)
        ? parsed.lastLowFreeTier
        : 0;
      return { lastSessionLevel, lastLowFreeTier };
    }
  } catch {
    // Missing or corrupt state starts from zero.
  }
  return { lastSessionLevel: 0, lastLowFreeTier: 0 };
}

function writeState(statePath: string, state: HookState): void {
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(statePath, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  } catch {
    // Best-effort state persistence.
  }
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
  const statePath = sessionStateFile(event, root, ".json");
  const prev = statePath ? readState(statePath) : { lastSessionLevel: 0, lastLowFreeTier: 0 };

  const warnings: string[] = [];

  let nextSessionLevel = prev.lastSessionLevel;
  const sessionUsage = readSessionTmpBytes(event, tmpDir);
  if (sessionUsage) {
    const crossed = sessionThresholdForBytes(sessionUsage.bytes);
    nextSessionLevel = crossed ? crossed.level : 0;
    if (crossed && nextSessionLevel > prev.lastSessionLevel) {
      warnings.push(
        `Warning: SESSION_TMP (${sessionUsage.pathLabel}) exceeded ${crossed.label} (currently ${formatBytes(sessionUsage.bytes)}). Clean up unneeded temporary files in $SESSION_TMP.`,
      );
    }
  }

  let nextLowFreeTier = prev.lastLowFreeTier;
  const tmpFree = readTmpDirFree(tmpDir);
  if (tmpFree) {
    const lowFree = lowFreeTierForBytes(tmpFree.availBytes);
    nextLowFreeTier = lowFree ? lowFree.tier : 0;
    if (lowFree && nextLowFreeTier > prev.lastLowFreeTier) {
      const totalPart = tmpFree.totalBytes !== undefined
        ? ` of ${formatBytes(tmpFree.totalBytes)}`
        : "";
      warnings.push(
        `Warning: ${tmpDir} has less than ${lowFree.label} free (currently ${formatBytes(tmpFree.availBytes)} free${totalPart}). Clean up temporary files or run tmp_clean to avoid exhausting temporary storage.`,
      );
    }
  }

  if (statePath && (nextSessionLevel !== prev.lastSessionLevel || nextLowFreeTier !== prev.lastLowFreeTier)) {
    writeState(statePath, {
      lastSessionLevel: nextSessionLevel,
      lastLowFreeTier: nextLowFreeTier,
    });
  }

  if (warnings.length === 0) {
    return 0;
  }

  writeJson(additionalContext(warnings.join("\n"), eventName));
  return 0;
}

runMain("tmp_storage_warn", main);
