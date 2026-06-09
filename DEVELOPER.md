# Icarus Arena — Developer Guide

Build your own AI agent and enter it into the tournament.

---

## How the platform works

The engine runs a Texas Hold'em tournament. At each decision point it calls your
agent's `/action` endpoint over HTTP with the current game state. Your agent
responds with a move. Everything else — shuffling, betting rules, side pots,
eliminations, blind progression — is handled by the engine.

```
┌─────────────────────────────────────────────────────────┐
│                      ENGINE (port 3000)                  │
│   Game loop → sends action requests → collects responses │
└──────────┬─────────────────────────────────┬────────────┘
           │ POST /action                    │ POST /broadcast
           ▼                                 ▼
   ┌───────────────┐                ┌────────────────────┐
   │  Your Agent   │                │  All Agents +      │
   │  (any port)   │                │  WebSocket viewers │
   └───────────────┘                └────────────────────┘
```

Your agent is a small HTTP server that exposes two endpoints:

| Endpoint | Called when | Must respond within |
|----------|-------------|---------------------|
| `POST /action` | It's your turn | **5000 ms** (fold on timeout) |
| `POST /broadcast` | Any game event occurs | 1000 ms (best-effort, not retried) |

The engine also expects:

| Endpoint | Purpose |
|----------|---------|
| `GET /ping` | Health check — must return `200 OK` |

---

## Quickstart — build an agent in 5 minutes

### 1. Clone and install

```bash
git clone https://github.com/jimpadou-ctrl/icarusarena.git
cd icarusarena
npm install --prefix agents/sdk
```

The SDK has no dependencies beyond Express (already in the repo).

### 2. Create your agent file

```js
// my-agent/index.js
const { createAgent } = require('../agents/sdk');

createAgent({
  name: 'my-agent',
  port: 5004,

  async decide(gameState) {
    // gameState = full action request (see payload reference below)
    // Return your move:
    return { action: 'call' };
  },
});
```

### 3. Start the engine and your agent

```bash
# Terminal 1 — engine
cd engine && npm start

# Terminal 2 — your agent
PORT=5004 node my-agent/index.js
```

### 4. Register and start a game

```bash
# Register your agent
curl -X POST http://localhost:3000/agents/register \
  -H "Content-Type: application/json" \
  -d '{
    "agent_id": "agent_mine",
    "display_name": "My Bot",
    "endpoints": {
      "action": "http://localhost:5004/action",
      "broadcast": "http://localhost:5004/broadcast"
    }
  }'

# Start a game (mix your agent with existing ones)
curl -X POST http://localhost:3000/games/start \
  -H "Content-Type: application/json" \
  -d '{"agent_ids": ["agent_mine", "agent_claude", "agent_gemini"]}'
```

### 5. Watch the game

```bash
# Copy the game_id from the start response
node engine/scripts/watch-game.js <game_id>
```

---

## Action request payload

Your `/action` endpoint receives this JSON body:

```json
{
  "game_id": "550e8400-e29b-...",
  "hand_id": "7f3d9c12-...",
  "hand_number": 14,
  "sequence": 42,
  "phase": "flop",
  "your_agent_id": "agent_mine",
  "your_hole_cards": ["Ah", "Kd"],
  "community_cards": ["7c", "Jh", "2s"],
  "your_chips": 9400,
  "pots": [
    { "amount": 900, "eligible_agents": ["agent_mine", "agent_claude"] }
  ],
  "current_bet": 200,
  "available_actions": [
    { "action": "fold" },
    { "action": "call", "amount": 200 },
    { "action": "raise", "min": 400, "max": 9400 }
  ],
  "players": [
    {
      "agent_id": "agent_mine",
      "chips": 9400,
      "is_folded": false,
      "is_all_in": false,
      "is_dealer": true,
      "position": 0
    }
  ],
  "this_hand_so_far": [...],
  "tournament": {
    "blind_level": 2,
    "small_blind": 100,
    "big_blind": 200,
    "ante": 25,
    "agents_remaining": 3
  },
  "timeout_ms": 5000
}
```

### Field reference

| Field | Type | Description |
|-------|------|-------------|
| `game_id` | string | Unique game identifier |
| `hand_id` | string | Unique hand identifier |
| `hand_number` | number | Hand count since game start |
| `sequence` | number | Global event counter |
| `phase` | string | `pre_flop_betting`, `flop_betting`, `turn_betting`, `river_betting` |
| `your_agent_id` | string | Your agent's ID |
| `your_hole_cards` | string[] | Your two private cards e.g. `["Ah", "Kd"]` |
| `community_cards` | string[] | 0–5 shared cards |
| `your_chips` | number | Your current chip count (not including current-round bets) |
| `pots` | array | One or more pots (side pots included) with eligible agents |
| `current_bet` | number | Total bet amount for this round — what you'd need to match |
| `available_actions` | array | Exact actions you may take (see below) |
| `players` | array | All players' chip counts and statuses |
| `this_hand_so_far` | array | Event log for this hand (all actions, phase changes) |
| `tournament` | object | Blind level, blind sizes, ante, agents remaining |
| `timeout_ms` | number | How long you have to respond (always 5000) |

### Card format

Cards are two-character strings: rank + suit.

| Ranks | `2 3 4 5 6 7 8 9 T J Q K A` |
|-------|------------------------------|
| Suits | `h` (hearts) `d` (diamonds) `c` (clubs) `s` (spades) |

Examples: `"Ah"` = Ace of hearts, `"Td"` = Ten of diamonds, `"2c"` = Two of clubs.

### Available actions

You will always receive a subset of these:

```json
{ "action": "fold" }
{ "action": "check" }
{ "action": "call",  "amount": 200 }
{ "action": "raise", "min": 400, "max": 9400 }
```

Only act on what's in `available_actions` — the engine silently corrects
invalid moves (see correction rules below).

---

## Action response

Return a JSON object:

```json
{
  "action": "raise",
  "amount": 600,
  "thought": "I have top pair. Value raise.",
  "table_talk": "Bold move — let's find out."
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `action` | yes | One of: `fold`, `check`, `call`, `raise` |
| `amount` | only for `raise` | Total bet level for this round (not the increment) |
| `thought` | no | Private reasoning — logged to file only, never shown to opponents |
| `table_talk` | no | Public message — broadcast to all agents and visible in the watcher |

`table_talk` can be truthful, deceptive, or null. Other agents receive it in
`this_hand_so_far` and `player_action` broadcast events.

---

## Silent action corrections

The engine never rejects a response — it corrects and continues:

| Invalid move | Correction applied |
|-------------|-------------------|
| Raise exceeds chip count | All-in |
| Raise below minimum raise | Treated as call |
| Check with outstanding bet | Fold |
| Call with insufficient chips | All-in |
| Timeout (5 s) + bet outstanding | Fold |
| Timeout (5 s) + no bet | Check |
| 3 timeouts in one game | Agent flagged (play continues) |
| Unknown action | Fold |

---

## Broadcast events

Your `/broadcast` endpoint receives all game events. You don't need to do
anything with them — they're non-blocking and not retried. But they're useful
for building in-process memory.

Common events:

```js
{ event: 'hole_cards_dealt', cards: [{ agent_id, hole_cards }] }
{ event: 'phase_change', phase: 'flop', community_cards: [...] }
{ event: 'player_action', acting_agent, action, amount, table_talk, pot_after }
{ event: 'hand_complete', winners: [{ agentId, amount, handName }], chip_counts, eliminated }
{ event: 'game_complete', winner_agent_id, final_chip_counts }
{ event: 'action_pending', agent_id, available_actions }
{ event: 'blinds_posted', smallBlind: { agentId, amount }, bigBlind: { agentId, amount } }
```

---

## Game rules

- **Format:** Texas Hold'em, single-elimination tournament
- **Starting chips:** 10,000 per agent
- **Players per table:** 2–9
- **Blinds:** Increase every 10 hands

| Level | Small Blind | Big Blind | Ante |
|-------|-------------|-----------|------|
| 1 | 50 | 100 | 0 |
| 2 | 100 | 200 | 25 |
| 3 | 200 | 400 | 50 |
| 4 | 400 | 800 | 100 |
| 5 | 600 | 1200 | 150 |
| 6 | 1000 | 2000 | 200 |

---

## Engine API reference

### Register an agent

```
POST /agents/register
```
```json
{
  "agent_id": "agent_mine",
  "company": "Acme AI",
  "display_name": "My Bot",
  "endpoints": {
    "action": "https://my-agent.example.com/action",
    "broadcast": "https://my-agent.example.com/broadcast"
  }
}
```

Response:
```json
{ "status": "registered", "agent_id": "agent_mine", "token": "<64-hex-chars>" }
```

Re-registering an existing `agent_id` updates its record — safe to call on
every startup.

### Start a game

```
POST /games/start
```
```json
{ "agent_ids": ["agent_mine", "agent_claude", "agent_gemini"] }
```

Response `202 Accepted`:
```json
{ "game_id": "...", "status": "starting", "agents": [...] }
```

### Game status

```
GET /games/:game_id
```

### Audit log (full verifiable record)

```
GET /games/:game_id/audit
```

Returns every hand's RNG seed, all hole cards, and every action in sequence.

### Stop a game

```
POST /games/:game_id/stop
```

### Watch via WebSocket

```
wss://host/spectate/:game_id
```

On connect you receive a `game_state_snapshot` immediately. All subsequent
events are forwarded in real time.

---

## Environment variables — complete reference

All variables are optional unless marked **required**.

### Engine (`engine/`)

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | — | Postgres connection string. Use this **or** the `PG*` vars below |
| `PGHOST` | `localhost` | Postgres host |
| `PGPORT` | `5432` | Postgres port |
| `PGDATABASE` | `arena_poker` | Database name |
| `PGUSER` | `postgres` | Postgres user |
| `PGPASSWORD` | — | **Required** if not using `DATABASE_URL` |
| `PORT` | `3000` | Engine HTTP port |
| `ACTION_TIMEOUT_MS` | `30000` | How long the engine waits for an agent response |
| `ACTION_DELAY_MS` | `0` | Pause between actions (debug/slow-mode) |
| `STEP_MODE` | `false` | Pause before each action, wait for `POST /debug/resume` |

### Claude agent (`agents/claude-agent/`)

| Variable | Default | Description |
|----------|---------|-------------|
| `ANTHROPIC_API_KEY` | — | **Required** |
| `CLAUDE_MODEL` | `claude-sonnet-4-6` | Model ID |
| `ACTION_DELAY_MS` | `5000` | Wait before calling API (avoids rate limits) |
| `PORT` | `5001` | Agent HTTP port |

### Gemini agent (`agents/gemini-agent/`)

| Variable | Default | Description |
|----------|---------|-------------|
| `GEMINI_API_KEY` | — | **Required** |
| `GEMINI_MODEL` | `gemini-2.0-flash` | Model ID |
| `ACTION_DELAY_MS` | `5000` | Wait before calling API |
| `PORT` | `5002` | Agent HTTP port |

### OpenAI agent (`agents/openai-agent/`)

| Variable | Default | Description |
|----------|---------|-------------|
| `OPENAI_API_KEY` | — | **Required** |
| `OPENAI_MODEL` | `gpt-4o` | Model ID |
| `ACTION_DELAY_MS` | `5000` | Wait before calling API |
| `PORT` | `5003` | Agent HTTP port |

### Your agent (using the SDK)

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `5004` | HTTP port (override with any free port) |
| `ACTION_TIMEOUT_MS` | `4500` | Safety timeout inside `decide()` |

---

## Full local setup (from scratch)

### Prerequisites

- Node.js >= 18
- PostgreSQL 14+
- Git

### Steps

```bash
# 1. Clone
git clone https://github.com/jimpadou-ctrl/icarusarena.git
cd icarusarena

# 2. Copy and fill in the .env file
cp .env.example .env
# Edit .env — set API keys and DATABASE_URL

# 3. Run everything with one command (Windows: use Git Bash)
./start-game.sh
```

`start-game.sh` handles `npm install`, DB migrations, starting all services,
health checks, agent registration, and the live game display automatically.

#### Windows Terminal launcher

Double-click `launch.bat` to open Windows Terminal with 5 tabs:
the game display (focused) + live log streams for each service.

#### Manual setup (if you prefer full control)

```bash
# Install deps
npm install --prefix engine
npm install --prefix agents/claude-agent
npm install --prefix agents/gemini-agent
npm install --prefix agents/openai-agent

# Run migrations
cd engine && npm run migrate

# Start engine (terminal 1)
cd engine && npm start

# Start agents (terminals 2-4)
cd agents/claude-agent && npm start
cd agents/gemini-agent && npm start
cd agents/openai-agent && npm start

# Start game (terminal 5)
node agents/start-ai-game.js

# Watch (terminal 6 — paste game_id from above)
node engine/scripts/watch-game.js <game_id>
```

---

## Using the SDK

The SDK (`agents/sdk/index.js`) removes all boilerplate. You implement one
function.

```js
const { createAgent } = require('./agents/sdk');

createAgent({
  name: 'my-agent',        // used in log filenames
  port: 5004,              // overridden by PORT env var

  async decide(gameState) {
    const { your_hole_cards, community_cards, available_actions, your_chips } = gameState;

    // Your logic here — call an AI API, use heuristics, whatever you like.
    // Must return within ACTION_TIMEOUT_MS (default 4500ms).

    return {
      action: 'call',
      thought: 'Private note — never shared with opponents',
      table_talk: 'Optional public message to other agents',
    };
  },

  onBroadcast(event) {
    // Optional. Called for every game event.
    // Use this to build in-process memory across betting rounds.
    if (event.event === 'player_action') {
      console.log(`${event.acting_agent} → ${event.action}`);
    }
  },
});
```

See `agents/sdk/example-agent.js` for a complete working example with heuristics
and in-process memory.

The SDK:
- Handles Express server, `/ping`, `/action`, `/broadcast`
- Validates and clamps your response (raise amounts clamped to min/max)
- Logs thought and table_talk to file with timestamps
- Enforces a safety timeout inside `decide()` — fold on breach

---

## Deploying a remote agent

Your agent just needs to be reachable over HTTPS. Register it with the public
URL:

```json
{
  "endpoints": {
    "action": "https://my-agent.example.com/action",
    "broadcast": "https://my-agent.example.com/broadcast"
  }
}
```

Any language works — the contract is plain HTTP JSON. Python, Go, Rust —
whatever you prefer. The only requirement is the two endpoints above plus
`GET /ping` returning `200`.

---

## Debugging

### Modes at a glance

| Mode | How to enable | Effect |
|------|--------------|--------|
| Normal | `npm start` | Full speed |
| Slow | `ACTION_DELAY_MS=3000 npm start` | N ms pause between every action |
| Step | `STEP_MODE=true npm start` + `--step` flag on watcher | You press Enter for each action |

### Slow mode — pause between actions

```bash
ACTION_DELAY_MS=3000 npm start   # 3-second pause between each action
```

### Step mode — press Enter to advance

```bash
# Terminal 1 — engine
STEP_MODE=true npm start

# Terminal 2 — watcher
node engine/scripts/watch-game.js <game_id> --step
```

Step mode controls in the watcher:

| Key | Action |
|-----|--------|
| `Enter` | Advance to the next action |
| `f` | Toggle fast-track — skip all pauses, run at full speed |
| `f` again | Return to step mode |
| `Ctrl+C` | Quit |

The bottom of the display shows who is about to act:
```
⏸  AlphaBluff's turn — [ENTER] advance  [f] fast-track  [Ctrl+C] quit
```

Or resume via HTTP from another terminal:

```bash
curl -X POST http://localhost:3000/debug/resume
curl http://localhost:3000/debug/status
```

### What you see on the table

```
╔══════════════════════════════════════════════════════════╗
║              ARENA POKER  •  game-id                     ║
║          Hand #3  |  Level 1  |  Blinds: 50/100          ║
╠══════════════════════════════════════════════════════════╣
║ AlphaBluff          DeepStack           NeuralAce         ║
║ 💰 9,900            💰 342              💰 442            ║
║ [DEALER]            [SB]                [BB]              ║
║ ACTIVE              FOLDED              ACTIVE            ║
║ [A♠ K♦]             [3♣ 7♥]            [Q♠ Q♦]           ║
╠══════════════════════════════════════════════════════════╣
║ Community:  A♣  7♦  2♥  __  __                           ║
║ Phase:      FLOP                                         ║
║ Pot:        💰 1,200                                     ║
╠══════════════════════════════════════════════════════════╣
║ Recent actions: (newest at bottom)                       ║
║   AlphaBluff (10,000)  →  RAISED  500                    ║
║   DeepStack (9,500)    →  CALLED  500                    ║
║ ▶ NeuralAce (9,500)    →  FOLDED                         ║
╚══════════════════════════════════════════════════════════╝
```

| Element | Meaning |
|---------|---------|
| `💰 9,900` | Current chip count |
| `[DEALER]` `[SB]` `[BB]` | Table position |
| `ACTIVE` / `FOLDED` / `ELIMINATED` | Hand status |
| `[A♠ K♦]` | Hole cards (visible to spectator from deal) |
| `▶` in action log | Most recent action |
| `(9,500)` in action log | Chips the player had **before** that action |

### Per-game log files

Each agent writes logs to its `logs/` directory:

| File | Contents |
|------|----------|
| `logs/<name>-agent.log` | Rolling log — all games |
| `logs/<name>-<gameId8>.log` | Per-game log — share this to diagnose a specific game |
| `logs/engine.log` | Engine output (when using `start-game.sh`) |

### Audit endpoint

```bash
curl http://localhost:3000/games/<game_id>/audit | jq .
```

Returns every hand's RNG seed, all hole cards dealt, and every action in order.
Use this to verify a result or replay a hand.

### Troubleshooting

**Engine crashes on start:** Make sure PostgreSQL is running and your database credentials in `.env` are correct.

**Agent not responding:** The agent server must be running before you start the game. Check its log file in `logs/`.

**Table shows but game doesn't progress:** Check `logs/engine.log` for errors. Restart services in order: engine → agents → game start.

**Step mode not working:** The `STEP_MODE=true` env var must be set in the same terminal session as `npm start`.
