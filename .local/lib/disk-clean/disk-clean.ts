import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { cleanAppleContainerImages } from "./apple-container";
import { cleanDockerCache } from "./docker-cache";
import { cleanDeadManagedTargets, cleanIdleInTreeTargets, cleanOrphanWorktrees, cleanRustWorkingSessions, cleanStaleIncremental, discoverManagedRustTargets, discoverRustTargets, formatBytes, sweepLegacyCargoTarget, sweepStaleCargoArtifacts } from "./rust-cache";
import { cleanRetiredGoArchives, retiredGoCache } from "./go-cache";
import { cleanCacheScratch } from "./scratch-cache";

const VERSION = "1.10.0";
const help = `disk-clean [--dry-run] [--retired-go goX.Y.Z]
Remove obsolete tool versions, garbage-collect npm's cache, clear Bun's package
cache, prune outdated Homebrew versions and download cache, clear pacman's
package cache on Linux, prune unused Docker
images and build cache (default host and running Colima profiles; unreachable
hosts skipped), prune unused Apple container images, and clean dead/orphan Rust targets, idle in-tree Cargo
targets, abandoned Rust working sessions, stale Rust incremental caches, legacy Cargo artifacts,
expired cargo-cas-restore CAS objects, and stale test scratch.
--dry-run previews without changing caches or tools.
--retired-go runs only Go archive cleanup for that older compiler release.
Use only after retiring that release; keep its builds and cache consumers stopped.
Current-toolchain archives, opaque Go data, indexes and executables stay intact.
Otherwise retains active managed build caches, shared sccache, Cargo/Go dependencies,
Docker and Apple container containers and volumes, session history, and recovery data.
Mise protects tracked configurations and running tools, not ad-hoc future pins.
On Linux, the legacy sweep skips busy profiles regardless of artifact age.
Temporary cleanup is separate: tmp_clean --dry-run.`;

function availableBytes(): bigint {
  const fs = statfsSync(homedir(), { bigint: true });
  return fs.bavail * fs.bsize;
}

function gib(bytes: bigint): string {
  return `${(Number(bytes) / 1024 ** 3).toFixed(2)} GiB`;
}

function executableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function commandAvailable(command: string): boolean {
  if (command.includes("/")) return executableFile(command);
  return (process.env.PATH ?? "").split(delimiter).some(directory => executableFile(join(directory, command)));
}

function main(): number {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--version") {
    console.log(VERSION);
    return 0;
  }
  if (args.length === 1 && args[0] === "--help") {
    console.log(help);
    return 0;
  }
  let dryRun = false, retiredGo: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--dry-run" && !dryRun) dryRun = true;
    else if (args[i] === "--retired-go" && !retiredGo && /^go\d+\.\d+\.\d+$/.test(args[i + 1] ?? "")) retiredGo = args[++i];
    else { console.error(help); return 2; }
  }
  // Resolve and reject an invalid retirement before any cleanup step mutates state.
  const goCache = retiredGo ? retiredGoCache(retiredGo) : undefined;
  const before = availableBytes();
  let failures = 0;
  function finish(): number {
    const after = availableBytes();
    console.log(`\nAvailable: ${gib(before)} -> ${gib(after)}; net change ${gib(after - before)}${dryRun ? " (preview only)" : " (includes concurrent filesystem activity)"}; ${failures} failed steps.`);
    return failures ? 1 : 0;
  }
  function run(command: string, commandArgs: string[], extraEnv?: Record<string, string>, input?: string): void {
    if (!commandAvailable(command)) {
      console.log(`Skipped unavailable tool: ${command}`);
      return;
    }
    console.log(`\n${dryRun ? "Preview" : "Running"}: ${command} ${commandArgs.join(" ")}`);
    const env = extraEnv ? { ...process.env, ...extraEnv } : process.env;
    const result = input !== undefined
      ? spawnSync(command, commandArgs, { stdio: ["pipe", "inherit", "inherit"], env, input })
      : spawnSync(command, commandArgs, { stdio: "inherit", env });
    if (result.error || result.status !== 0) {
      failures++;
      console.error(`Failed: ${command}: ${result.error?.message ?? result.signal ?? `exit ${result.status}`}`);
    }
  }
  console.log("Preserving active managed build caches, shared sccache, Cargo/Go dependencies, Docker/Apple container containers and volumes, sessions, and recovery data.");
  if (retiredGo && goCache) {
    try {
      const result = cleanRetiredGoArchives(goCache, retiredGo, dryRun);
      console.log(`Go cache ${goCache}: ${result.count} ${retiredGo} archives ${dryRun ? "eligible" : "removed"}, ${gib(BigInt(result.bytes))} allocated; other entries retained.`);
    } catch (error) {
      failures++;
      console.error(`Go cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return finish();
  }
  run("mise", ["prune", "--tools", dryRun ? "--dry-run" : "--yes"]);
  if (dryRun) console.log("Would run: npm cache verify (no cache purge)");
  else run("npm", ["cache", "verify"]);
  if (dryRun) {
    if (commandAvailable("bun")) console.log("Would run: bun pm cache rm");
    else console.log("Skipped unavailable tool: bun");
  } else {
    run("bun", ["pm", "cache", "rm"]);
  }
  run("brew", dryRun ? ["cleanup", "--prune=all", "--dry-run"] : ["cleanup", "--prune=all"], {
    HOMEBREW_NO_AUTO_UPDATE: "1",
    HOMEBREW_NO_ENV_HINTS: "1",
  });
  if (process.platform === "linux" && commandAvailable("pacman")) {
    const rootHelper = process.env.DISK_CLEAN_ROOT_HELPER || "/etc/agentic-dotfiles-setup-root";
    // pacman -Scc --noconfirm defaults to [y/N] = No for cache removal; confirm via stdin instead.
    const pacmanCmd: [string, string[]] | undefined = process.getuid?.() === 0
      ? ["pacman", ["-Scc"]]
      : executableFile(rootHelper)
        ? [rootHelper, ["pacman", "-Scc"]]
        : commandAvailable("sudo")
          ? ["sudo", process.stdin.isTTY ? ["pacman", "-Scc"] : ["-n", "pacman", "-Scc"]]
          : undefined;
    if (!pacmanCmd) {
      console.log("Skipped pacman cache cleanup: root privileges or sudo unavailable.");
    } else if (dryRun) {
      console.log(`Would run: ${pacmanCmd[0]} ${pacmanCmd[1].join(" ")}`);
    } else {
      run(pacmanCmd[0], pacmanCmd[1], undefined, "y\n".repeat(16));
    }
  }
  if (!commandAvailable("docker")) {
    console.log("Skipped unavailable tool: docker");
  } else {
    try { failures += cleanDockerCache(dryRun, commandAvailable("colima")); }
    catch (error) {
      failures++;
      console.error(`Docker cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // Apple's `container` CLI is macOS-only; the generic name may belong to another tool elsewhere.
  if (process.platform === "darwin" && commandAvailable("container")) {
    try { failures += cleanAppleContainerImages(dryRun); }
    catch (error) {
      failures++;
      console.error(`Apple container cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const worktreeTargets = join(homedir(), ".cache", "rust", "targets");
  try { cleanOrphanWorktrees(worktreeTargets, dryRun); }
  catch (error) {
    failures++;
    console.error(`Cargo worktree cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (process.platform === "linux") {
    const projectRoots = process.env.DISK_CLEAN_PROJECT_ROOTS !== undefined
      ? process.env.DISK_CLEAN_PROJECT_ROOTS.split(delimiter).filter(Boolean)
      : [join(homedir(), "projects"), "/workspace"];
    const removedTargets = new Set<string>();
    try {
      for (const target of cleanDeadManagedTargets(worktreeTargets, dryRun).targets) removedTargets.add(target);
    } catch (error) {
      failures++;
      console.error(`Dead Rust target cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      for (const target of cleanIdleInTreeTargets(projectRoots, dryRun).targets) removedTargets.add(target);
    } catch (error) {
      failures++;
      console.error(`In-tree Rust target cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const targets = [
        ...projectRoots.flatMap(discoverRustTargets),
        ...discoverManagedRustTargets(worktreeTargets),
      ].filter(target => !removedTargets.has(target));
      for (const target of targets) {
        const result = cleanRustWorkingSessions(target, dryRun);
        console.log(`Rust target ${target}: ${result.removed} abandoned sessions ${dryRun ? "eligible" : "removed"}, ${result.locked} locked/indeterminate sessions retained.`);
        const stale = cleanStaleIncremental(target, dryRun);
        console.log(`Rust target ${target}: ${stale.removed} stale incremental caches ${dryRun ? "eligible" : "removed"} (${formatBytes(stale.bytes)}), ${stale.busy} busy/indeterminate profiles retained.`);
        const swept = sweepStaleCargoArtifacts(target, dryRun);
        console.log(`Rust target ${target}: ${swept.removed} stale artifact groups ${dryRun ? "eligible" : "removed"} (${formatBytes(swept.bytes)}), ${swept.busy} busy/indeterminate profiles retained.`);
      }
    } catch (error) {
      failures++;
      console.error(`Rust cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    try { sweepLegacyCargoTarget(join(homedir(), ".cache", "cargo-target"), dryRun); }
    catch (error) {
      failures++;
      console.error(`Legacy Cargo cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    try { cleanCacheScratch(join(homedir(), ".cache"), dryRun); }
    catch (error) {
      failures++;
      console.error(`Cache scratch cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const casDir = process.env.CARGO_CAS_DIR || join(homedir(), ".cache", "rust", "cas");
  if (existsSync(casDir) && commandAvailable("cargo-cas-restore")) {
    run("cargo-cas-restore", dryRun ? ["gc", "--dry-run"] : ["gc"]);
  }
  return finish();
}

if (import.meta.main) {
  try { process.exitCode = main(); }
  catch (error) {
    console.error(`disk-clean: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
