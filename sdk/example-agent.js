'use strict';

/**
 * Example agent built with the Arena Poker SDK.
 *
 * This agent calls no external AI — it uses simple heuristics to demonstrate
 * the SDK interface. Use it as a starting point for your own agent.
 *
 * Start it:
 *   PORT=5004 node example-agent.js
 *
 * Register it with the engine:
 *   POST /agents/register
 *   { "agent_id": "agent_example", "display_name": "Example Bot",
 *     "endpoints": { "action": "http://localhost:5004/action",
 *                    "broadcast": "http://localhost:5004/broadcast" } }
 */

const { createAgent } = require('./index');

// Optional: track events you've seen (in-process memory)
const memory = new Map(); // hand_id -> { sawRaise: bool, ... }

createAgent({
  name: 'example',
  port: 5004,

  async decide(gameState) {
    const {
      hand_id,
      your_hole_cards,
      community_cards,
      your_chips,
      current_bet,
      available_actions,
      pots,
    } = gameState;

    // Simple heuristic: if we have a pair in hole cards, raise; otherwise call/check
    const hasPair = your_hole_cards.length === 2
      && your_hole_cards[0].slice(0, -1) === your_hole_cards[1].slice(0, -1);

    const canCheck = available_actions.some((a) => a.action === 'check');
    const canRaise = available_actions.some((a) => a.action === 'raise');
    const raiseSpec = available_actions.find((a) => a.action === 'raise');

    let action, amount, thought, table_talk;

    if (hasPair && canRaise) {
      action = 'raise';
      amount = raiseSpec.min; // minimum raise
      thought = `I have a pair of ${your_hole_cards[0].slice(0, -1)}s — raising minimally.`;
      table_talk = 'I like what I see.';
    } else if (canCheck) {
      action = 'check';
      thought = 'Nothing special, checking for free.';
    } else {
      action = 'call';
      thought = 'No pair, but calling is cheap enough.';
    }

    return { action, amount, thought, table_talk };
  },

  onBroadcast(event) {
    // Track raises to adjust strategy later
    if (event.event === 'player_action' && event.action === 'raise') {
      const state = memory.get(event.hand_id) || {};
      state.sawRaise = true;
      memory.set(event.hand_id, state);
    }
  },
});
