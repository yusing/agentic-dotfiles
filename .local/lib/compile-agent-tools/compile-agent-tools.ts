import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { arch, platform } from "node:os";
import { basename, delimiter, dirname, extname, join, relative, resolve } from "node:path";

const VERSION = "1.6.0";
const SOURCE_EXTENSIONS = new Set([".ts", ".json", ".lock", ".toml", ".rs"]);

class BuildFailure {
  constructor(readonly status: number) {}
}

function commandPath(name: string): string {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = resolve(directory || ".", name);
    try {
      accessSync(candidate, constants.X_OK);
    } catch {
      // Keep searching caller PATH in order.
      continue;
    }
    const executable = realpathSync(candidate);
    // Mise shims resolve to mise itself, not to the selected compiler.
    // Keep the invocation name: multicall tools such as cargo -> rustup
    // dispatch on argv[0]. Build keys independently canonicalize identity.
    if (basename(executable) !== "mise") return candidate;
    const result = spawnSync(executable, ["which", name], { encoding: "utf8" });
    if (result.status !== 0 || result.error) {
      throw new Error(`compile-agent-tools: cannot resolve mise compiler: ${name}`);
    }
    return resolve(result.stdout.trim());
  }
  throw new Error(`compile-agent-tools: command not found: ${name}`);
}

function commandVersion(command: string): string {
  const result = spawnSync(command, ["--version"], { encoding: "utf8" });
  if (result.status !== 0 || result.error) {
    throw new Error(`compile-agent-tools: cannot identify compiler: ${command}`);
  }
  return result.stdout.trim();
}

function directorySourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== "node_modules") {
      files.push(...directorySourceFiles(path));
    } else if (
      entry.isFile()
      && !entry.name.endsWith(".test.ts")
      && SOURCE_EXTENSIONS.has(extname(entry.name))
    ) {
      files.push(path);
    }
  }
  return files.sort();
}

function sourceFiles(input: string): string[] {
  try {
    if (!statSync(input).isDirectory()) return [input];
  } catch {
    return [input];
  }
  return directorySourceFiles(input);
}

function digestInputs(metadata: string, inputs: string[], root = ""): string {
  const digest = createHash("sha256");
  digest.update(metadata);
  digest.update("\0");
  for (const input of inputs.flatMap(sourceFiles).sort()) {
    digest.update(root ? relative(root, input) : input);
    digest.update("\0");
    if (existsSync(input)) {
      const data = readFileSync(input);
      if (root) digest.update(`${data.length}:`);
      digest.update(data);
    } else {
      digest.update("missing");
    }
    digest.update("\0");
  }
  return digest.digest("hex");
}

function storedDigest(state: string): string {
  try {
    return readFileSync(state, "utf8").trim();
  } catch {
    return "";
  }
}

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function saveDigest(state: string, digest: string): void {
  const temporary = `${state}.tmp.${process.pid}`;
  try {
    writeFileSync(temporary, `${digest}\n`);
    renameSync(temporary, state);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

function run(
  command: string,
  args: string[],
  cwd = process.cwd(),
  env?: Record<string, string>,
): void {
  const result = env
    ? spawnSync(command, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit" })
    : spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.error) {
    throw new Error(`compile-agent-tools: failed to run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) throw new BuildFailure(result.status ?? 1);
}

function buildAtomically(
  output: string,
  command: string,
  args: (temporary: string) => string[],
): void {
  const temporary = `${output}.compile-agent-tools.${process.pid}`;
  try {
    if (existsSync(temporary)) unlinkSync(temporary);
    run(command, args(temporary));
    chmodSync(temporary, 0o755);
    renameSync(temporary, output);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

function usesFfi(files: string[]): boolean {
  return files
    .flatMap(sourceFiles)
    .some((file) => existsSync(file) && readFileSync(file, "utf8").includes("locked_state.ts"));
}

function main(): void {
  if (process.argv.length > 2 && process.argv[2] === "--version") {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const fingerprints = process.argv[2] === "--fingerprints";
  const toolHome = process.env.HOME;
  if (!toolHome) throw new Error("compile-agent-tools: HOME must be set");

  const codexHooks = join(toolHome, ".codex", "hooks");
  const localBin = join(toolHome, ".local", "bin");
  const localLib = join(toolHome, ".local", "lib");
  const cacheBase = process.env.XDG_CACHE_HOME || join(toolHome, ".cache");
  const bunConfig = join(toolHome, ".bunfig.toml");
  const cacheRoot = join(cacheBase, "compile-agent-tools");
  const codexBin = join(codexHooks, "bin");
  function printFingerprint(name: string, inputs: string[]): void {
    const digest = digestInputs(`source-v1:${name}`, inputs, toolHome);
    process.stdout.write(`${digest}  ${name}\n`);
  }

  if (fingerprints) {
    printFingerprint("compile-agent-tools", [
      join(localBin, "compile-agent-tools"),
      join(localLib, "compile-agent-tools", "compile-agent-tools.ts"),
    ]);
  } else {
    mkdirSync(codexBin, { recursive: true });
    mkdirSync(cacheRoot, { recursive: true });
  }

  const scriptc = fingerprints ? "" : commandPath("scriptc");
  const bun = fingerprints ? "" : commandPath("bun");
  const host = `${platform()}-${arch()}`;
  const scriptcIdentity = fingerprints ? "" : [
    `${realpathSync(scriptc)}:${commandVersion(scriptc)} target=${host}`,
    `SCRIPTC_TARGET=${process.env.SCRIPTC_TARGET ?? ""}`,
    `SCRIPTC_CC=${process.env.SCRIPTC_CC ?? ""}`,
    `SCRIPTC_LINKER=${process.env.SCRIPTC_LINKER ?? ""}`,
    `SCRIPTC_RUNTIME_PACK=${process.env.SCRIPTC_RUNTIME_PACK ?? ""}`,
  ].join(" ");
  const bunIdentity = fingerprints ? "" : `${realpathSync(bun)}:${commandVersion(bun)}`;
  const flockManifest = join(codexHooks, "lib", "flock.ffi.json");
  const sharedHookInputs = join(codexHooks, "lib");
  const sharedHookDigest = fingerprints ? "" : digestInputs("shared-hook-inputs", [sharedHookInputs]);
  const sharedUsesFfi = !fingerprints && usesFfi([sharedHookInputs]);

  function compileHook(name: string): void {
    const source = join(codexHooks, `${name}.ts`);
    const output = join(codexBin, name);
    const inputs = [source];
    if (name === "go_quality") inputs.push(join(codexHooks, "subagent_exec_guard.ts"));
    if (name === "environment_watch") inputs.push(join(codexHooks, "resource_watch.ts"));
    if (fingerprints) return printFingerprint(name, [...inputs, sharedHookInputs]);
    const ffi = sharedUsesFfi || usesFfi(inputs) ? flockManifest : "";
    const digest = digestInputs(
      `scriptc=${scriptcIdentity} shared=${sharedHookDigest} ffi=${ffi} flags=--no-keep-llvm`,
      inputs,
    );
    const state = join(cacheRoot, `${name}.digest`);
    if (isExecutable(output) && storedDigest(state) === digest) return;

    buildAtomically(output, scriptc, (temporary) => {
      const args = ["build", source, "-o", temporary, "--no-keep-llvm"];
      if (ffi) args.push("--ffi", ffi);
      return args;
    });
    saveDigest(state, digest);
  }

  function ensureHelperDependencies(directory: string): void {
    const state = join(cacheRoot, `${basename(directory)}.dependencies.digest`);
    const digest = digestInputs(
      `bun=${bunIdentity} target=${host} flags=install--frozen-lockfile--ignore-scripts`,
      [join(directory, "package.json"), join(directory, "bun.lock"), bunConfig],
    );
    if (existsSync(join(directory, "node_modules")) && storedDigest(state) === digest) return;
    run(bun, ["install", "--frozen-lockfile", "--ignore-scripts"], directory);
    saveDigest(state, digest);
  }

  function compileHelper(source: string, compiler: "scriptc" | "bun", required = false): void {
    if (!existsSync(source)) {
      if (required) throw new Error(`compile-agent-tools: missing source: ${source}`);
      return;
    }
    const name = basename(source, ".ts");
    const output = join(localBin, name);
    const directory = dirname(source);
    const inputs = [directory];
    const hasDependencies = existsSync(join(directory, "package.json"));
    if (["disk-clean", "cargo-worktree", "tmp_clean"].includes(name)) {
      inputs.push(join(localLib, "cleanup-safety.ts"));
    }
    if (compiler === "bun" || hasDependencies) inputs.push(bunConfig);
    const flags = compiler === "scriptc" ? ["--no-keep-llvm", "--node-islands=off"] : ["--compile"];
    if (name === "disk-clean" || name === "cargo-worktree" || name === "sbx-wt") {
      flags.push("--ffi", flockManifest);
      inputs.push(flockManifest);
    }
    if (fingerprints) return printFingerprint(name, inputs);
    const identity = compiler === "scriptc" ? scriptcIdentity : `${bunIdentity} target=${host}`;
    const dependencyCompiler = hasDependencies ? ` bun-install=${bunIdentity}` : "";
    const digest = digestInputs(
      `${compiler}=${identity}${dependencyCompiler} flags=${flags.join(" ")}`, inputs,
    );
    const state = join(cacheRoot, `${name}.digest`);
    if (isExecutable(output) && storedDigest(state) === digest) return;

    if (hasDependencies) ensureHelperDependencies(directory);
    if (compiler === "scriptc") {
      buildAtomically(output, scriptc, (temporary) => ["build", source, "-o", temporary, ...flags]);
    } else {
      buildAtomically(output, bun, (temporary) => ["build", ...flags, `--outfile=${temporary}`, source]);
    }
    saveDigest(state, digest);
  }

  function compileRustHelper(directory: string, name: string): void {
    const manifest = join(directory, "Cargo.toml");
    if (!existsSync(manifest)) return;
    const inputs = [manifest, join(directory, "src")];
    const lockfile = join(directory, "Cargo.lock");
    if (existsSync(lockfile)) inputs.push(lockfile);
    if (fingerprints) return printFingerprint(name, inputs);
    const cargo = commandPath("cargo");
    const cargoIdentity = `${realpathSync(cargo)}:${commandVersion(cargo)} target=${host}`;
    const digest = digestInputs(`cargo=${cargoIdentity} profile=release`, inputs);
    const output = join(localBin, name);
    const state = join(cacheRoot, `${name}.digest`);
    if (isExecutable(output) && storedDigest(state) === digest) return;

    const targetDir = join(cacheRoot, `${name}-target`);
    run(
      cargo,
      ["build", "--release", "--manifest-path", manifest],
      directory,
      { RUSTC_WRAPPER: "", CARGO_TARGET_DIR: targetDir },
    );
    const built = join(targetDir, "release", name);
    const temporary = `${output}.compile-agent-tools.${process.pid}`;
    try {
      if (existsSync(temporary)) unlinkSync(temporary);
      copyFileSync(built, temporary);
      chmodSync(temporary, 0o755);
      renameSync(temporary, output);
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
    saveDigest(state, digest);
  }

  for (const name of [
    "subagent_exec_guard",
    "skills_mgr_inventory",
    "check_project",
    "session_start_context",
    "xerj_index",
    "go_quality",
    "baseline_gate",
    "capture_result_gate",
    "tmp_cleanup_gate",
    "environment_watch",
  ]) {
    compileHook(name);
  }

  if (existsSync(join(localLib, "rewrite-home-paths", "package.json"))) {
    compileHelper(join(localLib, "rewrite-home-paths", "rewrite-home-paths.ts"), "bun", true);
  }
  for (const [directory, name] of [
    ["herdr-ai-usage", "herdr-ai-usage"],
    ["claude-warmup", "claude-warmup"],
    ["tmp-clean", "tmp_clean"],
    ["disk-clean", "disk-clean"],
    ["disk-clean", "cargo-worktree"],
    ["scc-prod", "scc-prod"],
    ["scc-prod", "git-diffstat"],
    ["git-local-history", "git-local-history"],
    ["gh-pr-watch", "gh-pr-watch"],
    ["update-oh-my-posh-theme", "update-oh-my-posh-theme"],
    ["sbx-wt", "sbx-wt"],
  ]) {
    compileHelper(join(localLib, directory, `${name}.ts`), "scriptc");
  }
  for (const [directory, name] of [
    ["sync-agent-ports", "sync-agent-ports"],
    ["plane", "plane"],
    ["patch-bitwarden-cli-fast-exit", "patch-bitwarden-cli-fast-exit"],
    ["svn-merge", "svn-merge"],
    ["deltapath-wifi-routes", "deltapath-wifi-routes"],
    ["agent-tools-maintenance", "agent-tools-maintenance"],
    ["pve-maint", "pve-maint"],
  ]) {
    compileHelper(join(localLib, directory, `${name}.ts`), "bun");
  }
  compileRustHelper(join(localLib, "cargo-cas-restore"), "cargo-cas-restore");
  const launchLink = join(localBin, "cargo-cas-launch");
  if (!fingerprints && isExecutable(join(localBin, "cargo-cas-restore")) && !existsSync(launchLink)) {
    try { symlinkSync("cargo-cas-restore", launchLink); } catch {}
  }
  compileHelper(join(localLib, "project-public-config", "project-public-config.ts"), "bun", true);
}

try {
  main();
} catch (error) {
  if (error instanceof BuildFailure) process.exit(error.status);
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
