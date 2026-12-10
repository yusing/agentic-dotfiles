// The shell wrapper execs sccache unchanged; only this observer probes.
import { dlopen, FFIType } from "bun:ffi";
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export type ProbeResult = "ready" | "timeout" | "failed";
export type Action = "restore" | "backoff" | "route" | undefined;

// Requests registered at least this long ago are considered waiting.
export function pendingRequests(
  now: number,
  requests: { pid: string; mtimeMs: number }[],
): string[] {
  return requests
    .filter((request) => now - request.mtimeMs >= 30000)
    .map((request) => request.pid);
}

export interface StallState {
  failures: number;
  previousActivity: string | undefined;
}

// One watch tick after the request scan. It performs no I/O: compiler activity
// and probes are read through the callbacks, only when the decision needs them.
// "restore" leaves client-side mode, "backoff" waits longer before the next
// tick, and "route" enters client-side mode for new calls.
export function decide(
  stall: StallState,
  seen: { clientSide: boolean; pending: boolean; idle: boolean },
  look: { activity(): string | undefined; probe(client: boolean): ProbeResult },
): Action {
  if (seen.clientSide) {
    if (look.probe(false) === "ready") return "restore";
    return seen.idle ? undefined : "backoff";
  }
  if (!seen.pending) {
    stall.failures = 0;
    stall.previousActivity = undefined;
    return undefined;
  }
  const activity = look.activity();
  let action: Action;
  if (activity === undefined || activity !== stall.previousActivity)
    stall.failures = 0;
  else if (look.probe(false) !== "timeout") stall.failures = 0;
  else if (
    ++stall.failures >= 2 &&
    look.activity() === activity &&
    look.probe(true) === "ready"
  ) {
    stall.failures = 0;
    action = "route";
  }
  stall.previousActivity = activity;
  return action;
}

async function main() {
  const [state, requestedCompiler, role] = process.argv.slice(2);
  if (state === "--version") {
    console.log("1.0.1");
    process.exit(0);
  }
  // Do not keep Cargo jobserver/target descriptors or its process group alive.
  if (role !== "observe") {
    const observer = spawn(
      process.execPath,
      [state, requestedCompiler, "observe"],
      {
        detached: true,
        stdio: ["ignore", "inherit", "inherit"],
      },
    );
    observer.unref();
    process.exit(0);
  }
  const compiler =
    requestedCompiler.includes("/") && !isAbsolute(requestedCompiler)
      ? resolve(requestedCompiler)
      : requestedCompiler;
  if (!process.env.RUSTUP_TOOLCHAIN && requestedCompiler === "rustc") {
    const toolchain = spawnSync("rustup", ["show", "active-toolchain"], {
      encoding: "utf8",
    });
    if (toolchain.status === 0)
      process.env.RUSTUP_TOOLCHAIN = toolchain.stdout.trim().split(/\s+/)[0];
  }
  const requests = join(state, "requests");
  const marker = join(state, "client-side");
  const pidFile = join(state, "pid");
  const lock = openSync(join(state, "watch.lock"), "a");
  const libc = dlopen(
    process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6",
    { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } },
  );

  function invoke(args: string[], client: boolean, cwd: string) {
    return spawnSync("sccache", args, {
      cwd,
      encoding: "utf8",
      timeout: 5000,
      killSignal: "SIGKILL",
      env: { ...process.env, SCCACHE_CLIENT_SIDE: client ? "1" : "0" },
    });
  }

  // Each directory and source is new, so the first compile must actually start
  // rustc. Restore the missing artifact and check the cache hit counter too.
  function probe(client: boolean): "ready" | "timeout" | "failed" {
    const dir = mkdtempSync(join(state, "probe-"));
    try {
      writeFileSync(
        join(dir, "probe.rs"),
        "pub const NONCE: &str = " + JSON.stringify(dir) + ";",
      );
      const args = [
        compiler,
        "--crate-name",
        "watch_probe",
        "--crate-type=rlib",
        "--emit=dep-info,metadata,link",
        "--out-dir",
        ".",
        "probe.rs",
      ];
      const output = join(dir, "libwatch_probe.rlib");
      const result = invoke(args, client, dir);
      if ((result.error as NodeJS.ErrnoException)?.code === "ETIMEDOUT")
        return "timeout";
      if (result.status !== 0 || !existsSync(output)) return "failed";
      if (!client) return "ready";
      function hits() {
        const stats = invoke(["--show-stats", "--stats-format=json"], true, dir);
        if (stats.status !== 0) throw Error("cache stats unavailable");
        return JSON.parse(stats.stdout).stats.cache_hits.counts.Rust ?? 0;
      }
      const before = hits();
      const expected = readFileSync(output);
      unlinkSync(output);
      const restored =
        invoke(args, true, dir).status === 0 &&
        expected.equals(readFileSync(output));
      return restored && hits() > before ? "ready" : "failed";
    } catch {
      return "failed";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  function compilerActivity(): string | undefined {
    const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,time=,comm="], {
      encoding: "utf8",
    });
    if (ps.status !== 0) return undefined;
    const rows = ps.stdout
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/, 4));
    if (process.platform !== "linux") {
      return rows
        .filter((row) => /(?:^|\/)rustc$/.test(row[3]))
        .map((row) => row.join(" "))
        .join("\n");
    }
    // Ignore compilers on other endpoints (or running outside sccache).
    const servers = new Set<string>();
    for (const [pid, , , comm] of rows) {
      if (comm !== "sccache") continue;
      try {
        const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
        const value = (name: string) =>
          env
            .find((entry) => entry.startsWith(name + "="))
            ?.slice(name.length + 1);
        if (
          value("SCCACHE_START_SERVER") === "1" &&
          value("SCCACHE_SERVER_UDS") === process.env.SCCACHE_SERVER_UDS &&
          (value("SCCACHE_SERVER_PORT") ?? "4226") ===
            (process.env.SCCACHE_SERVER_PORT ?? "4226")
        )
          servers.add(pid);
      } catch {
        /* Exited or owned by another user. */
      }
    }
    const parents = new Map(rows.map(([pid, parent]) => [pid, parent]));
    return rows
      .filter(([, parent]) => {
        while (parent && parent !== "0") {
          if (servers.has(parent)) return true;
          parent = parents.get(parent) ?? "0";
        }
        return false;
      })
      .map(([pid, , cpu]) => pid + ":" + cpu)
      .join(",");
  }

  async function watch() {
    const stall: StallState = { failures: 0, previousActivity: undefined };
    for (;;) {
      await Bun.sleep(10000);
      const live = [];
      for (const pid of readdirSync(requests)) {
        const path = join(requests, pid);
        try {
          process.kill(Number(pid), 0);
        } catch {
          rmSync(path, { force: true });
          continue;
        }
        live.push({ pid, mtimeMs: statSync(path).mtimeMs });
      }
      const pending = pendingRequests(Date.now(), live);
      const idle = !readdirSync(requests).length;
      const action = decide(
        stall,
        { clientSide: existsSync(marker), pending: pending.length > 0, idle },
        { activity: compilerActivity, probe },
      );
      if (action === "restore") {
        unlinkSync(marker);
        console.error(new Date().toISOString(), "daemon compilation restored");
      } else if (action === "backoff") {
        await Bun.sleep(20000);
      } else if (action === "route") {
        writeFileSync(marker, "");
        for (const pid of pending) {
          const parent = spawnSync("ps", ["-p", pid, "-o", "ppid="], {
            encoding: "utf8",
          }).stdout.trim();
          const owner = spawnSync("ps", ["-p", parent, "-o", "pid=,args="], {
            encoding: "utf8",
          }).stdout.trim();
          console.error(
            new Date().toISOString(),
            "routing new calls client-side; waiting PID",
            pid,
            "owner:",
            owner,
          );
        }
      }
      if (idle) return;
    }
  }

  // Release the election lock before rechecking requests. A registration made
  // while the pid file was being unpublished must not be left without a watcher.
  while (libc.symbols.flock(lock, 2 | 4) === 0) {
    try {
      writeFileSync(pidFile + ".tmp", String(process.pid) + "\n");
      renameSync(pidFile + ".tmp", pidFile);
      await watch();
    } finally {
      rmSync(pidFile, { force: true });
      libc.symbols.flock(lock, 8);
    }
    if (!readdirSync(requests).length) break;
  }
  closeSync(lock);
}

// Importing this module (as tests do) does not start an observer.
if (import.meta.main) await main();
