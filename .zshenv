typeset -U path PATH fpath FPATH

for brew_bin in /opt/homebrew/bin/brew /usr/local/bin/brew /home/linuxbrew/.linuxbrew/bin/brew; do
  if [[ -x "$brew_bin" ]]; then
    eval "$("$brew_bin" shellenv zsh)"
    break
  fi
done
unset brew_bin

export PLAYWRIGHT_MCP_BROWSER=chromium

[[ -r "$HOME/.cargo/env" ]] && source "$HOME/.cargo/env"
export PATH="$HOME/.local/share/mise/shims:$HOME/go/bin:$HOME/.bun/bin:$HOME/.cargo/bin:$PATH"

if [[ -r "$HOME/.local/share/dotfiles-setup/brew-paths" ]]; then
  while IFS= read -r brew_path; do
    [[ ! -d "$brew_path" ]] || export PATH="$brew_path:$PATH"
  done <"$HOME/.local/share/dotfiles-setup/brew-paths"
fi
unset brew_path

# Keep the Cargo launcher ahead of Homebrew's rustup proxies.
export PATH="$HOME/.local/bin:$PATH"
