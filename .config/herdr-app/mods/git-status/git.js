// Git runs on the space's machine. Paths are always passed as literal pathspecs.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "-c", "core.quotePath=false"];
const DIFF = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/"];

const BATCH = String.raw`
import concurrent.futures, json, subprocess, sys
def run(args):
    p = subprocess.run(["git", *args], capture_output=True)
    return dict(code=p.returncode, stdout=p.stdout.decode("utf-8", "replace"), stderr=p.stderr.decode("utf-8", "replace"))
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    print(json.dumps(list(pool.map(run, json.loads(sys.argv[1])["commands"])), separators=(",", ":")))
`;

const unavailablePython = new WeakMap();
async function python(exec, location, script, request) {
  let unavailable = unavailablePython.get(exec);
  if (!unavailable) unavailablePython.set(exec, unavailable = new Set());
  if (unavailable.has(location.on)) return null;
  let out;
  try { out = await exec("python3", ["-c", script, JSON.stringify(request)], location); }
  catch (error) {
    // A missing optional executable is not a failed Git read. Do not mistake
    // connection, timeout, permission or Python-script errors for absence.
    if (!/(?:python3|spawn|executable|program)[^\n]*(?:not found|no such file|cannot find|not recognized)|(?:not found|no such file|cannot find)[^\n]*python3/i.test(String(error))) throw error;
    unavailable.add(location.on); return null;
  }
  if (out.code === 127 || out.code === 9009) { unavailable.add(location.on); return null; }
  return out;
}

// Status, counts and refs are requested together. Ship them in one remote exec,
// retaining each Git operation's result/error and never batching mutations.
export function batchReads(exec) {
  const batches = new Map();
  return (command, args, location) => {
    if (command !== "git" || !location?.on || args[0] !== "--no-optional-locks") return exec(command, args, location);
    const key = JSON.stringify(location);
    let batch = batches.get(key);
    if (!batch) {
      batches.set(key, batch = []);
      Promise.resolve().then(async () => {
        batches.delete(key);
        try {
          const out = await python(exec, location, BATCH, { commands: batch.map(item => item.args) });
          const results = out ? JSON.parse(checked(out, "Remote Git reads"))
            : await Promise.all(batch.map(item => exec("git", item.args, location)));
          for (let i = 0; i < batch.length; i++) batch[i].resolve(results[i]);
        } catch (error) { for (const item of batch) item.reject(error); }
      });
    }
    return new Promise((resolve, reject) => batch.push({ args, resolve, reject }));
  };
}

async function result(exec, location, args, write = false) {
  return exec("git", [...(write ? [] : READ), "--literal-pathspecs", ...args], location);
}

function checked(output, operation) {
  if (output.code !== 0) throw new Error((output.stderr || output.stdout || `${operation} failed (exit ${output.code})`).trim());
  return output.stdout;
}

export async function status(exec, location) {
  const numstat = args => result(exec, location, args).catch(error => ({ code: 1, stdout: "", stderr: String(error) }));
  const [changes, staged, unstaged] = await Promise.all([
    result(exec, location, ["status", "--porcelain=v2", "--branch", "--no-ahead-behind", "-z", "--no-renames", "--untracked-files=all"]),
    numstat(["diff", "--cached", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"]),
    numstat(["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"]),
  ]);
  checked(changes, "Git status");
  let hash = null, branch = null;
  const files = [];
  for (const entry of changes.stdout.split("\0")) {
    if (entry.startsWith("# branch.oid ")) {
      const oid = entry.slice(13);
      hash = oid === "(initial)" ? null : oid;
    } else if (entry.startsWith("# branch.head ")) branch = entry.slice(14);
    else if (entry.startsWith("? ")) files.push({ path: entry.slice(2), index: "?", worktree: "?", untracked: true });
    else if (entry.startsWith("1 ") || entry.startsWith("u ")) {
      const fields = entry.split(" "), xy = fields[1].replaceAll(".", " ");
      files.push({ path: fields.slice(entry[0] === "u" ? 10 : 8).join(" "), index: xy[0], worktree: xy[1], untracked: false });
    }
  }
  // This marker is also a legal branch name, so resolve only the ambiguous case.
  if (branch === "(detached)") {
    const symbolic = await result(exec, location, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (symbolic.code !== 0 && symbolic.code !== 1) checked(symbolic, "Current branch");
    branch = symbolic.code === 0 ? symbolic.stdout.trim() : null;
  }
  const counts = new Map();
  for (const output of [staged, unstaged]) {
    if (output.code !== 0) continue;
    for (const entry of output.stdout.split("\0").filter(Boolean)) {
      const a = entry.indexOf("\t"), d = entry.indexOf("\t", a + 1);
      if (a < 0 || d < 0) continue;
      const path = entry.slice(d + 1), old = counts.get(path) ?? { add: 0, del: 0 };
      counts.set(path, { add: old.add + (Number(entry.slice(0, a)) || 0), del: old.del + (Number(entry.slice(a + 1, d)) || 0) });
    }
  }
  for (const file of files) Object.assign(file, counts.get(file.path));
  const failedStats = [staged, unstaged].find(output => output.code !== 0);
  return { files, head: hash, branch: branch || (hash ? hash.slice(0, 8) : "Unborn HEAD"),
    statsError: failedStats ? (failedStats.stderr || failedStats.stdout || "Cannot load change counts").trim() : null };
}

export async function branches(exec, location) {
  const out = checked(await result(exec, location, ["for-each-ref", "--sort=-committerdate", "--format=%(HEAD)%00%(refname)%00%(objectname:short)%00%(symref)%00%(committerdate:unix)%00%(upstream)%00%(upstream:track)%00%(worktreepath)", "refs/heads", "refs/remotes"]), "Branches");
  const rows = out.split("\n").filter(Boolean).map(line => {
    const [current, ref, hash, symref, timestamp, upstream = "", tracking = "", worktree = ""] = line.split("\0");
    const remote = ref.startsWith("refs/remotes/");
    return { current: current === "*", ref, name: ref.slice(remote ? 13 : 11), hash, remote, symref,
      timestamp: Number(timestamp), upstream, worktree, gone: tracking === "[gone]",
      ahead: Number(/ahead (\d+)/.exec(tracking)?.[1] ?? 0), behind: Number(/behind (\d+)/.exec(tracking)?.[1] ?? 0), behindBase: 0 };
  }).filter(branch => !branch.symref);
  const bases = ["refs/heads/main", "refs/heads/master"].filter(ref => rows.some(branch => branch.ref === ref));
  if (bases.length) {
    const counts = checked(await result(exec, location, ["for-each-ref",
      `--format=%(refname)%09${bases.map(ref => `%(ahead-behind:${ref})`).join("%09")}`, "refs/heads"]), "Branch divergence");
    const byRef = new Map(rows.map(branch => [branch.ref, branch]));
    for (const line of counts.split("\n").filter(Boolean)) {
      const [ref, ...values] = line.split("\t"), branch = byRef.get(ref);
      if (branch) branch.behindBase = Math.min(...values.map(value => Number(value.split(" ")[1])));
    }
  }
  return rows.sort((a, b) => Number(b.current) - Number(a.current) || (a.remote && b.remote ? a.ref.localeCompare(b.ref) : b.timestamp - a.timestamp || a.ref.localeCompare(b.ref)));
}

export async function commits(exec, location, ref, hasHead, limit = 100) {
  if (!ref && !hasHead) return [];
  const args = ["log", "--no-show-signature", "-n", String(limit), "--format=%H%x00%h%x00%an%x00%ar%x00%s"];
  if (ref) args.push(ref);
  args.push("--");
  const out = checked(await result(exec, location, args), "Commit history");
  const local = new Set(checked(await result(exec, location,
    ["rev-list", "-n", String(limit), ref || "HEAD", "--not", "--remotes", "--"]), "Commit reachability").trim().split("\n"));
  return out.split("\n").filter(Boolean).map(line => {
    const [id, short, author, age, subject] = line.split("\0");
    return { id, short, author, age, subject, remote: !local.has(id) };
  });
}

async function untrackedPatch(readTextFile, location, file) {
  const header = `diff --git ${JSON.stringify(`a/${file.path}`)} ${JSON.stringify(`b/${file.path}`)}\nNew file\n`;
  try {
    const text = await readTextFile(`${location.cwd}/${file.path}`, { on: location.on });
    if (text === null) return header + "Cannot preview this file (too large or unreadable)";
    if (text.includes("\0")) return header + "Binary file · no text diff";
    if (!text) return header + "Empty file";
    const lines = text.replace(/\n$/, "").split("\n");
    return header + [`@@ -0,0 +1,${lines.length} @@`, ...lines.map(line => `+${line}`),
      ...(text.endsWith("\n") ? [] : ["\\ No newline at end of file"])].join("\n");
  } catch (error) { return header + `Cannot preview this file: ${error}`; }
}

// A folder preview reads at most this many untracked files, and stops starting reads
// once their text reaches the size bound. Selecting a single file always reads it.
const UNTRACKED_PREVIEW_FILES = 50, UNTRACKED_PREVIEW_CHARS = 1 << 20;

export async function selectionDiff(exec, readTextFile, location, files, path, staged, checkCurrent) {
  const tracked = files.some(file => !file.untracked)
    ? checked(await result(exec, location, ["diff", ...(staged ? ["--cached"] : []), ...DIFF, "--", path]), "File diff") : "";
  const patches = [tracked.replace(/\n$/, "")];
  const untracked = staged ? [] : files.filter(file => file.untracked);
  const limit = Math.min(untracked.length, UNTRACKED_PREVIEW_FILES);
  let read = 0, size = 0;
  // Limit concurrent host file reads when the repository root is selected.
  while (read < limit && size < UNTRACKED_PREVIEW_CHARS) {
    checkCurrent?.();
    const batch = await Promise.all(untracked.slice(read, Math.min(read + 4, limit)).map(file => untrackedPatch(readTextFile, location, file)));
    read += batch.length; size += batch.reduce((sum, patch) => sum + patch.length, 0);
    patches.push(...batch);
  }
  const omitted = untracked.length - read;
  // Leads the preview so the note is seen before scrolling through the patches.
  if (omitted) patches.unshift(`${omitted} more untracked file${omitted === 1 ? " is" : "s are"} not previewed here. Select a file or a smaller folder to view ${omitted === 1 ? "it" : "them"}.`);
  return patches.filter(Boolean).join("\n") || "No changes in this view";
}

export async function commitDiff(exec, location, id) {
  return checked(await result(exec, location, ["show", "--format=medium", "--decorate=short", "--diff-merges=first-parent", ...DIFF, id, "--"]), "Commit diff");
}

// Compute the validator from the actual patch on the owning machine, not status,
// line counts or mtimes. Those can all stay identical while content changes.
// Python's stdlib keeps this one remote exec, including bounded untracked reads.
const PREVIEW = String.raw`
import hashlib, json, os, subprocess, sys
r = json.loads(sys.argv[1])
failed = False
patches = []
if r["args"]:
    p = subprocess.run(["git", *r["args"]], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if p.returncode:
        sys.stderr.buffer.write(p.stderr or p.stdout)
        sys.exit(p.returncode)
    patches.append(p.stdout.decode("utf-8", "replace").rstrip("\n"))
size = 0
read = 0
paths = r["untracked"]
while read < len(paths) and size < 1048576:
    for path in paths[read:read + 4]:
        header = "diff --git " + json.dumps("a/" + path, ensure_ascii=False) + " " + json.dumps("b/" + path, ensure_ascii=False) + "\nNew file\n"
        try:
            with open(path, "rb") as f:
                raw = f.read(1048577)
            if len(raw) > 1048576:
                patch = header + "Cannot preview this file (too large or unreadable)"
            else:
                text = raw.decode("utf-8")
                if "\0" in text:
                    patch = header + "Binary file · no text diff"
                elif not text:
                    patch = header + "Empty file"
                else:
                    lines = (text[:-1] if text.endswith("\n") else text).split("\n")
                    patch = header + "\n".join(["@@ -0,0 +1," + str(len(lines)) + " @@", *["+" + line for line in lines], *([] if text.endswith("\n") else ["\\ No newline at end of file"])])
        except OSError as e:
            patch = header + "Cannot preview this file: " + str(e)
            failed = True
        except UnicodeError:
            patch = header + "Cannot preview this file (invalid UTF-8)"
            failed = True
        patches.append(patch)
        size += len(patch.encode("utf-16-le")) // 2
        read += 1
omitted = r["total"] - read
if omitted:
    patches.insert(0, str(omitted) + " more untracked file" + (" is" if omitted == 1 else "s are") + " not previewed here. Select a file or a smaller folder to view " + ("it" if omitted == 1 else "them") + ".")
text = "\n".join(p for p in patches if p) or "No changes in this view"
digest = None if failed else hashlib.sha256(text.encode("utf-8")).hexdigest()
print(json.dumps({"digest": digest, **({"text": text} if failed or digest != r["previous"] else {}), **({"warning": "Some untracked files could not be read; showing the readable files."} if failed else {})}, ensure_ascii=False, separators=(",", ":")))
`;

export async function preview(exec, readTextFile, location, selected, files, staged, previous = null, checkCurrent) {
  const direct = async () => ({ text: selected.kind === "commit" ? await commitDiff(exec, location, selected.id)
    : await selectionDiff(exec, readTextFile, location, files, selected.path, staged, checkCurrent), digest: null });
  if (!location.on) return direct();
  const untracked = staged || selected.kind === "commit" ? [] : files.filter(file => file.untracked);
  const args = selected.kind === "commit" ? ["show", "--format=medium", "--decorate=short", "--diff-merges=first-parent", ...DIFF, selected.id, "--"]
    : files.some(file => !file.untracked) ? ["diff", ...(staged ? ["--cached"] : []), ...DIFF, "--", selected.path] : null;
  const out = await python(exec, location, PREVIEW, { args: args ? [...READ, "--literal-pathspecs", ...args] : null,
    untracked: untracked.slice(0, UNTRACKED_PREVIEW_FILES).map(file => file.path), total: untracked.length, previous });
  return out ? JSON.parse(checked(out, "Remote Git preview")) : direct();
}

export async function worktrees(exec, location) {
  const out = checked(await result(exec, location, ["worktree", "list", "--porcelain", "-z"]), "Worktrees");
  const root = checked(await result(exec, location, ["rev-parse", "--show-toplevel"]), "Worktree root").trim();
  const rows = [];
  for (const field of out.split("\0")) {
    if (field.startsWith("worktree ")) {
      const path = field.slice(9);
      rows.push({ path, name: path.split(/[\\/]/).pop(), branch: "", main: rows.length === 0, current: path === root });
    }
    else if (field.startsWith("branch ") && rows.length) rows[rows.length - 1].branch = field.slice(7).replace(/^refs\/heads\//, "");
    else if (field === "detached" && rows.length) rows[rows.length - 1].branch = "detached";
  }
  return rows;
}

export async function submodules(exec, location) {
  const root = checked(await result(exec, location, ["rev-parse", "--show-toplevel"]), "Repository root").trim();
  const output = await result(exec, location, ["config", "--file", `${root}/.gitmodules`, "--null", "--get-regexp", "^submodule\\..*\\.(path|url)$"]);
  if (output.code === 1) return [];
  const out = checked(output, "Submodules"), modules = new Map();
  for (const entry of out.split("\0").filter(Boolean)) {
    const separator = entry.indexOf("\n"), key = entry.slice(0, separator);
    const match = /^submodule\.(.*)\.(path|url)$/.exec(key);
    if (!match) continue;
    const item = modules.get(match[1]) ?? { name: match[1], path: "", url: "" };
    item[match[2]] = entry.slice(separator + 1);
    modules.set(item.name, item);
  }
  return [...modules.values()].filter(item => item.path);
}

const APPLY = String.raw`
import json, subprocess, sys
r = json.loads(sys.argv[1])
p = subprocess.run(["git", *r["args"]], input=r["patch"].encode("utf-8"), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
sys.stdout.buffer.write(p.stdout)
sys.stderr.buffer.write(p.stderr)
sys.exit(p.returncode)
`;

const REBASE = String.raw`
import json, os, subprocess, sys, tempfile
r = json.loads(sys.argv[1])
tmp = tempfile.mkdtemp(prefix="herdr-git-")
try:
    seq = os.path.join(tmp, "seq.py")
    ed = os.path.join(tmp, "ed.py")
    data = os.path.join(tmp, "spec.json")
    with open(data, "w", encoding="utf-8") as f:
        json.dump(r, f)
    with open(seq, "w", encoding="utf-8") as f:
        f.write(r["seqScript"])
    with open(ed, "w", encoding="utf-8") as f:
        f.write(r["edScript"])
    env = os.environ.copy()
    env["HERDR_REBASE_SPEC"] = data
    env["GIT_SEQUENCE_EDITOR"] = f'"{sys.executable}" "{seq}"'
    env["GIT_EDITOR"] = f'"{sys.executable}" "{ed}"'
    p = subprocess.run(["git", *r["args"]], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    sys.stdout.buffer.write(p.stdout)
    sys.stderr.buffer.write(p.stderr)
    sys.exit(p.returncode)
finally:
    for name in ("seq.py", "ed.py", "spec.json"):
        try:
            os.remove(os.path.join(tmp, name))
        except OSError:
            pass
    try:
        os.rmdir(tmp)
    except OSError:
        pass
`;

const SEQ_SCRIPT = String.raw`
import json, os, sys
with open(os.environ["HERDR_REBASE_SPEC"], encoding="utf-8") as f:
    spec = json.load(f)
todo = sys.argv[1]
with open(todo, encoding="utf-8") as f:
    lines = f.readlines()
mode = spec["mode"]
def match_hash(token, full):
    return len(token) >= 4 and full.startswith(token)
if mode in ("reword", "drop", "fixup", "squash"):
    target = spec["target"]
    out = []
    changed = False
    for line in lines:
        parts = line.split()
        if len(parts) >= 2 and parts[0] == "pick" and match_hash(parts[1], target):
            out.append(mode + line[4:])
            changed = True
        else:
            out.append(line)
    if not changed:
        sys.stderr.write(f"Commit {target[:8]} not found in rebase todo\n")
        sys.exit(1)
    lines = out
elif mode == "reorder":
    order = spec["order"]
    picks = []
    rest = []
    for line in lines:
        parts = line.split()
        if len(parts) >= 2 and parts[0] == "pick":
            picks.append((parts[1], line))
        elif line.strip() and not line.lstrip().startswith("#"):
            rest.append(line)
    by_full = {}
    used = set()
    for full in order:
        for idx, (abbr, line) in enumerate(picks):
            if idx not in used and match_hash(abbr, full):
                by_full[full] = line
                used.add(idx)
                break
    if len(by_full) != len(order):
        sys.stderr.write("Could not match commits in rebase todo\n")
        sys.exit(1)
    remaining = [line for idx, (_, line) in enumerate(picks) if idx not in used]
    lines = [by_full[full] for full in order] + remaining + rest
with open(todo, "w", encoding="utf-8") as f:
    f.writelines(lines)
`;

const ED_SCRIPT = String.raw`
import json, os, sys
with open(os.environ["HERDR_REBASE_SPEC"], encoding="utf-8") as f:
    spec = json.load(f)
msg = spec.get("message")
if msg is not None:
    with open(sys.argv[1], "w", encoding="utf-8") as f:
        f.write(msg)
`;

async function applyPatch(exec, location, patch, extraArgs, label) {
  const args = ["--literal-pathspecs", "apply", ...extraArgs, "-"];
  const out = await python(exec, location, APPLY, { args, patch });
  if (out) { checked(out, label); return; }
  checked(await exec("sh", ["-c", 'patch="$1"; shift; printf "%s" "$patch" | git "$@"', "git-apply", patch, ...args], location), label);
}

export async function stage(exec, location, path) {
  checked(await result(exec, location, ["add", "-A", "--", path], true), "Stage file");
}

export async function stagePatch(exec, location, patch) {
  await applyPatch(exec, location, patch, ["--cached", "--unidiff-zero", "--recount"], "Stage patch");
}

export async function unstagePatch(exec, location, patch) {
  await applyPatch(exec, location, patch, ["--cached", "-R", "--unidiff-zero", "--recount"], "Unstage patch");
}

export async function discardPatch(exec, location, patch) {
  await applyPatch(exec, location, patch, ["-R", "--unidiff-zero", "--recount"], "Discard patch");
}

export async function discard(exec, location, files, path, { includeStaged = false, hasHead = true } = {}) {
  const trackedWorktree = files.filter(file => !file.untracked && file.worktree !== " ");
  const trackedStaged = files.filter(file => !file.untracked && file.index !== " ");
  const untracked = files.filter(file => file.untracked);
  if (includeStaged && trackedStaged.length) {
    if (hasHead) {
      const addedOnly = trackedStaged.filter(file => file.index === "A");
      const existing = trackedStaged.filter(file => file.index !== "A");
      if (existing.length) checked(await result(exec, location, ["restore", "--staged", "--worktree", "--", ...existing.map(file => file.path)], true), "Discard staged changes");
      if (addedOnly.length) checked(await result(exec, location, ["rm", "--force", "-r", "--", ...addedOnly.map(file => file.path)], true), "Discard added files");
    } else {
      checked(await result(exec, location, ["rm", "--force", "-r", "--", ...trackedStaged.map(file => file.path)], true), "Discard staged files");
    }
    const unstagedOnly = trackedWorktree.filter(file => file.index === " ");
    if (unstagedOnly.length) checked(await result(exec, location, ["restore", "--worktree", "--", ...unstagedOnly.map(file => file.path)], true), "Discard changes");
  } else if (trackedWorktree.length) {
    checked(await result(exec, location, ["restore", "--worktree", "--", path], true), "Discard changes");
  }
  if (untracked.length) {
    checked(await result(exec, location, ["clean", "-fd", "--", path], true), "Clean untracked files");
  }
}

export async function pull(exec, location) {
  checked(await result(exec, location, ["pull"], true), "Pull");
}

export async function push(exec, location, { forceWithLease = false, setUpstream = null } = {}) {
  const args = ["push"];
  if (forceWithLease) args.push("--force-with-lease");
  if (setUpstream) args.push("-u", setUpstream.remote, setUpstream.branch);
  checked(await result(exec, location, args, true), forceWithLease ? "Force push" : "Push");
}

export async function fetchAll(exec, location) {
  checked(await result(exec, location, ["fetch", "--all", "--prune"], true), "Fetch");
}

export async function unstage(exec, location, path, hasHead) {
  const args = hasHead ? ["restore", "--staged", "--", path] : ["rm", "--cached", "--force", "-r", "--", path];
  checked(await result(exec, location, args, true), "Unstage file");
}

export async function commit(exec, location, message, { body = "", amend = false } = {}) {
  const args = ["commit"];
  if (amend) args.push("--amend");
  const trimmedBody = body.trim();
  if (message) {
    args.push("-m", message);
    if (trimmedBody) args.push("-m", trimmedBody);
  } else if (amend) {
    args.push("--no-edit");
  }
  checked(await result(exec, location, args, true), amend ? "Amend commit" : "Commit");
}

export async function commitMessage(exec, location, ref = "HEAD") {
  const out = checked(await result(exec, location, ["show", "-s", "--format=%s%x00%b", ref, "--"]), "Commit message");
  const [subject = "", body = ""] = out.split("\0");
  return { subject: subject.trim(), body: body.replace(/\n+$/, "") };
}

const OP_CHECK = String.raw`
import os, subprocess, sys
p = subprocess.run(["git", "rev-parse", "--git-dir"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
if p.returncode != 0:
    sys.exit(0)
g = p.stdout.strip()
if os.path.exists(os.path.join(g, "rebase-merge")) or os.path.exists(os.path.join(g, "rebase-apply")):
    print("rebase")
elif os.path.exists(os.path.join(g, "MERGE_HEAD")):
    print("merge")
elif os.path.exists(os.path.join(g, "CHERRY_PICK_HEAD")):
    print("cherry-pick")
elif os.path.exists(os.path.join(g, "REVERT_HEAD")):
    print("revert")
`;

export async function operation(exec, location) {
  const py = await python(exec, location, OP_CHECK, {});
  if (py && py.code === 0) {
    const found = py.stdout.trim();
    return ["rebase", "merge", "cherry-pick", "revert"].includes(found) ? found : null;
  }
  const checks = [
    ["MERGE_HEAD", "merge"],
    ["CHERRY_PICK_HEAD", "cherry-pick"],
    ["REVERT_HEAD", "revert"],
  ];
  const results = await Promise.all(checks.map(([ref]) => result(exec, location, ["rev-parse", "--verify", "--quiet", ref]).catch(() => ({ code: 1, stdout: "", stderr: "" }))));
  for (let i = 0; i < checks.length; i++) {
    if (results[i].code === 0 && /^[0-9a-f]{40,64}$/i.test(results[i].stdout.trim())) return checks[i][1];
  }
  return null;
}

export async function continueOperation(exec, location, op) {
  checked(await result(exec, location, ["-c", "core.editor=true", op, "--continue"], true), `Continue ${op}`);
}

export async function abortOperation(exec, location, op) {
  checked(await result(exec, location, [op, "--abort"], true), `Abort ${op}`);
}

export async function skipOperation(exec, location, op) {
  checked(await result(exec, location, [op, "--skip"], true), `Skip ${op}`);
}

async function rebaseBase(exec, location, oldestId) {
  const parent = await result(exec, location, ["rev-parse", "--verify", "--quiet", `${oldestId}^`]);
  return parent.code === 0 && parent.stdout.trim() ? parent.stdout.trim() : "--root";
}

async function runInteractiveRebase(exec, location, oldestId, spec, label) {
  const base = await rebaseBase(exec, location, oldestId);
  const range = base === "--root" ? "HEAD" : `${base}..HEAD`;
  const merges = checked(await result(exec, location, ["rev-list", "--merges", range, "--"]), label).trim();
  if (merges) throw new Error(`Cannot ${label.toLowerCase()} across merge commits.`);
  const args = ["rebase", "-i", base];
  const out = await python(exec, location, REBASE, { args, ...spec, seqScript: SEQ_SCRIPT, edScript: ED_SCRIPT });
  if (!out) throw new Error("Interactive rebase requires python3 on the repository's machine.");
  checked(out, label);
}

export async function rewordCommit(exec, location, id, subject, body = "", isHead = false) {
  const trimmedSubject = subject.trim();
  if (!trimmedSubject) throw new Error("Commit message cannot be empty.");
  if (isHead) {
    await commit(exec, location, trimmedSubject, { body, amend: true });
    return;
  }
  const fullMessage = body.trim() ? `${trimmedSubject}\n\n${body.trim()}\n` : `${trimmedSubject}\n`;
  await runInteractiveRebase(exec, location, id, { mode: "reword", target: id, message: fullMessage }, "Reword commit");
}

export async function dropCommit(exec, location, id) {
  await runInteractiveRebase(exec, location, id, { mode: "drop", target: id }, "Drop commit");
}

export async function squashCommit(exec, location, id, parentId, mode = "fixup") {
  if (!parentId) throw new Error("Cannot squash or fixup the root commit.");
  await runInteractiveRebase(exec, location, parentId, { mode, target: id }, mode === "squash" ? "Squash commit" : "Fixup commit");
}

export async function reorderCommits(exec, location, commitIdsNewestFirst, fromIndex, toIndex) {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= commitIdsNewestFirst.length || toIndex >= commitIdsNewestFirst.length) return;
  const maxIndex = Math.max(fromIndex, toIndex);
  const slice = commitIdsNewestFirst.slice(0, maxIndex + 1);
  const [moved] = slice.splice(fromIndex, 1);
  slice.splice(toIndex, 0, moved);
  const oldestId = commitIdsNewestFirst[maxIndex];
  const orderOldestFirst = [...slice].reverse();
  await runInteractiveRebase(exec, location, oldestId, { mode: "reorder", order: orderOldestFirst }, "Reorder commits");
}

export async function cherryPick(exec, location, id) {
  checked(await result(exec, location, ["cherry-pick", id], true), "Cherry-pick commit");
}

export async function revertCommit(exec, location, id) {
  checked(await result(exec, location, ["revert", "--no-edit", id], true), "Revert commit");
}

export async function resetTo(exec, location, id, mode = "mixed") {
  if (!["soft", "mixed", "hard"].includes(mode)) throw new Error(`Unsupported reset mode: ${mode}`);
  checked(await result(exec, location, ["reset", `--${mode}`, id], true), `Reset (${mode})`);
}

export async function checkout(exec, location, branch) {
  const args = ["switch", ...(branch.remote ? ["--track"] : []), "--", branch.name];
  checked(await result(exec, location, args, true), "Checkout branch");
}

export async function createBranch(exec, location, name, startPoint = null) {
  const args = ["switch", "-c", name];
  if (startPoint) args.push(startPoint);
  checked(await result(exec, location, args, true), "Create branch");
}

export async function deleteBranch(exec, location, branch, force = false) {
  if (branch.remote) {
    const slash = branch.name.indexOf("/");
    if (slash < 1) throw new Error(`Invalid remote branch: ${branch.name}`);
    checked(await result(exec, location, ["push", branch.name.slice(0, slash), "--delete", branch.name.slice(slash + 1)], true), "Delete remote branch");
    return;
  }
  checked(await result(exec, location, ["branch", force ? "-D" : "-d", "--", branch.name], true), "Delete branch");
}

export async function renameBranch(exec, location, oldName, newName) {
  checked(await result(exec, location, ["branch", "-m", "--", oldName, newName], true), "Rename branch");
}

export async function mergeBranch(exec, location, ref) {
  checked(await result(exec, location, ["merge", "--no-edit", ref], true), "Merge branch");
}

export async function rebaseBranch(exec, location, ref) {
  checked(await result(exec, location, ["rebase", ref], true), "Rebase branch");
}

export async function setUpstream(exec, location, branchName, upstream) {
  const args = upstream
    ? ["branch", `--set-upstream-to=${upstream}`, "--", branchName]
    : ["branch", "--unset-upstream", "--", branchName];
  checked(await result(exec, location, args, true), upstream ? "Set upstream" : "Unset upstream");
}

export async function addWorktree(exec, location, path, branch = "", createNew = false) {
  const args = ["worktree", "add"];
  if (createNew && branch) args.push("-b", branch, "--", path);
  else if (branch) args.push("--", path, branch);
  else args.push("--detach", "--", path);
  checked(await result(exec, location, args, true), "Add worktree");
}

export async function removeWorktree(exec, location, path, force = false) {
  const args = ["worktree", "remove", ...(force ? ["--force"] : []), "--", path];
  checked(await result(exec, location, args, true), "Remove worktree");
}

export async function pruneWorktrees(exec, location) {
  checked(await result(exec, location, ["worktree", "prune"], true), "Prune worktrees");
}
