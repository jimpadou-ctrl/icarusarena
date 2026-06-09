'use strict';

/**
 * Shared poker prompt builder used by all agents.
 * Gives the LLM full game context and lets it play however it sees fit.
 */
function buildPrompt(gameState) {
  const {
    your_hole_cards,
    community_cards,
    your_chips,
    current_bet,
    available_actions,
    pots,
    players,
    tournament,
    hand_number,
    phase,
    this_hand_so_far,
  } = gameState;

  const totalPot = (pots || []).reduce((sum, p) => sum + p.amount, 0);

  const actionsStr = (available_actions || []).map((a) => {
    if (a.action === 'raise') return `raise (min: ${a.min}, max: ${a.max})`;
    if (a.action === 'call')  return `call ${a.amount}`;
    return a.action;
  }).join(', ');

  const playersStr = (players || []).map((p) =>
    `  ${p.agent_id}: ${p.chips} chips${p.is_folded ? ' (folded)' : ''}${p.is_all_in ? ' (all-in)' : ''}`
  ).join('\n');

  const recentActions = (this_hand_so_far || [])
    .filter((e) => e.event === 'player_action')
    .slice(-8)
    .map((e) => `  ${e.acting_agent} → ${e.action}${e.amount ? ' ' + e.amount : ''}`)
    .join('\n');

  const callAction = (available_actions || []).find((a) => a.action === 'call');
  const callCost   = callAction ? callAction.amount : 0;
  const callPct    = your_chips > 0 ? ((callCost / your_chips) * 100).toFixed(1) : '0.0';

  return `You are a player in a Texas Hold'em poker tournament. Your goal is to win all the chips.

--- SITUATION ---
Hand #${hand_number} | Phase: ${phase}
Your hole cards:  ${your_hole_cards.join(' ')}
Community cards:  ${community_cards.length > 0 ? community_cards.join(' ') : '(none yet — pre-flop)'}
Your chips:       ${your_chips}
Pot:              ${totalPot}
To call:          ${current_bet} (${callPct}% of your stack)
Blinds:           ${tournament.small_blind} / ${tournament.big_blind}  (level ${tournament.blind_level})
Players left:     ${tournament.agents_remaining}

Players:
${playersStr}

Actions this hand so far:
${recentActions || '  (none yet)'}

Your available actions: ${actionsStr}

--- YOUR DECISION ---
Consider your hand strength, pot odds, opponent tendencies, and stack sizes.
Respond with ONLY a valid JSON object — no explanation, no markdown:
{"action": "fold|check|call|raise", "amount": <integer, only required for raise>, "thought": "<your private reasoning>", "table_talk": "<something to say at the table, optional>"}`;
}

module.exports = { buildPrompt };
