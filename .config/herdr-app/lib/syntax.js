import { tokenize } from "../mods/git-status/vendor/highlight.js";

// Re-exported so native consumers load a single bundled highlighting module.
export { diffWordsWithSpace } from "../mods/git-status/vendor/highlight.js";

const languages = {
  js: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", mts: "typescript", cts: "typescript", jsx: "jsx", tsx: "tsx",
  json: "json", jsonc: "json", yaml: "yaml", yml: "yaml", toml: "toml", md: "markdown", mdx: "markdown", mdown: "markdown", mkd: "markdown", mkdn: "markdown",
  py: "python", sh: "bash", bash: "bash", zsh: "bash", go: "go", rs: "rust", sql: "sql",
  html: "markup", htm: "markup", xml: "markup", svg: "markup", xhtml: "markup", css: "css",
  c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hh: "cpp", hpp: "cpp", hxx: "cpp", cs: "csharp",
  kt: "kotlin", kts: "kotlin", rb: "ruby", ps1: "powershell", psm1: "powershell", psd1: "powershell",
  tf: "hcl", tfvars: "hcl", proto: "protobuf", gql: "graphql", ex: "elixir", exs: "elixir", erl: "erlang",
  hrl: "erlang", ml: "ocaml", mli: "ocaml", clj: "clojure", cljs: "clojure", cljc: "clojure", edn: "clojure",
  hs: "haskell", lhs: "haskell", pl: "perl", pm: "perl", r: "r", rmd: "markdown", vue: "markup", svelte: "markup",
  conf: "ini", cfg: "ini", env: "bash", patch: "diff", bat: "batch", cmd: "batch", fs: "fsharp", fsx: "fsharp",
  m: "objectivec", mm: "objectivec", tex: "latex", sty: "latex", cmake: "cmake",
};
const filenames = { dockerfile: "docker", containerfile: "docker", makefile: "makefile", gnumakefile: "makefile",
  "cmakelists.txt": "cmake", gemfile: "ruby", rakefile: "ruby", "cargo.lock": "toml", "go.mod": "go-mod",
  ".bashrc": "bash", ".bash_profile": "bash", ".zshrc": "bash", ".zprofile": "bash", ".profile": "bash", ".env": "bash" };

export function languageFor(path, text = "") {
  const name = path.split(/[\\/]/).at(-1).toLowerCase(), extension = name.split(".").at(-1);
  if (filenames[name]) return filenames[name];
  if (/^(?:dockerfile|containerfile)\./.test(name)) return "docker";
  if (name.startsWith(".env.")) return "bash";
  if (name.includes(".")) return languages[extension] ?? extension;
  const interpreter = /^#!.*\b(python[\d.]*|[bz]?sh|bash|ruby|perl|node|pwsh)\b/.exec(text.split("\n", 1)[0])?.[1];
  return interpreter?.startsWith("python") ? "python" : ({ sh: "bash", zsh: "bash", bash: "bash", ruby: "ruby", perl: "perl", node: "javascript", pwsh: "powershell" })[interpreter];
}
const roles = {
  keyword: "keyword", atrule: "keyword", tag: "keyword", boolean: "constant", constant: "constant",
  string: "string", char: "string", "attr-value": "string", regex: "string",
  comment: "comment", prolog: "comment", doctype: "comment", number: "number",
  function: "function", "class-name": "type", builtin: "type", property: "property", key: "property",
  "attr-name": "property", selector: "property", operator: "operator", punctuation: "punctuation",
  title: "heading", bold: "heading", url: "string", inserted: "string", deleted: "keyword",
  "code-snippet": "string", "code-language": "type", variable: "property", symbol: "constant",
};

// Shared source highlighting for file previews and both diff panes.
export function syntax(rows, path) {
  const text = rows.map(row => row.text).join("\n");
  const language = languageFor(path, text);
  for (const row of rows) row.spans = [];
  let index = 0;
  function append(token, role = "plain") {
    if (typeof token !== "string") {
      if (Array.isArray(token)) { for (const part of token) append(part, role); }
      else {
        const aliases = Array.isArray(token.alias) ? token.alias : [token.alias];
        const embedded = token.type === "code-block" && typeof token.content === "string"
          ? aliases.find(alias => alias?.startsWith("language-"))?.slice(9) : null;
        if (embedded) append(tokenize(token.content, languageFor(`code.${embedded}`)));
        else append(token.content, roles[token.type] ?? aliases.map(alias => roles[alias]).find(Boolean) ?? role);
      }
      return;
    }
    const parts = token.split("\n");
    for (let i = 0; i < parts.length; i++) {
      if (i) index++;
      if (parts[i] && rows[index]) rows[index].spans.push({ text: parts[i], role });
    }
  }
  // A Markdown hunk may contain the end of YAML front matter without its opening fence.
  const opening = /^---\r?\n/.exec(text)?.[0].length ?? 0;
  const fence = /^---\r?$/m.exec(text.slice(opening));
  const end = fence ? opening + fence.index : -1;
  // Backtracking grammars on minified lines can exhaust the native VM's execution budget.
  if (rows.some(row => row.text.length > 1000)) append(text);
  else if (language === "markdown" && end > 0 && /^\s*(?:-\s*)?[\w-]+:\s/m.test(text.slice(0, end))) {
    append(tokenize(text.slice(0, end), "yaml")); append(tokenize(text.slice(end), "markdown"));
  } else append(tokenize(text, language));
}

export function expandTabs(row) {
  let column = 0;
  for (const span of row.spans) {
    span.text = span.text.replace(/\t|[^\t]+/g, part => {
      const expanded = part === "\t" ? " ".repeat(4 - column % 4) : part;
      column += expanded.length; return expanded;
    });
  }
  row.columns = column;
}
