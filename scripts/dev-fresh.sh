#!/usr/bin/env bash
# Start a clean local server for scripts/ui_check.py: an empty local database, the fake Gemini,
# and wrangler dev. Several copies can run side by side if each gets its own ports:
#
#   ./scripts/dev-fresh.sh                              # app on :8787, fake Gemini on :8788
#   DEV_PORT=8701 FAKE_PORT=8711 ./scripts/dev-fresh.sh # a second, independent copy
#   ./scripts/dev-fresh.sh stop                         # stop the copy on DEV_PORT
#
# Each copy keeps its database in /tmp/dl-state-$DEV_PORT and only ever stops its own processes.
# It signs in with $LOCAL_PASSPHRASE (default below), which is for this local test rig only.
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
DEV_PORT="${DEV_PORT:-8787}"
FAKE_PORT="${FAKE_PORT:-8788}"
LOCAL_PASSPHRASE="${LOCAL_PASSPHRASE:-local ui check passphrase, not for production}"
STATE="/tmp/dl-state-$DEV_PORT"
PIDS="/tmp/dl-dev-$DEV_PORT.pids"

stop() {
  if [ -f "$PIDS" ]; then
    # Each process was started in its own process group (setsid), so this also stops workerd.
    while read -r pid; do kill -- "-$pid" 2>/dev/null || true; done < "$PIDS"
    rm -f "$PIDS"
    sleep 1
  fi
}

stop
[ "${1:-}" = "stop" ] && { echo "stopped copy on :$DEV_PORT"; exit 0; }

rm -rf "$STATE"
npx wrangler d1 migrations apply DB --local --persist-to "$STATE" >/dev/null 2>&1
PORT="$FAKE_PORT" setsid node scripts/fake-gemini.mjs >"/tmp/fake-gemini-$FAKE_PORT.log" 2>&1 &
echo $! > "$PIDS"
setsid npx wrangler dev --port "$DEV_PORT" --ip 127.0.0.1 --inspector-port "$((DEV_PORT + 1000))" \
  --persist-to "$STATE" \
  --var "GEMINI_BASE_URL:http://127.0.0.1:$FAKE_PORT/v1beta" --var GEMINI_API_KEY:fake-local-key \
  --var "APP_PASSPHRASE:$LOCAL_PASSPHRASE" \
  >"/tmp/wrangler-dev-$DEV_PORT.log" 2>&1 &
echo $! >> "$PIDS"
for _ in $(seq 1 60); do
  curl -sf "http://127.0.0.1:$DEV_PORT/api/health" >/dev/null && { echo "ready on http://127.0.0.1:$DEV_PORT"; exit 0; }
  sleep 1
done
echo "wrangler dev didn't start; see /tmp/wrangler-dev-$DEV_PORT.log" >&2
exit 1
