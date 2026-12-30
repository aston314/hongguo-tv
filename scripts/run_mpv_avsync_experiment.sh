#!/usr/bin/env bash
set -euo pipefail
# This script must never target a LAN device or overwrite a real app.
[[ "${GITHUB_ACTIONS:-}" == true ]] || { echo "GitHub emulator only"; exit 2; }
device="$(adb devices | awk '$1 ~ /^emulator-[0-9]+$/ && $2 == "device" {print $1} END {if (NR < 2) exit 1}')"
[[ "$device" =~ ^emulator-[0-9]+$ ]] || { echo "Exactly one CI emulator required"; exit 2; }
adb() { command adb -s "$device" "$@"; }
pkg=rocks.aston.hongguotv.mpv.avsync.debug
root="$1"
seconds="$2"
width="$3"
height="$4"
mode="${5:-mpv_auto}"
mkdir -p "$root"
fixture="$root/fixture.mp4"
python3 scripts/mpv_avsync_fixture.py generate "$fixture" --seconds "$seconds" --width "$width" --height "$height" --metadata "$root/fixture.json"
sha256sum "$fixture" > "$root/fixture.sha256"
python3 scripts/mpv_avsync_fixture.py serve "$fixture" >"$root/http.log" 2>&1 &
pid=$!
cleanup() {
    kill "$pid" >/dev/null 2>&1 || true
    adb reverse --remove tcp:18763 >/dev/null 2>&1 || true
    adb shell am force-stop "$pkg" >/dev/null 2>&1 || true
}
trap cleanup EXIT
url=http://127.0.0.1:18763/minireel-proxy/media/000000000000000000000001.mp4
for _ in {1..30}; do
    if curl -fsS -I "$url" > "$root/headers.txt"; then break; fi
    sleep 1
done
[[ "$(curl -fsS --range 0-31 "$url" | wc -c)" -eq 32 ]]
adb reverse tcp:18763 tcp:18763
adb shell am force-stop "$pkg"
adb shell run-as "$pkg" rm -f files/mpv-avsync.json
adb logcat -c
adb shell am start -W -n "$pkg/rocks.aston.hongguotv.MpvAvsyncExperimentActivity" \
    --ei seconds "$seconds" --es mode "$mode"
sleep 15
# Actual virtual framebuffer and audio mixer evidence. No host/real TV claims.
adb exec-out screencap -p > "$root/virtual-screen.png"
adb shell dumpsys media.audio_flinger > "$root/virtual-audio.txt"
deadline=$((SECONDS+seconds+145))
while (( SECONDS < deadline )); do
    # exec-out does not reliably propagate guest command failure; only accept
    # the atomically finalized JSON, never a "No such file" line on stdout.
    if adb exec-out run-as "$pkg" cat files/mpv-avsync.json >"$root/metrics.json.tmp" 2>/dev/null &&
       python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); assert isinstance(r,dict) and "status" in r and isinstance(r.get("samples"),list)' "$root/metrics.json.tmp" 2>/dev/null; then
        mv "$root/metrics.json.tmp" "$root/metrics.json"
        break
    fi
    sleep 8
done
adb logcat -d -v threadtime -s HongguoAVSyncTest AndroidRuntime > "$root/experiment.log"
[[ -s "$root/metrics.json" ]] || { cat "$root/experiment.log"; echo "No finalized metrics"; exit 1; }
python3 scripts/mpv_avsync_summary.py "$root/metrics.json" "$root/summary.json"
