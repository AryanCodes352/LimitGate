#!/usr/bin/env bash
# Project-specific Redis; never changes the distro's system Redis service.
set -euo pipefail
umask 077
port=56379
state="$HOME/.local/share/limitgate/redis"
mkdir -p "$state"
if ! command -v redis-server >/dev/null || ! command -v redis-cli >/dev/null; then
  echo 'Redis binaries are missing in this WSL distribution.' >&2
  echo 'On Ubuntu/Debian, install redis-server and redis-tools with the distro package manager, then retry.' >&2
  exit 1
fi
ping() { timeout 3s redis-cli -h 127.0.0.1 -p "$port" --raw ping 2>/dev/null; }
owned() {
  local actual
  actual="$(timeout 3s redis-cli -h 127.0.0.1 -p "$port" --raw CONFIG GET dir | tail -n 1)"
  [[ "$actual" == "$(realpath "$state")" ]]
}
if [[ "$(ping || true)" == PONG ]]; then
  if ! owned; then
    echo "Port $port belongs to another Redis instance; refusing to reuse it." >&2
    exit 1
  fi
else
  redis-server --bind 127.0.0.1 --port "$port" --protected-mode yes \
    --daemonize yes --pidfile "$state/redis.pid" --logfile "$state/redis.log" \
    --dir "$state" --appendonly yes --maxmemory-policy noeviction
  for _ in {1..30}; do
    if [[ "$(ping || true)" == PONG ]]; then break; fi
    sleep 0.2
  done
  if [[ "$(ping || true)" != PONG ]] || ! owned; then
    echo "Project Redis failed to start; inspect $state/redis.log." >&2
    exit 1
  fi
fi
printf 'LimitGate Redis: PONG (WSL loopback port %s)\n' "$port"
