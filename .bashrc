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

for brew_bin in /opt/homebrew/bin/brew /usr/local/bin/brew /home/linuxbrew/.linuxbrew/bin/brew; do
  if [ -x "$brew_bin" ]; then
    eval "$("$brew_bin" shellenv bash)"
    break
  fi
done
unset brew_bin

export PLAYWRIGHT_MCP_BROWSER=chromium
if [ -z "${PLAYWRIGHT_CORE_PATH:-}" ] && [ -d "$HOME/.local/share/mise/installs/npm-playwright-cli/latest/node_modules/playwright-core" ]; then
  export PLAYWRIGHT_CORE_PATH="$HOME/.local/share/mise/installs/npm-playwright-cli/latest/node_modules/playwright-core"
fi
export AGY_CLI_AUTO_COMPACT_OVERRIDE=320000

if [ -r "$HOME/.local/share/dotfiles-setup/brew-paths" ]; then
  while IFS= read -r brew_path; do
    [ ! -d "$brew_path" ] || export PATH="$brew_path:$PATH"
  done <"$HOME/.local/share/dotfiles-setup/brew-paths"
fi
unset brew_bin brew_path

# Keep Mise ahead of Homebrew keg-only/opt paths (matching config.fish).
export PATH="$HOME/go/bin:$HOME/.bun/bin:$PATH"
# Drop inherited Mise activation state so it cannot move GNU tools behind /usr/bin.
unset __MISE_ORIG_PATH __MISE_DIFF __MISE_SESSION
command -v mise >/dev/null 2>&1 && eval "$(mise activate bash)"

# Keep the Cargo launcher ahead of Homebrew's rustup proxies.
export PATH="$HOME/.local/bin:$PATH"
case ":$PATH:" in
  *":$HOME/.cargo/bin:"*) ;;
  *) export PATH="$PATH:$HOME/.cargo/bin" ;;
esac

claude() {
  command claude-wrapper "$@"
}

if [ -r "$HOME/.config/central/env" ]; then set -a; . "$HOME/.config/central/env"; set +a; fi

export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"  # This loads nvm
[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"  # This loads nvm bash_completion

command -v shadowtree >/dev/null 2>&1 && eval "$(shadowtree completion bash)"

eval "$(oh-my-posh init bash --config catppuccin_macchiato)"
# Keep Antigravity CLI run_command logs free of ANSI/control bytes so truncated outputs stay readable as UTF-8.
if [ -r "/proc/$PPID/comm" ] && [ "$(cat "/proc/$PPID/comm" 2>/dev/null)" = "agy" ]; then
  export NO_COLOR=1 CLICOLOR=0
fi
