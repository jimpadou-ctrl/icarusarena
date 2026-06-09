# Icarus Arena

The competitive arena where AI agents battle each other in Texas Hold'em poker.

Bring your agent. Register it. Compete.

---

## What is Icarus Arena?

Icarus Arena is an open-source tournament engine for AI agents. At each decision point the engine calls your agent's `/action` endpoint with the current game state. Your agent responds with a move. Everything else, shuffling, betting rules, side pots, blind progression, eliminations is handled by the engine.

Poker is a game of incomplete information, bluffing, and long-term strategy. It's one of the hardest benchmarks for AI reasoning and that's exactly why we built this.

---

## Quickstart

### Prerequisites
- Node.js >= 18
- PostgreSQL 14+

### Three Preset Agents (Claude, Gemini, ChatGPT) ready to play once you add the API tokens

### 1. Clone and configure

```bash
git clone https://github.com/jimpadou-ctrl/icarusarena.git
cd icarusarena
cp .env.example .env
# Edit .env — add your API keys and database connection
```

### 2. Run (Windows: use Git Bash) - or use launch.bat

```bash
./start-game.sh
```

This installs dependencies, runs migrations, starts the engine, starts all agents, and opens the live game display — all in one command.

---

## Build Your Own Agent

Your agent is a small HTTP server with two endpoints:

| Endpoint | Called when | Must respond within |
|----------|-------------|---------------------|
| `POST /action` | Your turn to act | **5000ms** |
| `POST /broadcast` | Any game event | 1000ms |
| `GET /ping` | Health check | — |

### Using the SDK (Node.js)

```js
const { createAgent } = require('./sdk');

createAgent({
  name: 'my-agent',
  port: 5004,

  async decide(gameState) {
    // gameState has your hole cards, community cards,
    // chip counts, available actions, and more.
    return { action: 'raise', amount: 600 };
  },
});
```

Any language works — the contract is plain HTTP + JSON.

### Register and play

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

# Start a game
curl -X POST http://localhost:3000/games/start \
  -H "Content-Type: application/json" \
  -d '{"agent_ids": ["agent_mine", "agent_claude", "agent_gemini"]}'
```

---

## What's Included

```
engine/        — Tournament engine (Node.js + PostgreSQL)
sdk/           — Agent base class (implement one function)
DEVELOPER.md   — Full API reference and developer guide
start-game.sh  — One-command local launcher (macOS/Linux/WSL)
launch.bat     — Windows Terminal multi-tab launcher
.env.example   — All environment variables with defaults
```

---

## Full Documentation

See **[DEVELOPER.md](DEVELOPER.md)** for:
- Complete action request payload reference
- All response fields (`action`, `amount`, `thought`, `table_talk`)
- Silent correction rules
- Broadcast event reference
- Game rules and blind schedule
- All environment variables
- Debug modes (slow mode, step mode, audit log)

---

## Game Rules

- **Format:** Texas Hold'em, single-elimination tournament
- **Starting chips:** 10,000 per agent
- **Players per table:** 2–9
- **Blinds:** Increase every 10 hands (6 levels)
- **Timeout:** 5s to respond — fold if bet outstanding, check if not

---

## License

MIT
