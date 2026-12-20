import { View, div, svg } from "gpui-kit";
import { Button, h_flex } from "gpui-base";
import { spaces, panes, run, theme, layout, settings, home, focused, terminals, exec, readTextFile, props } from "herdr";
import { StatusItems, statusParts, changeCounts } from "./status.js";
import { panelReads, repositoryFor, spaceLocation, superseded } from "./repository.js";
import { sidePanel, sidePanelShows } from "./layout.js";

// The side panels the switch toggles, in order. "changes" is the Git panel.
const PANELS = [
  ["files", "Files", "mods/2code/icons/folder.svg"],
  ["work", "Work", "mods/work-board/work.svg"],
  ["plane", "Plane", "mods/plane/plane.svg"],
  ["openproject", "OpenProject", "mods/openproject/openproject.svg"],
  ["changes", "Git", "mods/2code/icons/git-branch.svg"],
];
const WIDTHS = { work: 368, plane: 420, openproject: 420, files: 368, changes: 760 };
const stop = (_e, cx) => cx.stop_propagation();

// Two parts of the personal layout. `part: "switch"` is 2code's segmented switch
// at the top of the side panel (Git with its +/- line counts). The default part
// is the status line under the terminal; it stays mounted while the side panel
// is closed, so it also keeps each space's panel and each panel's width.
export default class StatusBar extends View {
  init(_props, cx) {
    // Herdr passes the layout block's props through props(), as 2code reads them.
    this.part = props()?.part === "switch" ? "switch" : "status";
    if (this.part === "switch") {
      this.reads = panelReads(exec, 2);
      this.repositories = new Map();
      this.changes = new Map();
      cx.timer.every(5000, (cx) => { this.refreshRepository(cx); this.notifyIfChanged(cx); });
    } else {
      this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
      this.lastPanels = JSON.parse(localStorage.getItem("lastPanels") ?? "{}");
      this.reads = panelReads(exec, 3);
      this.statuses = new Map();
      cx.timer.every(5000, (cx) => { this.refreshStatus(cx); this.notifyIfChanged(cx); });
    }
  }

  // What the part shows besides panel state: redraw only when it differs.
  shownSignature() {
    if (this.part === "switch") {
      const repository = this.repository, changes = this.changesFor(repository);
      return JSON.stringify([repository?.root, repository?.error, repository?.checked, changes?.add, changes?.del]);
    }
    const clock = new Date();
    return JSON.stringify([this.status?.values(), clock.getMonth(), clock.getDate(), clock.getHours(), clock.getMinutes()]);
  }

  notifyIfChanged(cx) {
    if (this.shownSignature() !== this.shown) cx.notify();
  }

  refreshRepository(cx) {
    const repository = this.repository;
    if (!repository?.location.cwd) return;
    const current = () => {
      if (repository !== this.repository) return false;
      if (sidePanel(layout())?.hidden || !repository.matches(spaces().find(space => space.active), panes())) {
        this.repository = null;
        return false;
      }
      return true;
    };
    if (!current()) return;
    const read = this.reads(current);
    cx.spawn(async (cx) => {
      await repository.refresh(read, Date.now());
      if (!current()) return;
      // A rapid revisit can arrive while a skipped read still owns pending.
      // Once that flag clears, start whatever the visible view still needs.
      if (!repository.next) { this.refreshRepository(cx); return; }
      this.refreshChanges(cx, read, current);
      this.notifyIfChanged(cx);
    });
  }

  changesFor(repository) {
    return repository?.root ? this.changes.get(JSON.stringify([repository.location.on, repository.root])) : null;
  }

  // The Git toggle's +/- counts, at most every 10 seconds per repository.
  refreshChanges(cx, read, current) {
    const repository = this.repository, root = repository?.root;
    if (!root) return;
    const key = JSON.stringify([repository.location.on, root]);
    if (!this.changes.has(key)) this.changes.set(key, { next: 0, pending: false });
    const entry = this.changes.get(key), now = Date.now();
    if (entry.pending || now < entry.next) return;
    entry.pending = true; entry.next = now + 10000;
    cx.spawn(async (cx) => {
      try {
        const readFile = async (...args) => {
          if (!current()) throw superseded;
          return readTextFile(...args);
        };
        const counts = await changeCounts(read, readFile, root, repository.location.on);
        if (current()) Object.assign(entry, counts);
        else entry.next = 0;
      } catch (error) {
        if (error === superseded) entry.next = 0;
        else { entry.add = undefined; entry.del = undefined; }
      }
      finally {
        entry.pending = false;
        if (!entry.next && current()) this.refreshChanges(cx, read, current);
        this.notifyIfChanged(cx);
      }
    });
  }

  refreshStatus(cx) {
    const status = this.status;
    if (!status) return;
    const current = () => status === this.status && (spaces().find(space => space.active)?.machine ?? null) === status.machine;
    cx.spawn(async (cx) => {
      await status.refresh(this.reads(current), Date.now());
      if (current() && status.items.some(item => !item.next && !item.pending)) this.refreshStatus(cx);
      this.notifyIfChanged(cx);
    });
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it. While a
  // space's panel is closed, its last panel stays selected, so reopening the
  // panel (the tab strip's button or the keyboard) brings that one back.
  syncPanel(space, panel, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : panel.active;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel", child: want }); run("layout.show", { id: "side" }); }
          else run("layout.hide", { id: "side" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] !== now) {
      this.panels[space.id] = now;
      localStorage.setItem("panels", JSON.stringify(this.panels));
    }
    if (now && this.lastPanels[space.id] !== now) {
      this.lastPanels[space.id] = now;
      localStorage.setItem("lastPanels", JSON.stringify(this.lastPanels));
    }
    const last = this.lastPanels[space.id], preselect = `${space.id}\n${last}`;
    if (!now && enabled.includes(last) && panel.active !== last && this.preselected !== preselect) {
      this.preselected = preselect;
      run("layout.select", { stack: "panel", child: last });
    }
  }

  syncPanelWidth(active, width) {
    if (!active) return;
    this.panelWidths ??= JSON.parse(localStorage.getItem("panelWidths") ?? "{}");
    if (this.widthPanel !== active) {
      this.widthPanel = active;
      const want = this.panelWidths[active] ?? WIDTHS[active];
      if (want && want !== width) {
        this.widthPending = { want, until: Date.now() + 1000 };
        run("layout.resize", { id: "side", px: want });
        return;
      }
    }
    if (this.widthPending) {
      if (width !== this.widthPending.want && Date.now() < this.widthPending.until) return;
      this.widthPending = null;
    }
    if (width && this.panelWidths[active] !== width) {
      this.panelWidths[active] = width;
      localStorage.setItem("panelWidths", JSON.stringify(this.panelWidths));
    }
  }

  close() {
    this.repository = null;
    this.status = null;
  }

  render(cx) {
    return this.part === "switch" ? this.renderSwitch(cx) : this.renderStatus(cx);
  }

  renderSwitch(cx) {
    const t = theme();
    const space = spaces().find(p => p.active);
    const repository = repositoryFor(this.repositories, spaceLocation(space, panes()));
    if (repository !== this.repository) {
      this.repository = repository;
      this.refreshRepository(cx);
    }
    this.shown = this.shownSignature();
    const root = layout(), changes = this.changesFor(repository);
    // The shown panel's button is lifted, the rest sit in the track.
    const panelButton = ([id, label, icon]) => {
      const on = sidePanelShows(root, id);
      // Button supplies native keyboard activation.
      return Button.new(`panel-${id}`).h_flex().h(26).px(8).gap(5).items_center().rounded(6).cursor_pointer()
        .border_1().border_color("#00000000").focus(el => el.border_color(t.accent))
        .bg(on ? t.background : t.raised).text_color(on ? t.foreground : t.dim).selected(on)
        .when(on, el => el.shadow_sm())
        .hover(el => el.text_color(t.foreground)).on_mouse_down("left", stop).accessibility_label(label).tooltip(label)
        .on_click(() => {
          if (on) run("layout.hide", { id: "side" });
          else { run("layout.select", { stack: "panel", child: id }); run("layout.show", { id: "side" }); }
        })
        .child(svg(icon).size(14).flex_none())
        .when(id === "changes" && changes?.add !== undefined, el => el
          .child(div().text_size(11.5).text_color(t.ansi2).child(`+${changes.add}`))
          .child(div().text_size(11.5).text_color(t.ansi1).child(`-${changes.del}`)));
    };
    const shownPanels = PANELS.filter(([id]) => id !== "changes" || Boolean(repository?.root));
    return h_flex().size_full().min_w(0).px(10).items_center().bg(t.background).border_b(1).border_color(t.border)
      .child(h_flex().flex_none().p(3).gap(2).rounded(8).bg(t.raised).children(shownPanels.map(panelButton)));
  }

  renderStatus(cx) {
    const t = theme();
    const space = spaces().find(p => p.active);
    const machine = space?.machine ?? null;
    if (!this.status || this.status.machine !== machine) {
      // Keep values, cadence and in-flight requests isolated per machine.
      if (!this.statuses.has(machine)) this.statuses.set(machine, new StatusItems(`${home()}/.config/herdr-app/status.sh`, machine));
      this.status = this.statuses.get(machine);
      this.refreshStatus(cx);
    }
    const panel = sidePanel(layout());
    // Only the side column hides now; show a stack left hidden by an older layout, once.
    if (panel?.stackHidden && !this.stackShown) { this.stackShown = true; run("layout.show", { id: "panel" }); }
    this.syncPanel(space, panel, PANELS.map(([id]) => id));
    if (!this.pending && panel && !panel.hidden) this.syncPanelWidth(panel.active, panel.px);
    this.shown = this.shownSignature();
    const status = statusParts(focused()?.terminal, terminals(), this.status.values(), new Date());
    return h_flex().id("status-right").size_full().min_w(0).justify_end().items_center().px(14).gap(14).truncate()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(11.5).tooltip(status.map(part => part.text).join("  "))
      .children(status.map(part => {
        const glyph = part.text.match(/^[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u)?.[0];
        return h_flex().flex_none().items_center().text_color(t[part.color] ?? t.foreground)
          .when(Boolean(glyph), el => el.child(div().font_family(settings().font_family).text_size(16).child(glyph)))
          .child(glyph ? part.text.slice(glyph.length) : part.text);
      }));
  }
}
