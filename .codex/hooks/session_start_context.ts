import * as fs from "fs";
import { isAbsolute, join } from "path";
import { additionalContext } from "./lib/hook_response.ts";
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

export const VERSION = "1.5.0";
const MAX_TRANSCRIPT_BYTES = 256 * 1024;
const MAX_INLINE_LEDGER_BYTES = 16 * 1024;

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

function isUnfinishedLedger(raw: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return true;
  }
  if (!isRecord(parsed)) {
    return true;
  }
  const lines = Array.isArray(parsed.lines) ? parsed.lines : [];
  const hasUnfinishedLine = lines.some(
    (line) => isRecord(line) && (line.status === "pending" || line.status === "active"),
  );
  return parsed.status !== "done" || hasUnfinishedLine;
}

function activeLedgerContext(client: string, sessionId: string | undefined): string | undefined {
  const files = sessionTaskFiles(client, sessionId);
  if (files.length === 0) return undefined;
  const entries: string[] = [];
  for (const file of files) {
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (!isUnfinishedLedger(raw)) continue;
    const body =
      Buffer.byteLength(raw, "utf8") <= MAX_INLINE_LEDGER_BYTES
        ? raw.trimEnd()
        : "Task file exceeds inline size limit; read it directly from disk before acting.";
    entries.push(`<active_task_file path="${file}">\n${body}\n</active_task_file>`);
  }
  if (entries.length === 0) return undefined;
  return [
    "Unfinished task ledger for this session. Resume from its lines, constraints, and resume state rather than relying on a compaction summary, and update the same file at state transitions:",
    "",
    entries.join("\n\n"),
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
  writeJson({
    injectSteps: messages.map(message => ({
      systemMessage: { systemMessage: message },
    })),
  });
  return 0;
}

function devinContext(event: unknown): number {
  const home = process.env.HOME;
  const eventName = (isRecord(event) ? asString(event.hook_event_name) : undefined) ?? "SessionStart";
  const source = isRecord(event) ? asString(event.source) : undefined;
  const projectDir = process.env.DEVIN_PROJECT_DIR;
  const cwd = projectDir && isAbsolute(projectDir) ? projectDir : process.cwd();
  const sections: string[] = [];
  if (home) {
    const isResume = eventName === "SessionStart" && source === "resume";
    if (!isResume && cwd && isAbsolute(cwd)) {
      const bin = join(home, ".codex/hooks/bin");
      for (const name of ["check_project", "skills_mgr_inventory"]) {
        const result = runCommand([join(bin, name)], { cwd });
        process.stderr.write(result.stderr);
        if (result.error) process.stderr.write(`${name}: ${result.error.message}\n`);
        if (result.status === 0 && result.stdout.trim()) {
          sections.push(result.stdout.trimEnd());
        }
      }
    }
    const mainDoc = join(home, ".config/devin/MAIN.md");
    try {
      const text = fs.readFileSync(mainDoc, "utf8").trim();
      if (text) sections.push(text);
    } catch {
      // Missing main document still allows project and skill delivery.
    }
  }
  if (sections.length > 0) {
    writeJson(additionalContext(`${sections.join("\n\n")}\n`, eventName));
  }
  return 0;
}

function main(): number {
  if (handleVersion(VERSION)) return 0;
  const command = programArgs();
  if (command[0] === "--antigravity") return antigravityContext(readEvent());
  if (command[0] === "--devin") return devinContext(readEvent());
  if (command[0] === "--active-ledger") return activeLedgerHook(command[1], readEvent());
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
