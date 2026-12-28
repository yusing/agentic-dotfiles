# Togi

Togi checks a built web UI for visual defects without a browser: focus
borders, border and elevation misuse, stray or doubled dividers, misaligned
insets, padding, and text that is cut off or overlaps. `togi rules` lists
the rules.

Run it after changing UI, once the stories for the changed states exist and
before sharing or committing. Build with the project's own command, into a
scratch directory when the output is not ignored by Git:

```sh
bunx storybook build -o "$out"
togi check "$out" --source src --filter <story-id-text>
```

- `--filter` limits the run to the affected stories. Drop it after changing
  shared components, tokens or global styles.
- Without Storybook, pass the app's build directory and `--routes /,/login`.
  The network is off, so expect loading or error screens.
- Fix findings on the components you changed. Report findings elsewhere as
  existing; don't widen the change to fix them.
- Open the story before acting on a finding you doubt. For a false positive
  or an intended exception, add a `togi.toml` entry with the reason. Never
  restyle a correct UI to silence a rule.
- Read the coverage line. `partly` and `blank` states were not fully
  checked; say so when they include the changed ones.

In repositories whose `.kantei.toml` has a `[togi]` section, `kantei run`
does this itself and lists only the defects that are new since the base.
Still run togi while you work, since Kantei runs last.

A clean run covers geometry and computed styles only. It does not replace
looking at the rendered story or the checks in `FRONTEND.md`.
