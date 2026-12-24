import * as fs from "fs";
import { at, handleVersion, isRecord, programArgs, readEvent, runMain, writeJson } from "./lib/hook_runtime.ts";
import { eventSessionId, sessionTaskFiles, taskDirectory } from "./lib/session_scope.ts";

export const VERSION = "3.7.0";
// Task files live outside repositories, where the Herdr Work pane's watcher
// reads them. Agents address theirs with $CODEX_SESSION_ID, the root session id
// that hooks receive as session_id; extra tasks in one session add -2, -3, ...
const TASK_FIELDS = ["title", "cwd", "status", "note", "constraints", "resume", "lines"];
const LINE_FIELDS = ["id", "outcome", "source", "status", "evidence"];
const STATUSES = ["pending", "active", "blocked", "done"];

export { taskDirectory };

export function taskFiles(event: Record<string, unknown>, client = "codex"): string[] {
  return sessionTaskFiles(client, eventSessionId(event));
}

function entryLabel(entry: unknown, index: number): string {
  if (isRecord(entry) && typeof entry.id === "string" && entry.id.trim().length > 0) {
    return entry.id.trim();
  }
  return `#${index + 1}`;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function stringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function unknownFields(record: Record<string, unknown>, allowed: string[]): string[] {
  return Object.keys(record).filter((name) => !allowed.includes(name));
}

function problems(task: Record<string, unknown>): string[] {
  const found: string[] = [];
  const extra = unknownFields(task, TASK_FIELDS);
  if (extra.length > 0) {
    found.push(
      `the task has fields the task file does not define: ${extra.join(", ")}. Remove them and keep only ` +
        'current requirements in "constraints" and live handoff details in "resume"',
    );
  }
  if (task.status !== undefined && !STATUSES.includes(task.status as string)) {
    found.push(`the task status must be one of ${STATUSES.join(", ")}`);
  }
  if (task.constraints !== undefined && !stringArray(task.constraints)) {
    found.push('"constraints" must be an array of strings');
  }
  // Stop also checks older, numbered files. Their saved arrays must not trap a later turn.
  if (task.resume !== undefined && !nonEmpty(task.resume) && !stringArray(task.resume)) {
    found.push('use one non-empty string for "resume" or omit it');
  }
  const lines = (task.lines ?? []) as unknown[];
  const malformed: string[] = [];
  const extraLineFields: string[] = [];
  const unsourced: string[] = [];
  const unevidenced: string[] = [];
  const active: string[] = [];
  const unfinished: string[] = [];
  lines.forEach((line: unknown, index: number) => {
    const label = entryLabel(line, index);
    if (!isRecord(line)) {
      malformed.push(label);
      return;
    }
    if (!nonEmpty(line.id) || !nonEmpty(line.outcome) || !STATUSES.includes(line.status as string)) {
      malformed.push(label);
    }
    const extraFields = unknownFields(line, LINE_FIELDS);
    if (extraFields.length > 0) {
      extraLineFields.push(`${label} (${extraFields.join(", ")})`);
    }
    if (!nonEmpty(line.source)) {
      unsourced.push(label);
    }
    const statusStr = typeof line.status === "string" ? line.status.toLowerCase() : "";
    if (
      (statusStr === "done" ||
        statusStr === "blocked" ||
        statusStr === "completed" ||
        statusStr === "complete" ||
        statusStr === "finished") &&
      !nonEmpty(line.evidence)
    ) {
      unevidenced.push(label);
    }
    if (line.status === "active") {
      active.push(label);
    }
    if (line.status === "pending" || line.status === "active") {
      unfinished.push(label);
    }
  });
  if (malformed.length > 0) {
    found.push(
      `lines ${malformed.join(", ")} need an "id", an "outcome", and a "status" of ${STATUSES.join(", ")} (valid shape: {"id":"L1","outcome":"...","source":"...","status":"done","evidence":"..."})`,
    );
  }
  if (extraLineFields.length > 0) {
    found.push(
      `lines ${extraLineFields.join(", ")} have fields a line does not define. Keep ` +
        `${LINE_FIELDS.join(", ")}. Use "evidence" for the current proof or blocker`,
    );
  }
  if (unsourced.length > 0) {
    found.push(
      `lines ${unsourced.join(", ")} lack a source. Cite the user's still-applicable words, a project ` +
        "document, or a tracker item in each line's \"source\"",
    );
  }
  if (unevidenced.length > 0) {
    found.push(
      `lines ${unevidenced.join(", ")} are done or blocked without "evidence". Record the check or ` +
        "observation that proved the outcome, or the reason it stopped, or set the status the evidence supports",
    );
  }
  if (active.length > 1) {
    found.push(
      `lines ${active.join(", ")} are all "active". Keep at most one line "active" for the ` +
        'outcome currently in progress and set queued or unstarted lines to "pending"',
    );
  }
  if (task.status === "done" && unfinished.length > 0) {
    found.push(
      `task status is "done" while lines ${unfinished.join(", ")} are still unfinished. ` +
        'Finish or block those lines with "evidence", or set the task status to "active" or "blocked"',
    );
  }
  return found;
}

function block(reason: string): Record<string, unknown> {
  return { decision: "block", reason };
}

function unfinishedLines(task: Record<string, unknown>): string[] {
  if (task.status === "blocked" || task.status === "done") {
    return [];
  }
  return ((task.lines ?? []) as Record<string, unknown>[])
    .filter((line) => line.status === "pending" || line.status === "active")
    .map((line) => (line.id as string).trim());
}

type Check = { malformed?: Record<string, unknown>; resume?: Record<string, unknown> };

function checkTask(file: string): Check {
  let task: unknown;
  try {
    task = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch (error) {
    return { malformed: block(`Task file ${file} is not valid JSON: ${String(error)}. Fix it before stopping.`) };
  }
  if (!isRecord(task) || (task.lines !== undefined && !Array.isArray(task.lines))) {
    return {
      malformed: block(`Task file ${file} must be a JSON object whose "lines" is an array. Fix it before stopping.`),
    };
  }
  const found = problems(task);
  if (found.length > 0) {
    return { malformed: block(`Task file ${file}: ${found.join("; ")}. Fix it before stopping.`) };
  }
  // A final message is the only one that stays on screen, so an answer to a
  // question asked during work ends the turn. Continuing resumes that work.
  const unfinished = unfinishedLines(task);
  if (unfinished.length > 0) {
    return {
      resume: block(
        `Task file ${file} has unfinished lines ${unfinished.join(", ")}. If this turn ended to answer a ` +
          "question or report status, continue the work now. If the work cannot proceed without the user, " +
          'or the user asked you to stop, record the reason in the task file and set its status to "blocked" before stopping.',
      ),
    };
  }
  return {};
}

export function responseFor(event: unknown, client = "codex"): Record<string, unknown> | undefined {
  if (!isRecord(event)) {
    return undefined;
  }
  const checks = taskFiles(event, client).map(checkTask);
  return checks.find((check) => check.malformed)?.malformed ?? checks.find((check) => check.resume)?.resume;
}

function parseClient(): string | undefined {
  const args = programArgs();
  let client = "codex";
  for (let index = 0; index < args.length; index += 1) {
    const arg = at(args, index) ?? "";
    if (arg === "--client") {
      const value = at(args, index + 1);
      if (value === undefined || value.trim().length === 0) {
        process.stderr.write("ledger_stop_gate: --client requires a value\n");
        return undefined;
      }
      client = value.trim();
      index += 1;
      continue;
    }
    process.stderr.write("ledger_stop_gate: unknown option: " + arg + "\n");
    return undefined;
  }
  return client;
}

function main(): number {
  if (handleVersion(VERSION)) {
    return 0;
  }
  const client = parseClient();
  if (client === undefined) {
    return 2;
  }
  const response = responseFor(readEvent(), client);
  if (response !== undefined) {
    writeJson(response);
  }
  return 0;
}

runMain("ledger_stop_gate", main);
