'use strict';

/**
 * watch-game.js — connect to an existing game as a spectator.
 *
 * Usage:
 *   node scripts/watch-game.js <game_id>
 *   node scripts/watch-game.js <game_id> --step
 *   node scripts/watch-game.js <game_id> --engine-url http://localhost:3000
 */

const axios = require('axios');
const WebSocket = require('ws');

const args = process.argv.slice(2);
function getArg(name, def) {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : def;
}

const GAME_ID     = args.find((a) => !a.startsWith('--'));
const ENGINE_URL  = getArg('--engine-url', 'http://localhost:3000');
const STEP_MODE   = args.includes('--step');

if (!GAME_ID) {
  console.error('Usage: node scripts/watch-game.js <game_id> [--step] [--engine-url URL]');
  process.exit(1);
}

// ── ANSI helpers ──────────────────────────────────────────────────────────────
const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  strikethrough: '\x1b[9m', green: '\x1b[32m', brightGreen: '\x1b[92m',
  red: '\x1b[31m', yellow: '\x1b[33m', cyan: '\x1b[36m', grey: '\x1b[90m',
};

const SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
function renderCard(card) {
  if (!card) return '__';
  return card.slice(0, -1) + (SUIT_SYMBOLS[card.slice(-1)] || card.slice(-1));
}
function colorName(a, isPending) {
  if (a.eliminated) return `${C.red}${C.strikethrough}${a.displayName}${C.reset}`;
  if (a.folded)     return `${C.grey}${C.dim}${a.displayName}${C.reset}`;
  if (isPending)    return `${C.cyan}${C.bold}▶ ${a.displayName}${C.reset}`;
  return `${C.green}${C.bold}${a.displayName}${C.reset}`;
}

// ── State ─────────────────────────────────────────────────────────────────────
const state = {
  gameId: GAME_ID, handNumber: 0, blindLevel: 1, blindSmall: 50, blindBig: 100,
  phase: 'WAITING', communityCards: [], pot: 0,
  agents: [], recentActions: [], agentsRemaining: 0, lastWinner: null,
  holeCards: {}, _pendingAgent: null, _fastTrack: false,
  dealerId: null, sbId: null, bbId: null,
};

function updateAgent(id, u) { const a = state.agents.find((x) => x.agentId === id); if (a) Object.assign(a, u); }
function pushAction(t, table_talk) {
  state.recentActions.push({ text: t, table_talk: table_talk || null });
  if (state.recentActions.length > 5) state.recentActions.shift();
}

// ── Renderer ──────────────────────────────────────────────────────────────────
const WIDTH = 60;
function pad(str, len) {
  const vis = str.replace(/\x1b\[[0-9;]*m/g, '');
  const d = len - vis.length; return d > 0 ? str + ' '.repeat(d) : str;
}
function row(content) {
  const vis = content.replace(/\x1b\[[0-9;]*m/g, '');
  const inner = WIDTH - 4; const d = inner - vis.length;
  return `║ ${d > 0 ? content + ' '.repeat(d) : content} ║`;
}
function divider() { return `╠${'═'.repeat(WIDTH - 2)}╣`; }
function top()     { return `╔${'═'.repeat(WIDTH - 2)}╗`; }
function bottom()  { return `╚${'═'.repeat(WIDTH - 2)}╝`; }

function renderTable(flashMsg) {
  const lines = [];
  const inner = WIDTH - 4;
  lines.push(top());
  const title = `ARENA POKER  •  ${state.gameId.slice(0, 13)}`;
  lines.push(row(' '.repeat(Math.max(0, Math.floor((inner - title.length) / 2))) + `${C.bold}${title}${C.reset}`));
  const sub = `Hand #${state.handNumber}  |  Level ${state.blindLevel}  |  Blinds: ${state.blindSmall}/${state.blindBig}`;
  lines.push(row(' '.repeat(Math.max(0, Math.floor((inner - sub.length) / 2))) + sub));
  lines.push(divider());
  lines.push(row(''));

  for (let i = 0; i < state.agents.length; i += 3) {
    const chunk = state.agents.slice(i, i + 3);
    const pending = state._pendingAgent;
    lines.push(row(chunk.map((a) => {
      const isPending = !a.eliminated && !a.folded && pending && (pending === a.displayName || pending === a.agentId);
      return pad(colorName(a, isPending), isPending ? 20 : 18);
    }).join('  ')));
    lines.push(row(chunk.map((a) => pad(`${C.yellow}💰 ${a.chips.toLocaleString()}${C.reset}`, 22)).join('  ')));
    lines.push(row(chunk.map((a) => {
      const badges = [];
      if (a.agentId === state.dealerId) badges.push('🎯D');
      if (a.agentId === state.sbId)     badges.push('SB');
      if (a.agentId === state.bbId)     badges.push('BB');
      return pad(badges.length ? `${C.dim}${badges.join(' ')}${C.reset}` : '', 18);
    }).join('  ')));
    lines.push(row(chunk.map((a) => {
      if (a.eliminated) return pad(`${C.red}ELIMINATED${C.reset}`, 22);
      if (a.folded)     return pad(`${C.grey}FOLDED${C.reset}`, 22);
      return pad(`${C.green}ACTIVE${C.reset}`, 22);
    }).join('  ')));
    lines.push(row(chunk.map((a) => {
      const cards = state.holeCards[a.agentId];
      return cards && cards.length ? pad(`${C.yellow}[${cards.map(renderCard).join(' ')}]${C.reset}`, 22) : pad('', 22);
    }).join('  ')));
    lines.push(row(''));
  }

  lines.push(divider());
  const cardStr = [0,1,2,3,4].map((i) => renderCard(state.communityCards[i])).join('  ');
  lines.push(row(`Community:  ${cardStr}`));
  lines.push(row(`Phase:      ${C.cyan}${state.phase}${C.reset}`));
  lines.push(row(`Pot:        ${C.yellow}💰 ${state.pot.toLocaleString()}${C.reset}`));
  lines.push(divider());
  lines.push(row(`Recent actions: ${C.grey}(newest at bottom)${C.reset}`));
  if (!state.recentActions.length) {
    lines.push(row('  (none yet)'));
  } else {
    state.recentActions.forEach((a, i) => {
      const latest = i === state.recentActions.length - 1;
      const prefix = latest ? `${C.bold}▶ ` : '  ';
      lines.push(row(`${prefix}${a.text}${C.reset}`));
      if (a.table_talk) {
        lines.push(row(`     ${C.yellow}💬 "${a.table_talk}"${C.reset}`));
      }
    });
  }
  lines.push(divider());
  lines.push(row(`Tournament: ${state.agentsRemaining} agent(s) remaining`));
  if (flashMsg) { lines.push(divider()); lines.push(row(`${C.brightGreen}${C.bold}${flashMsg}${C.reset}`)); }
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

function redraw(flashMsg) { process.stdout.write('\x1b[2J\x1b[H'); console.log(renderTable(flashMsg)); }

// ── Event handler ─────────────────────────────────────────────────────────────
function handleEvent(event) {
  switch (event.event) {
    case 'game_state_snapshot':
      state.agentsRemaining = event.agents_remaining || state.agentsRemaining;
      if (event.hand_number) state.handNumber = event.hand_number;
      if (event.phase)       state.phase = event.phase;
      else if (event.hand_number > 0 && state.phase === 'WAITING') state.phase = 'IN PROGRESS';
      if (event.community_cards) state.communityCards = event.community_cards;
      if (event.pot)         state.pot = event.pot;
      if (event.hole_cards && Object.keys(event.hole_cards).length) {
        state.holeCards = event.hole_cards;
      }
      if (event.blind_level) {
        state.blindLevel = event.blind_level.level || state.blindLevel;
        state.blindSmall = event.blind_level.smallBlind || state.blindSmall;
        state.blindBig   = event.blind_level.bigBlind   || state.blindBig;
      }
      if (Array.isArray(event.chip_counts)) {
        if (!state.agents.length) {
          state.agents = event.chip_counts.map(({ agent_id, chips }) => ({
            agentId: agent_id, displayName: agent_id,
            chips, folded: false, eliminated: false, role: '',
          }));
          state.agentsRemaining = event.chip_counts.length;
        } else {
          for (const { agent_id, chips } of event.chip_counts) updateAgent(agent_id, { chips });
        }
      }
      redraw(null); return;

    case 'game_start':
      state.agentsRemaining = (event.agents || []).length;
      if (!state.agents.length) {
        state.agents = (event.agents || []).map((a) => ({
          agentId: a.agent_id, displayName: a.display_name || a.agent_id,
          chips: a.starting_chips || 10000, folded: false, eliminated: false, role: '',
        }));
      }
      break;

    case 'hand_start':
      state.handNumber = event.hand_number || state.handNumber;
      state.phase = 'PRE-FLOP'; state.communityCards = []; state.pot = 0; state.lastWinner = null;
      state.holeCards = {}; state._pendingAgent = null;
      state.dealerId = event.dealer_agent_id || null;
      state.sbId     = event.small_blind_agent_id || null;
      state.bbId     = event.big_blind_agent_id || null;
      for (const a of state.agents) { if (!a.eliminated) { a.folded = false; } }
      if (Array.isArray(event.chip_counts)) {
        for (const { agent_id, chips } of event.chip_counts) updateAgent(agent_id, { chips });
      }
      break;

    case 'hole_cards_dealt':
    case 'cards_dealt':
      state.phase = 'HOLE CARDS';
      if (Array.isArray(event.cards)) {
        for (const { agent_id, hole_cards } of event.cards) state.holeCards[agent_id] = hole_cards;
      }
      break;

    case 'hole_cards_revealed':
      if (Array.isArray(event.cards)) {
        for (const { agent_id, hole_cards } of event.cards) state.holeCards[agent_id] = hole_cards;
      } else if (event.revealed) {
        for (const [id, cards] of Object.entries(event.revealed)) state.holeCards[id] = cards;
      }
      break;

    case 'phase_change':
      if (event.phase === 'flop'  || event.new_phase === 'flop')  { state.phase = 'FLOP';  state.communityCards = event.community_cards || state.communityCards; }
      if (event.phase === 'turn'  || event.new_phase === 'turn')  { state.phase = 'TURN';  state.communityCards = event.community_cards || state.communityCards; }
      if (event.phase === 'river' || event.new_phase === 'river') { state.phase = 'RIVER'; state.communityCards = event.community_cards || state.communityCards; }
      break;

    case 'blind_level_change':
      state.blindLevel = event.blind_level; state.blindSmall = event.small_blind; state.blindBig = event.big_blind;
      pushAction(`Blinds increased to ${event.small_blind}/${event.big_blind}`);
      break;

    case 'action_pending': {
      state._pendingAgent = event.agent_id;
      redraw(null); return;
    }

    case 'player_action': {
      state._pendingAgent = null;
      const agentId = event.acting_agent;
      const a = state.agents.find((x) => x.agentId === agentId);
      const name = a ? a.displayName : agentId;
      const chipsBefore = a ? a.chips : 0;
      const act = event.action;
      const hadTag = `${C.grey}(${chipsBefore.toLocaleString()})${C.reset}`;
      let str = '';
      if (act === 'fold')   { updateAgent(agentId, { folded: true }); str = `${C.grey}${name}${C.reset}  →  FOLDED`; }
      else if (act === 'check') str = `${name}  →  CHECKED`;
      else if (act === 'call')  str = `${name} ${hadTag}  →  CALLED  ${event.amount || ''}`;
      else if (act === 'raise') str = `${name} ${hadTag}  →  RAISED  ${event.amount || ''}`;
      else if (act === 'all_in') str = `${C.bold}${name}${C.reset} ${hadTag}  →  ALL-IN  ${event.amount || ''}`;
      else str = `${name}  →  ${act.toUpperCase()}`;
      pushAction(str, event.table_talk);
      if (event.pot_after !== undefined) state.pot = event.pot_after;
      if (Array.isArray(event.chip_counts)) {
        for (const { agent_id, chips } of event.chip_counts) updateAgent(agent_id, { chips });
      }
      break;
    }

    case 'hand_complete': {
      state.phase = 'SHOWDOWN';
      if (Array.isArray(event.community_cards) && event.community_cards.length > 0) {
        state.communityCards = event.community_cards;
      }
      if (Array.isArray(event.chip_counts)) {
        for (const { agent_id, chips } of event.chip_counts) updateAgent(agent_id, { chips });
      }
      const msgs = (event.winners || []).map((w) => {
        const id = w.agentId || w.agent_id;
        const a = state.agents.find((x) => x.agentId === id);
        const hn = w.handName || w.hand_name || '';
        return `${a ? a.displayName : id} wins ${w.amount}${hn ? ` (${hn})` : ''}`;
      });
      state.lastWinner = msgs.join(' | ');
      pushAction(`${C.brightGreen}${C.bold}🏆 ${state.lastWinner}${C.reset}`);
      redraw(`WINNER: ${state.lastWinner}`); return;
    }

    case 'agent_eliminated':
      updateAgent(event.agent_id, { eliminated: true, chips: 0, folded: false });
      state.agentsRemaining = Math.max(0, state.agentsRemaining - 1);
      pushAction(`${C.red}${event.agent_id} ELIMINATED (position ${event.finishing_position})${C.reset}`);
      break;

    case 'game_cancelled':
      redraw('Game stopped.');
      console.log('\nGame was cancelled.');
      setTimeout(() => process.exit(0), 3000); return;

    case 'game_complete': {
      const w = state.agents.find((a) => a.agentId === event.winner);
      redraw(`🏆 GAME OVER — Winner: ${w ? w.displayName : event.winner} | Hands: ${event.total_hands}`);
      console.log('\nFinal standings:');
      const pos = event.finishing_positions || {};
      Object.entries(pos).sort((a, b) => a[1] - b[1]).forEach(([id, p]) => {
        const a = state.agents.find((x) => x.agentId === id);
        console.log(`  #${p}  ${a ? a.displayName : id}`);
      });
      setTimeout(() => process.exit(0), 4000); return;
    }

    default: break;
  }
  redraw(state.lastWinner ? `Last winner: ${state.lastWinner}` : null);
}

// ── Connect ───────────────────────────────────────────────────────────────────
async function main() {
  // Fetch registered agents and current game state to pre-populate display
  try {
    const [agentsRes, gameRes] = await Promise.all([
      axios.get(`${ENGINE_URL}/agents`, { timeout: 3000 }),
      axios.get(`${ENGINE_URL}/games/${GAME_ID}`, { timeout: 3000 }),
    ]);

    // Build display name map from all registered agents
    const nameMap = {};
    for (const a of (agentsRes.data || [])) {
      nameMap[a.agent_id] = a.display_name || a.agent_id;
    }

    // Use chip_counts from game state to know who's in this game
    const gameSnap = gameRes.data;
    const chipCounts = gameSnap.chip_counts || {};
    const agentIds = Object.keys(chipCounts);

    if (agentIds.length > 0) {
      state.agents = agentIds.map((id) => ({
        agentId: id,
        displayName: nameMap[id] || id,
        chips: chipCounts[id] || 10000,
        folded: false,
        eliminated: false,
        role: '',
      }));
      state.agentsRemaining = gameSnap.agents_remaining || agentIds.length;
      if (gameSnap.blind_level) {
        state.blindLevel = gameSnap.blind_level.level || state.blindLevel;
        state.blindSmall = gameSnap.blind_level.smallBlind || state.blindSmall;
        state.blindBig   = gameSnap.blind_level.bigBlind   || state.blindBig;
      }
    }
  } catch {
    // Non-fatal — will populate from WebSocket events
  }

  const wsUrl = ENGINE_URL.replace(/^http/, 'ws') + `/spectate/${GAME_ID}`;
  console.log(`Connecting to game ${GAME_ID}...`);
  const ws = new WebSocket(wsUrl);

  ws.on('open', () => {
    console.log('Connected. Waiting for events...');

    if (STEP_MODE) {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on('data', async (key) => {
        if (key[0] === 3) process.exit();
        if (key[0] === 13 || key[0] === 10) {
          try { await axios.post(`${ENGINE_URL}/debug/resume`); } catch {}
        }
        if (key[0] === 102) {
          state._fastTrack = !state._fastTrack;
          try {
            if (state._fastTrack) {
              await axios.post(`${ENGINE_URL}/debug/fast`);
              pushAction(`${C.cyan}⚡ Fast-track ON${C.reset}`);
            } else {
              await axios.post(`${ENGINE_URL}/debug/slow`);
              pushAction(`${C.cyan}⏸  Step mode restored${C.reset}`);
            }
            redraw(null);
          } catch {}
        }
      });
    }
  });

  ws.on('message', (data) => {
    try { handleEvent(JSON.parse(data.toString())); } catch {}
  });

  ws.on('close', () => console.log('\nConnection closed.'));
  ws.on('error', (err) => console.error('WebSocket error:', err.message));
}

main().catch((err) => { console.error(err); process.exit(1); });
