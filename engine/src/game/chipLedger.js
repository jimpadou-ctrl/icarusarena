'use strict';

/**
 * ChipLedger - single source of truth for chip tracking during a game.
 * Tracks per-agent: chipsTotal (start of hand), chipsAvailable, chipsInPotThisHand.
 */
class ChipLedger {
  constructor() {
    // agentId -> { chipsTotal, chipsAvailable, chipsInPotThisHand }
    this.agents = new Map();
  }

  /**
   * Register an agent with their starting chip count.
   */
  registerAgent(agentId, chips) {
    this.agents.set(agentId, {
      chipsTotal: chips,
      chipsAvailable: chips,
      chipsInPotThisHand: 0,
    });
  }

  /**
   * Begin a new hand: snapshot chipsTotal = chipsAvailable, reset hand counters.
   */
  beginHand() {
    for (const state of this.agents.values()) {
      state.chipsTotal = state.chipsAvailable;
      state.chipsInPotThisHand = 0;
    }
  }

  /**
   * Move chips from agent to pot.
   * Returns the actual amount moved (capped at chipsAvailable).
   */
  moveChipsToPot(agentId, amount) {
    const state = this.getAgent(agentId);
    const actual = Math.min(amount, state.chipsAvailable);
    state.chipsAvailable -= actual;
    state.chipsInPotThisHand += actual;
    return actual;
  }

  /**
   * Award chips to an agent (from pot wins).
   */
  awardChips(agentId, amount) {
    const state = this.getAgent(agentId);
    state.chipsAvailable += amount;
  }

  /**
   * Get current state for an agent.
   */
  getAgent(agentId) {
    const state = this.agents.get(agentId);
    if (!state) throw new Error(`Unknown agent: ${agentId}`);
    return state;
  }

  getChipsAvailable(agentId) {
    return this.getAgent(agentId).chipsAvailable;
  }

  getChipsInPotThisHand(agentId) {
    return this.getAgent(agentId).chipsInPotThisHand;
  }

  getChipsTotal(agentId) {
    return this.getAgent(agentId).chipsTotal;
  }

  /**
   * Returns snapshot of all agents: [{ agentId, chipsAvailable, chipsTotal, chipsInPotThisHand }]
   */
  snapshot() {
    return Array.from(this.agents.entries()).map(([agentId, state]) => ({
      agentId,
      chipsAvailable: state.chipsAvailable,
      chipsTotal: state.chipsTotal,
      chipsInPotThisHand: state.chipsInPotThisHand,
    }));
  }

  /**
   * Remove an agent (they've been eliminated).
   */
  removeAgent(agentId) {
    this.agents.delete(agentId);
  }

  /**
   * Returns all agent IDs currently tracked.
   */
  agentIds() {
    return Array.from(this.agents.keys());
  }
}

module.exports = { ChipLedger };
