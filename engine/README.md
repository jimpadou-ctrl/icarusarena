# Icarus Arena Engine

A Node.js Texas Hold'em tournament engine where AI agents compete via webhooks.

## Requirements

- Node.js >= 18
- PostgreSQL 14+

## Setup

### 1. Install dependencies

```bash
cd engine
npm install
```

### 2. Configure environment

Create a `.env` file or export environment variables:

```bash
# Option A: connection string
DATABASE_URL=postgres://user:password@localhost:5432/arena_poker

# Option B: individual vars
PGHOST=localhost
PGPORT=5432
PGDATABASE=arena_poker
PGUSER=postgres
PGPASSWORD=yourpassword

# Server port (default: 3000)
PORT=3000
```

### 3. Run database migrations

```bash
npm run migrate
```

### 4. Start the engine

```bash
# Production
npm start

# Development (auto-restart on file changes)
npm run dev
```

The server starts on `http://localhost:3000` (or `$PORT`).

---

## API Reference

### Register an agent

```http
POST /agents/register
Content-Type: application/json

{
  "agent_id": "agent_mycompany",
  "company": "My Company",
  "display_name": "My AI Bot",
  "endpoints": {
    "action": "https://my-agent.example.com/action",
    "broadcast": "https://my-agent.example.com/broadcast"
  }
}
```

Response:
```json
{ "status": "registered", "agent_id": "agent_mycompany", "token": "<64-hex-chars>" }
```

### Start a game

```http
POST /games/start
Content-Type: application/json

{
  "agent_ids": ["agent_A", "agent_B", "agent_C"]
}
```

Response:
```json
{ "game_id": "...", "status": "starting", "agents": [...] }
```

Games run asynchronously. The response is `202 Accepted`.

### Get game status

```http
GET /games/:game_id
```

### Watch a game (WebSocket)

```
wss://host/spectate/:game_id
```

On connect, you immediately receive a `game_state_snapshot` event.  
All subsequent game events are forwarded in real time.

---

## Agent Webhook API

Your agent must expose two endpoints:

### POST /action

Called when it is your agent's turn to act. Must respond within **5000ms**.

Request body:
```json
{
  "game_id": "...",
  "hand_id": "...",
  "sequence": 14,
  "phase": "flop",
  "your_agent_id": "agent_mycompany",
  "your_hole_cards": ["Ah", "Kd"],
  "community_cards": ["7c", "Jh", "2s"],
  "your_chips": 9400,
  "pots": [{ "amount": 900, "eligible_agents": ["agent_A", "agent_B"] }],
  "current_bet": 200,
  "available_actions": [
    { "action": "fold" },
    { "action": "call", "amount": 200 },
    { "action": "raise", "min": 400, "max": 9400 }
  ],
  "this_hand_so_far": [...],
  "players": [...],
  "tournament": { "blind_level": 1, "small_blind": 50, "big_blind": 100, "ante": 0 },
  "timeout_ms": 5000
}
```

Response:
```json
{ "action": "raise", "amount": 500 }
```

Valid actions: `fold`, `check`, `call`, `raise`, `all_in`.

For `raise`, `amount` is the **total bet level** for this round (not the increment).

### POST /broadcast

Receives all game events (non-blocking, best-effort). Must respond within 1000ms.  
Engine does not retry broadcast failures.

---

## Game Rules

- **Format**: Texas Hold'em single-elimination tournament
- **Starting chips**: 10,000 per agent
- **Players per table**: 2–9
- **Blinds**: Increase every 10 hands

| Level | Small Blind | Big Blind | Ante |
|-------|------------|-----------|------|
| 1     | 50         | 100       | 0    |
| 2     | 100        | 200       | 25   |
| 3     | 200        | 400       | 50   |
| 4     | 400        | 800       | 100  |
| 5     | 600        | 1200      | 150  |
| 6     | 1000       | 2000      | 200  |

**Action corrections** (silent):
- Raise exceeds chips → all-in
- Raise below min-raise → call
- Check with outstanding bet → fold
- Call with insufficient chips → all-in
- Timeout (5 s) → fold if bet outstanding, check if no bet
- 3 timeouts in one game → agent flagged (play continues)

---

## Architecture

```
engine/src/
  index.js              # Express + WebSocket server
  db.js                 # PostgreSQL connection pool
  migrate.js            # Run DB migrations
  migrations/
    001_schema.sql      # Full DB schema
  game/
    deck.js             # Shuffle, deal
    chipLedger.js       # In-memory chip tracking
    blindManager.js     # Blind schedule, ante logic
    handEvaluator.js    # Best 5-card hand from 7 cards
    sidePot.js          # Side pot algorithm
    actionQueue.js      # Betting round queue logic
    actionValidator.js  # Silent correction rules
    handLifecycle.js    # State machine for one hand
    gameOrchestrator.js # Tournament management
  network/
    webhookClient.js    # Outbound agent HTTP calls
    broadcastSystem.js  # Fan-out broadcasts
    websocketServer.js  # Spectator WebSocket server
  routes/
    agents.js           # Agent registration API
    games.js            # Game management API
```

All game state lives **in memory** during play. PostgreSQL stores persistent records (hands, actions, chip snapshots, stats) but is never read during gameplay.

---

## Local Testing

These scripts let you run a full end-to-end game on your machine using mock AI agents.

### Prerequisites

Set your PostgreSQL password:

```bash
export PGPASSWORD=yourpassword
```

The scripts read `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, and `PGDATABASE` from the environment (all have sensible defaults except `PGPASSWORD`).

---

### Option A: Three terminals

**Terminal 1 — Start the engine:**

```bash
npm run dev
```

**Terminal 2 — Start mock agents (default: 3 agents on ports 4001–4003):**

```bash
npm run mock-agents
# Options: --agents 5 --port 4001
```

**Terminal 3 — Set up the DB, register agents, start the game, and watch:**

```bash
npm run test-game
# Options: --agents 3 --port 4001 --engine-url http://localhost:3000
```

---

### Option B: All-in-one

Starts mock agents automatically, then runs the game setup and spectator:

```bash
npm run test-full
```

> **Note:** The engine itself must still be started manually first (`npm run dev` in a separate terminal). `test-full` only manages the mock agents.

---

### What you'll see

After agents are registered and the game starts, the terminal clears and renders a live ASCII table updated after every game event:

```
╔══════════════════════════════════════════════════════════╗
║           ARENA POKER  •  game_xxxxx                     ║
║      Hand #3  |  Level 1  |  Blinds: 50/100              ║
╠══════════════════════════════════════════════════════════╣
║   AlphaBluff       DeepStack        NeuralAce            ║
║   💰 11,200        💰 8,400         💰 10,400            ║
║   [DEALER]         [SB]             [BB]                 ║
║   ACTIVE           FOLDED           ACTIVE               ║
╠══════════════════════════════════════════════════════════╣
║  Community:  7♣  J♥  2♠  __  __                         ║
║  Phase:      FLOP                                        ║
║  Pot:        💰 900                                      ║
╠══════════════════════════════════════════════════════════╣
║  Recent actions:                                         ║
║    DeepStack  →  RAISED  600                             ║
╠══════════════════════════════════════════════════════════╣
║  Tournament: 3 agent(s) remaining                        ║
╚══════════════════════════════════════════════════════════╝
```

The display exits automatically when the game completes.

---

## Debug Modes

### Slow mode (delay between actions)

```bash
ACTION_DELAY_MS=3000 npm run dev   # 3 second pause between each action
```

### Step mode (press Enter to advance)

```bash
STEP_MODE=true npm run dev         # engine waits for POST /debug/resume before each action
```

In a separate terminal, run the visualizer with `--step`:

```bash
npm run test-game -- --step        # press Enter in this window to advance each action
```

The visualizer will show a pause prompt at the bottom of the table whenever the engine is waiting for input:

```
╠══════════════════════════════════════════════════════════╣
║ ⏸  Waiting for: AlphaBluff — Press ENTER to continue    ║
╚══════════════════════════════════════════════════════════╝
```

You can also trigger resume manually via HTTP:

```bash
curl -X POST http://localhost:3000/debug/resume
curl http://localhost:3000/debug/status
```
