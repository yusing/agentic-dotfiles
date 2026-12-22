import { Marked } from "marked";
import { parseFragment, serializeOuter, type DefaultTreeAdapterTypes as Tree } from "parse5";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { applyPatch, diffChars, parsePatch } from "diff";
import HTMLParser from "@mixmark-io/domino/lib/HTMLParser";

const blockTags = new Set("p div h1 h2 h3 h4 h5 h6 pre blockquote ul ol table hr image-component".split(" "));
const supportedTags = new Set([...blockTags, ..."br li code em strong b i del s strike a img thead tbody tfoot tr td th span input".split(" ")]);
const rawInlineTags = new Set("abbr acronym audio bdi bdo big button canvas cite data dfn embed font iframe ins kbd label map mark meter object output picture progress q ruby rp rt samp select slot small sub sup textarea time tt u var video wbr".split(" "));
const editorAttributes = new Set("data-id data-node-id data-placeholder data-drag-handle contenteditable draggable spellcheck".split(" "));
const editorClasses = new Set("ProseMirror is-empty is-editor-empty text-node".split(" "));
const attributes: Record<string, string[]> = {
  a: ["href", "title"], img: ["src", "alt", "title"], ol: ["start"],
  code: ["class"], pre: ["data-language"], td: ["align"], th: ["align"],
  input: ["type", "checked", "disabled"], ul: ["data-type"], li: ["data-type", "data-checked"],
};

function element(node: Tree.Node): node is Tree.Element {
  return "tagName" in node;
}

function blockTag(tag: string): boolean {
  return blockTags.has(tag) || (!supportedTags.has(tag) && !rawInlineTags.has(tag));
}

function attr(node: Tree.Element, name: string): string | undefined {
  return node.attrs.find(attribute => attribute.name === name)?.value;
}

function textContent(node: Tree.Node): string {
  if (node.nodeName === "#text") return (node as Tree.TextNode).value;
  return "childNodes" in node ? node.childNodes.map(textContent).join("") : "";
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function turndown(service: TurndownService, html: string): string {
  // The standalone parser does not initialize Domino's browser window, whose
  // timer globals are unavailable in Herdr's JavaScript runtime.
  const parser = new HTMLParser();
  parser.parse(`<x-turndown id="turndown-root">${html}</x-turndown>`, true);
  return service.turndown(parser.document().getElementById("turndown-root")!);
}

function editorAttribute(name: string, value: string): boolean {
  return editorAttributes.has(name) || (name === "class" && value.split(/\s+/).every(token => !token || editorClasses.has(token)));
}

function taskChildren(node: Tree.Element): Tree.ChildNode[] {
  return node.childNodes.filter(child => !element(child) || child.tagName !== "label")
    .flatMap(child => element(child) && child.tagName === "div" && child.attrs.every(({ name, value }) => editorAttribute(name, value)) ? child.childNodes : [child])
    .flatMap((child, index) => index === 0 && element(child) && child.tagName === "p" && child.attrs.every(({ name, value }) => editorAttribute(name, value)) ? child.childNodes : [child]);
}

const markdown = new Marked({
  gfm: true,
  async: false,
  extensions: [{
    name: "planeRawBlock",
    level: "block",
    tokenizer(source) {
      const opening = source.match(/^<([a-z][\w-]*)\b/i);
      if (!opening || supportedTags.has(opening[1]!.toLowerCase()) || rawInlineTags.has(opening[1]!.toLowerCase())) return;
      const first = parseFragment(source, { sourceCodeLocationInfo: true }).childNodes[0];
      if (!first || !element(first) || !first.sourceCodeLocation?.endTag) return;
      const end = first.sourceCodeLocation.endOffset;
      if (source.slice(end).trim() && !source.slice(end).startsWith("\n")) return;
      return { type: "planeRawBlock", raw: source.slice(0, end) };
    },
    renderer(token) { return token.raw; },
  }],
  renderer: {
    image({ href }) {
      if (!href.startsWith("plane-asset:")) return false;
      const source = href.slice("plane-asset:".length);
      if (!source) throw new Error("A plane-asset image must include an asset ID.");
      return `<image-component src="${escapeHtml(source)}"></image-component>`;
    },
    // Marked normally appends a newline. Keeping token text verbatim allows the
    // HTML reader's fences to preserve trailing blank lines and missing newlines.
    code({ text, lang, escaped }) {
      const language = lang?.trim().split(/\s+/)[0];
      return `<pre><code${language ? ` class="language-${escapeHtml(language)}"` : ""}>${escaped ? text : escapeHtml(text)}</code></pre>\n`;
    },
  },
});

export function toHtml(source: string): string {
  return markdown.parse(source, { async: false });
}

export function editorWarnings(html: string): string[] {
  const vulnerable = (node: Tree.Node): boolean => {
    if (element(node) && node.tagName === "pre" && /\n[\t ]*\n/.test(textContent(node).replace(/\r\n?/g, "\n"))) return true;
    return "childNodes" in node && node.childNodes.some(vulnerable);
  };
  return vulnerable(parseFragment(html)) ? [
    "Plane's editor may split code blocks containing blank lines on load/save. Content is preserved; verify an editor save/reopen cycle. Remove blank separators only when cosmetic.",
  ] : [];
}

function markdownFragment(html: string): string {
  const protectedContent: string[] = [];
  const protect = (content: string, block = false) => {
    const index = protectedContent.push(block ? `\n\n${content}\n\n` : content) - 1;
    return `<img data-plane-protected="${index}">`;
  };
  const render = (node: Tree.ChildNode): string => {
    const location = node.sourceCodeLocation;
    const source = location ? html.slice(location.startOffset, location.endOffset) : serializeOuter(node);
    if (!element(node)) return node.nodeName === "#comment" ? "" : source;
    if (node.tagName === "image-component" && attr(node, "src")) {
      return protect(`![image](plane-asset:${attr(node, "src")!.replace(/([\\()])/g, "\\$1")})`);
    }
    // Markdown has no representation for arbitrary styling or custom widgets.
    // Keep their readable content, never expose transport markup.
    const raw = () => {
      const fallback = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
      fallback.addRule("planeImage", {
        filter: node => node.nodeName === "IMAGE-COMPONENT",
        replacement: (_content, image) => image.getAttribute("src")
          ? `![image](plane-asset:${image.getAttribute("src")})` : "",
      });
      fallback.remove(["script", "style"]);
      return protect(turndown(fallback, source), blockTag(node.tagName));
    };
    if (!supportedTags.has(node.tagName)) return raw();
    // Unknown custom children have no reliable flow classification. Keep their
    // containing structure intact rather than inventing paragraph boundaries.
    if (node.childNodes.some(child => element(child) && !supportedTags.has(child.tagName) && !rawInlineTags.has(child.tagName))) return raw();
    if (node.attrs.some(({ name, value }) => !editorAttribute(name, value) && !(attributes[node.tagName] ?? []).includes(name))) return raw();
    if (attr(node, "data-type") && !((node.tagName === "ul" && attr(node, "data-type") === "taskList") || (node.tagName === "li" && attr(node, "data-type") === "taskItem"))) return raw();
    if (attr(node, "data-checked") && attr(node, "data-type") !== "taskItem") return raw();
    if (node.tagName === "input" && attr(node, "type") !== "checkbox") return raw();
    if (node.tagName === "code" && (/[\r\n]|^\s|\s$| {2}/.test(textContent(node)) || node.attrs.some(({ name, value }) => !editorAttribute(name, value)))) return raw();
    if (node.tagName === "pre") {
      const code = node.childNodes.length === 1 && node.childNodes[0];
      if (!code || !element(code) || code.tagName !== "code" || code.childNodes.some(element)) return raw();
      if (code.attrs.some(({ name, value }) => !editorAttribute(name, value) && !(name === "class" && /^language-[^\s]+$/.test(value)))) return raw();
      const content = textContent(code);
      const language = attr(node, "data-language") ?? attr(code, "class")?.match(/(?:^|\s)language-([^\s]+)/)?.[1] ?? "";
      if (/[`\r\n]/.test(language) || /\r/.test(content)) return raw();
      const runs = content.match(/`+/g) ?? [];
      const fence = "`".repeat(Math.max(3, ...runs.map(run => run.length + 1)));
      return protect(`${fence}${language}\n${content}\n${fence}`, true);
    }
    if (node.tagName === "table") {
      const rows: Tree.Element[] = [];
      let supported = true;
      const visit = (parent: Tree.Element) => {
        for (const child of parent.childNodes) {
          if (!element(child)) { if (child.nodeName !== "#text" || textContent(child).trim()) supported = false; continue; }
          if (child.attrs.some(({ name, value }) => !editorAttribute(name, value))) supported = false;
          if (child.tagName === "tr") rows.push(child);
          else if (["thead", "tbody", "tfoot"].includes(child.tagName)) visit(child);
          else supported = false;
        }
      };
      visit(node);
      const cells = rows.map(row => row.childNodes.filter(element));
      if (!supported || !cells.length || !cells[0]!.length || !cells[0]!.every(cell => cell.tagName === "th") ||
          cells.some(row => row.length !== cells[0]!.length || row.some(cell =>
            !["th", "td"].includes(cell.tagName) ||
            cell.attrs.some(({ name }) => name !== "align" && !editorAttributes.has(name)) ||
            cell.childNodes.some(child => element(child) && blockTags.has(child.tagName))))) return raw();
      const lines = cells.map(row => `| ${row.map(cell => markdownFragment(cell.childNodes.map(child => serializeOuter(child)).join(""))
        .replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`);
      lines.splice(1, 0, `| ${cells[0]!.map(cell => ({ left: ":---", center: ":---:", right: "---:" })[attr(cell, "align") ?? ""] ?? "---").join(" | ")} |`);
      return protect(lines.join("\n"), true);
    }
    if (node.tagName === "li" && attr(node, "data-type") === "taskItem") {
      if (node.childNodes.some(child => element(child) && child.tagName === "label" &&
        (textContent(child).trim() || child.attrs.some(({ name, value }) => !editorAttribute(name, value))))) return raw();
      return `<li><input type="checkbox"${attr(node, "data-checked") === "true" ? " checked" : ""}>${taskChildren(node).map(render).join("")}</li>`;
    }
    // Empty blocks and inline code cannot be represented by whitespace alone.
    if (!["br", "hr", "img", "input"].includes(node.tagName) && !node.childNodes.length) return raw();
    const opening = `<${node.tagName}${node.attrs.map(({ name, value }) => ` ${name}="${escapeHtml(value)}"`).join("")}>`;
    return opening + node.childNodes.map(render).join("") + (["br", "hr", "img", "input"].includes(node.tagName) ? "" : `</${node.tagName}>`);
  };
  const service = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", preformattedCode: true });
  service.use(gfm);
  service.addRule("protected", {
    filter: node => node.hasAttribute("data-plane-protected"),
    replacement: (_content, node) => protectedContent[Number(node.getAttribute("data-plane-protected"))]!,
  });
  service.addRule("strikethrough", { filter: node => ["DEL", "S", "STRIKE"].includes(node.nodeName), replacement: content => `~~${content}~~` });
  return turndown(service, parseFragment(html, { sourceCodeLocationInfo: true }).childNodes.map(render).join(""));
}

interface Block {
  first: Tree.ChildNode;
  last: Tree.ChildNode;
  start: number;
  end: number;
  markdown: string;
  markdownStart: number;
  markdownEnd: number;
}

/** Build the read view and its source map together, never by searching HTML text. */
function documentView(html: string) {
  const root = parseFragment(html, { sourceCodeLocationInfo: true });
  const blocks: Block[] = [];
  const add = (nodes: Tree.ChildNode[]) => {
    if (!nodes.length) return;
    const first = nodes[0]!;
    const last = nodes.at(-1)!;
    const start = first.sourceCodeLocation?.startOffset;
    const end = last.sourceCodeLocation?.endOffset;
    if (start === undefined || end === undefined) throw new Error("Cannot map malformed HTML to source blocks; use an explicit description replacement.");
    const content = markdownFragment(html.slice(start, end));
    if (content) blocks.push({ first, last, start, end, markdown: content, markdownStart: 0, markdownEnd: 0 });
  };
  const walk = (parent: Tree.ParentNode) => {
    let inline: Tree.ChildNode[] = [];
    for (const child of parent.childNodes) {
      if (element(child) && blockTag(child.tagName)) {
        add(inline); inline = [];
        if (child.tagName === "div" && child.attrs.every(({ name, value }) => editorAttribute(name, value)) && child.childNodes.some(node => element(node) && blockTags.has(node.tagName)) &&
            child.childNodes.every(node => element(node) ? blockTags.has(node.tagName) : node.nodeName === "#text" && !textContent(node).trim())) walk(child);
        else add([child]);
      } else inline.push(child);
    }
    add(inline);
  };
  walk(root);
  let offset = 0;
  for (const block of blocks) {
    block.markdownStart = offset;
    block.markdownEnd = offset + block.markdown.length;
    offset = block.markdownEnd + 2;
  }
  return { blocks, markdown: blocks.map(block => block.markdown).join("\n\n") };
}

export function toMarkdown(html: string): string {
  return documentView(html).markdown;
}

function images(html: string) {
  const result: Tree.Element[] = [];
  const visit = (parent: Tree.ParentNode) => {
    for (const child of parent.childNodes) if (element(child)) {
      if (["img", "image-component"].includes(child.tagName)) result.push(child);
      visit(child);
    }
  };
  visit(parseFragment(html, { sourceCodeLocationInfo: true }));
  return result;
}

export function imageSources(html: string): string[] {
  return images(html).flatMap(node => attr(node, "src") === undefined ? [] : [attr(node, "src")!]);
}

function preserveImages(original: string, replacement: string): string {
  const previous = new Map<string, Tree.Element[]>();
  for (const node of images(original)) {
    const key = markdownFragment(serializeOuter(node));
    previous.set(key, [...(previous.get(key) ?? []), node]);
  }
  const edits: { start: number; end: number; source: string }[] = [];
  for (const node of images(replacement)) {
    const old = previous.get(markdownFragment(serializeOuter(node)))?.shift();
    if (!old?.sourceCodeLocation || !node.sourceCodeLocation) continue;
    edits.push({ start: node.sourceCodeLocation.startOffset, end: node.sourceCodeLocation.endOffset,
      source: original.slice(old.sourceCodeLocation.startOffset, old.sourceCodeLocation.endOffset) });
  }
  for (const edit of edits.reverse()) replacement = replacement.slice(0, edit.start) + edit.source + replacement.slice(edit.end);
  return replacement;
}

export function patchHtml(html: string, source: string): string {
  const patches = parsePatch(source);
  if (patches.length !== 1 || !patches[0]!.hunks.length) throw new Error("Expected a unified diff for one Markdown description with at least one hunk.");
  const view = documentView(html);
  const next = applyPatch(view.markdown, patches[0]!);
  if (next === false) throw new Error("Patch does not match the current Markdown; read the item again and reconcile the edit.");
  if (next === view.markdown) return html;
  if (!view.blocks.length) return html + toHtml(next);

  // Keep the patch's source positions, including when paragraphs repeat. Hunk
  // context is checked but does not mark its HTML blocks as changed.
  const edits: { start: number; end: number; text: string }[] = [];
  let offset = 0;
  const lineStarts = view.markdown.split("\n").map(line => {
    const start = offset; offset += line.length + 1; return start;
  });
  lineStarts.push(view.markdown.length);
  offset = 0;
  for (const hunk of patches[0]!.hunks) {
    const start = lineStarts[hunk.oldStart - (hunk.oldLines ? 1 : 0)];
    if (start === undefined || start < offset) throw new Error("Patch hunks must use ordered, current Markdown line positions.");
    offset = start;
    for (const [index, line] of hunk.lines.entries()) {
      if (line.startsWith("\\")) continue;
      const text = line.slice(1) + (hunk.lines[index + 1]?.startsWith("\\") ? "" : "\n");
      if (!line.startsWith("+") && view.markdown.slice(offset, offset + text.length) !== text) {
        throw new Error("Patch does not match at its declared line positions; read the current Markdown again.");
      }
      if (line.startsWith(" ")) { offset += text.length; continue; }
      let edit = edits.at(-1);
      if (!edit || edit.end !== offset) { edit = { start: offset, end: offset, text: "" }; edits.push(edit); }
      if (line.startsWith("-")) { offset += text.length; edit.end = offset; }
      else edit.text += text;
    }
  }
  const focused: typeof edits = [];
  for (const edit of edits) {
    offset = edit.start;
    for (const change of diffChars(view.markdown.slice(edit.start, edit.end), edit.text)) {
      if (!change.added && !change.removed) { offset += change.value.length; continue; }
      let part = focused.at(-1);
      if (!part || part.end !== offset) { part = { start: offset, end: offset, text: "" }; focused.push(part); }
      if (change.removed) { offset += change.value.length; part.end = offset; }
      else part.text += change.value;
    }
  }
  const regions: { htmlStart: number; htmlEnd: number; markdownStart: number; markdownEnd: number; edits: typeof edits }[] = [];
  for (const edit of focused) {
    // Removing complete blocks also removes their separators without rewriting
    // the neighboring context blocks that those separators border.
    if (!edit.text) {
      const removed = view.blocks.filter(block => block.markdownEnd > edit.start && block.markdownStart < edit.end);
      if (removed.length && removed.every(block => block.markdownStart >= edit.start && block.markdownEnd <= edit.end)) {
        edit.start = removed[0]!.markdownStart; edit.end = removed.at(-1)!.markdownEnd;
      }
    }
    const { start, end } = edit;
    if (start === end) {
      const boundary = edit.text.endsWith("\n\n") ? view.blocks.find(block => block.markdownStart === start)?.start
        : edit.text.startsWith("\n\n") ? view.blocks.find(block => block.markdownEnd === start)?.end : undefined;
      if (boundary !== undefined) {
        regions.push({ htmlStart: boundary, htmlEnd: boundary, markdownStart: start, markdownEnd: end, edits: [edit] });
        continue;
      }
    }
    let firstIndex = view.blocks.findIndex(block => block.markdownEnd > start);
    let lastIndex = view.blocks.findLastIndex(block => block.markdownStart < end);
    if (firstIndex < 0) firstIndex = view.blocks.length - 1;
    if (lastIndex < 0) lastIndex = 0;
    // Separators belong to both adjacent blocks, including partial edits.
    if (firstIndex > 0 && view.blocks[firstIndex]!.markdownStart > start) firstIndex--;
    if (lastIndex < view.blocks.length - 1 && view.blocks[lastIndex]!.markdownEnd < end) lastIndex++;
    const touched = view.blocks.slice(firstIndex, lastIndex + 1);
    let first = touched[0]!.first;
    let last = touched.at(-1)!.last;
    const parents: Tree.ParentNode[] = [];
    for (let parent = first.parentNode; parent; parent = "parentNode" in parent ? parent.parentNode : null) parents.push(parent);
    let common = last.parentNode;
    while (common && !parents.includes(common)) common = "parentNode" in common ? common.parentNode : null;
    if (!common) throw new Error("Patch cannot be mapped safely to HTML blocks.");
    while (first.parentNode !== common) first = first.parentNode as Tree.Element;
    while (last.parentNode !== common) last = last.parentNode as Tree.Element;
    const htmlStart = first.sourceCodeLocation?.startOffset;
    const htmlEnd = last.sourceCodeLocation?.endOffset;
    if (htmlStart === undefined || htmlEnd === undefined) throw new Error("Patch crosses implicit HTML structure; use a smaller hunk.");
    const selected = view.blocks.filter(block => block.start >= htmlStart && block.end <= htmlEnd);
    if (selected.some(block => !touched.includes(block))) {
      throw new Error("Patch crosses wrappers around untouched blocks; split it into edits within each wrapper.");
    }
    const markdownStart = selected[0]!.markdownStart;
    const markdownEnd = selected.at(-1)!.markdownEnd;
    const previous = regions.at(-1);
    if (previous && htmlStart < previous.htmlEnd) {
      previous.htmlStart = Math.min(previous.htmlStart, htmlStart);
      previous.htmlEnd = Math.max(previous.htmlEnd, htmlEnd);
      previous.markdownStart = Math.min(previous.markdownStart, markdownStart);
      previous.markdownEnd = Math.max(previous.markdownEnd, markdownEnd);
      previous.edits.push(edit);
    } else regions.push({ htmlStart, htmlEnd, markdownStart, markdownEnd, edits: [edit] });
  }
  for (const region of regions.reverse()) {
    let markdown = view.markdown.slice(region.markdownStart, region.markdownEnd);
    for (const edit of region.edits.reverse()) {
      markdown = markdown.slice(0, edit.start - region.markdownStart) + edit.text + markdown.slice(edit.end - region.markdownStart);
    }
    const replacement = preserveImages(html.slice(region.htmlStart, region.htmlEnd), toHtml(markdown).replace(/\n$/, ""));
    html = html.slice(0, region.htmlStart) + replacement + html.slice(region.htmlEnd);
  }
  return html;
}

type Canonical = string | { tag: string; attrs: [string, string][]; children: Canonical[] };

function canonicalChildren(parent: Tree.ParentNode, verbatim = false, comment = false): Canonical[] {
  const result: Canonical[] = [];
  for (const node of parent.childNodes) {
    if (node.nodeName === "#text") {
      const value = (node as Tree.TextNode).value;
      if (!verbatim && /^[\t\n\f\r ]*$/.test(value) && (element(parent) && ["ul", "ol", "table", "thead", "tbody", "tfoot", "tr"].includes(parent.tagName) ||
          parent.childNodes.some(child => element(child) && blockTag(child.tagName)))) continue;
      const text = verbatim ? value : value.replace(/[\t\n\f\r ]+/g, " ");
      if (typeof result.at(-1) === "string") result[result.length - 1] = result.at(-1) + text;
      else if (text) result.push(text);
      continue;
    }
    if (!element(node)) { result.push(serializeOuter(node)); continue; }
    const tag = ({ b: "strong", i: "em", s: "del", strike: "del" })[node.tagName] ?? node.tagName;
    const task = tag === "li" && attr(node, "data-type") === "taskItem";
    const checkbox = tag === "input" && attr(node, "type") === "checkbox";
    const attrs = node.attrs.filter(({ name, value }) => !(supportedTags.has(node.tagName) && editorAttribute(name, value)) &&
      // Plane v1.5.3 sanitizes comment writes with nh3, which adds this link policy.
      !(comment && tag === "a" && name === "rel" && value === "noopener noreferrer") &&
      !(name === "data-type" && (task || tag === "ul" && value === "taskList")) && !(task && name === "data-checked") && !(checkbox && name === "disabled"))
      .map(({ name, value }): [string, string] => [name, checkbox && name === "checked" ? "" : value]).sort(([a], [b]) => a.localeCompare(b));
    const sensitive = verbatim || ["pre", "code", "textarea", "script", "style"].includes(tag) ||
      /(?:^|;)\s*white-space(?:-collapse)?\s*:\s*(?:pre(?:-wrap|-line)?|break-spaces|preserve(?:-breaks|-spaces)?)(?:\s*!important)?\s*(?:;|$)/i.test(attr(node, "style") ?? "");
    const children = canonicalChildren(task ? { ...node, childNodes: taskChildren(node) } : node, sensitive, comment);
    if (task) children.unshift({ tag: "input", attrs: attr(node, "data-checked") === "true" ? [["checked", ""], ["type", "checkbox"]] : [["type", "checkbox"]], children: [] });
    if (!sensitive && (blockTags.has(tag) || ["li", "th", "td"].includes(tag))) {
      if (typeof children[0] === "string") children[0] = children[0].replace(/^[\t\n\f\r ]+/, "");
      if (typeof children.at(-1) === "string") children[children.length - 1] = (children.at(-1) as string).replace(/[\t\n\f\r ]+$/, "");
      if (tag === "li" && typeof children[0] !== "string" && children[0]?.tag === "input" && typeof children[1] === "string") children[1] = children[1].replace(/^[\t\n\f\r ]+/, "");
    }
    if (tag === "p" && !attrs.length && children.length === 1 && typeof children[0] !== "string" && children[0]?.tag === "image-component") {
      result.push(children[0]); continue;
    }
    if ((tag === "tbody" && !attrs.length) || (tag === "div" && !attrs.length && node.childNodes.some(child => element(child) && blockTags.has(child.tagName))) || (tag === "span" && !attrs.length)) {
      result.push(...children); continue;
    }
    // Editors wrap list-item text in paragraphs; tight Markdown lists do not.
    const normalized = tag === "li" && children.length === 1 && typeof children[0] !== "string" && children[0]?.tag === "p" && !children[0].attrs.length ? children[0].children : children;
    result.push({ tag, attrs, children: normalized });
  }
  return result;
}

export function equivalentHtml(expected: string, actual: string, kind?: "comment"): boolean {
  const canonical = (html: string) => JSON.stringify(canonicalChildren(parseFragment(html), false, kind === "comment"));
  return canonical(expected) === canonical(actual);
}
