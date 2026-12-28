# Keep package install scripts from discovering the dotfiles repository.
for cache_dir in \
    "$HOME/.local/share/pnpm/store" "$HOME/.cache/pnpm" \
    "$HOME/Library/pnpm/store" "$HOME/Library/Caches/pnpm" \
    "$HOME/.npm" "$HOME/.bun/install/cache"; do
  case ":${GIT_CEILING_DIRECTORIES:-}:" in
    *":$cache_dir:"*) ;;
    *) GIT_CEILING_DIRECTORIES="$cache_dir${GIT_CEILING_DIRECTORIES:+:$GIT_CEILING_DIRECTORIES}" ;;
  esac
done
unset cache_dir
export GIT_CEILING_DIRECTORIES

typeset -U path PATH fpath FPATH

for brew_bin in /opt/homebrew/bin/brew /usr/local/bin/brew /home/linuxbrew/.linuxbrew/bin/brew; do
  if [[ -x "$brew_bin" ]]; then
    eval "$("$brew_bin" shellenv zsh)"
    break
  fi
done
unset brew_bin

export PLAYWRIGHT_MCP_BROWSER=chromium
if [[ -z "${PLAYWRIGHT_CORE_PATH:-}" && -d "$HOME/.local/share/mise/installs/npm-playwright-cli/latest/node_modules/playwright-core" ]]; then
  export PLAYWRIGHT_CORE_PATH="$HOME/.local/share/mise/installs/npm-playwright-cli/latest/node_modules/playwright-core"
fi
export AGY_CLI_AUTO_COMPACT_OVERRIDE=320000

[[ -r "$HOME/.cargo/env" ]] && source "$HOME/.cargo/env"
if [[ -r "$HOME/.config/central/env" ]]; then set -a; source "$HOME/.config/central/env"; set +a; fi

if [[ -r "$HOME/.local/share/dotfiles-setup/brew-paths" ]]; then
  while IFS= read -r brew_path; do
    [[ ! -d "$brew_path" ]] || export PATH="$brew_path:$PATH"
  done <"$HOME/.local/share/dotfiles-setup/brew-paths"
fi
unset brew_path

# Keep Mise shims ahead of Homebrew keg-only/opt paths (matching config.fish).
export PATH="$HOME/.local/share/mise/shims:$HOME/go/bin:$HOME/.bun/bin:$HOME/.cargo/bin:$PATH"

# Keep the Cargo launcher ahead of Homebrew's rustup proxies.
export PATH="$HOME/.local/bin:$PATH"
export CLAUDE_CODE_SHELL="$(command -v bash)"
# Keep Antigravity CLI run_command logs free of ANSI/control bytes so truncated outputs stay readable as UTF-8.
if [[ -r "/proc/$PPID/comm" && "$(<"/proc/$PPID/comm")" == "agy" ]]; then
  export NO_COLOR=1 CLICOLOR=0
fi
