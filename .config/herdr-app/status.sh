#!/bin/sh
# Tab-bar modules matching tmux status-right: application, AI usage, cpu, gpu, ram, disk, net.
# version: 1.2.0
# AI usage modules print remaining capacity as plain text. Herdr tab-bar commands
# drop ESC and keep the CSI body, which hides the whole status area once it is too wide.
set -u

LC_ALL=C
export LC_ALL

state_dir=${HERDR_STATUS_STATE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/herdr-status}
proc_stat=${HERDR_STATUS_PROC_STAT:-/proc/stat}
proc_meminfo=${HERDR_STATUS_PROC_MEMINFO:-/proc/meminfo}
proc_net_dev=${HERDR_STATUS_PROC_NET_DEV:-/proc/net/dev}
proc_route=${HERDR_STATUS_PROC_ROUTE:-/proc/net/route}
sys_hwmon=${HERDR_STATUS_SYS_HWMON:-/sys/class/hwmon}
sys_thermal=${HERDR_STATUS_SYS_THERMAL:-/sys/class/thermal}
sys_drm=${HERDR_STATUS_SYS_DRM:-/sys/class/drm}
nvidia_smi_bin=${HERDR_STATUS_NVIDIA_SMI:-nvidia-smi}

os_name() {
	if [ -n "${HERDR_STATUS_UNAME:-}" ]; then
		printf '%s\n' "$HERDR_STATUS_UNAME"
		return
	fi
	uname -s
}

now_epoch() {
	if [ -n "${HERDR_STATUS_NOW:-}" ]; then
		printf '%s\n' "$HERDR_STATUS_NOW"
		return
	fi
	date +%s
}

now_ms() {
	if [ -n "${HERDR_STATUS_NOW_MS:-}" ]; then
		printf '%s\n' "$HERDR_STATUS_NOW_MS"
		return
	fi
	if [ -n "${HERDR_STATUS_NOW:-}" ]; then
		printf '%s000\n' "$HERDR_STATUS_NOW"
		return
	fi
	ms=$(date +%s%3N 2>/dev/null)
	case "$ms" in
	*[!0-9]* | '')
		printf '%s000\n' "$(date +%s)"
		;;
	*)
		printf '%s\n' "$ms"
		;;
	esac
}

ensure_state_dir() {
	mkdir -p "$state_dir"
	chmod 0700 "$state_dir" 2>/dev/null || true
}

print_speed() {
	awk -v bytes="$1" 'BEGIN {
		if (bytes < 0) bytes = 0
		kb = int(bytes / 1024)
		mb = int(bytes / 1048576)
		if (mb != 0) printf "%s MB/s", mb
		else if (kb != 0) printf "%s KB/s", kb
		else printf "%s B/s", int(bytes)
	}'
}

read_state() {
	# key -> prints stored line or nothing
	if [ -f "$state_dir/$1" ]; then
		cat "$state_dir/$1"
	fi
}

write_state() {
	printf '%s\n' "$2" >"$state_dir/$1"
}

linux_cpu_times() {
	awk '
		$1 == "cpu" {
			idle = $5 + $6
			total = $2 + $3 + $4 + idle + $7 + $8 + $9
			print total, idle
			exit
		}
	' "$proc_stat"
}

darwin_cpu_percent() {
	ncpu=$(sysctl -n hw.ncpu 2>/dev/null) || return 1
	ps -A -o %cpu= | awk -v ncpu="$ncpu" '
		{ s += $1 }
		END {
			if (ncpu <= 0) exit 1
			printf "%.0f%%\n", s / ncpu
		}
	'
}

mod_cpu() {
	os=$(os_name)
	case "$os" in
	Linux)
		[ -r "$proc_stat" ] || return 0
		ensure_state_dir
		times=$(linux_cpu_times) || return 0
		now=$(now_epoch)
		prev=$(read_state cpu)
		write_state cpu "$now $times"
		if [ -z "$prev" ]; then
			return 0
		fi
		printf '%s %s\n' "$prev" "$times" | awk '
			{
				pt = $2; pi = $3; t = $4; i = $5
				dt = t - pt
				di = i - pi
				if (dt <= 0 || di < 0 || di > dt) exit 1
				printf "%.0f%%\n", 100 * (dt - di) / dt
			}
		' || return 0
		;;
	Darwin)
		darwin_cpu_percent || return 0
		;;
	*)
		return 0
		;;
	esac
}

linux_ram_percent() {
	awk '
		$1 == "MemTotal:" { total = $2 }
		$1 == "MemAvailable:" { avail = $2 }
		END {
			if (total <= 0) exit 1
			printf "%.0f%%\n", 100 * (total - avail) / total
		}
	' "$proc_meminfo"
}

darwin_ram_percent() {
	pagesize_bytes=${HERDR_STATUS_PAGESIZE:-}
	if [ -z "$pagesize_bytes" ]; then
		pagesize_bytes=$(pagesize 2>/dev/null) || return 1
	fi
	if [ -n "${HERDR_STATUS_VM_STAT:-}" ]; then
		stats=$(cat "$HERDR_STATUS_VM_STAT")
	else
		stats=$(vm_stat)
	fi
	printf '%s\n' "$stats" | awk -v pagesize="$pagesize_bytes" '
		/Pages free:/ { free = $NF + 0 }
		/Pages active:/ { active = $NF + 0 }
		/Pages inactive:/ { inactive = $NF + 0 }
		/Pages speculative:/ { spec = $NF + 0 }
		/Pages wired down:/ { wired = $NF + 0 }
		/Pages occupied by compressor:/ { compressor = $NF + 0 }
		/Pages purgeable:/ { purgeable = $NF + 0 }
		/File-backed pages:/ { file = $NF + 0 }
		END {
			used_and_cached = (active + inactive + spec + wired + compressor) * pagesize
			cached = (purgeable + file) * pagesize
			free_b = free * pagesize
			used = used_and_cached - cached
			total = used_and_cached + free_b
			if (total <= 0) exit 1
			printf "%.0f%%\n", 100 * used / total
		}
	'
}

mod_ram() {
	os=$(os_name)
	case "$os" in
	Linux)
		[ -r "$proc_meminfo" ] || return 0
		linux_ram_percent || return 0
		;;
	Darwin)
		darwin_ram_percent || return 0
		;;
	*)
		return 0
		;;
	esac
}

linux_default_iface() {
	if [ -n "${HERDR_STATUS_IFACE:-}" ]; then
		printf '%s\n' "$HERDR_STATUS_IFACE"
		return
	fi
	[ -r "$proc_route" ] || return 1
	awk '$2 == "00000000" { print $1; exit }' "$proc_route"
}

darwin_default_iface() {
	if [ -n "${HERDR_STATUS_IFACE:-}" ]; then
		printf '%s\n' "$HERDR_STATUS_IFACE"
		return
	fi
	route -n get default 2>/dev/null | awk '/interface:/ { print $2; exit }'
}

linux_iface_bytes() {
	iface=$1
	awk -v iface="$iface" '
		$1 == iface ":" {
			print $2, $10
			exit
		}
	' "$proc_net_dev"
}

darwin_iface_bytes() {
	iface=$1
	netstat -ibn -I "$iface" 2>/dev/null | awk -v iface="$iface" '
		$1 == iface { print $7, $10; exit }
	'
}

mod_net() {
	os=$(os_name)
	case "$os" in
	Linux)
		iface=$(linux_default_iface) || return 0
		[ -n "$iface" ] && [ -r "$proc_net_dev" ] || return 0
		bytes=$(linux_iface_bytes "$iface") || return 0
		;;
	Darwin)
		iface=$(darwin_default_iface) || return 0
		[ -n "$iface" ] || return 0
		bytes=$(darwin_iface_bytes "$iface") || return 0
		;;
	*)
		return 0
		;;
	esac
	[ -n "$bytes" ] || return 0
	ensure_state_dir
	now=$(now_epoch)
	prev=$(read_state net)
	write_state net "$now $bytes"
	if [ -z "$prev" ]; then
		return 0
	fi
	rates=$(printf '%s %s %s\n' "$prev" "$now" "$bytes" | awk '
		{
			pt = $1; prx = $2; ptx = $3
			t = $4; rx = $5; tx = $6
			dt = t - pt
			if (dt <= 0 || rx < prx || tx < ptx) exit 1
			printf "%.0f %.0f\n", (rx - prx) / dt, (tx - ptx) / dt
		}
	') || return 0
	[ -n "$rates" ] || return 0
	rx_rate=${rates%% *}
	tx_rate=${rates#* }
	rx_h=$(print_speed "$rx_rate")
	tx_h=$(print_speed "$tx_rate")
	printf '󰤨 ↓%s ↑%s\n' "$rx_h" "$tx_h"
}

extract_argv0() {
	python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(0)
info = (data.get("result") or {}).get("process_info") or {}
procs = info.get("foreground_processes") or []
if not procs:
    sys.exit(0)
proc = procs[0] or {}
name = proc.get("argv0") or proc.get("name") or ""
print(name)
'
}

mod_application() {
	herdr_bin=${HERDR_BIN_PATH:-herdr}
	if [ -n "${HERDR_ACTIVE_PANE_ID:-}" ]; then
		out=$("$herdr_bin" pane process-info --pane "$HERDR_ACTIVE_PANE_ID" 2>/dev/null) || return 0
	else
		out=$("$herdr_bin" pane process-info --current 2>/dev/null) || return 0
	fi
	command -v python3 >/dev/null 2>&1 || return 0
	name=$(printf '%s\n' "$out" | extract_argv0) || return 0
	name=${name##*/}
	[ -n "$name" ] || return 0
	printf ' %s\n' "$name"
}

mod_ai_usage() {
	"$HOME/.local/bin/herdr-ai-usage" "$1" 2>/dev/null || true
}

format_millideg() {
	awk -v v="$1" 'BEGIN {
		if (v !~ /^[0-9]+$/) exit 1
		n = v + 0
		if (n <= 0 || n > 150000) exit 1
		printf "%.0f°C\n", n / 1000
	}'
}

read_hwmon_temp() {
	dir=$1
	preferred=$2
	fallback_any=$3
	best_val=''
	for inp in "$dir"/temp*_input; do
		[ -r "$inp" ] || continue
		lbl_file=${inp%_input}_label
		lbl=''
		[ -r "$lbl_file" ] && lbl=$(cat "$lbl_file" 2>/dev/null || true)
		case "$lbl" in
		'Package id'* | Tctl | Tdie | 'SoC Temperature'* | 'Physical id 0' | CPU | 'CPU Temperature' | CPUTIN)
			val=$(cat "$inp" 2>/dev/null || true)
			if out=$(format_millideg "$val"); then
				printf '%s\n' "$out"
				return 0
			fi
			;;
		esac
		if [ "$preferred" = 1 ] && [ -z "$best_val" ]; then
			val=$(cat "$inp" 2>/dev/null || true)
			if out=$(format_millideg "$val"); then
				best_val=$out
			fi
		fi
	done
	if [ -n "$best_val" ]; then
		printf '%s\n' "$best_val"
		return 0
	fi
	if [ "$fallback_any" = 1 ] && [ -r "$dir/temp1_input" ]; then
		val=$(cat "$dir/temp1_input" 2>/dev/null || true)
		format_millideg "$val" && return 0
	fi
	return 1
}

linux_cpu_temp() {
	if [ -d "$sys_hwmon" ]; then
		for tier in 1 2; do
			for h in "$sys_hwmon"/hwmon*; do
				[ -d "$h" ] && [ -r "$h/name" ] || continue
				hname=$(cat "$h/name" 2>/dev/null || true)
				if [ "$tier" = 1 ]; then
					case "$hname" in
					coretemp | k10temp | zenpower | fam15h_power | cpu_thermal | soc_thermal)
						read_hwmon_temp "$h" 1 1 && return 0
						;;
					esac
				else
					case "$hname" in
					thinkpad | dell_smm | asus-ec-sensors | nct* | it87*)
						read_hwmon_temp "$h" 0 0 && return 0
						;;
					acpitz)
						read_hwmon_temp "$h" 0 1 && return 0
						;;
					esac
				fi
			done
		done
	fi
	if [ -d "$sys_thermal" ]; then
		for want in x86_pkg_temp TCPU TCPU_PCI cpu-thermal cpu_thermal soc-thermal acpitz; do
			for z in "$sys_thermal"/thermal_zone*; do
				[ -d "$z" ] && [ -r "$z/type" ] && [ -r "$z/temp" ] || continue
				ztype=$(cat "$z/type" 2>/dev/null || true)
				if [ "$ztype" = "$want" ]; then
					val=$(cat "$z/temp" 2>/dev/null || true)
					format_millideg "$val" && return 0
				fi
			done
		done
	fi
	return 1
}

darwin_temps_cache=''
darwin_temps_loaded=0

load_darwin_temps() {
	[ "$darwin_temps_loaded" = 1 ] && return 0
	darwin_temps_loaded=1
	if [ -n "${HERDR_STATUS_DARWIN_TEMPS:-}" ]; then
		darwin_temps_cache=$HERDR_STATUS_DARWIN_TEMPS
		return 0
	fi
	command -v python3 >/dev/null 2>&1 || return 0
	darwin_temps_cache=$(python3 -c '
import ctypes, sys
try:
    cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    io = ctypes.CDLL("/System/Library/Frameworks/IOKit.framework/IOKit")
except OSError:
    sys.exit(0)
vp, cl, ci32, cu32, ci64, cd, cb = ctypes.c_void_p, ctypes.c_long, ctypes.c_int32, ctypes.c_uint32, ctypes.c_int64, ctypes.c_double, ctypes.c_bool
cf.CFStringCreateWithCString.argtypes = [vp, ctypes.c_char_p, cu32]
cf.CFStringCreateWithCString.restype = vp
cf.CFNumberCreate.argtypes = [vp, cl, vp]
cf.CFNumberCreate.restype = vp
cf.CFDictionaryCreate.argtypes = [vp, ctypes.POINTER(vp), ctypes.POINTER(vp), cl, vp, vp]
cf.CFDictionaryCreate.restype = vp
cf.CFArrayGetCount.argtypes = [vp]
cf.CFArrayGetCount.restype = cl
cf.CFArrayGetValueAtIndex.argtypes = [vp, cl]
cf.CFArrayGetValueAtIndex.restype = vp
cf.CFStringGetCString.argtypes = [vp, ctypes.c_char_p, cl, cu32]
cf.CFStringGetCString.restype = cb
cf.CFRelease.argtypes = [vp]
io.IOHIDEventSystemClientCreate.argtypes = [vp]
io.IOHIDEventSystemClientCreate.restype = vp
io.IOHIDEventSystemClientSetMatching.argtypes = [vp, vp]
io.IOHIDEventSystemClientCopyServices.argtypes = [vp]
io.IOHIDEventSystemClientCopyServices.restype = vp
io.IOHIDServiceClientCopyProperty.argtypes = [vp, vp]
io.IOHIDServiceClientCopyProperty.restype = vp
io.IOHIDServiceClientCopyEvent.argtypes = [vp, ci64, ci32, ci64]
io.IOHIDServiceClientCopyEvent.restype = vp
io.IOHIDEventGetFloatValue.argtypes = [vp, ci32]
io.IOHIDEventGetFloatValue.restype = cd

kUTF8 = 0x08000100
kSInt32 = 3
kTemp = 15
k1 = cf.CFStringCreateWithCString(None, b"PrimaryUsagePage", kUTF8)
k2 = cf.CFStringCreateWithCString(None, b"PrimaryUsage", kUTF8)
p_val = ci32(0xFF00)
u_val = ci32(5)
v1 = cf.CFNumberCreate(None, kSInt32, ctypes.byref(p_val))
v2 = cf.CFNumberCreate(None, kSInt32, ctypes.byref(u_val))
keys = (vp * 2)(k1, k2)
vals = (vp * 2)(v1, v2)
kcb = vp(ctypes.addressof(ctypes.c_char.in_dll(cf, "kCFTypeDictionaryKeyCallBacks")))
vcb = vp(ctypes.addressof(ctypes.c_char.in_dll(cf, "kCFTypeDictionaryValueCallBacks")))
match = cf.CFDictionaryCreate(None, keys, vals, 2, kcb, vcb)
client = io.IOHIDEventSystemClientCreate(None)
if not client:
    sys.exit(0)
io.IOHIDEventSystemClientSetMatching(client, match)
svcs = io.IOHIDEventSystemClientCopyServices(client)
if not svcs:
    sys.exit(0)
prod_key = cf.CFStringCreateWithCString(None, b"Product", kUTF8)
buf = ctypes.create_string_buffer(256)
acc_vals, tdie_vals, soc_vals, gpu_vals = [], [], [], []
for i in range(cf.CFArrayGetCount(svcs)):
    sc = cf.CFArrayGetValueAtIndex(svcs, i)
    prop = io.IOHIDServiceClientCopyProperty(sc, prod_key)
    if not prop:
        continue
    name = buf.value.decode("utf-8", "ignore") if cf.CFStringGetCString(prop, buf, 256, kUTF8) else ""
    cf.CFRelease(prop)
    if not name:
        continue
    ev = io.IOHIDServiceClientCopyEvent(sc, kTemp, 0, 0)
    if not ev:
        continue
    val = io.IOHIDEventGetFloatValue(ev, kTemp << 16)
    cf.CFRelease(ev)
    if not (0 < val <= 150):
        continue
    if name.startswith(("eACC", "pACC")):
        acc_vals.append(val)
    elif name.startswith("PMU tdie"):
        tdie_vals.append(val)
    elif name.startswith("SOC MTR Temp Sensor"):
        soc_vals.append(val)
    if "GPU" in name or (name.startswith("PMU TP") and name.endswith("g")):
        gpu_vals.append(val)
cpu_src = acc_vals or tdie_vals or soc_vals
c_out = f"{round(sum(cpu_src) / len(cpu_src))}" if cpu_src else "-"
g_out = f"{round(sum(gpu_vals) / len(gpu_vals))}" if gpu_vals else "-"
print(f"{c_out} {g_out}")
' 2>/dev/null) || true
}

darwin_temp() {
	load_darwin_temps
	[ -n "$darwin_temps_cache" ] || return 1
	case "$1" in
	cpu) val=${darwin_temps_cache%% *} ;;
	gpu) val=${darwin_temps_cache#* } ;;
	*) return 1 ;;
	esac
	case "$val" in
	'' | '-' | *[!0-9]*) return 1 ;;
	esac
	printf '%s°C\n' "$val"
}

mod_cpu_temp() {
	os=$(os_name)
	case "$os" in
	Linux)
		linux_cpu_temp || return 0
		;;
	Darwin)
		darwin_temp cpu || return 0
		;;
	*)
		return 0
		;;
	esac
}

darwin_gpu_percent() {
	if [ -n "${HERDR_STATUS_IOREG:-}" ]; then
		out=$(cat "$HERDR_STATUS_IOREG" 2>/dev/null) || return 1
	else
		out=$(ioreg -r -d 1 -w 0 -c IOAccelerator 2>/dev/null) || return 1
	fi
	printf '%s\n' "$out" | awk '
		match($0, /"Device Utilization %"[[:space:]]*=[[:space:]]*[0-9]+/) {
			s = substr($0, RSTART, RLENGTH)
			sub(/.*=[[:space:]]*/, "", s)
			printf "%s%%\n", s
			found = 1
			exit
		}
		match($0, /"Renderer Utilization %"[[:space:]]*=[[:space:]]*[0-9]+/) && !fallback {
			s = substr($0, RSTART, RLENGTH)
			sub(/.*=[[:space:]]*/, "", s)
			fallback = s
		}
		END {
			if (!found && fallback != "") printf "%s%%\n", fallback
			else if (!found) exit 1
		}
	'
}

linux_intel_rc6_percent() {
	rc6_file=$1
	rc6=$(cat "$rc6_file" 2>/dev/null || true)
	case "$rc6" in
	'' | *[!0-9]*) return 1 ;;
	esac
	ensure_state_dir
	now=$(now_ms)
	prev=$(read_state gpu_rc6)
	write_state gpu_rc6 "$now $rc6"
	[ -n "$prev" ] || return 1
	printf '%s %s %s\n' "$prev" "$now" "$rc6" | awk '
		{
			pt = $1; pr = $2; t = $3; r = $4
			dt = t - pt
			dr = r - pr
			if (dt <= 0 || dr < 0) exit 1
			busy = 100 - (100 * dr / dt)
			if (busy < 0) busy = 0
			if (busy > 100) busy = 100
			printf "%.0f%%\n", busy
		}
	'
}

linux_gpu_info() {
	if command -v "$nvidia_smi_bin" >/dev/null 2>&1; then
		nv=$("$nvidia_smi_bin" --query-gpu=utilization.gpu,temperature.gpu --format=csv,noheader,nounits 2>/dev/null | head -n 1) || nv=''
		if [ -n "$nv" ]; then
			parsed=$(printf '%s\n' "$nv" | awk -F',' '
				{
					gsub(/[[:space:]]/, "", $1)
					gsub(/[[:space:]]/, "", $2)
					u = ($1 ~ /^[0-9]+(\.[0-9]+)?$/) ? sprintf("%.0f%%", $1 + 0) : ""
					tv = ($2 ~ /^[0-9]+(\.[0-9]+)?$/) ? ($2 + 0) : -1
					t = (tv > 0 && tv <= 150) ? sprintf("%.0f°C", tv) : ""
					if (u != "" && t != "") print u " " t
					else if (u != "") print u
					else if (t != "") print t
					else exit 1
				}
			') && [ -n "$parsed" ] && {
				printf '%s\n' "$parsed"
				return 0
			}
		fi
	fi
	[ -d "$sys_drm" ] || return 1
	for card in "$sys_drm"/card[0-9]*; do
		case "${card##*/}" in
		*-*) continue ;;
		esac
		[ -d "$card/device" ] || continue
		usage=''
		temp=''
		if [ -r "$card/device/gpu_busy_percent" ]; then
			raw=$(cat "$card/device/gpu_busy_percent" 2>/dev/null || true)
			case "$raw" in
			'' | *[!0-9]*) ;;
			*) usage="${raw}%" ;;
			esac
		elif [ -r "$card/gt/gt0/rc6_residency_ms" ]; then
			usage=$(linux_intel_rc6_percent "$card/gt/gt0/rc6_residency_ms" 2>/dev/null || true)
		elif [ -r "$card/power/rc6_residency_ms" ]; then
			usage=$(linux_intel_rc6_percent "$card/power/rc6_residency_ms" 2>/dev/null || true)
		fi
		for tin in "$card"/device/hwmon/hwmon*/temp1_input; do
			[ -r "$tin" ] || continue
			raw=$(cat "$tin" 2>/dev/null || true)
			temp=$(format_millideg "$raw" 2>/dev/null || true)
			[ -n "$temp" ] && break
		done
		if [ -n "$usage" ] && [ -n "$temp" ]; then
			printf '%s %s\n' "$usage" "$temp"
			return 0
		elif [ -n "$usage" ]; then
			printf '%s\n' "$usage"
			return 0
		elif [ -n "$temp" ]; then
			printf '%s\n' "$temp"
			return 0
		fi
	done
	return 1
}

mod_gpu() {
	os=$(os_name)
	case "$os" in
	Linux)
		linux_gpu_info || return 0
		;;
	Darwin)
		usage=$(darwin_gpu_percent 2>/dev/null || true)
		temp=$(darwin_temp gpu 2>/dev/null || true)
		if [ -n "$usage" ] && [ -n "$temp" ]; then
			printf '%s %s\n' "$usage" "$temp"
		elif [ -n "$usage" ]; then
			printf '%s\n' "$usage"
		elif [ -n "$temp" ]; then
			printf '%s\n' "$temp"
		fi
		;;
	*)
		return 0
		;;
	esac
}

mod_disk() {
	if [ -n "${HERDR_STATUS_DF_ROOT:-}" ]; then
		out=$(cat "$HERDR_STATUS_DF_ROOT" 2>/dev/null) || return 0
	else
		out=$(df -P -k / 2>/dev/null) || return 0
	fi
	printf '%s\n' "$out" | awk '
		NR > 1 && NF >= 6 {
			total = $(NF - 4) + 0
			avail = $(NF - 2) + 0
		}
		END {
			if (total <= 0) exit 1
			pct = 100 * (total - avail) / total
			if (pct < 0) pct = 0
			if (pct > 100) pct = 100
			printf "%.0f%%\n", pct
		}
	' || return 0
}

prefix_cpu() {
	value=$(mod_cpu) || value=''
	temp=$(mod_cpu_temp) || temp=''
	if [ -n "$value" ] && [ -n "$temp" ]; then
		printf ' %s %s\n' "$value" "$temp"
	elif [ -n "$value" ]; then
		printf ' %s\n' "$value"
	elif [ -n "$temp" ]; then
		printf ' %s\n' "$temp"
	fi
}

prefix_gpu() {
	value=$(mod_gpu) || return 0
	[ -n "$value" ] || return 0
	printf '󰢮 %s\n' "$value"
}

prefix_ram() {
	value=$(mod_ram) || return 0
	[ -n "$value" ] || return 0
	printf ' %s\n' "$value"
}

prefix_disk() {
	value=$(mod_disk) || return 0
	[ -n "$value" ] || return 0
	printf ' %s\n' "$value"
}

usage() {
	printf 'usage: %s application|codex|claude|cpu|gpu|ram|disk|net|metrics\n' "${0##*/}" >&2
	return 2
}

module=${1:-}
case "$module" in
application)
	mod_application
	;;
codex)
	mod_ai_usage codex
	;;
claude)
	mod_ai_usage claude
	;;
cpu)
	prefix_cpu
	;;
gpu)
	prefix_gpu
	;;
ram)
	prefix_ram
	;;
disk)
	prefix_disk
	;;
net)
	mod_net
	;;
metrics)
	# Preload macOS IOHID temperatures once so cpu and gpu share the sample.
	[ "$(os_name)" = Darwin ] && load_darwin_temps
	# Named rows retain empty samples without shifting the other values.
	printf 'cpu\t'
	prefix_cpu
	printf '\ngpu\t'
	prefix_gpu
	printf '\nram\t'
	prefix_ram
	printf '\ndisk\t'
	prefix_disk
	printf '\nnet\t'
	mod_net
	printf '\n'
	;;
'' | -h | --help)
	usage
	exit 2
	;;
*)
	printf 'unknown module: %s\n' "$module" >&2
	usage
	exit 2
	;;
esac
