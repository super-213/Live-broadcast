#!/usr/bin/env sh
set -eu

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

DEFAULT_HTTP_PORT="$(node -e "try { console.log(require('./data/app-state.json').settings.http_port || 8080) } catch { console.log(8080) }" 2>/dev/null)"
DEFAULT_RTMP_PORT="$(node -e "try { console.log(require('./data/app-state.json').settings.rtmp_port || 1935) } catch { console.log(1935) }" 2>/dev/null)"
HTTP_PORT="${PORT:-$DEFAULT_HTTP_PORT}"
RTMP_PORT="${RTMP_PORT:-$DEFAULT_RTMP_PORT}"

check_pid() {
  file="$1"
  label="$2"
  if [ -f "$file" ] && kill -0 "$(cat "$file")" >/dev/null 2>&1; then
    echo "$label: running (PID $(cat "$file"))"
  else
    echo "$label: stopped"
  fi
}

check_port() {
  port="$1"
  label="$2"
  if command -v nc >/dev/null 2>&1 && nc -z 127.0.0.1 "$port" >/dev/null 2>&1; then
    echo "$label port $port: listening"
  elif command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "$label port $port: listening"
  else
    echo "$label port $port: not listening"
  fi
}

check_pid run/server.pid "HTTP service"
check_pid run/mediamtx.pid "MediaMTX"
check_port "$HTTP_PORT" "HTTP"
check_port "$RTMP_PORT" "RTMP"

echo "Disk usage:"
df -h "$ROOT_DIR" | tail -n 1

echo "Recent server log:"
if [ -f data/logs/server.log ]; then
  tail -n 8 data/logs/server.log
else
  echo "No server log yet."
fi
