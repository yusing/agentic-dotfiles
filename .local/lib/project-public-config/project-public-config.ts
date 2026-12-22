#!/usr/bin/env bun

import { randomUUIDv7 } from "bun";
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readlink,
	rename,
	rm,
	rmdir,
	symlink,
	unlink,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const VERSION = "1.4.9";

type TreeEntry = {
	mode: string;
	oid: string;
	path: string;
};

type ProjectedEntry =
	| { kind: "file"; content: Buffer; executable: boolean }
	| { kind: "symlink"; target: string };

type OutputRecord = {
	path: string;
	kind: "file" | "symlink";
	sha256?: string;
	target?: string;
	executable?: boolean;
};

type OutputManifest = {
	schemaVersion: 1;
	sourceCommit: string;
	outputs: OutputRecord[];
};

type Options = {
	destination?: string;
	check: boolean;
	fingerprint: boolean;
	staged: boolean;
	newMissingOnly: boolean;
	revision: string;
	source: string;
};

const COMMAND_PATH = ".local/lib/project-public-config/project-public-config.ts";
const HERDR_APP_PATH = ".config/herdr-app";
const OUTPUT_MANIFEST_PATH = ".public-config-projection.json";
const TEXT_EXTENSIONS = new Set([
	".conf",
	".fish",
	".json",
	".jsonc",
	".md",
	".micro",
	".patch",
	".py",
	".service",
	".sh",
	".swift",
	".toml",
	".ts",
	".yaml",
	".yml",
	".zsh",
]);
const TEXT_PATHS_WITHOUT_STANDARD_EXTENSIONS = new Set([
	"LICENSE",
	".bash_profile",
	".bashrc",
	".gitattributes",
	".gitconfig",
	".gitignore",
	".gitignore_global",
	".githooks/post-merge",
	".tmux.conf",
	".yabairc",
	".zshenv",
	".zprofile",
	".zshrc",
	".config/ghostty/config",
	".config/skhd/skhdrc",
	".config/wezterm/wezterm.lua",
]);

const EXACT_PATHS = new Set([
	"setup.sh",
	"setup.json",
	"setup.changelog.md",
	"LICENSE",
	"README.md",
	".agents/memories/dotfiles/README.md",
	".agents/memories/dotfiles/instructions.md",
	".agents/memories/dotfiles/agent-ports.md",
	".agents/memories/dotfiles/hooks.md",
	".agents/memories/dotfiles/helpers.md",
	".agents/memories/dotfiles/codex-lifecycle.md",
	".agents/memories/dotfiles/shell.md",
	".bash_profile",
	".bashrc",
	".bunfig.toml",
	".cargo/config.toml",
	".gitattributes",
	".gitconfig",
	".githooks/post-merge",
	".githooks/post-merge.changelog.md",
	".gitignore",
	".gitignore_global",
	".golangci.yml",
	".skills-mgr/.skills-mgr.json",
	".tmux.conf",
	".yabairc",
	".zsh/fish-mirror.zsh",
	".zshenv",
	".zprofile",
	".zshrc",
	".claude/CLAUDE.md",
	".claude/instructions/INSTRUCTION-AUTHORING.md",
	".claude/instructions/MODEL-ROUTING.md",
	".claude/instructions/DELEGATION.md",
	".claude/instructions/SUBAGENT.md",
	".claude/settings.json",
	".codex/AGENTS.md",
	".codex/DELEGATION.md",
	".codex/GPT-GUARDRAILS.md",
	".codex/INSTRUCTION-AUTHORING.md",
	".codex/MODEL-ROUTING.md",
	".codex/SUBAGENT.md",
	".agents/instructions/MAIN.md",
	".agents/instructions/TASK-FILE.md",
	".agents/memories/CORE.md",
	".agents/memories/INDEX.md",
	".agents/memories/workflows/FRONTEND.md",
	".agents/memories/workflows/GITHUB.md",
	".agents/memories/workflows/IMPLEMENTATION.md",
	".agents/memories/workflows/KAGAMI.md",
	".agents/memories/workflows/KANTEI.md",
	".agents/memories/workflows/TESTING.md",
	".agents/memories/workflows/XERJ.md",
	".agents/memories/workflows/SANDBOX.md",
	".codex/config.toml",
	".codex/hooks.json",
	".codex/hooks/capture_result_gate.ts",
	".codex/hooks/capture_result_gate.changelog.md",
	".codex/hooks/check_project.ts",
	".codex/hooks/check_project.changelog.md",
	".codex/hooks/go_quality.ts",
	".codex/hooks/go_quality.changelog.md",
	".codex/hooks/kagami_gate.ts",
	".codex/hooks/kagami_gate.changelog.md",
	".codex/hooks/ledger_stop_gate.ts",
	".codex/hooks/ledger_stop_gate.changelog.md",
	".codex/hooks/session_start_context.ts",
	".codex/hooks/session_start_context.changelog.md",
	".codex/hooks/skills_mgr_inventory.ts",
	".codex/hooks/skills_mgr_inventory.changelog.md",
	".codex/hooks/subagent_exec_guard.ts",
	".codex/hooks/subagent_exec_guard.changelog.md",
	".codex/hooks/xerj_index.ts",
	".codex/hooks/xerj_index.changelog.md",
	".codex/hooks/lib/hook_response.ts",
	".codex/hooks/lib/hook_response.changelog.md",
	".codex/hooks/lib/hook_runtime.ts",
	".codex/hooks/lib/hook_runtime.changelog.md",
	".codex/hooks/lib/flock.ffi.json",
	".codex/hooks/lib/locked_state.ts",
	".codex/hooks/lib/locked_state.changelog.md",
	".codex/hooks/lib/session_scope.ts",
	".codex/hooks/lib/session_scope.changelog.md",
	".codex/hooks/lib/shell_command.ts",
	".codex/hooks/lib/shell_command.changelog.md",
	".config/atuin/config.toml",
	".config/ccstatusline/settings.json",
	// ".config/fish/completions/bun.fish", // bun installed
	".config/fish/completions/claude.fish",
	".config/fish/completions/codex.fish",
	".config/fish/completions/gh.fish",
	".config/fish/completions/git-agent.fish",
	".config/fish/completions/golangci-lint.fish",
	".config/fish/completions/nvm.fish",
	".config/fish/completions/shadowtree.fish",
	".config/fish/completions/skills-mgr.fish",
	".config/fish/conf.d/gen_commit_msg.fish",
	".config/fish/conf.d/gen_release_note.fish",
	".config/fish/conf.d/nvm.fish",
	".config/fish/config.fish",
	".config/fish/functions/_gen_normalize_prompt.fish",
	".config/fish/functions/gen_commit_msg.fish",
	".config/fish/functions/gen_release_note.fish",
	".config/oh-my-posh/catppuccin_macchiato.omp.json",
	".config/gh/config.yml",
	".config/ghostty/config",
	".config/gopls/config.json",
	".config/wezterm/wezterm.lua",
	".config/lazygit/config.yml",
	".config/micro/bindings.json",
	".config/micro/settings.json",
	".config/mise/config.toml",
	".config/mise/mise.lock",
	".config/skhd/move-window.sh",
	".config/systemd/user/cargo-cas-gc.service",
	".config/systemd/user/cargo-cas-gc.timer",
	".config/skhd/skhdrc",
	".config/zed/keymap.json",
	".config/zed/settings.json",
	".config/zed/snippets/go.json",
	".gemini/AGENTS.md",
	".gemini/DELEGATION.md",
	".gemini/SUBAGENT.md",
	".gemini/antigravity-cli/settings.json",
	".gemini/config/hooks.json",
	".local/bin/cargo",
	".local/bin/cargo.changelog.md",
	".local/lib/cargo-cas-restore/Cargo.toml",
	".local/lib/cargo-cas-restore/CHANGELOG.md",
	".local/lib/cargo-cas-restore/README.md",
	".local/lib/cargo-cas-restore/src/depinfo.rs",
	".local/lib/cargo-cas-restore/src/fs_ops.rs",
	".local/lib/cargo-cas-restore/src/gc.rs",
	".local/lib/cargo-cas-restore/src/launch.rs",
	".local/lib/cargo-cas-restore/src/main.rs",
	".local/lib/cargo-cas-restore/src/manifest.rs",
	".local/lib/cargo-cas-restore/src/sha256.rs",
	".local/lib/cargo-cas-restore/src/stats.rs",
	".local/lib/cargo-cas-restore/src/wrapper.rs",
	".local/lib/cargo-cas-restore/tests/integration.rs",
	".local/bin/check_project",
	".local/bin/check_project.changelog.md",
	".local/bin/claude-wrapper",
	".local/bin/claude-wrapper.changelog.md",
	".local/bin/svn-merge",
	".local/bin/svn-merge.changelog.md",
	".local/lib/agent-work/agent-work-watch.ts",
	".local/lib/agent-work/contract.ts",
	".local/lib/agent-work/CHANGELOG.md",
	".local/lib/herdr-ai-usage/herdr-ai-usage.ts",
	".local/lib/herdr-ai-usage/CHANGELOG.md",
	".local/lib/plane/bun.lock",
	".local/lib/plane/content.ts",
	".local/lib/plane/network.ts",
	".local/lib/plane/package.json",
	".local/lib/plane/patches/@mixmark-io%2Fdomino@2.2.0.patch",
	".local/lib/plane/work-items.ts",
	".local/lib/compile-agent-tools/compile-agent-tools.ts",
	".local/lib/compile-agent-tools/CHANGELOG.md",
	".local/lib/cleanup-safety.ts",
	".local/lib/tmp-clean/tmp_clean.ts",
	".local/lib/tmp-clean/CHANGELOG.md",
	".local/lib/disk-clean/apple-container.ts",
	".local/lib/disk-clean/cargo-worktree.ts",
	".local/lib/disk-clean/disk-clean.ts",
	".local/lib/disk-clean/docker-cache.ts",
	".local/lib/disk-clean/rust-cache.ts",
	".local/lib/disk-clean/go-cache.ts",
	".local/lib/disk-clean/scratch-cache.ts",
	".local/lib/disk-clean/CHANGELOG.md",
	".local/lib/disk-clean/README.md",
	".local/lib/agent-tools-maintenance/agent-tools-maintenance.ts",
	".local/lib/agent-tools-maintenance/repair-prompt.ts",
	".local/lib/agent-tools-maintenance/CHANGELOG.md",
	".local/lib/scc-prod/scc-prod.ts",
	".local/lib/scc-prod/git-diffstat.ts",
	".local/lib/scc-prod/CHANGELOG.md",
	".local/lib/gh-pr-watch/gh-pr-watch.ts",
	".local/lib/gh-pr-watch/CHANGELOG.md",
	".local/lib/update-oh-my-posh-theme/update-oh-my-posh-theme.ts",
	".local/lib/update-oh-my-posh-theme/CHANGELOG.md",
	".local/bin/compile-agent-tools",
	".local/bin/compile-agent-tools.changelog.md",
	".local/lib/rewrite-home-paths/git-home-filter.ts",
	".local/lib/rewrite-home-paths/rewrite-home-paths.ts",
	".local/lib/rewrite-home-paths/package.json",
	".local/lib/rewrite-home-paths/bun.lock",
	".local/lib/rewrite-home-paths/CHANGELOG.md",
	".local/lib/sync-agent-ports/sync-agent-ports.ts",
	".local/lib/sync-agent-ports/package.json",
	".local/lib/sync-agent-ports/bun.lock",
	".local/lib/sync-agent-ports/CHANGELOG.md",
	".local/lib/project-public-config/CHANGELOG.md",
	COMMAND_PATH,
]);

const PROJECTED_SKILL_NAMES = [
	"authoring-skill",
	"codebase-review",
	"commit",
	"context7-docs",
	"council",
	"deslop",
	"find-skills",
	"go-json-v2",
	"go-microoptimizations",
	"golang-best-practices",
	"hc",
	"human-flavoured-writing",
	"instruction-audit",
	"juststore-rendering-optimizer",
	"postgres-17-18-features",
	"repo-init",
	"rust-reliability",
	"scriptc-compiler",
	"shadcn",
	"shadowtree",
	"supabase-postgres-best-practices",
	"teardown",
	"using-pjdoc",
	"workflow-optimize",
	"writing-readme",
	"zoom-out",
];

const TREE_PREFIXES = [
	".claude/agents",
	".codex/agents",
	HERDR_APP_PATH,
	".config/kilo/agent",
	".config/mise/locks",
	".codex/skills/dump-last-response",
	".codex/skills/session-usage",
	".config/micro/colorschemes",
	".gemini/config/agents",
	".skills-mgr/skills/.remote-patches",
	...PROJECTED_SKILL_NAMES.map(name => `.skills-mgr/skills/${name}`),
];

const SKILL_NAMES = new Set(PROJECTED_SKILL_NAMES);

const EXCLUDED_PATH_PARTS = new Set([
	"__pycache__",
	"eval",
	"evals",
	"fixtures",
	"snapshot",
	"snapshots",
	"test",
	"testdata",
	"tests",
]);

// Tailnet addresses (100.64.0.0/10) can identify private hosts. Replace them
// with the one placeholder in that range allowed in published configuration.
const TAILNET_PLACEHOLDER = "100.64.0.1";
const TAILNET_ADDRESS = /(?<![\d.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?!\d|\.\d)/g;
const HOME_PATH = /(?<![A-Za-z0-9._~\/-])(?:\/home(?!\/linuxbrew(?=\/|[^\w.-]|$))|\/Users)\/[A-Za-z0-9._-]+/g;

const PRIVATE_LINE_TOKENS = [
	"APPRISE_URL",
	"GOPROXY",
	"NODE_EXTRA_CA_CERTS",
	"OPENAI_EMBEDDING_",
	"inshellisense",
	"install_my_ca",
	"masterpassword",
	".pve",
];

const PUBLIC_PROJECT_GUIDANCE = `--- project-doc ---

# Repository guidance

## Scope

This is a generated, public, read-only projection of authored agent and shell configuration.
The private source repository owns changes. The projection helper overwrites generated paths,
so do not treat edits made only in this repository as authoritative.

## Subsystem maps

- \`instructions-and-ports.md\`: static prompts, skills, native Codex roles, and Claude/Kilo ports.
- \`hooks-and-helpers.md\`: hook registration, event coverage, hook owners, and helper/hook implementations.
- \`codex-lifecycle.md\`: Codex startup, subagent, tool-use, and compaction lifecycle.
- \`shell.md\`: Bash, Zsh, and Fish configuration.
`;

function usage(): never {
	console.error("usage: project-public-config [--source <repo>] [--revision <commit>] <destination> | --check [--staged [--new-missing-only]] [--source <repo>] | --fingerprint [--source <repo>] [--revision <commit>]");
	process.exit(2);
}

function parseArgs(argv: string[]): Options {
	let source = process.cwd();
	let revision = "HEAD";
	let destination: string | undefined;
	let check = false;
	let fingerprint = false;
	let staged = false;
	let newMissingOnly = false;

	for (let index = 0; index < argv.length; index++) {
		const argument = argv[index];
		if (argument === "--check") { check = true; continue; }
		if (argument === "--fingerprint") { fingerprint = true; continue; }
		if (argument === "--staged") { staged = true; continue; }
		if (argument === "--new-missing-only") { newMissingOnly = true; continue; }
		if (argument === "--source" || argument === "--revision") {
			const value = argv[++index];
			if (!value) usage();
			if (argument === "--source") source = value;
			else revision = value;
			continue;
		}
		if (argument === "--help" || argument === "-h") usage();
		if (argument.startsWith("-") || destination) usage();
		destination = argument;
	}

	if (Number(!!destination) + Number(check) + Number(fingerprint) !== 1
		|| (newMissingOnly && !staged) || (staged && (!check || revision !== "HEAD"))) usage();
	return {
		destination: destination ? resolve(destination) : undefined,
		check,
		fingerprint,
		staged,
		newMissingOnly,
		revision,
		source: resolve(source),
	};
}

function git(source: string, args: string[]): Buffer {
	const result = Bun.spawnSync({
		cmd: ["git", "-C", source, ...args],
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.exitCode !== 0) {
		const detail = result.stderr.toString("utf8").trim();
		throw new Error(detail || `git ${args[0]} exited ${result.exitCode}`);
	}
	return Buffer.from(result.stdout);
}

// One `cat-file --batch` process reads every blob; a process per blob dominated runtime.
function readBlobs(source: string, oids: string[]): Map<string, Buffer> {
	const unique = [...new Set(oids)];
	const blobs = new Map<string, Buffer>();
	if (!unique.length) return blobs;
	const result = Bun.spawnSync({
		cmd: ["git", "-C", source, "cat-file", "--batch"],
		stdin: Buffer.from(`${unique.join("\n")}\n`),
		maxBuffer: 1024 * 1024 * 1024,
	});
	if (result.exitCode !== 0) {
		const detail = result.stderr.toString("utf8").trim();
		throw new Error(detail || `git cat-file exited ${result.exitCode}`);
	}
	const output = Buffer.from(result.stdout);
	let offset = 0;
	for (const oid of unique) {
		const newline = output.indexOf(10, offset);
		if (newline < 0) throw new Error(`truncated git cat-file output for ${oid}`);
		const header = output.subarray(offset, newline).toString("utf8");
		const [name, type, size] = header.split(" ");
		if (name !== oid || type !== "blob" || size === undefined) throw new Error(`cannot read git blob ${oid}: ${header}`);
		const start = newline + 1;
		const end = start + Number(size);
		if (end > output.length) throw new Error(`truncated git cat-file output for ${oid}`);
		blobs.set(oid, output.subarray(start, end));
		offset = end + 1;
	}
	return blobs;
}

function listTree(source: string, commit: string, staged = false): TreeEntry[] {
	if (staged) {
		return git(source, ["ls-files", "--stage", "-z"]).toString("utf8").split("\0").filter(Boolean).map(record => {
			const separator = record.indexOf("\t");
			const [mode, oid, stage] = record.slice(0, separator).split(" ");
			if (separator < 0 || stage !== "0") throw new Error("cannot check projection with unmerged index entries");
			return { mode, oid, path: record.slice(separator + 1) };
		});
	}
	const paths = [...EXACT_PATHS, ...TREE_PREFIXES].sort();
	const raw = git(source, ["ls-tree", "-rz", "--full-tree", commit, "--", ...paths]);
	return raw
		.toString("utf8")
		.split("\0")
		.filter(Boolean)
		.map(record => {
			const separator = record.indexOf("\t");
			if (separator < 0) throw new Error(`invalid git tree record: ${record}`);
			const [mode, type, oid] = record.slice(0, separator).split(" ");
			if (type !== "blob" || !mode || !oid) throw new Error(`unsupported git tree record: ${record}`);
			return { mode, oid, path: record.slice(separator + 1) };
		});
}

function isIncludedPath(path: string): boolean {
	if (EXACT_PATHS.has(path)) return true;
	return TREE_PREFIXES.some(prefix => path.startsWith(`${prefix}/`));
}

function isExcludedPath(path: string): boolean {
	if (path.startsWith(`${HERDR_APP_PATH}/`)) return false;
	const parts = path.toLowerCase().split("/");
	return parts.some(part => EXCLUDED_PATH_PARTS.has(part));
}

function assertRelativePath(path: string): void {
	if (!path || isAbsolute(path) || path.split("/").some(part => part === "" || part === "." || part === "..")) {
		throw new Error(`unsafe projection path: ${path}`);
	}
}

function objectValue(value: unknown, label: string): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
	return value as Record<string, unknown>;
}

function encodeJson(value: unknown): string {
	return `${JSON.stringify(value, null, 2)}\n`;
}

function removeGeneratedHooks(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(removeGeneratedHooks);
	if (!value || typeof value !== "object") return value;

	const input = value as Record<string, unknown>;
	const output: Record<string, unknown> = {};
	for (const [key, child] of Object.entries(input)) {
		if (key === "hooks" && Array.isArray(child)) {
			const hooks = child.filter(hook => {
				if (!hook || typeof hook !== "object" || Array.isArray(hook)) return true;
				return !String((hook as Record<string, unknown>).command ?? "").includes("herdr-agent-state.sh");
			});
			if (hooks.length) output[key] = hooks.map(removeGeneratedHooks);
			continue;
		}
		output[key] = removeGeneratedHooks(child);
	}
	return output;
}

function projectClaudeSettings(text: string): string {
	const source = objectValue(JSON.parse(text), ".claude/settings.json");
	const output: Record<string, unknown> = {};
	for (const key of ["$schema", "model", "statusLine", "enabledPlugins", "effortLevel", "skipDangerousModePermissionPrompt", "theme"]) {
		if (source[key] !== undefined) output[key] = source[key];
	}

	const environment = objectValue(source.env ?? {}, ".claude/settings.json env");
	output.env = Object.fromEntries(
		Object.entries(environment).filter(([key]) => ["API_TIMEOUT_MS", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"].includes(key)),
	);

	const permissions = objectValue(source.permissions ?? {}, ".claude/settings.json permissions");
	const allow = Array.isArray(permissions.allow)
		? permissions.allow.filter(item => typeof item === "string" && !PRIVATE_LINE_TOKENS.some(token => item.includes(token)))
		: [];
	output.permissions = { allow };

	const overrides = objectValue(source.skillOverrides ?? {}, ".claude/settings.json skillOverrides");
	output.skillOverrides = Object.fromEntries(Object.entries(overrides).filter(([name]) => SKILL_NAMES.has(name)));
	if (source.hooks !== undefined) output.hooks = removeGeneratedHooks(source.hooks);
	return encodeJson(output);
}

function projectZedSettings(text: string): string {
	const source = objectValue(Bun.JSONC.parse(text), ".config/zed/settings.json");
	for (const key of ["language_models", "ssh_connections", "edit_predictions", "proxy", "server_url"]) delete source[key];

	const agent = objectValue(source.agent ?? {}, "Zed agent settings");
	delete agent.favorite_models;
	source.agent = agent;

	const servers = objectValue(source.agent_servers ?? {}, "Zed agent servers");
	source.agent_servers = Object.fromEntries(
		Object.entries(servers).filter(([name]) => ["claude-acp", "codex-acp"].includes(name)),
	);

	const lsp = objectValue(source.lsp ?? {}, "Zed LSP settings");
	delete lsp["shadowtree-lsp"];
	source.lsp = lsp;
	return encodeJson(source);
}

function tomlKeyPath(raw: string): string {
	const keys: string[] = [];
	for (const match of raw.matchAll(/"(?:\\.|[^"\\])*"|[A-Za-z0-9_-]+/g)) {
		keys.push(match[0].startsWith("\"") ? (JSON.parse(match[0]) as string) : match[0]);
	}
	return keys.join(".");
}

function projectToml(
	text: string,
	topLevelKeys: Set<string>,
	allowedSections: (section: string) => boolean,
): string {
	Bun.TOML.parse(text);
	const output: string[] = [];
	let keepSection = false;
	for (const line of text.split(/\r?\n/)) {
		const header = line.match(/^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/);
		if (header) {
			keepSection = allowedSections(tomlKeyPath(header[1]));
			if (keepSection) output.push(line);
			continue;
		}
		if (keepSection) {
			output.push(line);
			continue;
		}
		const assignment = line.match(/^\s*((?:"(?:\\.|[^"\\])*"|[A-Za-z0-9_-]+))\s*=/);
		if (assignment && topLevelKeys.has(tomlKeyPath(assignment[1]))) output.push(line);
	}
	const projected = `${output.join("\n").trim()}\n`;
	Bun.TOML.parse(projected);
	return projected;
}

function projectCodexConfig(text: string): string {
	const topLevel = new Set([
		"approval_policy",
		"approvals_reviewer",
		"disable_response_storage",
		"hide_agent_reasoning",
		"model",
		"model_auto_compact_token_limit",
		"model_context_window",
		"model_reasoning_effort",
		"model_reasoning_summary",
		"model_verbosity",
		"network_access",
		"personality",
		"plan_mode_reasoning_effort",
		"sandbox_mode",
		"service_tier",
		"supports_websockets",
		"tool_output_token_limit",
	]);
	const sections = new Set([
		"analytics",
		"features",
		"features.multi_agent_v2",
		"feedback",
		"mcp_servers.openaiDeveloperDocs",
		"mcp_servers.xerj",
		"memories",
		"notice",
		"notice.model_migrations",
		"skills",
		"tui",
	]);
	return projectToml(text, topLevel, section => sections.has(section) || section.startsWith("tui.presets."));
}

function fishCodeOutsideQuotes(line: string, initialQuote: "'" | '"' | undefined): { code: string; quote: "'" | '"' | undefined } {
	let code = "";
	let quote = initialQuote;
	for (let index = 0; index < line.length; index++) {
		const character = line[index];
		if (quote) {
			if (character === "\\") {
				index++;
				continue;
			}
			if (character === quote) quote = undefined;
			continue;
		}
		if (character === "#") break;
		if (character === "'" || character === '"') {
			quote = character;
			code += " ";
			continue;
		}
		code += character;
	}
	return { code, quote };
}

function removeFishBlocks(text: string): string {
	const lines = text.split(/\r?\n/);
	const output: string[] = [];
	let depth = 0;
	let quote: "'" | '"' | undefined;
	for (const line of lines) {
		const privateIf = /^\s*if\b/.test(line) && PRIVATE_LINE_TOKENS.some(token => line.toLowerCase().includes(token.toLowerCase()));
		if (depth === 0 && (/^\s*function\s+install_my_ca\b/.test(line) || privateIf)) {
			depth = 1;
			quote = undefined;
			continue;
		}
		if (depth > 0) {
			const visible = fishCodeOutsideQuotes(line, quote);
			quote = visible.quote;
			if (/^\s*(begin|for|function|if|switch|while)\b/.test(visible.code)) depth++;
			depth += (visible.code.match(/;\s*(?:and|or)\s+begin\b/g) ?? []).length;
			if (/^\s*end\b/.test(visible.code)) depth--;
			continue;
		}
		output.push(line);
	}
	if (depth !== 0 || quote) throw new Error("unbalanced filtered Fish block");
	return output.join("\n");
}

function removeBraceFunction(text: string, names: Set<string>): string {
	const lines = text.split(/\r?\n/);
	const output: string[] = [];
	let depth = 0;
	for (const line of lines) {
		const start = depth === 0 ? line.match(/^\s*([A-Za-z0-9_-]+)\(\)\s*\{/) : undefined;
		if (start && names.has(start[1])) depth = 1;
		if (depth > 0) {
			if (!start) depth += (line.match(/\{/g) ?? []).length;
			depth -= (line.match(/\}/g) ?? []).length;
			continue;
		}
		output.push(line);
	}
	if (depth !== 0) throw new Error("unbalanced filtered shell function");
	return output.join("\n");
}

function removePrivateShellIfBlocks(text: string): string {
	const lines = text.split(/\r?\n/);
	const output: string[] = [];
	let depth = 0;
	for (const line of lines) {
		const privateIf = /^\s*if\b/.test(line) && PRIVATE_LINE_TOKENS.some(token => line.toLowerCase().includes(token.toLowerCase()));
		if (depth === 0 && privateIf) {
			depth = 1;
			continue;
		}
		if (depth > 0) {
			if (/^\s*if\b/.test(line)) depth++;
			if (/^\s*fi\b/.test(line)) depth--;
			continue;
		}
		output.push(line);
	}
	if (depth !== 0) throw new Error("unbalanced filtered private shell block");
	return output.join("\n");
}

function projectShell(path: string, text: string): string {
	let projected = text;
	if (path === "setup.sh") projected = removeBraceFunction(projected, new Set(["configure_goproxy"]));
	if (path.endsWith(".fish")) projected = removeFishBlocks(projected);
	if (path === ".bashrc" || path.endsWith(".zsh") || path === ".zshrc") {
		projected = removeBraceFunction(projected, new Set(["install_my_ca"]));
		projected = removePrivateShellIfBlocks(projected);
	}
	const lines = projected
		.split(/\r?\n/)
		.filter(line => !PRIVATE_LINE_TOKENS.some(token => line.toLowerCase().includes(token.toLowerCase())))
		.filter(line => !(path === ".yabairc" && line.includes("trgame.exe")))
		.filter(line => !(path === ".gitignore_global" && line.trim() === ".kilo/"));
	return `${lines.join("\n").trimEnd()}\n`;
}

function projectGitignore(text: string, projectedPaths: Set<string>): string {
	const preamble: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#") || trimmed === "*" || trimmed === "__pycache__") {
			preamble.push(line);
			continue;
		}
		break;
	}
	while (preamble.at(-1) === "") preamble.pop();

	// Source un-ignores private-only paths. Keep only files that reached this
	// projection, plus their parent directories so Git will still enter them.
	const rules = new Set<string>();
	for (const path of projectedPaths) {
		const parts = path.split("/");
		let prefix = "";
		for (let index = 0; index < parts.length; index++) {
			prefix = prefix ? `${prefix}/${parts[index]}` : parts[index];
			rules.add(index < parts.length - 1 ? `!/${prefix}/` : `!/${prefix}`);
		}
	}
	return `${[...preamble, "", ...[...rules].sort((left, right) => left.slice(2).localeCompare(right.slice(2)))].join("\n")}\n`;
}

function projectGitConfig(text: string): string {
	const output: string[] = [];
	let keepSection = true;
	for (const line of text.split(/\r?\n/)) {
		const header = line.match(/^\s*\[([^\]]+)\]/);
		if (header) keepSection = !["user", "coderabbit"].includes(header[1].trim());
		if (!keepSection || /^\s*signingkey\s*=/.test(line)) continue;
		output.push(line);
	}
	return `${output.join("\n").trimEnd()}\n`;
}

function projectMarkdown(path: string, text: string): string {
	if (path === ".agents/memories/dotfiles/README.md") {
		return PUBLIC_PROJECT_GUIDANCE;
	}
	let omittedLocal = false;
	let omittedLevel = 0;
	let fence: string | undefined;
	const projected = text.split(/\r?\n/).filter(line => {
		// Fenced examples are literal content, including headings and omission markers.
		const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
		if (fence) {
			if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length
				&& line.slice(marker[0].length).trim() === "") fence = undefined;
			return !omittedLocal && omittedLevel === 0;
		}
		if (marker) {
			fence = marker[1];
			return !omittedLocal && omittedLevel === 0;
		}
		if (line.trim() === "<!-- public-config:omit -->") {
			if (omittedLocal) throw new Error(`${path} contains nested public-config omission blocks`);
			omittedLocal = true;
			return false;
		}
		if (line.trim() === "<!-- /public-config:omit -->") {
			if (!omittedLocal) throw new Error(`${path} contains an unmatched public-config omission end`);
			omittedLocal = false;
			return false;
		}
		if (omittedLocal) return false;
		if (path === "README.md") {
			const heading = line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/);
			if (heading) {
				if (omittedLevel && heading[1].length <= omittedLevel) omittedLevel = 0;
				if (!omittedLevel && heading[2] === "Managing packages") omittedLevel = heading[1].length;
			}
		}
		return omittedLevel === 0;
	}).join("\n");
	if (omittedLocal) throw new Error(`${path} contains an unclosed public-config omission block`);
	return `${projected.trimEnd()}\n`;
}

function transformText(path: string, content: Buffer, privateHomes: string[]): Buffer {
	// The helper is part of its own output. Preserve its deny rules verbatim rather than
	// rewriting the private examples those rules are responsible for detecting.
	if (path === COMMAND_PATH) return content;
	const text = content.toString("utf8");
	if (path.startsWith(`${HERDR_APP_PATH}/`)) {
		// This example is a placeholder, not an authored machine path.
		const checked = path === `${HERDR_APP_PATH}/mods/work-board/README.md`
			? text.replace('  "cwd": "/home/me/projects/app",', "")
			: text;
		if (privateHomes.some(home => checked.includes(home))
			|| checked.search(HOME_PATH) !== -1
			|| checked.replaceAll(TAILNET_ADDRESS, TAILNET_PLACEHOLDER) !== checked) {
			throw new Error(`${path} contains a private location that cannot be rewritten in the verbatim Herdr projection`);
		}
		return content;
	}
	let projected = text;
	if (path === ".codex/config.toml") projected = projectCodexConfig(projected);
	else if (path === ".claude/settings.json") projected = projectClaudeSettings(projected);
	else if (path === ".skills-mgr/.skills-mgr.json") {
		const registry = objectValue(JSON.parse(projected), path);
		if (registry.skills !== undefined) {
			const skills = objectValue(registry.skills, `${path} skills`);
			registry.skills = Object.fromEntries(
				Object.entries(skills).filter(([name]) =>
					!["plane", "plane-body-editing", "i-want", "new-agent-session"].includes(name)),
			);
		}
		projected = encodeJson(registry);
	}
	else if (path === ".codex/hooks.json") projected = encodeJson(removeGeneratedHooks(JSON.parse(projected)));
	else if (path === ".config/zed/settings.json") projected = projectZedSettings(projected);
	else if (path === ".gitconfig") projected = projectGitConfig(projected);
	else if (path.endsWith(".md")) projected = projectMarkdown(path, projected);
	else if (
		[".bashrc", ".gitignore_global", ".tmux.conf", ".yabairc", ".zshrc", "setup.sh"].includes(path)
		|| path.endsWith(".fish")
		|| path.endsWith(".zsh")
	) {
		projected = projectShell(path, projected);
	}
	for (const privateHome of privateHomes) projected = projected.replaceAll(privateHome, "$HOME");
	// Committed content can retain home paths from a different host than the
	// machine running the projection. `/home/linuxbrew` is the Linuxbrew prefix,
	// so keep it, including its descendants, as rewrite-home-paths does.
	projected = projected.replaceAll(HOME_PATH, "$HOME");
	if (path === ".gemini/antigravity-cli/settings.json") {
		const settings = objectValue(JSON.parse(projected), path);
		// Only the portable home entry belongs in the published trust list.
		if (Array.isArray(settings.trustedWorkspaces)) {
			settings.trustedWorkspaces = settings.trustedWorkspaces.filter(workspace => workspace === "$HOME");
		}
		projected = encodeJson(settings);
	}
	// A tailnet address names one of the author's own machines, so replace it with
	// the documentation placeholder rather than publishing the host it points at.
	projected = projected.replaceAll(TAILNET_ADDRESS, TAILNET_PLACEHOLDER);
	return Buffer.from(projected);
}

function isTextPath(path: string): boolean {
	if (TEXT_PATHS_WITHOUT_STANDARD_EXTENSIONS.has(path)) return true;
	if (path.startsWith(`${HERDR_APP_PATH}/`) && /\.(?:js|svg|txt|lock|license)$|\/NOTICE$/i.test(path)) return true;
	const name = path.split("/").at(-1) ?? path;
	if (!name.includes(".")) return path === COMMAND_PATH || path.startsWith(".local/bin/") || path.startsWith(".codex/hooks/");
	return TEXT_EXTENSIONS.has(`.${name.split(".").at(-1)!.toLowerCase()}`);
}

function publicContentFailure(path: string, text: string): string | undefined {
	if (path === COMMAND_PATH) return undefined;
	const checks: Array<[RegExp, string]> = [
		[/\$HOME\/(?:projects|Projects)\//i, "private project path"],
		// Match complete addresses, not dotted numeric identifiers such as SNMP OIDs.
		[/(?<![\d.])\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?!\d|\.\d)/, "private IP address"],
		[/\b[a-z0-9.-]+\.pve(?::\d+)?\b/i, "private hostname"],
		[/ANTHROPIC_AUTH_TOKEN|OPENAI_EMBEDDING_|APPRISE_URL|masterpassword/i, "private credential configuration"],
		[/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, "private key"],
		[/spawn-codex|codex-auto-resume|\bcodex-herdr\b/, "removed Codex launcher"],
		[/herdr-agent-state\.sh/, "generated Herdr reporter"],
		[/\.omp\/|\.pi\/|\.kilocode\//, "excluded agent family"],
		[/inshellisense/i, "excluded tool"],
	];
	for (const [pattern, label] of checks) if (pattern.test(text)) return label;

	if (path.endsWith(".json") || path.endsWith(".toml") || path.endsWith(".yml") || path.endsWith(".yaml") || path.startsWith(".config/") || path.startsWith(".local/bin/")) {
		// Require a string literal in JavaScript, where values can be expressions.
		const valueStart = path.endsWith(".js") ? /["'`](?!`)/ : /["']?/;
		const assignment = new RegExp(
			String.raw`(?:^|[^A-Za-z0-9_-])["']?(?:api[_-]?key|auth[_-]?token|password|secret)["']?\s*[:=]\s*${valueStart.source}(?!\$|<|env\b|false\b|null\b|redacted\b)[^\s"']+`,
			"im",
		);
		if (assignment.test(text)) return "literal credential-like value";
	}
	return undefined;
}

function symlinkStaysInside(path: string, target: string): boolean {
	if (isAbsolute(target)) return false;
	const root = resolve("/projection");
	const resolved = resolve(root, dirname(path), target);
	return resolved === root || resolved.startsWith(`${root}${sep}`);
}

function buildProjection(source: string, commit: string, staged = false): Map<string, ProjectedEntry> {
	const projection = new Map<string, ProjectedEntry>();
	const userName = basename(homedir());
	const privateHomes = [...new Set([source, homedir(), join("/Users", userName)])]
		.filter(path => path !== resolve("/"))
		.sort((left, right) => right.length - left.length);
	const entries = listTree(source, commit, staged).filter(entry => isIncludedPath(entry.path) && !isExcludedPath(entry.path));
	for (const entry of entries) {
		assertRelativePath(entry.path);
		if (!["100644", "100755", "120000"].includes(entry.mode)) throw new Error(`unsupported projection mode: ${entry.path}`);
	}
	const blobs = readBlobs(source, entries.map(entry => entry.oid));
	for (const entry of entries) {
		const content = blobs.get(entry.oid)!;
		if (entry.mode === "120000") {
			projection.set(entry.path, { kind: "symlink", target: content.toString("utf8") });
			continue;
		}
		const projected = isTextPath(entry.path)
			? transformText(entry.path, content, privateHomes)
			: content;
		projection.set(entry.path, { kind: "file", content: projected, executable: entry.mode === "100755" });
	}

	for (const required of [".agents/memories/dotfiles/README.md", COMMAND_PATH]) {
		if (!projection.has(required)) throw new Error(`source revision does not contain required projected path: ${required}`);
	}
	const gitignore = projection.get(".gitignore");
	if (gitignore?.kind === "file") {
		projection.set(".gitignore", {
			kind: "file",
			content: Buffer.from(projectGitignore(gitignore.content.toString("utf8"), new Set(projection.keys()))),
			executable: gitignore.executable,
		});
	}
	return projection;
}

// Check instruction routes after transformation, so private omission blocks are not dependencies.
function missingPublicReferences(projection: Map<string, ProjectedEntry>): Set<string> {
	const ownerName = /^[A-Za-z0-9_-]+\.md$/;
	const missing = new Set<string>();
	for (const [path, entry] of projection) {
		if (entry.kind !== "file" || !path.endsWith(".md") || path === "CHANGELOG.md" || path.endsWith("/CHANGELOG.md") || path.endsWith(".changelog.md")) continue;
		const ownerDirectory = /^\.codex\/[^/]+\.md$/.test(path) ? ".codex"
			: (path === ".claude/CLAUDE.md" || /^\.claude\/instructions\/[^/]+\.md$/.test(path)) ? ".claude/instructions"
			: path === ".agents/memories/INDEX.md" ? ".agents/memories/workflows" : undefined;
		for (const match of entry.content.toString("utf8").matchAll(/`([^`\n]+)`/g)) {
			const reference = match[1].replace(/^(?:\$HOME|~)\//, "");
			let target: string | undefined;
			if (/^(?:\.codex\/|\.claude\/instructions\/|\.agents\/instructions\/|\.agents\/memories\/workflows\/|\.agents\/memories\/dotfiles\/)[A-Za-z0-9_-]+\.md$/.test(reference) || reference === ".agents/memories/CORE.md" || reference === ".agents/memories/INDEX.md") target = reference;
			else if (path === ".agents/memories/INDEX.md" && (reference === "CORE.md" || reference === "INDEX.md")) target = `.agents/memories/${reference}`;
			else if (ownerDirectory && ownerName.test(reference)
				&& !["DESIGN.md", "README.md", "SKILL.md", "AGENTS.md", "CLAUDE.md"].includes(reference)) {
				target = `${ownerDirectory}/${reference}`;
			}
			if (target && !projection.has(target)) missing.add(`${path} references missing projected instruction: ${target}`);
		}
	}
	for (const [path, entry] of projection) {
		if (entry.kind !== "file" || !path.endsWith(".ts") || path.startsWith(`${HERDR_APP_PATH}/`)) continue;
		const root = resolve("/projection");
		for (const match of entry.content.toString("utf8").matchAll(/^[ \t]*(?:import|export)\s+(?:type\s+)?(?:(?:\{[^}]*\}|[^\n;'"]*)\s+from\s+)?["'](\.\.?\/[^"']+)["']/gm)) {
			const specifier = match[1];
			const resolved = resolve(root, dirname(path), specifier);
			const base = resolved.startsWith(`${root}${sep}`) ? resolved.slice(root.length + 1) : undefined;
			const candidates = base ? [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, `${base}.json`, `${base}/index.ts`, `${base}/index.js`] : [];
			if (!candidates.some(candidate => projection.has(candidate))) {
				missing.add(`${path} imports missing projected module: ${specifier}`);
			}
		}
	}
	const readme = projection.get("README.md");
	if (readme?.kind === "file") {
		for (const match of readme.content.toString("utf8").matchAll(/\]\(([^\s)]+)\)/g)) {
			const target = match[1].split("#")[0].replace(/^\.\//, "").replace(/\/$/, "");
			if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
			if (!projection.has(target) && ![...projection.keys()].some(path => path.startsWith(`${target}/`))) {
				missing.add(`README.md links to missing projected path: ${target}`);
			}
		}
	}
	return missing;
}

function validateSymlink(projection: Map<string, ProjectedEntry>, path: string): void {
	let pending = path.split("/");
	const resolved: string[] = [];
	let links = 0;
	while (pending.length) {
		const component = pending.shift()!;
		if (!component || component === ".") continue;
		if (component === "..") {
			if (!resolved.length) throw new Error(`symlink escapes projection: ${path}`);
			resolved.pop();
			continue;
		}
		resolved.push(component);
		const current = resolved.join("/");
		const entry = projection.get(current);
		if (entry?.kind === "symlink") {
			// Match the filesystem traversal bound, allowing finite repeated directory links.
			if (++links > 40) throw new Error(`symlink cycle or excessive chain in projection: ${path}`);
			if (isAbsolute(entry.target)) throw new Error(`symlink escapes projection: ${path}`);
			resolved.pop();
			pending = [...entry.target.split("/"), ...pending];
			continue;
		}
		if (!entry && ![...projection.keys()].some(candidate => candidate.startsWith(`${current}/`))) {
			throw new Error(`dangling symlink in projection: ${path} (missing ${current})`);
		}
		if (entry?.kind === "file" && pending.length) throw new Error(`symlink traverses a file in projection: ${path}`);
	}
}

function validateProjection(projection: Map<string, ProjectedEntry>, previousMissing = new Set<string>()): void {
	const missing = [...missingPublicReferences(projection)].filter(failure => !previousMissing.has(failure));
	if (missing.length) throw new Error(missing.join("\n"));
	for (const [path, entry] of projection) {
		assertRelativePath(path);
		if (isExcludedPath(path)) throw new Error(`excluded test or evaluation path reached projection: ${path}`);
		if (entry.kind === "symlink") {
			if (!symlinkStaysInside(path, entry.target)) throw new Error(`symlink escapes projection: ${path}`);
			validateSymlink(projection, path);
			continue;
		}
		if (!isTextPath(path)) continue;
		const failure = publicContentFailure(path, entry.content.toString("utf8"));
		if (failure) throw new Error(`${path} contains ${failure}`);
	}
}

function outputManifest(commit: string, projection: Map<string, ProjectedEntry>): OutputManifest {
	const outputs = [...projection.entries()]
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([path, entry]): OutputRecord => {
			if (entry.kind === "symlink") return { path, kind: "symlink", target: entry.target };
			return {
				path,
				kind: "file",
				sha256: sha256(entry.content),
				executable: entry.executable,
			};
		});
	return { schemaVersion: 1, sourceCommit: commit, outputs };
}

function sha256(content: Uint8Array): string {
	const hasher = new Bun.CryptoHasher("sha256");
	hasher.update(content);
	return hasher.digest("hex");
}

async function writeStagedTree(stage: string, projection: Map<string, ProjectedEntry>, manifest: OutputManifest): Promise<void> {
	for (const [path, entry] of projection) {
		const destination = join(stage, path);
		await mkdir(dirname(destination), { recursive: true });
		if (entry.kind === "symlink") await symlink(entry.target, destination);
		else {
			await Bun.write(destination, entry.content);
			await chmod(destination, entry.executable ? 0o755 : 0o644);
		}
	}
	await Bun.write(join(stage, OUTPUT_MANIFEST_PATH), encodeJson(manifest));
}

async function existingManifest(destination: string): Promise<OutputManifest | undefined> {
	try {
		const value = objectValue(JSON.parse(await Bun.file(join(destination, OUTPUT_MANIFEST_PATH)).text()), OUTPUT_MANIFEST_PATH);
		if (value.schemaVersion !== 1 || !Array.isArray(value.outputs)) throw new Error("unsupported generated manifest");
		return value as OutputManifest;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

async function pathExists(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

function destinationPath(root: string, path: string): string {
	assertRelativePath(path);
	const output = resolve(root, path);
	if (!output.startsWith(`${root}${sep}`)) throw new Error(`projection path escapes destination: ${path}`);
	return output;
}

async function assertSafeParents(root: string, path: string): Promise<void> {
	const parentParts = dirname(path).split("/").filter(part => part !== ".");
	let current = root;
	for (const part of parentParts) {
		current = join(current, part);
		try {
			const stat = await lstat(current);
			if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`destination parent is not a directory: ${current}`);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
			throw error;
		}
	}
}

async function sameEntry(path: string, entry: ProjectedEntry): Promise<boolean> {
	try {
		const stat = await lstat(path);
		if (entry.kind === "symlink") return stat.isSymbolicLink() && (await readlink(path)) === entry.target;
		if (!stat.isFile()) return false;
		const content = Buffer.from(await Bun.file(path).arrayBuffer());
		return content.equals(entry.content) && Boolean(stat.mode & 0o111) === entry.executable;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

async function atomicInstall(staged: string, destination: string, path: string, entry: ProjectedEntry): Promise<void> {
	const target = destinationPath(destination, path);
	await assertSafeParents(destination, path);
	await mkdir(dirname(target), { recursive: true });
	await assertSafeParents(destination, path);
	const temporary = join(dirname(target), `.${path.split("/").at(-1)}.project-public-config.${randomUUIDv7()}`);
	try {
		if (entry.kind === "symlink") await symlink(entry.target, temporary);
		else {
			await Bun.write(temporary, Bun.file(join(staged, path)));
			await chmod(temporary, entry.executable ? 0o755 : 0o644);
		}
		try {
			const stat = await lstat(target);
			if (stat.isDirectory() && !stat.isSymbolicLink()) throw new Error(`generated path is an existing directory: ${path}`);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		await rename(temporary, target);
		if (entry.kind === "file") await chmod(target, entry.executable ? 0o755 : 0o644);
	} catch (error) {
		await rm(temporary, { force: true });
		throw error;
	}
}

async function removeStalePath(destination: string, path: string): Promise<void> {
	const target = destinationPath(destination, path);
	await assertSafeParents(destination, path);
	try {
		const stat = await lstat(target);
		if (stat.isDirectory() && !stat.isSymbolicLink()) throw new Error(`refusing to delete stale generated directory: ${path}`);
		await unlink(target);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}

	let parent = dirname(target);
	while (parent !== destination) {
		try {
			await rmdir(parent);
		} catch (error) {
			if (["ENOTEMPTY", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) break;
			throw error;
		}
		parent = dirname(parent);
	}
}

async function holdsOnlyStaleOutputs(destination: string, path: string, stalePaths: Set<string>): Promise<boolean> {
	const target = destinationPath(destination, path);
	const stat = await lstat(target);
	if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
	for (const entry of await readdir(target, { recursive: true })) {
		const child = `${path}/${entry}`;
		if (!(await lstat(join(target, entry))).isDirectory() && !stalePaths.has(child)) return false;
	}
	return true;
}

async function matchesRecord(destination: string, record: OutputRecord): Promise<boolean> {
	const path = destinationPath(destination, record.path);
	try {
		const stat = await lstat(path);
		if (record.kind === "symlink") return stat.isSymbolicLink() && typeof record.target === "string" && (await readlink(path)) === record.target;
		if (!stat.isFile() || typeof record.sha256 !== "string") return false;
		return sha256(new Uint8Array(await Bun.file(path).arrayBuffer())) === record.sha256;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
		throw error;
	}
}

async function synchronize(destination: string, staged: string, projection: Map<string, ProjectedEntry>, manifest: OutputManifest): Promise<{ changed: number; removed: number }> {
	await mkdir(destination, { recursive: true });
	const destinationStat = await lstat(destination);
	if (destinationStat.isSymbolicLink() || !destinationStat.isDirectory()) throw new Error("destination must be a directory, not a symlink");
	const previous = await existingManifest(destination);
	const previousOutputs = new Map((previous?.outputs ?? []).map(output => {
		assertRelativePath(output.path);
		return [output.path, output];
	}));
	const previouslyOwned = new Set(previousOutputs.keys());
	previouslyOwned.add(OUTPUT_MANIFEST_PATH);
	const staleOutputs = [...previousOutputs.values()].filter(
		output => output.path !== OUTPUT_MANIFEST_PATH && !projection.has(output.path),
	);
	const stalePaths = new Set(staleOutputs.map(output => output.path));

	for (const [path, entry] of projection) {
		const target = destinationPath(destination, path);
		// A stale output removed below may currently occupy a parent path
		// or contain the target (a file replacing a directory or the reverse).
		const parents = dirname(path).split("/");
		const staleParent = parents
			.map((_, index) => parents.slice(0, index + 1).join("/"))
			.find(parent => stalePaths.has(parent));
		await assertSafeParents(destination, staleParent ?? path);
		if (staleParent) continue;
		// Identical unowned files can be claimed: they already match, so
		// taking ownership does not overwrite destination-authored work.
		if (
			!previouslyOwned.has(path) &&
			!(await sameEntry(target, entry)) &&
			(await pathExists(target)) &&
			!(await holdsOnlyStaleOutputs(destination, path, stalePaths))
		) {
			throw new Error(`destination path is not owned by the projection: ${path}`);
		}
	}
	for (const record of staleOutputs) {
		if (!(await matchesRecord(destination, record))) {
			throw new Error(`stale generated path was modified outside the projection: ${record.path}`);
		}
	}

	let removed = 0;
	for (const record of staleOutputs) {
		await removeStalePath(destination, record.path);
		removed++;
	}

	let changed = 0;
	for (const [path, entry] of projection) {
		const target = destinationPath(destination, path);
		if (await sameEntry(target, entry)) continue;
		await atomicInstall(staged, destination, path, entry);
		changed++;
	}

	const manifestEntry: ProjectedEntry = { kind: "file", content: Buffer.from(encodeJson(manifest)), executable: false };
	await atomicInstall(staged, destination, OUTPUT_MANIFEST_PATH, manifestEntry);
	return { changed, removed };
}

async function main(): Promise<void> {
	if (process.argv.includes("--version")) {
		process.stdout.write(`${VERSION}\n`);
		return;
	}
	const options = parseArgs(process.argv.slice(2));
	if (options.source === options.destination) throw new Error("source and destination must be different directories");
	if (options.destination && [resolve("/"), resolve(homedir())].includes(options.destination)) {
		throw new Error("destination must not be the filesystem root or home directory");
	}

	console.error(`Resolving ${options.revision} in ${options.source}`);
	const commit = options.staged ? "index" : git(options.source, ["rev-parse", "--verify", `${options.revision}^{commit}`]).toString("utf8").trim();
	const projection = buildProjection(options.source, commit, options.staged);
	if (options.fingerprint) {
		// Historical references can be stale under the current inclusion policy.
		// This read-only comparison never writes files or relaxes publication checks.
		validateProjection(projection, missingPublicReferences(projection));
		process.stdout.write(sha256(Buffer.from(encodeJson(outputManifest("", projection)))) + "\n");
		return;
	}
	let previousMissing = new Set<string>();
	if (options.newMissingOnly) {
		const head = Bun.spawnSync(["git", "-C", options.source, "rev-parse", "--verify", "--quiet", "HEAD"]);
		if (head.exitCode !== 0 && head.exitCode !== 1) throw new Error(head.stderr.toString().trim() || "cannot resolve projection baseline");
		if (head.exitCode === 0) {
			const policyChange = Bun.spawnSync(["git", "-C", options.source, "diff", "--cached", "--quiet", "HEAD", "--", COMMAND_PATH]);
			if (policyChange.exitCode !== 0 && policyChange.exitCode !== 1) throw new Error(policyChange.stderr.toString().trim() || "cannot compare projector policy");
			// A staged policy update must close every dependency, including filter regressions.
			if (policyChange.exitCode === 0) previousMissing = missingPublicReferences(buildProjection(options.source, head.stdout.toString().trim()));
		}
	}
	validateProjection(projection, previousMissing);
	console.error(`Projected and validated ${projection.size} paths from ${commit.slice(0, 12)}`);

	if (options.check) return;
	if (!options.destination) usage();
	await mkdir(dirname(options.destination), { recursive: true });
	const stage = await mkdtemp(join(tmpdir(), "project-public-config-"));
	try {
		const manifest = outputManifest(commit, projection);
		await writeStagedTree(stage, projection, manifest);
		const result = await synchronize(options.destination, stage, projection, manifest);
		console.error(`Synchronized ${result.changed} changed paths and removed ${result.removed} stale paths`);
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}

main().catch(error => {
	console.error(`project-public-config: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
});
