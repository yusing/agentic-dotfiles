const catalog = (await Bun.file(new URL("./node_modules/prismjs/components.json", import.meta.url)).json()).languages;
const list = value => [value ?? []].flat();
const result = await Bun.build({
  entrypoints: [new URL("./highlight.js", import.meta.url).pathname],
  outdir: new URL("./vendor", import.meta.url).pathname,
  naming: "highlight.js", target: "browser", format: "esm", minify: true,
  plugins: [{ name: "prism-lazy-components", setup(build) {
    // Component scripts build their grammars at top level with Prism in scope. Defer each script into
    // a load(Prism) function, keeping Prism module-local in the native host, and attach the language
    // keys and dependencies from Prism's catalog so highlight.js can load a grammar on first use.
    // `rest` marks grammars with `rest` references, which Prism expands in place when tokenizing.
    build.onLoad({ filter: /\/components\/prism-(?!core\.)[\w-]+\.js$/ }, async ({ path }) => {
      const id = /prism-([\w-]+)\.js$/.exec(path)[1], entry = catalog[id], source = await Bun.file(path).text();
      if (!entry) throw new Error(`Prism catalog has no language component ${id}`);
      const metadata = { id, keys: [id, ...list(entry.alias)], require: list(entry.require),
        optional: list(entry.optional), modify: list(entry.modify), rest: /\brest\s*[:=]/.test(source) };
      const fields = Object.entries(metadata).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(", ");
      return { contents: `export default { ${fields}, load(Prism) {\n${source}\n} };\n`, loader: "js" };
    });
  } }],
});
if (!result.success) { for (const log of result.logs) console.error(log); process.exit(1); }
for (const name of ["prismjs", "diff"]) {
  await Bun.write(new URL(`./vendor/${name}.LICENSE`, import.meta.url), Bun.file(new URL(`./node_modules/${name}/LICENSE`, import.meta.url)));
}
console.log(`Built native highlighting: ${result.outputs[0].size} bytes`);
