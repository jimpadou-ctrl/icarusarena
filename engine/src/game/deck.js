'use strict';

const SUITS = ['s', 'h', 'd', 'c']; // spades, hearts, diamonds, clubs
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];

/**
 * Creates and returns a new shuffled 52-card deck.
 * Cards are represented as strings, e.g. "Ah", "Ks", "Tc", "2d".
 */
function createDeck() {
  const deck = [];
  for (const rank of RANKS) {
    for (const suit of SUITS) {
      deck.push(rank + suit);
    }
  }
  const seed = generateSeed(deck.length);
  return { cards: shuffle(deck, seed), seed };
}

/**
 * Fisher-Yates shuffle, returns a new array.
 */
function shuffle(array, seed) {
  const arr = array.slice();
  // Use the seed values to replay the exact same shuffle for audit purposes
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(seed[i] * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function generateSeed(length) {
  const values = [];
  for (let i = 0; i < length; i++) {
    values.push(Math.random());
  }
  return values;
}

/**
 * Deck object that tracks dealt cards.
 */
class Deck {
  constructor() {
    const { cards, seed } = createDeck();
    this.cards = cards;
    this.seed = seed; // stored for audit: reproduces exact shuffle
    this.index = 0;
    this.dealtCards = new Set();
  }

  /**
   * Deal one card from the deck.
   */
  deal() {
    if (this.index >= this.cards.length) {
      throw new Error('Deck is empty');
    }
    const card = this.cards[this.index++];
    this.dealtCards.add(card);
    return card;
  }

  /**
   * Deal n cards.
   */
  dealN(n) {
    const result = [];
    for (let i = 0; i < n; i++) {
      result.push(this.deal());
    }
    return result;
  }

  /**
   * Burn one card (discard without tracking in a meaningful way).
   */
  burn() {
    if (this.index >= this.cards.length) {
      throw new Error('Deck is empty');
    }
    this.index++;
  }

  cardsRemaining() {
    return this.cards.length - this.index;
  }
}

/**
 * Parse a card string into { rank, suit, rankValue }.
 * rankValue: 2=2, ..., 9=9, T=10, J=11, Q=12, K=13, A=14
 */
function parseCard(card) {
  const rank = card.slice(0, -1);
  const suit = card.slice(-1);
  const rankValue = rankToValue(rank);
  return { rank, suit, rankValue };
}

function rankToValue(rank) {
  const map = {
    '2': 2, '3': 3, '4': 4, '5': 5, '6': 6,
    '7': 7, '8': 8, '9': 9, 'T': 10,
    'J': 11, 'Q': 12, 'K': 13, 'A': 14,
  };
  return map[rank];
}

module.exports = { Deck, parseCard, rankToValue, SUITS, RANKS };
