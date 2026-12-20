#!/usr/bin/env sh
# Move the focused window one step in the given direction.
#
# An in-space move is preferred: --warp re-inserts the window in front of the
# neighbour rather than trading places with it, so A|B with B focused becomes
# B|A, and a neighbouring container is split instead of swapped wholesale.
#
# --warp exits non-zero when the window is already at the edge of the space, and
# also for a floating window, which sits outside the tree. Either way, fall back
# to sending the window to the display in that direction and following it.
#
# When cursor-bridge is running, horizontal display hops follow its configured
# physical left-to-right order rather than macOS's logical display arrangement.

set -u
dir=$1

yabai -m window --warp "$dir" 2>/dev/null && exit 0

resolve_physical_display() {
	plist=${CURSOR_BRIDGE_PLIST:-"$HOME/Library/LaunchAgents/com.local.cursor-bridge.plist"}
	[ -r "$plist" ] || return 2
	if [ -z "${CURSOR_BRIDGE_PLIST:-}" ] && ! pgrep -x cursor-bridge >/dev/null 2>&1; then
		return 2
	fi

	python3 - "$dir" "$plist" <<'EOF'
import json
import os
import plistlib
import re
import subprocess
import sys

direction, plist_path = sys.argv[1], sys.argv[2]

try:
    with open(plist_path, "rb") as fh:
        plist = plistlib.load(fh)
except Exception:
    sys.exit(2)

args = plist.get("ProgramArguments") or []
if not args or not os.access(args[0], os.X_OK):
    sys.exit(2)

def flag_value(flag):
    try:
        idx = args.index(flag)
    except ValueError:
        return None
    return args[idx + 1] if idx + 1 < len(args) else None

left = flag_value("--physical-left")
middle = flag_value("--physical-middle")
right = flag_value("--physical-right")
if not left or not right:
    sys.exit(2)
selectors = [left, middle, right] if middle else [left, right]

try:
    bridge_out = subprocess.check_output([args[0], "--list"], text=True, stderr=subprocess.DEVNULL)
    yabai_out = subprocess.check_output(["yabai", "-m", "query", "--displays"], text=True, stderr=subprocess.DEVNULL)
except Exception:
    sys.exit(2)

bridge_displays = []
for line in bridge_out.splitlines():
    match = re.match(r"^(.*?)\tid=(\d+)\t", line)
    if match:
        bridge_displays.append((match.group(1), int(match.group(2))))

physical_ids = []
for selector in selectors:
    needle = selector.casefold()
    matches = [disp_id for name, disp_id in bridge_displays if needle in name.casefold()]
    if len(matches) != 1:
        sys.exit(2)
    physical_ids.append(matches[0])

yabai_displays = json.loads(yabai_out)
id_to_index = {d["id"]: d["index"] for d in yabai_displays if "id" in d and "index" in d}
focused = next((d for d in yabai_displays if d.get("has-focus")), None)
if not focused or focused.get("id") not in physical_ids:
    sys.exit(2)

pos = physical_ids.index(focused["id"])
target_pos = pos - 1 if direction == "west" else pos + 1
if target_pos < 0 or target_pos >= len(physical_ids):
    sys.exit(3)

target_index = id_to_index.get(physical_ids[target_pos])
if target_index is None:
    sys.exit(2)

print(target_index)
EOF
}

if [ "$dir" = "west" ] || [ "$dir" = "east" ]; then
	target=$(resolve_physical_display)
	status=$?
	if [ "$status" -eq 0 ] && [ -n "$target" ]; then
		yabai -m window --display "$target" 2>/dev/null && exec yabai -m display --focus "$target"
		exit $?
	elif [ "$status" -eq 3 ]; then
		exit 0
	fi
fi

yabai -m window --display "$dir" 2>/dev/null && exec yabai -m display --focus "$dir"
