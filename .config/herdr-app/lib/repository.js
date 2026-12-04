// Match the Spaces sidebar: a space follows its first terminal's live folder.
export function spaceLocation(space, panes) {
  const tabs = new Set((space?.tabs ?? []).map(tab => tab.id));
  return { cwd: panes.find(pane => tabs.has(pane.tab) && pane.cwd)?.cwd || space?.folder,
    on: space?.machine ?? null };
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
      this.root = null;
      this.error = String(error);
    } finally {
      this.pending = false;
      this.checked = true;
    }
  }
}
