'use strict';

const { Deck } = require('./deck');
const { ActionQueue } = require('./actionQueue');
const { validateAction } = require('./actionValidator');
const { calculateSidePots, resolvePots, totalPotAmount } = require('./sidePot');
const { determineWinners } = require('./handEvaluator');
const stepController = require('../debug/stepController');

function _sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

const PHASES = [
  'SETUP',
  'BLINDS_POSTED',
  'ANTE_POSTED',
  'HOLE_CARDS_DEALT',
  'PRE_FLOP_BETTING',
  'FLOP_DEALT',
  'FLOP_BETTING',
  'TURN_DEALT',
  'TURN_BETTING',
  'RIVER_DEALT',
  'RIVER_BETTING',
  'SHOWDOWN',
  'HAND_COMPLETE',
];

const ACTION_TIMEOUT_MS = parseInt(process.env.ACTION_TIMEOUT_MS || '30000', 10);

class HandLifecycle {
  constructor(opts) {
    this.gameId = opts.gameId;
    this.handId = opts.handId;
    this.handNumber = opts.handNumber;
    this.blindLevel = opts.blindLevel;
    this.blinds = opts.blinds;
    this.agents = opts.agents;
    this.dealerIndex = opts.dealerIndex;
    this.chipLedger = opts.chipLedger;
    this.webhookClient = opts.webhookClient;
    this.broadcastSystem = opts.broadcastSystem;
    this.db = opts.db;
    this.getNextSequence = opts.getNextSequence;
    this.tournamentContext = opts.tournamentContext;
    this.onStateUpdate = opts.onStateUpdate || (() => {});

    this.phase = 'SETUP';
    this.deck = new Deck();
    this.communityCards = [];
    this.holeCards = new Map();
    this.foldedAgents = new Set();
    this.allInAgents = new Set();
    this.eliminatedThisHand = [];
    this.handLog = [];
    this.pots = [];
    this.contributions = new Map();
    this.contributionsThisRound = new Map();
    this.currentBet = 0;
    this.minRaise = this.blinds.big;
    this.actionQueue = null;
    this.winners = [];
    this.startedAt = new Date();
    this.completedAt = null;
    this.agentTimeouts = opts.agentTimeouts || new Map();

    this.agentOrder = this.agents.map((a) => a.agentId);
  }

  async run() {
    this.chipLedger.beginHand();

    await this._setup();
    await this._postBlindsAndAntes();
    await this._dealHoleCards();
    await this._bettingRound('PRE_FLOP_BETTING');
    if (!this._isHandOver()) {
      await this._dealFlop();
      await this._bettingRound('FLOP_BETTING');
    }
    if (!this._isHandOver()) {
      await this._dealTurn();
      await this._bettingRound('TURN_BETTING');
    }
    if (!this._isHandOver()) {
      await this._dealRiver();
      await this._bettingRound('RIVER_BETTING');
    }
    const showdownResult = await this._showdown();
    const completeResult = await this._completeHand(showdownResult);
    return completeResult;
  }

  async _setup() {
    this._setPhase('SETUP');
    const seedJson = JSON.stringify(this.deck.seed);
    await this.db.query(
      `INSERT INTO hands (hand_id, game_id, hand_number, blind_level, dealer_agent, started_at, rng_seed)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        this.handId,
        this.gameId,
        this.handNumber,
        this.blindLevel,
        this.agents[this.dealerIndex].agentId,
        this.startedAt,
        seedJson,
      ],
    );
  }

  async _postBlindsAndAntes() {
    const { small, big, ante } = this.blinds;
    const agentCount = this.agents.length;

    if (ante > 0) {
      this._setPhase('ANTE_POSTED');
      for (const agent of this.agents) {
        const paid = this.chipLedger.moveChipsToPot(agent.agentId, ante);
        this._addContribution(agent.agentId, paid);
        if (this.chipLedger.getChipsAvailable(agent.agentId) === 0) {
          this.allInAgents.add(agent.agentId);
        }
      }
    }

    this._setPhase('BLINDS_POSTED');

    let sbIndex, bbIndex;
    if (agentCount === 2) {
      sbIndex = this.dealerIndex;
      bbIndex = (this.dealerIndex + 1) % agentCount;
    } else {
      sbIndex = (this.dealerIndex + 1) % agentCount;
      bbIndex = (this.dealerIndex + 2) % agentCount;
    }

    const sbAgent = this.agents[sbIndex].agentId;
    const bbAgent = this.agents[bbIndex].agentId;

    const sbPaid = this.chipLedger.moveChipsToPot(sbAgent, small);
    this._addContribution(sbAgent, sbPaid);
    if (this.chipLedger.getChipsAvailable(sbAgent) === 0) this.allInAgents.add(sbAgent);

    const bbPaid = this.chipLedger.moveChipsToPot(bbAgent, big);
    this._addContribution(bbAgent, bbPaid);
    if (this.chipLedger.getChipsAvailable(bbAgent) === 0) this.allInAgents.add(bbAgent);

    this.currentBet = big;
    this.minRaise = big;

    await this._broadcastEvent({
      event: 'blinds_posted',
      smallBlind: { agentId: sbAgent, amount: sbPaid },
      bigBlind: { agentId: bbAgent, amount: bbPaid },
    });
  }

  async _dealHoleCards() {
    this._setPhase('HOLE_CARDS_DEALT');
    for (const agent of this.agents) {
      const cards = this.deck.dealN(2);
      this.holeCards.set(agent.agentId, cards);
    }
    const holeCardsSnapshot = {};
    for (const a of this.agents) holeCardsSnapshot[a.agentId] = this.holeCards.get(a.agentId);
    this.onStateUpdate({ holeCards: holeCardsSnapshot, phase: 'PRE-FLOP' });

    await this._broadcastEvent({
      event: 'hole_cards_dealt',
      cards: this.agents.map((a) => ({
        agent_id: a.agentId,
        hole_cards: this.holeCards.get(a.agentId),
      })),
    });
  }

  async _bettingRound(phaseName) {
    this._setPhase(phaseName);

    const activePlayers = this.agentOrder.filter(
      (a) => !this.foldedAgents.has(a) && !this.allInAgents.has(a),
    );
    if (activePlayers.length <= 1) return;

    const agentCount = this.agents.length;
    let firstToActIndex;

    if (phaseName === 'PRE_FLOP_BETTING') {
      const bbIndex = this.agents.length === 2
        ? (this.dealerIndex + 1) % agentCount
        : (this.dealerIndex + 2) % agentCount;
      firstToActIndex = (bbIndex + 1) % agentCount;
    } else {
      firstToActIndex = (this.dealerIndex + 1) % agentCount;
    }

    const bettingOrder = [];
    for (let i = 0; i < agentCount; i++) {
      const idx = (firstToActIndex + i) % agentCount;
      const agentId = this.agents[idx].agentId;
      if (!this.foldedAgents.has(agentId) && !this.allInAgents.has(agentId)) {
        bettingOrder.push(agentId);
      }
    }

    this.contributionsThisRound = new Map();
    for (const agentId of this.agentOrder) {
      this.contributionsThisRound.set(agentId, 0);
    }

    let preFlopCurrentBet = 0;
    let lockedIn = new Set();

    if (phaseName === 'PRE_FLOP_BETTING') {
      const agentCount2 = this.agents.length;
      const sbIndex = agentCount2 === 2
        ? this.dealerIndex
        : (this.dealerIndex + 1) % agentCount2;
      const bbIndex = agentCount2 === 2
        ? (this.dealerIndex + 1) % agentCount2
        : (this.dealerIndex + 2) % agentCount2;

      const sbAgent = this.agents[sbIndex].agentId;
      const bbAgent = this.agents[bbIndex].agentId;

      const sbContributed = Math.min(this.blinds.small, this._totalContributed(sbAgent));
      const bbContributed = Math.min(this.blinds.big, this._totalContributed(bbAgent));

      this.contributionsThisRound.set(sbAgent, sbContributed);
      this.contributionsThisRound.set(bbAgent, bbContributed);
      preFlopCurrentBet = this.blinds.big;
    } else {
      preFlopCurrentBet = 0;
    }

    this.currentBet = preFlopCurrentBet;
    this.minRaise = this.blinds.big;

    this.actionQueue = new ActionQueue(
      bettingOrder,
      preFlopCurrentBet,
      this.blinds.big,
      lockedIn,
    );

    for (const [agentId, contrib] of this.contributionsThisRound.entries()) {
      if (contrib > 0) {
        this.actionQueue.setContribution(agentId, contrib);
      }
    }

    while (true) {
      const agentId = this.actionQueue.nextToAct();
      if (!agentId) break;

      const chipsAvailable = this.chipLedger.getChipsAvailable(agentId);
      const agentContribThisRound = this.contributionsThisRound.get(agentId) || 0;
      const amountOwed = Math.max(0, this.actionQueue.currentBet - agentContribThisRound);

      const availableActions = this._buildAvailableActions(
        agentId, chipsAvailable, amountOwed, this.actionQueue,
      );

      await this._broadcastEvent({
        event: 'action_pending',
        agent_id: agentId,
        available_actions: availableActions,
      });
      if (stepController.isStepMode()) {
        await stepController.waitForResume();
      }

      const delayMs = parseInt(process.env.ACTION_DELAY_MS || '0', 10);
      if (delayMs > 0 && !stepController.isFastTrack()) await _sleep(delayMs);

      let rawAction;
      let isTimeout = false;
      try {
        rawAction = await this.webhookClient.requestAction(agentId, {
          game_id: this.gameId,
          hand_id: this.handId,
          hand_number: this.handNumber,
          sequence: this.getNextSequence(),
          phase: phaseName.toLowerCase(),
          your_agent_id: agentId,
          your_hole_cards: this.holeCards.get(agentId) || [],
          community_cards: this.communityCards,
          your_chips: chipsAvailable,
          pots: this.pots.length > 0
            ? this.pots.map((p) => ({ amount: p.amount, eligible_agents: p.eligibleAgents }))
            : [{ amount: this._totalPot(), eligible_agents: this.agentOrder.filter((a) => !this.foldedAgents.has(a)) }],
          current_bet: this.actionQueue.currentBet,
          available_actions: availableActions,
          this_hand_so_far: this._scrubHandLogFor(agentId),
          players: this._buildPlayerList(agentId),
          tournament: this.tournamentContext,
          timeout_ms: ACTION_TIMEOUT_MS,
        });
      } catch (err) {
        isTimeout = err.isTimeout || false;
        if (!isTimeout) isTimeout = true;
        rawAction = null;
      }

      if (isTimeout || !rawAction) {
        const timeouts = this.agentTimeouts.get(agentId) || 0;
        this.agentTimeouts.set(agentId, timeouts + 1);
        if (timeouts + 1 >= 3) {
          await this._broadcastEvent({ event: 'agent_flagged', agentId, reason: 'too_many_timeouts' });
        }
      }

      const validated = validateAction(rawAction, {
        currentBet: this.actionQueue.currentBet,
        agentContribThisRound,
        chipsAvailable,
        minRaise: this.actionQueue.minRaise,
        isTimeout: isTimeout && !rawAction,
      });

      await this._processValidatedAction(agentId, validated, phaseName, rawAction);

      const remaining = this.agentOrder.filter((a) => !this.foldedAgents.has(a));
      if (remaining.length === 1) break;
    }

    this._recalculatePots();
  }

  async _processValidatedAction(agentId, validated, phase, rawAction) {
    const { action, amount, isAllIn } = validated;
    const chipsAvailable = this.chipLedger.getChipsAvailable(agentId);
    const agentContribThisRound = this.contributionsThisRound.get(agentId) || 0;
    const currentBet = this.actionQueue.currentBet;

    let chipsMovedThisAction = 0;
    let finalAction = action;
    let finalAmount = 0;

    switch (action) {
      case 'fold':
        this.actionQueue.processFold(agentId);
        this.foldedAgents.add(agentId);
        finalAction = 'fold';
        finalAmount = 0;
        break;

      case 'check':
        this.actionQueue.processCheck(agentId);
        finalAction = 'check';
        finalAmount = 0;
        break;

      case 'call': {
        const amountOwed = Math.max(0, currentBet - agentContribThisRound);
        const actualPay = Math.min(amountOwed, chipsAvailable);
        const paid = this.chipLedger.moveChipsToPot(agentId, actualPay);
        this._addContribution(agentId, paid);
        this.contributionsThisRound.set(agentId, agentContribThisRound + paid);
        chipsMovedThisAction = paid;
        const allInCall = this.chipLedger.getChipsAvailable(agentId) === 0;
        if (allInCall) this.allInAgents.add(agentId);
        this.actionQueue.processCall(agentId, paid, allInCall);
        finalAction = 'call';
        finalAmount = paid;
        break;
      }

      case 'raise': {
        const totalThisRound = amount;
        const additionalPay = totalThisRound - agentContribThisRound;
        const paid = this.chipLedger.moveChipsToPot(agentId, additionalPay);
        this._addContribution(agentId, paid);
        const newContrib = agentContribThisRound + paid;
        this.contributionsThisRound.set(agentId, newContrib);
        chipsMovedThisAction = paid;

        const agentAllIn = this.chipLedger.getChipsAvailable(agentId) === 0;
        if (agentAllIn) this.allInAgents.add(agentId);

        const isFullRaise = newContrib >= currentBet + this.actionQueue.minRaise;
        this.actionQueue.processRaise(agentId, newContrib, agentAllIn, isFullRaise);
        finalAction = newContrib > currentBet ? 'raise' : 'call';
        finalAmount = paid;
        break;
      }
    }

    const seq = this.getNextSequence();
    const potAfter = this._totalPot();

    const event = {
      event: 'player_action',
      game_id: this.gameId,
      hand_id: this.handId,
      sequence: seq,
      phase: phase.toLowerCase(),
      acting_agent: agentId,
      action: finalAction,
      amount: finalAmount,
      table_talk: (rawAction && rawAction.table_talk) || null,
      pot_after: potAfter,
      chip_counts: this._buildChipCounts(),
      next_to_act: this.actionQueue.nextToAct(),
      timestamp: new Date().toISOString(),
    };

    this.handLog.push(event);
    await this._broadcastEvent(event);

    await this.db.query(
      `INSERT INTO actions (game_id, hand_id, hand_number, sequence, phase, agent_id, action, amount, pot_after, table_talk, timestamp)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())`,
      [this.gameId, this.handId, this.handNumber, seq, phase.toLowerCase(), agentId, finalAction, finalAmount, potAfter, event.table_talk || null],
    );

    await this._updateStats(agentId, finalAction, finalAmount, chipsMovedThisAction);
  }

  async _dealFlop() {
    this._setPhase('FLOP_DEALT');
    this.deck.burn();
    this.communityCards.push(...this.deck.dealN(3));
    this.currentBet = 0;
    this.onStateUpdate({ communityCards: [...this.communityCards], phase: 'FLOP' });
    await this._broadcastPhaseChange('flop', { community_cards: this.communityCards });
  }

  async _dealTurn() {
    this._setPhase('TURN_DEALT');
    this.deck.burn();
    this.communityCards.push(this.deck.deal());
    this.currentBet = 0;
    this.onStateUpdate({ communityCards: [...this.communityCards], phase: 'TURN' });
    await this._broadcastPhaseChange('turn', { community_cards: this.communityCards });
  }

  async _dealRiver() {
    this._setPhase('RIVER_DEALT');
    this.deck.burn();
    this.communityCards.push(this.deck.deal());
    this.currentBet = 0;
    this.onStateUpdate({ communityCards: [...this.communityCards], phase: 'RIVER' });
    await this._broadcastPhaseChange('river', { community_cards: this.communityCards });
  }

  async _showdown() {
    this._setPhase('SHOWDOWN');

    const activePlayers = this.agentOrder.filter((a) => !this.foldedAgents.has(a));

    if (activePlayers.length === 1) {
      const winner = activePlayers[0];
      const totalPot = this._totalPot();
      this.chipLedger.awardChips(winner, totalPot);
      this.winners = [{ agentId: winner, amount: totalPot, handName: 'Last Player Standing' }];
      return { winners: this.winners, chipAwards: new Map([[winner, totalPot]]) };
    }

    const revealedCards = {};
    for (const agentId of activePlayers) {
      revealedCards[agentId] = this.holeCards.get(agentId);
    }

    await this._broadcastEvent({
      event: 'hole_cards_revealed',
      game_id: this.gameId,
      hand_id: this.handId,
      revealed: revealedCards,
      community_cards: this.communityCards,
    });

    this._recalculatePots();

    const chipAwards = new Map();
    const potResults = [];
    const dealerLeftOrder = this._getDealerLeftOrder(activePlayers);

    for (const pot of this.pots) {
      const eligiblePlayers = pot.eligibleAgents
        .filter((a) => !this.foldedAgents.has(a))
        .map((a) => ({
          agentId: a,
          holeCards: this.holeCards.get(a) || [],
          isEligible: true,
        }));

      const potWinners = determineWinners(eligiblePlayers, this.communityCards);
      potResults.push({ pot, winners: potWinners });
    }

    const awards = resolvePots(potResults, dealerLeftOrder);

    for (const [agentId, amount] of awards.entries()) {
      this.chipLedger.awardChips(agentId, amount);
      chipAwards.set(agentId, (chipAwards.get(agentId) || 0) + amount);
    }

    this.winners = Array.from(chipAwards.entries()).map(([agentId, amount]) => ({
      agentId,
      amount,
      handName: this._getHandName(agentId),
    }));

    return { winners: this.winners, chipAwards };
  }

  async _completeHand({ winners, chipAwards }) {
    this._setPhase('HAND_COMPLETE');
    this.completedAt = new Date();

    for (const agentId of this.agentOrder) {
      const chips = this.chipLedger.getChipsAvailable(agentId);
      await this.db.query(
        `INSERT INTO chip_snapshots (game_id, hand_id, hand_number, agent_id, chips, timestamp)
         VALUES ($1, $2, $3, $4, $5, NOW())`,
        [this.gameId, this.handId, this.handNumber, agentId, chips],
      );
    }

    for (const agentId of this.agentOrder) {
      if (this.chipLedger.getChipsAvailable(agentId) === 0) {
        this.eliminatedThisHand.push(agentId);
      }
    }

    const primaryWinner = winners[0];
    await this.db.query(
      `UPDATE hands SET pot_total=$1, winner_agent=$2, winning_hand=$3, completed_at=$4 WHERE hand_id=$5`,
      [
        this._totalPot(),
        primaryWinner ? primaryWinner.agentId : null,
        primaryWinner ? primaryWinner.handName : null,
        this.completedAt,
        this.handId,
      ],
    );

    await this._broadcastEvent({
      event: 'hand_complete',
      game_id: this.gameId,
      hand_id: this.handId,
      hand_number: this.handNumber,
      winners: winners,
      chip_counts: this._buildChipCounts(),
      community_cards: this.communityCards,
      eliminated: this.eliminatedThisHand,
      timestamp: new Date().toISOString(),
    });

    return { winners, chipAwards, eliminatedAgents: this.eliminatedThisHand };
  }

  _setPhase(phase) { this.phase = phase; }

  _isHandOver() {
    const activePlayers = this.agentOrder.filter((a) => !this.foldedAgents.has(a));
    if (activePlayers.length === 1) return true;
    const nonAllIn = activePlayers.filter((a) => !this.allInAgents.has(a));
    return nonAllIn.length === 0;
  }

  _addContribution(agentId, amount) {
    const prev = this.contributions.get(agentId) || 0;
    this.contributions.set(agentId, prev + amount);
  }

  _totalContributed(agentId) { return this.contributions.get(agentId) || 0; }

  _totalPot() {
    let total = 0;
    for (const v of this.contributions.values()) total += v;
    return total;
  }

  _recalculatePots() {
    this.pots = calculateSidePots(this.contributions, this.foldedAgents, this.allInAgents);
    if (this.pots.length === 0) {
      const eligible = this.agentOrder.filter((a) => !this.foldedAgents.has(a));
      this.pots = [{ amount: this._totalPot(), eligibleAgents: eligible }];
    }
  }

  _buildAvailableActions(agentId, chipsAvailable, amountOwed, queue) {
    const actions = [];
    actions.push({ action: 'fold' });

    if (amountOwed === 0) {
      actions.push({ action: 'check' });
    } else {
      const callAmount = Math.min(amountOwed, chipsAvailable);
      actions.push({ action: 'call', amount: callAmount });
    }

    if (chipsAvailable > amountOwed) {
      const minRaiseTo = queue.currentBet + queue.minRaise;
      const agentContrib = this.contributionsThisRound.get(agentId) || 0;
      actions.push({
        action: 'raise',
        min: minRaiseTo,
        max: agentContrib + chipsAvailable,
      });
    }

    return actions;
  }

  _buildPlayerList(forAgentId) {
    return this.agentOrder.map((agentId) => ({
      agent_id: agentId,
      chips: this.chipLedger.getChipsAvailable(agentId),
      is_folded: this.foldedAgents.has(agentId),
      is_all_in: this.allInAgents.has(agentId),
      position: this.agents.findIndex((a) => a.agentId === agentId),
      is_dealer: this.agents[this.dealerIndex].agentId === agentId,
    }));
  }

  _buildChipCounts() {
    return this.agentOrder.map((agentId) => ({
      agent_id: agentId,
      chips: this.chipLedger.getChipsAvailable(agentId),
    }));
  }

  _getDealerLeftOrder(players) {
    const result = [];
    const agentCount = this.agents.length;
    for (let i = 1; i <= agentCount; i++) {
      const idx = (this.dealerIndex + i) % agentCount;
      const agentId = this.agents[idx].agentId;
      if (players.includes(agentId)) result.push(agentId);
    }
    return result;
  }

  _getHandName(agentId) {
    try {
      const { evaluateBestHand } = require('./handEvaluator');
      const allCards = [...(this.holeCards.get(agentId) || []), ...this.communityCards];
      if (allCards.length < 5) return 'Unknown';
      const result = evaluateBestHand(allCards);
      return result.handName;
    } catch {
      return 'Unknown';
    }
  }

  async _broadcastEvent(event) {
    const enriched = {
      ...event,
      game_id: event.game_id || this.gameId,
      hand_id: event.hand_id || this.handId,
      sequence: event.sequence || this.getNextSequence(),
      timestamp: event.timestamp || new Date().toISOString(),
    };
    await this.broadcastSystem.broadcast(enriched);
  }

  async _broadcastPhaseChange(phaseName, extra = {}) {
    await this._broadcastEvent({
      event: 'phase_change',
      phase: phaseName,
      ...extra,
    });
  }

  async _updateStats(agentId, action, amount, chips) {
    try {
      const increments = {
        total_raised: action === 'raise' ? amount : 0,
        total_folded: action === 'fold' ? 1 : 0,
        times_went_all_in: this.allInAgents.has(agentId) ? 1 : 0,
      };

      await this.db.query(
        `INSERT INTO agent_stats (game_id, agent_id, hands_played, total_raised, total_folded, times_went_all_in)
         VALUES ($1, $2, 0, $3, $4, $5)
         ON CONFLICT (game_id, agent_id) DO UPDATE SET
           total_raised = agent_stats.total_raised + $3,
           total_folded = agent_stats.total_folded + $4,
           times_went_all_in = agent_stats.times_went_all_in + $5`,
        [this.gameId, agentId, increments.total_raised, increments.total_folded, increments.times_went_all_in],
      );
    } catch (err) {
      console.error(`[DB] agent_stats update failed for ${agentId}:`, err.message);
    }
  }

  _scrubHandLogFor(agentId) {
    return this.handLog.map((event) => {
      if (event.event === 'hole_cards_dealt') {
        const scrubbed = { ...event };
        if (scrubbed.hole_cards) {
          const own = scrubbed.hole_cards[agentId];
          scrubbed.hole_cards = own ? { [agentId]: own } : {};
        }
        return scrubbed;
      }
      if (event.event === 'hole_cards_revealed') {
        const { revealed: _removed, ...rest } = event;
        return rest;
      }
      return event;
    });
  }
}

module.exports = { HandLifecycle, PHASES };
