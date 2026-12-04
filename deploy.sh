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
# Port 80 already taken (another web app on the Pi)? Pick another port once:
#   echo "HTTP_PORT=8080" >> .env
# or for a single run:
#   HTTP_PORT=8080 ./deploy.sh

set -euo pipefail

cd "$(dirname "$0")"

COMPOSE="docker compose"

# Host port nginx listens on. Taken from the environment, then from .env,
# then defaults to 80. Put HTTP_PORT=8080 in .env to make it stick.
if [ -z "${HTTP_PORT:-}" ] && [ -f .env ]; then
  HTTP_PORT="$(grep -E '^HTTP_PORT=' .env | tail -1 | cut -d= -f2- | tr -d "\"' " || true)"
fi
HTTP_PORT="${HTTP_PORT:-80}"
export HTTP_PORT

info() { printf '\033[36m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[31mxx\033[0m %s\n' "$*" >&2; exit 1; }

require_docker() {
  command -v docker >/dev/null 2>&1 || fail "Docker is not installed. On a Pi: curl -fsSL https://get.docker.com | sh"
  docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is missing (the 'docker compose' plugin)."
  docker info >/dev/null 2>&1 || fail "Can't talk to Docker. Is it running, and is your user in the 'docker' group?"
}

# Fail early, before anything starts, if another program already owns the port.
check_port_free() {
  # On a redeploy our own nginx already holds the port, which is fine
  local published
  published="$($COMPOSE port nginx 80 2>/dev/null || true)"
  case "$published" in *":$HTTP_PORT") return 0 ;; esac

  # ss ships with Raspberry Pi OS; elsewhere skip the check and let compose report it
  command -v ss >/dev/null 2>&1 || return 0
  if ss -ltnH "sport = :$HTTP_PORT" 2>/dev/null | grep -q .; then
    fail "Port $HTTP_PORT is already used by another program. Add HTTP_PORT=8080 (or any free port) to .env and run ./deploy.sh again."
  fi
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

  info "Using port ${HTTP_PORT}"
  check_port_free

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
