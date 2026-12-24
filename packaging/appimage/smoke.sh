#!/usr/bin/env bash
# End-to-end check of a built AppImage, as the AppImage catalog starts it: run it inside the sandbox
# without network (CI: `xvfb-run firejail --noprofile --net=none packaging/appimage/smoke.sh …`).
#
#   packaging/appimage/smoke.sh out/namarr-x86_64.AppImage [window|dialog|any]
#
# Checks: namarr starts and answers /api/health, its files are private, a window appears (`window`: the
# Chromium app window, class namarr; `dialog`: the message box without a browser), a preview of a test
# folder works offline (demo catalog), foreign hosts and origins are refused, a second start opens the
# window of the running one instead of a second namarr, and SIGTERM ends it cleanly.
# Uses its own HOME in a temporary folder; needs curl, jq and xwininfo (x11-utils) and a DISPLAY.
set -euo pipefail

APP="$(readlink -f "$1")"
EXPECT="${2:-window}"
T="$(mktemp -d)"
export HOME="$T/home" XDG_DATA_HOME="$T/home/.local/share" XDG_CONFIG_HOME="$T/home/.config"
export NAMARR_DEMO=1 NAMARR_ROOTS="$HOME/Media"
DATA="$XDG_DATA_HOME/namarr"
SHOW="$HOME/Media/Severance"
mkdir -p "$SHOW"
for e in 01 02; do echo fake > "$SHOW/Severance.S02E$e.German.DL.1080p.WEB.h264-GRP.mkv"; done

# The window and message boxes run on after namarr, as on a desktop; close the ones of this test (and
# namarr itself after a failure), else the sandbox (firejail) waits for them until CI gives up. Wait
# until they are gone: firejail passes on the exit code of the last process to end, which must be this
# script, not a closed window.
close_all() {
  local closed=() proc pid left
  for proc in /proc/[0-9]*; do
    [ -r "$proc/environ" ] || continue
    if grep -qxF "NAMARR_SMOKE=$T" < <(tr '\0' '\n' < "$proc/environ" 2>/dev/null); then
      echo "closing ${proc#/proc/} $(tr '\0' ' ' < "$proc/cmdline" 2>/dev/null | head -c 80)"
      kill "${proc#/proc/}" 2>/dev/null || true
      closed+=("${proc#/proc/}")
    fi
  done
  for _ in $(seq 1 20); do
    left=0
    for pid in "${closed[@]}"; do [ -e "/proc/$pid" ] && left=1; done
    [ "$left" = 0 ] && break
    sleep 0.5
  done
}
fail() {
  echo "FAIL: $*" >&2
  echo "--- namarr log" >&2
  cat "$T/first.log" >&2 || true
  echo "--- windows" >&2
  xwininfo -root -tree 2>/dev/null | grep -v '(has no name)' | head -40 >&2 || true
  close_all >&2
  exit 1
}
step() { echo "== $*"; }

step "start $APP (LANG=${LANG:-}, DBUS_SESSION_BUS_ADDRESS=${DBUS_SESSION_BUS_ADDRESS:-none})"
# NAMARR_SMOKE marks namarr and what it starts (window, message box), to close them at the end
export NAMARR_SMOKE="$T"
"$APP" > "$T/first.log" 2>&1 &
FIRST=$!
unset NAMARR_SMOKE
for _ in $(seq 1 120); do
  [ -s "$DATA/instance.json" ] && break
  kill -0 "$FIRST" 2>/dev/null || fail "namarr ended at start"
  sleep 0.5
done
[ -s "$DATA/instance.json" ] || fail "no instance.json after 60 s"
PORT="$(jq -r .port "$DATA/instance.json")"
TOKEN="$(jq -r .token "$DATA/instance.json")"
BASE="http://127.0.0.1:$PORT"
echo "listening on $BASE"

step "health"
curl -fsS "$BASE/api/health" | tee "$T/health.json" | jq -e '.status == "ok"' >/dev/null || fail "health"
echo
[ "$(stat -c %a "$DATA")" = 700 ] || fail "data folder not 700"
[ "$(stat -c %a "$DATA/instance.json")" = 600 ] || fail "instance.json not 600"
grep -q "$TOKEN" "$T/first.log" && fail "token in the log"

step "window ($EXPECT)"
found=""
for _ in $(seq 1 60); do
  tree="$(xwininfo -root -tree 2>/dev/null || true)"
  case "$EXPECT" in
    window) grep -q '"namarr")' <<<"$tree" && found=yes ;;
    dialog) grep -qiE '"(xmessage|zenity|kdialog)"' <<<"$tree" && found=yes ;;
    any) grep -qiE '"namarr"\)|"(xmessage|zenity|kdialog)"' <<<"$tree" && found=yes ;;
  esac
  [ -n "$found" ] && break
  sleep 0.5
done
[ -n "$found" ] || fail "no window after 30 s"
grep -E '"namarr"\)|xmessage|zenity|kdialog' <<<"$tree" | head -3
if [ -n "${SCREENSHOT:-}" ] && command -v import >/dev/null; then
  sleep 8 # the page loads and signs in
  import -window root "$SCREENSHOT" && echo "screenshot: $SCREENSHOT"
fi

step "preview of $SHOW (offline, demo catalog)"
body="$(jq -nc --arg p "$SHOW" '{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"create_job",arguments:{paths:[$p],mode:"media",waitSeconds:30}}}')"
# Streamable HTTP: the client accepts JSON and a stream, else 406
curl -fsS -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d "$body" "$BASE/api/mcp" > "$T/preview.json" || fail "MCP create_job"
jq -r '.result.content[0].text' "$T/preview.json" > "$T/job.json"
jq -r '.items[] | "\(.source | split("/") | last) -> \(.target)"' "$T/job.json"
[ "$(jq '[.items[] | select(.target != null and (.target | test("Severance \\(2022\\)/Season 02/Severance \\(2022\\) - S02E0[12]")))] | length' "$T/job.json")" = 2 ] ||
  fail "preview without the expected names: $(cat "$T/job.json")"
[ -f "$SHOW/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv" ] || fail "the preview changed files"

step "foreign host and origin"
[ "$(curl -s -o /dev/null -w '%{http_code}' -H "Host: evil.example:$PORT" "$BASE/api/health")" = 421 ] || fail "foreign host answered"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://evil.example' -H "Authorization: Bearer $TOKEN" "$BASE/api/jobs")" = 403 ] ||
  fail "foreign origin answered"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/jobs")" = 401 ] || fail "API without token"

step "second start"
NAMARR_SMOKE="$T" timeout 60 "$APP" > "$T/second.log" 2>&1 || fail "second start failed: $(cat "$T/second.log")"
kill -0 "$(jq -r .pid "$DATA/instance.json")" 2>/dev/null || fail "first namarr ended"
[ "$(jq -r .pid "$DATA/instance.json")" = "$(cat "$DATA/namarr.lock")" ] || fail "instance changed"
running="$(pgrep -fc 'usr/lib/namarr/entry.js --desktop' || true)"
[ "$running" = 1 ] || fail "$running namarr processes"
echo "one namarr, pid $(cat "$DATA/namarr.lock")"

step "stop"
# namarr itself (bun), not the AppImage runtime around it
PID="$(jq -r .pid "$DATA/instance.json")"
kill -TERM "$PID"
for _ in $(seq 1 40); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
kill -0 "$PID" 2>/dev/null && fail "still running 20 s after SIGTERM"
[ ! -e "$DATA/instance.json" ] && [ ! -e "$DATA/namarr.lock" ] || fail "instance.json or lock left"
close_all
echo "OK"
