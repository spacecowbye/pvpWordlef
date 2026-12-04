#!/usr/bin/env bash
# Deploy pvpWordle with Docker Compose (nginx + app + redis).
# Run it on the machine that will host the game, e.g. the Raspberry Pi.
#
#   ./deploy.sh            build and (re)start everything
#   ./deploy.sh --pull     git pull first, then build and (re)start
#   ./deploy.sh status     show containers and health
#   ./deploy.sh logs       follow app logs (Ctrl+C to stop)
#   ./deploy.sh down       stop and remove the containers
#
# Set HTTP_PORT to serve on something other than port 80, e.g.
#   HTTP_PORT=8080 ./deploy.sh

set -euo pipefail

cd "$(dirname "$0")"

COMPOSE="docker compose"
HTTP_PORT="${HTTP_PORT:-80}"
export HTTP_PORT

info() { printf '\033[36m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[31mxx\033[0m %s\n' "$*" >&2; exit 1; }

require_docker() {
  command -v docker >/dev/null 2>&1 || fail "Docker is not installed. On a Pi: curl -fsSL https://get.docker.com | sh"
  docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is missing (the 'docker compose' plugin)."
  docker info >/dev/null 2>&1 || fail "Can't talk to Docker. Is it running, and is your user in the 'docker' group?"
}

wait_for_healthy() {
  info "Waiting for the app to become healthy..."
  local id status
  id="$($COMPOSE ps -q app)"
  [ -n "$id" ] || fail "The app container isn't running. Check: ./deploy.sh logs"
  for _ in $(seq 1 60); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || echo unknown)"
    case "$status" in
      healthy)   info "App is healthy."; return 0 ;;
      unhealthy) fail "App is unhealthy. Check: ./deploy.sh logs" ;;
    esac
    sleep 2
  done
  fail "Timed out waiting for the app. Check: ./deploy.sh logs"
}

deploy() {
  if [ "${1:-}" = "--pull" ]; then
    info "Pulling latest code..."
    git pull --ff-only
  fi

  info "Building the app image..."
  $COMPOSE build app

  info "Starting the stack..."
  $COMPOSE up -d --remove-orphans

  wait_for_healthy

  # compose doesn't restart nginx when only its config changed, so test and reload it
  info "Checking and reloading the nginx config..."
  $COMPOSE exec -T nginx nginx -t -q || fail "nginx config is invalid (deploy/nginx/default.conf)"
  $COMPOSE exec -T nginx nginx -s reload

  # end-to-end: a page must come back through nginx, not just from the app
  info "Checking the site through nginx..."
  local ok=""
  for _ in $(seq 1 10); do
    if $COMPOSE exec -T nginx wget -qO /dev/null http://127.0.0.1/; then ok=1; break; fi
    sleep 1
  done
  [ -n "$ok" ] || fail "nginx isn't serving the site. Check: docker compose logs nginx"

  info "Removing old dangling images..."
  docker image prune -f >/dev/null

  local ip
  ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"   # -I is Linux-only
  [ -n "$ip" ] || ip="localhost"
  local url="http://${ip}"
  [ "$HTTP_PORT" = "80" ] || url="${url}:${HTTP_PORT}"
  info "pvpWordle is up at ${url}"
}

require_docker

case "${1:-}" in
  ""|--pull) deploy "${1:-}" ;;
  status)    $COMPOSE ps ;;
  logs)      $COMPOSE logs -f --tail=100 app ;;
  down)      $COMPOSE down ;;
  *)         fail "Unknown command: $1 (use --pull, status, logs or down)" ;;
esac
