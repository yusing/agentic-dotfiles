# Changelog

## 2.32.0

Allow one Mise package to provide several commands. Upgrade them together
by any command name or the tool ID. On macOS, download the Linux archive
once, verify its checksum and test every command before replacing wrappers.

## 2.31.0

Declare upstream Debian packages, cask setup and Linux wrappers in
`setup.json`. Keep image and runtime templates in the checkout.
Mount the Claude directory read-only for Kantei and use the Mac's DNS
without forwarding credentials from the shell.

## 2.30.0

Route Kantei's Docker commands to the host Kiri engine on macOS. Warn
on stderr when sharing the engine instead of starting a nested daemon.

## 2.29.0

Include Claude Code, Chromium and a disposable Docker daemon for Kantei
inside Kiri on macOS.

## 2.28.0

Use the Linux Mise locks for Kantei, Kagami and Togi on macOS. Install
Kiri wrappers with persistent caches instead of native Mise shims.

## 2.27.0

Install Kiri via Homebrew cask on macOS, AUR on Arch, and verified
upstream packages on Debian and Ubuntu.

## 2.26.1

Enable the tracked Git hooks in existing dotfiles checkouts with no hooks
path configured so pulls rebuild changed agent tools automatically.

## 2.26.0

Add `configure_macos_agent_tuning` for macOS hosts: create
`.metadata_never_index` in code/container/DerivedData directories to keep
Spotlight off active builds, add Time Machine exclusions via `tmutil`, enable
Reduce Transparency and Reduce Motion, and allow `pmset -c sleep 0 disksleep 0
womp 1` in `/etc/agentic-dotfiles-setup-root` (1.2.0).

## 2.25.0

Register Central MCP for Claude Code and Antigravity. Like Mekugi, both
use Central's stdio bridge so non-interactive sessions can load credentials
from the local Central configuration.

## 2.24.0

Register Ardia Browser alongside Penpot during Claude Code and Antigravity
setup. All three clients connect directly to the Mac mini over SSH or
use the local Ardia service on the Mac itself.

## 2.23.0

Run `rustup update` during `setup.sh --upgrade` when `rustup` is enabled and
installed.

## 2.22.0

Enable hourly Rust cache collection for Linux users with systemd and
`cargo-cas-restore` installed.

## 2.21.0

Allow pacman cache-clean flags (`-Sc`, `-Scc`, `-c`, `--clean`) in
`/etc/agentic-dotfiles-setup-root` (1.1.0) so `disk-clean` can clear the
pacman package cache passwordlessly on Arch Linux.

## 2.20.0

Add Mekugi to the vendor installs (`~/.local/bin/mekugi`) and manage native
`mekugi-connector` / `mekugi-web` user services (systemd on Linux, LaunchAgent
on macOS) from `~/.config/mekugi/connector.env`.

## 2.19.0

Upgrade CloakBrowser to 0.8.1 with a compatible Playwright driver.
Chromium downloads now require a license. Setup restricts access to the
saved key after checkout.

## 2.18.0

Add Patchwright and CloakBrowser to the browser group and download their
Chromium builds during setup. Pin CloakBrowser to 0.6.5 for keyless use.

## 2.17.0

Register private Penpot MCP definitions with Claude Code and Antigravity CLI
during their normal vendor setup, preserving other user MCP servers.

## 2.16.0

Remove the `mosh` group, the Mosh fork vendor install and source-revision upgrade
check, its `dev` profile and `legacy` entries, and the Mosh fork setup help
notes.

## 2.15.2

Wake the Python dependency lock supervisor as soon as setup is interrupted or
mise exits. Cancellation now stops mise and its descendants immediately instead
of at the supervisor's next once-per-second check. A dead setup driver is still
detected within a second.

`SETUP_PYTHON_LOCK_TIMEOUT` now accepts fractional seconds such as `0.5`. Zero,
negative, and non-numeric values are still rejected.

## 2.15.1

Link `cc` and `c++` to the Brew LLVM drivers with plain `ln -s` instead of
GNU-only `ln -sT`. The surrounding guard already rejects any existing
destination, so behavior is unchanged and the step also runs with BSD `ln`.

## 2.15.0

Remove the Devin CLI and Grok CLI vendor installs from the `agent-clis` group,
the Devin XERJ MCP registration, the Grok-specific `HOME` isolation for its
installer and updater, the Devin `setup` wizard skip, and `~/.grok/bin` from
setup's `PATH`.

## 2.14.2

Keep GNU Unifont in the APT Chromium package set only. The Arch Chromium
package set no longer requires the AUR-only `bdf-unifont`.

## 2.14.1

Isolate `HOME` when running Antigravity CLI's vendor installer and Grok CLI's
installer and updater so they do not append `PATH` blocks to tracked shell
profiles or overwrite `.config/fish/completions/grok.fish`.

## 2.14.0

Start XERJ's read-only, loopback-only MCP endpoint with the local search
service when the `agent-core` tool group is selected. Register it at user
scope in installed Claude Code, Devin, and Antigravity CLIs.

## 2.13.0

Switch `agent-core` from `pipx:graphifyy` to `github:xerj-org/xerj` and
`browser` from `npm:agent-browser` to `npm:@playwright/cli`. Run
`skills-mgr sync`, `playwright-cli install-browser chromium`, and idempotent
`xerj service install --insecure --data-dir ~/.local/share/xerj/data` during
setup when their respective tools are selected.

## 2.12.0

Add the `lean` tool group, which installs Brew's `elan-init` for `elan`,
`lean`, and `lake`. The `dev` and `full` profiles include it.

## 2.11.2

Stop installing APT's `build-essential`, including during Homebrew bootstrap.
Use Brew LLVM, Binutils, and Make for Debian and Ubuntu build groups. Keep the
host C/C++ SDK for linking, and expose Clang as `cc` and `c++` when those
local command paths are free.

Keep git-delta in `shell`, shadowtree-lsp in `dev-tui`, and Linux Chromium
runtime libraries in `chromium`. The `dev` and `full` profiles retain
these tools; headless agent setups no longer select them implicitly.

## 2.11.1

Keep Linux WebKitGTK and its dependencies out of the Chrome-oriented
`browser` group. Select `webkit` to install it explicitly; `full` still
includes it. Filtered setup reports the Mise tools it verified without
listing unselected tools as missing.

## 2.11.0

Add `--tools=SPEC` (and `SETUP_TOOLS`) to install or upgrade a subset of
declared tools via profiles (`full`, `dev`, `agent`, `agents`, `core`) or
comma-separated tool groups (such as `--tools=agent,rust` or
`--tools=go,rust`). Split minimal non-interactive `core` from interactive
`shell`, `clipboard`, `dev-tui`, headless `agent-core`, vendor `agent-clis`,
and `lint` so agent sandboxes can skip human shell/desktop tools and other
agent CLIs. Specific groups always include `core`, preserve the full tracked
Mise config and lockfile, and skip unselected native packages, Mise tools,
vendors, and optional helper steps.

## 2.10.14

Prefer Homebrew on Arch for standalone tools (including rustup, rust-analyzer,
sccache, Go, Bun, Fish, Zsh and its plugins, PostgreSQL 18, and CLI utilities)
while keeping pacman for packages depended on by other Arch system packages.
Remove `system-time` from Arch pacman selection so `time` is not installed by
both managers, and reject Arch configs that split a command or `system-<name>`
pair across pacman and Homebrew.

## 2.10.13

Skip the trailing interactive `devin setup` wizard when running the Devin CLI
vendor installer non-interactively, and propagate vendor installer/updater
failures cleanly.

## 2.10.12

Register Git home filters without double-quoting Git's pathname placeholder,
so checkout expands portable home paths in client configuration.

## 2.10.11

Stop installing standalone Codex through setup. Mekugi is installed separately.

## 2.10.10

Accept version-only Cargo backend locks during setup validation, including
cargo-sweep, without requiring platform download artifacts.

## 2.10.9

Prefer declared pacman packages on Arch over Homebrew fallbacks, including
Python, LLVM/Clang, WebKitGTK and native CLI tools. Verify pacman ownership
instead of accepting a Brew executable. Prune inactive mise-owned native
command shims after tool reconciliation when a system replacement exists.

## 2.10.8

Align shell smoke checks and browser-engine guidance with the configured Chrome
engine. Document full upgrades through setup itself and separate manual Rust
provisioning and stale-tool retirement from setup's current responsibilities.
Clear ShellCheck findings while preserving package-manager scoping, repository
detection, clipboard retirement, and Homebrew alignment checks.

## 2.10.7

Disable Homebrew install and upgrade confirmation. Install a root-owned internal
helper and a per-user NOPASSWD rule for setup package and login-shell operations.
Initial installation or helper updates may require sudo authentication; unchanged
reruns reuse the rule, including yay and makepkg elevation on Arch.

The embedded root helper starts at version 1.0.0, validates supported operations,
and runs package managers with a clean environment.

## 2.10.6

Skip rebuilding the Mosh fork during full upgrades when the installed launcher,
client, and server identify the latest upstream commit. Keep installation for
missing, older, or unrecognized builds, and report failed revision checks.

## 2.10.5

Use the shared native installer on Linux and macOS. Provision Brew-managed
languages and reconcile exact package ownership through compiled helpers.
Skip optional APT recommendations during installation and upgrades.

## 2.10.4

Manage Composer, cloc, rga, media and development utilities, Ruby, and Zsh
plugins through Homebrew. Load the managed plugins in Zsh. Manage Bazel,
go-swagger, gh-dash, and mcdu through mise. Manage the Tree-sitter CLI and runtime
library through Homebrew on Linux and macOS. Declare WebKitGTK libraries for
both Debian/Ubuntu and Arch; skip Linux-specific packages on macOS. Manage
tonistiigi/binfmt's Linux command through mise and document its Docker image
for emulator installation on Linux and macOS. Leave registration manual.
Manage PostgreSQL 18 through Homebrew without migrating existing databases.
Load declared Homebrew command paths in Zsh as well as Fish and Bash.
Declare Linux OpenBSD netcat sources and retain macOS's built-in nc. Manage
Pyflakes through mise; install PyYAML into mise Python, which already provides pip.
Keep only remaining unmanaged packages in
arch-deps.txt. Reconcile migrated distro packages only after validating their
replacements, retaining copies that installed applications still require.

Replace the mocked setup test suite with offline configuration, real compiler,
cross-platform package selection, and managed Zsh startup smoke checks.

## 2.10.3

Probe scriptc's version instead of accepting its executable placeholder as a
working compiler. Repair incomplete locked installations on normal setup and
named upgrades, and validate the repaired compiler before continuing.

Declare old APT and Pacman packages from the Linuxbrew migration for cleanup.
Include optional tools only when their Homebrew replacements are available.
Retain system shells and packages required by other installed software.

## 2.10.2

Point setup help at Mosh image paste. Setup still retires old push services
and backs up their remaining files.

## 2.10.1

Pin scriptc to 0.2.6. Run its native-CLI installer through the mise postinstall
hook, trusting only scriptc's Bun lifecycle script.

## 2.10.0

Install the stable Lightpanda 1.0.0 release through mise. Set
AGENT_BROWSER_ENGINE=lightpanda in Fish, Zsh, and Bash.

## 2.9.1

Keep login-shell authentication prompts and errors visible during both unprivileged
chsh attempts, so setup does not appear to stall while waiting for a password.

## 2.9.0

Support Homebrew-selected native packages on Linux alongside distro bootstrap
packages. Use bottled Bash, Zsh, Strace, development tools, and libraries instead
of old distro packages or shell source builds. Share selected Homebrew keg paths
with Bash, Zsh, and Fish, and expose their pkg-config metadata to vendor builds.
Retain system shells and bootstrap packages; reconcile declared Strace leftovers
only after checking the Homebrew replacement.

## 2.8.2

Show package-labeled Python dependency lock progress with elapsed updates every
30 seconds. Limit each Python tool's lock resolution to 600 seconds, configurable
with SETUP_PYTHON_LOCK_TIMEOUT, and stop mise and its descendants on timeout or
cancellation without publishing the candidate config, lock or dependency graphs.
Resolve portable Python graphs once across the selected platforms rather than
repeating the dependency resolution for Linux and macOS.

## 2.8.1

Skip locked mise installation when the requested versions are already installed,
bootstrap only missing Go/Bun runtimes, and regenerate shims only after an install,
command repair, or missing shim. Probe the Go proxy when resolving Go changes or
installing tools, rather than on every normal rerun, and share the selection across
lock resolution and installation. Keep helper compilation
content-based so unchanged binaries are reused while source and compiler changes
still rebuild them.

Skip vendor legacy mise uninstalls when no old version remains. Retire clipboard
services only when present and reload user units only after moving legacy units.

## 2.8.0

Declare the Mosh fork through the existing vendor installer and legacy-package cleanup configuration, with native source-build prerequisites. Use built-in Mosh image paste while retaining SSH image pull; keep setup free of Mosh-specific installation logic.

Stream labeled progress from all vendor installers while preserving bounded parallel installation and aggregated failures.

## 2.7.1

Use per-paste SSH image attachments without remote Xvfb. Stop installing Xvfb for clipboard forwarding; retain recoverable retirement of legacy push services and helpers.

## 2.7.0

Replace clipboard push setup with recoverable retirement of old services, LaunchAgent, and helpers. Use session-scoped SSH clipboard pull; leave shared Tailscale and linger settings unchanged.

## 2.6.0

Set the Tailscale operator on the sending host too. It was applied only on the receiver, so `clip-watch` on a Wayland desktop failed every push with `Access denied: file access denied`; `tailscale file cp` needs the operator just as `tailscale file get` does.

Also enable `clip-watch` whenever `wl-paste` is installed rather than only when `$WAYLAND_DISPLAY` is set, and start it separately. The unit is `PartOf=graphical-session.target`, so a setup run over ssh or from a tty now leaves it enabled for the next graphical session instead of skipping it.

## 2.5.0

Run the clip-watch pasteboard watcher on macOS as the `local.clip-watch` LaunchAgent. Setup writes its plist under `~/Library/LaunchAgents` and restarts it on each run so a rebuilt watcher takes over. It replaces the skhd Ctrl+V binding, whose re-sent key typed a bare `v`; setup still reloads a running skhd so the removed binding goes away. A missing watcher warns instead of stopping setup.

## 2.4.0

Configure image paste at the end of setup. The Linux host whose tailnet address matches `clip-push --target` becomes the receiver: setup makes the user the Tailscale operator and enables linger when either is missing, then enables `clip-xvfb` and `clip-recv`. A Wayland session enables `clip-watch`. macOS reloads a running skhd. A failed service step warns instead of stopping setup, and root runs or hosts without a systemd user manager skip it.

## 2.3.1

Install the packages that let agents paste images over mosh: xclip and Xvfb on Linux, where clip-recv loads images into a headless X clipboard; wl-clipboard (optional) for Wayland hosts; and pngpaste on macOS for clip-push. Tailscale is not declared, because apt needs Tailscale's own repository and macOS normally uses the app.

## 2.3.0

Accept tool names after `--upgrade`, such as `setup.sh --upgrade git-agent`. A name is a mise tool identifier from `setup.json` or its command. Setup re-resolves only those lock entries (and declarations changed in JSON), installs the lock, and confirms each named command. It skips native packages, vendors, the checkout, helper compilation, and final verification. Unknown, ambiguous, or inapplicable names stop before any lock change.

Also carry the tracked Python tool dependency graphs in `.config/mise/locks/` through lock resolution. Before this, setup resolved in a temporary tree and copied back only `mise.lock`, and mise re-resolved each missing graph against the current package index. Machines then locked different digests for the same tool version. Setup now seeds the existing graphs, keeps only the graphs the lock references, and rejects a lock whose sidecar is missing or has a different digest.

## 2.2.9

Install tailcat from Homebrew on macOS and from the tailscale/tailcat Linux release archive. A mise tool can declare that native package inline for the operating systems outside its `os` list. Setup keeps the field out of generated mise configuration, rejects a declaration that would install both sources on the same operating system, and removes a leftover mise install on macOS when the native package owns the command. eza and llvm use the same declaration. A native block can set its package name, a keg-only Homebrew prefix, and version alignment so the formula stays on the locked mise version. A mise shim for a tool that does not apply on the current operating system does not count as that Homebrew install.

## 2.2.8

Pin scriptc to 0.0.36, the last release validated with the maintained hooks. Version 0.1.2 ships its Linux x64 LLVM helper without executable permission and, after that is corrected, rejects existing shell-parser code with SC1090 errors. Keep the pin during `--upgrade` until a newer release passes `compile-agent-tools`.

## 2.2.7

Reuse validated setup configuration queries within each run instead of starting Python for every lookup. Read installed Go toolchains once during ownership cleanup, skip replacement probes for absent legacy files, and avoid duplicate mise command probes and unnecessary reshimming. Locked tool reconciliation, repair, and final verification remain enabled.

## 2.2.6

Probe Homebrew casks explicitly when checking installed packages. Recognize installed fonts during setup verification, skip reinstalling them, and include them in native upgrades.

## 2.2.5

Install Cascadia Code NF, Cascadia Mono NF, IBM Plex Sans, and JetBrainsMono Nerd Font on macOS. The tracked Kaku configuration preserves stock fonts and theme-dependent weights, adding JetBrainsMono Nerd Font Mono as a fallback. Include declared Homebrew casks alongside formulae in native upgrade detection and execution; Linux package selections are unchanged.

## 2.2.4

Use a compiled TypeScript helper with syntax-aware JSON and TOML parsers to normalize /home, /User, and /Users home paths and agent configuration $HOME references. Merge colliding keys recursively in source order, keeping later conflicting values. Retain comments and untouched formatting when no merge is needed. Run rewriting after tools and helpers are installed.

## 2.2.3

Skip Git setup only when the home repository has a commit at HEAD, including worktrees. Continue bootstrap for empty repositories, reusing the expected origin and rejecting unrelated origins. Preserve non-empty repository configuration and state while continuing tool setup.

## 2.2.2

Disable mise Go toolchain GOBIN redirection. Validate Go-package commands in their own mise installation, reinstall missing package binaries even when a stray copy exists, and remove duplicate declared Go commands from installed Go toolchains only after validating the replacement. Preserve unrelated commands and links to the replacement.

## 2.2.1

Bypass mise's remote-version cache when resolving added or changed tools and full --upgrade runs. Keep unchanged locks on normal setup runs, and leave unrelated caches intact.

## 2.2.0

Upgrade installed native packages from the active JSON inventory on --upgrade. Target the first installed package alternative per declaration, include optional packages, and propagate upgrade failures. Keep plain setup install-only and avoid upgrading Homebrew LLVM twice. On Arch, perform a full system upgrade through yay before native installation; require a regular user account for Arch upgrades.

## 2.1.1

Manage wrk through the native package manager instead of a pinned mise source build. Remove its custom build requirement and native-package removal rule. Check package-manager status for required packages without executable probes, including failure recovery and final verification.

## 2.1.0

Use setup.json as the single package source, including mise settings and declarations. Generate mise TOML and reconcile added, changed, and removed lock entries on plain setup, preserving unchanged versions and artifacts. Keep --upgrade as the full-refresh operation and preserve the previous config/lock on resolution or validation failures.

## 2.0.1

Check the private Go proxy once with a two-second limit before Go work. Use the public proxy for the run when the private server or DNS is unavailable; retry the private server on the next run.

## 2.0.0

- Read native package mappings, probes, vendor installers, and legacy cleanup rules from `setup.json`.
- Derive mise tool membership and platform restrictions from its TOML configuration; command-name overrides are optional JSON metadata.
- Bootstrap Python TOML support when needed and respect per-tool OS restrictions during lock generation and validation.
- Support `--config` and read-only `--check-config`, with automatic config download for standalone bootstrap.
- Verify only configured packages and vendors; limit vendor installation to four concurrent jobs.
