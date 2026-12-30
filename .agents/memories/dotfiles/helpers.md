# Helper and hook implementations

This file owns the implementation form of user-owned helpers and hooks. Load it
when adding, changing, compiling, versioning, or reviewing one.

## Allowed forms

A user-owned helper or hook is one of:

- a short, simple POSIX `sh` or bash script: no second interpreter, no JSON
  parser, no command-language detector, a few dozen lines of linear logic
- TypeScript compiled with `scriptc` or `bun build --compile` to a native
  binary; the registered command is that binary

Write TypeScript source next to a changelog. Compile before use. Register the
compiled path. Do not register Python, and do not register `bun`, `node`, or
`ts-node` on the TypeScript source.

## Hook budget

Each user-owned hook must finish its own work in under 10ms on a 2-core ARM
machine of Oracle_US class. Use `scriptc` for hooks so startup stays inside
that budget. Use scriptc for helpers where it preserves the existing behavior.
Keep Bun builds for helpers that need Bun-only APIs or dependencies scriptc
cannot yet run compatibly.

Required calls to tools the hook exists to run (`git`, `skills-mgr`, a
guidelines binary) sit outside the 10ms budget. Do not add other work that
would miss 10ms besides those required calls.

## Versioning

Every user-owned helper and hook has a version and a changelog. Compiled
programs print the version on `--version`. Shell scripts carry a `version:`
comment at the top. The changelog records every version.
Within one commit or dirty worktree, the version should be bumped at most ONCE.

## Compile

`.local/bin/compile-agent-tools` builds missing or changed binaries for the current
machine, reusing executables when their source and build inputs are unchanged.
`setup.sh` and the Git merge/rebase hooks run it. Its short shell bootstrap builds
the compiler engine from `.local/lib/compile-agent-tools/compile-agent-tools.ts`.

Compare `compile-agent-tools --fingerprints` on two machines to check
source drift. Each line is a SHA-256 and target name. The fingerprint
covers relative input paths and contents, including shared sources and
dependency locks, not host paths, compilers, or executable bytes. The
wrapper can rebuild the compiler engine but skips target builds and
dependency installation. Keep machine-specific build digests local.

Helper and hook source lives beside its changelog. The runnable form is the compiled
binary under `.codex/hooks/bin/` for hooks, and the helper's
path under `.local/bin/` for helpers.


A hook's build inputs include its source and shared `.codex/hooks/lib/`
files. `go_quality` also imports `subagent_exec_guard.ts`, and
`environment_watch` imports `resource_watch.ts`. Keep hook-specific inputs
in the compiler roster, outside the shared library. Otherwise every hook
inherits their rebuild triggers and any `flock` FFI dependency.

Tests are not helpers or hooks.


## Public projection

`.local/lib/project-public-config/project-public-config.ts` owns the filtered output of
`.local/bin/project-public-config`. The helper reads a committed revision, defaulting to
`HEAD`; working-tree edits are not projection inputs. `--check` validates without writing a
destination; `--check --staged` validates index blobs, including an unborn index, without
rewriting the index. The pre-commit hook compiles the current projector source, matching
the publication policy, and checks indexed content alongside the staged secret scan.
The projector update need not be staged first. The hook uses `--new-missing-only` to
allow unchanged broken references on unrelated commits; staging the projector itself
requires all references to resolve. Ordinary projection/check commands remain strict.
Public instruction routes, README links, and symlink targets
must resolve within the filtered output.

The read-only `--fingerprint --revision <commit>` command compares resolved
output using the current policy without materializing historical snapshots.
It ignores missing documentation references for comparison only; ordinary
projection and disclosure checks remain strict.


Keep source-only Markdown guidance in complete paragraphs or sections between standalone
`<!-- public-config:omit -->` and `<!-- /public-config:omit -->` lines. The helper removes
those blocks before disclosure validation. Markers must be paired and cannot nest; malformed
blocks fail before destination writes. Keep each surrounding sentence and list readable when
the block is omitted. Code-fenced examples are literal content, not projection directives.

Maintain the source docs and projector together when public ownership or included paths change.
Publish helper sources and required build inputs, not machine-specific compiled binaries.
