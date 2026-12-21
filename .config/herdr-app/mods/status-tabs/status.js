import { superseded } from "./repository.js";

const METRICS = ["cpu", "gpu", "ram", "disk", "net"];
const CONSUMED = new Set(["cpu", "gpu", "ram", "disk"]);

export class StatusItems {
  constructor(script, machine = null) {
    this.script = script;
    this.machine = machine;
    this.metricsBatch = true;
    this.items = [
      ...["codex", "claude"].map(name => ({ name, interval: 180000, timeout: 10 })),
      ...METRICS.map(name => ({ name, interval: 5000, timeout: 2 })),
    ].map(item => ({ ...item, next: 0, pending: false, value: "" }));
  }

  async refresh(exec, now) {
    const due = this.items.filter(item => !item.pending && now >= item.next);
    const metrics = due.filter(item => METRICS.includes(item.name));
    const groups = due.filter(item => !this.metricsBatch || !metrics.includes(item)).map(item => [item]);
    if (this.metricsBatch && metrics.length) groups.push(metrics);
    await Promise.all(groups.map(async items => {
      for (const item of items) { item.pending = true; item.next = now + item.interval; }
      try {
        const name = items.length > 1 ? "metrics" : items[0].name;
        // Resolve HOME on the selected machine, never reuse the app host's home there.
        const args = this.machine === null ? [this.script, name]
          : ["-c", 'exec sh "$HOME/.config/herdr-app/status.sh" "$1"', "herdr-status", name];
        const result = await exec("sh", args, { on: this.machine, timeout: items[0].timeout * 1000 });
        // Remote helpers may be deployed independently of the app's mods.
        if (name === "metrics" && result.code === 2 && result.stderr.includes("unknown module: metrics")) {
          this.metricsBatch = false;
          for (const item of items) { item.pending = false; item.next = now; }
          await this.refresh(exec, now);
          return;
        }
        const values = new Map(result.stdout.split("\n").filter(line => line.includes("\t"))
          .map(line => { const at = line.indexOf("\t"); return [line.slice(0, at), line.slice(at + 1).trim()]; }));
        for (const item of items) item.value = result.code !== 0 ? "" : items.length > 1 ? values.get(item.name) ?? "" : result.stdout.trim();
      } catch (error) {
        for (const item of items) {
          if (error === superseded) item.next = 0;
          else item.value = "";
        }
      } finally {
        for (const item of items) item.pending = false;
      }
    }));
  }

  values() {
    return this.items.filter(item => item.value).map(item => ({ name: item.name, text: item.value }));
  }
}

export function statusParts(address, terminals, values, date) {
  const terminal = terminals.find(terminal => terminal.address === address);
  const application = terminal?.foreground?.argv?.[0] || terminal?.foreground?.name || terminal?.program?.name;
  const pad = value => String(value).padStart(2, "0");
  const clock = `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return [
    ...(application ? [{ text: ` ${application.split(/[\\/]/).pop()}`, color: terminal.status || "foreground" }] : []),
    ...values.map(({ name, text }) => {
      if (name === "net") return { text, color: "accent" };
      const percentages = [...text.matchAll(/(\d+(?:\.\d+)?)%/g)].map(match => Number(match[1]));
      const tempMatch = text.match(/(\d+(?:\.\d+)?)°C/);
      const temp = tempMatch ? Number(tempMatch[1]) : null;
      if (!percentages.length && temp === null) return { text, color: "muted" };
      let severity = 0;
      if (percentages.length) {
        const value = CONSUMED.has(name) ? percentages[0] : Math.min(...percentages);
        // AI quotas show remaining capacity; system metrics show consumed capacity.
        const consumed = CONSUMED.has(name) ? value : 100 - value;
        severity = consumed >= 90 ? 2 : consumed >= 70 ? 1 : 0;
      }
      if (temp !== null) {
        const tempSeverity = temp >= 85 ? 2 : temp >= 70 ? 1 : 0;
        severity = Math.max(severity, tempSeverity);
      }
      return { text, color: severity === 2 ? "ansi1" : severity === 1 ? "ansi3" : "ansi2" };
    }),
    { text: clock, color: "foreground" },
  ];
}

// Git reads that write nothing under .git (index lock, fsmonitor cookie).
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];

// Lines added and removed against HEAD (the index before a first commit). As in
// 2code's switch, up to 50 untracked text files count as added lines.
export async function changeCounts(exec, readTextFile, root, on, checkCurrent) {
  const head = await exec("git", [...READ, "rev-parse", "--verify", "HEAD"], { cwd: root, on });
  const [numstat, untracked] = await Promise.all([
    exec("git", [...READ, "diff", ...(head.code === 0 ? ["HEAD"] : ["--cached"]), "--numstat"], { cwd: root, on }),
    exec("git", [...READ, "ls-files", "--others", "--exclude-standard", "-z"], { cwd: root, on }),
  ]);
  if (numstat.code !== 0) throw new Error(numstat.stderr || "Cannot read changes");
  let add = 0, del = 0;
  for (const line of numstat.stdout.split("\n")) {
    const [added, deleted] = line.split("\t");
    add += Number(added) || 0; del += Number(deleted) || 0;
  }
  if (untracked.code === 0) {
    const paths = untracked.stdout.split("\0").filter(Boolean).slice(0, 50);
    for (let index = 0; index < paths.length; index += 8) {
      checkCurrent?.();
      const texts = await Promise.all(paths.slice(index, index + 8).map(path =>
        readTextFile(`${root}/${path}`, { on }).catch(() => null)));
      for (const text of texts) {
        if (text && !text.includes("\0")) add += text.split("\n").length - Number(text.endsWith("\n"));
      }
    }
  }
  return { add, del };
}
