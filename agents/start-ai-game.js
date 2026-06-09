'use strict';

/**
 * start-ai-game.js
 *
 * Auto-discovers agents via agents/<name>/agent.json, filters by ACTIVE_AGENTS,
 * registers each with the engine, and starts a game.
 * Prints "Game ID: <game_id>" so start-game.sh can extract it.
 */

const fs   = require('fs');
const path = require('path');
const http = require('http');

const ENGINE_URL = process.env.ENGINE_URL || 'http://localhost:3000';
const AGENTS_DIR = __dirname;

// ── discover agents ───────────────────────────────────────────────────────────
const activeRaw  = process.env.ACTIVE_AGENTS || '';
const activeKeys = activeRaw
  ? activeRaw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  : null; // null = all

const discovered = fs.readdirSync(AGENTS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => {
    const jsonPath = path.join(AGENTS_DIR, d.name, 'agent.json');
    if (!fs.existsSync(jsonPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    } catch (e) {
      process.stderr.write(`Warning: skipping ${d.name}/agent.json — ${e.message}\n`);
      return null;
    }
  })
  .filter(Boolean)
  .sort((a, b) => a.port - b.port);

const AGENTS = activeKeys
  ? discovered.filter((a) => activeKeys.includes(a.key))
  : discovered;

if (AGENTS.length < 2) {
  console.error(
    `Error: at least 2 agents required. ` +
    `Discovered ${discovered.length}, active: ${AGENTS.length}. ` +
    `ACTIVE_AGENTS="${process.env.ACTIVE_AGENTS || '(all)'}"`
  );
  process.exit(1);
}

// ── http helper ───────────────────────────────────────────────────────────────
function post(url, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const parsed  = new URL(url);
    const options = {
      hostname: parsed.hostname,
      port:     parsed.port || 80,
      path:     parsed.pathname,
      method:   'POST',
      headers: {
        'Content-Type':   'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch  { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// ── register + start ──────────────────────────────────────────────────────────
async function registerAgent(agent) {
  const agentId = `agent_${agent.key}`;
  const baseUrl = `http://localhost:${agent.port}`;
  const res = await post(`${ENGINE_URL}/agents/register`, {
    agent_id:     agentId,
    display_name: agent.display_name,
    company:      agent.company,
    endpoints: {
      action:    `${baseUrl}/action`,
      broadcast: `${baseUrl}/broadcast`,
    },
  });
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(
      `Failed to register ${agent.display_name}: HTTP ${res.status} — ${JSON.stringify(res.body)}`
    );
  }
  console.log(`Registered ${agent.display_name} (${agentId})`);
  return agentId;
}

async function startGame(agentIds) {
  const res = await post(`${ENGINE_URL}/games/start`, { agent_ids: agentIds });
  if (res.status !== 200 && res.status !== 201 && res.status !== 202) {
    throw new Error(`Failed to start game: HTTP ${res.status} — ${JSON.stringify(res.body)}`);
  }
  return res.body.game_id;
}

async function main() {
  console.log(`Registering ${AGENTS.length} AI agent(s): ${AGENTS.map((a) => a.display_name).join(', ')}`);
  const agentIds = [];
  for (const agent of AGENTS) {
    agentIds.push(await registerAgent(agent));
  }
  console.log('Starting game...');
  const gameId = await startGame(agentIds);
  console.log(`Game ID: ${gameId}`);
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
