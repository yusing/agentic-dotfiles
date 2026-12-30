import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const VERSION = "1.0.0";

// Raw tree changes include mode, both object IDs and the quoted path. Disabling
// rename detection gives the same ordering for the forward and reverse diffs.
function log(args: string[]): string {
  const result = spawnSync("git", [
    "log", "--no-color", "--no-decorate", "--no-show-signature", "--no-notes",
    "--raw", "--no-renames", "--no-abbrev", "--root", ...args,
  ], { encoding: "utf8" });
  if (result.status !== 0) throw new Error("cannot inspect local history: " + result.stderr);
  return result.stdout;
}

function words(summary: string): string[] {
  const clean = summary.replace(/[^a-z0-9]+/g, " ");
  const terms: string[] = [];
  for (const word of clean.split(" ")) {
    if (word && !/^(a|an|the|for|of|in|to|fix|correct|repair|add|handle)$/.test(word)
        && !terms.includes(word)) terms.push(word);
  }
  return terms;
}

function title(subject: string) {
  const plain = subject.toLowerCase().replace(/^\[claude\]\s*/, "");
  const target = plain.replace(/^(fixup|squash|amend)!\s+/, "");
  const summary = target.replace(/^[a-z]+(\([^)]*\))?!?:\s*/, "");
  const scope = /^[a-z]+\(([^)]+)\)/.exec(target);
  const fix = /^(fix|correct|repair|hotfix)\b/;
  return { target, summary, scope: scope ? scope[1] : "",
    corrective: target !== plain || fix.test(plain) || fix.test(summary) };
}

// Require an explicit correction and either identical summaries or at least
// two shared terms with 75% Dice overlap. A common scope alone isn't evidence.
function correction(candidate: ReturnType<typeof title>, prior: string): boolean {
  if (!candidate.corrective) return false;
  const previous = title(prior);
  if (candidate.scope && previous.scope && candidate.scope !== previous.scope) return false;
  if (candidate.target === previous.target || candidate.summary === previous.summary) return true;
  const left = words(candidate.summary);
  const right = words(previous.summary);
  const shared = left.filter(word => right.includes(word)).length;
  return shared >= 2 && 2 * shared >= 0.75 * (left.length + right.length);
}

function check(old: string, next: string): void {
  // Only a new single-parent commit extending HEAD. Amends replace HEAD;
  // fast-forwards, checkouts and pushes point at already reachable commits.
  const proposed = log(["-1", "-R", "--format=%P%n%s", next, "--not", "--all"]);
  if (!proposed.startsWith(old + "\n")) return;
  const lines = proposed.split("\n");
  const subject = title(lines[1]);
  const inverse = lines.slice(3).join("\n").replace(/\n$/, "");
  const local = log(["--no-merges", "--format=@%H %s", old, "--not", "--remotes"]);
  if (!local) return;
  for (const entry of local.split("\n@")) {
    const end = (entry + "\n").indexOf("\n");
    const header = entry.slice(0, end).replace(/^@/, "");
    const split = header.indexOf(" ");
    const prior = header.slice(split + 1);
    const changes = entry.slice(end + 2).replace(/\n$/, "");
    const undo = inverse !== "" && changes === inverse;
    if (!undo && !correction(subject, prior)) continue;
    const id = header.slice(0, 12);
    const action = undo ? "Drop the original commit" : "Fold the correction into it";
    console.error("git: " + (undo ? "exact revert of" : "similar fix for") +
      " unpublished " + id + " " + prior + "\n" + action + " before publishing.");
    process.exit(1);
  }
}

if (process.argv[2] === "--version") {
  console.log(VERSION);
} else if (process.argv[2] === "preparing") {
  for (const line of readFileSync(0, "utf8").split("\n")) {
    const fields = line.split(" ");
    if (fields.length === 3 && fields[2] === "HEAD"
        && /^[0-9a-f]+$/.test(fields[0]) && !/^0+$/.test(fields[0])
        && /^[0-9a-f]+$/.test(fields[1]) && !/^0+$/.test(fields[1])) {
      check(fields[0], fields[1]);
    }
  }
}
