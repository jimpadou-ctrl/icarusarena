'use strict';

/**
 * Side pot algorithm.
 *
 * Input:
 *   contributions: Map<agentId, totalChipsCommittedThisHand>
 *   foldedAgents: Set<agentId>  (folded players are not eligible for any pot)
 *   allInAgents:  Set<agentId>  (all-in players cap eligibility at their contribution level)
 *
 * Output: Array of { amount, eligibleAgents: agentId[] }, ordered main pot first.
 */
function calculateSidePots(contributions, foldedAgents, allInAgents) {
  // Build list of { agentId, amount } for all contributors
  const players = Array.from(contributions.entries()).map(([agentId, amount]) => ({
    agentId,
    amount,
  }));

  if (players.length === 0) return [];

  // Collect the distinct all-in levels (caps)
  // Non-all-in players have no cap (Infinity)
  const allInLevels = players
    .filter((p) => allInAgents.has(p.agentId) && !foldedAgents.has(p.agentId))
    .map((p) => p.amount)
    .filter((v, i, a) => a.indexOf(v) === i)
    .sort((a, b) => a - b);

  const pots = [];
  let prevLevel = 0;

  for (const level of allInLevels) {
    const contribution = level - prevLevel;
    if (contribution <= 0) continue;

    // Eligible: players who put in at least 'level' chips and haven't folded
    const eligible = players
      .filter((p) => !foldedAgents.has(p.agentId) && p.amount >= level)
      .map((p) => p.agentId);

    // Total pot at this level: all players (including folded) who contributed >= prevLevel
    // but we still collect from folded players (their chips go into the pot, just they're not eligible)
    const potSize = players.reduce((sum, p) => {
      const contributed = Math.min(p.amount, level) - Math.min(p.amount, prevLevel);
      return sum + Math.max(0, contributed);
    }, 0);

    if (potSize > 0) {
      pots.push({ amount: potSize, eligibleAgents: eligible });
    }

    prevLevel = level;
  }

  // Remaining chips from everyone (above all all-in levels)
  const remaining = players.reduce((sum, p) => {
    return sum + Math.max(0, p.amount - prevLevel);
  }, 0);

  if (remaining > 0) {
    const eligible = players
      .filter((p) => !foldedAgents.has(p.agentId) && p.amount > prevLevel)
      .map((p) => p.agentId);
    pots.push({ amount: remaining, eligibleAgents: eligible });
  }

  // Merge pots with identical eligible sets
  return mergePots(pots);
}

/**
 * Merge any pots that have the exact same eligible agents set.
 */
function mergePots(pots) {
  const merged = [];
  for (const pot of pots) {
    const key = pot.eligibleAgents.slice().sort().join(',');
    const existing = merged.find(
      (p) => p.eligibleAgents.slice().sort().join(',') === key,
    );
    if (existing) {
      existing.amount += pot.amount;
    } else {
      merged.push({ amount: pot.amount, eligibleAgents: pot.eligibleAgents.slice() });
    }
  }
  return merged;
}

/**
 * Resolve pots given a ranking of eligible agents per pot.
 *
 * potResults: Array of {
 *   pot: { amount, eligibleAgents },
 *   winners: agentId[]   // tied winners share the pot
 * }
 * dealerLeftOrder: agentId[] in order left of dealer (for odd chip assignment)
 *
 * Returns Map<agentId, chipsWon>
 */
function resolvePots(potResults, dealerLeftOrder) {
  const awards = new Map();

  for (const { pot, winners } of potResults) {
    if (!winners || winners.length === 0) continue;

    const share = Math.floor(pot.amount / winners.length);
    const remainder = pot.amount % winners.length;

    for (const w of winners) {
      awards.set(w, (awards.get(w) || 0) + share);
    }

    // Odd chips go to the player(s) closest left of dealer
    if (remainder > 0) {
      // Find first winner in dealerLeftOrder
      let oddChipRecipient = null;
      for (const agentId of dealerLeftOrder) {
        if (winners.includes(agentId)) {
          oddChipRecipient = agentId;
          break;
        }
      }
      // Fallback if dealerLeftOrder doesn't include winners
      if (!oddChipRecipient) oddChipRecipient = winners[0];
      awards.set(oddChipRecipient, (awards.get(oddChipRecipient) || 0) + remainder);
    }
  }

  return awards;
}

/**
 * Calculate total chips in all pots.
 */
function totalPotAmount(pots) {
  return pots.reduce((sum, p) => sum + p.amount, 0);
}

module.exports = { calculateSidePots, resolvePots, totalPotAmount, mergePots };
