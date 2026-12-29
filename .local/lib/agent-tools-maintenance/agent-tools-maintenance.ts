import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { access, lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, hostname, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { herdrCoreUpdatePrompt, openaiDocsUpdatePrompt, planeDeployPrompt, planeForkUpdatePrompt, planeReviewPrompt, repairPrompt, scriptcUpdatePrompt } from "./repair-prompt";

export const VERSION = "2.8.3";
const codexModel = "gpt-6.3-astra";
const codexLowUsageProfile = "gemini-web";
const codexLowUsageThreshold = 20;
const claudeProfile = "gemini-web";
const incompleteReview = /\b(?:compatibility\s+)?review\s+(?:is|remains)\s+incomplete\b|\b(?:cannot|could not|unable to)\s+complete\s+(?:the\s+)?(?:compatibility\s+)?review\b/i;
const defaultAgentStallTimeoutMs = 5 * 60 * 1000;
const disappeared = /does not contain skill|0 matching skills|remote skill name .+ does not match SKILL\.md name|remote skill .+ (?:is missing|has invalid) SKILL\.md|repository not found|repository .+ not found|\b(?:404|410)\b/i;
const stalePatch = /remote skill patch no longer applies/i;
let active: ChildProcess | undefined;
let stopped = false;

type AgentBackend =
	| { kind: "codex"; label: string; profile?: string }
	| { kind: "claude"; label: string; settingsPath: string };

function normalizeHost(name: string): string {
	return name.trim().replace(/\.+$/, "").toLowerCase();
}

function matchesLeader(current: string, leader: string): boolean {
	const actual = normalizeHost(current);
	const expected = normalizeHost(leader);
	if (!actual || !expected) return false;
	if (actual === expected) return true;
	return !expected.includes(".") && actual.split(".")[0] === expected;
}

function schedulerEnvironment(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, SKILLS_MGR_NO_REFRESH: "1", GIT_TERMINAL_PROMPT: "0" };
	for (const key of Object.keys(env)) {
		if (key.startsWith("MEKUGI_") || /^(CODEX_THREAD_ID|CODEX_SESSION_ID|CODEX_TOOL_CALL_ID|CODEX_ROLLOUT_TRACE_ROOT|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)$/.test(key)) delete env[key];
	}
	if (process.env.MEKUGI_EXEC_TRACK) {
		delete env.BASH_ENV;
		if (process.env.MEKUGI_USER_BASH_ENV) env.BASH_ENV = process.env.MEKUGI_USER_BASH_ENV;
	}
	env.PATH = [
		...(env.PATH ?? "").split(":").filter(p => !p.includes("/mekugi-tools-")),
		join(homedir(), ".local/bin"), join(homedir(), "go/bin"), join(homedir(), ".local/share/mise/shims"),
	].join(":");
	return env;
}

function claudeEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const next: NodeJS.ProcessEnv = { ...env };
	for (const key of Object.keys(next)) {
		if (key.startsWith("ANTHROPIC_")) delete next[key];
	}
	return next;
}

function positiveMs(raw: string | undefined, fallback: number): number {
	const trimmed = raw?.trim();
	if (!trimmed) return fallback;
	const parsed = Number(trimmed);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function agentStallTimeoutMs(env: NodeJS.ProcessEnv): number {
	return positiveMs(env.AGENT_STALL_TIMEOUT_MS, defaultAgentStallTimeoutMs);
}

function dirtyPaths(porcelain: string): string {
	return porcelain.trimEnd().split("\n").filter(Boolean).map(line => line.slice(3).trim()).filter(Boolean).join(", ");
}

async function run(cwd: string, env: NodeJS.ProcessEnv, args: string[], options?: { stdin?: string; mekugiHeadless?: boolean; stallTimeoutMs?: number; onStderrLine?: (line: string) => void }) {
	if (stopped) throw new Error("maintenance interrupted");
	const useProcessGroup = (options?.stallTimeoutMs ?? 0) > 0 && process.platform !== "win32";
	const child = spawn(args[0], args.slice(1), { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: useProcessGroup });
	active = child;
	const killTree = (signal: NodeJS.Signals) => {
		if (useProcessGroup && child.pid) {
			try { process.kill(-child.pid, signal); return; } catch { /* Fall back to direct child kill. */ }
		}
		try { child.kill(signal); } catch { /* Already exited. */ }
	};
	let stalled = false;
	let stallTimer: ReturnType<typeof setTimeout> | undefined;
	let killTimer: ReturnType<typeof setTimeout> | undefined;
	const clearTimers = () => {
		if (stallTimer) clearTimeout(stallTimer);
		if (killTimer) clearTimeout(killTimer);
		stallTimer = undefined;
		killTimer = undefined;
	};
	const touch = () => {
		const timeoutMs = options?.stallTimeoutMs ?? 0;
		if (timeoutMs <= 0 || stalled) return;
		if (stallTimer) clearTimeout(stallTimer);
		stallTimer = setTimeout(() => {
			stalled = true;
			killTree("SIGTERM");
			killTimer = setTimeout(() => {
				if (child.exitCode === null) killTree("SIGKILL");
			}, 2_000);
		}, timeoutMs);
	};
	touch();
	const done = new Promise<number>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", code => resolve(code ?? 1));
	});
	let completed = false;
	let finalAnswer = "";
	const answers = new Map<string, string>();
	const collect = async (stream: Readable, headless = false, onLine?: (line: string) => void) => {
		let output = "";
		if (headless) {
			for await (const line of createInterface({ input: stream })) {
				touch();
				try {
					const event = JSON.parse(line);
					const item = event.params?.item;
					if (event.method === "item/completed" && item?.type === "agentMessage" && item.phase !== "commentary") {
						answers.set(event.params.threadId, item.text.slice(-128 * 1024));
					}
					if (event.method === "mekugi/headless/completed") {
						completed = true;
						const answer = answers.get(event.params?.threadId);
						if (answer) {
							finalAnswer = answer;
							console.log(answer);
						}
					}
				} catch { /* Other host output. */ }
			}
		} else if (onLine) {
			for await (const line of createInterface({ input: stream })) {
				touch();
				onLine(line);
				output = (output + line + "\n").slice(-128 * 1024);
			}
		} else for await (const chunk of stream.setEncoding("utf8")) {
			touch();
			output = (output + chunk).slice(-128 * 1024);
		}
		return output;
	};
	child.stdin!.on("error", () => {}); // A rejected launch can close stdin before reading the prompt.
	child.stdin!.end(options?.stdin);
	const [status, stdout, stderr] = await Promise.all([done, collect(child.stdout!, options?.mekugiHeadless), collect(child.stderr!, false, options?.onStderrLine)]);
	clearTimers();
	active = undefined;
	if (stalled) {
		const reason = `agent stalled with no output for ${options?.stallTimeoutMs}ms`;
		return { status: status || 1, stdout, stderr: [stderr.trim(), reason].filter(Boolean).join("\n"), completed: false, answer: "" };
	}
	return { status, stdout, stderr, completed, answer: finalAnswer };
}

async function readOptional(path: string): Promise<string> {
	try { return await readFile(path, "utf8"); } catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
		throw error;
	}
}

async function hasClaudeProfile(path: string): Promise<boolean> {
	const raw = await readOptional(path);
	if (!raw) return false;
	try {
		const parsed = JSON.parse(raw);
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
			&& typeof parsed.env === "object" && parsed.env !== null && !Array.isArray(parsed.env);
	} catch { return false; }
}

async function codexUsageLow(cwd: string, env: NodeJS.ProcessEnv): Promise<boolean> {
	if (!Bun.which("herdr-ai-usage", { PATH: env.PATH })) return false;
	const res = await run(cwd, env, ["herdr-ai-usage", "codex"]);
	if (res.status || !res.stdout.trim()) return false;
	const matches = [...res.stdout.matchAll(/\b(\d+(?:\.\d+)?)%/g)];
	return matches.some(match => Number(match[1]) < codexLowUsageThreshold);
}

async function hasCodexProfile(env: NodeJS.ProcessEnv, profile: string): Promise<boolean> {
	const codexHome = env.CODEX_HOME?.trim() || join(homedir(), ".codex");
	return Bun.file(join(codexHome, `${profile}.config.toml`)).exists();
}

async function availableAgents(cwd: string, env: NodeJS.ProcessEnv): Promise<AgentBackend[]> {
	const backends: AgentBackend[] = [];
	if (Bun.which("mekugi", { PATH: env.PATH })) {
		if (await codexUsageLow(cwd, env) && await hasCodexProfile(env, codexLowUsageProfile)) {
			backends.push({ kind: "codex", label: `codex (${codexLowUsageProfile})`, profile: codexLowUsageProfile });
		} else {
			backends.push({ kind: "codex", label: `codex (${codexModel})` });
		}
	}
	const settingsPath = join(homedir(), ".claude", `${claudeProfile}.settings.json`);
	if (Bun.which("claude", { PATH: env.PATH }) && await hasClaudeProfile(settingsPath)) {
		backends.push({ kind: "claude", label: `claude (${claudeProfile})`, settingsPath });
	}
	return backends;
}

function parseClaudeResult(stdout: string): { completed: boolean; answer?: string; error?: string } {
	const trimmed = stdout.trim();
	const candidates = trimmed ? [trimmed, ...trimmed.split("\n").reverse().map(line => line.trim()).filter(Boolean)] : [];
	for (const candidate of candidates) {
		try {
			const parsed = JSON.parse(candidate);
			if (parsed && typeof parsed === "object" && parsed.type === "result") {
				const result = typeof parsed.result === "string" ? parsed.result.trim() : "";
				const ok = parsed.is_error === false && (!parsed.subtype || parsed.subtype === "success");
				return ok ? { completed: true, answer: result } : { completed: false, error: result || String(parsed.subtype ?? "claude error") };
			}
		} catch { /* Try next line. */ }
	}
	return { completed: false, error: "missing claude JSON result" };
}

async function runAgent(cwd: string, env: NodeJS.ProcessEnv, backend: AgentBackend, prompt: string) {
	const stallTimeoutMs = agentStallTimeoutMs(env);
	if (backend.kind === "codex") {
		const args = backend.profile
			? ["mekugi", "codex", "headless", "--yolo", "-p", backend.profile]
			: ["mekugi", "codex", "headless", "--yolo", "-m", codexModel];
		return run(cwd, env, args, { stdin: prompt, mekugiHeadless: true, stallTimeoutMs });
	}
	const result = await run(
		cwd, claudeEnvironment(env),
		["claude", "-p", "--dangerously-skip-permissions", "--no-session-persistence", "--output-format", "json", "--settings", backend.settingsPath],
		{ stdin: prompt, stallTimeoutMs },
	);
	if (result.status) return { ...result, completed: false };
	const parsed = parseClaudeResult(result.stdout);
	if (parsed.completed) {
		if (parsed.answer) console.log(parsed.answer);
		return { ...result, completed: true, answer: parsed.answer ?? "" };
	}
	return { ...result, completed: false, stderr: [result.stderr.trim(), parsed.error].filter(Boolean).join("\n") };
}

async function repoSnapshot(cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
	const head = await run(cwd, env, ["git", "rev-parse", "HEAD"]);
	const status = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all"]);
	if (head.status || status.status) throw new Error(head.stderr || status.stderr || "failed to inspect repository state");
	return `${head.stdout.trim()}\n${status.stdout}`;
}

type AgentResult = { status: number; stdout: string; stderr: string; completed: boolean; answer: string };

async function dispatchAgent(
	cwd: string,
	env: NodeJS.ProcessEnv,
	taskLabel: string,
	prompt: string,
	options?: { verify?: (result: AgentResult) => Promise<string | undefined> },
): Promise<AgentResult> {
	const backends = await availableAgents(cwd, env);
	if (!backends.length) {
		return {
			status: 1, stdout: "", completed: false, answer: "",
			stderr: `No maintenance agent backend available (checked codex/mekugi, claude with ${claudeProfile} profile).`,
		};
	}
	const before = await repoSnapshot(cwd, env);
	let last: AgentResult = { status: 1, stdout: "", stderr: "", completed: false, answer: "" };
	for (let i = 0; i < backends.length; i++) {
		if (stopped) throw new Error("maintenance interrupted");
		const backend = backends[i];
		console.log(`Starting ${backend.label} ${taskLabel}.`);
		last = await runAgent(cwd, env, backend, prompt);
		if (!last.status && last.completed) {
			const failure = options?.verify ? await options.verify(last) : undefined;
			if (!failure) return last;
			last = { ...last, completed: false, stderr: [last.stderr.trim(), failure].filter(Boolean).join("\n") };
		}
		if (stopped) throw new Error("maintenance interrupted");
		if (i + 1 < backends.length) {
			if (await repoSnapshot(cwd, env) !== before) {
				console.error(`${backend.label} failed after modifying repository state; skipping fallback to ${backends[i + 1].label}.`);
				return last;
			}
			console.error(`${backend.label} failed (exit ${last.status}, completed=${last.completed}); falling back to ${backends[i + 1].label}.`);
		}
	}
	return last;
}

async function lock(path: string): Promise<(() => Promise<void>) | undefined> {
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	const file = await open(path, "a", 0o600);
	const release = () => file.close();
	try {
		if (process.platform === "linux") {
			// Cron forbids JIT. flock locks the shared open file description,
			// so our descriptor keeps the lock after the command exits.
			const result = spawnSync("/usr/bin/flock", ["-n", "-E", "75", "3"], {
				stdio: ["ignore", "ignore", "inherit", file.fd],
			});
			if (result.error) throw result.error;
			if (result.status === 0) return release;
			if (result.status !== 75) throw new Error(`maintenance flock failed: ${result.signal ?? result.status}`);
		} else {
			const { dlopen, read } = await import("bun:ffi");
			const native = dlopen("/usr/lib/libSystem.B.dylib", {
				flock: { args: ["i32", "i32"], returns: "i32" },
				__error: { args: [], returns: "ptr" },
			});
			try {
				while (native.symbols.flock(file.fd, 2 | 4) !== 0) {
					const errno = read.i32(native.symbols.__error());
					if (errno === 4) continue; // EINTR
					if (errno !== 35) throw new Error(`maintenance flock failed: errno ${errno}`);
					await release();
					return undefined;
				}
				return release;
			} finally { native.close(); }
		}
	} catch (error) { await release(); throw error; }
	await release();
	return undefined;
}

// Foreground refresh diagnostics belong to this child, not a shared cache log.
function parseRefreshFailure(line: string): { name: string; error: string } | null {
	const match = line.match(/^refresh remote skill "([^"]+)": (.+)$/);
	return match ? { name: match[1], error: match[2] } : null;
}

// The release-managed executable is always preferred. A host may explicitly
// configure a local, compatible runner while the release is pending; only
// this foreground command uses it. Never silently fall back to a cache log.
async function foregroundRefreshRunner(cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
	const supportsForeground = async (runner: string) => {
		try {
			const check = await run(cwd, env, [runner, "refresh-runner", "--foreground", "--help"]);
			return check.status === 0 && check.stdout.trim() === "Usage: skills-mgr refresh-runner --foreground";
		} catch { return false; }
	};
	if (await supportsForeground("skills-mgr")) return "skills-mgr";
	const config = join(homedir(), ".config/skills-mgr/foreground-runner");
	const runner = (env.SKILLS_MGR_FOREGROUND_BIN ?? await readOptional(config)).trim();
	if (runner && isAbsolute(runner) && await supportsForeground(runner)) {
		console.log(`Using explicitly configured foreground skills-mgr runner: ${runner}`);
		return runner;
	}
	throw new Error(`skills-mgr requires foreground refresh support; install a compatible release or configure an absolute runner in ${config} (SKILLS_MGR_FOREGROUND_BIN). No cache log fallback.`);
}

// Cron blocks V8's JIT. Both the version probe and the pre-commit
// compiler start the Node-based scriptc launcher.
function scriptcEnvironment(env: NodeJS.ProcessEnv) {
	return { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --jitless`.trim() };
}

async function commitBaseInstructions(cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
	const owner = ".codex/base-instructions";
	const git = async (...args: string[]) => {
		const result = await run(cwd, args[0] === "commit" ? scriptcEnvironment(env) : env, ["git", ...args]);
		if (result.status) throw new Error(result.stderr || result.stdout);
		return result.stdout;
	};
	const tracked = new Set((await git("ls-files", "-z", "--", owner)).split("\0").filter(Boolean));
	if (!tracked.size) return; // The public projection does not track the snapshots.
	const mekugi = Bun.which("mekugi", { PATH: env.PATH });
	if (!mekugi) return;
	const catalog = join(dirname(await realpath(mekugi)), "mekugi-models.json");
	let models: unknown;
	const body = await readFile(catalog, "utf8");
	try { models = JSON.parse(body)?.models; } catch {
		throw new Error("Mekugi model catalog is not valid JSON.");
	}
	const validSlug = /^[a-z0-9][a-z0-9._-]*$/i;
	if (!Array.isArray(models) || !models.length) throw new Error("Mekugi model catalog contains no models.");
	const desired = new Map<string, string>();
	for (const model of models) {
		const slug = model?.slug;
		const body = model?.model_messages?.instructions_template;
		if (typeof slug !== "string" || !validSlug.test(slug) || typeof body !== "string" || !body.length) {
			throw new Error("Mekugi model catalog contains an invalid slug or missing instruction template.");
		}
		const path = `${owner}/${slug}.md`;
		if (desired.has(path)) throw new Error("Mekugi model catalog contains duplicate slugs.");
		desired.set(path, body);
	}
	const status = await git("status", "--porcelain=v1", "--untracked-files=all", "--ignored=matching", "--", owner);
	if (status) throw new Error("Base instruction snapshots have local changes; preserving them.");
	if (!(await lstat(join(cwd, owner))).isDirectory()) {
		throw new Error("Base instruction snapshot path is not a directory.");
	}
	// Check every existing entry before replacing or removing any of them.
	const updated = new Map<string, string>();
	for (const path of tracked) {
		const name = path.slice(owner.length + 1);
		const absolute = join(cwd, path);
		if (!name.endsWith(".md") || !validSlug.test(name.slice(0, -3)) || !(await lstat(absolute)).isFile()) {
			throw new Error("Base instruction snapshots contain an unexpected tracked path.");
		}
		const body = desired.get(path);
		if (body !== undefined && body !== await readFile(absolute, "utf8")) updated.set(path, body);
	}
	const added = [...desired.keys()].filter(path => !tracked.has(path));
	const removed = [...tracked].filter(path => !desired.has(path));
	const paths = [...updated.keys(), ...added, ...removed];
	if (!paths.length) return;
	// Prepare the desired tree without touching either the worktree or its
	// index. Git applies the complete patch only if its preimages still match.
	const base = (await git("rev-parse", "HEAD")).trim();
	const before = (await git("rev-parse", `${base}:${owner}`)).trim();
	const entries = new Map((await git("ls-tree", "-z", before)).split("\0").filter(Boolean).map(row => {
		const [object, name] = row.split("\t");
		return [name, object] as const;
	}));
	const gitInput = async (args: string[], stdin: string) => {
		const result = await run(cwd, env, ["git", ...args], { stdin });
		if (result.status) throw new Error(result.stderr || result.stdout);
		return result.stdout.trim();
	};
	for (const path of paths) {
		const name = path.slice(owner.length + 1);
		const body = desired.get(path);
		if (body === undefined) { entries.delete(name); continue; }
		const mode = entries.get(name)?.split(" ")[0] ?? "100644";
		const blob = await gitInput(["hash-object", "-w", "--stdin"], body);
		entries.set(name, `${mode} blob ${blob}`);
	}
	const after = await gitInput(["mktree", "-z"], [...entries].map(([name, entry]) => `${entry}\t${name}\0`).join(""));
	const scratch = await mkdtemp(join(tmpdir(), "base-instruction-refresh-"));
	try {
		const patch = join(scratch, "changes.patch");
		// Write directly to disk: a full catalog exceeds the command log limit.
		await git("diff", "--binary", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color",
			"--src-prefix=a/", "--dst-prefix=b/", "--unified=2147483647", `--output=${patch}`, before, after);
		const apply = ["apply", `--directory=${owner}`, "--whitespace=nowarn"];
		await git(...apply, "--intent-to-add", patch);
		try {
			await git("commit", "--only", "-m", "chore(codex): refresh base instruction snapshots", "--", ...paths);
		} catch (error) {
			// Replay the inverse per file so a hook or editor changing one path
			// cannot block recovery of its neighbors or have its edits discarded.
			const staged = new Set((await git("diff", "--cached", "--ita-invisible-in-index", "--name-only", "-z", base, "--", ...paths)).split("\0"));
			const retained: string[] = [];
			for (const path of paths) {
				const body = desired.get(path);
				const file = join(cwd, path);
				const entry = await lstat(file).catch((cause: NodeJS.ErrnoException) => {
					if (cause.code === "ENOENT") return undefined;
					throw cause;
				});
				const mode = entries.get(path.slice(owner.length + 1))?.split(" ")[0];
				if (staged.has(path) || (body === undefined ? entry !== undefined :
					!entry?.isFile() || Boolean(entry.mode & 0o100) !== (mode === "100755") || await readFile(file, "utf8") !== body)) {
					retained.push(path);
					continue;
				}
				const undo = await run(cwd, env, ["git", ...apply, "--reverse", `--include=${path}`, patch]);
				if (undo.status) retained.push(path);
			}
			const intents = added.filter(path => !staged.has(path));
			if (intents.length) await git("restore", "--source", base, "--staged", "--", ...intents);
			if (retained.length) throw new Error(`${error}; preserved concurrent snapshot changes: ${retained.join(", ")}`);
			throw error;
		}
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
	console.log(`Committed ${paths.length} base instruction snapshot change(s).`);
}

async function updateOpenaiDocs(cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
	const owner = ".skills-mgr/skills/openai-docs";
	const marker = `${owner}/.upstream-tree`;
	if (!await Bun.file(join(cwd, owner, "SKILL.md")).exists()) return;
	const previous = (await readOptional(join(cwd, marker))).trim();
	if (!/^[a-f0-9]{40}$/.test(previous)) throw new Error(`Missing or invalid upstream baseline: ${marker}`);
	const dirty = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all", "--", owner]);
	if (dirty.status) throw new Error(dirty.stderr);
	if (dirty.stdout) throw new Error("Managed openai-docs has local working-tree or index changes; finish them before updating.");
	console.log("Checking managed openai-docs upstream tree on GitHub.");
	const upstream = await run(cwd, env, ["gh", "api", "repos/openai/codex/contents/codex-rs/skills/src/assets/samples?ref=main",
		"--jq", '.[] | select(.name == "openai-docs" and .type == "dir") | .sha']);
	if (upstream.status) throw new Error(`openai-docs upstream lookup failed: ${upstream.stderr}`);
	const target = upstream.stdout.trim();
	if (!/^[a-f0-9]{40}$/.test(target)) throw new Error("openai-docs upstream directory missing or invalid; preserving managed skill.");
	if (target !== previous) {
		const result = await dispatchAgent(
			cwd, env,
			`upstream update for openai-docs (${previous.slice(0, 12)} -> ${target.slice(0, 12)})`,
			`${openaiDocsUpdatePrompt}\nPrevious upstream tree: ${previous}\nTarget upstream tree: ${target}\n`,
		);
		if (result.status || !result.completed) throw new Error(`openai-docs update failed (exit ${result.status}, completed=${result.completed}). ${result.stderr}`);
		const committed = await run(cwd, env, ["git", "show", `HEAD:${marker}`]);
		const pending = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all", "--", owner]);
		if (committed.status || committed.stdout.trim() !== target || pending.status || pending.stdout) {
			throw new Error("openai-docs update did not commit the complete skill and validated upstream baseline.");
		}
	}
	const checked = await run(cwd, env, ["skills-mgr", "check", "openai-docs"]);
	if (checked.status) throw new Error(`Updated openai-docs resource check failed: ${checked.stderr || checked.stdout}`);
	console.log(target === previous ? "Managed openai-docs is current and checked." : "Managed openai-docs upstream update committed and checked.");
}

async function updateScriptc(cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
	const name = "scriptc-compiler";
	const owner = `.skills-mgr/skills/${name}`;
	const tool = "npm:scriptc";
	const config = ".config/mise/config.toml";
	const lock = ".config/mise/mise.lock";
	const references = ["references/cli.md", "references/ffi.md", "references/limitations.md"];
	const owned = ["setup.json", config, lock, owner];
	if (!await Bun.file(join(cwd, owner, "SKILL.md")).exists()) return;

	async function requireClean(): Promise<void> {
		const dirty = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all", "--", ...owned]);
		if (dirty.status) throw new Error(dirty.stderr);
		if (dirty.stdout) throw new Error("scriptc setup or skill has working-tree or index changes; preserving them.");
	}
	const stable = /^\d+\.\d+\.\d+$/;
	async function readVersions() {
		const read = (path: string) => readFile(join(cwd, path), "utf8");
		const setup = JSON.parse(await read("setup.json")).mise?.tools?.[tool]?.version;
		const skill = (await read(`${owner}/SKILL.md`)).match(/\bcontract targets scriptc (\d+\.\d+\.\d+)\b/i)?.[1];
		if (typeof setup !== "string" || !stable.test(setup) || !skill) {
			throw new Error("Missing or invalid scriptc setup pin or managed skill version.");
		}
		const rendered = Bun.TOML.parse(await read(config)) as { tools?: Record<string, { version?: string }> };
		const locked = Bun.TOML.parse(await read(lock)) as { tools?: Record<string, { version?: string; specifiers?: string[] }[]> };
		const entry = locked.tools?.[tool];
		const consumers = [
			rendered.tools?.[tool]?.version, entry?.length === 1 ? entry[0].version : undefined,
			entry?.length === 1 && entry[0].specifiers?.length === 1 ? entry[0].specifiers[0] : undefined,
			skill,
			...await Promise.all(references.map(async path =>
				(await read(`${owner}/${path}`)).match(/^Contract: scriptc (\d+\.\d+\.\d+)\b/m)?.[1])),
		];
		return { setup, skill, consumers };
	}

	await requireClean();
	const current = await readVersions();
	const registry = await run(cwd, env, ["bun", "info", "scriptc@latest", "version"]);
	if (registry.status) throw new Error(`scriptc npm lookup failed: ${registry.stderr || registry.stdout}`);
	const latest = registry.stdout.trim();
	if (!stable.test(latest)) throw new Error("scriptc npm latest did not resolve to a stable version.");
	const target = Bun.semver.order(latest, current.setup) > 0 ? latest : current.setup;
	const needsUpdate = current.setup !== target || current.consumers.some(version => version !== target);
	if (needsUpdate) {
		const result = await dispatchAgent(cwd, env, `scriptc release maintenance (${current.setup} -> ${target})`,
			`${scriptcUpdatePrompt}\nCurrent setup pin: ${current.setup}\nCurrent scriptc skill version: ${current.skill}\nTarget scriptc release: ${target}\n`);
		if (result.status || !result.completed) {
			throw new Error(`scriptc update failed (exit ${result.status}, completed=${result.completed}). ${result.stderr}`);
		}
		await requireClean();
		const tracked = await run(cwd, env, ["git", "ls-files", "--error-unmatch", "--",
			"setup.json", config, lock, `${owner}/SKILL.md`, ...references.map(path => `${owner}/${path}`)]);
		const updated = await readVersions();
		if (tracked.status || updated.setup !== target || updated.consumers.some(version => version !== target)) {
			throw new Error(`scriptc update did not commit setup, lock, and skill for ${target}.`);
		}
	}
	// Cron's original mise exec can leave the old version first on PATH.
	const installed = await run(cwd, scriptcEnvironment(env), ["mise", "exec", "--", "scriptc", "--version"]);
	if (installed.status || installed.stdout.trim() !== target) {
		throw new Error(`mise did not run scriptc ${target}: ${installed.stderr || installed.stdout}`);
	}
	// The shared skill is enabled only in TypeScript projects.
	const project = await mkdtemp(join(tmpdir(), "scriptc-skill-check-"));
	try {
		await writeFile(join(project, "tsconfig.json"), "{}\n");
		const checked = await run(project, env, ["skills-mgr", "check", name, ...references.map(path => `${name}/${path}`)]);
		if (checked.status) throw new Error(`scriptc skill resource check failed: ${checked.stderr || checked.stdout}`);
	} finally { await rm(project, { recursive: true, force: true }); }
	console.log(needsUpdate
		? `scriptc ${target} upgrade and skill maintenance committed and checked.`
		: `scriptc ${target} and its skill are current and checked.`);
}

async function updateHerdrCore(cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
	const owner = ".skills-mgr/skills/hc";
	const skill = `${owner}/SKILL.md`;
	if (!await Bun.file(join(cwd, skill)).exists()) return;
	const stable = /^\d+\.\d+\.\d+$/;
	const baseline = (body: string) => body.match(/^Verified against herdr-core (\d+\.\d+\.\d+)\.$/m)?.[1];
	const committedSkill = await run(cwd, env, ["git", "show", `HEAD:${skill}`]);
	if (committedSkill.status) throw new Error(`Cannot read committed hc skill: ${committedSkill.stderr}`);
	const previous = baseline(committedSkill.stdout);
	if (!previous) throw new Error("Missing herdr-core baseline in hc skill.");

	const releasesBase = (env.HERDR_RELEASES_URL || "https://releases.herdr.dev").replace(/\/+$/, "");
	const manifestUrl = `${releasesBase}/core/latest.json`;
	let manifest: { version?: unknown; notes?: unknown };
	try {
		const response = await fetch(manifestUrl, { signal: AbortSignal.timeout(15_000) });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		manifest = await response.json() as { version?: unknown; notes?: unknown };
	} catch (error) {
		throw new Error(`herdr-core release lookup failed: ${(error as Error).message}`);
	}
	const latest = typeof manifest?.version === "string" ? manifest.version.trim() : "";
	if (!stable.test(latest)) throw new Error("herdr-core latest did not resolve to a stable release.");

	let installed: string | undefined;
	if (Bun.which("hc", { PATH: env.PATH })) {
		const local = await run(cwd, env, ["hc", "--version"]);
		if (!local.status) {
			const version = local.stdout.trim().match(/^hc (\d+\.\d+\.\d+)\b/)?.[1];
			if (version && stable.test(version)) installed = version;
		}
	}
	const target = installed && Bun.semver.order(installed, latest) > 0 ? installed : latest;
	if (Bun.semver.order(target, previous) <= 0) return;

	const dirty = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all", "--", owner]);
	if (dirty.status) throw new Error(dirty.stderr);
	if (dirty.stdout) throw new Error("Managed hc skill has local changes; preserving them.");
	const notes = typeof manifest.notes === "string" && manifest.notes.trim()
		? `\nRelease notes: ${manifest.notes.trim()}` : "";
	const result = await dispatchAgent(cwd, env, `herdr-core skill maintenance (${previous} -> ${target})`,
		`${herdrCoreUpdatePrompt}\nPrevious verified herdr-core version: ${previous}\nTarget herdr-core release: ${target}\nRelease manifest URL: ${manifestUrl}\nInstalled local hc version: ${installed ?? "not installed"}${notes}\n`);
	if (result.status || !result.completed) {
		throw new Error(`herdr-core skill update failed (exit ${result.status}, completed=${result.completed}). ${result.stderr}`);
	}
	const committed = await run(cwd, env, ["git", "show", `HEAD:${skill}`]);
	const pending = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all", "--", owner]);
	if (committed.status || baseline(committed.stdout) !== target || pending.status || pending.stdout) {
		throw new Error(`herdr-core skill maintenance did not commit the verified baseline for ${target}.`);
	}
	const checked = await run(cwd, env, ["skills-mgr", "check", "hc"]);
	if (checked.status) throw new Error(`Updated hc skill resource check failed: ${checked.stderr || checked.stdout}`);
	console.log(`herdr-core ${target} skill maintenance committed and checked.`);
}

async function latestPlaneRelease(cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
	const release = await run(cwd, env, ["gh", "api", "repos/makeplane/plane/releases/latest", "--jq", ".tag_name"]);
	if (release.status) throw new Error(`Plane release lookup failed: ${release.stderr || release.stdout}`);
	const target = release.stdout.trim();
	if (!/^v\d+\.\d+\.\d+$/.test(target)) throw new Error("Plane latest did not resolve to a stable release.");
	return target;
}

async function reviewPlane(cwd: string, env: NodeJS.ProcessEnv, getTarget: () => Promise<string>): Promise<void> {
	const skill = ".skills-mgr/skills/plane/SKILL.md";
	const owned = [skill, ".local/lib/plane", ".config/herdr-app/mods/plane"];
	if (!await Bun.file(join(cwd, skill)).exists()) return;
	const baseline = (body: string) => body.match(/^Release compatibility reviewed through Plane (v\d+\.\d+\.\d+)\.$/m)?.[1];
	const committedSkill = await run(cwd, env, ["git", "show", `HEAD:${skill}`]);
	if (committedSkill.status) throw new Error(`Cannot read committed Plane skill: ${committedSkill.stderr}`);
	const previous = baseline(committedSkill.stdout);
	if (!previous) throw new Error("Missing Plane compatibility baseline.");

	const target = await getTarget();
	if (Bun.semver.order(target.slice(1), previous.slice(1)) <= 0) return;

	const dirty = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all", "--", ...owned]);
	if (dirty.status) throw new Error(dirty.stderr);
	if (dirty.stdout) throw new Error(`Plane helper, skill or mod has local changes (${dirtyPaths(dirty.stdout)}); preserving them.`);
	const result = await dispatchAgent(cwd, env, `Plane compatibility review (${previous} -> ${target})`,
		`${planeReviewPrompt}\nPreviously reviewed Plane release: ${previous}\nTarget Plane release: ${target}\n`, {
			verify: async (agentResult) => {
				if (incompleteReview.test(agentResult.answer)) {
					return `Plane compatibility review reported incomplete for ${target}.`;
				}
				const committed = await run(cwd, env, ["git", "show", `HEAD:${skill}`]);
				if (committed.status || baseline(committed.stdout) !== target) {
					return `Plane compatibility review did not commit the completed review for ${target}.`;
				}
				return undefined;
			},
		});
	if (result.status || !result.completed) {
		throw new Error(`Plane compatibility review failed (exit ${result.status}, completed=${result.completed}). ${result.stderr}`);
	}
	const committed = await run(cwd, env, ["git", "show", `HEAD:${skill}`]);
	if (committed.status || baseline(committed.stdout) !== target) {
		throw new Error(`Plane compatibility review did not commit the completed review for ${target}.`);
	}
	const pending = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all", "--", ...owned]);
	if (pending.status) throw new Error(pending.stderr);
	if (pending.stdout) {
		throw new Error(`Plane compatibility review committed ${target} but left uncommitted changes in owned paths: ${dirtyPaths(pending.stdout)}.`);
	}
	const checked = await run(cwd, env, ["skills-mgr", "check", "plane"]);
	if (checked.status) throw new Error(`Plane skill resource check failed: ${checked.stderr || checked.stdout}`);
	console.log(`Plane compatibility review for ${target} committed and checked.`);
}

async function readDeployedPlaneRelease(cwd: string, env: NodeJS.ProcessEnv, host: string, deployDir: string): Promise<string> {
	const res = await run(cwd, env, [
		"ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host,
		`grep -m1 '^APP_RELEASE=' ${deployDir}/.env`,
	]);
	if (res.status) throw new Error(`Plane deploy version lookup failed on ${host}: ${res.stderr || res.stdout}`);
	const version = res.stdout.trim().match(/^APP_RELEASE=(v\d+\.\d+\.\d+)\b/m)?.[1];
	if (!version) throw new Error(`Cannot parse Plane APP_RELEASE on ${host}.`);
	return version;
}

async function waitForPlaneImages(cwd: string, env: NodeJS.ProcessEnv, headSha: string): Promise<void> {
	const pollMs = positiveMs(env.PLANE_CI_POLL_MS, 15_000);
	const timeoutMs = positiveMs(env.PLANE_CI_TIMEOUT_MS, 30 * 60 * 1000);
	const deadline = Date.now() + timeoutMs;
	const shortSha = headSha.slice(0, 10);
	while (true) {
		if (stopped) throw new Error("maintenance interrupted");
		const res = await run(cwd, env, [
			"gh", "run", "list", "-R", "yusing/plane",
			"--workflow", "build-custom.yml", "--commit", headSha, "--limit", "5",
			"--json", "databaseId,status,conclusion,url",
		]);
		if (res.status) throw new Error(`Plane CI status lookup failed for ${shortSha}: ${res.stderr || res.stdout}`);
		let runs: Array<{ databaseId?: number; status?: string; conclusion?: string; url?: string }> = [];
		try { runs = JSON.parse(res.stdout); } catch {
			throw new Error(`Invalid JSON from Plane CI status lookup for ${shortSha}.`);
		}
		const completedRun = runs.find(r => r.status === "completed");
		if (completedRun) {
			if (completedRun.conclusion === "success") return;
			const detail = completedRun.url ? `, ${completedRun.url}` : "";
			throw new Error(`Plane custom image build failed for ${shortSha} (conclusion=${completedRun.conclusion ?? "unknown"}${detail}).`);
		}
		if (Date.now() >= deadline) {
			throw new Error(`Timed out waiting for Plane custom image build for ${shortSha}.`);
		}
		await Bun.sleep(Math.min(pollMs, Math.max(10, deadline - Date.now())));
	}
}

async function maintainPlaneFork(cwd: string, env: NodeJS.ProcessEnv, getTarget: () => Promise<string>): Promise<void> {
	const forkDir = env.PLANE_FORK_DIR?.trim() || join(cwd, "projects/plane");
	try { await access(join(forkDir, ".git")); } catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	const target = await getTarget();
	const states = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"];
	const gitState = await run(forkDir, env, ["git", "rev-parse", "--abbrev-ref", "HEAD", ...states.flatMap(state => ["--git-path", state])]);
	const [branch, ...statePaths] = gitState.stdout.trim().split("\n").map(line => line.trim());
	if (gitState.status || statePaths.length !== states.length) {
		throw new Error(`Cannot inspect Plane fork repository: ${gitState.stderr || gitState.stdout}`);
	}
	for (const [i, state] of states.entries()) {
		try { await access(resolve(forkDir, statePaths[i])); } catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		throw new Error(`Finish Git ${state} in Plane fork before maintenance.`);
	}
	if (branch !== "custom") throw new Error(`Plane fork checkout is on branch ${branch}, expected custom.`);

	const fetchOrigin = await run(forkDir, env, ["git", "fetch", "origin", "custom"]);
	if (fetchOrigin.status) throw new Error(`Plane fork fetch origin failed: ${fetchOrigin.stderr || fetchOrigin.stdout}`);
	const fetchUpstream = await run(forkDir, env, ["git", "fetch", "upstream", "--tags"]);
	if (fetchUpstream.status) throw new Error(`Plane fork fetch upstream failed: ${fetchUpstream.stderr || fetchUpstream.stdout}`);

	const hasTarget = async (ref: string) => (await run(forkDir, env, ["git", "merge-base", "--is-ancestor", target, ref])).status === 0;
	if (!await hasTarget("HEAD") || !await hasTarget("origin/custom")) {
		const dirty = await run(forkDir, env, ["git", "status", "--porcelain=v1", "--untracked-files=no"]);
		if (dirty.status) throw new Error(dirty.stderr);
		if (dirty.stdout) throw new Error(`Plane fork checkout has local tracked changes (${dirtyPaths(dirty.stdout)}); preserving them.`);
		const adopt = await dispatchAgent(forkDir, env, `Plane fork adoption (${target})`,
			`${planeForkUpdatePrompt}\nTarget Plane release: ${target}\nFork directory: ${forkDir}\n`, {
				verify: async (agentResult) => {
					if (incompleteReview.test(agentResult.answer)) {
						return `Plane fork adoption reported incomplete for ${target}.`;
					}
					if (!await hasTarget("HEAD") || !await hasTarget("origin/custom")) {
						return `Plane fork adoption did not merge and push ${target} to origin/custom.`;
					}
					const pending = await run(forkDir, env, ["git", "status", "--porcelain=v1", "--untracked-files=no"]);
					if (pending.status || pending.stdout) {
						return `Plane fork adoption left tracked changes: ${dirtyPaths(pending.stdout)}.`;
					}
					return undefined;
				},
			});
		if (adopt.status || !adopt.completed) {
			throw new Error(`Plane fork adoption failed (exit ${adopt.status}, completed=${adopt.completed}). ${adopt.stderr}`);
		}
		if (!await hasTarget("HEAD") || !await hasTarget("origin/custom")) {
			throw new Error(`Plane fork adoption did not merge and push ${target} to origin/custom.`);
		}
		const pending = await run(forkDir, env, ["git", "status", "--porcelain=v1", "--untracked-files=no"]);
		if (pending.status) throw new Error(pending.stderr);
		if (pending.stdout) throw new Error(`Plane fork adoption left tracked changes: ${dirtyPaths(pending.stdout)}.`);
		console.log(`Plane fork adopted and pushed ${target}.`);
	}

	const deployHost = env.PLANE_DEPLOY_HOST?.trim() || "Oracle_US";
	if (deployHost === "none") return;
	const deployDir = env.PLANE_DEPLOY_DIR?.trim() || "~/docker/plane";
	const deployed = await readDeployedPlaneRelease(forkDir, env, deployHost, deployDir);
	if (Bun.semver.order(target.slice(1), deployed.slice(1)) <= 0) return;

	const headRes = await run(forkDir, env, ["git", "rev-parse", "origin/custom"]);
	if (headRes.status || !headRes.stdout.trim()) throw new Error(`Cannot resolve origin/custom SHA: ${headRes.stderr}`);
	const headSha = headRes.stdout.trim();
	console.log(`Waiting for Plane custom image build for ${headSha.slice(0, 10)} before deploying ${target} to ${deployHost}.`);
	await waitForPlaneImages(forkDir, env, headSha);

	const deploy = await dispatchAgent(forkDir, env, `Plane deploy (${deployed} -> ${target} on ${deployHost})`,
		`${planeDeployPrompt}\nTarget Plane release: ${target}\nCustom image commit: ${headSha}\nDeploy host: ${deployHost}\nDeploy directory: ${deployDir}\nPreviously deployed APP_RELEASE: ${deployed}\n`, {
			verify: async (agentResult) => {
				if (incompleteReview.test(agentResult.answer)) {
					return `Plane deploy reported incomplete for ${target}.`;
				}
				const current = await readDeployedPlaneRelease(forkDir, env, deployHost, deployDir);
				if (current !== target) {
					return `Plane deploy did not update APP_RELEASE on ${deployHost} to ${target} (found ${current}).`;
				}
				return undefined;
			},
		});
	if (deploy.status || !deploy.completed) {
		throw new Error(`Plane deploy failed (exit ${deploy.status}, completed=${deploy.completed}). ${deploy.stderr}`);
	}
	const current = await readDeployedPlaneRelease(forkDir, env, deployHost, deployDir);
	if (current !== target) {
		throw new Error(`Plane deploy did not update APP_RELEASE on ${deployHost} to ${target} (found ${current}).`);
	}
	const remoteDirty = await run(forkDir, env, [
		"ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", deployHost,
		`cd ${deployDir}/.. && git status --porcelain=v1 -- plane/compose.yml plane/README.md`,
	]);
	if (remoteDirty.status) throw new Error(`Plane deploy git status check failed on ${deployHost}: ${remoteDirty.stderr}`);
	if (remoteDirty.stdout.trim()) {
		throw new Error(`Plane deploy updated ${target} on ${deployHost} but left uncommitted changes: ${dirtyPaths(remoteDirty.stdout)}.`);
	}
	console.log(`Plane ${target} deployed and verified on ${deployHost}.`);
}

export async function maintain(cwd = homedir(), options: { leader?: string } = {}): Promise<void> {
	if (options.leader !== undefined) {
		const current = hostname();
		if (!matchesLeader(current, options.leader)) {
			console.log(`Skipping agent tools maintenance on ${current} (leader is ${options.leader}).`);
			return;
		}
	}
	const env = schedulerEnvironment();
	const cache = join(process.platform === "darwin" ? join(homedir(), "Library/Caches") : process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "skills-mgr");
	const release = await lock(join(cache, "maintenance.lock"));
	if (!release) { console.log("Agent tools maintenance already running."); return; }
	let failed = false;
	const recordFailure = (message: string) => {
		failed = true;
		console.error(message);
	};
	try {
		const states = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"];
		// One call reports the top level, then each state's path, one per line.
		const gitState = await run(cwd, env, ["git", "rev-parse", "--show-toplevel", ...states.flatMap(state => ["--git-path", state])]);
		const [top, ...statePaths] = gitState.stdout.trim().split("\n").map(line => line.trim());
		// Git reports the resolved top level; HOME may reach it through a symlink.
		if (gitState.status || statePaths.length !== states.length || top !== await realpath(cwd)) {
			throw new Error("Agent tools maintenance must run in the home configuration repository.");
		}
		for (const [i, state] of states.entries()) {
			try { await access(resolve(cwd, statePaths[i])); } catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
				throw error;
			}
			throw new Error(`Finish Git ${state} before agent tools maintenance.`);
		}
		const refreshRunner = await foregroundRefreshRunner(cwd, env);
		try { await commitBaseInstructions(cwd, env); } catch (error) {
			recordFailure(`Base instruction refresh unresolved: ${(error as Error).message}`);
		}
		const registry = JSON.parse(await readFile(join(cwd, ".skills-mgr/.skills-mgr.json"), "utf8"));
		const names = Object.entries(registry.skills).filter(([, selection]) => (selection as { remote?: unknown }).remote).map(([name]) => name);
		try { await updateOpenaiDocs(cwd, env); } catch (error) {
			recordFailure(`Managed upstream update unresolved: ${(error as Error).message}`);
		}
		try { await updateScriptc(cwd, env); } catch (error) {
			recordFailure(`scriptc maintenance unresolved: ${(error as Error).message}`);
		}
		try { await updateHerdrCore(cwd, env); } catch (error) {
			recordFailure(`herdr-core maintenance unresolved: ${(error as Error).message}`);
		}
		let planeTarget: Promise<string> | undefined;
		const getPlaneTarget = () => (planeTarget ??= latestPlaneRelease(cwd, env));
		try { await reviewPlane(cwd, env, getPlaneTarget); } catch (error) {
			recordFailure(`Plane maintenance unresolved: ${(error as Error).message}`);
		}
		try { await maintainPlaneFork(cwd, env, getPlaneTarget); } catch (error) {
			recordFailure(`Plane fork maintenance unresolved: ${(error as Error).message}`);
		}
		console.log("Refreshing remote skills (skills-mgr owns cache expiry).");
		const failures = new Map<string, string>();
		const refresh = await run(cwd, env, [refreshRunner, "refresh-runner", "--foreground"], {
			onStderrLine(line) {
				// Forward all diagnostics to the parent run; the bounded stderr tail
				// is only for an error summary, never the repair-decision source.
				console.error(line);
				const parsed = parseRefreshFailure(line);
				if (!parsed || !names.includes(parsed.name)) return;
				if (disappeared.test(parsed.error)) failures.set(parsed.name, parsed.error.slice(0, 128 * 1024));
				else recordFailure(`Remote refresh unresolved for ${parsed.name}: ${parsed.error}`);
			},
		});
		if (refresh.status) throw new Error(refresh.stderr || "Foreground skills refresh failed.");
		const sync = await run(cwd, env, ["skills-mgr", "sync"]);
		if (sync.status) {
			console.error(sync.stderr);
			for (const line of sync.stderr.split("\n")) {
				const name = line.match(/sync remote skill "([^"]+)":/)?.[1];
				if (name && disappeared.test(line)) failures.set(name, line);
			}
		}
		const inspectPatch = async (name: string) => {
			const inspection = await run(cwd, env, ["skills-mgr", "inspect", name]);
			const report = JSON.parse(inspection.stdout);
			for (const owner of [report.resolved, ...(report.candidates ?? [])]) {
				if (owner?.remote_key && stalePatch.test(owner.error ?? "")) return owner.error as string;
			}
			return "";
		};
		console.log(`Inspecting ${names.length} remote skill owner(s).`);
		for (const name of names) {
			const error = await inspectPatch(name);
			if (error) failures.set(name, [failures.get(name), error].filter(Boolean).join("\n"));
		}
		for (const [name, diagnostic] of failures) {
			const result = await dispatchAgent(
				cwd, env,
				`repair for ${name}`,
				`${repairPrompt}\nSkill: ${JSON.stringify(name)}\nDiagnostic: ${JSON.stringify(diagnostic)}\n`,
			);
			if (result.status || !result.completed) {
				recordFailure(`Repair failed for ${name} (exit ${result.status}, completed=${result.completed}). ${result.stderr}`);
			} else if (await inspectPatch(name)) {
				recordFailure(`Repair left a stale patch for ${name}.`);
			} else console.log(`Repair agent completed for ${name}.`);
		}
		const finalSync = failures.size ? await run(cwd, env, ["skills-mgr", "sync"]) : sync;
		if (failed || finalSync.status) throw new Error(finalSync.stderr || "Agent tools maintenance remains unresolved; see diagnostics above.");
		console.log("Agent tools maintenance complete.");
	} finally {
		await release();
	}
}

function parseArgs(argv: string[]): { version?: boolean; leader?: string } | null {
	if (argv.length === 1 && argv[0] === "--version") return { version: true };
	let leader: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--leader") {
			if (leader !== undefined || i + 1 >= argv.length) return null;
			leader = argv[++i].trim();
			if (!leader) return null;
		} else if (arg.startsWith("--leader=")) {
			if (leader !== undefined) return null;
			leader = arg.slice("--leader=".length).trim();
			if (!leader) return null;
		} else return null;
	}
	return { leader };
}

if (import.meta.main) {
	const parsed = parseArgs(process.argv.slice(2));
	if (!parsed) {
		console.error("Usage: agent-tools-maintenance [--leader <host>] [--version]");
		process.exitCode = 2;
	} else if (parsed.version) console.log(VERSION);
	else {
		for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopped = true; active?.kill(signal); });
		try { await maintain(homedir(), { leader: parsed.leader }); } catch (error) { console.error(`agent-tools-maintenance: ${(error as Error).message}`); process.exitCode = 1; }
	}
}
