#!/usr/bin/env sh
set -eu

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

mkdir -p data/streams data/sync data/logs run

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20+ is required. Install Node.js before running this script." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Node.js 20+ is required. Current: $(node --version)" >&2
  exit 1
fi

if [ ! -d node_modules ]; then
  npm install --omit=dev --cache .npm-cache
fi

node --check src/server.js

if [ ! -f data/app-state.json ]; then
  PORT="${PORT:-8080}" node src/server.js >/tmp/live-broadcast-init.log 2>&1 &
  INIT_PID="$!"
  sleep 1
  kill "$INIT_PID" >/dev/null 2>&1 || true
fi

echo "Install complete."
if [ -f data/INITIAL_ADMIN_PASSWORD.txt ]; then
  echo "Initial admin credential:"
  cat data/INITIAL_ADMIN_PASSWORD.txt
fi

if ! command -v mediamtx >/dev/null 2>&1; then
  echo "MediaMTX was not found on PATH. RTMP ingest requires a media service."
  echo "Install MediaMTX, then scripts/start.sh will launch it with media/mediamtx.yml."
fi
