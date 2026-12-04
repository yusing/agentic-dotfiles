// Shape shared by agent-work-watch (producer) and the Herdr Work pane (consumer).
export const statuses = ["pending", "active", "blocked", "done"] as const;
export type Status = typeof statuses[number];
export interface Line { id: string; outcome: string; status: Status }
export interface Task {
  /** Task file name without `.json`; unique on the source. */
  file: string;
  /** The task's absolute directory, or "" when the file does not name one. */
  project: string;
  /** Client label taken from the file name prefix, such as codex or claude. */
  owner: string;
  title: string;
  status: Status;
  note: string;
  lines: Line[];
  /** Task file modification time in milliseconds. */
  updated: number;
  dismissed: boolean;
  /** Why the file is malformed; "" for a valid file. */
  problem: string;
}
export interface Snapshot { version: 1; token: string; dir: string; tasks: Task[] }

export const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const isStatus = (value: unknown): value is Status => statuses.includes(value as Status);
const isString = (value: unknown): value is string => typeof value === "string";

export function parseSnapshot(value: unknown): Snapshot {
  const snapshot = value as Snapshot;
  if (!snapshot || snapshot.version !== 1 || !isString(snapshot.token) || !isString(snapshot.dir) || !Array.isArray(snapshot.tasks)
    || snapshot.tasks.some(t => !t || ![t.file, t.project, t.owner, t.title, t.note, t.problem].every(isString) || !FILE_NAME.test(t.file)
      || !isStatus(t.status) || typeof t.dismissed !== "boolean" || !Number.isFinite(t.updated) || !Array.isArray(t.lines)
      || t.lines.some(l => !l || !isString(l.id) || !isString(l.outcome) || !isStatus(l.status)))) {
    throw new Error("Invalid work response. Check agent-work-watch versions on the source and viewer.");
  }
  return snapshot;
}

/** Reads one task file's JSON, flagging malformed fields instead of dropping the task. */
export function readTask(file: string, value: unknown, updated: number, dismissed: boolean): Task {
  const problems: string[] = [];
  const record = value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  if (record !== value) problems.push("not a JSON object");
  const field = <T>(name: string, valid: (v: unknown) => v is T, fallback: T, optional = false): T => {
    const v = record[name];
    if (valid(v)) return v;
    if (!(optional && v === undefined) && record === value) problems.push(`invalid ${name}`);
    return fallback;
  };
  const title = field("title", (v): v is string => isString(v) && v.trim() !== "", file);
  const project = field("cwd", (v): v is string => isString(v) && v.startsWith("/"), "");
  const status = field("status", isStatus, "blocked");
  const note = field("note", isString, "", true);
  const rawLines = field("lines", (v): v is unknown[] => Array.isArray(v), [], true);
  const lines: Line[] = [];
  rawLines.forEach((raw, index) => {
    const l = raw as Record<string, unknown> | null;
    if (l && isString(l.id) && isString(l.outcome) && isStatus(l.status)) lines.push({ id: l.id, outcome: l.outcome, status: l.status });
    else problems.push(`invalid line ${l && isString(l.id) ? l.id : `#${index + 1}`}`);
  });
  return { file, project, owner: file.split("-")[0], title, status, note, lines, updated, dismissed, problem: problems.join(", ") };
}
