import Prism from "prismjs/components/prism-core.js";
// build.js turns each component into Prism's metadata plus a `load(Prism)` function, so importing
// constructs no grammars. Building every grammar at once exceeds the native VM's execution budget.
import markup from "prismjs/components/prism-markup.js";
import css from "prismjs/components/prism-css.js";
import clike from "prismjs/components/prism-clike.js";
import javascript from "prismjs/components/prism-javascript.js";
import typescript from "prismjs/components/prism-typescript.js";
import jsx from "prismjs/components/prism-jsx.js";
import tsx from "prismjs/components/prism-tsx.js";
import json from "prismjs/components/prism-json.js";
import yaml from "prismjs/components/prism-yaml.js";
import toml from "prismjs/components/prism-toml.js";
import markdown from "prismjs/components/prism-markdown.js";
import python from "prismjs/components/prism-python.js";
import bash from "prismjs/components/prism-bash.js";
import go from "prismjs/components/prism-go.js";
import rust from "prismjs/components/prism-rust.js";
import sql from "prismjs/components/prism-sql.js";
import c from "prismjs/components/prism-c.js";
import cpp from "prismjs/components/prism-cpp.js";
import csharp from "prismjs/components/prism-csharp.js";
import java from "prismjs/components/prism-java.js";
import kotlin from "prismjs/components/prism-kotlin.js";
import swift from "prismjs/components/prism-swift.js";
import ruby from "prismjs/components/prism-ruby.js";
import markupTemplating from "prismjs/components/prism-markup-templating.js";
import php from "prismjs/components/prism-php.js";
import docker from "prismjs/components/prism-docker.js";
import makefile from "prismjs/components/prism-makefile.js";
import powershell from "prismjs/components/prism-powershell.js";
import lua from "prismjs/components/prism-lua.js";
import hcl from "prismjs/components/prism-hcl.js";
import graphql from "prismjs/components/prism-graphql.js";
import protobuf from "prismjs/components/prism-protobuf.js";
import r from "prismjs/components/prism-r.js";
import diff from "prismjs/components/prism-diff.js";
import ini from "prismjs/components/prism-ini.js";
import properties from "prismjs/components/prism-properties.js";
import zig from "prismjs/components/prism-zig.js";
import nix from "prismjs/components/prism-nix.js";
import scala from "prismjs/components/prism-scala.js";
import perl from "prismjs/components/prism-perl.js";
import dart from "prismjs/components/prism-dart.js";
import elixir from "prismjs/components/prism-elixir.js";
import erlang from "prismjs/components/prism-erlang.js";
import ocaml from "prismjs/components/prism-ocaml.js";
import clojure from "prismjs/components/prism-clojure.js";
import haskell from "prismjs/components/prism-haskell.js";
import groovy from "prismjs/components/prism-groovy.js";
import scss from "prismjs/components/prism-scss.js";
import less from "prismjs/components/prism-less.js";
import batch from "prismjs/components/prism-batch.js";
import fsharp from "prismjs/components/prism-fsharp.js";
import objectivec from "prismjs/components/prism-objectivec.js";
import latex from "prismjs/components/prism-latex.js";
import cmake from "prismjs/components/prism-cmake.js";
import goModule from "prismjs/components/prism-go-module.js";

// Load order: every component follows the components it requires, optionally embeds or modifies.
const components = [markup, css, clike, javascript, typescript, jsx, tsx, json, yaml, toml, markdown, python, bash,
  go, rust, sql, c, cpp, csharp, java, kotlin, swift, ruby, markupTemplating, php, docker, makefile, powershell, lua,
  hcl, graphql, protobuf, r, diff, ini, properties, zig, nix, scala, perl, dart, elixir, erlang, ocaml, clojure, haskell,
  groovy, scss, less, batch, fsharp, objectivec, latex, cmake, goModule];
// prism-javascript rewrites the class-name pattern that clike shares with every grammar extended from it
// afterwards. Prism's catalog omits this, so record it to keep building those grammars after JavaScript.
javascript.modify.push("clike");
const byId = new Map(components.map(component => [component.id, component]));
const byKey = new Map(components.flatMap(component => component.keys.map(key => [key, component])));
// Extending a grammar copies its `rest` references.
for (const component of components) component.rest ||= component.require.some(id => byId.get(id).rest);
const loaded = new Set();

// A grammar loads with its dependencies and with the bundled components that modify it, such as CSS and
// JavaScript inside markup. Prism expands `rest` references in place on first tokenization, so a grammar
// extending one built from them must load before it is used. Grammars load together in `components`
// order and none loads twice, so each one is built exactly as if every grammar had been loaded at once.
function collect(component, group) {
  if (loaded.has(component) || group.has(component)) return;
  group.add(component);
  for (const id of [...component.require, ...component.optional, ...component.modify]) {
    const dependency = byId.get(id);
    if (dependency) collect(dependency, group);
  }
  for (const other of components) {
    if (other.modify.includes(component.id) || component.rest && other.require.includes(component.id)) collect(other, group);
  }
}

export function tokenize(text, language) {
  const component = byKey.get(language);
  if (component && !loaded.has(component)) {
    const group = new Set();
    collect(component, group);
    for (const member of components) if (group.has(member)) { member.load(Prism); loaded.add(member); }
  }
  if (!Prism.languages[language]) return [text];
  // JSX and embedded languages use the same hooks as Prism.highlight, without HTML.
  const env = { code: text, grammar: Prism.languages[language], language };
  Prism.hooks.run("before-tokenize", env);
  env.tokens = Prism.tokenize(env.code, env.grammar);
  Prism.hooks.run("after-tokenize", env);
  return env.tokens;
}
export { diffWordsWithSpace } from "diff";
