import { div } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { button, card, icon, iconButton, message, metrics, pill, text } from "../../lib/ui.js";
import {
  STATUS_LABELS, formatAge, isStale, lineProgress, ownerColor, progressBar, projectParts, statusColor, statusMark, workIcon,
} from "./visuals.js";

export function foldButton(id, label, count, open, toggle, t) {
  return button(id, h_flex().gap(4).items_center().child(label)
    .child(div().text_color(t.dim).child(String(count)))
    .child(icon(open ? "down" : "right", 11)), toggle, t, { variant: "ghost", compact: true })
    .text_size(11.5).text_color(t.dim);
}

export function renderStatusBar({ counts, activeStatus, owners, activeOwner, t, onStatus, onOwner }) {
  const statusPill = (key, label, count, dotColor = null) => {
    const selected = activeStatus === key;
    const emphasized = key === "blocked" && count > 0 && !selected;
    return h_flex().id(`work-status-${key}`).h(25).px(8).gap(5).flex_none().items_center().rounded(6)
      .border_1().border_color(selected ? (t.accent || t.border) : emphasized ? statusColor("blocked", t) : t.border)
      .bg(selected ? t.selected : t.raised)
      .cursor_pointer().hover(s => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onStatus(key, cx); })
      .when(Boolean(dotColor), el => el.child(div().size(6).rounded(3).flex_none().bg(dotColor)))
      .child(div().text_size(11.5).font_medium().text_color(selected ? t.foreground : emphasized ? statusColor("blocked", t) : t.muted).child(label))
      .child(div().text_size(11).text_color(selected ? t.foreground : t.dim).child(String(count)));
  };

  return v_flex().id("work-filter-strip").flex_none().px(metrics.gutter).pb(6).gap(5)
    .child(h_flex().flex_wrap().gap(5).items_center()
      .child(statusPill("all", "All", counts.all))
      .when(counts.blocked > 0 || activeStatus === "blocked", el => el.child(statusPill("blocked", "Blocked", counts.blocked, statusColor("blocked", t))))
      .when(counts.active > 0 || activeStatus === "active", el => el.child(statusPill("active", "Active", counts.active, statusColor("active", t))))
      .when(counts.pending > 0 || activeStatus === "pending", el => el.child(statusPill("pending", "Pending", counts.pending, t.dim)))
      .when(counts.done > 0 || activeStatus === "done", el => el.child(statusPill("done", "Done", counts.done, statusColor("done", t)))))
    .when(owners.length > 1, el => el.child(h_flex().flex_wrap().gap(5).items_center()
      .child(div().text_size(11).text_color(t.dim).child("Client"))
      .children(owners.map(owner => {
        const selected = activeOwner === owner;
        return h_flex().id(`work-owner-${owner}`).h(22).px(7).gap(5).flex_none().items_center().rounded(5)
          .border_1().border_color(selected ? (t.accent || t.border) : t.border)
          .bg(selected ? t.selected : t.raised).cursor_pointer().hover(s => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onOwner(selected ? "all" : owner, cx); })
          .child(div().size(6).rounded(3).flex_none().bg(ownerColor(owner, t)))
          .child(div().text_size(11).text_color(selected ? t.foreground : t.muted).child(owner));
      }))));
}

export function renderTaskCard({ task, t, expanded, pending, showProject = false, onOpen, onToggleLines, onVisibility }) {
  const key = task.file;
  const age = formatAge(task.updated);
  const stale = isStale(task);
  const open = expanded.has(key);
  const disabled = pending.has(key);
  const progress = lineProgress(task.lines);
  const lines = open ? task.lines : task.lines.filter(line => line.status !== "done");
  const detailText = (content, role = "muted") => text(content, t, role).text_size(12).line_height("18px");
  const action = task.dismissed
    ? button(`work-restore-${key}`, "Restore", (_e, cx) => onVisibility(task, false, cx), t, { variant: "ghost", compact: true, disabled })
    : iconButton(`work-dismiss-${key}`, icon("close", 12), `Dismiss ${task.title}`, (_e, cx) => onVisibility(task, true, cx), t, { compact: true, disabled });
  const fold = task.lines.length > 0 && foldButton(`work-lines-${key}`, "Lines", task.lines.length, open, (_e, cx) => onToggleLines(key, cx), t);
  const bar = progress.total > 0 ? progressBar(task.lines, t, 3) : null;
  const proj = showProject ? projectParts(task.project) : null;

  return v_flex().id(`work-task-${key}`).min_w(0).flex_none().p(10).gap(6)
    .rounded(8).border_1()
    .border_color(task.status === "blocked" ? statusColor("blocked", t) : t.border)
    .bg(t.raised)
    .child(h_flex().min_w(0).items_start().gap(8)
      .child(statusMark(task.status, t, 14).h(20))
      .child(div().id(`work-open-${key}`).flex_1().min_w(0).cursor_pointer()
        .on_mouse_down("left", (_e, cx) => onOpen(task, cx))
        .child(text(task.title, t, stale ? "muted" : "body").font_medium().line_height("20px")))
      .when(task.status === "blocked", el => el.child(pill("Blocked", t, statusColor("blocked", t)).mt(1)))
      .child(action))
    .when(Boolean(task.problem), el => el.child(
      div().pl(22).child(detailText(`Task file problem: ${task.problem}`).text_color(statusColor("blocked", t)))
    ))
    .when(Boolean(task.note), el => el.child(
      div().pl(22).child(
        task.status === "blocked"
          ? div().px(8).py(6).rounded(6).border_1().border_color(t.border).bg(t.background)
            .child(detailText(task.note, "body"))
          : detailText(task.note, task.status === "active" ? "body" : "muted")
      )
    ))
    .when(lines.length > 0, el => el.child(v_flex().pl(22).gap(3)
      .children(lines.map(line => h_flex().min_w(0).items_start().gap(6)
        .child(statusMark(line.status, t, 12).h(18))
        .child(detailText(`${line.id} ${line.outcome}`, line.status === "active" ? "body" : "muted").flex_1().min_w(0)
          .when(line.status === "blocked", s => s.text_color(statusColor("blocked", t)))
          .when(!open && line.status === "pending", s => s.truncate().tooltip(`${line.id} ${line.outcome}`)))))))
    .when(Boolean(bar), el => el.child(div().pl(22).pt(2).child(bar)))
    .child(h_flex().pl(22).items_center().gap(6).min_w(0)
      .child(div().size(6).rounded(3).flex_none().bg(ownerColor(task.owner, t)))
      .child(text(`${task.owner || "Unassigned"} · ${stale ? `idle ${age}` : age}`, t, "meta").flex_1().min_w(0).truncate()
        .tooltip(`${task.file} · ${new Date(task.updated).toLocaleString()}`))
      .when(Boolean(proj), el => el.child(h_flex().h(18).px(5).gap(3).flex_none().items_center().rounded(4)
        .bg(t.background).border_1().border_color(t.border).text_size(10.5).text_color(t.dim)
        .tooltip(proj.full)
        .child(icon(proj.isWorktree ? "branch" : "folder", 10))
        .child(div().max_w(86).truncate().child(proj.label))))
      .when(progress.total > 0, el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`${progress.done}/${progress.total}`)))
      .when(Boolean(fold), el => el.child(fold)));
}

export function renderSection(label, tasks, t, color, cardProps) {
  return v_flex().min_w(0).flex_none().gap(6)
    .when(Boolean(label), el => el.child(h_flex().h(22).px(4).gap(6).items_center().text_size(11).font_semibold()
      .child(div().min_w(0).truncate().text_color(color).child(label))
      .child(div().text_color(t.dim).child(String(tasks.length)))))
    .children(tasks.map(task => renderTaskCard({ task, t, ...cardProps })));
}

export function renderProjectGroup({ project, tasks, t, collapsed, completedOpen, forceShowDone, cardProps, onToggleProject, onToggleCompleted }) {
  const byUpdate = (a, b) => b.updated - a.updated || a.file.localeCompare(b.file);
  const current = tasks.filter(task => task.status === "active" || task.status === "blocked").sort(byUpdate);
  const pending = tasks.filter(task => task.status === "pending").sort(byUpdate);
  const done = tasks.filter(task => task.status === "done").sort(byUpdate);
  const blockedCount = current.filter(task => task.status === "blocked").length;
  const activeCount = current.length - blockedCount;
  const parts = projectParts(project);
  const showDone = completedOpen || forceShowDone;

  const heading = h_flex().id(`work-project-heading-${project}`).h(30).min_w(0).px(4).items_center().gap(6).rounded(6)
    .hover(s => s.bg(t.hover))
    .child(h_flex().id(`work-project-toggle-${project}`).flex_1().min_w(0).h_full().items_center().gap(6).cursor_pointer()
      .on_mouse_down("left", (_e, cx) => onToggleProject(project, cx))
      .child(div().text_color(t.dim).child(icon(collapsed ? "right" : "down", 11)))
      .child(div().text_color(t.dim).child(icon(parts.isWorktree ? "branch" : "folder", 13)))
      .child(text(parts.label, t, "label").font_semibold().text_color(t.foreground).min_w(0).truncate().tooltip(parts.full))
      .when(Boolean(parts.parent), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`(${parts.parent})`))))
    .when(blockedCount > 0, el => el.child(h_flex().h(18).px(5).gap(3).flex_none().items_center().rounded(9)
      .bg(t.raised).border_1().border_color(statusColor("blocked", t))
      .text_size(10.5).text_color(statusColor("blocked", t)).child(String(blockedCount))))
    .when(activeCount > 0, el => el.child(h_flex().h(18).px(5).gap(3).flex_none().items_center().rounded(9)
      .bg(t.raised).border_1().border_color(t.border)
      .child(div().size(5).rounded(3).bg(statusColor("active", t)))
      .child(div().text_size(10.5).text_color(t.dim).child(String(activeCount)))))
    .when(done.length > 0 && !forceShowDone, el => el.child(
      foldButton(`work-completed-${project}`, "Done", done.length, completedOpen, (_e, cx) => onToggleCompleted(project, cx), t)
    ));

  const group = v_flex().id(`work-project-${project}`).min_w(0).flex_none().gap(6).child(heading);
  if (!collapsed) {
    if (current.length) group.child(renderSection("Now", current, t, statusColor("active", t), cardProps));
    if (pending.length) group.child(renderSection("Next", pending, t, t.dim, cardProps));
    if (done.length && showDone) group.child(renderSection("", done, t, t.dim, cardProps));
  }
  return group;
}

export function renderGroupedSection({ groupKey, label, color, prefix, tasks, t, collapsed, cardProps, onToggle }) {
  return v_flex().id(`work-group-${groupKey}`).min_w(0).flex_none().gap(6)
    .child(h_flex().id(`work-group-toggle-${groupKey}`).h(30).px(4).gap(6).items_center().rounded(6)
      .cursor_pointer().hover(s => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => onToggle(groupKey, cx))
      .child(div().text_color(t.dim).child(icon(collapsed ? "right" : "down", 11)))
      .when(Boolean(prefix), el => el.child(prefix(t)))
      .child(div().min_w(0).truncate().text_size(12).font_semibold().text_color(color || t.foreground).child(label))
      .child(h_flex().h(18).px(6).flex_none().items_center().rounded(9).bg(t.raised)
        .text_size(11).text_color(t.dim).child(String(tasks.length))))
    .when(!collapsed, el => el.children(tasks.map(task => renderTaskCard({ task, t, showProject: true, ...cardProps }))));
}

export function renderTaskDetail({ task, t, pending, onCopy, onVisibility }) {
  const key = task.file;
  const age = formatAge(task.updated);
  const stale = isStale(task);
  const disabled = pending.has(key);
  const progress = lineProgress(task.lines);
  const bar = progress.total > 0 ? progressBar(task.lines, t, 6) : null;
  const parts = projectParts(task.project);

  return v_flex().id("work-detail").flex_1().min_w(0).min_h(0).overflow_y_scrollbar().px(metrics.inset).pb(24)
    .child(v_flex().w_full().gap(14).max_w(760)
      .child(v_flex().id("work-detail-header").gap(6).pt(4)
        .child(h_flex().gap(6).items_center().flex_wrap()
          .child(pill(STATUS_LABELS[task.status] ?? task.status, t, statusColor(task.status, t)))
          .when(stale, el => el.child(pill(`Idle · ${age}`, t, t.dim)))
          .child(h_flex().h(20).px(6).gap(4).items_center().rounded(5).bg(t.raised).border_1().border_color(t.border)
            .child(div().size(6).rounded(3).bg(ownerColor(task.owner, t)))
            .child(div().text_size(11).text_color(t.muted).child(task.owner || "Unassigned")))
          .child(text(`Updated ${age}`, t, "meta")))
        .child(text(task.title, t, "detail")))
      .when(Boolean(task.problem), el => el.child(
        message(`Task file problem: ${task.problem}`, t, { error: true }).px(10).py(8).rounded(8).bg(t.raised)
      ))
      .child(card(t).id("work-detail-meta").gap(6)
        .child(h_flex().gap(10).items_center().text_size(12)
          .child(div().w(62).flex_none().text_color(t.dim).child("Project"))
          .child(h_flex().flex_1().min_w(0).gap(5).items_center()
            .child(div().text_color(t.dim).child(icon(parts.isWorktree ? "branch" : "folder", 12)))
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).tooltip(parts.full).child(parts.full)))
          .when(Boolean(task.project), el => el.child(
            iconButton("work-detail-copy-path", workIcon("copy", 12), "Copy project path", (_e, cx) => onCopy(task.project, "project path", cx), t, { compact: true })
          )))
        .child(h_flex().gap(10).items_center().text_size(12)
          .child(div().w(62).flex_none().text_color(t.dim).child("Session"))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).tooltip(task.file).child(task.file))
          .child(iconButton("work-detail-copy-file", workIcon("copy", 12), "Copy task file name", (_e, cx) => onCopy(task.file, "task file name", cx), t, { compact: true })))
        .child(h_flex().gap(10).items_center().text_size(12)
          .child(div().w(62).flex_none().text_color(t.dim).child("Updated"))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(new Date(task.updated).toLocaleString())))
        .child(h_flex().pt(4).gap(8).items_center()
          .child(button(task.dismissed ? `work-restore-${key}` : `work-dismiss-${key}`,
            task.dismissed ? "Restore to board" : "Dismiss task",
            (_e, cx) => onVisibility(task, !task.dismissed, cx), t, { compact: true, disabled }))))
      .when(Boolean(task.note), el => el.child(v_flex().id("work-detail-note").gap(6)
        .child(text(task.status === "blocked" ? "Blocker / Note" : "Latest note", t, "label"))
        .child(card(t).border_1().border_color(task.status === "blocked" ? statusColor("blocked", t) : t.border)
          .child(TextView.markdown(`work-note-${key}`, task.note).selectable(true).w_full()))))
      .child(v_flex().id("work-detail-lines").gap(8)
        .child(h_flex().items_center().gap(8)
          .child(text(`Outcome ledger${progress.total ? ` · ${progress.done}/${progress.total} (${progress.percent}%)` : ""}`, t, "label").flex_1()))
        .when(Boolean(bar), el => el.child(bar))
        .when(!task.lines.length, el => el.child(message("No outcome lines recorded.", t).p(0)))
        .children(task.lines.map(line => h_flex().id(`work-detail-line-${line.id}`).p(10).gap(8).items_start()
          .rounded(8).border_1().border_color(line.status === "blocked" ? statusColor("blocked", t) : t.border).bg(t.raised)
          .child(statusMark(line.status, t, 14).h(20))
          .child(v_flex().flex_1().min_w(0).gap(3)
            .child(h_flex().gap(6).items_center()
              .child(div().text_size(11.5).font_semibold().text_color(t.dim).child(line.id))
              .child(pill(STATUS_LABELS[line.status] ?? line.status, t, statusColor(line.status, t))))
            .child(TextView.markdown(`work-line-${key}-${line.id}`, line.outcome).selectable(true).w_full()))))));
}
