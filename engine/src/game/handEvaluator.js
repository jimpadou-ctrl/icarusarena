'use strict';

const { parseCard } = require('./deck');

// Hand ranks (higher = better)
const HAND_RANKS = {
  HIGH_CARD: 1,
  ONE_PAIR: 2,
  TWO_PAIR: 3,
  THREE_OF_A_KIND: 4,
  STRAIGHT: 5,
  FLUSH: 6,
  FULL_HOUSE: 7,
  FOUR_OF_A_KIND: 8,
  STRAIGHT_FLUSH: 9,
  ROYAL_FLUSH: 10,
};

const HAND_NAMES = {
  1: 'High Card',
  2: 'One Pair',
  3: 'Two Pair',
  4: 'Three of a Kind',
  5: 'Straight',
  6: 'Flush',
  7: 'Full House',
  8: 'Four of a Kind',
  9: 'Straight Flush',
  10: 'Royal Flush',
};

/**
 * Evaluate the best 5-card hand from up to 7 cards.
 * Returns { handRank, handName, score, bestFive }
 * score is a large comparable number (higher is better).
 */
function evaluateBestHand(cards) {
  if (cards.length < 2) {
    throw new Error('Need at least 2 cards');
  }

  const parsed = cards.map(parseCard);

  // Generate all combinations of 5 from the given cards
  const combos = combinations(parsed, 5);
  let best = null;

  for (const combo of combos) {
    const result = evaluateFiveCards(combo);
    if (!best || result.score > best.score) {
      best = result;
    }
  }

  return best;
}

/**
 * Evaluate exactly 5 cards.
 * Returns { handRank, handName, score, bestFive }
 */
function evaluateFiveCards(cards) {
  const sorted = [...cards].sort((a, b) => b.rankValue - a.rankValue);
  const values = sorted.map((c) => c.rankValue);
  const suits = sorted.map((c) => c.suit);

  const isFlush = suits.every((s) => s === suits[0]);
  const isStraight = checkStraight(values);

  // Count occurrences of each rank
  const counts = {};
  for (const v of values) {
    counts[v] = (counts[v] || 0) + 1;
  }

  const countValues = Object.values(counts).sort((a, b) => b - a);
  const groups = Object.entries(counts)
    .map(([v, c]) => ({ value: parseInt(v), count: c }))
    .sort((a, b) => b.count - a.count || b.value - a.value);

  let handRank;
  let tiebreakers;

  if (isFlush && isStraight) {
    const highCard = isStraight === 'wheel' ? 5 : values[0];
    handRank = highCard === 14 ? HAND_RANKS.ROYAL_FLUSH : HAND_RANKS.STRAIGHT_FLUSH;
    tiebreakers = [highCard];
  } else if (countValues[0] === 4) {
    handRank = HAND_RANKS.FOUR_OF_A_KIND;
    const quad = groups.find((g) => g.count === 4).value;
    const kicker = groups.find((g) => g.count !== 4).value;
    tiebreakers = [quad, kicker];
  } else if (countValues[0] === 3 && countValues[1] === 2) {
    handRank = HAND_RANKS.FULL_HOUSE;
    const trip = groups.find((g) => g.count === 3).value;
    const pair = groups.find((g) => g.count === 2).value;
    tiebreakers = [trip, pair];
  } else if (isFlush) {
    handRank = HAND_RANKS.FLUSH;
    tiebreakers = values;
  } else if (isStraight) {
    handRank = HAND_RANKS.STRAIGHT;
    const highCard = isStraight === 'wheel' ? 5 : values[0];
    tiebreakers = [highCard];
  } else if (countValues[0] === 3) {
    handRank = HAND_RANKS.THREE_OF_A_KIND;
    const trip = groups.find((g) => g.count === 3).value;
    const kickers = groups.filter((g) => g.count === 1).map((g) => g.value).sort((a, b) => b - a);
    tiebreakers = [trip, ...kickers];
  } else if (countValues[0] === 2 && countValues[1] === 2) {
    handRank = HAND_RANKS.TWO_PAIR;
    const pairs = groups.filter((g) => g.count === 2).map((g) => g.value).sort((a, b) => b - a);
    const kicker = groups.find((g) => g.count === 1).value;
    tiebreakers = [...pairs, kicker];
  } else if (countValues[0] === 2) {
    handRank = HAND_RANKS.ONE_PAIR;
    const pair = groups.find((g) => g.count === 2).value;
    const kickers = groups.filter((g) => g.count === 1).map((g) => g.value).sort((a, b) => b - a);
    tiebreakers = [pair, ...kickers];
  } else {
    handRank = HAND_RANKS.HIGH_CARD;
    tiebreakers = values;
  }

  // Build a numeric score: handRank * 15^5 + tiebreakers encoded in base-15
  const score = encodeScore(handRank, tiebreakers);

  return {
    handRank,
    handName: HAND_NAMES[handRank],
    score,
    bestFive: cards.map((c) => c.rank + c.suit),
    tiebreakers,
  };
}

/**
 * Check if sorted values (desc) form a straight.
 * Returns false, 'normal', or 'wheel' (A-2-3-4-5).
 */
function checkStraight(values) {
  // Normal straight
  if (
    values[0] - values[1] === 1 &&
    values[1] - values[2] === 1 &&
    values[2] - values[3] === 1 &&
    values[3] - values[4] === 1
  ) {
    return 'normal';
  }
  // Wheel: A-2-3-4-5 (A counted as 1)
  if (values[0] === 14 && values[1] === 5 && values[2] === 4 && values[3] === 3 && values[4] === 2) {
    return 'wheel';
  }
  return false;
}

/**
 * Encode hand rank + tiebreakers into a single comparable number.
 * Uses base-15 encoding (card values 2-14, plus 0 for padding).
 */
function encodeScore(handRank, tiebreakers) {
  // Pad to 5 tiebreakers
  const tb = tiebreakers.slice(0, 5);
  while (tb.length < 5) tb.push(0);

  let score = handRank;
  for (const t of tb) {
    score = score * 15 + t;
  }
  return score;
}

/**
 * Generate all k-combinations of an array.
 */
function combinations(arr, k) {
  const result = [];
  function recurse(start, current) {
    if (current.length === k) {
      result.push([...current]);
      return;
    }
    for (let i = start; i <= arr.length - (k - current.length); i++) {
      current.push(arr[i]);
      recurse(i + 1, current);
      current.pop();
    }
  }
  recurse(0, []);
  return result;
}

/**
 * Determine winners among a list of players at showdown.
 * players: [{ agentId, holeCards: ['Ah','Kd'], isEligible: bool }]
 * communityCards: ['7c','Jh','2s','4d','9h']
 * Returns array of agentIds who have the best hand (ties possible).
 */
function determineWinners(players, communityCards) {
  const eligible = players.filter((p) => p.isEligible);
  if (eligible.length === 0) return [];
  if (eligible.length === 1) return [eligible[0].agentId];

  const evaluated = eligible.map((p) => {
    const allCards = [...p.holeCards, ...communityCards];
    const result = evaluateBestHand(allCards);
    return { agentId: p.agentId, ...result };
  });

  const best = evaluated.reduce((max, cur) => (cur.score > max.score ? cur : max), evaluated[0]);
  const winners = evaluated.filter((e) => e.score === best.score).map((e) => e.agentId);

  return winners;
}

module.exports = {
  evaluateBestHand,
  evaluateFiveCards,
  determineWinners,
  HAND_RANKS,
  HAND_NAMES,
};
