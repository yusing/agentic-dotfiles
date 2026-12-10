import { spawn, type ChildProcess } from "node:child_process";
import { access, lstat, mkdir, mkdtemp, open, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { dlopen, read } from "bun:ffi";
import { homedir, hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { herdrCoreUpdatePrompt, openaiDocsUpdatePrompt, planeReviewPrompt, repairPrompt, scriptcUpdatePrompt } from "./repair-prompt";

export const VERSION = "2.2.2";
const roots = [".agents/skills", ".claude/skills"];
const claudeProfile = "gemini-web";
const disappeared = /does not contain skill|0 matching skills|remote skill name .+ does not match SKILL\.md name|remote skill .+ (?:is missing|has invalid) SKILL\.md|repository not found|repository .+ not found|\b(?:404|410)\b/i;
const stalePatch = /remote skill patch no longer applies/i;
let active: ChildProcess | undefined;
let stopped = false;

type AgentBackend =
	| { kind: "codex"; label: string }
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

// `bytes` keeps the whole stdout as latin1, one character per byte, for length-prefixed output.
async function run(cwd: string, env: NodeJS.ProcessEnv, args: string[], options?: { stdin?: string; mekugiHeadless?: boolean; bytes?: boolean }) {
	if (stopped) throw new Error("maintenance interrupted");
	const child = spawn(args[0], args.slice(1), { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
	active = child;
	const done = new Promise<number>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", code => resolve(code ?? 1));
	});
	let completed = false;
	const answers = new Map<string, string>();
	const collect = async (stream: Readable, headless = false, bytes = false) => {
		let output = "";
		if (headless) {
			for await (const line of createInterface({ input: stream })) {
				try {
					const event = JSON.parse(line);
					const item = event.params?.item;
					if (event.method === "item/completed" && item?.type === "agentMessage" && item.phase !== "commentary") {
						answers.set(event.params.threadId, item.text.slice(-128 * 1024));
					}
					if (event.method === "mekugi/headless/completed") {
						completed = true;
						const answer = answers.get(event.params?.threadId);
						if (answer) console.log(answer);
					}
				} catch { /* Other host output. */ }
			}
		} else if (bytes) for await (const chunk of stream.setEncoding("latin1")) output += chunk;
		else for await (const chunk of stream.setEncoding("utf8")) output = (output + chunk).slice(-128 * 1024);
		return output;
	};
	child.stdin!.on("error", () => {}); // A rejected launch can close stdin before reading the prompt.
	child.stdin!.end(options?.stdin);
	const [status, stdout, stderr] = await Promise.all([done, collect(child.stdout!, options?.mekugiHeadless, options?.bytes), collect(child.stderr!)]);
	active = undefined;
	return { status, stdout, stderr, completed };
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

async function availableAgents(env: NodeJS.ProcessEnv): Promise<AgentBackend[]> {
	const backends: AgentBackend[] = [];
	if (Bun.which("mekugi", { PATH: env.PATH })) backends.push({ kind: "codex", label: "codex (gpt-6.1-terra)" });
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
	if (backend.kind === "codex") {
		return run(cwd, env, ["mekugi", "codex", "headless", "--yolo", "-m", "gpt-6.1-terra"], { stdin: prompt, mekugiHeadless: true });
	}
	const result = await run(
		cwd, claudeEnvironment(env),
		["claude", "-p", "--dangerously-skip-permissions", "--no-session-persistence", "--output-format", "json", "--settings", backend.settingsPath],
		{ stdin: prompt },
	);
	if (result.status) return { ...result, completed: false };
	const parsed = parseClaudeResult(result.stdout);
	if (parsed.completed) {
		if (parsed.answer) console.log(parsed.answer);
		return { ...result, completed: true };
	}
	return { ...result, completed: false, stderr: [result.stderr.trim(), parsed.error].filter(Boolean).join("\n") };
}

async function repoSnapshot(cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
	const head = await run(cwd, env, ["git", "rev-parse", "HEAD"]);
	const status = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all"]);
	if (head.status || status.status) throw new Error(head.stderr || status.stderr || "failed to inspect repository state");
	return `${head.stdout.trim()}\n${status.stdout}`;
}

async function dispatchAgent(cwd: string, env: NodeJS.ProcessEnv, taskLabel: string, prompt: string) {
	const backends = await availableAgents(env);
	if (!backends.length) {
		return {
			status: 1, stdout: "", completed: false,
			stderr: `No maintenance agent backend available (checked codex/mekugi, claude with ${claudeProfile} profile).`,
		};
	}
	const before = await repoSnapshot(cwd, env);
	let last = { status: 1, stdout: "", stderr: "", completed: false };
	for (let i = 0; i < backends.length; i++) {
		if (stopped) throw new Error("maintenance interrupted");
		const backend = backends[i];
		console.log(`Starting ${backend.label} ${taskLabel}.`);
		last = await runAgent(cwd, env, backend, prompt);
		if (!last.status && last.completed) return last;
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
	const native = process.platform === "darwin"
		? dlopen("/usr/lib/libSystem.B.dylib", { flock: { args: ["i32", "i32"], returns: "i32" }, __error: { args: [], returns: "ptr" } })
		: dlopen("libc.so.6", { flock: { args: ["i32", "i32"], returns: "i32" }, __errno_location: { args: [], returns: "ptr" } });
	const file = await open(path, "a", 0o600);
	const release = async () => { await file.close(); native.close(); };
	try {
		while (native.symbols.flock(file.fd, 2 | 4) !== 0) {
			const errno = read.i32("__error" in native.symbols ? native.symbols.__error() : native.symbols.__errno_location());
			if (errno === 4) continue; // EINTR on both platforms.
			if (errno !== (process.platform === "darwin" ? 35 : 11)) throw new Error(`maintenance flock failed: errno ${errno}`);
			await release();
			return undefined;
		}
		return release; // Closing the descriptor releases the OS lock, including after a crash.
	} catch (error) { await release(); throw error; }
}

// Go slog's text handler quotes string values when they contain whitespace.
function field(line: string, name: string): string {
	const value = line.match(new RegExp(`(?:^| )${name}=("(?:[^"\\\\]|\\\\.)*"|[^ ]+)`))?.[1];
	return value?.startsWith('"') ? JSON.parse(value) : value ?? "";
}

async function placeholderChanges(cwd: string, env: NodeJS.ProcessEnv) {
	const status = await run(cwd, env, ["git", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--", ...roots]);
	if (status.status) throw new Error(status.stderr);
	return status.stdout.split("\0").filter(Boolean).map(row => ({ status: row.slice(0, 2), path: row.slice(3) }))
		.filter(row => /^\.[^/]+\/skills\/[^/]+\/(SKILL\.md|\.skills-mgr-placeholder)$/.test(row.path));
}

async function commitBaseInstructions(cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
	const owner = ".codex/base-instructions";
	const git = async (...args: string[]) => {
		const result = await run(cwd, env, ["git", ...args]);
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
	for (const path of added) await writeFile(join(cwd, path), desired.get(path)!, { flag: "wx" });
	for (const [path, body] of updated) await writeFile(join(cwd, path), body);
	for (const path of removed) await unlink(join(cwd, path));
	if (added.length) await git("add", "--intent-to-add", "--", ...added);
	await git("commit", "--only", "-m", "chore(codex): refresh base instruction snapshots", "--", ...paths);
	console.log(`Committed ${paths.length} base instruction snapshot change(s).`);
}

// Reads HEAD blobs in one `git cat-file --batch`; absent or non-blob entries are omitted.
async function headBlobs(cwd: string, env: NodeJS.ProcessEnv, paths: string[]): Promise<Map<string, string>> {
	const blobs = new Map<string, string>();
	const queries = paths.filter(path => !path.includes("\n")); // The batch protocol is line-based.
	if (!queries.length) return blobs;
	const result = await run(cwd, env, ["git", "cat-file", "--batch"], { stdin: queries.map(path => `HEAD:${path}\n`).join(""), bytes: true });
	if (result.status) return blobs; // Like an unreadable HEAD: no committed marker.
	let offset = 0;
	for (const path of queries) {
		const end = result.stdout.indexOf("\n", offset);
		if (end < 0) break;
		const header = result.stdout.slice(offset, end).match(/^[0-9a-f]+ (\S+) (\d+)$/);
		offset = end + 1;
		if (!header) continue; // "<object> missing" or "ambiguous" carries no content.
		const size = Number(header[2]);
		if (header[1] === "blob") blobs.set(path, result.stdout.slice(offset, offset + size));
		offset += size + 1;
	}
	return blobs;
}

async function commitPlaceholders(cwd: string, env: NodeJS.ProcessEnv, names: Set<string>, protectedDirectories: Set<string>): Promise<void> {
	const git = (...args: string[]) => run(cwd, env, ["git", ...args]);
	const canonical = "skills-mgr remote placeholder\n";
	const rows = await placeholderChanges(cwd, env);
	const candidates = rows.filter(row => {
		const directory = dirname(row.path);
		if (!names.has(directory.split("/").at(-1)!) || protectedDirectories.has(directory)) return false;
		// Preserve deliberately staged placeholder edits, including the paired marker.
		return !rows.some(other => dirname(other.path) === directory && ![" ", "?"].includes(other.status[0]));
	});
	const markers = new Map<string, string>();
	for (const row of candidates) {
		const marker = `${dirname(row.path)}/.skills-mgr-placeholder`;
		if (!markers.has(marker)) markers.set(marker, await readOptional(join(cwd, marker)));
	}
	// The committed marker decides only when the working-tree marker is empty or gone.
	const committed = await headBlobs(cwd, env, [...markers].filter(([, current]) => !current).map(([marker]) => marker));
	const selected: typeof rows = [];
	for (const row of candidates) {
		const marker = `${dirname(row.path)}/.skills-mgr-placeholder`;
		const current = markers.get(marker)!;
		if (current ? current !== canonical : committed.get(marker) !== canonical) continue;
		if (row.path.endsWith("/SKILL.md")) {
			const body = await readOptional(join(cwd, row.path));
			const parts = body.split(/^---\r?$/m);
			if (body && (parts.length !== 3 || parts[0] || parts[2].trim())) continue;
		}
		selected.push(row);
	}
	if (!selected.length) return;
	const added = selected.filter(row => row.status === "??").map(row => row.path);
	if (added.length) {
		const result = await git("add", "--intent-to-add", "--", ...added);
		if (result.status) throw new Error(result.stderr);
	}
	const result = await git("commit", "--only", "-m", "chore(skills): refresh remote placeholders", "--", ...selected.map(row => row.path));
	if (result.status) throw new Error(result.stderr || result.stdout);
	console.log(`Committed ${selected.length} remote placeholder file(s).`);
}

async function updateOpenaiDocs(cwd: string, env: NodeJS.ProcessEnv): Promise<boolean> {
	const owner = ".skills-mgr/skills/openai-docs";
	const marker = `${owner}/.upstream-tree`;
	if (!await Bun.file(join(cwd, owner, "SKILL.md")).exists()) return false;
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
	return true;
}

async function updateScriptc(cwd: string, env: NodeJS.ProcessEnv): Promise<boolean> {
	const name = "scriptc-compiler";
	const owner = `.skills-mgr/skills/${name}`;
	const tool = "npm:scriptc";
	const config = ".config/mise/config.toml";
	const lock = ".config/mise/mise.lock";
	const references = ["references/cli.md", "references/ffi.md", "references/limitations.md"];
	const owned = ["setup.json", config, lock, owner];
	if (!await Bun.file(join(cwd, owner, "SKILL.md")).exists()) return false;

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
	const installed = await run(cwd, env, ["mise", "exec", "--", "scriptc", "--version"]);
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
	return true;
}

async function updateHerdrCore(cwd: string, env: NodeJS.ProcessEnv): Promise<boolean> {
	const owner = ".skills-mgr/skills/hc";
	const skill = `${owner}/SKILL.md`;
	if (!await Bun.file(join(cwd, skill)).exists()) return false;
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
	if (Bun.semver.order(target, previous) <= 0) return false;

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
	return true;
}

async function reviewPlane(cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
	const skill = ".skills-mgr/skills/plane/SKILL.md";
	const owned = [skill, ".local/lib/plane", ".config/herdr-app/mods/plane"];
	if (!await Bun.file(join(cwd, skill)).exists()) return;
	const baseline = (body: string) => body.match(/^Release compatibility reviewed through Plane (v\d+\.\d+\.\d+)\.$/m)?.[1];
	const committedSkill = await run(cwd, env, ["git", "show", `HEAD:${skill}`]);
	if (committedSkill.status) throw new Error(`Cannot read committed Plane skill: ${committedSkill.stderr}`);
	const previous = baseline(committedSkill.stdout);
	if (!previous) throw new Error("Missing Plane compatibility baseline.");

	const release = await run(cwd, env, ["gh", "api", "repos/makeplane/plane/releases/latest", "--jq", ".tag_name"]);
	if (release.status) throw new Error(`Plane release lookup failed: ${release.stderr || release.stdout}`);
	const target = release.stdout.trim();
	if (!/^v\d+\.\d+\.\d+$/.test(target)) throw new Error("Plane latest did not resolve to a stable release.");
	if (Bun.semver.order(target.slice(1), previous.slice(1)) <= 0) return;

	const dirty = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all", "--", ...owned]);
	if (dirty.status) throw new Error(dirty.stderr);
	if (dirty.stdout) throw new Error("Plane helper, skill or mod has local changes; preserving them.");
	const result = await dispatchAgent(cwd, env, `Plane compatibility review (${previous} -> ${target})`,
		`${planeReviewPrompt}\nPreviously reviewed Plane release: ${previous}\nTarget Plane release: ${target}\n`);
	if (result.status || !result.completed) {
		throw new Error(`Plane compatibility review failed (exit ${result.status}, completed=${result.completed}). ${result.stderr}`);
	}
	const committed = await run(cwd, env, ["git", "show", `HEAD:${skill}`]);
	const pending = await run(cwd, env, ["git", "status", "--porcelain=v1", "--untracked-files=all", "--", ...owned]);
	if (committed.status || baseline(committed.stdout) !== target || pending.status || pending.stdout) {
		throw new Error(`Plane compatibility review did not commit the completed review for ${target}.`);
	}
	const checked = await run(cwd, env, ["skills-mgr", "check", "plane"]);
	if (checked.status) throw new Error(`Plane skill resource check failed: ${checked.stderr || checked.stdout}`);
	console.log(`Plane compatibility review for ${target} committed and checked.`);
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
	const snapshots = new Map<string, string | null>();
	const restore = async () => {
		const protectedDirectories = new Set<string>();
		for (const [path, original] of snapshots) {
			const absolute = join(cwd, path);
			const current = await Bun.file(absolute).exists() ? await readFile(absolute, "utf8") : null;
			if (current === original) continue;
			protectedDirectories.add(dirname(path));
			if (original === null) await unlink(absolute);
			else { await mkdir(dirname(absolute), { recursive: true }); await writeFile(absolute, original); }
		}
		return protectedDirectories;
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
		let failed = false;
		try { await commitBaseInstructions(cwd, env); } catch (error) {
			failed = true;
			console.error(`Base instruction refresh unresolved: ${(error as Error).message}`);
		}
		for (const { path } of await placeholderChanges(cwd, env)) {
			const absolute = join(cwd, path);
			snapshots.set(path, await Bun.file(absolute).exists() ? await readFile(absolute, "utf8") : null);
		}
		const registry = JSON.parse(await readFile(join(cwd, ".skills-mgr/.skills-mgr.json"), "utf8"));
		const names = Object.entries(registry.skills).filter(([, selection]) => (selection as { remote?: unknown }).remote).map(([name]) => name);
		let managedReady = false;
		try { managedReady = await updateOpenaiDocs(cwd, env); } catch (error) {
			failed = true;
			console.error(`Managed upstream update unresolved: ${(error as Error).message}`);
		}
		let scriptcReady = false;
		try { scriptcReady = await updateScriptc(cwd, env); } catch (error) {
			failed = true;
			console.error(`scriptc maintenance unresolved: ${(error as Error).message}`);
		}
		let hcReady = false;
		try { hcReady = await updateHerdrCore(cwd, env); } catch (error) {
			failed = true;
			console.error(`herdr-core maintenance unresolved: ${(error as Error).message}`);
		}
		try { await reviewPlane(cwd, env); } catch (error) {
			failed = true;
			console.error(`Plane maintenance unresolved: ${(error as Error).message}`);
		}
		console.log("Refreshing remote skills (skills-mgr owns cache expiry).");
		const started = Date.now();
		const refresh = await run(cwd, env, ["skills-mgr", "refresh-runner"]);
		if (refresh.status) throw new Error(refresh.stderr);
		const failures = new Map<string, string>();
		for (const line of (await readOptional(join(cache, "refresh.log"))).split("\n")) {
			const timestamp = Date.parse(field(line, "time"));
			if (!Number.isFinite(timestamp) || timestamp < started || !line.includes('msg="remote skill update failed"')) continue;
			const error = field(line, "err");
			const name = field(line, "name");
			if (!names.includes(name)) continue;
			if (name && disappeared.test(error)) failures.set(name, error);
			else if (name) console.error(`Remote refresh unresolved for ${name}: ${error}`);
		}
		const sync = await run(cwd, env, ["skills-mgr", "sync"]);
		if (sync.status) {
			console.error(sync.stderr);
			const name = sync.stderr.match(/sync remote skill "([^"]+)":/)?.[1];
			if (name && disappeared.test(sync.stderr)) failures.set(name, sync.stderr);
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
				failed = true;
				console.error(`Repair failed for ${name} (exit ${result.status}, completed=${result.completed}). ${result.stderr}`);
			} else if (await inspectPatch(name)) {
				failed = true;
				console.error(`Repair left a stale patch for ${name}.`);
			} else console.log(`Repair agent completed for ${name}.`);
		}
		const finalSync = failures.size ? await run(cwd, env, ["skills-mgr", "sync"]) : sync;
		const protectedDirectories = await restore();
		if (protectedDirectories.size) console.log(`Preserved manual edits in ${protectedDirectories.size} placeholder directory(s); those updates remain uncommitted.`);
		if (!finalSync.status) {
			const updated = JSON.parse(await readFile(join(cwd, ".skills-mgr/.skills-mgr.json"), "utf8"));
			const updatedNames = Object.entries(updated.skills).filter(([, selection]) => (selection as { remote?: unknown }).remote).map(([name]) => name);
			const managedNames = [
				...(managedReady ? ["openai-docs"] : []),
				...(scriptcReady ? ["scriptc-compiler"] : []),
				...(hcReady ? ["hc"] : []),
			];
			await commitPlaceholders(cwd, env, new Set([...names, ...updatedNames, ...managedNames]), protectedDirectories);
		}
		if (failed || finalSync.status) throw new Error(finalSync.stderr || "Agent tools maintenance remains unresolved; see diagnostics above.");
		console.log("Agent tools maintenance complete.");
	} finally {
		try { await restore(); } finally { await release(); }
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
