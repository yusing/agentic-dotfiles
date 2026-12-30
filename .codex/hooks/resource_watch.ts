import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { runCommand } from "./lib/hook_runtime.ts";
import { tryWithLockedFile, withLockedFile } from "./lib/locked_state.ts";
import { eventSessionId, pruneOldEntries, sessionStateFile } from "./lib/session_scope.ts";

const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;
const THRESHOLD_250M = 250 * MIB;
const THRESHOLD_500M = 500 * MIB;
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

type Threshold = {
  level: number;
  label: string;
};

type LowFreeTier = {
  tier: number;
  label: string;
};

const SCAN_INTERVAL_MS = 30_000;
const RECOVERY_MARGIN = 128 * MIB;

function sessionThresholdForBytes(usedBytes: number): Threshold | null {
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

function lowFreeTierForBytes(availBytes: number): LowFreeTier | null {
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

function readFreeSpace(dir: string): { availBytes: number; totalBytes?: number } | null {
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
    const stat = fs.statfsSync(dir);
    const totalBytes = stat.blocks * stat.bsize;
    const availBytes = stat.bavail * stat.bsize;
    return { availBytes, totalBytes };
  } catch {
    return null;
  }
}

type Snapshot = { alerts: string[]; metrics: string[]; processes: string[] };

// The locked inode holds the watermark and, for session scans, cached
// usage. Existing single-number watermarks are still valid.
function readLevel(file: string): { level: number; bytes: number } {
  try {
    const fields = fs.readFileSync(file, "utf8").trim().split(" ");
    const level = Number(fields[0]);
    const bytes = fields.length > 1 ? Number(fields[1]) : -1;
    return {
      level: Number.isSafeInteger(level) && level > 0 ? level : 0,
      bytes: Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : -1,
    };
  } catch {
    return { level: 0, bytes: -1 };
  }
}

function checkSession(event: Record<string, unknown>, tmpDir: string, file: string, snapshot: Snapshot): void {
  const bytes = tryWithLockedFile(file, () => {
    const stat = fs.statSync(file);
    const age = Date.now() - stat.mtimeMs;
    const previous = readLevel(file);
    if (!process.env.TMP_STORAGE_WARN_SESSION_BYTES && stat.size > 0 && age >= 0 && age < SCAN_INTERVAL_MS) {
      return previous.bytes;
    }
    const raw = process.env.TMP_STORAGE_WARN_SESSION_BYTES;
    const dir = resolveSessionTmpDir(event, tmpDir);
    if (!raw && (!dir || !fs.existsSync(dir))) return -1;
    const usage = raw ? Number(raw) : dirSizeBytes(dir!);
    if (usage !== null && (!Number.isFinite(usage) || usage < 0)) return -1;
    if (usage === null) {
      // A failed walk still costs a scan. Advance the clock, not the tier.
      fs.writeFileSync(file, String(previous.level));
      return -1;
    }
    const crossed = sessionThresholdForBytes(usage);
    const retained = sessionThresholdForBytes(usage + RECOVERY_MARGIN)?.level ?? 0;
    const next = Math.max(crossed?.level ?? 0, Math.min(previous.level, retained));
    fs.writeFileSync(file, next + " " + usage);
    if (crossed && crossed.level > previous.level) {
      snapshot.alerts.push("SESSION_TMP exceeded " + crossed.label);
    }
    return usage;
  });
  snapshot.metrics.push("SESSION_TMP " + (bytes !== undefined && bytes >= 0 ? formatBytes(bytes) : "n/a"));
}

function checkFreeSpace(dir: string, root: string, device: number, label: string, snapshot: Snapshot): void {
  // Sessions with different TMPDIRs can share the same filesystem.
  const file = path.join(root, "free-" + device + ".level");
  withLockedFile(file, () => {
    const free = readFreeSpace(dir);
    if (!free) return;
    const previous = readLevel(file).level;
    // Small tmpfs mounts (often 64 MiB) must not warn while empty.
    const scale = free.totalBytes && free.totalBytes < 4 * GIB ? free.totalBytes / (10 * GIB) : 1;
    const crossed = lowFreeTierForBytes(free.availBytes / scale);
    // Worsening pressure always alerts immediately. To re-arm a tier,
    // space must first recover by more than boundary fluctuations.
    const retained = lowFreeTierForBytes(free.availBytes / scale - RECOVERY_MARGIN)?.tier ?? 0;
    const next = Math.max(crossed?.tier ?? 0, Math.min(previous, retained));
    if (next !== previous) fs.writeFileSync(file, String(next));
    let total = "";
    if (crossed && crossed.tier > previous) {
      const limit = scale === 1 ? "less than " + crossed.label + " free" : "low space";
      snapshot.alerts.push(label + ": " + limit);
      if (free.totalBytes) total = " of " + formatBytes(free.totalBytes);
    }
    snapshot.metrics.push(label + " " + formatBytes(free.availBytes) + " free" + total);
  });
}

const SAMPLE_MS = 10_000;
const STALE_MS = 120_000;
const COOLDOWN_MS = 300_000;

type Sample = { busy: number; total: number; ram: number };
type Pressure = {
  at: number;
  sample: Sample;
  cpu?: number;
  seconds?: number;
  cpuAlert: number;
  ramAlert: number;
};

const proc = process.env.ENV_WATCH_PROC_ROOT || "/proc";

function linuxSample(): Sample {
  const cpu = fs.readFileSync(path.join(proc, "stat"), "utf8").split("\n")[0].trim().split(/\s+/);
  if (cpu.length < 9 || cpu[0] !== "cpu") throw new Error("No CPU counters");
  // Exclude iowait and stolen time; guest time already counts in user/nice.
  const busy = Number(cpu[1]) + Number(cpu[2]) + Number(cpu[3]) + Number(cpu[6]) + Number(cpu[7]);
  const total = busy + Number(cpu[4]) + Number(cpu[5]) + Number(cpu[8]);
  const mem = fs.readFileSync(path.join(proc, "meminfo"), "utf8");
  const capacity = /^MemTotal:\s+(\d+)/m.exec(mem);
  const available = /^MemAvailable:\s+(\d+)/m.exec(mem);
  const ram = capacity && available ? 100 - 100 * Number(available[1]) / Number(capacity[1]) : -1;
  return { busy, total, ram };
}

function darwinSample(): Sample {
  let busy = 0;
  let total = 0;
  for (const core of os.cpus()) {
    const t = core.times;
    const work = t.user + t.nice + t.sys + t.irq;
    busy += work;
    total += work + t.idle;
  }
  // Raw free memory alone treats reclaimable cache as pressure.
  const vm = runCommand(["/usr/bin/vm_stat"]).stdout;
  const page = /page size of (\d+) bytes/.exec(vm);
  const free = /Pages free:\s+(\d+)/.exec(vm);
  const inactive = /Pages inactive:\s+(\d+)/.exec(vm);
  const ram = page && free && inactive
    ? 100 - 100 * Number(page[1]) * (Number(free[1]) + Number(inactive[1])) / os.totalmem() : -1;
  return { busy, total, ram };
}

// A positive timestamp latches an episode. Recovery flips its sign but
// keeps the original time so quick dips cannot generate repeat warnings.
function alertTime(last: number, percent: number, confirmed: boolean, now: number): number {
  if (percent >= 0 && percent < 80) return -Math.abs(last);
  if (percent >= 90 && percent <= 100 && confirmed && last <= 0 && now + last >= COOLDOWN_MS) return now;
  return last;
}

type Consumer = { pid: number; name: string; cpu: number; rss: number };

// Linux ps reports lifetime CPU. Keep only counters between samples so
// rankings use the same interval and host-wide denominator as the alert.
function linuxConsumers(root: string, state: Pressure, previous: Pressure | undefined, spike: boolean): Consumer[] {
  // Keep the common cached path independent of the process count. Only
  // deserialize the previous interval when it is needed for ranking.
  const file = path.join(root, "process-ticks.json");
  let before: Record<string, number> | undefined;
  if (spike && previous) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { at: number; ticks: Record<string, number> };
      if (saved.at === previous.at) before = saved.ticks;
    } catch {
      // An upgrade or a missed sample can leave only RSS available.
    }
  }
  const elapsed = previous ? state.sample.total - previous.sample.total : 0;
  const pageSize = spike ? Number(runCommand(["getconf", "PAGESIZE"]).stdout) : 0;
  const ticks: Record<string, number> = {};
  const rows: Consumer[] = [];
  const buffer = Buffer.alloc(1024);
  const numeric = /^\d+$/;
  // After comm, field #3 starts the suffix. Capture utime/stime (#14/15),
  // starttime (#22, to distinguish reused PIDs) and RSS in pages (#24).
  const counters = /^(?:\S+ ){11}(\d+) (\d+) (?:\S+ ){6}(\d+) \d+ (\d+)/;
  const self = String(process.pid);
  for (const pid of fs.readdirSync(proc)) {
    if (!numeric.test(pid) || pid === self) continue;
    try {
      const fd = fs.openSync(proc + "/" + pid + "/stat", "r");
      let length = 0;
      try {
        length = fs.readSync(fd, buffer, 0, buffer.length, 0);
      } finally {
        fs.closeSync(fd);
      }
      const stat = buffer.toString("utf8", 0, length);
      // comm can contain spaces and closing parentheses.
      const end = stat.lastIndexOf(")");
      if (end < 0) continue;
      const match = counters.exec(stat.slice(end + 2));
      if (!match) continue;
      const key = pid + ":" + match[3];
      const used = Number(match[1]) + Number(match[2]);
      ticks[key] = used;
      if (!spike) continue;
      const delta = before ? used - (before[key] ?? 0) : 0;
      const cpu = elapsed > 0 && delta <= elapsed ? 100 * delta / elapsed : 0;
      const name = stat.slice(stat.indexOf("(") + 1, end);
      rows.push({ pid: Number(pid), name, cpu, rss: Number(match[4]) * pageSize });
    } catch {
      // Processes can exit during the scan.
    }
  }
  fs.writeFileSync(file, JSON.stringify({ at: state.at, ticks }), { mode: 0o600 });
  return rows;
}

function darwinConsumers(): Consumer[] {
  const cores = Math.max(1, os.cpus().length);
  const ps = runCommand(["ps", "-A", "-o", "pid=,%cpu=,rss=,comm="]);
  const rows: Consumer[] = [];
  for (const line of ps.stdout.split("\n")) {
    const match = /^\s*(\d+)\s+([\d.,]+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const cpu = Number(match[2].replace(",", ".")) / cores;
    rows.push({ pid: Number(match[1]), name: path.basename(match[4]), cpu, rss: Number(match[3]) * 1024 });
  }
  return rows;
}

function processLabel(row: Consumer): string {
  const name = row.name.replace(/[^a-zA-Z0-9_.+-]/g, "_").slice(0, 32);
  return name + "[" + row.pid + "]";
}

function rankConsumers(rows: Consumer[], snapshot: Snapshot): void {
  const cpu = rows.filter(r => r.cpu > 0).sort((a, b) => b.cpu - a.cpu || a.pid - b.pid);
  const ram = rows.filter(r => r.rss > 0).sort((a, b) => b.rss - a.rss || a.pid - b.pid);
  if (!cpu.length) snapshot.processes.push("Top CPU: no interval data");
  if (cpu.length) snapshot.processes.push("Top CPU: " + cpu.slice(0, 3)
    .map(r => processLabel(r) + " " + r.cpu.toFixed(1) + "%").join(" · "));
  if (ram.length) snapshot.processes.push("Top RAM (RSS): " + ram.slice(0, 3)
    .map(r => processLabel(r) + " " + formatBytes(r.rss)).join(" · "));
}

function checkPressure(root: string, snapshot: Snapshot): void {
  const file = path.join(root, "pressure.json");
  const reading = tryWithLockedFile(file, () => {
    const now = Date.now();
    let previous: Pressure | undefined;
    try {
      previous = JSON.parse(fs.readFileSync(file, "utf8")) as Pressure;
    } catch {
      // Empty or damaged state needs a fresh baseline.
    }
    const age = previous ? now - previous.at : -1;
    if (age >= 0 && age < SAMPLE_MS) return previous;
    const sample = process.platform === "darwin" ? darwinSample() : linuxSample();
    if (!Number.isFinite(sample.total) || sample.total <= 0 || sample.busy < 0 || sample.busy > sample.total) return;
    const state: Pressure = { at: now, sample, cpuAlert: 0, ramAlert: 0 };
    if (previous && age >= SAMPLE_MS && sample.total > previous.sample.total && sample.busy >= previous.sample.busy) {
      const fresh = age <= STALE_MS;
      const cpu = 100 * (sample.busy - previous.sample.busy) / (sample.total - previous.sample.total);
      state.cpuAlert = alertTime(previous.cpuAlert, cpu, fresh, now);
      state.ramAlert = alertTime(previous.ramAlert, sample.ram, fresh && previous.sample.ram >= 90, now);
      if (fresh && cpu <= 100) {
        state.cpu = Math.round(cpu);
        state.seconds = Math.round(age / 1000);
      }
      if (state.cpuAlert === now) snapshot.alerts.push("CPU spike");
      if (state.ramAlert === now) snapshot.alerts.push("high RAM");
    }
    const spike = state.cpuAlert === now || state.ramAlert === now;
    try {
      if (process.platform === "darwin") {
        if (spike) rankConsumers(darwinConsumers(), snapshot);
      } else {
        const rows = linuxConsumers(root, state, previous, spike);
        if (spike) rankConsumers(rows, snapshot);
      }
    } catch {
      // Keep the resource alert even when process details are unavailable.
    }
    fs.writeFileSync(file, JSON.stringify(state));
    return state;
  });
  if (!reading) return;
  const cpu = reading.cpu === undefined ? "warming up" : reading.cpu + "% over " + reading.seconds + "s";
  const ram = reading.sample.ram >= 0 ? Math.round(reading.sample.ram) + "%" : "n/a";
  snapshot.metrics.push("CPU " + cpu, "RAM " + ram);
}

export function resourceWarning(
  event: Record<string, unknown>, eventName: string, cwd: string, root: string,
): string | undefined {
  const tmpDir = resolveTmpDir();
  if (eventName === "SessionStart") pruneOldEntries(root, { files: true, directories: false });
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const snapshot: Snapshot = { alerts: [], metrics: [], processes: [] };
  try {
    checkPressure(root, snapshot);
  } catch {
    // Unavailable system counters must not disable storage warnings.
  }

  if (!snapshot.metrics.length) snapshot.metrics.push("CPU n/a", "RAM n/a");
  const dirs = process.env.TMP_STORAGE_WARN_DIR ? [tmpDir] : [cwd, tmpDir, "/tmp", "/dev/shm"];
  const seen = new Set<number>();
  for (const dir of dirs) {
    try {
      const device = fs.statSync(dir).dev;
      if (seen.has(device)) continue;
      seen.add(device);
      const label = dir === cwd ? "Disk" : dir === "/tmp" || dir === "/dev/shm" ? dir : "TMPDIR";
      checkFreeSpace(dir, root, device, label, snapshot);
    } catch {
      // An absent mount does not affect the other filesystems.
    }
  }
  const file = sessionStateFile(event, root, ".level");
  if (file) {
    try {
      checkSession(event, tmpDir, file, snapshot);
    } catch {
      // Session sampling is independent of filesystem pressure.
    }
  }
  if (!snapshot.alerts.length) return;
  const summary = "Warning: " + snapshot.alerts.join(", ") + " · " + snapshot.metrics.join(" · ");
  return [summary, ...snapshot.processes].join("\n");
}
