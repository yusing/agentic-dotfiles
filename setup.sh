#!/bin/bash
# version: 2.32.0
# Bootstrap this home directory as a checkout of yusing/agentic-dotfiles and
# install the packages and tools the shell configuration expects.
#
# Existing home repositories with a commit at HEAD skip checkout.
# Safe to re-run tool installation after a mid-flight failure. Unrelated files in $HOME
# are left in place. Files that would be overwritten by the checkout are copied
# to ~/.local/share/dotfiles-setup/ first.

set -euo pipefail

REPO_URL="https://github.com/yusing/agentic-dotfiles.git"
REPO_SLUG="yusing/agentic-dotfiles"
GIT_NAME="yusing"
GIT_EMAIL="yusing.wys@gmail.com"
LOCAL_BIN="${HOME}/.local/bin"
BACKUP_ROOT="${HOME}/.local/share/dotfiles-setup"
MISE_BIN="${LOCAL_BIN}/mise"
MISE_SHIMS="${HOME}/.local/share/mise/shims"
MISE_CONFIG="${MISE_CONFIG:-${HOME}/.config/mise/config.toml}"
MISE_LOCK_PLATFORMS="linux-arm64,linux-x64,macos-arm64"
UPGRADE=0
SETUP_ROOT_HELPER=""
# Tool names given to --upgrade; resolved to mise tool identifiers.
UPGRADE_NAMES=()
UPGRADE_TOOLS=()
SETUP_TOOLS="${SETUP_TOOLS:-full}"
SETUP_TOOLS_EXPLICIT=0
SETUP_CONFIG_EXPLICIT="${SETUP_CONFIG:+1}"
SETUP_CONFIG="${SETUP_CONFIG:-$(cd "$(dirname "${BASH_SOURCE[0]:-$HOME/setup.sh}")" && pwd)/setup.json}"

STEP="starting"
trap 'printf "setup.sh failed during: %s\n" "$STEP" >&2' ERR

log() { printf '%s\n' "$*"; }
info() { printf '==> %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

have() { command -v "$1" >/dev/null 2>&1; }

# in_list NEEDLE [ITEM...]
# Empty arrays must be expanded as ${arr[@]+"${arr[@]}"} so bash 3.2 `set -u`
# does not treat "${arr[@]}" as unbound.
in_list() {
  local needle="$1" item
  shift
  for item in "$@"; do
    [ "$item" != "$needle" ] || return 0
  done
  return 1
}

run_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif [ -n "${SETUP_ROOT_HELPER:-}" ]; then
    "$SETUP_ROOT_HELPER" "$@"
  else
    sudo "$@"
  fi
}

# ---------------------------------------------------------------------------
# PATH and OS
# ---------------------------------------------------------------------------

export PATH="${MISE_SHIMS}:${LOCAL_BIN}:${HOME}/.bun/bin:${PATH}"
export DEBIAN_FRONTEND=noninteractive
export NONINTERACTIVE=1
export HOMEBREW_NO_ASK=1
export GIT_TERMINAL_PROMPT=0


OS="$(uname -s)"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64) GOARCH=amd64 ;;
  aarch64|arm64) GOARCH=arm64 ;;
  *) die "unsupported architecture: $ARCH" ;;
esac

PM=""

detect_pm() {
  case "$OS" in
    Darwin)
      PM=brew
      ;;
    Linux)
      [ -r /etc/os-release ] || die "cannot detect distro: /etc/os-release is missing"
      # shellcheck disable=SC1091
      . /etc/os-release
      case "${ID:-}" in
        ubuntu|debian)
          PM=apt
          ;;
        arch|cachyos)
          PM=pacman
          ;;
        *)
          case " ${ID_LIKE:-} " in
            *" arch "*)
              PM=pacman
              ;;
            *" debian "*|*" ubuntu "*)
              PM=apt
              ;;
            *)
              die "unsupported linux distro: ${ID:-unknown}"
              ;;
          esac
          ;;
      esac
      ;;
    *)
      die "unsupported OS: $OS"
      ;;
  esac
}

load_brew_env() {
  if [ -x /opt/homebrew/bin/brew ]; then
    eval "$(/opt/homebrew/bin/brew shellenv)"
  elif [ -x /usr/local/bin/brew ]; then
    eval "$(/usr/local/bin/brew shellenv)"
  elif [ -x /home/linuxbrew/.linuxbrew/bin/brew ]; then
    eval "$(/home/linuxbrew/.linuxbrew/bin/brew shellenv)"
  elif have brew; then
    eval "$(brew shellenv)"
  fi
}

# Keg-only Homebrew formulae are not on PATH. Add each declared prefix.
load_brew_prefix_env() {
  local name prefix dir driver command staged_paths paths=""
  have brew || return 0
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    [ "$(setup_config native-manager "$name")" = brew ] || continue
    prefix="$(setup_config native-prefix "$name" 2>/dev/null || true)"
    [ -n "$prefix" ] || continue
    prefix="$(brew --prefix "$prefix" 2>/dev/null || true)"
    [ -n "$prefix" ] || continue
    for dir in "$prefix/bin" "$prefix/libexec/gnubin"; do
      [ -d "$dir" ] || continue
      PATH="$dir:$PATH"
      paths="$paths$dir"$'\n'
    done
    if [ -d "$prefix/lib/pkgconfig" ]; then
      export PKG_CONFIG_PATH="$prefix/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
    fi
    if [ "$PM" = apt ] && [ "$name" = clang ]; then
      # Cargo and other build systems look for cc even on hosts without GCC.
      for command in cc c++; do
        driver=clang
        if [ "$command" = c++ ]; then driver=clang++; fi
        if [ -x "$prefix/bin/$driver" ] && [ ! -e "$LOCAL_BIN/$command" ] &&
          [ ! -L "$LOCAL_BIN/$command" ]; then
          ln -s "$prefix/bin/$driver" "$LOCAL_BIN/$command"
        fi
      done
    fi
  done < <(setup_config native-required; setup_config native-optional)
  export PATH
  mkdir -p "$BACKUP_ROOT"
  staged_paths="$(mktemp "$BACKUP_ROOT/brew-paths.XXXXXX")"
  printf '%s' "$paths" >"$staged_paths"
  mv "$staged_paths" "$BACKUP_ROOT/brew-paths"
}

ensure_brew() {
  load_brew_env
  if have brew; then
    return 0
  fi
  if [ "$OS" = Linux ]; then
    [ "$(id -u)" -ne 0 ] || die "Linuxbrew must be installed by a regular user; rerun setup without sudo"
    case "$PM" in
      apt)
        refresh_pm
        pm_install_batch procps curl file git ca-certificates
        ;;
      pacman) pm_install_batch base-devel procps-ng curl file git ca-certificates ;;
    esac
  fi
  info "installing Homebrew"
  NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  load_brew_env
  have brew || die "Homebrew installed but brew is not on PATH"
}

# yay-bin is used for the AUR bootstrap because it does not need a Go toolchain
# (this script installs the latest Go later).
ensure_yay() {
  local tmp
  [ "$PM" = pacman ] || return 0
  if have yay; then
    return 0
  fi
  info "installing yay"
  if run_root pacman -S --needed --noconfirm yay && have yay; then
    return 0
  fi
  run_root pacman -S --needed --noconfirm git base-devel \
    || die "git and base-devel are required to build yay"
  have git || die "git is required to build yay"
  if [ "$(id -u)" -eq 0 ]; then
    die "yay is not in the pacman repos and cannot be built as root; install yay and re-run"
  fi
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/setup-yay.XXXXXX")"
  git clone --depth 1 https://aur.archlinux.org/yay-bin.git "$tmp/yay-bin"
  (cd "$tmp/yay-bin" && makepkg -si --noconfirm)
  rm -rf "$tmp"
  hash -r 2>/dev/null || true
  have yay || die "yay is required on Arch"
}

# Installed outside user-writable directories. Never authorize a home-checkout
# script or an arbitrary command through NOPASSWD.
write_root_helper() {
  cat <<'HELPER'
#!/bin/sh
# version: 1.2.0 (changelog: setup.changelog.md)
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
[ "$(id -u)" -eq 0 ] || exec /usr/bin/sudo -n /etc/agentic-dotfiles-setup-root "$@"
reject() { printf 'setup root helper: unsupported operation\n' >&2; exit 1; }
case "${1:-}" in
  --version|-v) [ "$#" -eq 1 ] || reject; printf '1.2.0\n'; exit ;;
  apt-get|/usr/bin/apt-get)
    shift
    case "${1:-}" in update|install) ;; *) reject ;; esac
    for arg do
      case "$arg" in
        update|install|-y|--no-install-recommends|--no-install-suggests|--only-upgrade|--no-remove) ;;
        ''|-*|*[!a-zA-Z0-9+._:=@-]*) reject ;;
      esac
    done
    exec env -i PATH="$PATH" DEBIAN_FRONTEND=noninteractive /usr/bin/apt-get "$@"
    ;;
  pacman|/usr/bin/pacman)
    shift
    # yay and makepkg also use -U for built archives and -D for install reasons.
    config=0
    for arg do
      if [ "$config" -eq 1 ]; then
        [ "$arg" = /etc/pacman.conf ] || reject; config=0; continue
      fi
      case "$arg" in
        --config) config=1 ;;
        -S|-Sc|-Scc|-Su|-Sy|-Syu|-c|-y|-u|-U|-D|-R|-Rs|-Rns|-s|-n|--sync|--clean|--refresh|--sysupgrade|--upgrade|--database|--remove|--recursive|--nosave|--noconfirm|--needed|--asdeps|--asexplicit|--) ;;
        ''|-*|*[!a-zA-Z0-9+._:=@/-]*) reject ;;
      esac
    done
    [ "$config" -eq 0 ] || reject
    exec env -i PATH="$PATH" /usr/bin/pacman "$@"
    ;;
  add-shell)
    [ "$#" -eq 2 ] && [ -x "$2" ] || reject
    case "$2" in /*) ;; *) reject ;; esac
    case "$2" in *[!a-zA-Z0-9/._+-]*) reject ;; esac
    grep -qxF "$2" /etc/shells || printf '%s\n' "$2" >>/etc/shells
    ;;
  chsh)
    [ "$#" -eq 4 ] && [ "$2" = -s ] && [ "$4" = "${SUDO_USER:?}" ] || reject
    grep -qxF "$3" /etc/shells || reject
    exec /usr/bin/chsh -s "$3" "$4"
    ;;
  pmset)
    [ "$#" -eq 8 ] && [ "$2" = -c ] && [ "$3" = sleep ] && [ "$4" = 0 ] && [ "$5" = disksleep ] && [ "$6" = 0 ] && [ "$7" = womp ] && [ "$8" = 1 ] || reject
    exec /usr/bin/pmset -c sleep 0 disksleep 0 womp 1
    ;;
  *) reject ;;
esac
HELPER
}

ensure_sudo() {
  [ "$(id -u)" -ne 0 ] || return 0
  have sudo || die "sudo is required to configure passwordless setup operations"
  local helper=/etc/agentic-dotfiles-setup-root tmp uid
  uid="$(id -u)"
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/setup-sudo.XXXXXX")"
  write_root_helper >"$tmp/helper"
  if ! cmp -s "$tmp/helper" "$helper" || ! sudo -n "$helper" --version >/dev/null 2>&1; then
    info "installing the setup sudo helper (one-time authentication may be required)"
    printf '#%s ALL=(root) NOPASSWD: %s\n' "$uid" "$helper" >"$tmp/sudoers"
    if ! sudo /bin/sh -s -- "$tmp" "$uid" <<'INSTALL'
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
visudo -cf "$1/sudoers"
install -o 0 -g 0 -m 755 "$1/helper" /etc/agentic-dotfiles-setup-root
install -d -o 0 -g 0 -m 755 /etc/sudoers.d
install -o 0 -g 0 -m 440 "$1/sudoers" "/etc/sudoers.d/agentic-dotfiles-setup-$2"
INSTALL
    then
      rm -rf "$tmp"
      die "could not install the setup sudo helper"
    fi
  fi
  rm -rf "$tmp"
  SETUP_ROOT_HELPER="$helper"
  # Both yay and makepkg support this privilege-elevation command.
  export PACMAN_AUTH="$helper"
}

# ---------------------------------------------------------------------------
# Package mapping: logical name -> distro/brew package
# ---------------------------------------------------------------------------

# Prints one or more package-manager names for a logical package, or an empty
# line if this manager has nothing to install for it.
mapped_pkgs() {
  local packages
  packages="$(setup_config native-packages "$1")" || return 1
  if [ "$PM" = apt ] && [ "$packages" = libstdc++-dev ]; then
    # Resolve the virtual SDK package to the distribution's default GCC ABI.
    LC_ALL=C apt-cache depends gcc | awk '
      $1 == "Depends:" && $2 ~ /^gcc-[0-9]+$/ {
        sub(/^gcc-/, "", $2)
        print "libstdc++-" $2 "-dev"
        found = 1
        exit
      }
      END { if (!found) exit 1 }
    '
  elif [ -n "$packages" ]; then
    printf '%s\n' "$packages"
  fi
}
pkg_cmd() { setup_config native-command "$1"; }

# A mise shim for a tool this operating system does not install is not the
# native package. Homebrew must still be installed, then the shim is removed.
inactive_mise_command() {
  local cmd="$1" tool name align version_command pkg native_cmd
  while IFS='|' read -r tool name align version_command pkg; do
    [ -n "$tool" ] || continue
    mise_tool_applies "$tool" && continue
    setup_config native-enabled "$name" || continue
    native_cmd="$(setup_config native-command "$name")" || continue
    if [ "$native_cmd" = "$cmd" ] || [ "$name" = "$cmd" ]; then
      return 0
    fi
  done < <(setup_config mise-native)
  return 1
}

native_command_present() {
  local cmd="$1" dir path
  local IFS=:
  for dir in $PATH; do
    [ -n "$dir" ] || continue
    path="${dir%/}/$cmd"
    [ -x "$path" ] || [ -L "$path" ] || continue
    case "$path" in
      "$MISE_SHIMS/$cmd")
        inactive_mise_command "$cmd" && continue
        ;;
    esac
    return 0
  done
  return 1
}

have_logical() {
  local name="$1" cmd prefix commands manager pkg
  setup_config native-enabled "$name" || return 1
  prefix="$(setup_config native-prefix "$name")" || return 1
  manager="$(setup_config native-manager "$name")" || return 1
  if [ "$manager" = pacman ]; then
    while IFS= read -r pkg; do
      [ -n "$pkg" ] || continue
      pacman -Q "$pkg" >/dev/null 2>&1 && return 0
    done < <(mapped_pkgs "$name")
    return 1
  fi
  if [ "$manager" = brew ] && [ -n "$prefix" ]; then
    prefix="$(brew --prefix "$prefix" 2>/dev/null || true)"
    cmd="$(pkg_cmd "$name")"
    if [ -z "$cmd" ]; then
      while IFS= read -r pkg; do
        [ -n "$pkg" ] || continue
        PM=brew installed_pm_package "$pkg" >/dev/null && return 0
      done < <(mapped_pkgs "$name")
      return 1
    fi
    [ -n "$prefix" ] && { [ -x "$prefix/bin/$cmd" ] || [ -x "$prefix/libexec/gnubin/$cmd" ]; }
    return
  fi
  commands="$(setup_config native-commands "$name")" || return 1
  if [ -z "$commands" ]; then
    # No executable probe: ask the package manager rather than assuming success.
    commands="$(mapped_pkgs "$name")" || return 1
    while IFS= read -r cmd; do
      case "$PM" in
        apt) if dpkg-query -W -f='${Status}\n' "$cmd" 2>/dev/null | grep -q 'install ok installed'; then return 0; fi ;;
        brew) if installed_pm_package "$cmd" >/dev/null; then return 0; fi ;;
        pacman) if pacman -Q "$cmd" >/dev/null 2>&1; then return 0; fi ;;
      esac
    done <<<"$commands"
    return 1
  fi
  while IFS= read -r cmd; do
    native_command_present "$cmd" && return 0
  done <<<"$commands"
  return 1
}

py() {
  if [ -n "${SETUP_PYTHON:-}" ]; then
    "$SETUP_PYTHON" "$@"
  elif have python3; then
    python3 "$@"
  elif have python; then
    python "$@"
  else
    die "python3 is required"
  fi
}

ensure_toml_parser() {
  local check=$'try:\n import tomllib\nexcept ImportError:\n import tomli'
  py -c "$check" >/dev/null 2>&1 && return 0
  info "installing Python TOML support"
  case "$PM" in
    apt) refresh_pm; pm_install_batch python3-tomli ;;
    pacman) pm_install_batch python-tomli ;;
    brew)
      pm_install_batch python
      SETUP_PYTHON="$(brew --prefix python)/bin/python3"
      ;;
  esac
  py -c "$check" >/dev/null 2>&1 \
    || die "Python TOML support is unavailable; use Python 3.11+ or install tomli for the active Python"
}

# JSON values travel as data, never as shell source. Validate before emitting any
# records so malformed config cannot turn into a partial install plan.
# Only main enables this cache, after copying its immutable run snapshot.
# Manifest fields and query output remain data, including shell metacharacters.
setup_config_cached() {
  local wanted_count="$#" wanted_action="${1-}" wanted_arg1="${2-}" wanted_arg2="${3-}"
  local id status count action arg1 arg2 extra line
  [ "$wanted_count" -le 3 ] || return 2
  [ -r "$SETUP_CONFIG_CACHE/manifest" ] || return 2
  while IFS='|' read -r id status count action arg1 arg2 extra; do
    [ "$count" = "$wanted_count" ] || continue
    [ "$action" = "$wanted_action" ] || continue
    [ "$arg1" = "$wanted_arg1" ] || continue
    [ "$arg2" = "$wanted_arg2" ] || continue
    [ -z "$extra" ] || return 2
    [ -r "$SETUP_CONFIG_CACHE/$id.out" ] || return 2
    while IFS= read -r line; do
      printf '%s\n' "$line"
    done <"$SETUP_CONFIG_CACHE/$id.out"
    return "$status"
  done <"$SETUP_CONFIG_CACHE/manifest"
  return 2
}

prepare_setup_config_cache() {
  local cache_dir="$1"
  setup_config cache-build "$cache_dir" || return 1
  SETUP_CONFIG_CACHE="$cache_dir"
  SETUP_CONFIG_CACHE_CONFIG="$SETUP_CONFIG"
  SETUP_CONFIG_CACHE_PM="$PM"
  SETUP_CONFIG_CACHE_OS="$OS"
  SETUP_CONFIG_CACHE_TOOLS="${SETUP_TOOLS:-full}"
}

setup_config() {
  local cache_status config_pm="${SETUP_CONFIG_PM:-$PM}"
  if [ -n "${SETUP_CONFIG_CACHE:-}" ] \
    && [ "$SETUP_CONFIG" = "${SETUP_CONFIG_CACHE_CONFIG:-}" ] \
    && [ "$config_pm" = "${SETUP_CONFIG_CACHE_PM:-}" ] \
    && [ "$OS" = "${SETUP_CONFIG_CACHE_OS:-}" ] \
    && [ "${SETUP_TOOLS:-full}" = "${SETUP_CONFIG_CACHE_TOOLS:-}" ]; then
    if setup_config_cached "$@"; then
      return 0
    else
      cache_status=$?
      [ "$cache_status" -eq 2 ] || return "$cache_status"
    fi
  fi
  SETUP_PM="$config_pm" SETUP_OS="$OS" SETUP_TOOLS="${SETUP_TOOLS:-full}" \
    py - "$SETUP_CONFIG" "$@" <<'PY'
import json
import math
import os
import re
import sys
from pathlib import Path

def require(ok, message):
    if not ok:
        raise ValueError(message)

def obj(value, allowed, where):
    require(isinstance(value, dict), f"{where} must be an object")
    require(not (set(value) - set(allowed)), f"unknown field in {where}: {set(value) - set(allowed)}")

def string(value):
    require(isinstance(value, str) and value and not any(c in value for c in "\n\r\0|"), "expected a nonempty, single-line string without |")

def strings(value):
    require(isinstance(value, list), "expected an array")
    for item in value:
        string(item)

def relative(value):
    string(value)
    require(not value.startswith(("/", "-")) and all(p not in {"", ".", ".."} for p in value.split("/")), "paths must be relative to HOME without . or .. components")

def packages(value):
    obj(value, ("apt", "brew", "pacman"), "packages")
    for items in value.values():
        strings(items)
        require(all(not x.startswith("-") and not any(c.isspace() for c in x) for x in items), "invalid package name")

def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"duplicate JSON key: {key}")
        result[key] = value
    return result

try:
    config = json.loads(Path(sys.argv[1]).read_text(), object_pairs_hook=unique_object)
    obj(config, ("version", "groups", "profiles", "native", "mise", "mise_commands", "mise_groups", "vendors", "legacy"), "setup")
    require(type(config.get("version")) is int and config["version"] == 2, "unsupported setup config version")
    for section in ("native", "mise_commands", "vendors", "legacy"):
        require(isinstance(config.get(section), dict), f"{section} must be an object")
        for name in config[section]:
            string(name)
            require(not name.startswith("-"), "names must not start with -")
    has_groups = "groups" in config or "profiles" in config or "mise_groups" in config
    groups_map = config.get("groups", {})
    profiles_map = config.get("profiles", {})
    mise_groups = config.get("mise_groups", {})
    if has_groups:
        require(isinstance(groups_map, dict) and groups_map, "groups must be a non-empty object")
        require("core" in groups_map, "groups must declare core")
        for gname, desc in groups_map.items():
            string(gname)
            require(not gname.startswith("-") and gname != "*" and "," not in gname, f"invalid group name: {gname}")
            string(desc)
        require(isinstance(profiles_map, dict) and profiles_map, "profiles must be a non-empty object")
        for pname, members in profiles_map.items():
            string(pname)
            require(not pname.startswith("-") and pname != "*" and "," not in pname, f"invalid profile name: {pname}")
            strings(members)
            require(bool(members), f"profile {pname} must not be empty")
            if "*" in members:
                require(members == ["*"], f"wildcard profile {pname} must be ['*']")
            else:
                for member in members:
                    require(member in groups_map, f"profile {pname} references unknown group: {member}")
        require(isinstance(mise_groups, dict), "mise_groups must be an object")

    def validate_entry_groups(value, where):
        if value is None:
            return ["core"]
        strings(value)
        require(bool(value), f"{where} groups must not be empty")
        if has_groups:
            for member in value:
                require(member in groups_map, f"{where} references unknown group: {member}")
        return value

    for name, entry in config["native"].items():
        obj(entry, ("packages", "commands", "optional", "brew_prefix", "manager", "os", "legacy_mise", "groups", "apt_groups", "deb", "brew_cask", "linux_wrappers"), "native package")
        validate_entry_groups(entry.get("groups"), f"native.{name}")
        if "apt_groups" in entry:
            validate_entry_groups(entry["apt_groups"], f"native.{name}.apt_groups")
        strings(entry.get("legacy_mise", []))
        require(all(not x.startswith("-") for x in entry.get("legacy_mise", [])), "invalid legacy mise tool")
        packages(entry.get("packages"))
        if "deb" in entry:
            deb = entry["deb"]
            obj(deb, ("url", "version", "sha256"), "deb")
            require(not entry["packages"].get("apt") and "manager" not in entry, "deb conflicts with apt or manager")
            string(deb["url"])
            string(deb["version"])
            require(re.fullmatch(r"[a-z0-9][a-z0-9+.-]*", name), "invalid deb package name")
            require(re.fullmatch(r"[0-9][A-Za-z0-9.+:~-]*", deb["version"]), "invalid deb version")
            url = deb["url"].replace("{version}", deb["version"]).replace("{arch}", "amd64")
            require(re.fullmatch(r"https://[^{}\s]+/[^/{}\s]+\.deb", url), "invalid deb URL")
            obj(deb["sha256"], ("amd64", "arm64"), "deb.sha256")
            for arch in ("amd64", "arm64"):
                require(re.fullmatch("[0-9a-f]{64}", deb["sha256"].get(arch, "")), f"invalid deb digest for {arch}")
        if "brew_cask" in entry:
            app = entry["brew_cask"]
            obj(app, ("executable", "setup_args"), "brew_cask")
            require(len(entry["packages"].get("brew", [])) == 1 and not entry.get("brew_prefix")
                    and entry.get("os") == ["macos"], "brew_cask requires one macOS package")
            string(app["executable"])
            require(app["executable"].startswith("/Applications/"), "expected an app executable")
            relative(app["executable"][1:])
            strings(app.get("setup_args", []))
            require(len(entry.get("commands", [])) == 1 and re.fullmatch(r"[\w][\w.-]*", entry["commands"][0]),
                    "brew_cask needs one command to link")
        if "manager" in entry:
            require(entry["manager"] == "brew", "native manager override must be brew")
            require(entry["packages"].get("brew"), "brew manager needs Homebrew packages")
        if "os" in entry:
            require(isinstance(entry["os"], list) and entry["os"] and all(x in ("linux", "macos") for x in entry["os"]), "invalid native os list")
        strings(entry.get("commands", []))
        require(type(entry.get("optional", False)) is bool, "optional must be boolean")
        if "brew_prefix" in entry:
            string(entry["brew_prefix"])
    # On Arch, each logical tool must pick either brew or pacman, never both.
    arch_command_managers = {}
    arch_entries = {}
    for name, entry in config["native"].items():
        if "linux" not in entry.get("os", ["linux", "macos"]):
            continue
        arch_mgr = "pacman" if entry["packages"].get("pacman") else entry.get("manager", "pacman")
        if not entry["packages"].get(arch_mgr):
            continue
        arch_entries[name] = arch_mgr
        for command in entry.get("commands", []):
            previous = arch_command_managers.get(command)
            require(previous in (None, arch_mgr),
                    f"Arch duplicates {command} across {previous} and {arch_mgr}")
            arch_command_managers[command] = arch_mgr
    for name, arch_mgr in arch_entries.items():
        if name.startswith("system-"):
            target = name[len("system-"):]
            if target in arch_entries:
                require(arch_entries[target] == arch_mgr,
                        f"Arch duplicates {target} across {arch_mgr} and {arch_entries[target]}")
    commands_by_tool = {}
    for tool, value in config["mise_commands"].items():
        commands = [value] if isinstance(value, str) else value
        strings(commands)
        require(commands and len(set(commands)) == len(commands),
                f"{tool} needs a nonempty list of unique commands")
        commands_by_tool[tool] = commands

    def tool_commands(tool):
        return commands_by_tool.get(tool, [tool.rsplit(":", 1)[-1].rsplit("/", 1)[-1]])

    obj(config.get("mise"), ("settings", "tools"), "mise")
    require(isinstance(config["mise"].get("settings", {}), dict), "mise.settings must be an object")
    require(isinstance(config["mise"].get("tools"), dict), "mise.tools must be an object")
    # A mise tool may declare the package-manager source used where that tool
    # does not apply. The field stays in JSON; generated mise TOML never sees it.
    mise_native = {}
    mise_native_groups = {}
    mise_native_records = []
    if has_groups:
        for tool, groups in mise_groups.items():
            string(tool)
            validate_entry_groups(groups, f"mise_groups.{tool}")
    for tool, declaration in config["mise"]["tools"].items():
        string(tool)
        require(not tool.startswith("-"), "invalid mise tool name")
        require(isinstance(declaration, (str, dict)), "mise tool must be a version string or options object")
        string(declaration if isinstance(declaration, str) else declaration.get("version"))
        tool_groups = validate_entry_groups(mise_groups.get(tool), f"mise.{tool}")
        if not isinstance(declaration, dict) or "native" not in declaration:
            continue
        entry = declaration["native"]
        obj(entry, ("name", "packages", "commands", "optional", "brew_prefix", "align_brew_version", "version_command"), "mise native source")
        packages(entry.get("packages"))
        strings(entry.get("commands", []))
        require(type(entry.get("optional", False)) is bool, "optional must be boolean")
        if "brew_prefix" in entry:
            string(entry["brew_prefix"])
        if "align_brew_version" in entry:
            require(type(entry["align_brew_version"]) is bool, "align_brew_version must be boolean")
        version_command = entry.get("version_command", "")
        if "version_command" in entry:
            string(version_command)
            require("/" not in version_command and not version_command.startswith("-"), f"invalid version command for {tool}")
        require(any(entry["packages"].values()), "mise native source needs a package")
        covered = declaration.get("os", ["linux", "macos"])
        require(isinstance(covered, list) and covered, f"{tool} native source needs an os list")
        require(all(item in ("linux", "macos") for item in covered), f"unsupported os for {tool}")
        if entry["packages"].get("apt") or entry["packages"].get("pacman"):
            require("linux" not in covered, f"{tool} declares Linux packages and a Linux mise install")
        brew_pkgs = entry["packages"].get("brew") or []
        if brew_pkgs:
            require("macos" not in covered, f"{tool} declares Homebrew packages and a macOS mise install")
        align = entry.get("align_brew_version", False)
        if align:
            require(len(brew_pkgs) == 1, f"{tool} version alignment needs one Homebrew package")
            require(version_command, f"{tool} version alignment needs version_command")
            require(entry.get("brew_prefix"), f"{tool} version alignment needs brew_prefix")
        name = entry.get("name") or tool_commands(tool)[0]
        string(name)
        require(not name.startswith("-"), "names must not start with -")
        require(name not in config["native"] and name not in mise_native, f"native package duplicates mise source: {name}")
        mise_native[name] = entry
        mise_native_groups[name] = tool_groups
        mise_native_records.append((tool, name, "1" if align else "0", version_command, brew_pkgs[0] if brew_pkgs else ""))

    wrapper_owners = {}
    for name, entry in config["native"].items():
        if "linux_wrappers" not in entry:
            continue
        bundle = entry["linux_wrappers"]
        obj(bundle, ("image", "assets", "shims", "tools"), "linux_wrappers")
        require(entry.get("os") == ["macos"] and entry["packages"].get("brew")
                and len(entry.get("commands", [])) == 1, "linux_wrappers needs a macOS engine command")
        relative(bundle["assets"])
        require(re.fullmatch(r"[a-z0-9][a-z0-9._-]*", bundle["image"]), "invalid wrapper image")
        strings(bundle["tools"])
        strings(bundle.get("shims", []))
        require(bundle["tools"], "empty wrapper bundle")
        commands = [entry["commands"][0], *bundle.get("shims", [])]
        for tool in bundle["tools"]:
            spec = config["mise"]["tools"].get(tool)
            require(isinstance(spec, dict) and spec.get("os") == ["linux"] and tool.startswith("github:")
                    and tool not in wrapper_owners, f"expected a unique Linux GitHub tool: {tool}")
            require(set(mise_groups.get(tool, ["core"])) <= set(entry.get("groups", ["core"])),
                    f"engine not selected for {tool}")
            commands.extend(tool_commands(tool))
            wrapper_owners[tool] = name
        require(len(commands) == len(set(commands)) and all(re.fullmatch(r"[\w][\w.-]*", cmd) for cmd in commands),
                "invalid or duplicate wrapper command")

    def native_map():
        merged = dict(config["native"])
        merged.update(mise_native)
        return merged

    def toml(value):
        if isinstance(value, str):
            return json.dumps(value, ensure_ascii=False)
        if type(value) is bool:
            return "true" if value else "false"
        if type(value) is int:
            return str(value)
        if type(value) is float:
            require(math.isfinite(value), "non-finite TOML number")
            return str(value)
        if isinstance(value, list):
            return "[" + ", ".join(toml(item) for item in value) + "]"
        if isinstance(value, dict):
            return "{ " + ", ".join(json.dumps(key) + " = " + toml(item) for key, item in value.items()) + " }"
        raise ValueError("mise values must be TOML-compatible: null is not supported")

    def mise_declaration(value):
        if isinstance(value, dict) and "native" in value:
            return {key: item for key, item in value.items() if key != "native"}
        return value

    def render_mise(data):
        result = "# Generated by setup.sh from setup.json. Edit setup.json, not this file.\n"
        for section in ("settings", "tools"):
            result += f"\n[{section}]\n"
            for key, value in data.get(section, {}).items():
                if section == "tools":
                    value = mise_declaration(value)
                result += json.dumps(key) + " = " + toml(value) + "\n"
        return result

    rendered = render_mise(config["mise"])

    def lock_matches(tool, declaration, entry):
        selector = declaration["version"] if isinstance(declaration, dict) else declaration
        if selector not in entry.get("specifiers", []):
            return False
        # Qualified identifiers declare their backend. Bare aliases deliberately
        # leave backend selection to mise's registry and the lock itself.
        if ":" in tool and entry.get("backend") not in (None, tool):
            return False
        # npm preserves complete semver pins exactly. Other providers may
        # normalize or expand numeric selectors, so mise owns their exactness.
        if tool.startswith("npm:") and re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?", selector):
            if entry.get("version") != selector:
                return False
        return True
    for vname, entry in config["vendors"].items():
        obj(entry, ("label", "path", "url", "shell", "update", "upgrade", "env", "legacy_mise", "groups"), "vendor")
        validate_entry_groups(entry.get("groups"), f"vendors.{vname}")
        for field in ("label", "url", "shell"):
            string(entry.get(field))
        relative(entry.get("path"))
        require(entry["url"].startswith("https://"), "vendor URL must use HTTPS")
        require(entry["shell"] in ("sh", "bash"), "vendor shell must be sh or bash")
        strings(entry.get("update", []))
        if "upgrade" in entry:
            require(type(entry["upgrade"]) is bool, "vendor upgrade must be a boolean")
            require(not (entry["upgrade"] is False and entry.get("update")), "vendor cannot set update when upgrade is false")
        strings(entry.get("legacy_mise", []))
        require(all(not x.startswith("-") for x in entry.get("legacy_mise", [])), "invalid legacy mise tool")
        require(isinstance(entry.get("env", {}), dict), "vendor env must be an object")
        for key, value in entry.get("env", {}).items():
            require(re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key), "invalid environment variable name")
            string(value)
    for entry in config["legacy"].values():
        obj(entry, ("packages", "bun", "files", "directories", "legacy_mise", "retired"), "legacy entry")
        strings(entry.get("legacy_mise", []))
        require(all(not x.startswith("-") for x in entry.get("legacy_mise", [])), "invalid retired mise tool")
        require(type(entry.get("retired", False)) is bool, "legacy retired must be boolean")
        packages(entry.get("packages", {}))
        if "bun" in entry:
            string(entry["bun"])
            require(not entry["bun"].startswith("-"), "invalid legacy bun package")
        for field in ("files", "directories"):
            require(isinstance(entry.get(field, []), list), f"{field} must be an array")
        for item in entry.get("files", []):
            obj(item, ("path", "command"), "legacy file")
            relative(item.get("path"))
            string(item.get("command"))
        for item in entry.get("directories", []):
            obj(item, ("path", "executable", "origin_contains"), "legacy directory")
            relative(item.get("path"))
            require(item["path"] not in {".local", ".local/bin", ".local/share", ".local/opt", ".config", "go", "go/bin", ".bun", ".bun/bin"}, "legacy directory is too broad")
            require(("executable" in item) != ("origin_contains" in item), "legacy directory needs exactly one ownership probe")
            if "executable" in item:
                relative(item["executable"])
            else:
                string(item["origin_contains"])

    action = sys.argv[2]
    arguments = sys.argv[3:]
    pm = os.environ["SETUP_PM"]
    platform = {"Darwin": "macos", "Linux": "linux"}.get(os.environ["SETUP_OS"])
    tools_spec = os.environ.get("SETUP_TOOLS", "full")
    select_all = False
    selected_groups = set()
    if not tools_spec:
        raise ValueError("SETUP_TOOLS must not be empty")
    tokens = tools_spec.split(",")
    require(all(tokens), f"invalid --tools value: {tools_spec}")
    if has_groups:
        selected_groups.add("core")
        available = sorted(set(profiles_map) | set(groups_map))
        for token in tokens:
            if token in profiles_map:
                if profiles_map[token] == ["*"]:
                    select_all = True
                else:
                    selected_groups.update(profiles_map[token])
            elif token in groups_map:
                selected_groups.add(token)
            else:
                raise ValueError(f"unknown tool profile or group: {token} (available: {', '.join(available)})")
    else:
        for token in tokens:
            require(token == "full", f"unknown tool profile or group: {token} (config does not declare groups)")
        select_all = True

    def entry_selected(entry_groups):
        return select_all or bool(set(entry_groups) & selected_groups)

    def native_groups(key, entry):
        if key in mise_native_groups:
            return mise_native_groups[key]
        groups = entry.get("groups") or ["core"]
        return groups + (entry.get("apt_groups") or []) if pm == "apt" else groups

    wrapped = {tool: owner for tool, owner in wrapper_owners.items()
               if platform == "macos" and entry_selected(mise_groups.get(tool, ["core"]))}

    def query(query_action, query_arguments):
        name = query_arguments[0] if query_arguments else ""
        output = []
        status = 0
        if query_action == "validate":
            pass
        elif query_action == "tools-is-full":
            status = 0 if select_all else 1
        elif query_action.startswith("native-"):
            native = native_map()
            def manager(entry):
                if pm == "apt" and "deb" in entry:
                    return "deb"
                if pm == "brew" and "brew_cask" in entry:
                    return "cask"
                # On Arch, use declared pacman packages (system-depended tools); otherwise prefer Brew.
                return "pacman" if pm == "pacman" and entry["packages"].get("pacman") else entry.get("manager", pm)
            def selected(key, entry):
                if platform not in entry.get("os", ["linux", "macos"]) or not entry_selected(native_groups(key, entry)):
                    return []
                source = manager(entry)
                if source == "deb":
                    return [key]
                return entry["packages"].get("brew" if source == "cask" else source, [])
            if query_action in ("native-required", "native-optional"):
                output = [key for key, entry in native.items()
                          if selected(key, entry) and entry.get("optional", False) == (query_action == "native-optional")]
            elif query_action == "native-enabled":
                status = 0 if name in native and selected(name, native[name]) else 1
            else:
                entry = native[name]
                if query_action == "native-packages":
                    output = selected(name, entry)
                elif query_action == "native-manager":
                    output = [manager(entry)]
                elif query_action == "native-command":
                    output = entry.get("commands", [])[:1]
                elif query_action == "native-commands":
                    output = entry.get("commands", [])
                elif query_action == "native-deb":
                    deb = entry["deb"]
                    arch = query_arguments[1]
                    url = deb["url"].replace("{arch}", arch).replace("{version}", deb["version"])
                    output = ["|".join((deb["version"], url, deb["sha256"][arch]))]
                elif query_action == "native-cask":
                    app = entry["brew_cask"]
                    output = [app["executable"], *app.get("setup_args", [])]
                elif query_action == "native-prefix":
                    output = [entry.get("brew_prefix", "")]
                else:
                    raise ValueError(f"unknown action: {query_action}")
        elif query_action == "mise-render":
            return 0, rendered
        elif query_action.startswith("mise-"):
            tools = config["mise"]["tools"]
            def platforms(value):
                return value.get("os", ["linux", "macos"]) if isinstance(value, dict) else ["linux", "macos"]
            if query_action == "mise-records":
                for tool in tools:
                    if not entry_selected(mise_groups.get(tool, ["core"])):
                        continue
                    for command in tool_commands(tool):
                        string(command)
                        output.append(f"{tool}|{command}")
            elif query_action == "mise-wrapped":
                status = 0 if name in wrapped else 1
            elif query_action == "mise-wrappers":
                output = list(dict.fromkeys(wrapped.values()))
            elif query_action == "mise-bundle":
                host = config["native"][name]
                bundle = host["linux_wrappers"]
                output = ["|".join((host["commands"][0], bundle["image"], bundle["assets"],
                                    " ".join(bundle.get("shims", []))))]
                output.extend(f"{tool}|{' '.join(tool_commands(tool))}"
                              for tool, owner in wrapped.items() if owner == name)
            elif query_action == "mise-applies":
                status = 0 if name in tools and platform in platforms(tools[name]) and entry_selected(mise_groups.get(name, ["core"])) else 1
            elif query_action == "mise-has":
                status = 0 if name in tools else 1
            elif query_action == "mise-native":
                output = ["|".join(record) for record in mise_native_records]
            else:
                raise ValueError(f"unknown action: {query_action}")
        elif query_action == "vendors":
            output = [f"{key}|{entry['label']}" for key, entry in config["vendors"].items()
                      if entry_selected(entry.get("groups", ["core"]))]
        elif query_action == "vendor-field":
            value = config["vendors"][name].get(query_arguments[1], [])
            if isinstance(value, bool):
                output = ["true" if value else "false"]
            else:
                output = value if isinstance(value, list) else [value]
        elif query_action == "vendor-env":
            output = [f"{key}={value}" for key, value in config["vendors"][name].get("env", {}).items()]

        else:
            raise ValueError(f"unknown action: {query_action}")
        return status, "".join(f"{value}\n" for value in output)

    if action in ("mise-plan", "mise-verify-lock"):
        try:
            import tomllib
        except ImportError:
            import tomli as tomllib
        root = Path(arguments[0])
        def read_toml(path):
            return tomllib.loads(path.read_text()) if path.exists() else {}
        previous = read_toml(root / "previous.toml")
        old_lock = read_toml(root / "previous.lock")
        old_tools = old_lock.get("tools", {})
        if action == "mise-verify-lock":
            retained = json.loads((root / "retained.json").read_text())
            updated = read_toml(root / ".config/mise/mise.lock").get("tools", {})
            desired = read_toml(root / "desired.toml").get("tools", {})
            for tool, declaration in desired.items():
                entries = updated.get(tool, [])
                require(len(entries) == 1 and lock_matches(tool, declaration, entries[0]),
                        f"lock entry does not match declaration: {tool}")
            for tool in retained:
                require(updated.get(tool) == old_tools[tool], f"lock refresh unexpectedly changed retained tool: {tool}")
        else:
            desired = read_toml(root / "desired.toml")
            tools = desired.get("tools", {})
            forced_path = root / "upgrade-tools"
            forced = set(forced_path.read_text().split()) if forced_path.exists() else set()
            require(forced <= set(tools), f"upgrade tools are not declared: {sorted(forced - set(tools))}")
            changed = {
                tool for tool, value in tools.items()
                if arguments[1] == "1" or tool in forced or previous.get("tools", {}).get(tool) != value
                or len(old_tools.get(tool, [])) != 1
                or not lock_matches(tool, value, old_tools[tool][0])
            }
            retained = set(tools) - changed
            # Mise records a selected pipx interpreter as a dependency, without
            # requiring Python to become a globally active tool.
            python_users = {tool for tool, value in tools.items()
                            if tool.startswith("pipx:") and isinstance(value, dict) and value.get("python")}
            if python_users and "python" not in tools and not (python_users & changed) and "python" in old_tools:
                retained.add("python")
            (root / "retained.json").write_text(json.dumps(sorted(retained)))
            # Preserve retained records verbatim; remove an entire tool record,
            # including its platform subtables, for deletions and option changes.
            old_text = (root / "previous.lock").read_text() if (root / "previous.lock").exists() else "lockfile_version = 1\n"
            headers = list(re.finditer(r"^\[\[tools\.(.+)\]\][ \t]*$", old_text, re.MULTILINE))
            pruned = old_text[:headers[0].start()] if headers else old_text
            for index, match in enumerate(headers):
                tool = next(iter(tomllib.loads(match[0])["tools"]))
                if tool in retained:
                    end = headers[index + 1].start() if index + 1 < len(headers) else len(old_text)
                    pruned += old_text[match.start():end]
            (root / ".config/mise/mise.lock").write_text(pruned)
            # Mise resolves its whole input before filtering tool arguments.
            # Pin unchanged declarations so their latest selectors do not advance.
            resolution = dict(desired)
            resolution["tools"] = dict(tools)
            for tool in retained & set(tools):
                value = tools[tool]
                version = old_tools[tool][0]["version"]
                resolution["tools"][tool] = dict(value, version=version) if isinstance(value, dict) else version
            (root / ".config/mise/config.toml").write_text(render_mise(resolution))
            for os_name in ("linux", "macos"):
                selected = []
                for tool, value in tools.items():
                    platforms = value.get("os", ["linux", "macos"]) if isinstance(value, dict) else ["linux", "macos"]
                    if tool in changed and os_name in platforms:
                        selected.append(tool)
                (root / (os_name + "-tools")).write_text("".join(tool + "\n" for tool in selected))
            (root / "changed-tools").write_text("".join(tool + "\n" for tool in tools if tool in changed))
            bootstrap = []
            for runtime, backend in (("go", "go:"), ("bun", "npm:")):
                if runtime in tools and any(tool.startswith(backend) for tool in changed):
                    mode = "locked" if runtime in old_tools and runtime in previous.get("tools", {}) else "unlocked"
                    bootstrap.append(f"{runtime}|{mode}\n")
            (root / "bootstrap-tools").write_text("".join(bootstrap))
            print(f"mise lock: {len(changed)} added/changed, {len(set(old_tools) - set(tools) - retained)} removed, {len(retained)} retained")
    elif action == "cache-build":
        cache = Path(arguments[0])
        require(not cache.exists(), "setup config cache already exists")
        cache.mkdir(mode=0o700)
        queries = [("tools-is-full",), ("native-required",), ("native-optional",), ("mise-render",), ("mise-records",), ("mise-native",), ("vendors",)]
        native = native_map()
        for name in native:
            queries.extend((query_action, name) for query_action in
                           ("native-enabled", "native-packages", "native-command", "native-commands", "native-prefix", "native-manager"))
        tools = config["mise"]["tools"]
        for tool in tools:
            queries.extend((("mise-applies", tool), ("mise-has", tool), ("mise-wrapped", tool)))
        queries.append(("mise-wrappers",))
        for name in config["vendors"]:
            queries.append(("vendor-env", name))
            queries.extend(("vendor-field", name, field) for field in
                           ("path", "url", "shell", "label", "update", "legacy_mise"))
        manifest = []
        for index, cached_query in enumerate(queries):
            status, text = query(cached_query[0], cached_query[1:])
            (cache / f"{index}.out").write_text(text)
            fields = [str(index), str(status), str(len(cached_query)), *cached_query]
            manifest.append("|".join(fields) + "\n")
        (cache / "manifest").write_text("".join(manifest))
    else:
        status, text = query(action, arguments)
        sys.stdout.write(text)
        sys.exit(status)
except (ValueError, KeyError, TypeError, OSError, ImportError) as error:
    print(f"setup config: {error}", file=sys.stderr)
    sys.exit(1)
PY
}

install_deb() {
  local name=$1 record version url digest file
  record=$(setup_config native-deb "$name" "$GOARCH") || return 1
  IFS='|' read -r version url digest <<<"$record"
  if [ "$(dpkg-query -W -f='${Status} ${Version}' "$name" 2>/dev/null)" = "install ok installed $version" ]; then
    return 0
  fi
  file="$SETUP_RUN_DIR/$name.deb"
  curl -fLSs --retry 3 "$url" -o "$file" || return 1
  printf '%s  %s\n' "$digest" "$file" | sha256sum -c - || return 1
  # The passwordless helper intentionally rejects arbitrary local files.
  SETUP_ROOT_HELPER="" run_root apt-get install -y --no-install-recommends "$file"
}

install_cask() {
  local package cmd app record arg
  local args=()
  package=$(setup_config native-packages "$1") || return 1
  cmd=$(pkg_cmd "$1") || return 1
  record=$(setup_config native-cask "$1") || return 1
  {
    read -r app
    while IFS= read -r arg; do args+=("$arg"); done
  } <<<"$record"
  if [ ! -x "$app" ]; then
    brew install --cask --no-ask "$package" || return 1
  elif [ "$UPGRADE" = 1 ] && brew list --cask --versions "$package" >/dev/null; then
    brew upgrade --cask --no-ask "$package" || return 1
  fi
  [ -x "$app" ] || die "missing cask executable: $app"
  if [ "${#args[@]}" -gt 0 ]; then "$app" "${args[@]}" || return 1; fi
  if [ ! -e "$LOCAL_BIN/$cmd" ] || [ -L "$LOCAL_BIN/$cmd" ]; then
    ln -sfn "$app" "$LOCAL_BIN/$cmd"
  fi
  hash -r
}

# Stage only the declared image inputs and checked Linux artifacts. Setup
# runs in the home checkout, including during named upgrades.
install_wrapper_bundle() {
  local records engine image assets shims dir cmd url digest archive shim names
  local commands=() inputs=() members=()
  records=$(setup_config mise-bundle "$1") || return 1
  IFS='|' read -r engine image assets shims <<<"$records"
  dir="$SETUP_RUN_DIR/$image"
  mkdir -p "$dir/bin"
  cp "$assets/Dockerfile" "$dir/Dockerfile" || return 1
  for shim in $shims; do
    install -m 755 "$assets/$shim.sh" "$dir/bin/$shim" || return 1
    inputs+=("$dir/bin/$shim")
  done
  py - "${MISE_CONFIG%/*}/mise.lock" "$GOARCH" "$records" >"$dir.lock" <<'PY' || return 1
import sys
try:
    import tomllib
except ImportError:
    import tomli as tomllib

with open(sys.argv[1], "rb") as f:
    lock = tomllib.load(f)["tools"]
platform = "linux-arm64" if sys.argv[2] == "arm64" else "linux-x64"
for row in sys.argv[3].splitlines()[1:]:
    tool, names = row.split("|")
    record, = lock[tool]
    asset = record["platforms." + platform]
    print(asset["url"], asset["checksum"].removeprefix("sha256:"), names)
PY
  image="$image:$(cat "$dir.lock" "$dir/Dockerfile" ${inputs[@]+"${inputs[@]}"} | shasum -a 256 | cut -c1-16)"
  if ! "$engine" image inspect "$image" >/dev/null 2>&1; then
    while read -r url digest names; do
      curl -fsSL --retry 3 "$url" -o "$dir.tar.gz" || return 1
      printf '%s  %s\n' "$digest" "$dir.tar.gz" | shasum -a 256 -c - || return 1
      archive="${url##*/}"
      members=()
      for cmd in $names; do members+=("${archive%.tar.gz}/$cmd"); done
      tar -xzf "$dir.tar.gz" -C "$dir/bin" --strip-components=1 "${members[@]}" || return 1
    done <"$dir.lock"
    "$engine" build -t "$image" "$dir" || return 1
  fi
  printf '#!/bin/bash\nengine=%q\nimage=%q\n' "$engine" "$image" >"$dir/wrapper"
  cat "$assets/wrapper.sh" >>"$dir/wrapper" || return 1
  while read -r url digest names; do
    for cmd in $names; do
      "$engine" run --rm --pull never "$image" "$cmd" --version </dev/null || return 1
      commands+=("$cmd")
    done
  done <"$dir.lock"
  for cmd in "${commands[@]}"; do
    install -m 755 "$dir/wrapper" "$LOCAL_BIN/$cmd" || return 1
    shim="$MISE_SHIMS/$cmd"
    if [ -L "$shim" ] && [ "$(readlink "$shim")" = "$MISE_BIN" ]; then
      rm -- "$shim"
    fi
  done
  hash -r
}

install_linux_wrappers() {
  local hosts name
  hosts=$(setup_config mise-wrappers) || return 1
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    install_wrapper_bundle "$name" || return 1
  done <<<"$hosts"
}

install_configured_packages() {
  local name records manager mode
  local native_names=() brew_names=() deb_names=()
  for mode in required optional; do
    if [ "$mode" = optional ]; then native_names+=(--optional); brew_names+=(--optional); fi
    records="$(setup_config "native-$mode")" || return 1
    while IFS= read -r name; do
      [ -n "$name" ] || continue
      manager="$(setup_config native-manager "$name")" || return 1
      case "$manager" in
        cask) install_cask "$name" || return 1 ;;
        deb) deb_names+=("$name") ;;
        brew) brew_names+=("$name") ;;
        *) native_names+=("$name") ;;
      esac
    done <<<"$records"
  done
  install_packages "${native_names[@]}" || return 1
  for name in ${deb_names[@]+"${deb_names[@]}"}; do
    install_deb "$name" || return 1
  done
  if [ "${#brew_names[@]}" -gt 1 ]; then
    ensure_brew || return 1
    # Run Brew without changing which host's groups are enabled.
    local SETUP_CONFIG_PM="$PM"
    (PM=brew install_packages "${brew_names[@]}") || return 1
  fi
}

# Upgrade declared installed alternatives; Arch requires a full system upgrade.
upgrade_configured_packages() {
  [ "$UPGRADE" -eq 1 ] || return 0
  if [ "$PM" = pacman ]; then
    info "upgrading the full Arch system"
    refresh_pm || return 1
  fi
  local records optional_records name candidates pkg installed manager
  local packages=() brew_packages=()
  records="$(setup_config native-required)" || return 1
  optional_records="$(setup_config native-optional)" || return 1
  records="${records}"$'\n'"${optional_records}"
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    manager="$(setup_config native-manager "$name")" || return 1
    case "$manager" in pacman|deb|cask) continue ;; esac
    candidates="$(mapped_pkgs "$name")" || return 1
    while IFS= read -r pkg; do
      [ -n "$pkg" ] || continue
      installed="$(PM="$manager" installed_pm_package "$pkg")" || continue
      [ -n "$installed" ] || continue
      if [ "$manager" = brew ]; then
        in_list "$pkg" ${brew_packages[@]+"${brew_packages[@]}"} || brew_packages+=("$pkg")
      else
        in_list "$pkg" ${packages[@]+"${packages[@]}"} || packages+=("$pkg")
      fi
      # Mappings are alternatives, not additional packages to manage.
      break
    done <<<"$candidates"
  done <<<"$records"
  if [ "${#packages[@]}" -gt 0 ]; then
    info "upgrading setup-owned apt packages: ${packages[*]}"
    run_root apt-get update -y || return 1
    run_root apt-get install --no-install-recommends --no-install-suggests --only-upgrade --no-remove -y "${packages[@]}" || return 1
  fi
  if [ "${#brew_packages[@]}" -gt 0 ]; then
    info "upgrading setup-owned Homebrew packages: ${brew_packages[*]}"
    brew update || return 1
    HOMEBREW_NO_AUTO_UPDATE=1 brew upgrade --no-ask "${brew_packages[@]}" || return 1
  fi
}

refresh_pm() {
  case "$PM" in
    apt)
      run_root apt-get update -y
      ;;
    pacman)
      yay -Syu --noconfirm --answerclean None --answerdiff None
      ;;
    brew)
      # brew install refreshes as needed; a full update is slow on reruns
      true
      ;;
  esac
}

apt_pkg_available() {
  local cand
  # apt-cache show can succeed for a package with no installable version.
  # "Candidate: (none)" is what later becomes "has no installation candidate"
  # and would abort a whole apt-get batch.
  cand="$(apt-cache policy "$1" 2>/dev/null | awk '$1 == "Candidate:" { print $2; exit }')"
  [ -n "$cand" ] && [ "$cand" != "(none)" ]
}

# Prints the first mapped package that this machine can actually install.
# Exit 0 with empty output if this package manager has nothing to install.
# Exit 1 if every mapped name lacks an install candidate.
select_mapped_pkg() {
  local name="$1" pkg candidates any=0
  candidates="$(mapped_pkgs "$name")" || return 1
  while IFS= read -r pkg; do
    [ -n "$pkg" ] || continue
    any=1
    if [ "$PM" != apt ]; then
      printf '%s\n' "$pkg"
      return 0
    fi
    if apt_pkg_available "$pkg"; then
      printf '%s\n' "$pkg"
      return 0
    fi
  done <<<"$candidates"
  [ "$any" -eq 0 ]
}

pm_install_batch() {
  [ "$#" -gt 0 ] || return 0
  case "$PM" in
    apt)
      run_root apt-get install --no-install-recommends --no-install-suggests -y "$@"
      ;;
    pacman)
      if have yay && [ "$(id -u)" -ne 0 ]; then
        yay -S --needed --noconfirm --answerclean None --answerdiff None "$@"
      else
        run_root pacman -S --needed --noconfirm "$@"
      fi
      ;;
    brew)
      brew install --no-ask "$@"
      ;;
    *)
      die "unknown package manager: $PM"
      ;;
  esac
}

# install_packages NAME... [--optional NAME...]
# One package-manager transaction for the whole list. Optional names that are
# missing from the apt index are skipped so a single unknown package cannot
# split the install back into a per-package loop (and re-trigger initramfs).
install_packages() {
  local name pkg cmd mode=required apt_refreshed=0
  local required_names=()
  local pkgs=()

  for name in "$@"; do
    if [ "$name" = --optional ]; then
      mode=optional
      continue
    fi
    if [ "$mode" = required ]; then
      required_names+=("$name")
    fi
    if have_logical "$name"; then
      continue
    fi
    if [ "$PM" = apt ] && [ "$apt_refreshed" -eq 0 ]; then
      refresh_pm
      apt_refreshed=1
    fi
    if ! pkg="$(select_mapped_pkg "$name")"; then
      if [ "$mode" = required ]; then
        die "required package $name has no install candidate"
      fi
      warn "$name has no package candidate; will try another install path if one exists"
      continue
    fi
    [ -n "$pkg" ] || continue
    pkgs+=("$pkg")
  done

  if [ "${#pkgs[@]}" -eq 0 ]; then
    return 0
  fi

  info "installing ${pkgs[*]}"
  if ! pm_install_batch "${pkgs[@]}"; then
    retry_batch_without_unavailable || true
    if [ "${#required_names[@]}" -gt 0 ]; then
      for name in "${required_names[@]}"; do
        if ! have_logical "$name"; then
          die "failed to install required package: $name"
        fi
      done
    fi
    warn "batch install reported failure; optional packages may be missing"
  fi
  hash -r 2>/dev/null || true
}

# After a failed apt transaction, drop packages that are already installed or
# still have no candidate and retry the remainder once as a batch. Never
# falls back to installing packages one by one. Pacman/brew have no equivalent
# candidate filter here, so they do not retry.
retry_batch_without_unavailable() {
  local pkg retry=() i=0
  [ "$PM" = apt ] || return 1
  while [ "$i" -lt "${#pkgs[@]}" ]; do
    pkg="${pkgs[$i]}"
    i=$((i + 1))
    if dpkg-query -W -f='${Status}\n' "$pkg" 2>/dev/null | grep -q 'install ok installed'; then
      continue
    fi
    apt_pkg_available "$pkg" || continue
    retry+=("$pkg")
  done
  if [ "${#retry[@]}" -eq 0 ]; then
    return 1
  fi
  if [ "${#retry[@]}" -eq "${#pkgs[@]}" ]; then
    return 1
  fi
  info "retrying batch without unavailable packages: ${retry[*]}"
  pm_install_batch "${retry[@]}"
}

# ---------------------------------------------------------------------------
# Git identity and $HOME checkout
# ---------------------------------------------------------------------------

configure_git_identity() {
  local current
  current="$(git config --global --get user.name 2>/dev/null || true)"
  if [ "$current" != "$GIT_NAME" ]; then
    git config --global user.name "$GIT_NAME"
  fi
  current="$(git config --global --get user.email 2>/dev/null || true)"
  if [ "$current" != "$GIT_EMAIL" ]; then
    git config --global user.email "$GIT_EMAIL"
  fi
  current="$(git config --global --get init.defaultBranch 2>/dev/null || true)"
  if [ "$current" != main ]; then
    git config --global init.defaultBranch main
  fi
}

# Copy overlapping paths out of the way so a dirty $HOME can still take the
# tracked files from origin/main. Identical untracked files still have to move;
# git will not overwrite them in place.
backup_checkout_collisions() {
  local ref="$1"
  local path local_path tracked origin_hash local_hash
  local backed=0

  BACKUP_DIR="${BACKUP_ROOT}/backup-$(date +%Y%m%d%H%M%S)"

  while IFS= read -r -d '' path; do
    local_path="${HOME}/${path}"
    if [ ! -e "$local_path" ] && [ ! -L "$local_path" ]; then
      continue
    fi

    tracked=0
    if git rev-parse --verify --quiet HEAD >/dev/null \
      && git ls-files --error-unmatch -- "$path" >/dev/null 2>&1; then
      tracked=1
    fi

    if [ "$tracked" -eq 1 ]; then
      # Tracked files are stashed or updated by pull; do not move them here.
      continue
    fi

    # Untracked (or type-conflicting) path that origin also has.
    if [ -f "$local_path" ] && [ ! -L "$local_path" ]; then
      origin_hash="$(git rev-parse "${ref}:${path}")"
      local_hash="$(git hash-object "$local_path")"
      if [ "$origin_hash" = "$local_hash" ]; then
        rm -f "$local_path"
        continue
      fi
    fi

    mkdir -p "$(dirname "${BACKUP_DIR}/${path}")"
    cp -a "$local_path" "${BACKUP_DIR}/${path}"
    rm -rf "$local_path"
    backed=1
  done < <(git ls-tree -z -r --name-only "$ref")

  if [ "$backed" -eq 1 ]; then
    info "backed up overlapping home files to ${BACKUP_DIR}"
  else
    rmdir "$BACKUP_DIR" 2>/dev/null || true
  fi
}

setup_home_repo() {
  cd "$HOME"

  # Require a home repository, not an enclosing repository discovered by Git.
  if { [ -e .git ] || [ -L .git ]; } \
    && git rev-parse --verify --quiet 'HEAD^{commit}' >/dev/null 2>&1; then
    info "git repository already present at $HOME; skipping checkout"
    # Existing clones can predate hook installation. Respect custom hooks.
    if ! git config --get core.hooksPath >/dev/null &&
      git ls-files --error-unmatch -- .githooks/post-merge \
        .githooks/post-rewrite .local/bin/compile-agent-tools >/dev/null 2>&1; then
      git config --local core.hooksPath .githooks
    fi
    return 0
  fi

  info "initializing git repository in $HOME"
  if git init -b main >/dev/null 2>&1; then
    true
  else
    git init
    git checkout -B main >/dev/null 2>&1 || true
  fi

  local origin_url
  origin_url="$(git remote get-url origin 2>/dev/null || true)"
  if [ -z "$origin_url" ]; then
    git remote add origin "$REPO_URL"
  elif [ "$origin_url" != "$REPO_URL" ]; then
    case "$origin_url" in
      *github.com[:/]"$REPO_SLUG"*) ;;
      *) die "origin is $origin_url; refusing to replace a different repository in $HOME" ;;
    esac
  fi
  git config --local core.hooksPath .githooks
  configure_git_identity
  info "fetching origin"
  git fetch origin

  git show-ref --verify --quiet refs/remotes/origin/main \
    || die "origin/main does not exist on $REPO_URL"

  backup_checkout_collisions origin/main
  info "checking out origin/main"
  git checkout -f -B main origin/main
}

rewrite_home_paths() {
  "${LOCAL_BIN}/rewrite-home-paths"
}

apply_git_home_filters() {
  # Git already shell-quotes %f when it substitutes the pathname.
  git config --local filter.home.clean 'bun "$HOME/.local/lib/rewrite-home-paths/git-home-filter.ts" clean %f'
  git config --local filter.home.smudge 'bun "$HOME/.local/lib/rewrite-home-paths/git-home-filter.ts" smudge %f'
  git config --local filter.home.required true
}

# ---------------------------------------------------------------------------
# Cross-platform tools managed by mise
# ---------------------------------------------------------------------------

mise_cmd() {
  "$MISE_BIN" "$@"
}

prune_inactive_native_shims() {
  [ "$PM" = pacman ] || return 0
  local name cmd shim
  while IFS= read -r name; do
    [ "$(setup_config native-manager "$name")" = pacman ] || continue
    have_logical "$name" || continue
    while IFS= read -r cmd; do
      [ -n "$cmd" ] || continue
      shim="$MISE_SHIMS/$cmd"
      [ -L "$shim" ] && [ "$(readlink "$shim")" = "$MISE_BIN" ] || continue
      [ -x "/usr/bin/$cmd" ] || continue
      mise_cmd which "$cmd" >/dev/null 2>&1 && continue
      info "removing inactive mise shim for system $cmd"
      rm -- "$shim"
      hash -r
    done < <(setup_config native-commands "$name")
  done < <(setup_config native-required; setup_config native-optional)
}

install_mise() {
  local installed=0 staged
  mkdir -p "$LOCAL_BIN"
  if [ -L "$MISE_BIN" ] || [ ! -x "$MISE_BIN" ]; then
    [ ! -L "$MISE_BIN" ] || info "replacing legacy mise link $MISE_BIN"
    info "installing mise"
    (
      staged="$(mktemp "${MISE_BIN}.setup.XXXXXX")"
      trap 'rm -f "$staged"' EXIT HUP INT TERM
      if ! curl -fsSL https://mise.run | MISE_INSTALL_PATH="$staged" sh; then
        die "mise installer failed; existing $MISE_BIN was preserved"
      fi
      "$staged" --version >/dev/null 2>&1 \
        || die "downloaded mise failed validation; existing $MISE_BIN was preserved"
      mv -f "$staged" "$MISE_BIN"
      trap - EXIT HUP INT TERM
    ) || return $?
    installed=1
  fi
  if [ "$UPGRADE" -eq 1 ] && [ "$installed" -eq 0 ]; then
    info "updating mise"
    mise_cmd self-update -y
  fi
  [ -x "$MISE_BIN" ] || die "mise is not available at $MISE_BIN"
  export PATH="${MISE_SHIMS}:${LOCAL_BIN}:${HOME}/.bun/bin:${PATH}"
}

# JSON owns tool membership and platform restrictions; TOML is generated output.
mise_tool_records() { setup_config mise-records; }
mise_tool_applies() { setup_config mise-applies "$1"; }

any_selected_mise_tools() {
  local tool _
  while IFS='|' read -r tool _; do
    [ -n "$tool" ] || continue
    if mise_tool_applies "$tool" || setup_config mise-wrapped "$tool"; then return 0; fi
  done < <(mise_tool_records)
  return 1
}

# Go commands must come from their own package, not a stray toolchain binary.
mise_tool_path() {
  local tool="$1" cmd="$2" root
  case "$tool" in
    go:*)
      root="$(mise_cmd where "$tool")" || return 1
      [ -n "$root" ] || return 1
      printf '%s/bin/%s\n' "$root" "$cmd"
      ;;
    *) mise_cmd which "$cmd" ;;
  esac
}

# scriptc ships an executable placeholder before its native postinstall runs.
mise_tool_usable() {
  [ -n "$2" ] && [ -x "$2" ] || return 1
  case "$1" in
    npm:scriptc) "$2" --version >/dev/null 2>&1 ;;
    *) return 0 ;;
  esac
}

validate_mise_tool() {
  local tool="$1" cmd="$2" path
  path="$(mise_tool_path "$tool" "$cmd" 2>/dev/null || true)"
  mise_tool_usable "$tool" "$path" \
    || die "mise installed $tool, but $cmd is unavailable or unusable"
}

install_locked_mise_tools() {
  local tool cmd path missing selected_missing="" records changed=0 proxy_selected=0
  local remaining_tools=()
  # Use mise's locked version inventory, not command presence: a working older
  # version must not hide a newly locked version that still needs installation.
  records="$(mise_cmd ls --current --missing --json --locked)" || return 1
  missing="$(printf '%s' "$records" | py -c '
import json, sys
for tool, versions in json.load(sys.stdin).items():
    if versions:
        print(tool)
')" || return 1
  while IFS= read -r tool; do
    [ -n "$tool" ] || continue
    mise_tool_applies "$tool" || continue
    selected_missing="${selected_missing}${tool}"$'\n'
  done <<<"$missing"
  if [ -n "$selected_missing" ]; then
    proxy_selected=1
    for tool in go bun; do
      if grep -Fxq "$tool" <<<"$selected_missing"; then
        info "installing the locked $tool runtime"
        mise_cmd install --locked "$tool"
        validate_mise_tool "$tool" "$tool"
        changed=1
      fi
    done
    while IFS= read -r tool; do
      case "$tool" in go|bun|'') ;; *) remaining_tools+=("$tool") ;; esac
    done <<<"$selected_missing"
    if [ "${#remaining_tools[@]}" -gt 0 ]; then
      info "installing missing locked tools in parallel"
      if setup_config tools-is-full; then
        mise_cmd install --locked
      else
        mise_cmd install --locked "${remaining_tools[@]}"
      fi
      changed=1
    fi
  else
    info "locked tool versions already installed"
  fi
  while IFS='|' read -r tool cmd; do
    mise_tool_applies "$tool" || continue
    path="$(mise_tool_path "$tool" "$cmd" 2>/dev/null || true)"
    if ! mise_tool_usable "$tool" "$path"; then
      info "reinstalling $tool so $cmd is available"
      mise_cmd install --force --locked "$tool"
      validate_mise_tool "$tool" "$cmd"
      changed=1
    fi
    [ -x "$MISE_SHIMS/$cmd" ] || changed=1
  done < <(mise_tool_records)
  [ "$changed" -eq 0 ] || mise_cmd reshim
  prune_inactive_native_shims
}

validate_mise_lock() {
  local config_path="$1" lock_path="$2"
  MISE_CONFIG_PATH="$config_path" MISE_LOCK_PATH="$lock_path" \
    MISE_LOCK_PLATFORMS="$MISE_LOCK_PLATFORMS" py <<'PY'
import hashlib
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

try:
    import tomllib
except ImportError:
    import tomli as tomllib

config = tomllib.loads(Path(os.environ["MISE_CONFIG_PATH"]).read_text())
configured_tools = config.get("tools", {})
configured = set(configured_tools)
python_users = [value for tool, value in configured_tools.items()
                if tool.startswith("pipx:") and isinstance(value, dict) and value.get("python")]
if python_users:
    configured.add("python")
lock_text = Path(os.environ["MISE_LOCK_PATH"]).read_text()
locked = {
    quoted or bare
    for quoted, bare in re.findall(
        r'^\[\[tools\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\]\]$',
        lock_text,
        re.MULTILINE,
    )
}
if locked != configured:
    missing = sorted(configured - locked)
    extra = sorted(locked - configured)
    raise SystemExit(f"mise lock inventory mismatch; missing={missing}, extra={extra}")

required = {f"platforms.{platform}" for platform in os.environ["MISE_LOCK_PLATFORMS"].split(",")}
artifact_header = re.compile(
    r'^\[tools\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\."platforms\.([^"]+)"\]$',
    re.MULTILINE,
)
next_header = re.compile(r'^\[', re.MULTILINE)
artifacts = {}
for match in artifact_header.finditer(lock_text):
    tool = match.group(1) or match.group(2)
    platform = f"platforms.{match.group(3)}"
    following = next_header.search(lock_text, match.end())
    body = lock_text[match.end() : following.start() if following else len(lock_text)]
    fields = {
        key: value
        for key, value in re.findall(r'^(url|checksum)\s*=\s*"([^"]*)"\s*$', body, re.MULTILINE)
    }
    artifacts.setdefault((tool, platform), []).append(fields)
tool_platforms = {
    tool: value.get("os", ["linux", "macos"]) if isinstance(value, dict) else ["linux", "macos"]
    for tool, value in configured_tools.items()
}
if python_users and "python" not in tool_platforms:
    tool_platforms["python"] = sorted({os for value in python_users for os in value.get("os", ["linux", "macos"])})
for tool in locked:
    # Rust delegates downloads to rustup; package-manager backends also lock
    # versions rather than release artifacts.
    if tool == "rust" or tool.startswith(("cargo:", "go:", "npm:", "pipx:")):
        continue
    tool_required = {
        platform for platform in required
        if platform.split(".", 1)[1].split("-", 1)[0] in tool_platforms[tool]
    }
    for platform in sorted(required):
        sections = artifacts.get((tool, platform), [])
        if platform not in tool_required:
            if sections:
                raise SystemExit(
                    f"mise lock has an unexpected {tool} artifact for {platform}"
                )
            continue
        if len(sections) != 1:
            raise SystemExit(
                f"mise lock needs exactly one {tool} artifact for {platform}; found={len(sections)}"
            )
        url = sections[0].get("url", "")
        checksum = sections[0].get("checksum", "")
        parsed_url = urlsplit(url)
        if parsed_url.scheme != "https" or not parsed_url.hostname or parsed_url.path in {"", "/"}:
            raise SystemExit(f"mise lock has an invalid {tool} URL for {platform}")
        if not re.fullmatch(r'(?:sha256:)?[0-9a-fA-F]{64}', checksum):
            raise SystemExit(f"mise lock has an invalid {tool} checksum for {platform}")

# Python tools lock their dependency graph in a uv.lock sidecar beside the lock.
lock_root = Path(os.environ["MISE_LOCK_PATH"]).parent
for tool, entries in tomllib.loads(lock_text).get("tools", {}).items():
    for entry in entries:
        sidecar = entry.get("uv")
        if sidecar is None:
            continue
        graph = lock_root / sidecar["path"] / "uv.lock"
        if not graph.is_file():
            raise SystemExit(f"mise lock sidecar is missing for {tool}: {sidecar['path']}")
        actual = "sha256:" + hashlib.sha256(graph.read_bytes()).hexdigest()
        if actual != sidecar["digest"]:
            raise SystemExit(f"mise lock sidecar digest mismatch for {tool}: {sidecar['path']}")
PY
}

# Keep only sidecars the lock references so removed or bumped versions do not linger.
prune_mise_sidecars() {
  MISE_LOCK_PATH="$1" py <<'PY'
import os
import shutil
from pathlib import Path

try:
    import tomllib
except ImportError:
    import tomli as tomllib

lock_path = Path(os.environ["MISE_LOCK_PATH"])
locks = lock_path.parent / "locks"
referenced = {
    (lock_path.parent / entry["uv"]["path"]).resolve()
    for entries in tomllib.loads(lock_path.read_text()).get("tools", {}).values()
    for entry in entries
    if "uv" in entry
}
if locks.is_dir():
    for tool_dir in locks.iterdir():
        for version_dir in tool_dir.iterdir() if tool_dir.is_dir() else ():
            if version_dir.resolve() not in referenced:
                shutil.rmtree(version_dir)
        if tool_dir.is_dir() and not any(tool_dir.iterdir()):
            tool_dir.rmdir()
    if not any(locks.iterdir()):
        locks.rmdir()
PY
}

# Mise finishes its platform progress before resolving Python dependency graphs.
# Supervise the whole per-tool invocation so that phase cannot wait indefinitely.
lock_python_mise_tool() {
  py - "$MISE_BIN" "$1" "$2" "${SETUP_PYTHON_LOCK_TIMEOUT:-600}" "$$" <<'PY'
import os
import re
import select
import signal
import subprocess
import sys
import time

binary, tool, platforms, limit, driver = sys.argv[1:]
# Plain decimal seconds only: no sign, exponent, inf, or nan.
if not re.fullmatch(r"(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)", limit, re.ASCII) or float(limit) <= 0:
    raise SystemExit("SETUP_PYTHON_LOCK_TIMEOUT must be a positive number of seconds")
timeout = float(limit)
interrupted = 0

def interrupt(signum, _frame):
    global interrupted
    interrupted = signum

# Every handled signal, including SIGCHLD when mise exits, writes to this pipe
# and wakes the supervisor at once instead of at its next periodic check.
wake_read, wake_write = os.pipe()
os.set_blocking(wake_read, False)
os.set_blocking(wake_write, False)
signal.set_wakeup_fd(wake_write, warn_on_full_buffer=False)
for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    signal.signal(signum, interrupt)
signal.signal(signal.SIGCHLD, lambda _signum, _frame: None)

def drain_wakeups():
    try:
        while os.read(wake_read, 512):
            pass
    except BlockingIOError:
        pass

print(f"==> locking Python dependencies for {tool} on {platforms} ({timeout:g}s limit)",
      file=sys.stderr, flush=True)
# This session owns the process group. Tell mise not to detach its children.
env = dict(os.environ, MISE_TASK_PGID_MANAGED="1")
started = time.monotonic()
child = subprocess.Popen(
    [binary, "lock", "--global", "--bump", "--platform", platforms, tool],
    env=env, start_new_session=True,
)
next_report = started + 30
try:
    while True:
        # $$ identifies the original Bash driver across intervening subshells.
        # ps also detects an exited driver awaiting reaping, unlike kill(pid, 0).
        driver_state = subprocess.run(
            ["ps", "-o", "stat=", "-p", driver],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
        ).stdout.strip()
        # Discard wakeups up to here, including this ps exit; every state
        # below is checked afterwards, so a later event still wakes the wait.
        drain_wakeups()
        if interrupted:
            exit_code = 128 + interrupted
            break
        if not driver_state or driver_state.startswith("Z"):
            exit_code = 128 + signal.SIGTERM
            break
        status = child.poll()
        if status is not None:
            exit_code = status if status >= 0 else 128 - status
            break
        now = time.monotonic()
        elapsed = int(now - started)
        if now - started >= timeout:
            print(f"error: Python dependency lock for {tool} timed out after {timeout:g}s; "
                  "existing config and lock were preserved. "
                  "Increase SETUP_PYTHON_LOCK_TIMEOUT to allow more time.",
                  file=sys.stderr, flush=True)
            exit_code = 124
            break
        if now >= next_report:
            print(f"==> still locking Python dependencies for {tool}: "
                  f"{elapsed}s elapsed / {timeout:g}s limit", file=sys.stderr, flush=True)
            next_report = now + 30
        # The driver has no exit notification, so check it at least once a second.
        select.select([wake_read], [], [], max(0, min(1, timeout - (now - started), next_report - now)))
finally:
    # A lock operation has no background work to retain, even on success.
    # Close orphan-held output pipes so tee cannot outlive the bounded operation.
    try:
        os.killpg(child.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        child.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    child.wait()
raise SystemExit(exit_code)
PY
}

# Resolve only changed declarations on normal setup; --upgrade selects all tools.
# Both the generated config and the lock stay untouched until validation passes.
refresh_mise_lock() (
  local desired_config="${1:-$MISE_CONFIG}" upgrade="${2:-1}"
  local tmp lock_path locks_dir staged staged_config staged_locks token="" os platform platforms tool mode
  local platform_tools=()
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/setup-mise-lock.XXXXXX")"
  lock_path="${MISE_CONFIG%/*}/mise.lock"
  locks_dir="${MISE_CONFIG%/*}/locks"
  staged="${lock_path}.setup.$$"
  staged_config="${MISE_CONFIG}.setup.$$"
  staged_locks="${locks_dir}.setup.$$"
  trap 'rm -rf "$tmp" "$staged_locks" "$staged_locks.old"; rm -f "$staged" "$staged_config"' EXIT HUP INT TERM
  mkdir -p "$tmp/.config/mise" "$tmp/previous-locks"
  [ ! -f "$MISE_CONFIG" ] || cp "$MISE_CONFIG" "$tmp/previous.toml"
  [ ! -f "$lock_path" ] || cp "$lock_path" "$tmp/previous.lock"
  # Retained Python tools keep their tracked dependency graphs; mise re-resolves
  # a missing sidecar against today's index, which changes its digest.
  if [ -d "$locks_dir" ]; then
    cp -R "$locks_dir/." "$tmp/previous-locks/"
    cp -R "$locks_dir" "$tmp/.config/mise/locks"
  fi
  cp "$desired_config" "$tmp/desired.toml"
  local plan_upgrade="$upgrade"
  if [ "${#UPGRADE_TOOLS[@]}" -gt 0 ]; then
    printf '%s\n' "${UPGRADE_TOOLS[@]}" >"$tmp/upgrade-tools"
  elif [ "$upgrade" = 1 ] && ! setup_config tools-is-full; then
    plan_upgrade=0
    local selected_tool _
    while IFS='|' read -r selected_tool _; do
      [ -n "$selected_tool" ] || continue
      mise_tool_applies "$selected_tool" || setup_config mise-wrapped "$selected_tool" || continue
      printf '%s\n' "$selected_tool" >>"$tmp/upgrade-tools"
    done < <(mise_tool_records)
  fi
  setup_config mise-plan "$tmp" "$plan_upgrade" || return 1
  : >"$tmp/mise-lock.log"

  if [ -s "$tmp/changed-tools" ]; then
    # Version discovery for source/package-manager backends needs their runtimes
    # even on a fresh machine. Prefer the existing locked runtime when available.
    while IFS='|' read -r tool mode; do
      info "preparing $tool for package version discovery"
      if [ "$mode" = locked ]; then
        mise_cmd install --locked "$tool" || return 1
      else
        MISE_GLOBAL_CONFIG_FILE="$tmp/.config/mise/config.toml" mise_cmd install "$tool" || return 1
      fi
    done <"$tmp/bootstrap-tools"
    if [ -z "${GITHUB_TOKEN:-}" ] && have gh; then
      token="$(gh auth token 2>/dev/null || true)"
      [ -z "$token" ] || export GITHUB_TOKEN="$token"
    fi
    info "updating changed cross-platform tool locks"
    for os in linux macos; do
      platforms="$(printf '%s\n' "${MISE_LOCK_PLATFORMS//,/$'\n'}" | awk -v os="$os" 'index($0, os "-") == 1 { printf sep $0; sep = "," }')"
      [ -n "$platforms" ] || continue
      platform_tools=()
      while IFS= read -r tool; do
        case "$tool" in pipx:*|'') ;; *) platform_tools+=("$tool") ;; esac
      done <"$tmp/$os-tools"
      [ "${#platform_tools[@]}" -gt 0 ] || continue
      info "locking ${#platform_tools[@]} tool(s) for $platforms"
      # --bump ignores locked versions, but still accepts cached remote lists.
      # Resolve changed tools freshly without clearing unrelated mise caches.
      if ! (
        cd "$tmp"
        MISE_GLOBAL_CONFIG_FILE="$tmp/.config/mise/config.toml" \
          MISE_HTTP_TIMEOUT=120 MISE_FETCH_REMOTE_VERSIONS_TIMEOUT=120 \
          MISE_FETCH_REMOTE_VERSIONS_CACHE=0s \
          mise_cmd lock --global --bump --platform "$platforms" "${platform_tools[@]}"
      ) 2>&1 | tee -a "$tmp/mise-lock.log"; then
        return 1
      fi
    done
    # Python graphs are portable: resolve each selected tool once, not once per OS.
    while IFS= read -r tool; do
      case "$tool" in pipx:*) ;; *) continue ;; esac
      platforms=""
      while IFS= read -r platform; do
        os="${platform%%-*}"
        grep -Fxq "$tool" "$tmp/$os-tools" || continue
        platforms="${platforms:+$platforms,}$platform"
      done < <(printf '%s\n' "${MISE_LOCK_PLATFORMS//,/$'\n'}")
      [ -n "$platforms" ] || continue
      if ! (
        cd "$tmp"
        MISE_GLOBAL_CONFIG_FILE="$tmp/.config/mise/config.toml" \
          MISE_HTTP_TIMEOUT=120 MISE_FETCH_REMOTE_VERSIONS_TIMEOUT=120 \
          MISE_FETCH_REMOTE_VERSIONS_CACHE=0s \
          lock_python_mise_tool "$tool" "$platforms"
      ) 2>&1 | tee -a "$tmp/mise-lock.log"; then
        return 1
      fi
    done <"$tmp/changed-tools"
  fi
  if grep -Eq '^mise WARN[[:space:]]+(Failed to resolve tool version list|Remote versions cannot be fetched|Error getting latest version)' \
    "$tmp/mise-lock.log"; then
    warn "mise could not resolve every requested tool version; existing config and lock were preserved"
    return 1
  fi
  prune_mise_sidecars "$tmp/.config/mise/mise.lock" || return 1
  validate_mise_lock "$tmp/desired.toml" "$tmp/.config/mise/mise.lock" || return 1
  setup_config mise-verify-lock "$tmp" || return 1
  while IFS='|' read -r tool name align version_command pkg; do
    [ "$align" = 1 ] || continue
    if grep -Fxq "$tool" "$tmp/changed-tools"; then
      assert_aligned_brew_versions "$tmp/.config/mise/mise.lock" || return 1
      break
    fi
  done < <(setup_config mise-native)
  # Do not overwrite a lock or configuration changed by another setup/user while
  # this candidate was resolving. No running upgrade is stopped or restarted.
  if [ -f "$tmp/previous.toml" ]; then
    cmp -s "$tmp/previous.toml" "$MISE_CONFIG" || die "mise config changed during lock resolution; retry setup"
  else
    [ ! -e "$MISE_CONFIG" ] || die "mise config appeared during lock resolution; retry setup"
  fi
  if [ -f "$tmp/previous.lock" ]; then
    cmp -s "$tmp/previous.lock" "$lock_path" || die "mise lock changed during resolution; retry setup"
  else
    [ ! -e "$lock_path" ] || die "mise lock appeared during resolution; retry setup"
  fi
  if [ -d "$locks_dir" ]; then
    diff -r "$tmp/previous-locks" "$locks_dir" >/dev/null || die "mise lock sidecars changed during resolution; retry setup"
  elif [ -n "$(ls -A "$tmp/previous-locks")" ]; then
    die "mise lock sidecars disappeared during resolution; retry setup"
  fi
  mkdir -p "${MISE_CONFIG%/*}"
  # Install sidecars before the lock that references them.
  if [ -d "$tmp/.config/mise/locks" ]; then
    if ! { [ -d "$locks_dir" ] && diff -r "$tmp/.config/mise/locks" "$locks_dir" >/dev/null; }; then
      cp -R "$tmp/.config/mise/locks" "$staged_locks"
      [ ! -d "$locks_dir" ] || mv "$locks_dir" "$staged_locks.old"
      mv "$staged_locks" "$locks_dir"
    fi
  elif [ -d "$locks_dir" ]; then
    mv "$locks_dir" "$staged_locks.old"
  fi
  if ! cmp -s "$tmp/.config/mise/mise.lock" "$lock_path"; then
    cp "$tmp/.config/mise/mise.lock" "$staged"
    mv "$staged" "$lock_path"
  fi
  if ! cmp -s "$tmp/desired.toml" "$MISE_CONFIG"; then
    cp "$tmp/desired.toml" "$staged_config"
    mv "$staged_config" "$MISE_CONFIG"
  fi
)


sync_mise_config() {
  local before after lock_path
  MISE_ALIGNED_CHANGED=0
  lock_path="${MISE_CONFIG%/*}/mise.lock"
  before="$(aligned_lock_versions "$lock_path" 2>/dev/null || true)"
  (
    tmp="$(mktemp -d "${TMPDIR:-/tmp}/setup-mise-config.XXXXXX")"
    trap 'rm -rf "$tmp"' EXIT HUP INT TERM
    setup_config mise-render >"$tmp/config.toml" || exit 1
    refresh_mise_lock "$tmp/config.toml" "$UPGRADE"
  ) || return 1
  after="$(aligned_lock_versions "$lock_path" 2>/dev/null || true)"
  if [ -n "$after" ] && [ "$before" != "$after" ]; then MISE_ALIGNED_CHANGED=1; fi
}

aligned_lock_versions() {
  local lock_path="$1" tool name align version_command pkg
  while IFS='|' read -r tool name align version_command pkg; do
    [ "$align" = 1 ] || continue
    printf '%s=%s\n' "$tool" "$(locked_tool_version "$lock_path" "$tool" 2>/dev/null || printf missing)"
  done < <(setup_config mise-native)
}

locked_tool_version() {
  local lock_path="$1" tool="$2"
  MISE_LOCK_PATH="$lock_path" MISE_LOCK_TOOL="$tool" py <<'PY'
import os
from pathlib import Path

try:
    import tomllib
except ImportError:
    import tomli as tomllib

lock = tomllib.loads(Path(os.environ["MISE_LOCK_PATH"]).read_text())
tool = os.environ["MISE_LOCK_TOOL"]
entries = lock.get("tools", {}).get(tool)
if not entries:
    raise SystemExit(f"locked tool is missing: {tool}")
print(entries[0]["version"])
PY
}

brew_formula_version() {
  local pkg="$1"
  curl -fsSL "https://formulae.brew.sh/api/formula/${pkg}.json" \
    | py -c 'import json,sys; print(json.load(sys.stdin)["versions"]["stable"])'
}

assert_aligned_brew_versions() {
  local lock_path="$1" tool name align version_command pkg brew_ver lock_ver
  while IFS='|' read -r tool name align version_command pkg; do
    [ "$align" = 1 ] || continue
    brew_ver="$(brew_formula_version "$pkg")" \
      || die "could not read the Homebrew $pkg formula version"
    lock_ver="$(locked_tool_version "$lock_path" "$tool")" \
      || die "could not read the locked $tool version"
    [ "$brew_ver" = "$lock_ver" ] \
      || warn "Homebrew $pkg $brew_ver differs from locked $tool $lock_ver"
  done < <(setup_config mise-native)
}

upgrade_aligned_brew() {
  local tool name align version_command pkg
  [ "$PM" = brew ] && [ "${MISE_ALIGNED_CHANGED:-0}" -eq 1 ] || return 0
  while IFS='|' read -r tool name align version_command pkg; do
    [ "$align" = 1 ] || continue
    setup_config native-enabled "$name" || continue
    info "upgrading Homebrew $pkg to the locked version"
    brew upgrade --no-ask "$pkg" || brew install --no-ask "$pkg"
  done < <(setup_config mise-native)
}

upgrade_mise_tools() {
  [ "$UPGRADE" -eq 1 ] || upgrade_aligned_brew
  install_locked_mise_tools
}

# Accept a mise tool identifier or its command name, for example git-agent.
resolve_upgrade_tools() {
  local name tool cmd matches
  UPGRADE_TOOLS=()
  for name in "${UPGRADE_NAMES[@]}"; do
    matches=()
    while IFS='|' read -r tool cmd; do
      [ "$name" = "$tool" ] || [ "$name" = "$cmd" ] || continue
      in_list "$tool" ${matches[@]+"${matches[@]}"} || matches+=("$tool")
    done < <(mise_tool_records)
    case "${#matches[@]}" in
      0) die "--upgrade: $name is not a mise tool declared in setup.json" ;;
      1) ;;
      *) die "--upgrade: $name matches several tools (${matches[*]}); use the full tool identifier" ;;
    esac
    mise_tool_applies "${matches[0]}" || setup_config mise-wrapped "${matches[0]}" || die "--upgrade: ${matches[0]} does not apply to $OS"
    in_list "${matches[0]}" ${UPGRADE_TOOLS[@]+"${UPGRADE_TOOLS[@]}"} || UPGRADE_TOOLS+=("${matches[0]}")
  done
}

# Install the refreshed lock, then confirm each named tool exposes its command.
install_named_mise_tools() {
  local tool cmd path with_wrappers=0
  upgrade_aligned_brew
  info "installing the locked tool set"
  mise_cmd install --locked
  while IFS='|' read -r tool cmd; do
    in_list "$tool" "${UPGRADE_TOOLS[@]}" || continue
    if setup_config mise-wrapped "$tool"; then with_wrappers=1; continue; fi
    path="$(mise_tool_path "$tool" "$cmd" 2>/dev/null || true)"
    if ! mise_tool_usable "$tool" "$path"; then
      info "reinstalling $tool so $cmd is available"
      mise_cmd install --force --locked "$tool"
      validate_mise_tool "$tool" "$cmd"
    fi
  done < <(mise_tool_records)
  mise_cmd reshim
  prune_inactive_native_shims
  if [ "$with_wrappers" = 1 ]; then install_linux_wrappers; fi
}

# Named upgrades assume a completed setup and touch only the mise lock and installs.
upgrade_named_tools() {
  [ -x "$MISE_BIN" ] || die "mise is not installed at $MISE_BIN; run setup.sh without tool names first"
  STEP="ensure TOML parser"
  ensure_toml_parser
  STEP="resolve upgrade tools"
  resolve_upgrade_tools
  STEP="select Go proxy"
  STEP="sync mise configuration and lock"
  sync_mise_config
  STEP="install upgraded tools"
  install_named_mise_tools
  info "upgraded tool versions"
  mise_cmd ls --global "${UPGRADE_TOOLS[@]}"
}

# ---------------------------------------------------------------------------
# Installed native packages
# ---------------------------------------------------------------------------

installed_pm_package() {
  case "$PM" in
    apt)
      dpkg-query -W -f='${Status}\n' "$1" 2>/dev/null \
        | grep -q 'install ok installed' \
        && printf '%s\n' "$1"
      ;;
    brew)
      # Named version queries default to formulae; casks need an explicit probe.
      if [ -n "$(brew list --versions "$1" 2>/dev/null)" ] \
        || [ -n "$(brew list --cask --versions "$1" 2>/dev/null)" ]; then
        printf '%s\n' "$1"
      else
        return 1
      fi
      ;;
    pacman)
      pacman -Qq "$1" 2>/dev/null
      ;;
  esac
}

# ---------------------------------------------------------------------------
# Additional tools
# ---------------------------------------------------------------------------

install_vendor() {
  local name="$1" path url shell label upgrade item records installer_home status
  local updates=() environment=()
  path="${HOME}/$(setup_config vendor-field "$name" path)"
  url="$(setup_config vendor-field "$name" url)"
  shell="$(setup_config vendor-field "$name" shell)"
  label="$(setup_config vendor-field "$name" label)"
  upgrade="$(setup_config vendor-field "$name" upgrade)"
  records="$(setup_config vendor-field "$name" update)"
  while IFS= read -r item; do [ -z "$item" ] || updates+=("$item"); done <<<"$records"
  records="$(setup_config vendor-env "$name")"
  while IFS= read -r item; do [ -z "$item" ] || environment+=("$item"); done <<<"$records"
  if [ ! -x "$path" ] || { [ "$UPGRADE" -eq 1 ] && [ "$upgrade" != false ] && [ "${#updates[@]}" -eq 0 ]; }; then
    info "installing/updating $label"
    if [ "$url" = https://antigravity.google/cli/install.sh ]; then
      # Upstream install.sh always runs `agy install` without --skip-path,
      # appending PATH lines to existing shell profiles under $HOME.
      installer_home="$(mktemp -d "${TMPDIR:-/tmp}/setup-agy-home.XXXXXX")"
      status=0
      curl -fsSL "$url" \
        | env ${environment[@]+"${environment[@]}"} HOME="$installer_home" \
          "$shell" -s -- --dir "${path%/*}" || status=$?
      rm -rf "$installer_home"
      [ "$status" -eq 0 ] || return "$status"
    else
      curl -fsSL "$url" | env ${environment[@]+"${environment[@]}"} "$shell" || return
    fi
  elif [ "$UPGRADE" -eq 1 ] && [ "$upgrade" = false ]; then
    info "skipping $label upgrade"
  elif [ "$UPGRADE" -eq 1 ]; then
    info "updating $label"
    "$path" "${updates[@]}" || return
  fi
  [ -x "$path" ] || die "$label is unavailable at $path"
  # Private MCP definitions are absent from the public checkout.
  local directory server definition entry
  case "$name" in
    claude) directory="$HOME/.claude" ;;
    antigravity) directory="$HOME/.gemini/config" ;;
    *) return 0 ;;
  esac
  for server in penpot ardia central; do
    definition="$directory/$server.mcp.json"
    [ -f "$definition" ] || continue
    if [ "$server" = penpot ]; then
      chmod 600 "$HOME/.codex/penpot.env" || return
    fi
    entry="$(jq -ce '(.command, .args[]) |= sub("^\\$HOME/"; env.HOME + "/")' "$definition")" || return
    if [ "$name" = claude ]; then
      if [ -f "$HOME/.claude.json" ] && jq -e --arg name "$server" '.mcpServers[$name] != null' "$HOME/.claude.json" >/dev/null; then
        if jq -e --arg name "$server" --argjson entry "$entry" '.mcpServers[$name] == $entry' "$HOME/.claude.json" >/dev/null; then
          continue
        fi
        "$path" mcp remove --scope user "$server" </dev/null || return
      fi
      "$path" mcp add-json --scope user "$server" - <<<"$entry" || return
    else
      local argv=()
      records="$(jq -er '.command, .args[]' <<<"$entry")" || return
      while IFS= read -r item; do argv+=("$item"); done <<<"$records"
      "$path" mcp add "$server" -- "${argv[@]}" </dev/null || return
    fi
  done
}

run_additional_installs() (
  local index status failed=0 name label records offset end line
  local names=() labels=() pids=()
  records="$(setup_config vendors)" || return 1
  while IFS='|' read -r name label; do
    [ -n "$name" ] || continue
    names+=("$name"); labels+=("$label")
  done <<<"$records"
  # Bound concurrency even when the config grows. Report all jobs before failing.
  for ((offset = 0; offset < ${#names[@]}; offset += 4)); do
    end=$((offset + 4))
    [ "$end" -le "${#names[@]}" ] || end=${#names[@]}
    for ((index = offset; index < end; index++)); do
      info "starting ${labels[$index]}"
      (
        STEP="install ${labels[$index]}"
        install_vendor "${names[$index]}" 2>&1 |
          while IFS= read -r line || [ -n "$line" ]; do
            log "  [${labels[$index]}] $line"
          done
      ) &
      pids[index]=$!
    done
    for ((index = offset; index < end; index++)); do
      if wait "${pids[$index]}"; then status=0; else status=$?; failed=1; fi
      info "finished ${labels[$index]}"
      [ "$status" -eq 0 ] || warn "${labels[$index]} install failed with status $status"
    done
  done
  [ "$failed" -eq 0 ] || die "one or more additional tool installs failed"
)

# ---------------------------------------------------------------------------
# Fish as login shell
# ---------------------------------------------------------------------------

ensure_fish_login_shell() {
  local shell_path current=""
  shell_path="$(command -v fish)" || die "fish is not installed"
  if have getent; then
    current="$(getent passwd "$(id -un)" 2>/dev/null | awk -F: '{print $NF}' || true)"
  fi
  if [ -z "$current" ]; then
    current="$(dscl . -read "/Users/$(id -un)" UserShell 2>/dev/null | awk '{print $2}' || true)"
  fi
  if [ "$current" = "$shell_path" ]; then
    return 0
  fi

  if [ -w /etc/shells ]; then
    grep -qxF "$shell_path" /etc/shells || printf '%s\n' "$shell_path" >>/etc/shells
  elif ! grep -qxF "$shell_path" /etc/shells 2>/dev/null; then
    if [ -n "${SETUP_ROOT_HELPER:-}" ]; then
      run_root add-shell "$shell_path"
    else
      printf '%s\n' "$shell_path" | run_root tee -a /etc/shells >/dev/null
    fi
  fi

  info "changing login shell to $shell_path"
  if have chsh; then
    if { [ -n "${SETUP_ROOT_HELPER:-}" ] && run_root chsh -s "$shell_path" "$(id -un)"; } \
      || chsh -s "$shell_path" "$(id -un)" \
      || chsh -s "$shell_path" \
      || run_root chsh -s "$shell_path" "$(id -un)"; then
      return 0
    fi
  fi
  warn "could not change the login shell; run: chsh -s $shell_path"
}

# ---------------------------------------------------------------------------
# Legacy clipboard push retirement
# ---------------------------------------------------------------------------

# Retire the push implementation on both source and receiver machines. Keep
# recoverable copies, and do not revoke shared Tailscale operator/linger settings.
configure_macos_agent_tuning() {
  [ "$OS" = Darwin ] || return 0

  local dir
  for dir in \
    "$HOME/Projects" \
    "$HOME/projects" \
    "$HOME/Code" \
    "$HOME/AppDev" \
    "$HOME/Containers" \
    "$HOME/Library/Developer/Xcode/DerivedData"; do
    if [ -d "$dir" ] && [ ! -e "$dir/.metadata_never_index" ]; then
      touch "$dir/.metadata_never_index" || warn "could not create $dir/.metadata_never_index"
    fi
  done

  if have tmutil; then
    for dir in \
      "$HOME/Projects" \
      "$HOME/projects" \
      "$HOME/Code" \
      "$HOME/AppDev" \
      "$HOME/Containers" \
      "$HOME/Library/Developer/Xcode/DerivedData" \
      "$HOME/.gradle/caches" \
      "$HOME/.npm"; do
      if [ -d "$dir" ]; then
        tmutil addexclusion "$dir" >/dev/null 2>&1 || warn "could not exclude $dir from Time Machine"
      fi
    done
  fi

  if have defaults; then
    defaults write com.apple.universalaccess reduceTransparency -bool true ||
      warn "could not enable macOS Reduce Transparency"
    defaults write com.apple.universalaccess reduceMotion -bool true ||
      warn "could not enable macOS Reduce Motion"
  fi

  if have pmset; then
    local pm_state
    pm_state="$(pmset -g 2>/dev/null || true)"
    if ! printf '%s\n' "$pm_state" | grep -Eq '^[[:space:]]*sleep[[:space:]]+0([[:space:]]|$)' ||
       ! printf '%s\n' "$pm_state" | grep -Eq '^[[:space:]]*disksleep[[:space:]]+0([[:space:]]|$)' ||
       ! printf '%s\n' "$pm_state" | grep -Eq '^[[:space:]]*womp[[:space:]]+1([[:space:]]|$)'; then
      if [ -n "${SETUP_ROOT_HELPER:-}" ]; then
        run_root pmset -c sleep 0 disksleep 0 womp 1 ||
          warn "could not configure pmset AC power settings"
      else
        info "skipping pmset AC power settings (run: sudo pmset -c sleep 0 disksleep 0 womp 1)"
      fi
    fi
  fi
}

configure_image_paste() {
  local path backup="" service state units_changed=0
  if [ "$OS" = Darwin ]; then
    if launchctl print "gui/$(id -u)/local.clip-watch" >/dev/null 2>&1; then
      launchctl bootout "gui/$(id -u)/local.clip-watch" >/dev/null 2>&1 || true
    fi
  elif [ "$OS" = Linux ] && have systemctl; then
    for service in clip-watch clip-recv clip-xvfb; do
      state="$(systemctl --user show "$service.service" --property=LoadState --value 2>/dev/null || true)"
      [ -n "$state" ] && [ "$state" != not-found ] || continue
      systemctl --user disable --now "$service.service" >/dev/null 2>&1 || true
    done
  fi
  for path in \
    "$LOCAL_BIN/clip-watch" "$LOCAL_BIN/clip-push" "$LOCAL_BIN/clip-recv" \
    "$HOME/Library/LaunchAgents/local.clip-watch.plist" \
    "$HOME/.config/systemd/user/clip-watch.service" \
    "$HOME/.config/systemd/user/clip-recv.service" \
    "$HOME/.config/systemd/user/clip-xvfb.service"; do
    [ -e "$path" ] || [ -L "$path" ] || continue
    if [ -z "$backup" ]; then
      mkdir -p "$HOME/.local/share/dotfiles-setup/retired-clipboard"
      backup=$(mktemp -d "$HOME/.local/share/dotfiles-setup/retired-clipboard/backup.XXXXXX")
    fi
    mv "$path" "$backup/$(basename "$path")"
    case "$path" in "$HOME/.config/systemd/user/"*.service) units_changed=1 ;; esac
  done
  [ -z "$backup" ] || info "retired clipboard push files backed up to $backup"
  if [ "$OS" = Linux ] && [ "$units_changed" -eq 1 ] && have systemctl; then
    systemctl --user daemon-reload || warn "could not reload user units; run systemctl --user daemon-reload in your login session"
  fi
}

# ---------------------------------------------------------------------------
# XERJ MCP
# ---------------------------------------------------------------------------

XERJ_MCP_BIND="127.0.0.1:9330"

configure_xerj_mcp() {
  local unit domain changed
  case "$OS" in
    Linux)
      unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/xerj-mcp.service"
      ;;
    Darwin)
      unit="$HOME/Library/LaunchAgents/org.xerj.mcp.plist"
      domain="gui/$(id -u)"
      ;;
  esac
  changed="$(python3 - "$OS" "$unit" "$MISE_SHIMS/xerj" "$XERJ_MCP_BIND" <<'PY'
import os
import plistlib
import sys
import tempfile
from pathlib import Path

platform, unit_path, executable, bind = sys.argv[1:]
target = Path(unit_path)
args = ["mcp", "--http", "--bind", bind, "--url",
        "http://127.0.0.1:9200", "--no-autostart", "--disable-feedback"]
if platform == "Linux":
    definition = f"""[Unit]
Description=XERJ read-only MCP
After=xerj.service

[Service]
WorkingDirectory=%h
Environment=TOKIO_WORKER_THREADS=2
ExecStart=%h/.local/share/mise/shims/xerj {' '.join(args)}
Restart=on-failure

[Install]
WantedBy=default.target
""".encode()
else:
    definition = plistlib.dumps({
        "Label": "org.xerj.mcp",
        "ProgramArguments": [executable, *args],
        "WorkingDirectory": str(Path.home()),
        "EnvironmentVariables": {"TOKIO_WORKER_THREADS": "2"},
        "RunAtLoad": True,
        "KeepAlive": {"SuccessfulExit": False},
    })
if target.exists() and target.read_bytes() == definition:
    print("no")
else:
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as stage:
        stage.write(definition)
    try:
        os.replace(stage.name, target)
    finally:
        Path(stage.name).unlink(missing_ok=True)
    print("yes")
PY
)" || return

  if [ "$OS" = Linux ]; then
    systemctl --user daemon-reload || return
    if [ "$changed" = yes ] && systemctl --user is-active --quiet xerj-mcp.service; then
      systemctl --user restart xerj-mcp.service || return
    fi
    systemctl --user enable --now xerj-mcp.service
  else
    if launchctl print "$domain/org.xerj.mcp" >/dev/null 2>&1; then
      [ "$changed" = yes ] || return 0
      launchctl bootout "$domain/org.xerj.mcp" || return
    fi
    launchctl bootstrap "$domain" "$unit"
  fi
}

configure_xerj_clients() {
  local url="http://${XERJ_MCP_BIND}/mcp" servers
  if have claude &&
     ! claude mcp get xerj </dev/null >/dev/null 2>&1 &&
     ! claude mcp add --scope user --transport http xerj "$url" </dev/null; then
    warn "could not register XERJ MCP with Claude Code"
  fi
  if have agy; then
    if ! servers="$(agy mcp list </dev/null)"; then
      warn "could not list Antigravity MCP servers"
    elif ! grep -Eq '^[[:space:]]*xerj[[:space:]]' <<<"$servers" &&
         ! agy mcp add --type http xerj "$url" </dev/null; then
      warn "could not register XERJ MCP with Antigravity"
    fi
  fi
}

configure_mekugi_services() {
  local records action unit_name unit_path changed domain systemd_reloaded=0
  [ -x "$LOCAL_BIN/mekugi" ] || return 0
  records="$(python3 - "$OS" "$LOCAL_BIN/mekugi" "$(hostname -s)" <<'PY'
import os
import plistlib
import shlex
import sys
import tempfile
from pathlib import Path

platform, executable, short_host = sys.argv[1:]
home = Path.home()
config_dir = home / ".config/mekugi"
env_files = [config_dir / "connector.env", config_dir / "connector.local.env"]
if not any(path.is_file() for path in env_files):
    sys.exit(0)

cfg = {}
for path in env_files:
    if not path.is_file():
        continue
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        cfg[key.strip()] = value.strip().strip('"').strip("'")

def write_if_changed(target: Path, content: bytes, mode: int) -> str:
    if target.exists() and target.read_bytes() == content:
        os.chmod(target, mode)
        return "no"
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as stage:
        stage.write(content)
    try:
        os.chmod(stage.name, mode)
        os.replace(stage.name, target)
    finally:
        Path(stage.name).unlink(missing_ok=True)
    return "yes"

service_path = ":".join([
    str(home / ".local/bin"),
    str(home / ".local/share/mise/shims"),
    "/opt/homebrew/bin",
    "/home/linuxbrew/.linuxbrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
])

if cfg.get("MEKUGI_CONNECTOR_DISABLED", "") not in ("1", "true", "yes"):
    origins = [
        item for item in cfg.get("MEKUGI_CONNECTOR_ORIGINS", "").replace(",", " ").split()
        if item
    ]
    if origins:
        listen = cfg.get("MEKUGI_CONNECTOR_LISTEN", "127.0.0.1:7778")
        socket = os.path.expanduser(
            cfg.get("MEKUGI_CONNECTOR_SOCKET", str(home / ".codex/app-server-control/app-server-control.sock"))
        )
        token_file = Path(os.path.expanduser(
            cfg.get("MEKUGI_CONNECTOR_TOKEN_FILE", str(home / ".local/state/mekugi-connector/token"))
        ))
        token_file.parent.mkdir(parents=True, exist_ok=True)
        os.chmod(token_file.parent, 0o700)
        args = ["connector", "--listen", listen, "--socket", socket, "--token-file", str(token_file)]
        for origin in origins:
            args.extend(["--origin", origin])
        acp_config = cfg.get("MEKUGI_CONNECTOR_ACP_CONFIG", "")
        if acp_config:
            acp_config = os.path.expanduser(acp_config)
        else:
            default_acp = config_dir / "acp.json"
            if default_acp.is_file():
                acp_config = str(default_acp)
        if acp_config:
            args.extend(["--acp-config", acp_config])
        if platform == "Linux":
            unit = Path(os.environ.get("XDG_CONFIG_HOME") or str(home / ".config")) / "systemd/user/mekugi-connector.service"
            exec_cmd = " ".join(shlex.quote(part) for part in [executable, *args])
            definition = f"""[Unit]
Description=Mekugi remote connector
After=network-online.target

[Service]
WorkingDirectory=%h
UMask=0077
Environment=PATH={service_path}
ExecStart={exec_cmd}
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=default.target
""".encode()
            changed = write_if_changed(unit, definition, 0o644)
            print(f"enable|mekugi-connector.service|{unit}|{changed}")
        else:
            unit = home / "Library/LaunchAgents/com.mekugi.connector.plist"
            definition = plistlib.dumps({
                "Label": "com.mekugi.connector",
                "ProgramArguments": [executable, *args],
                "WorkingDirectory": str(home),
                "EnvironmentVariables": {"PATH": service_path},
                "Umask": 0o077,
                "RunAtLoad": True,
                "KeepAlive": True,
                "ThrottleInterval": 10,
                "StandardOutPath": str(token_file.parent / "launchd.out"),
                "StandardErrorPath": str(token_file.parent / "launchd.err"),
            })
            changed = write_if_changed(unit, definition, 0o600)
            print(f"enable|com.mekugi.connector|{unit}|{changed}")

web_enabled = cfg.get("MEKUGI_WEB_ENABLE", "") in ("1", "true", "yes") or (
    bool(cfg.get("MEKUGI_WEB_HOST")) and cfg.get("MEKUGI_WEB_HOST") == short_host
)
if web_enabled:
    web_listen = cfg.get("MEKUGI_WEB_LISTEN", "0.0.0.0:7777")
    web_args = ["web", "--listen", web_listen]
    if platform == "Linux":
        unit = Path(os.environ.get("XDG_CONFIG_HOME") or str(home / ".config")) / "systemd/user/mekugi-web.service"
        exec_cmd = " ".join(shlex.quote(part) for part in [executable, *web_args])
        definition = f"""[Unit]
Description=Mekugi web UI host
After=network-online.target

[Service]
WorkingDirectory=%h
Environment=PATH={service_path}
ExecStart={exec_cmd}
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=default.target
""".encode()
        changed = write_if_changed(unit, definition, 0o644)
        print(f"enable|mekugi-web.service|{unit}|{changed}")
    else:
        state_dir = home / ".local/state/mekugi-web"
        state_dir.mkdir(parents=True, exist_ok=True)
        unit = home / "Library/LaunchAgents/com.mekugi.web.plist"
        definition = plistlib.dumps({
            "Label": "com.mekugi.web",
            "ProgramArguments": [executable, *web_args],
            "WorkingDirectory": str(home),
            "EnvironmentVariables": {"PATH": service_path},
            "RunAtLoad": True,
            "KeepAlive": True,
            "ThrottleInterval": 10,
            "StandardOutPath": str(state_dir / "launchd.out"),
            "StandardErrorPath": str(state_dir / "launchd.err"),
        })
        changed = write_if_changed(unit, definition, 0o600)
        print(f"enable|com.mekugi.web|{unit}|{changed}")
PY
)" || return

  [ -n "$records" ] || return 0
  if [ "$OS" = Darwin ]; then
    domain="gui/$(id -u)"
  fi
  while IFS='|' read -r action unit_name unit_path changed; do
    [ -n "$action" ] || continue
    if [ "$OS" = Linux ]; then
      if [ "$systemd_reloaded" -eq 0 ]; then
        systemctl --user daemon-reload || return
        systemd_reloaded=1
      fi
      if [ "$changed" = yes ] && systemctl --user is-active --quiet "$unit_name"; then
        systemctl --user restart "$unit_name" || return
      fi
      systemctl --user enable --now "$unit_name" || return
    else
      if launchctl print "$domain/$unit_name" >/dev/null 2>&1; then
        [ "$changed" = yes ] || continue
        launchctl bootout "$domain/$unit_name" || return
        local wait_i=0
        while launchctl print "$domain/$unit_name" >/dev/null 2>&1 && [ "$wait_i" -lt 15 ]; do
          sleep 0.2
          wait_i=$((wait_i + 1))
        done
      fi
      launchctl bootstrap "$domain" "$unit_path" || return
    fi
  done <<<"$records"
}

# ---------------------------------------------------------------------------
# Verification
# ---------------------------------------------------------------------------

check_cmds() {
  local missing=0 cmd
  for cmd in "$@"; do
    if have "$cmd"; then
      log "  ok  $cmd ($(command -v "$cmd"))"
    else
      log "  MISS $cmd"
      missing=1
    fi
  done
  return "$missing"
}

verify_aligned_brew() {
  local tool name align version_command pkg prefix ver lock_ver
  while IFS='|' read -r tool name align version_command pkg; do
    [ "$align" = 1 ] || continue
    setup_config native-enabled "$name" || continue
    prefix="$(setup_config native-prefix "$name")" || return 1
    prefix="$(brew --prefix "$prefix" 2>/dev/null || true)"
    if [ -z "$prefix" ] || [ ! -x "$prefix/bin/$version_command" ]; then
      log "  MISS $version_command (brew $pkg)"
      return 1
    fi
    ver="$("$prefix/bin/$version_command" --version 2>/dev/null || true)"
    case "$ver" in "fish, version "*) ver="${ver#fish, version }" ;; esac
    lock_ver="$(locked_tool_version "${MISE_CONFIG%/*}/mise.lock" "$tool")" || return 1
    if [ "$ver" != "$lock_ver" ]; then
      log "  MISS $name version brew=$ver lock=$lock_ver"
      return 1
    fi
    log "  ok  $version_command ($prefix/bin/$version_command) $ver"
  done < <(setup_config mise-native)
}

verify_setup() {
  local required_failed=0 tool cmd path records name label
  info "native commands"
  records="$(setup_config native-required)" || return 1
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    if have_logical "$name"; then log "  ok  $name"; else log "  MISS $name"; required_failed=1; fi
  done <<<"$records"
  if [ "$PM" = pacman ] && ! check_cmds yay; then
    required_failed=1
  fi
  info "mise-managed commands"
  while IFS='|' read -r tool cmd; do
    if setup_config mise-wrapped "$tool"; then
      if [ "$(command -v "$cmd")" != "$LOCAL_BIN/$cmd" ] || ! "$cmd" --version; then
        log "  MISS $cmd (wrapper)"
        required_failed=1
      fi
      continue
    fi
    mise_tool_applies "$tool" || continue
    path="$(mise_tool_path "$tool" "$cmd" 2>/dev/null || true)"
    if mise_tool_usable "$tool" "$path"; then
      log "  ok  $cmd ($path)"
    else
      log "  MISS $cmd ($tool)"
      required_failed=1
    fi
  done < <(mise_tool_records)
  if [ "$OS" = Darwin ] && [ "$PM" = brew ]; then
    local align_any=0 align_name align_flag _
    while IFS='|' read -r _ align_name align_flag _ _; do
      [ "$align_flag" = 1 ] || continue
      setup_config native-enabled "$align_name" || continue
      align_any=1
      break
    done < <(setup_config mise-native)
    if [ "$align_any" -eq 1 ]; then
      info "Homebrew version alignment"
      load_brew_prefix_env
      if ! verify_aligned_brew; then required_failed=1; fi
    fi
  fi
  info "additional commands"
  records="$(setup_config vendors)" || return 1
  while IFS='|' read -r name label; do
    [ -n "$name" ] || continue
    path="${HOME}/$(setup_config vendor-field "$name" path)"
    if [ -x "$path" ]; then log "  ok  $label ($path)"; else log "  MISS $label ($path)"; required_failed=1; fi
  done <<<"$records"
  if [ "$required_failed" -ne 0 ]; then
    die "required tools are missing; re-run setup.sh"
  fi
}

usage() {
  cat <<'EOF'
Usage: setup.sh [--tools=SPEC] [--upgrade [TOOL...]] [--config PATH] [--check-config]

On macOS, declared Linux-only tools run through the configured engine.
Run bash setup.sh --upgrade for full upgrades.
Homebrew confirmation is disabled. Setup installs a root-owned sudo helper;
its first installation or update may require authentication, then reruns reuse it.

Package choices and vendor installers live in setup.json beside this script.
Mise declarations also live in setup.json; .config/mise/config.toml is generated.
--tools selects a comma-separated list of profiles or tool groups (default: full).
  Built-in profiles:
    full   - everything declared in setup.json
    dev    - interactive workstation (core, shell, clipboard, agents, lint, dev-tui, build/c/go/rust/lean/js/python, browser)
    agent  - headless agent sandbox (core, agent-core, lint; combine with langs e.g. --tools=agent,rust)
    agents - agent-core + agent-clis
    core   - minimal non-interactive base (git, curl, bash, search, JSON/YAML, rtk)
  Groups (e.g. --tools=agent,rust or --tools=go,rust) always include core; repeat --tools or separate with commas.
  On Linux, add chromium or webkit to install the respective runtime libraries.
  SETUP_TOOLS is the environment equivalent.
--config selects another JSON file; SETUP_CONFIG is the environment equivalent.
--check-config validates JSON and --tools only, without downloads, installs, or checkout changes.
Removing an entry stops managing it; it does not uninstall existing software.

Install missing native and locked cross-platform tools, then check the
agentic-dotfiles repository out into $HOME
unless the home repository already has a commit at HEAD. Existing dotfiles
checkouts enable pull hooks when no Git hooks path is configured.

Without --upgrade, added or changed declarations refresh their lock entries;
unchanged tools retain their locked versions without a full remote refresh.
Existing legacy installations remain in place. --upgrade advances the
tracked multi-platform mise lock, installs it, and upgrades installed native
packages declared in setup.json (including optional packages). Package managers
may also update required dependencies.
--upgrade TOOL... re-resolves only the named mise tools (identifier or command
name, such as git-agent) and installs the lock after a completed setup. It skips
native packages, vendors, checkout, helper compilation, and verification.
Setup retires old clipboard push services and backs up their remaining files.
A mise tool may declare a native package for the operating systems outside its
os list. When that declaration aligns a Homebrew formula, the formula stays on
the locked mise version.
EOF
}

append_tools_spec() {
  local spec="$1"
  [ -n "$spec" ] || die "--tools needs a non-empty profile or group list"
  if [ "$SETUP_TOOLS_EXPLICIT" -eq 0 ]; then
    SETUP_TOOLS="$spec"
    SETUP_TOOLS_EXPLICIT=1
  else
    SETUP_TOOLS="${SETUP_TOOLS},${spec}"
  fi
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

main() {
  local check_config=0 explicit_config="${SETUP_CONFIG_EXPLICIT:-0}" sbx_path skills_mgr_path pw_path patchwright_path cloak_path cloak_root xerj_path
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -h|--help)
        usage
        return 0
        ;;
      --tools=*)
        append_tools_spec "${1#--tools=}"
        ;;
      --tools)
        [ "$#" -ge 2 ] || die "--tools needs a value"
        append_tools_spec "$2"
        shift
        ;;
      --upgrade)
        UPGRADE=1
        while [ "$#" -gt 1 ] && [ "${2#-}" = "$2" ]; do
          UPGRADE_NAMES+=("$2")
          shift
        done
        ;;
      --config)
        [ "$#" -ge 2 ] || die "--config needs a path"
        SETUP_CONFIG="$2"
        explicit_config=1
        shift
        ;;
      --check-config)
        check_config=1
        ;;
      *)
        die "unknown argument: $1"
        ;;
    esac
    shift
  done
  case "$SETUP_CONFIG" in /*) ;; *) SETUP_CONFIG="$PWD/$SETUP_CONFIG" ;; esac
  # Named tools narrow --upgrade to their mise locks; native packages stay put.
  [ "${#UPGRADE_NAMES[@]}" -eq 0 ] || UPGRADE=0
  if [ "$check_config" -eq 1 ]; then
    setup_config validate
    info "setup config is valid: $SETUP_CONFIG"
    return 0
  fi
  if [ "$explicit_config" -eq 1 ] && [ ! -f "$SETUP_CONFIG" ]; then
    die "setup config is missing: $SETUP_CONFIG"
  fi
  if [ -f "$SETUP_CONFIG" ] && { have python3 || have python; }; then
    setup_config validate
  fi

  mkdir -p "$LOCAL_BIN" "$BACKUP_ROOT"
  cd "$HOME"

  STEP="detect package manager"
  detect_pm
  info "using $PM on $OS/$GOARCH"
  if [ "$UPGRADE" -eq 1 ] && [ "$PM" = pacman ] && [ "$(id -u)" -eq 0 ]; then
    die "run setup --upgrade as a regular user on Arch; yay uses sudo when required"
  fi

  STEP="ensure brew"
  if [ "$PM" = brew ]; then ensure_brew; fi

  if [ "${#UPGRADE_NAMES[@]}" -eq 0 ]; then
    STEP="ensure sudo"
    ensure_sudo

    STEP="ensure yay"
    ensure_yay
  fi

  STEP="load setup config"
  # The parser is a bootstrap dependency, not a configurable managed package.
  if ! have python3 && ! have python; then
    refresh_pm
    if [ "$PM" = apt ]; then pm_install_batch python3; else pm_install_batch python; fi
  fi
  # Use one validated snapshot throughout the run, including across checkout.
  SETUP_RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/setup-config.XXXXXX")"
  trap 'rm -rf "$SETUP_RUN_DIR"' EXIT
  if [ -f "$SETUP_CONFIG" ]; then
    cp "$SETUP_CONFIG" "$SETUP_RUN_DIR/setup.json"
  else
    have curl || pm_install_batch curl
    curl -fsSL "https://raw.githubusercontent.com/${REPO_SLUG}/main/setup.json" -o "$SETUP_RUN_DIR/setup.json"
  fi
  SETUP_CONFIG="$SETUP_RUN_DIR/setup.json"
  prepare_setup_config_cache "$SETUP_RUN_DIR/cache"

  if [ "${#UPGRADE_NAMES[@]}" -gt 0 ]; then
    upgrade_named_tools
    return
  fi

  # Bring Arch's system and repository databases forward together before installs.
  if [ "$PM" = pacman ] && [ "$UPGRADE" -eq 1 ]; then
    STEP="upgrade Arch system"
    refresh_pm
  fi

  STEP="install packages"
  install_configured_packages
  have git || die "git is required"
  have curl || die "curl is required"
  load_brew_prefix_env

  STEP="setup home git repository"
  setup_home_repo
  # Git restores the executable bit only. Restrict the private checkout's key.
  if [ -f "$HOME/.cloakbrowser/license.key" ]; then
    chmod 600 "$HOME/.cloakbrowser/license.key" || die "cannot restrict CloakBrowser license permissions"
  fi

  local has_mise_tools=0
  if any_selected_mise_tools; then
    has_mise_tools=1
  fi

  if [ "$has_mise_tools" -eq 1 ]; then
    STEP="ensure TOML parser"
    ensure_toml_parser

    STEP="validate mise inventory"
    setup_config mise-records >/dev/null

    STEP="install mise"
    install_mise

    STEP="sync mise configuration and lock"
    sync_mise_config
  else
    info "no mise tools selected; skipping mise setup"
  fi

  STEP="upgrade setup-owned native packages"
  if [ "$PM" = pacman ]; then
    (refresh_pm() { :; }; upgrade_configured_packages)
  else
    upgrade_configured_packages
  fi

  if [ "$has_mise_tools" -eq 1 ]; then
    STEP="install cross-platform tools"
    if [ "$UPGRADE" -eq 1 ] || [ "${MISE_ALIGNED_CHANGED:-0}" -eq 1 ]; then
      upgrade_mise_tools
    else
      install_locked_mise_tools
    fi
  fi

  STEP="install Linux command wrappers"
  install_linux_wrappers

  STEP="install additional tools"
  run_additional_installs

  STEP="refresh Homebrew command paths"
  load_brew_prefix_env

  if [ "$UPGRADE" -eq 1 ] && setup_config native-enabled rustup && have rustup; then
    STEP="upgrade Rust toolchains"
    info "upgrading Rust toolchains via rustup"
    rustup update
  fi

  STEP="compile user-owned helpers and hooks"
  if [ -x "${LOCAL_BIN}/compile-agent-tools" ]; then
    if setup_config native-enabled bun && mise_tool_applies npm:scriptc; then
      SETUP_CONFIG="$SETUP_CONFIG" UPGRADE="$UPGRADE" "${LOCAL_BIN}/compile-agent-tools"
    else
      info "skipping helper compilation (bun or scriptc not selected)"
    fi
  fi

  if [ "$OS" = Linux ] && [ -x "${LOCAL_BIN}/cargo-cas-restore" ] &&
    [ -f "$HOME/.config/systemd/user/cargo-cas-gc.timer" ] && have systemctl; then
    STEP="schedule Rust cache garbage collection"
    systemctl --user daemon-reload && systemctl --user enable --now cargo-cas-gc.timer ||
      warn "could not enable cargo-cas-gc.timer in the user session"
  fi

  # A partial install can reuse a compiled rewriter from an earlier run.
  # Register its clean filter before expanding any tracked paths.
  STEP="apply git filters"
  if setup_config native-enabled bun || { [ -x "${LOCAL_BIN}/rewrite-home-paths" ] && have bun; }; then
    apply_git_home_filters

    STEP="resolve home paths in configuration"
    if mise_tool_applies npm:scriptc || [ -x "${LOCAL_BIN}/rewrite-home-paths" ]; then
      rewrite_home_paths
    else
      info "skipping home-path rewriting (rewrite-home-paths not available)"
    fi
  else
    info "skipping git home filters and path rewriting (Bun unavailable or not selected)"
  fi

  STEP="set login shell"
  if setup_config native-enabled fish; then
    ensure_fish_login_shell
  else
    info "skipping login shell setup (fish not selected)"
  fi

  STEP="configure image paste"
  configure_image_paste

  STEP="configure macOS agent tuning"
  configure_macos_agent_tuning

  STEP="configure Docker Sandboxes cloud SSH"
  if mise_tool_applies github:docker/sbx-releases; then
    info "$STEP"
    if ! sbx_path="$(mise_tool_path github:docker/sbx-releases sbx)" ||
       ! "$sbx_path" --cloud setup ssh </dev/null; then
      warn "Docker Sandboxes cloud SSH setup failed; retry with sbx --cloud setup ssh"
    fi
  fi

  STEP="sync managed skills"
  if mise_tool_applies github:yusing/skills-mgr; then
    info "$STEP"
    if ! skills_mgr_path="$(mise_tool_path github:yusing/skills-mgr skills-mgr)" ||
       ! "$skills_mgr_path" sync </dev/null; then
      warn "managed skill sync failed; retry with skills-mgr sync"
    fi
  fi

  STEP="install Playwright Chromium browser"
  if mise_tool_applies npm:@playwright/cli; then
    info "$STEP"
    if ! pw_path="$(mise_tool_path npm:@playwright/cli playwright-cli)" ||
       ! "$pw_path" install-browser chromium </dev/null; then
      warn "Playwright Chromium install failed; retry with playwright-cli install-browser chromium"
    fi
  fi

  STEP="install Patchwright Chromium browser"
  if mise_tool_applies npm:patchwright; then
    info "$STEP"
    if ! patchwright_path="$(mise_tool_path npm:patchwright patchwright)" ||
       ! "$patchwright_path" install chromium </dev/null; then
      warn "Patchwright Chromium install failed; retry with patchwright install chromium"
    fi
  fi

  STEP="install CloakBrowser Chromium browser"
  if mise_tool_applies npm:cloakbrowser; then
    info "$STEP"
    # Bun skips optional peers. Install the default driver beside the wrapper.
    if ! cloak_path="$(mise_tool_path npm:cloakbrowser cloakbrowser)" ||
       ! cloak_root="$(mise_cmd where npm:cloakbrowser)" ||
       ! (cd "$cloak_root" && bun add --ignore-scripts playwright-core@1.65.2); then
      warn "CloakBrowser driver installation failed; rerun setup.sh"
    elif ! "$cloak_path" install </dev/null; then
      warn "CloakBrowser Chromium install failed; check cloakbrowser login and retry cloakbrowser install"
    fi
  fi

  STEP="configure XERJ service"
  if mise_tool_applies github:xerj-org/xerj; then
    info "$STEP"
    if ! xerj_path="$(mise_tool_path github:xerj-org/xerj xerj)" ||
       { ! "$xerj_path" service status >/dev/null 2>&1 &&
         ! "$xerj_path" service install --insecure --data-dir "${HOME}/.local/share/xerj/data" </dev/null; }; then
      warn "XERJ service setup failed; start manually with xerj --detach --insecure --data-dir ~/.local/share/xerj/data"
    elif ! configure_xerj_mcp; then
      warn "could not start the read-only XERJ MCP user service"
    else
      configure_xerj_clients
    fi
  fi

  STEP="configure Mekugi services"
  if [ -x "$LOCAL_BIN/mekugi" ] && { [ -f "$HOME/.config/mekugi/connector.env" ] || [ -f "$HOME/.config/mekugi/connector.local.env" ]; }; then
    info "$STEP"
    if ! configure_mekugi_services; then
      warn "could not start the Mekugi user services"
    fi
  fi

  STEP="verify"
  hash -r 2>/dev/null || true
  verify_setup

  if [ "$has_mise_tools" -eq 1 ] && setup_config tools-is-full; then
    info "cross-platform tool versions"
    mise_cmd ls --global
  fi

  info "setup complete"
  log "open a new shell session to activate the mise-managed tools"
}

main "$@"
