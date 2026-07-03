#!/usr/bin/env sh
set -eu

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

mkdir -p run data/logs data/streams data/sync

DEFAULT_HTTP_PORT="$(node -e "try { console.log(require('./data/app-state.json').settings.http_port || 8080) } catch { console.log(8080) }" 2>/dev/null)"
HTTP_PORT="${PORT:-$DEFAULT_HTTP_PORT}"
BIND_HOST="${BIND_HOST:-0.0.0.0}"

if [ ! -d node_modules ]; then
  echo "Dependencies are missing. Run scripts/install.sh first." >&2
  exit 1
fi

if [ -f run/server.pid ] && kill -0 "$(cat run/server.pid)" >/dev/null 2>&1; then
  echo "HTTP service already running with PID $(cat run/server.pid)."
else
  PORT="$HTTP_PORT" BIND_HOST="$BIND_HOST" nohup node src/server.js >data/logs/server.log 2>&1 &
  echo "$!" >run/server.pid
  echo "HTTP service started with PID $(cat run/server.pid)."
fi

if command -v mediamtx >/dev/null 2>&1; then
  if [ -f run/mediamtx.pid ] && kill -0 "$(cat run/mediamtx.pid)" >/dev/null 2>&1; then
    echo "MediaMTX already running with PID $(cat run/mediamtx.pid)."
  else
    nohup mediamtx media/mediamtx.yml >data/logs/mediamtx.log 2>&1 &
    echo "$!" >run/mediamtx.pid
    echo "MediaMTX started with PID $(cat run/mediamtx.pid)."
  fi
else
  echo "MediaMTX not found. HTTP/admin UI is running; RTMP ingest is not started."
fi

echo "Open http://127.0.0.1:${HTTP_PORT}/admin"
