#!/usr/bin/env bash
# Start a clean local server for scripts/ui_check.py: empty local database, fake Gemini on :8788,
# wrangler dev on :8787. Stop both by running this script's first lines, or: pkill -f 'wrangler dev --port 8787'; pkill -f fake-gemini
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
# Stop a previous run of this script (wrangler starts workerd as a child, so stop those too).
pkill -f "wrangler dev --port 8787" 2>/dev/null || true
pkill -f "scripts/fake-gemini.mjs" 2>/dev/null || true
pkill -f "node_modules/@cloudflare/workerd" 2>/dev/null || true
sleep 2
rm -rf .wrangler/state
npx wrangler d1 migrations apply DB --local >/dev/null 2>&1
node scripts/fake-gemini.mjs >/tmp/fake-gemini.log 2>&1 & echo $! > /tmp/dl-dev.pids
npx wrangler dev --port 8787 --ip 127.0.0.1 --var GEMINI_BASE_URL:http://127.0.0.1:8788/v1beta --var GEMINI_API_KEY:fake-local-key >/tmp/wrangler-dev.log 2>&1 & echo $! >> /tmp/dl-dev.pids
for i in $(seq 1 40); do
  curl -sf http://127.0.0.1:8787/api/health >/dev/null && { echo "ready on http://127.0.0.1:8787"; exit 0; }
  sleep 1
done
echo "wrangler dev didn't start; see /tmp/wrangler-dev.log" >&2; exit 1
