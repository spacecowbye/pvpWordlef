#!/usr/bin/env bash
# Stop and remove the pvpWordle containers (nginx, app, redis) and their network.
#
#   ./stop.sh           stop and remove the containers
#   ./stop.sh --image   also delete the built app image (next deploy rebuilds it)

set -euo pipefail

cd "$(dirname "$0")"

info() { printf '\033[36m==>\033[0m %s\n' "$*"; }

info "Stopping and removing the containers..."
docker compose down --remove-orphans

if [ "${1:-}" = "--image" ]; then
  info "Removing the app image..."
  docker image rm pvpwordle-app:latest 2>/dev/null || true
fi

info "Stopped."
