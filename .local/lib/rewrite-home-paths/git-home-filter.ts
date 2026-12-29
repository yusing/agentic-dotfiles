import { existsSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
import { expandsHome, homeReplacer, rewriteConfig, splitHookState, withHookState } from "./rewrite-home-paths.ts";

function hasConflictMarkers(text: string): boolean {
  return (
    /^<{7,}(?: |\r?$)/m.test(text) &&
    /^={7,}\r?$/m.test(text) &&
    /^>{7,}(?: |\r?$)/m.test(text)
  );
}

// Git can unlink the old file before smudge. Snapshot only an actual home
// config during clean, never a staged blob, linked checkout or incoming file.
function filterCodexConfig(input: string, mode: string, home: string): string {
  const file = ".codex/config.toml";
  const cache = ".git/codex-hook-state.toml";
  const root = process.env.HOME;
  const primary = root && existsSync(root) && process.cwd() === realpathSync(root);
  const snapshot = primary && existsSync(cache) ? readFileSync(cache, "utf8") : "";
  const saved = snapshot ? splitHookState(snapshot).state : "";
  const operation = `# git ${process.ppid}\n`;
  let output: string;
  let state = "";
  let conflict = false;
  try {
    const parts = splitHookState(input);
    output = rewriteConfig(parts.config, ".toml", home, mode === "smudge");
    state = parts.state;
  } catch (error) {
    if (!hasConflictMarkers(input)) throw error;
    conflict = true;
    const body = mode === "clean" && saved && input.endsWith(saved)
      ? input.slice(0, -saved.length) : input;
    // Check both possible resolutions rather than matching raw key
    // spellings. A TOML key can contain quoted segments or escapes.
    for (const side of ["ours", "theirs"]) {
      let region = "both";
      const resolved = body.split("\n").filter(line => {
        if (/^<{7,}( |$)/.test(line)) region = "ours";
        else if (/^\|{7,}( |$)/.test(line)) region = "base";
        else if (/^={7,}\r?$/.test(line)) region = "theirs";
        else if (/^>{7,}( |$)/.test(line)) region = "both";
        else return region === "both" || region === side;
        return false;
      }).join("\n");
      if (splitHookState(resolved).state) {
        throw new Error("resolve hook state separately from configuration conflicts");
      }
    }
    output = homeReplacer(home, mode === "smudge")(body);
  }
  if (!primary) return output;
  if (mode === "clean") {
    const next = state ? operation + state : "";
    if (!conflict && snapshot !== next && existsSync(file) && readFileSync(file, "utf8") === input) {
      const temp = cache + "." + process.pid;
      writeFileSync(temp, next, { flag: "wx", mode: 0o600 });
      renameSync(temp, cache);
    }
    return output;
  }
  if (!saved) return output;
  // Only restore for updates that check the worktree. A forced checkout
  // can discard a revocation without ever invoking clean. Invalidate its
  // old snapshot rather than trusting it again on the next pull.
  const update = /^(?:pull|merge|rebase)\b/.test(process.env.GIT_REFLOG_ACTION ?? "");
  // Stash pop has no reflog action. Only carry its state through a
  // conflict if this same Git invocation just cleaned the live file.
  const stashConflict = conflict && process.env.GIT_EXEC_PATH && !existsSync(file)
    && snapshot.startsWith(operation);
  if (!update && !stashConflict) {
    if (!existsSync(file)) unlinkSync(cache);
    return output;
  }
  return withHookState(output, saved);
}

const [mode, filename] = Bun.argv.slice(2);

if (!["clean", "smudge"].includes(mode) || !filename) {
  throw new Error("usage: git-home-filter <clean|smudge> <file>");
}

const home = mode === "clean" ? "$HOME" : process.env.HOME;
if (!home) throw new Error("HOME is not set");

const expandHome =
  mode === "smudge" &&
  expandsHome(filename);

const input = await Bun.stdin.text();

let output: string;
try {
  output = filename === ".codex/config.toml"
    ? filterCodexConfig(input, mode, home)
    : rewriteConfig(input, extname(filename), home, expandHome);
} catch (error) {
  if (filename === ".codex/config.toml" || !hasConflictMarkers(input)) {
    const reason = error instanceof Error ? error.message : "invalid configuration";
    console.error(`git-home-filter: ${filename}: ${reason}`);
    process.exit(1);
  }
  output = homeReplacer(home, expandHome)(input);
}

process.stdout.write(output);
