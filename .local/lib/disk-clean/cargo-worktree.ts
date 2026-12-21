import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { cargoTarget, targetKey, ownerFile, targetFlock } from "./rust-cache";

const VERSION = "2.0.0";

function prepare(manifest: string, target: string): void {
  if (realpathSync(target) !== target || lstatSync(target).uid !== process.getuid!())
    throw new Error("Refusing unsafe worktree target: " + target);
  const owner = join(target, ownerFile);
  if (!lstatSync(owner, { throwIfNoEntry: false })) {
    const cwd = dirname(manifest);
    const git = (...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });
    const root = git("rev-parse", "--show-toplevel");
    if (root.status === 0) {
      const worktree = root.stdout.replace(/\n$/, "");
      const list = git("worktree", "list", "--porcelain", "-z");
      if (list.status === 0 && list.stdout.startsWith("worktree ")) {
        const [first, type] = list.stdout.split("\0", 2);
        if (first.slice(9) !== worktree) {
          // For an absorbed submodule Git lists its administration directory, not
          // the checkout containing the workspace manifest.
          const primary = type === "bare" ? undefined : git("-C", first.slice(9), "rev-parse", "--show-toplevel");
          const primaryRoot = primary?.status === 0 ? primary.stdout.replace(/\n$/, "") : undefined;
          if ((!primary || primary.status === 0) && primaryRoot !== worktree && targetFlock(9, 2)) {
            if (!lstatSync(owner, { throwIfNoEntry: false })) {
              // Upgrade an existing target only when Cargo identifies it as one.
              if (readdirSync(target).length !== 0 && !cargoTarget(target)) return;
              writeFileSync(owner, JSON.stringify({ worktree, manifest }), { flag: "wx" });
            }
          }
        }
      }
    }
  }
  // fd 9 belongs to the calling shell and remains open across exec of Cargo.
  if (!targetFlock(9, 1)) throw new Error("Cannot pin worktree cache");
}

if (process.argv[2] === "--version") console.log(VERSION);
else {
  const manifest = process.argv[2];
  const target = join(homedir(), ".cache/rust/targets", targetKey(manifest));
  prepare(manifest, target);
  console.log("build.target-dir=" + JSON.stringify(target).replaceAll("\x7f", "\u007f"));
}
