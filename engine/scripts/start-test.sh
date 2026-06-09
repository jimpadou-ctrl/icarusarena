#!/usr/bin/env bash
# start-test.sh — Start mock agents and run the test game.
# The engine must already be running (npm run dev in another terminal).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENGINE_DIR="$(dirname "$SCRIPT_DIR")"

echo "=== Arena Poker Test Runner ==="
echo "Starting mock agents..."

# Start mock agents in background
node "$SCRIPT_DIR/mock-agent.js" "$@" &
MOCK_PID=$!
echo "Mock agents started (PID $MOCK_PID)"

# Cleanup on exit
cleanup() {
  echo ""
  echo "Stopping mock agents (PID $MOCK_PID)..."
  kill "$MOCK_PID" 2>/dev/null || true
  wait "$MOCK_PID" 2>/dev/null || true
  echo "Done."
}
trap cleanup EXIT INT TERM

# Wait for agents to be ready
sleep 1

# Run setup and watch the game
echo "Starting game setup and spectator..."
node "$SCRIPT_DIR/setup-and-run.js" "$@"
