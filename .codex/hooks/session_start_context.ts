import * as fs from "fs";
import { basename, dirname, isAbsolute, join } from "path";
import {
  asString,
  handleVersion,
  isRecord,
  programArgs,
  readEvent,
  runCommand,
  writeJson,
} from "./lib/hook_runtime.ts";
import { eventSessionId, sessionTaskFiles } from "./lib/session_scope.ts";

export const VERSION = "2.4.0";
const MAX_TRANSCRIPT_BYTES = 256 * 1024;
// Leave room below the clients' hook output limits for paths and instructions.
const MAX_INLINE_LEDGER_BYTES = 8 * 1024;
const MAX_MEMORY_BYTES = 16 * 1024;

function inheritedStartup(event: unknown): boolean {
  if (!isRecord(event) || event.hook_event_name !== "SessionStart" || event.source !== "startup") {
    return false;
  }
  const transcript = asString(event.transcript_path);
  if (!transcript) return false;
  try {
    // Forks also report source=startup. Read only their initial session metadata,
    // not the inherited conversation. Unknown transcript formats retain context.
    const fd = fs.openSync(transcript, "r");
    let firstLine = "";
    try {
      const buffer = Buffer.alloc(4096);
      while (true) {
        const count = fs.readSync(fd, buffer, 0, buffer.length, null);
        if (count === 0) break;
        const chunk = buffer.toString("utf8", 0, count);
        const newline = chunk.indexOf("\n");
        firstLine += newline < 0 ? chunk : chunk.slice(0, newline);
        if (newline >= 0) break;
      }
    } finally {
      fs.closeSync(fd);
    }
    const record = JSON.parse(firstLine) as unknown;
    if (!isRecord(record) || record.type !== "session_meta" || !isRecord(record.payload)) {
      return false;
    }
    const parent = asString(record.payload.forked_from_id);
    return typeof parent === "string" && parent.length > 0;
  } catch {
    return false;
  }
}

// Match the source-defined hook fragment, not inventory quoted by a user or tool.
function containsHookOutput(item: unknown, output: string): boolean {
  if (!isRecord(item) || item.type !== "message" || item.role !== "developer") return false;
  const metadata = item.internal_chat_message_metadata_passthrough;
  if (!isRecord(metadata) || !Array.isArray(metadata.content_item_kinds) || !Array.isArray(item.content)) {
    return false;
  }
  const kinds = metadata.content_item_kinds;
  const content = item.content;
  if (kinds.length !== content.length) return false;
  for (let index = 0; index < content.length; index++) {
    const fragment: unknown = content[index];
    if (kinds[index] === "hooks.additional_context" && isRecord(fragment) &&
        fragment.type === "input_text" && typeof fragment.text === "string" &&
        fragment.text.trim() === output) return true;
  }
  return false;
}

function retainedOutput(event: unknown, output: string): boolean {
  if (!isRecord(event) || event.hook_event_name !== "SubagentStart" || output.length === 0) return false;
  const transcript = asString(event.transcript_path);
  if (!transcript) return false;
  try {
    // Inspect a complete bounded snapshot. A partial prefix cannot prove that a later
    // compaction or rollback did not discard the matching context.
    const fd = fs.openSync(transcript, "r");
    let raw = "";
    try {
      const buffer = Buffer.alloc(MAX_TRANSCRIPT_BYTES + 1);
      let total = 0;
      while (total < buffer.length) {
        const count = fs.readSync(fd, buffer, total, buffer.length - total, null);
        if (count === 0) break;
        total += count;
      }
      if (total > MAX_TRANSCRIPT_BYTES) return false;
      raw = buffer.toString("utf8", 0, total);
    } finally {
      fs.closeSync(fd);
    }
    if (!raw.endsWith("\n")) return false;
    const lines = raw.trimEnd().split("\n");
    if (lines.length === 0) return false;
    const first = JSON.parse(lines[0]) as { type: string; payload: unknown };
    if (!isRecord(first) || first.type !== "session_meta" || !isRecord(first.payload) ||
        !asString(first.payload.forked_from_id)) return false;
    let retained = false;
    for (let index = 1; index < lines.length; index++) {
      const record = JSON.parse(lines[index]) as { type: string; payload: unknown };
      if (!isRecord(record) || typeof record.type !== "string" || !isRecord(record.payload)) return false;
      const payload = record.payload;
      if (record.type === "response_item") {
        retained = retained || containsHookOutput(payload, output);
      } else if (record.type === "compacted") {
        // Replacement history, not the discarded prefix, owns the surviving context.
        retained = false;
        if (!Array.isArray(payload.replacement_history)) return false;
        for (const item of payload.replacement_history as unknown[]) {
          retained = retained || containsHookOutput(item, output);
        }
      } else if (record.type === "event_msg") {
        if (payload.type === "thread_rolled_back") return false;
      } else if (!["session_meta", "turn_context", "world_state", "token_usage"].includes(record.type)) {
        return false;
      }
    }
    return retained;
  } catch {
    return false;
  }
}

function ledgerPreview(task: Record<string, unknown>, budget: number): string {
  // Completed sources and proof stay on disk. Only the parsed view changes.
  const lines: unknown[] = Array.isArray(task.lines) ? task.lines : [];
  const open = lines.filter((line) => !isRecord(line) || line.status !== "done");
  task.lines = open;
  const body = JSON.stringify(task);
  if (Buffer.byteLength(body, "utf8") <= budget) return body;

  const warning = "Task file exceeds inline size limit. Read the omitted state from disk before acting.";
  const room = budget - warning.length - 1;
  const next = task.status === "blocked" ? "blocked" : "pending";
  const focus = open.find((line) => isRecord(line) && line.status === "active") ??
    open.find((line) => isRecord(line) && line.status === next);
  task.lines = focus ? [focus] : [];
  let preview = JSON.stringify(task);
  if (Buffer.byteLength(preview, "utf8") > room) {
    delete task.resume;
    preview = JSON.stringify(task);
  }
  return Buffer.byteLength(preview, "utf8") <= room ? `${warning}\n${preview}` : warning;
}

function activeLedgerContext(client: string, sessionId: string | undefined): string | undefined {
  const entries: { file: string; task?: Record<string, unknown> }[] = [];
  for (const file of sessionTaskFiles(client, sessionId)) {
    let task: unknown;
    try {
      task = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    } catch {
      entries.push({ file });
      continue;
    }
    if (!isRecord(task) || (task.lines !== undefined && !Array.isArray(task.lines))) {
      entries.push({ file });
      continue;
    }
    if (task.status === "done") {
      const lines: unknown[] = Array.isArray(task.lines) ? task.lines : [];
      const unfinished = lines.some(
        (line) => isRecord(line) && (line.status === "pending" || line.status === "active"),
      );
      if (!unfinished) continue;
    }
    entries.push({ file, task });
  }
  if (entries.length === 0) return undefined;

  // An older blocked task must leave space for the next numbered task.
  const budget = Math.floor(MAX_INLINE_LEDGER_BYTES / entries.length);
  const previews = entries.map(({ file, task }) => {
    const body = task ? ledgerPreview(task, budget) : "Cannot read this task as JSON. Check the file before acting.";
    return `<active_task_file path="${file}">\n${body}\n</active_task_file>`;
  });
  return [
    "Unfinished task previews. Reconcile with the latest user instructions and verify live state. " +
      "Keep blocked work paused until resolved. Update the full file by ID. Completed lines remain on disk.",
    "",
    previews.join("\n\n"),
  ].join("\n");
}

function activeLedgerHook(client: string | undefined, event: unknown): number {
  if (!client) {
    process.stderr.write("session_start_context: --active-ledger requires a client prefix\n");
    return 2;
  }
  if (!isRecord(event) || asString(event.source) === "startup") {
    return 0;
  }
  const context = activeLedgerContext(client, eventSessionId(event));
  if (context) {
    process.stdout.write(`${context}\n`);
  }
  return 0;
}

function safeRealpath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
}

function readBoundedFile(filePath: string, maxBytes: number): string | undefined {
  try {
    if (!fs.statSync(filePath).isFile()) return undefined;
    const fd = fs.openSync(filePath, "r");
    try {
      const buffer = Buffer.alloc(maxBytes + 1);
      let total = 0;
      while (total < buffer.length) {
        const count = fs.readSync(fd, buffer, total, buffer.length - total, null);
        if (count === 0) break;
        total += count;
      }
      const truncated = total > maxBytes;
      const raw = buffer.toString("utf8", 0, truncated ? maxBytes : total).trim();
      if (!raw) return undefined;
      return truncated ? `${raw}\n[truncated; read full file from disk]` : raw;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

function pushTopicCandidates(out: string[], seen: Set<string>, rawName: string): void {
  const name = rawName.trim().toLowerCase();
  if (!name || name === "index" || name === "core" || name === "." || name === ".." || /[\/\\]/.test(name) || name.includes("..")) {
    return;
  }
  for (const variant of [name, name.replace(/_/g, "-"), name.replace(/-/g, "_")]) {
    if (variant && !seen.has(variant)) {
      seen.add(variant);
      out.push(variant);
    }
  }
}

function projectMemoryCandidates(cwd: string, home: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const resolvedHome = safeRealpath(home);
  const resolvedCwd = safeRealpath(cwd);

  const git = runCommand(
    ["git", "rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"],
    { cwd },
  );
  if (git.status === 0) {
    const lines = git.stdout.trim().split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length >= 2) {
      const commonDir = lines[0];
      const toplevel = safeRealpath(lines[1]);
      const modulesIdx = commonDir.indexOf("/.git/modules/");
      if (modulesIdx >= 0) {
        const superRoot = safeRealpath(commonDir.slice(0, modulesIdx));
        pushTopicCandidates(out, seen, basename(toplevel));
        if (superRoot === resolvedHome) {
          pushTopicCandidates(out, seen, "dotfiles");
          pushTopicCandidates(out, seen, "agentic-dotfiles");
        } else {
          pushTopicCandidates(out, seen, basename(superRoot));
        }
        return out;
      }
      const repoRoot = commonDir.endsWith("/.git")
        ? safeRealpath(dirname(commonDir))
        : toplevel;
      if (repoRoot === resolvedHome || toplevel === resolvedHome) {
        pushTopicCandidates(out, seen, "dotfiles");
        pushTopicCandidates(out, seen, "agentic-dotfiles");
      } else {
        pushTopicCandidates(out, seen, basename(repoRoot));
        pushTopicCandidates(out, seen, basename(toplevel));
      }
      return out;
    }
  }

  if (resolvedCwd === resolvedHome) {
    pushTopicCandidates(out, seen, "dotfiles");
    pushTopicCandidates(out, seen, "agentic-dotfiles");
  } else {
    pushTopicCandidates(out, seen, basename(resolvedCwd));
  }
  return out;
}

type MemoryPart = "all" | "core" | "index" | "topic";

function projectMemoryBlocks(cwd: string, home: string, part: MemoryPart = "all"): string[] {
  const memoriesDir = join(home, ".agents", "memories");
  try {
    if (!fs.statSync(memoriesDir).isDirectory()) return [];
  } catch {
    return [];
  }

  const blocks: string[] = [];
  if (part === "all" || part === "core") {
    const corePath = join(memoriesDir, "CORE.md");
    const coreBody = readBoundedFile(corePath, MAX_MEMORY_BYTES);
    if (coreBody) {
      blocks.push(`<project_memories_core path="${corePath}">\n${coreBody}\n</project_memories_core>`);
    }
  }

  if (part === "all" || part === "index") {
    const indexPath = join(memoriesDir, "INDEX.md");
    const indexBody = readBoundedFile(indexPath, MAX_MEMORY_BYTES);
    if (indexBody) {
      blocks.push(`<project_memories_index path="${indexPath}">\n${indexBody}\n</project_memories_index>`);
    }
  }

  if (part === "all" || part === "topic") {
    for (const stem of projectMemoryCandidates(cwd, home)) {
      const topicPath = join(memoriesDir, `${stem}.md`);
      const body = readBoundedFile(topicPath, MAX_MEMORY_BYTES);
      if (body) {
        blocks.push(`<project_memory topic="${stem}" path="${topicPath}">\n${body}\n</project_memory>`);
        break;
      }
    }
  }

  return blocks;
}

function projectMemoriesContext(cwd: string, home: string, part: MemoryPart = "all"): string | undefined {
  const blocks = projectMemoryBlocks(cwd, home, part);
  return blocks.length > 0 ? blocks.join("\n\n") : undefined;
}

function parseMemoryPart(args: string[]): MemoryPart {
  if (args.includes("--core")) return "core";
  if (args.includes("--index")) return "index";
  if (args.includes("--topic")) return "topic";
  return "all";
}

function projectMemoriesHook(event: unknown, args: string[] = []): number {
  if (inheritedStartup(event)) return 0;
  const home = process.env.HOME;
  if (!home) return 0;
  const eventCwd = isRecord(event) ? asString(event.cwd) : undefined;
  const cwd = eventCwd && isAbsolute(eventCwd) ? eventCwd : process.cwd();
  const part = parseMemoryPart(args);
  const subagentStart = args.includes("--subagent-start");
  const context = projectMemoriesContext(cwd, home, part);
  if (context && !retainedOutput(event, context.trim())) {
    if (subagentStart) {
      writeJson({
        hookSpecificOutput: {
          hookEventName: "SubagentStart",
          additionalContext: context,
        },
      });
    } else {
      process.stdout.write(`${context}\n`);
    }
  }
  return 0;
}

function antigravityContext(event: unknown): number {
  const home = process.env.HOME;
  const paths = isRecord(event) ? event.workspacePaths : undefined;
  const cwd = Array.isArray(paths) ? asString(paths[0]) : undefined;
  const messages: string[] = [];
  const conversationId = isRecord(event) ? asString(event.conversationId) : undefined;
  if (conversationId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(conversationId)) {
    messages.push(`Antigravity conversationId: ${conversationId}`);
    const ledger = activeLedgerContext("agy", conversationId);
    if (ledger) {
      messages.push(ledger);
    }
  }
  if (home && cwd && isAbsolute(cwd)) {
    const bin = join(home, ".codex/hooks/bin");
    for (const name of ["check_project", "skills_mgr_inventory"]) {
      const result = runCommand([join(bin, name)], { cwd });
      process.stderr.write(result.stderr);
      if (result.error) process.stderr.write(`${name}: ${result.error.message}\n`);
      if (result.status === 0 && result.stdout.trim()) {
        messages.push(result.stdout);
      }
    }
  }
  if (home) {
    const effectiveCwd = cwd && isAbsolute(cwd) ? cwd : process.cwd();
    messages.push(...projectMemoryBlocks(effectiveCwd, home, "all"));
  }
  writeJson({
    injectSteps: messages.map(message => ({
      systemMessage: { systemMessage: message },
    })),
  });
  return 0;
}

function main(): number {
  if (handleVersion(VERSION)) return 0;
  const command = programArgs();
  if (command[0] === "--antigravity") return antigravityContext(readEvent());
  if (command[0] === "--active-ledger") return activeLedgerHook(command[1], readEvent());
  if (command[0] === "--project-memories") return projectMemoriesHook(readEvent(), command.slice(1));
  if (command.length === 0) {
    process.stderr.write("session_start_context: expected a context command\n");
    return 2;
  }
  const event = readEvent();
  if (inheritedStartup(event)) return 0;
  const result = runCommand(command);
  if (result.status !== 0 || !retainedOutput(event, result.stdout.trim())) {
    process.stdout.write(result.stdout);
  }
  process.stderr.write(result.stderr);
  return result.status;
}

process.exit(main());
