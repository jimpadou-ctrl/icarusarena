'use strict';

/**
 * ActionValidator - silently corrects invalid agent actions.
 *
 * All corrections are silent (no error thrown).
 * Returns a normalized action object: { action, amount }
 */

/**
 * Validate and correct an agent's action.
 *
 * @param {object} rawAction - { action, amount } from agent
 * @param {object} context - {
 *   currentBet,    // chips currently owed (absolute, per-round)
 *   agentContribThisRound, // chips agent already put in this round
 *   chipsAvailable,
 *   minRaise,      // minimum raise increment
 *   isTimeout,     // boolean: did agent time out?
 * }
 * @returns {{ action: string, amount: number, corrected: boolean, originalAction: string }}
 */
function validateAction(rawAction, context) {
  const {
    currentBet,
    agentContribThisRound,
    chipsAvailable,
    minRaise,
    isTimeout = false,
  } = context;

  const amountOwed = Math.max(0, currentBet - agentContribThisRound);
  const originalAction = rawAction ? rawAction.action : null;

  // Timeout handling
  if (isTimeout) {
    if (amountOwed === 0) {
      return normalized('check', 0, false, originalAction);
    } else {
      return normalized('fold', 0, true, originalAction);
    }
  }

  // Missing or illegal action type
  const VALID_ACTIONS = ['fold', 'call', 'check', 'raise', 'all_in'];
  if (!rawAction || !VALID_ACTIONS.includes(rawAction.action)) {
    // Treat as fold
    return normalized('fold', 0, true, originalAction);
  }

  const action = rawAction.action;
  let amount = typeof rawAction.amount === 'number' ? rawAction.amount : 0;

  switch (action) {
    case 'fold':
      return normalized('fold', 0, false, originalAction);

    case 'check':
      if (amountOwed > 0) {
        // Check with outstanding bet -> fold
        return normalized('fold', 0, true, originalAction);
      }
      return normalized('check', 0, false, originalAction);

    case 'call': {
      if (amountOwed === 0) {
        // Nothing to call, treat as check
        return normalized('check', 0, true, originalAction);
      }
      if (chipsAvailable <= amountOwed) {
        // All-in call
        return normalized('call', chipsAvailable, false, originalAction, true);
      }
      return normalized('call', amountOwed, false, originalAction);
    }

    case 'raise': {
      // amount here is the total bet amount (total for this round including what agent already put in)
      // We interpret as the raise-to amount (total contribution this round)
      // Or as the additional amount above current bet - spec says "raise amount: 500"
      // Per the payload: { action: "raise", amount: 500 } - this is the total raise-to amount
      // Let's treat amount as the total bet (not the additional amount)
      const totalBet = amount;

      if (chipsAvailable === 0) {
        return normalized('fold', 0, true, originalAction);
      }

      // If agent doesn't have enough chips for the raise, go all-in
      if (totalBet >= chipsAvailable + agentContribThisRound) {
        return normalized('raise', chipsAvailable + agentContribThisRound, false, originalAction, false, true);
      }

      // If raise is below min raise level, treat as call
      const newBet = totalBet;
      const minValidRaise = currentBet + minRaise;
      if (totalBet < minValidRaise) {
        // Below min raise -> call
        if (chipsAvailable <= amountOwed) {
          return normalized('call', chipsAvailable, false, originalAction, true);
        }
        return normalized('call', amountOwed, true, originalAction);
      }

      // Valid raise
      const chipsNeeded = totalBet - agentContribThisRound;
      if (chipsNeeded > chipsAvailable) {
        return normalized('raise', chipsAvailable + agentContribThisRound, false, originalAction, false, true);
      }

      return normalized('raise', totalBet, false, originalAction);
    }

    case 'all_in': {
      const allInTotal = agentContribThisRound + chipsAvailable;
      return normalized('raise', allInTotal, false, originalAction, false, true);
    }

    default:
      return normalized('fold', 0, true, originalAction);
  }
}

function normalized(action, amount, corrected, originalAction, isAllInCall = false, isAllIn = false) {
  return { action, amount, corrected, originalAction, isAllInCall, isAllIn };
}

module.exports = { validateAction };
