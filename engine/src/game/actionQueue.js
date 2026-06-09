'use strict';

/**
 * ActionQueue - manages the betting round queue state.
 *
 * Tracks: current_bet, min_raise, last_full_raise_by, betting_reopened,
 * agents_who_may_still_act, agents_locked_in, all_ins_this_round.
 */
class ActionQueue {
  /**
   * @param {string[]} agentsInOrder - agents in betting order for this round
   * @param {number} currentBet - initial bet (e.g. BB amount for pre-flop)
   * @param {number} minRaise - minimum raise increment
   * @param {Set<string>} [alreadyLockedIn] - agents who posted blinds and acted (e.g., BB has option)
   */
  constructor(agentsInOrder, currentBet = 0, minRaise = 0, alreadyLockedIn = new Set()) {
    this.currentBet = currentBet;
    this.minRaise = minRaise || currentBet; // min raise is at least the BB
    this.lastFullRaiseBy = null;
    this.bettingReopened = currentBet === 0; // if no bet, all can act freely

    // Queue of agents who may still act
    this.queue = agentsInOrder.filter((a) => !alreadyLockedIn.has(a));
    // Agents who have acted and are locked in (called/checked at current bet)
    this.lockedIn = new Set(alreadyLockedIn);
    // All-in agents this round
    this.allInsThisRound = new Set();
    // Track contributions this round (relative to start of betting round)
    this.contributions = new Map();
    for (const a of agentsInOrder) {
      this.contributions.set(a, 0);
    }
    // Set initial contributions for locked-in agents (blinds)
    // These will be set externally via setContribution

    // Active agents (not folded, not all-in)
    this.activeAgents = new Set(agentsInOrder);
    // Folded agents
    this.foldedAgents = new Set();
  }

  /**
   * Set a contribution (used to initialize blind contributions).
   */
  setContribution(agentId, amount) {
    this.contributions.set(agentId, amount);
  }

  /**
   * Returns the next agent who should act, or null if betting is closed.
   */
  nextToAct() {
    while (this.queue.length > 0) {
      const next = this.queue[0];
      // Skip folded or all-in agents that ended up in queue
      if (this.foldedAgents.has(next) || this.allInsThisRound.has(next)) {
        this.queue.shift();
        continue;
      }
      return next;
    }
    return null;
  }

  /**
   * Process a FOLD action.
   */
  processFold(agentId) {
    this._assertTurn(agentId);
    this.queue.shift();
    this.foldedAgents.add(agentId);
    this.activeAgents.delete(agentId);
  }

  /**
   * Process a CHECK action (only legal if currentBet == 0 or agent has already matched).
   * Returns true if legal, false if it should be treated as fold.
   */
  processCheck(agentId) {
    this._assertTurn(agentId);
    const agentContrib = this.contributions.get(agentId) || 0;
    if (this.currentBet > agentContrib) {
      // Illegal check - treat as fold
      this.processFold(agentId);
      return false;
    }
    this.queue.shift();
    this.lockedIn.add(agentId);
    return true;
  }

  /**
   * Process a CALL action.
   * @param {agentId} agentId
   * @param {number} actualAmount - the actual chips moved (may be less if all-in)
   * @param {boolean} isAllIn - whether agent went all-in to call
   */
  processCall(agentId, actualAmount, isAllIn) {
    this._assertTurn(agentId);
    this.queue.shift();
    const prev = this.contributions.get(agentId) || 0;
    this.contributions.set(agentId, prev + actualAmount);

    if (isAllIn) {
      this.allInsThisRound.add(agentId);
      this.activeAgents.delete(agentId);
    } else {
      this.lockedIn.add(agentId);
    }
  }

  /**
   * Process a RAISE or ALL-IN full raise action.
   * @param {string} agentId
   * @param {number} totalBetAmount - agent's total bet this round (cumulative)
   * @param {boolean} isAllIn
   * @param {boolean} isFullRaise - true if raise >= minRaise (reopens betting)
   */
  processRaise(agentId, totalBetAmount, isAllIn, isFullRaise) {
    this._assertTurn(agentId);
    this.queue.shift();

    const prevContrib = this.contributions.get(agentId) || 0;
    const raiseAmount = totalBetAmount - this.currentBet;
    this.contributions.set(agentId, totalBetAmount);

    if (isAllIn) {
      this.allInsThisRound.add(agentId);
      this.activeAgents.delete(agentId);
    }

    if (isFullRaise) {
      // Update min raise to the raise increment
      this.minRaise = totalBetAmount - this.currentBet;
      this.currentBet = totalBetAmount;
      this.lastFullRaiseBy = agentId;
      this.bettingReopened = true;

      // All agents who were locked in (except the raiser and all-ins) go back in queue
      const toRequeue = Array.from(this.lockedIn).filter(
        (a) => !this.foldedAgents.has(a) && !this.allInsThisRound.has(a) && a !== agentId,
      );
      this.lockedIn.clear();
      if (!isAllIn) this.lockedIn.add(agentId); // raiser is now locked in themselves
      // Rebuild queue: put previously locked-in agents back, in original order
      // We append them since original order is lost - put them at end
      // Actually we need to maintain order. We'll append toRequeue in their natural order.
      // The queue is empty now (we shifted raiser). toRequeue agents go back.
      this.queue.push(...toRequeue);
    } else {
      // Partial all-in - does NOT reopen betting
      this.currentBet = Math.max(this.currentBet, totalBetAmount);
      // Don't requeue locked-in agents
    }
  }

  /**
   * Whether betting is closed (queue empty or only all-ins remain).
   */
  isBettingClosed() {
    return this.nextToAct() === null;
  }

  /**
   * How many active (non-folded, non-all-in) agents are left.
   */
  activeCount() {
    return Array.from(this.activeAgents).filter(
      (a) => !this.foldedAgents.has(a) && !this.allInsThisRound.has(a),
    ).length;
  }

  /**
   * All agents still in the hand (not folded).
   */
  agentsInHand() {
    return Array.from(this.activeAgents).filter((a) => !this.foldedAgents.has(a));
  }

  /**
   * Get the amount an agent needs to call to match current_bet.
   */
  amountToCall(agentId) {
    const contrib = this.contributions.get(agentId) || 0;
    return Math.max(0, this.currentBet - contrib);
  }

  _assertTurn(agentId) {
    if (this.queue[0] !== agentId) {
      throw new Error(`Not ${agentId}'s turn. Expected ${this.queue[0]}`);
    }
  }

  getState() {
    return {
      currentBet: this.currentBet,
      minRaise: this.minRaise,
      lastFullRaiseBy: this.lastFullRaiseBy,
      bettingReopened: this.bettingReopened,
      queue: this.queue.slice(),
      lockedIn: Array.from(this.lockedIn),
      allInsThisRound: Array.from(this.allInsThisRound),
      foldedAgents: Array.from(this.foldedAgents),
    };
  }
}

module.exports = { ActionQueue };
