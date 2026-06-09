'use strict';

/**
 * setup-and-run.js
 *
 * 1. Creates arena_poker DB if needed, runs migrations.
 * 2. Registers N mock agents with the engine.
 * 3. Starts a game.
 * 4. Connects to the WebSocket spectator stream and renders a live ASCII table.
 *
 * CLI args:
 *   --engine-url URL    engine base URL (default http://localhost:3000)
 *   --agents N          number of mock agents (default 3)
 *   --port P            starting port of mock agents (default 4001)
 */

const path = require('path');
const fs = require('fs');
const { Client } = require('pg');
const axios = require('axios');
const WebSocket = require('ws');

// ── CLI args ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function getArg(name, def) {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : def;
}
const ENGINE_URL   = getArg('--engine-url', 'http://localhost:3000');
const NUM_AGENTS   = Math.min(9, Math.max(2, parseInt(getArg('--agents', '3'), 10)));
const START_PORT   = parseInt(getArg('--port', '4001'), 10);
const STEP_MODE    = args.includes('--step');

const AGENT_NAMES = [
  'AlphaBluff', 'DeepStack', 'NeuralAce', 'PokerBot9000',
  'SkyNet_v2', 'GTO_Ghost', 'RiverRaider', 'BluffMaster', 'AllInAI',
];

// ── ANSI helpers ──────────────────────────────────────────────────────────────
const C = {
  reset:       '\x1b[0m',
  bold:        '\x1b[1m',
  dim:         '\x1b[2m',
  strikethrough: '\x1b[9m',
  green:       '\x1b[32m',
  brightGreen: '\x1b[92m',
  red:         '\x1b[31m',
  yellow:      '\x1b[33m',
  cyan:        '\x1b[36m',
  grey:        '\x1b[90m',
};

function colorName(agent) {
  if (agent.eliminated) return `${C.red}${C.strikethrough}${agent.displayName}${C.reset}`;
  if (agent.folded)     return `${C.grey}${C.dim}${agent.displayName}${C.reset}`;
  return `${C.green}${C.bold}${agent.displayName}${C.reset}`;
}

// ── Card rendering ────────────────────────────────────────────────────────────
const SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
function renderCard(card) {
  if (!card) return '__';
  const rank = card.slice(0, -1);
  const suit = SUIT_SYMBOLS[card.slice(-1)] || card.slice(-1);
  return `${rank}${suit}`;
}

// ── State ─────────────────────────────────────────────────────────────────────
const state = {
  gameId: null,
  handNumber: 0,
  blindLevel: 1,
  blindSmall: 50,
  blindBig: 100,
  phase: 'WAITING',
  communityCards: [],
  pot: 0,
  agents: [],        // [{ agentId, displayName, chips, folded, eliminated, role }]
  recentActions: [], // last 5
  agentsTotal: NUM_AGENTS,
  agentsRemaining: NUM_AGENTS,
  lastWinner: null,
  holeCards: {},     // agentId -> ['Ah', 'Kd']
  _pendingAgent: null,
  _fastTrack: false,
};

function updateAgent(agentId, updates) {
  const a = state.agents.find((x) => x.agentId === agentId);
  if (a) Object.assign(a, updates);
}

function pushAction(text) {
  state.recentActions.push(text);
  if (state.recentActions.length > 5) state.recentActions.shift();
}

// ── ASCII table renderer ──────────────────────────────────────────────────────
const WIDTH = 60;

function pad(str, len, align = 'left') {
  // Strip ANSI codes to measure visual length
  const visual = str.replace(/\x1b\[[0-9;]*m/g, '');
  const diff = len - visual.length;
  if (diff <= 0) return str;
  const spaces = ' '.repeat(diff);
  return align === 'right' ? spaces + str : str + spaces;
}

function row(content) {
  // content is already a string; wrap in box chars, ensure total width
  const visual = content.replace(/\x1b\[[0-9;]*m/g, '');
  const inner = WIDTH - 4; // ║ + space + ... + space + ║
  const diff = inner - visual.length;
  const padded = diff > 0 ? content + ' '.repeat(diff) : content;
  return `║ ${padded} ║`;
}

function divider() { return `╠${'═'.repeat(WIDTH - 2)}╣`; }
function top()     { return `╔${'═'.repeat(WIDTH - 2)}╗`; }
function bottom()  { return `╚${'═'.repeat(WIDTH - 2)}╝`; }

function renderTable(flashMsg) {
  const lines = [];
  const inner = WIDTH - 4;

  lines.push(top());

  // Title
  const title = `ARENA POKER  •  ${state.gameId ? state.gameId.slice(0, 13) : '...'}`;
  const titlePad = Math.floor((inner - title.length) / 2);
  lines.push(row(' '.repeat(Math.max(0, titlePad)) + `${C.bold}${title}${C.reset}`));

  const subtitle = `Hand #${state.handNumber}  |  Level ${state.blindLevel}  |  Blinds: ${state.blindSmall}/${state.blindBig}`;
  const subtitlePad = Math.floor((inner - subtitle.length) / 2);
  lines.push(row(' '.repeat(Math.max(0, subtitlePad)) + subtitle));

  lines.push(divider());
  lines.push(row(''));

  // Agent row(s) — up to 3 per visual row
  const CHUNK = 3;
  for (let i = 0; i < state.agents.length; i += CHUNK) {
    const chunk = state.agents.slice(i, i + CHUNK);
    const nameRow   = chunk.map((a) => pad(colorName(a), 18)).join('  ');
    const chipsRow  = chunk.map((a) => pad(`${C.yellow}💰 ${a.chips.toLocaleString()}${C.reset}`, 22)).join('  ');
    const roleRow   = chunk.map((a) => pad(a.role ? `[${a.role}]` : '', 18)).join('  ');
    const statusRow = chunk.map((a) => {
      if (a.eliminated) return pad(`${C.red}ELIMINATED${C.reset}`, 22);
      if (a.folded)     return pad(`${C.grey}FOLDED${C.reset}`, 22);
      return pad(`${C.green}ACTIVE${C.reset}`, 22);
    }).join('  ');

    const cardsRow = chunk.map((a) => {
      const cards = state.holeCards[a.agentId];
      if (cards && cards.length > 0) {
        return pad(`${C.yellow}[${cards.map(renderCard).join(' ')}]${C.reset}`, 22);
      }
      return pad('', 22);
    }).join('  ');

    lines.push(row(nameRow));
    lines.push(row(chipsRow));
    lines.push(row(roleRow));
    lines.push(row(statusRow));
    lines.push(row(cardsRow));
    lines.push(row(''));
  }

  lines.push(divider());

  // Community cards
  const cardStr = [0,1,2,3,4].map((i) => renderCard(state.communityCards[i])).join('  ');
  lines.push(row(`Community:  ${cardStr}`));
  lines.push(row(`Phase:      ${C.cyan}${state.phase}${C.reset}`));
  lines.push(row(`Pot:        ${C.yellow}💰 ${state.pot.toLocaleString()}${C.reset}`));

  lines.push(divider());

  // Recent actions — oldest at top, newest at bottom
  lines.push(row(`Recent actions: ${C.grey}(newest at bottom)${C.reset}`));
  if (state.recentActions.length === 0) {
    lines.push(row('  (none yet)'));
  } else {
    for (let i = 0; i < state.recentActions.length; i++) {
      const isLatest = i === state.recentActions.length - 1;
      const prefix = isLatest ? `${C.bold}▶ ` : '  ';
      lines.push(row(`${prefix}${state.recentActions[i]}${C.reset}`));
    }
  }

  lines.push(divider());

  // Tournament line
  lines.push(row(`Tournament: ${state.agentsRemaining} agent(s) remaining`));

  if (flashMsg) {
    lines.push(divider());
    lines.push(row(`${C.brightGreen}${C.bold}${flashMsg}${C.reset}`));
  }

  if (STEP_MODE) {
    lines.push(divider());
    if (state._fastTrack) {
      lines.push(row(`${C.yellow}⚡ FAST-TRACK  [f] = back to step mode  [Ctrl+C] = quit${C.reset}`));
    } else if (state._pendingAgent) {
      lines.push(row(`${C.cyan}⏸  ${state._pendingAgent}'s turn — [ENTER] advance  [f] fast-track  [Ctrl+C] quit${C.reset}`));
    } else {
      lines.push(row(`${C.grey}[ENTER] advance  [f] fast-track  [Ctrl+C] quit${C.reset}`));
    }
  }

  lines.push(bottom());
  return lines.join('\n');
}

function redraw(flashMsg) {
  process.stdout.write('\x1b[2J\x1b[H'); // clear screen
  console.log(renderTable(flashMsg));
}

// ── Event handlers ────────────────────────────────────────────────────────────
function handleEvent(event) {
  switch (event.event) {
    case 'game_state_snapshot':
      state.handNumber      = event.hand_number || 0;
      state.agentsRemaining = event.agents_remaining || state.agentsRemaining;
      if (event.blind_level) {
        state.blindLevel = event.blind_level.level || state.blindLevel;
        state.blindSmall = event.blind_level.smallBlind || state.blindSmall;
        state.blindBig   = event.blind_level.bigBlind   || state.blindBig;
      }
      // Update chip counts if present
      if (Array.isArray(event.chip_counts)) {
        for (const { agent_id, chips } of event.chip_counts) {
          updateAgent(agent_id, { chips });
        }
      }
      break;

    case 'game_start':
      state.agentsTotal     = (event.agents || []).length;
      state.agentsRemaining = state.agentsTotal;
      // Agents already registered
      break;

    case 'blind_level_change':
      state.blindLevel = event.blind_level;
      state.blindSmall = event.small_blind;
      state.blindBig   = event.big_blind;
      pushAction(`Blinds increased to ${event.small_blind}/${event.big_blind}`);
      break;

    case 'hand_start':
      state.handNumber    = event.hand_number || state.handNumber;
      state.phase         = 'PRE-FLOP';
      state.communityCards = [];
      state.pot           = 0;
      state.lastWinner    = null;
      state.holeCards     = {};
      state._pendingAgent = null;
      // Reset folded status and roles (skip eliminated agents)
      for (const a of state.agents) {
        if (!a.eliminated) { a.folded = false; a.role = ''; }
      }
      // Set roles
      if (event.dealer_agent_id) updateAgent(event.dealer_agent_id, { role: 'DEALER' });
      if (event.small_blind_agent_id) updateAgent(event.small_blind_agent_id, { role: 'SB' });
      if (event.big_blind_agent_id)   updateAgent(event.big_blind_agent_id,   { role: 'BB' });
      // Update chips
      if (Array.isArray(event.chip_counts)) {
        for (const { agent_id, chips } of event.chip_counts) {
          updateAgent(agent_id, { chips });
        }
      }
      break;

    case 'cards_dealt':
    case 'hole_cards_dealt':
      state.phase = 'HOLE CARDS';
      if (Array.isArray(event.cards)) {
        for (const { agent_id, hole_cards } of event.cards) {
          state.holeCards[agent_id] = hole_cards;
        }
      }
      break;

    case 'phase_change':
      if (event.phase === 'flop' || event.new_phase === 'flop') {
        state.phase = 'FLOP';
        state.communityCards = event.community_cards || state.communityCards;
      } else if (event.phase === 'turn' || event.new_phase === 'turn') {
        state.phase = 'TURN';
        state.communityCards = event.community_cards || state.communityCards;
      } else if (event.phase === 'river' || event.new_phase === 'river') {
        state.phase = 'RIVER';
        state.communityCards = event.community_cards || state.communityCards;
      }
      break;

    case 'flop_dealt':
      state.phase = 'FLOP';
      state.communityCards = event.community_cards || state.communityCards;
      break;

    case 'turn_dealt':
      state.phase = 'TURN';
      state.communityCards = event.community_cards || state.communityCards;
      break;

    case 'river_dealt':
      state.phase = 'RIVER';
      state.communityCards = event.community_cards || state.communityCards;
      break;

    case 'hole_cards_revealed': {
      const cards = event.cards || event.revealed || {};
      if (Array.isArray(cards)) {
        for (const { agent_id, hole_cards } of cards) {
          state.holeCards[agent_id] = hole_cards;
        }
      } else {
        for (const [agentId, holeCards] of Object.entries(cards)) {
          state.holeCards[agentId] = holeCards;
        }
      }
      break;
    }

    case 'action_pending': {
      const a = state.agents.find((x) => x.agentId === event.agent_id);
      const name = a ? a.displayName : event.agent_id;
      state._pendingAgent = name;
      redraw(null);
      return;
    }

    case 'action_requested':
      // No visual change needed
      break;

    case 'player_action': {
      state._pendingAgent = null;
      const agentId = event.acting_agent;
      const a = state.agents.find((x) => x.agentId === agentId);
      const name = a ? a.displayName : agentId;
      const chipsBefore = a ? a.chips : 0; // capture BEFORE chip update
      const act = event.action;
      let actionStr = '';
      const hadTag = `${C.grey}(${chipsBefore.toLocaleString()})${C.reset}`;
      if (act === 'fold') {
        updateAgent(agentId, { folded: true });
        actionStr = `${C.grey}${name}${C.reset}  →  FOLDED`;
      } else if (act === 'check') {
        actionStr = `${name}  →  CHECKED`;
      } else if (act === 'call') {
        actionStr = `${name} ${hadTag}  →  CALLED  ${event.amount || ''}`;
      } else if (act === 'raise') {
        actionStr = `${name} ${hadTag}  →  RAISED  ${event.amount || ''}`;
      } else if (act === 'all_in') {
        actionStr = `${C.bold}${name}${C.reset} ${hadTag}  →  ALL-IN  ${event.amount || ''}`;
      } else {
        actionStr = `${name}  →  ${act.toUpperCase()}`;
      }
      pushAction(actionStr);
      // Update pot / chips from event if available
      if (event.pot_after !== undefined) state.pot = event.pot_after;
      if (Array.isArray(event.chip_counts)) {
        for (const { agent_id, chips } of event.chip_counts) {
          updateAgent(agent_id, { chips });
        }
      }
      break;
    }

    case 'betting_round_complete':
      if (event.pot !== undefined) state.pot = event.pot;
      break;

    case 'hand_complete': {
      state.phase = 'SHOWDOWN';
      // Update chips from authoritative chip_counts
      if (Array.isArray(event.chip_counts)) {
        for (const { agent_id, chips } of event.chip_counts) {
          updateAgent(agent_id, { chips });
        }
      }
      const winners = event.winners || [];
      const msgs = [];
      for (const w of winners) {
        const agentId = w.agentId || w.agent_id;
        const a = state.agents.find((x) => x.agentId === agentId);
        const name = a ? a.displayName : agentId;
        const handName = w.handName || w.hand_name || '';
        msgs.push(`${name} wins ${w.amount}${handName ? ` (${handName})` : ''}`);
      }
      state.lastWinner = msgs.join(' | ');
      redraw(`WINNER: ${state.lastWinner}`);
      return;
    }

    case 'agent_eliminated': {
      updateAgent(event.agent_id, { eliminated: true, chips: 0, folded: false });
      state.agentsRemaining = Math.max(0, state.agentsRemaining - 1);
      pushAction(`${C.red}${event.agent_id} ELIMINATED (position ${event.finishing_position})${C.reset}`);
      break;
    }

    case 'game_complete': {
      state.phase = 'COMPLETE';
      const winnerAgent = state.agents.find((a) => a.agentId === event.winner);
      const winnerName  = winnerAgent ? winnerAgent.displayName : event.winner;
      redraw(`🏆 GAME OVER — Winner: ${winnerName} | Total hands: ${event.total_hands}`);
      console.log('\nFinal standings:');
      const positions = event.finishing_positions || {};
      const sorted = Object.entries(positions).sort((a, b) => a[1] - b[1]);
      for (const [agentId, pos] of sorted) {
        const a = state.agents.find((x) => x.agentId === agentId);
        console.log(`  #${pos}  ${a ? a.displayName : agentId}`);
      }
      setTimeout(() => process.exit(0), 3000);
      return;
    }

    default:
      break;
  }

  redraw(state.lastWinner ? `Last winner: ${state.lastWinner}` : null);
}

// ── DB setup ──────────────────────────────────────────────────────────────────
async function setupDatabase() {
  const pgHost     = process.env.PGHOST     || 'localhost';
  const pgPort     = parseInt(process.env.PGPORT || '5432', 10);
  const pgUser     = process.env.PGUSER     || 'postgres';
  const pgPassword = process.env.PGPASSWORD;
  const pgDatabase = process.env.PGDATABASE || 'arena_poker';

  if (!pgPassword) {
    console.error('Error: PGPASSWORD environment variable is required.');
    process.exit(1);
  }

  // Step 1: Connect to default postgres DB to create arena_poker if needed
  const adminClient = new Client({
    host: pgHost, port: pgPort, user: pgUser, password: pgPassword, database: 'postgres',
  });
  await adminClient.connect();

  const existing = await adminClient.query(
    `SELECT 1 FROM pg_database WHERE datname = $1`, [pgDatabase],
  );
  if (existing.rows.length === 0) {
    console.log(`Creating database "${pgDatabase}"...`);
    await adminClient.query(`CREATE DATABASE "${pgDatabase}"`);
  } else {
    console.log(`Database "${pgDatabase}" already exists.`);
  }
  await adminClient.end();

  // Step 2: Run migration SQL
  const sqlPath = path.join(__dirname, '../src/migrations/001_schema.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  const dbClient = new Client({
    host: pgHost, port: pgPort, user: pgUser, password: pgPassword, database: pgDatabase,
  });
  await dbClient.connect();
  console.log('Running migration...');
  await dbClient.query(sql);
  await dbClient.end();
  console.log('Migration complete.');
}

// ── Engine health check ───────────────────────────────────────────────────────
async function waitForEngine() {
  console.log(`Checking engine at ${ENGINE_URL}...`);
  try {
    await axios.get(`${ENGINE_URL}/agents`, { timeout: 3000 });
    console.log('Engine is reachable.');
  } catch (err) {
    console.error(`\nError: Cannot reach engine at ${ENGINE_URL}`);
    console.error('Please start the engine first: npm run dev');
    process.exit(1);
  }
}

// ── Agent registration ────────────────────────────────────────────────────────
async function registerAgents() {
  const registered = [];
  for (let i = 0; i < NUM_AGENTS; i++) {
    const name = AGENT_NAMES[i % AGENT_NAMES.length];
    const port = START_PORT + i;
    const agentId = `mock_${name.toLowerCase()}_${port}`;
    const baseUrl = `http://localhost:${port}`;

    // Ping the mock agent to make sure it's up
    try {
      await axios.get(`${baseUrl}/ping`, { timeout: 2000 });
    } catch {
      console.error(`Mock agent at ${baseUrl} is not responding. Is mock-agent.js running?`);
      process.exit(1);
    }

    await axios.post(`${ENGINE_URL}/agents/register`, {
      agent_id: agentId,
      display_name: name,
      company: 'MockAgentCo',
      endpoints: {
        action:    `${baseUrl}/action`,
        broadcast: `${baseUrl}/broadcast`,
      },
    });

    registered.push({ agentId, displayName: name, chips: 10000 });
    console.log(`Registered agent: ${name} (${agentId}) at ${baseUrl}`);
  }
  return registered;
}

// ── Start game ────────────────────────────────────────────────────────────────
async function startGame(agentIds) {
  const res = await axios.post(`${ENGINE_URL}/games/start`, { agent_ids: agentIds });
  return res.data.game_id;
}

// ── WebSocket spectator ───────────────────────────────────────────────────────
function connectSpectator(gameId) {
  const wsUrl = ENGINE_URL.replace(/^http/, 'ws') + `/spectate/${gameId}`;
  console.log(`Connecting to spectator stream: ${wsUrl}`);

  const ws = new WebSocket(wsUrl);

  ws.on('open', () => {
    console.log('Connected. Waiting for events...');
    setTimeout(() => redraw(null), 500);

    if (STEP_MODE) {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on('data', async (key) => {
        if (key[0] === 3) process.exit(); // Ctrl+C

        if (key[0] === 13 || key[0] === 10) { // Enter — advance one step
          try { await axios.post(`${ENGINE_URL}/debug/resume`); } catch {}
        }

        if (key[0] === 102) { // 'f' — toggle fast-track
          state._fastTrack = !state._fastTrack;
          try {
            if (state._fastTrack) {
              await axios.post(`${ENGINE_URL}/debug/fast`);
              pushAction(`${C.cyan}⚡ Fast-track ON — game running at full speed${C.reset}`);
            } else {
              await axios.post(`${ENGINE_URL}/debug/slow`);
              pushAction(`${C.cyan}⏸  Step mode restored — press ENTER to advance${C.reset}`);
            }
            redraw(null);
          } catch {}
        }
      });
    }
  });

  ws.on('message', (data) => {
    try {
      const event = JSON.parse(data.toString());
      handleEvent(event);
    } catch (err) {
      // Ignore parse errors
    }
  });

  ws.on('close', () => {
    console.log('\nSpectator connection closed.');
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err.message);
  });
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  try {
    await setupDatabase();
    await waitForEngine();

    const agents = await registerAgents();

    // Populate state.agents
    state.agents = agents.map((a) => ({
      agentId:     a.agentId,
      displayName: a.displayName,
      chips:       a.chips,
      folded:      false,
      eliminated:  false,
      role:        '',
    }));

    const agentIds = agents.map((a) => a.agentId);
    const gameId = await startGame(agentIds);
    state.gameId = gameId;
    console.log(`Game started: ${gameId}`);

    connectSpectator(gameId);
  } catch (err) {
    console.error('Fatal error:', err.message);
    process.exit(1);
  }
}

main();
