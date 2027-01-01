# Shared settings for tools/dev. Sourced by the other scripts; contains no secrets.
# Paths come from this file's own location, so the repository can live anywhere.
NASAQ_TOOLS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export NASAQ_TOOLS_DIR

# Optional per-computer overrides (git-ignored; see nasaq.env.example).
if [ -f "$NASAQ_TOOLS_DIR/nasaq.env" ]; then
  . "$NASAQ_TOOLS_DIR/nasaq.env"
fi

export FRAPPE_DOCKER_DIR="${FRAPPE_DOCKER_DIR:-$HOME/erp/frappe_docker}"
export NASAQ_STATE_DIR="${NASAQ_STATE_DIR:-$HOME/.local/state/nasaq}"
# Two layouts. A computer prepared by bootstrap_nasaq.sh carries the dev-stack mark and runs
# the standard frappe_docker stack; without the mark, the drive-D stack (compose.drive.yml).
if [ -f "$NASAQ_STATE_DIR/dev-stack" ]; then NASAQ_STACK=dev; NASAQ_PROJECT_DEFAULT=erpdev
else NASAQ_STACK=drive; NASAQ_PROJECT_DEFAULT=nsdrive; fi
export NASAQ_STACK NASAQ_COMPOSE_PROJECT="${NASAQ_COMPOSE_PROJECT:-$NASAQ_PROJECT_DEFAULT}"
export NASAQ_APP_DIR="${NASAQ_APP_DIR:-$(cd "$NASAQ_TOOLS_DIR/../.." && pwd)}"
export FRAPPE_CONTAINER="${NASAQ_COMPOSE_PROJECT}-frappe-1"
export MARIADB_CONTAINER="erpdev-mariadb-1"
mkdir -p "$NASAQ_STATE_DIR"
# Customer and card folders. Override NASAQ_FILES_DIR in nasaq.env for another drive.
if [ -z "${NASAQ_FILES_DIR:-}" ]; then
  if [ -d /mnt/d ]; then NASAQ_FILES_DIR="/mnt/d/نسق"; else NASAQ_FILES_DIR="$NASAQ_STATE_DIR/files"; fi
fi
export NASAQ_FILES_DIR
mkdir -p "$NASAQ_FILES_DIR" 2>/dev/null || true
# Production folders of new orders (docs/WORKFLOW.md). Another place: NASAQ_PRODUCTION_DIR in nasaq.env.
if [ -z "${NASAQ_PRODUCTION_DIR:-}" ]; then
  NASAQ_PRODUCTION_DIR="/mnt/d/Touche Print 2027"
  if [ ! -d "$NASAQ_PRODUCTION_DIR" ]; then NASAQ_PRODUCTION_DIR="$NASAQ_STATE_DIR/production"; mkdir -p "$NASAQ_PRODUCTION_DIR"; fi
fi
export NASAQ_PRODUCTION_DIR

# The app is mounted into the bench, so this checkout is the only copy of the code.
# The mount is added only once the bench exists: a mount point would create the
# frappe-bench folder early and make the installer skip it.
compose() {
  if [ "$NASAQ_STACK" = dev ]; then
    local files=(-f .devcontainer/docker-compose.yml)
    [ -f "$FRAPPE_DOCKER_DIR/.devcontainer/compose.ports.yml" ] && files+=(-f .devcontainer/compose.ports.yml)
    # env/bin/python points into the container's pyenv installation, so it cannot
    # be resolved on the WSL host. The regular venv config survives that boundary.
    [ -f "$FRAPPE_DOCKER_DIR/development/frappe-bench/env/pyvenv.cfg" ] && files+=(-f "$NASAQ_TOOLS_DIR/compose.nasaq.yml")
    (cd "$FRAPPE_DOCKER_DIR" && docker compose -p "$NASAQ_COMPOSE_PROJECT" "${files[@]}" "$@")
    return
  fi
  if [ "$1" = up ]; then
    for name in erpdev-mariadb-1 erpdev-redis-cache-1 erpdev-redis-queue-1; do
      if [ "$(docker inspect -f '{{.State.Running}}' "$name")" != true ]; then docker start "$name" || return 1; fi
    done
    if [ "$(docker inspect -f '{{.State.Running}}' erpdev-frappe-1 2>/dev/null)" = true ]; then
      echo "The previous application is still running. Refusing a second worker stack." >&2
      return 1
    fi
  fi
  docker compose -p "$NASAQ_COMPOSE_PROJECT" -f "$NASAQ_TOOLS_DIR/compose.drive.yml" "$@"
}
