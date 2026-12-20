// Match the Spaces sidebar: a space follows its first terminal's live folder.
export function spaceLocation(space, panes) {
  const tabs = new Set((space?.tabs ?? []).map(tab => tab.id));
  return { cwd: panes.find(pane => tabs.has(pane.tab) && pane.cwd)?.cwd || space?.folder,
    on: space?.machine ?? null };
}

// Each view owns its waiting reads and counts the actual native calls, including
// Python fallbacks. Keep a slot free for a local folder when remote calls
// stall, or another folder when one checkout is slow. A skipped read must
// not cache a failure or a deadline.
export const superseded = new Error("Read superseded");

export function panelReads(exec, limit) {
  const active = [], waiting = new Set();
  function drain() {
    for (const read of waiting) {
      if (!read.current()) {
        waiting.delete(read);
        read.reject(superseded);
      } else if (active.length < limit && active.filter(key => key === read.source).length < limit - 1) {
        waiting.delete(read);
        read.start();
      }
    }
  }
  return current => (command, args, options) => new Promise((resolve, reject) => {
    const source = options.on ? null : options.cwd ?? current;
    waiting.add({ source, current: () => current(options), reject, async start() {
      active.push(source);
      try { resolve(await exec(command, args, options)); }
      catch (error) { reject(error); }
      finally { active.splice(active.indexOf(source), 1); drain(); }
    } });
    drain();
  });
}

// One Repository per folder and machine, so a revisited space reuses its answer.
export function repositoryFor(cache, location) {
  const key = JSON.stringify(location);
  if (!cache.has(key)) cache.set(key, new Repository(location));
  return cache.get(key);
}

export class Repository {
  constructor(location) {
    this.location = location;
    this.root = null;
    this.checked = false;
    this.pending = false;
    this.next = 0;
    this.error = null;
  }

  // The host may change space or terminal cwd before the next paint.
  matches(space, panes) {
    const { cwd, on } = spaceLocation(space, panes);
    return this.location.cwd === cwd && this.location.on === on;
  }

  async refresh(exec, now) {
    if (!this.location.cwd || this.pending || now < this.next) return;
    this.pending = true;
    this.next = now + 10000;
    try {
      const result = await exec("git", ["rev-parse", "--show-toplevel"], this.location);
      if (result.code !== 0 && !/not a git repository/i.test(result.stderr)) {
        throw new Error(result.stderr || "Cannot check this folder's repository");
      }
      this.root = result.code === 0 ? result.stdout.replace(/\r?\n$/, "") : null;
      this.error = null;
    } catch (error) {
      if (error === superseded) { this.next = 0; return; }
      this.root = null;
      this.error = String(error);
    } finally {
      this.pending = false;
    }
    this.checked = true;
  }
}
