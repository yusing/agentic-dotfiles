// 2code's tab strip shows terminals and open files side by side.
// Local edit for the personal layout, which has no top bar: the strip clears
// the macOS window buttons when the sidebar is hidden or a rail, draws the
// window buttons where the platform needs them, and offers to reopen the
// closed side panel, whose switch closes with it. Tabs share the strip's width
// evenly and reorder by dragging: the held tab follows the pointer while the
// others slide aside. A "+" after the last tab opens a new terminal directly.
import { div, svg, image } from "gpui-kit";
import { h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { spaces, panes, run, hc, theme, settings, openOverlay, shared, layout, window } from "herdr";
import { fileIcon } from "../lib/fileIcons.js";
import { editorOf, isDirty, baseName, pruneEditors } from "../lib/editor.js";
import { t } from "../lib/i18n.js";
import { readProjectConfig } from "../lib/config.js";
import { repoOf, here } from "../lib/git.js";
import { icon, dot, find, stop } from "../lib/ui.js";
import { openDiffDialog } from "./changes.js";

const DRAG_START = 5; // px of movement that turns a press into a drag
const clamp = (n, low, high) => Math.min(Math.max(n, low), high);
const orderOf = (tabs) => tabs.map((c) => c.id).join("\n");

export class Tabs {
  static COMMANDS = ["newTerminal", "diff", "find"];

  command(name, cx) {
    if (name === "newTerminal") this.newTerminal(cx);
    if (name === "diff") openDiffDialog();
    if (name === "find") {
      const { space, cwd, on } = here();
      if (cwd) openOverlay({ mod: "2code", kind: "dialog", width: 640, height: 0.6, props: { part: "finder", space: space?.id, cwd, on } });
    }
  }

  init(_props, cx) {
    this.drag = null;
    this.scroll = ScrollHandle.new();
    cx.timer.every(5000, () => pruneEditors());
  }

  // An unsaved file asks before its tab closes.
  close(c) {
    const file = editorOf(c.id);
    if (file && isDirty(file.path, file.on)) {
      run("tab.select", { id: c.id });
      openOverlay({ mod: "2code", kind: "dialog", width: 440, height: 200, props: { part: "unsaved", path: file.path, on: file.on ?? null } });
    } else run("tab.close", { id: c.id });
  }

  newTerminal(cx) {
    const { space, cwd, on } = here();
    const spaceId = space?.id;
    const before = new Set((spaces().find((s) => s.id === spaceId)?.tabs ?? []).map((t) => t.id));
    run("tab.new", { ...(spaceId ? { space: spaceId } : {}), ...(cwd ? { folder: cwd } : {}) });
    if (!cwd) return;
    cx.spawn(async (cx) => {
      let cancelled = false;
      const configPromise = repoOf(cwd, on)
        .then((repo) => readProjectConfig(repo?.main, on))
        .then((config) => config?.init_script ?? [])
        .catch(() => []);
      const findCreated = (async () => {
        for (let i = 0; i < 60 && !cancelled; i++) {
          const tab = spaces().find((s) => s.id === spaceId)?.tabs.find((t) => !before.has(t.id));
          const terminal = tab && panes().find((p) => p.tab === tab.id && p.terminal)?.terminal;
          if (tab && terminal) return { tabId: tab.id, terminal };
          await cx.sleep(100);
        }
        return null;
      })();
      const commands = await configPromise;
      if (!commands.length) { cancelled = true; return; }
      const created = await findCreated;
      if (!created) return;
      const stillOpen = spaces().find((s) => s.id === spaceId)?.tabs.some((t) => t.id === created.tabId)
        && panes().some((p) => p.tab === created.tabId && p.terminal === created.terminal);
      if (!stillOpen) return;
      for (const line of commands) await hc(["send", created.terminal, line]);
    });
  }

  templates() {
    const { space, cwd, on } = here();
    openOverlay({ mod: "2code", kind: "popup", width: 300, height: 360, props: { part: "templates", space: space?.id, cwd, on } });
  }

  // A press on a tab: a click until it moves far enough, then a drag. Lengths
  // are in layout px (events report window px), measured along the whole strip.
  press(e, tabs, from) {
    const zoom = settings().zoom ?? 1;
    this.drag = { id: tabs[from].id, order: orderOf(tabs), last: tabs.length - 1, from, to: from, at: e.position,
      grab: (e.local_position?.x ?? 0) / zoom, width: (e.bounds?.width ?? 0) / zoom, left: 0, live: false, dropped: false };
  }

  move(e, cx) {
    const d = this.drag;
    if (!d || d.dropped) return;
    // Released outside the window: put the tab back.
    if (e.pressed_button !== "left") { this.drag = null; cx.notify(); return; }
    if (!d.live && Math.max(Math.abs(e.position.x - d.at.x), Math.abs(e.position.y - d.at.y)) < DRAG_START) return;
    if (!d.width) return;
    d.live = true;
    const pointer = e.local_position.x / (settings().zoom ?? 1) + this.scroll.offset().x;
    d.left = clamp(pointer - d.grab, 0, d.last * d.width);
    const to = Math.round(d.left / d.width);
    // Reveal the tab past the landing place, so a crowded strip scrolls along.
    if (to !== d.to) { this.scroll.scroll_to_item(clamp(to + Math.sign(to - d.to), 0, d.last)); d.to = to; }
    cx.notify();
  }

  release(cx) {
    const d = this.drag;
    if (!d || d.dropped) return;
    if (!d.live) run("tab.select", { id: d.id });
    if (d.to === d.from) { this.drag = null; cx.notify(); return; }
    // Hold the new arrangement until the host lists it, so nothing jumps back.
    d.dropped = true;
    d.left = d.to * d.width;
    run("tab.move", { id: d.id, index: d.to + 1 });
    cx.spawn(async (cx) => { await cx.sleep(1000); if (this.drag === d) { this.drag = null; cx.notify(); } });
    cx.notify();
  }

  // What a tab looks like; `held` is the copy that follows the pointer.
  face(c, th, held = false) {
    const file = editorOf(c.id);
    const pane = panes().find((p) => p.tab === c.id && p.program?.agent) ?? panes().find((p) => p.tab === c.id);
    const program = pane?.program;
    const name = file ? baseName(file.path) : c.named ? c.name : (pane?.title || program?.name || t("newTerminal"));
    const glyph = file ? image(fileIcon(file.path, false, false, Boolean(settings().dark))).size(14).flex_none()
      : program?.icon && !program.shell
        ? (program.tint ? svg(program.icon).size(14).flex_none().text_color(th.muted) : image(program.icon).size(14).flex_none())
        : icon("terminal", 14);
    const unsaved = Boolean(file && isDirty(file.path, file.on));
    const lit = c.active || held;
    return h_flex().id(held ? "tab-held-face" : `tab-face-${c.id}`).w_full().h(32).min_w(0).pl(10).pr(6).gap(6).items_center().rounded(7)
      .border_1().border_color(held ? th.input : "#00000000").bg(lit ? th.raised : th.hover).text_color(lit ? th.foreground : th.dim)
      .when(!lit, (el) => el.hover((s) => s.bg(th.selected).text_color(th.foreground)))
      .when(c.active && !held, (el) => el.shadow_sm())
      .when(held, (el) => el.shadow_lg())
      .child(glyph)
      .child(div().flex_1().min_w(0).truncate().child(name))
      .when(Boolean(dot(c.status, th)), (el) => el.child(dot(c.status, th)))
      .when(unsaved, (el) => el.child(div().size(7).rounded(4).bg(th.foreground).flex_none()))
      .child(div().id(held ? "tab-held-close" : `tab-close-${c.id}`).size(18).flex_none().flex().items_center().justify_center().rounded(4).text_color(th.dim)
        .hover((s) => s.bg(th.hover).text_color(th.foreground))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); this.close(c); })
        .child(icon("x", 11)));
  }

  tab(c, i, tabs, th) {
    const d = this.drag?.live ? this.drag : null;
    const shift = !d ? 0 : i > d.from && i <= d.to ? -d.width : i < d.from && i >= d.to ? d.width : 0;
    // The press is stopped so the strip's window drag doesn't take it.
    return h_flex().id(`tab-${c.id}`).h_full().px(2).items_center().flex_1().min_w(120).cursor_pointer()
      .when(Boolean(d), (el) => el.relative().left(shift).transition("left", { duration: 140, easing: "ease-out" }))
      .when(d?.id === c.id, (el) => el.opacity(0))
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.press(e, tabs, i); })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: here().space?.id } } }); })
      .child(this.face(c, th));
  }

  render(cx) {
    const th = theme();
    shared("2code.locale"); shared("2code.editors"); shared("2code.dirty");
    const tabs = here().space?.tabs ?? [];
    // The move landed, or tabs came or went under the pointer.
    if (this.drag && this.drag.order !== orderOf(tabs)) this.drag = null;
    const drag = this.drag?.live ? this.drag : null, held = drag && tabs[drag.from];
    // Keep the shown tab in view when it changes (a new file or terminal).
    const active = tabs.findIndex((c) => c.active), activeId = tabs[active]?.id;
    if (activeId !== this.activeId) { this.activeId = activeId; if (active >= 0) this.scroll.scroll_to_item(active); }
    // macOS draws its window buttons at the layout's traffic_lights; lights are in
    // window px while layout sizes scale with zoom (as in 2code's top bar).
    const w = window(), root = layout(), sidebar = find(root, "sidebar"), side = find(root, "side");
    const sidebarPx = sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0;
    const lightsPad = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(4, (root.traffic_lights[0] + 64) / (settings().zoom ?? 1) - sidebarPx)
      : 4;
    const windowButton = (id, glyph, tip, action) => div().id(id).size(26).flex().items_center().justify_center().rounded(6)
      .text_color(th.dim).hover((s) => s.bg(th.hover).text_color(th.foreground)).on_mouse_down("left", stop).tooltip(tip)
      .on_click(action).child(icon(glyph, 14));
    return h_flex().size_full().pl(lightsPad).gap(2).items_end().bg(th.background).border_b(1).border_color(th.border).text_size(13)
      .when(Boolean(side?.hidden), (el) => el.child(h_flex().h_full().flex_none().pr(4).items_center()
        .child(div().id("side-show").size(26).flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(th.dim)
          .hover((s) => s.bg(th.hover).text_color(th.foreground)).on_mouse_down("left", stop).tooltip("Show side panel")
          .on_click(() => run("layout.show", { id: "side" }))
          .child(icon("sidebar", 14)))))
      // The strip takes the space left by the controls. A named scrollbar
      // keeps the thumb visible when tabs hit their minimum width.
      .child(div().relative().flex_1().h_full().min_w(0)
        .child(h_flex().id("tab-strip").relative().w_full().h_full().min_w(0).items_end()
          .overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
          .on_window_mouse_move((e, cx) => this.move(e, cx))
          .on_window_mouse_up("left", (_e, cx) => this.release(cx))
          .children(tabs.map((c, i) => this.tab(c, i, tabs, th)))
          .when(Boolean(held), (el) => el.child(h_flex().id("tab-held").absolute().top(0).left(drag.left).w(drag.width).h_full().px(2)
            .items_center().cursor_grabbing().child(this.face(held, th, true)))))
        .child(Scrollbar.horizontal("tab-strip").mode("always").absolute().inset_0()))
      .child(h_flex().h_full().flex_none().pl(4).items_center()
        .child(div().id("tab-new").size(26).flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(th.dim)
          .hover((s) => s.bg(th.hover).text_color(th.foreground)).on_mouse_down("left", stop).tooltip(t("newTerminal"))
          .on_click((_e, cx) => this.newTerminal(cx))
          .child(icon("plus", 14))))
      .when(Boolean(w?.buttons), (el) => el.child(h_flex().h_full().flex_none().pl(6).pr(6).gap(2).items_center()
        .child(windowButton("minimize", "minus", "Minimize", () => run("window.minimize")))
        .child(windowButton("maximize", "maximize", "Maximize", () => run("window.maximize")))
        .child(windowButton("close-window", "x", "Close window", () => run("window.close")))));
  }
}
