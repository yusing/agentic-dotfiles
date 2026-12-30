set -euo pipefail
tool=${0##*/}
# Git reports physical roots, including /private/var for macOS temp dirs.
cd -P .
cache=${XDG_CACHE_HOME:-$HOME/.cache}/$tool
if [ "$tool" = kagami ]; then cache=${KAGAMI_CACHE_DIR:-$cache}; fi
mkdir -p "$cache"
args=(--rm -i --pull never --user "$(id -u):$(id -g)" -w "$PWD"
      -e HOME=/tmp -e XDG_CACHE_HOME=/tmp/.cache -v "$cache:/tmp/.cache/$tool")
if [ -t 0 ] && [ -t 1 ]; then args+=(-t); fi

# Do not expose a home-directory dotfiles repository to a nested project.
root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
if [ "$root" = "$HOME" ] && [ "$tool" != togi ] &&
   git ls-files --error-unmatch . >/dev/null 2>&1; then
  # Review the home checkout without sharing ignored files or recursing
  # into submodules. Keep the real Git metadata for refs and worktrees.
  snapshot=$(mktemp -d)
  trap 'rm -rf "$snapshot"' EXIT
  git -C "$HOME" ls-files -z |
    rsync -a --ignore-missing-args --from0 --files-from=- "$HOME/" "$snapshot/"
  args+=(-v "$snapshot:$HOME" -v "$HOME/.git:$HOME/.git")
elif [ "$PWD" = "$HOME" ] || [ "$root" = / ]; then
  root=""
else
  if [ "$root" = "$HOME" ]; then root=$PWD; fi
  args+=(-v "$root:$root")
  if [ -f "$root/.git" ]; then
    common=$(git rev-parse --path-format=absolute --git-common-dir)
    args+=(-v "$common:$common")
  fi
fi
# Share external inputs, not route strings, filters or other option values.
previous='' sandbox=auto repo=.
for arg in "$@"; do
  option=$previous
  path=$arg
  previous=$arg
  if [[ "$arg" = --*=* ]]; then option=${arg%%=*}; path=${arg#*=}; fi
  case "$option" in
    --sandbox) sandbox=$path ;;
    --repo) repo=$path ;;
  esac
  [[ "$path" = /* && "$path" != *:* ]] || continue
  if [ -n "$root" ] && [[ "$path" = "$root" || "$path" = "$root"/* ]]; then continue; fi
  case "$tool:$option" in
    togi:--dump|kagami:--cache-dir) mkdir -p "$path"; mode=rw ;;
    kantei:--repo|kantei:--decision-log) mode=rw ;;
    kantei:--patch|kantei:--pr-context|*:--scip|kagami:--root|kagami:--path|\
    kagami:blast-radius|togi:check|togi:--source|togi:--config) mode=ro ;;
    *) continue ;;
  esac
  resolved=$(realpath "$path")
  case "$resolved" in /|"$HOME"|"${HOME%/*}") continue ;; esac
  args+=(-v "$resolved:$path:$mode")
done
if [ "$tool" = kantei ]; then
  args+=(-e CI)
  claude=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
  if [ -d "$claude" ]; then args+=(-v "$claude:/tmp/.claude:ro"); fi

  # A bind of /etc/resolv.conf would read the VM's file, not the Mac's.
  # Leave Mac-local proxies to Kiri's host relay: 127/8 and ::1 inside
  # the container would point to the container itself.
  dns=() relay=0
  while read -r -a fields; do
    case "${fields[0]:-}" in
      nameserver)
        case "${fields[1]}" in
          127.*|::1) relay=1 ;;
          *) dns+=(--dns "${fields[1]}") ;;
        esac ;;
      search)
        for domain in "${fields[@]:1}"; do
          case "$domain" in \#*|\;*) break ;; esac
          args+=(--dns-search "$domain")
        done ;;
    esac
  done < /etc/resolv.conf
  if [ "$relay" = 0 ] && [ "${#dns[@]}" -gt 0 ]; then args+=("${dns[@]}"); fi

  codex=${CODEX_HOME:-$HOME/.codex}
  for file in "$codex"/{auth.json,config.toml,*.config.toml}; do
    if [ -f "$file" ]; then args+=(-v "$file:/tmp/.codex/${file##*/}:ro"); fi
  done

  if [[ "$sandbox" = auto && ( ${CI:-} = true || ${CI:-} = 1 ) ]]; then sandbox=container; fi
  if [[ ${1:-} = doctor || ( ${1:-} = run && "$sandbox" = container ) ]]; then
    if [ "$1" = run ]; then
      if [ -L "$repo/.worktrees" ]; then
        echo "Refusing to share symlink: $repo/.worktrees" >&2
        exit 1
      fi
      if [ -n "${snapshot:-}" ]; then
        args+=(-e "KIRI_HOME=$HOME" -e "KIRI_SNAPSHOT=$snapshot")
      fi
    fi
    echo "Warning: Docker uses the host Kiri engine. Containers and images are shared with the host." >&2
    # The forwarded socket is root:root 0660 inside Kiri. Keep the caller's UID.
    args+=(--group-add 0 -v "$HOME/.kiri/run/docker.sock:/var/run/docker.sock")
  fi
fi
"$engine" run "${args[@]}" "$image" "$tool" "$@"
