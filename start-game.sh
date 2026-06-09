#!/usr/bin/env bash
# start-game.sh — Full game launcher (auto-discovers agents via agent.json).
# Installs deps, starts engine + AI agents, runs the game, opens live display.
#
# Usage:
#   ./start-game.sh
#
# Requires a .env file at the repo root with API keys for your active agents.
#   (Optional) DATABASE_URL or PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE
#   (Optional) PORT=3000
#   (Optional) ACTION_DELAY_MS=5000  — ms pause before each agent action
#   (Optional) ACTIVE_AGENTS=claude,gemini,openai
#              Comma-separated agent keys to run. If unset, all discovered
#              agents (those with an agent.json in agents/*/) are used.
#              Example: ACTIVE_AGENTS=claude,openai  (skip gemini)
#
# Adding a new agent:
#   1. Create agents/<name>-agent/ with index.js, package.json, and agent.json
#   2. That's it — this script discovers it automatically.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENGINE_DIR="$REPO_DIR/engine"
AGENTS_DIR="$REPO_DIR/agents"
LOG_DIR="$REPO_DIR/logs"
ENV_FILE="$REPO_DIR/.env"

ENGINE_PORT="${PORT:-3000}"
ACTION_DELAY_MS="${ACTION_DELAY_MS:-5000}"

# ── colours ───────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; NC='\033[0m'

info()    { echo -e "${CYAN}[info]${NC}  $*"; }
success() { echo -e "${GREEN}[ok]${NC}    $*"; }
warn()    { echo -e "${YELLOW}[warn]${NC}  $*"; }
error()   { echo -e "${RED}[error]${NC} $*" >&2; }

# ── load .env ─────────────────────────────────────────────────────────────────
if [[ -f "$ENV_FILE" ]]; then
  info "Loading $ENV_FILE"
  set -o allexport
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +o allexport
else
  warn ".env not found at $ENV_FILE — API keys must already be exported"
fi

# ── discover active agents ────────────────────────────────────────────────────
# list-agents.js outputs TSV: key<TAB>port<TAB>api_key_env<TAB>dir_name
AGENT_LIST=$(ACTIVE_AGENTS="${ACTIVE_AGENTS:-}" node "$AGENTS_DIR/list-agents.js") || {
  error "Agent discovery failed. Make sure each agents/*/ folder has an agent.json."
  exit 1
}

if [[ -z "$AGENT_LIST" ]]; then
  error "No active agents found. Check ACTIVE_AGENTS or add agent.json files under agents/."
  exit 1
fi

# ── key checks (only for active agents) ──────────────────────────────────────
MISSING_KEYS=()
while IFS=$'\t' read -r key port api_key_env dir_name; do
  val="${!api_key_env:-}"
  [[ -z "$val" ]] && MISSING_KEYS+=("$api_key_env (for $key)")
done <<< "$AGENT_LIST"

if [[ ${#MISSING_KEYS[@]} -gt 0 ]]; then
  error "Missing API keys: ${MISSING_KEYS[*]}"
  error "Add them to $ENV_FILE or remove the agent from ACTIVE_AGENTS."
  exit 1
fi

# ── log directory ─────────────────────────────────────────────────────────────
mkdir -p "$LOG_DIR"
info "Logs → $LOG_DIR/"

# ── cleanup on exit ───────────────────────────────────────────────────────────
PIDS=()

cleanup() {
  echo ""
  info "Shutting down all processes..."
  for pid in "${PIDS[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${PIDS[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
  success "All processes stopped."
}
trap cleanup EXIT INT TERM

# ── helper: wait for HTTP endpoint ───────────────────────────────────────────
wait_for_http() {
  local name="$1" url="$2" retries="${3:-30}" delay="${4:-1}"
  local i=0
  while (( i < retries )); do
    if curl -sf "$url" -o /dev/null 2>/dev/null; then
      success "$name is ready"
      return 0
    fi
    sleep "$delay"
    (( i++ ))
  done
  error "$name did not become ready at $url after ${retries}s"
  exit 1
}

# ── step 1: npm install ───────────────────────────────────────────────────────
echo ""
echo -e "${BOLD}=== Step 1/4 — Installing dependencies ===${NC}"

# Engine
dir="$ENGINE_DIR"
if [[ ! -d "$dir/node_modules" ]] || [[ "$dir/package.json" -nt "$dir/node_modules/.package-lock.json" ]]; then
  info "npm install in engine/"
  npm install --prefix "$dir" --silent
  success "engine"
else
  success "engine (already up to date)"
fi

# Active agents
while IFS=$'\t' read -r key port api_key_env dir_name; do
  dir="$AGENTS_DIR/$dir_name"
  pkg="agents/$dir_name"
  if [[ ! -d "$dir/node_modules" ]] || [[ "$dir/package.json" -nt "$dir/node_modules/.package-lock.json" ]]; then
    info "npm install in $pkg/"
    npm install --prefix "$dir" --silent
    success "$pkg"
  else
    success "$pkg (already up to date)"
  fi
done <<< "$AGENT_LIST"

# SDK (shared by all agents via relative require)
sdk_dir="$REPO_DIR/sdk"
if [[ ! -d "$sdk_dir/node_modules" ]] || [[ "$sdk_dir/package.json" -nt "$sdk_dir/node_modules/.package-lock.json" ]]; then
  info "npm install in sdk/"
  npm install --prefix "$sdk_dir" --silent
  success "sdk"
else
  success "sdk (already up to date)"
fi

# ── step 2: db migration ──────────────────────────────────────────────────────
echo ""
echo -e "${BOLD}=== Step 2/4 — Running database migrations ===${NC}"
info "Running migrations..."
(cd "$ENGINE_DIR" && node src/migrate.js) 2>&1 | tee "$LOG_DIR/migrate.log"
success "Migrations complete"

# ── step 3: start engine + agents ────────────────────────────────────────────
echo ""
echo -e "${BOLD}=== Step 3/4 — Starting services ===${NC}"

# Engine
info "Starting engine (port $ENGINE_PORT)..."
(cd "$ENGINE_DIR" && ACTION_DELAY_MS="$ACTION_DELAY_MS" node src/index.js) \
  > "$LOG_DIR/engine.log" 2>&1 &
PIDS+=($!)
info "Engine PID ${PIDS[-1]}  →  $LOG_DIR/engine.log"

# Active agents
while IFS=$'\t' read -r key port api_key_env dir_name; do
  log_file="$LOG_DIR/${key}-agent.log"
  info "Starting ${key}-agent (port ${port})..."
  api_val="${!api_key_env}"
  (cd "$AGENTS_DIR/$dir_name" && \
    env "${api_key_env}=${api_val}" PORT="$port" node index.js) \
    > "$log_file" 2>&1 &
  PIDS+=($!)
  info "${key} agent PID ${PIDS[-1]}  →  $log_file"
done <<< "$AGENT_LIST"

# Wait for services to be ready
echo ""
info "Waiting for services to become ready..."
wait_for_http "Engine" "http://localhost:$ENGINE_PORT/agents"

while IFS=$'\t' read -r key port api_key_env dir_name; do
  wait_for_http "${key}-agent" "http://localhost:${port}/ping"
done <<< "$AGENT_LIST"

# ── step 4: register agents + start game + watch ──────────────────────────────
echo ""
echo -e "${BOLD}=== Step 4/4 — Registering agents & starting game ===${NC}"

GAME_OUTPUT=$(ACTIVE_AGENTS="${ACTIVE_AGENTS:-}" node "$AGENTS_DIR/start-ai-game.js" 2>&1 | tee /dev/stderr) || {
  error "start-ai-game.js failed — check logs above"
  exit 1
}

GAME_ID=$(echo "$GAME_OUTPUT" | grep -oP 'Game ID: \K[^\s]+' | tail -1)

if [[ -z "$GAME_ID" ]]; then
  error "Could not extract game_id from start-ai-game.js output"
  exit 1
fi

echo ""
success "Game started: $GAME_ID"
echo ""
echo -e "${BOLD}=== Live game display (Ctrl+C to quit) ===${NC}"
echo ""

node "$ENGINE_DIR/scripts/watch-game.js" "$GAME_ID"
