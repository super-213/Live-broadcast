#!/usr/bin/env sh
set -eu

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

stop_pid_file() {
  file="$1"
  label="$2"
  if [ -f "$file" ]; then
    pid="$(cat "$file")"
    if kill -0 "$pid" >/dev/null 2>&1; then
      kill "$pid"
      echo "Stopped $label PID $pid."
    else
      echo "$label PID $pid is not running."
    fi
    rm -f "$file"
  else
    echo "$label is not running."
  fi
}

stop_pid_file run/server.pid "HTTP service"
stop_pid_file run/mediamtx.pid "MediaMTX"
