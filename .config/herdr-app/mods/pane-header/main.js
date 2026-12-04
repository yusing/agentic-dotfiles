// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane-header" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.
// A Mekugi pane borrows read-only physical session facts instead of
// the folder: the delegate it shows, the session title, loaded skills and scroll position.

import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Popup } from "gpui-base";
import { panes, props, run, theme, home, spaces, terminals, exec } from "herdr";

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export default class Pane extends View {
  init(_props, cx) {
    this.hovered = false; this.skillsOpen = false; this.generation = 0;
    cx.timer.every(1000, cx => this.follow(cx));
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  source() {
    const pane = this.me(), space = spaces().find(s => s.tabs.some(tab => tab.id === pane?.tab));
    if (!space?.active || !space.tabs.some(tab => tab.id === pane.tab && tab.active)) return null;
    const terminal = terminals().find(t => t.address === pane.terminal), pid = terminal?.foreground?.pid;
    const program = terminal?.foreground?.name?.split(/[\\/]/).at(-1) ?? pane.program?.name;
    if (program !== "mekugi" || !Number.isSafeInteger(pid) || pid <= 0) return null;
    return { terminal: pane.terminal, pid, machine: space.machine ?? null };
  }

  follow(cx, notify = true) {
    const source = this.source(), key = JSON.stringify(source);
    if (key === this.sourceKey && (!source || !this.reader?.is_done())) return;
    this.reader?.cancel();
    const generation = ++this.generation;
    this.sourceKey = key; this.update(null, cx, notify);
    if (!source) return;
    this.reader = cx.spawn(async cx => {
      let after = "";
      const current = () => this.generation === generation && JSON.stringify(this.source()) === key;
      while (current()) {
        const started = Date.now();
        let pace = 1000;
        try {
          const response = await exec("mekugi", ["herdr", "--pid", String(source.pid), "--request",
            JSON.stringify({ method: "native/header", body: { after } })], { on: source.machine, timeout: 25000 });
          if (!current()) return;
          if (response.code !== 0) throw new Error("Header unavailable");
          const state = JSON.parse(response.stdout), header = state.header;
          const matching = state.available && header?.displayed?.ID === state.displayed?.ID && header?.displayed?.Caller === state.displayed?.Caller;
          this.update(matching ? header : null, cx);
          after = state.cursor ?? "";
          if (!state.available) pace = 5000;
        } catch {
          if (!current()) return;
          this.update(null, cx); after = "";
          pace = 5000;
        }
        // Fast changes and older helpers must not turn this read-only observer
        // into a busy exec loop. Long polls otherwise wait at the server.
        await cx.sleep(Math.max(0, pace - (Date.now() - started)));
      }
    });
  }

  update(info, cx, notify = true) {
    if (JSON.stringify(info) === JSON.stringify(this.info)) return;
    if (!info || JSON.stringify([info.displayed, info.skills]) !== JSON.stringify([this.info?.displayed, this.info?.skills])) this.skillsOpen = false;
    this.info = info;
    if (notify) cx.notify();
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane-header/${icon}.svg`).size(14));
  }

  session(t) {
    const info = this.info;
    if (!info) return null;
    const { detail = "", questions = 0, skills = [], title = "", above = 0, below = 0, unseen = 0 } = info;
    const scroll = below > 0 ? { label: `▼ ${below}${unseen ? ` · ${unseen} new` : ""}`, tooltip: `${below} terminal lines below, ${unseen} new` }
      : above > 0 ? { label: `▲ ${above}`, tooltip: `${above} terminal lines above` } : null;
    const toggle = (open) => (_e, cx) => { cx.stop_propagation(); this.skillsOpen = open; cx.notify(); };
    const trigger = div().id("mekugi-loaded-skills").flex_none().cursor_pointer().text_color(t.dim)
      .hover((s) => s.text_color(t.foreground)).tooltip(skills.join("\n")).accessibility_label("Show loaded skills")
      .on_click(toggle(!this.skillsOpen)).child(`${skills.length} ${skills.length === 1 ? "skill" : "skills"}`);
    const details = v_flex().id("mekugi-loaded-skill-details").min_w(220).max_w(480).p(12).gap(6)
      .rounded(6).border_1().border_color(t.border).bg(t.popover).on_mouse_down_out(toggle(false))
      .child(div().font_medium().text_color(t.foreground).child("Loaded skills"))
      .children(skills.map((skill) => div().text_color(t.foreground).whitespace_normal().child(skill)));
    return h_flex().flex_1().min_w(0).gap(8).items_center()
      .when(Boolean(detail), (el) => el.child(div().max_w(220).truncate().text_color(t.foreground).tooltip(detail).child(detail)))
      .when(Boolean(questions), (el) => el.child(div().flex_none().text_color(t.blocked).tooltip("Pending questions").child(`?${questions}`)))
      .child(div().min_w(0).truncate().text_color(t.dim).tooltip(title).child(title))
      .when(skills.length > 0, (el) => el.child(Popup.new("mekugi-loaded-skills-popup", trigger)
        .when(this.skillsOpen, (popup) => popup.content(details))))
      .when(Boolean(scroll), (el) => el.child(div().flex_none().text_color(t.dim).tooltip(scroll.tooltip).child(scroll.label)));
  }

  render(cx) {
    this.follow(cx, false);
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const name = ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const session = this.session(t);
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .border_b(1)
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(session ?? div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }

  close() { ++this.generation; this.reader?.cancel(); }
}
