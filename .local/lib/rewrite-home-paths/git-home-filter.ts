
import { extname } from "node:path";
import { expandsHome, homeReplacer, rewriteConfig } from "./rewrite-home-paths.ts";

function hasConflictMarkers(text: string): boolean {
  return (
    /^<{7,}(?: |\r?$)/m.test(text) &&
    /^={7,}\r?$/m.test(text) &&
    /^>{7,}(?: |\r?$)/m.test(text)
  );
}

const [mode, filename] = Bun.argv.slice(2);

if (!["clean", "smudge"].includes(mode) || !filename) {
  throw new Error("usage: git-home-filter <clean|smudge> <file>");
}

const home = mode === "clean" ? "$HOME" : process.env.HOME;
if (!home) throw new Error("HOME is not set");

const expandHome =
  mode === "smudge" &&
  expandsHome(filename);

const input = await Bun.stdin.text();

let output: string;
try {
  output = rewriteConfig(input, extname(filename), home, expandHome);
} catch (error) {
  if (!hasConflictMarkers(input)) {
    const reason = error instanceof Error ? error.message : "invalid configuration";
    console.error(`git-home-filter: ${filename}: ${reason}`);
    process.exit(1);
  }
  output = homeReplacer(home, expandHome)(input);
}

process.stdout.write(output);
