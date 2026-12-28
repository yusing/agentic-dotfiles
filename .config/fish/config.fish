# Keep package install scripts from discovering the dotfiles repository.
for cache_dir in \
    "$HOME/.local/share/pnpm/store" "$HOME/.cache/pnpm" \
    "$HOME/Library/pnpm/store" "$HOME/Library/Caches/pnpm" \
    "$HOME/.npm" "$HOME/.bun/install/cache"
    if not contains -- "$cache_dir" (string split : -- "$GIT_CEILING_DIRECTORIES")
        set -gx GIT_CEILING_DIRECTORIES (string join : -- "$cache_dir" $GIT_CEILING_DIRECTORIES)
    end
end

for brew_bin in /opt/homebrew/bin/brew /usr/local/bin/brew /home/linuxbrew/.linuxbrew/bin/brew
    if test -x $brew_bin
        eval ($brew_bin shellenv fish)
        break
    end
end

if status is-interactive
    function echo-error -a message
        echo "$message" >&2
    end
else
    function echo-error
        return 1
    end
end

set -x OPENSPEC_TELEMETRY 0
set -x DO_NOT_TRACK 1
set -x DISABLE_TELEMETRY 1
set -x OMO_DISABLE_POSTHOG 1
set -gx PLAYWRIGHT_MCP_BROWSER chromium
if not set -q PLAYWRIGHT_CORE_PATH; and test -d "$HOME/.local/share/mise/installs/npm-playwright-cli/latest/node_modules/playwright-core"
  set -gx PLAYWRIGHT_CORE_PATH "$HOME/.local/share/mise/installs/npm-playwright-cli/latest/node_modules/playwright-core"
end
set -gx AGY_CLI_AUTO_COMPACT_OVERRIDE 320000

set -x NODE_OPTIONS "--max-old-space-size=8192"
if test -r "$HOME/.config/central/env"
    for line in (string match -r '^(?:export\s+)?(CENTRAL_URL|CENTRAL_TOKEN)=.*$' < "$HOME/.config/central/env")
        set -l kv (string replace -r '^export\s+' '' -- $line)
        set -l parts (string split -m 1 '=' -- $kv)
        set -l val (string trim -c '"' -- (string trim -c "'" -- $parts[2]))
        set -gx $parts[1] $val
    end
end


function check-command -a command
    if not type -q $command
        echo-error "$command is not installed or not in PATH"
        return 1
    end
end

function @check-command -a command
    if not type -q $command
        return 1
    end
end

function check-path -a path
    if not test -d $path
        echo-error "$path is not a directory"
        return 1
    end
end

function check-file -a file
    if not test -f $file
        echo-error "$file is not a file"
        return 1
    end
end

# bun
if check-path ~/.bun
    set --export BUN_INSTALL "$HOME/.bun"
    fish_add_path $BUN_INSTALL/bin
end

if type -q toe; and type -q tput
    set -l term_family

    if not set -q TERM
        set -l term_program
        set -q TERM_PROGRAM; and set term_program (string lower -- "$TERM_PROGRAM")

        if set -q GHOSTTY_RESOURCES_DIR; or string match -q '*ghostty*' -- "$term_program"
            set term_family ghostty
        else if set -q ALACRITTY_WINDOW_ID; or set -q ALACRITTY_SOCKET; or string match -q '*alacritty*' -- "$term_program"
            set term_family alacritty
        else if string match -q '*xtermjs*' -- "$term_program"; or string match -q '*xterm.js*' -- "$term_program"; or string match -q '*vscode*' -- "$term_program"
            set term_family xterm
        end
    end

    if test -n "$term_family"
        set -l best_term
        set -l best_colors -1
        for term in (toe -a 2>/dev/null | string replace -r '[[:space:]].*$' '')
            switch $term_family
                case ghostty
                    string match -rq '^(ghostty|xterm-ghostty)$' -- "$term"; or continue
                case alacritty
                    string match -rq '^alacritty($|-)' -- "$term"; or continue
                case xterm
                    string match -rq '^xterm($|-)' -- "$term"; or continue
            end

            set -l colors (tput -T "$term" colors 2>/dev/null)
            string match -rq '^[0-9]+$' -- "$colors"; or continue
            if test "$colors" -gt "$best_colors"
                set best_term $term
                set best_colors $colors
            else if test "$colors" -eq "$best_colors"
                if test "$term_family" = ghostty; and test "$term" = xterm-ghostty
                    set best_term $term
                    set best_colors $colors
                else if test "$term_family" != ghostty; and test (string length -- "$term") -lt (string length -- "$best_term")
                    set best_term $term
                    set best_colors $colors
                end
            end
        end

        test -n "$best_term"; and set -gx TERM $best_term
    end
end

if not set -q COLORTERM; and set -q TERM; and type -q tput
    set -l colors (tput colors 2>/dev/null)
    if test "$colors" -ge 16777216 2>/dev/null; or tput RGB >/dev/null 2>&1; or tput Tc >/dev/null 2>&1
        set -gx COLORTERM truecolor
    end
end

# local and Go bins
check-path ~/.local/bin; and fish_add_path ~/.local/bin
check-path ~/go/bin; and fish_add_path ~/go/bin
if type -q brew
    set -l llvm_prefix (brew --prefix llvm 2>/dev/null)
    test -n "$llvm_prefix"; and test -d "$llvm_prefix/bin"; and fish_add_path --move --prepend $llvm_prefix/bin
end

if test -r $HOME/.local/share/dotfiles-setup/brew-paths
    while read -l brew_path
        if test -d $brew_path
            fish_add_path --path --move $brew_path
        end
    end <$HOME/.local/share/dotfiles-setup/brew-paths
end
# Keep the Cargo launcher ahead of Homebrew's rustup proxies.
fish_add_path --path --move "$HOME/.local/bin"
fish_add_path --path --append "$HOME/.cargo/bin"
# Activate Mise after PATH setup: its hook keeps the activation-time order and moves later
# additions, such as the GNU tool directories, behind /usr/bin and /bin. Drop activation state
# inherited from a long-lived parent (such as Herdr) so this shell's order becomes the baseline.
if type -q mise
    set -e __MISE_ORIG_PATH __MISE_DIFF __MISE_SESSION
    mise activate fish | source
end

# Claude Code's Bash tool runs this bash instead of detecting zsh.
set -gx CLAUDE_CODE_SHELL (which bash)


if not set -q GOPATH
    set -l gopath (go env GOPATH 2>/dev/null)
    if test -n "$gopath"
        set -gx GOPATH $gopath
    else if test -d ~/.local/go
        set -gx GOPATH ~/.local/go
    else if test -d ~/go
        set -gx GOPATH ~/go
    else
        echo-error "GOPATH is not set and neither is ~/.local/go"
        return 1
    end
end

# docker: export the first live local socket (Docker Desktop, Colima, system) for
# tools that ignore Docker contexts. With none, leave DOCKER_HOST unset so the CLI
# follows its current context instead of a dead socket.
if check-command docker; and test -z "$DOCKER_HOST"
    for docker_socket in ~/.docker/run/docker.sock ~/.colima/default/docker.sock /var/run/docker.sock
        if test -S $docker_socket
            set -gx DOCKER_HOST "unix://$docker_socket"
            break
        end
    end
    set -e docker_socket
end


if check-command delta
  set -gx PAGER delta
end

# gpg and tty
set -gx GPG_TTY $(tty)
set -gx TTY $(tty)

# editor
if type -q micro
    set -gx EDITOR micro
else
    set -gx EDITOR nano
end

set -gx EDITOR_INTERACTIVE $EDITOR

# make, just and shadowtree
check-command make
check-command just
check-command shadowtree

abbr --add --position command st 'shadowtree'

function make
    if test -f .shadowtree.toml
        command shadowtree $argv
    else if test -f Makefile
        command make $argv
    else if test -f Justfile
        command just $argv
    else
        echo-error "No Makefile or Justfile found."
        return 1
    end
end

# Unlock explicitly when vault access is needed, never during shell startup.
function bw-unlock --description 'Unlock Bitwarden and export its session to this shell'
    if test $status -ne 0; or test -z "$session"
        printf '%s\n' 'bitwarden unlock failed' >&2
        return 1
    end
    set -gx BW_SESSION "$session"
end

# initialize interactive sessions
if status is-interactive
    check-command oh-my-posh; and oh-my-posh init fish --config "$HOME/.config/oh-my-posh/catppuccin_macchiato.omp.json" | source
    if command -q oh-my-posh; and command -q update-oh-my-posh-theme
        command update-oh-my-posh-theme >/dev/null 2>&1 &
        disown $last_pid
    end
    check-command atuin; and atuin init fish | source
    check-command fzf; and fzf --fish | source
    check-command zoxide; and zoxide init fish | source
    # CLI completions are generated on demand by completions/<command>.fish.
end



function fish_greeting
    if type -q fastfetch
        fastfetch
    end
end

set -gx HOMEBREW_AUTO_UPDATE_SECS 86400

# Title options
set -g theme_title_display_process yes
set -g theme_title_display_path yes
set -g theme_title_display_user yes
set -g theme_title_use_abbreviated_path yes

# Prompt options
set -g theme_display_ruby yes
set -g theme_display_virtualenv yes
set -g theme_display_vagrant no
set -g theme_display_vi yes
set -g theme_display_k8s_context no # yes
set -g theme_display_user yes
set -g theme_display_hostname yes
set -g theme_show_exit_status yes
set -g theme_git_worktree_support no
set -g theme_display_git yes
set -g theme_display_git_dirty yes
set -g theme_display_git_untracked yes
set -g theme_display_git_ahead_verbose yes
set -g theme_display_git_dirty_verbose yes
set -g theme_display_git_master_branch yes
set -g theme_display_date yes
set -g theme_display_cmd_duration yes
set -g theme_powerline_fonts yes
set -g theme_nerd_fonts yes
set -g theme_color_scheme solarized-dark

if check-command eza
    abbr --add --position command ls 'eza -al --color=always --group-directories-first --icons=always'
    abbr --add --position command la 'eza -a --color=always --group-directories-first --icons=always'
    abbr --add --position command ll 'eza -l --color=always --group-directories-first --icons=always'
    abbr --add --position command lt 'eza -aT --color=always --group-directories-first --icons=always'
    abbr --add --position command l. "eza -a | grep -e '^\.'"
end

abbr --add --position command tmux 'tmux -u'
abbr --add --position command c clear
if check-command z
    abbr --add --position command cd z
end
if check-command tldr
    abbr --add --position command man tldr
end
abbr --add --position command nano $EDITOR
abbr --add --position command edit $EDITOR_INTERACTIVE

if check-command docker
    abbr --add --position command dc 'docker compose'
    abbr --add --position command d docker
    abbr --add --position command dclog 'docker compose logs -f'
    abbr --add --position command dcup 'docker compose up -d'
    abbr --add --position command dcdown 'docker compose down'
end

if check-command podman
    abbr --add --position command pc 'podman compose'
    abbr --add --position command p podman
    abbr --add --position command pclog 'podman compose logs -f'
    abbr --add --position command pcup 'podman compose up -d'
    abbr --add --position command pcdown 'podman compose down'
end

# git shortcuts
if check-command git
    abbr --add --position command g git
    abbr --add --position command ga 'git add'
    abbr --add --position command gaa 'git add --all'
    abbr --add --position command gb 'git branch'
    abbr --add --position command gba 'git branch -a'
    abbr --add --position command gbd 'git branch -d'
    abbr --add --position command gc 'git commit'
    abbr --add --position command gcm 'git commit -m'
    abbr --add --position command gca 'git commit --amend'
    abbr --add --position command gco 'git checkout'
    abbr --add --position command gcours 'git checkout --ours'
    abbr --add --position command gcb 'git checkout -b'
    abbr --add --position command gcp 'git cherry-pick'
    abbr --add --position command gcpc 'git cherry-pick --continue'
    abbr --add --position command gcpa 'git cherry-pick --abort'
    abbr --add --position command gd 'git diff'
    abbr --add --position command gds 'git diff --staged'
    abbr --add --position command gl 'git log --oneline --decorate --graph -20'
    abbr --add --position command gpl 'git pull --rebase'
    abbr --add --position command gps 'git push'
    abbr --add --position command gs 'git status -sb'
    abbr --add --position command grc 'git rebase --continue'
    abbr --add --position command gra 'git rebase --abort'
    abbr --add --position command grsh1 'git reset --soft HEAD~1'
    abbr --add --position command gc! 'git agent commit'
    abbr --add --position command gca! 'git agent commit --amend'
end

function disk-usage
    # Output example: 55G/900G (6%)
    df -h / | tail -1 | awk '{print $3 "/" $2 " (" $5 ")"}'
end

function disk-clean
    command disk-clean $argv
end

function mkcd -a dir
    if test -z "$dir"
        echo "mkcd <directory>"
        return 1
    end

    mkdir -p -- "$dir"; and cd -- "$dir"
end

function groot
    set -l root (git rev-parse --show-toplevel 2>/dev/null)
    if test -z "$root"
        echo "groot: not inside a git repository"
        return 1
    end

    cd -- "$root"
end

# claude code

set -gx CLAUDE_PACKAGE_MANAGER bun

function claude --wraps claude --description "Run Claude Code with -p/--profile support"
    command claude-wrapper $argv
end

function claude-plugin-update --description "Update all installed Claude plugins"
    claude plugin list --json \
        | jq -r '.[].id' \
        | xargs -r -n1 claude plugin update
end

# rg and fzf
check-command fzf
check-command rg

function ff -a query
    set -l target (rg --files --hidden -g "!.git" | fzf --query="$query")
    if test -n "$target"
        $EDITOR_INTERACTIVE "$target"
    end
end

function rgfzf-go -a keyword
    set -l goroot (go env GOROOT 2>/dev/null)
    if test -z "$goroot" -o "$goroot" = null
        echo-error "rgfzf-go: Could not determine GOROOT"
        return 1
    end

    rg --no-ignore --hidden -n --glob '**/*.go' $keyword "$goroot/src" | fzf
end

# atuin
check-command atuin

function atuin-cleanup
    # remove all entries with non-zero exit code
    atuin search --exclude-exit=0 "" --delete
end

# opencode
fish_add_path $HOME/.opencode/bin

# pnpm
set -gx PNPM_HOME "$HOME/.local/share/pnpm"
if not string match -q -- "$PNPM_HOME/bin" $PATH
  set -gx PATH "$PNPM_HOME/bin" $PATH
end
# pnpm end
