'use strict';

const { v4: uuidv4 } = require('uuid');
const { ChipLedger } = require('./chipLedger');
const { BlindManager } = require('./blindManager');
const { HandLifecycle } = require('./handLifecycle');

const STARTING_CHIPS = 10000;

/**
 * GameOrchestrator - manages a full tournament from start to finish.
 */
class GameOrchestrator {
  constructor({ gameId, agents, db, webhookClient, broadcastSystem }) {
    this.gameId = gameId;
    this.agents = agents; // [{ agentId, actionUrl, broadcastUrl, displayName }]
    this.db = db;
    this.webhookClient = webhookClient;
    this.broadcastSystem = broadcastSystem;

    this.chipLedger = new ChipLedger();
    this.blindManager = new BlindManager();
    this.sequence = 0;
    this.handNumber = 0;
    this.dealerIndex = 0;
    this.activeAgentIds = agents.map((a) => a.agentId);
    this.finishingPositions = new Map(); // agentId -> finishing position
    this.agentTimeouts = new Map(); // agentId -> timeout count
    this.isRunning = false;
    this.isStopped = false;
    this.startedAt = null;
    this.completedAt = null;
    this.currentHoleCards = {}; // agentId -> [card, card] — kept for snapshot
    this.currentCommunityCards = [];
    this.currentPhase = 'WAITING';
    this.currentPot = 0;
  }

  /**
   * Stop the game immediately — breaks the hand loop after the current hand finishes.
   */
  async stop() {
    this.isStopped = true;
    await this._cancelGame();
  }

  getNextSequence() {
    return ++this.sequence;
  }

  /**
   * Start and run the full tournament.
   */
  async run() {
    this.isRunning = true;
    this.startedAt = new Date();

    // Register chips
    for (const agent of this.agents) {
      this.chipLedger.registerAgent(agent.agentId, STARTING_CHIPS);
    }

    // Persist game record
    await this.db.query(
      `INSERT INTO games (game_id, started_at, status, blind_schedule, starting_chips)
       VALUES ($1, $2, 'running', $3, $4)`,
      [this.gameId, this.startedAt, JSON.stringify(this.blindManager.getSchedule()), STARTING_CHIPS],
    );

    // Initialize agent stats
    for (const agent of this.agents) {
      await this.db.query(
        `INSERT INTO agent_stats (game_id, agent_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [this.gameId, agent.agentId],
      );
      await this.db.query(
        `INSERT INTO game_agents (game_id, agent_id, starting_chips) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [this.gameId, agent.agentId, STARTING_CHIPS],
      );
    }

    await this.broadcastSystem.broadcast({
      event: 'game_start',
      game_id: this.gameId,
      agents: this.agents.map((a) => ({
        agent_id: a.agentId,
        display_name: a.displayName,
        starting_chips: STARTING_CHIPS,
      })),
      blind_schedule: this.blindManager.getSchedule(),
      timestamp: new Date().toISOString(),
    });

    // Main game loop
    while (this.activeAgentIds.length > 1 && !this.isStopped) {
      await this._playHand();
    }

    if (this.isStopped) return;

    await this._completeGame();
    return this._buildResult();
  }

  async _playHand() {
    this.handNumber++;
    this.blindManager.onHandStarted();
    console.log(`[Game ${this.gameId.slice(0,8)}] Hand #${this.handNumber} starting | ${this.activeAgentIds.length} players | Chips: ${this.activeAgentIds.map(id => `${id.replace('agent_','')}:${this.chipLedger.getChipsAvailable(id)}`).join(' ')}`);

    // Advance blind level if needed
    const levelChanged = this.blindManager.advanceIfNeeded();
    if (levelChanged) {
      const level = this.blindManager.getCurrentLevel();
      await this.broadcastSystem.broadcast({
        event: 'blind_level_change',
        game_id: this.gameId,
        sequence: this.getNextSequence(),
        blind_level: level.level,
        small_blind: level.smallBlind,
        big_blind: level.bigBlind,
        ante: level.ante,
        timestamp: new Date().toISOString(),
      });
    }

    const currentLevel = this.blindManager.getCurrentLevel();
    const handId = `hand_${this.gameId}_${String(this.handNumber).padStart(4, '0')}`;

    // Build agent list for this hand (active agents in seat order)
    const handAgents = this.activeAgentIds.map((agentId) => ({
      agentId,
      chips: this.chipLedger.getChipsAvailable(agentId),
    }));

    const agentsRemaining = this.activeAgentIds.length;
    const tournamentContext = {
      blind_level: currentLevel.level,
      small_blind: currentLevel.smallBlind,
      big_blind: currentLevel.bigBlind,
      ante: currentLevel.ante,
      hands_this_level: this.blindManager.handsThisLevel(),
      hands_until_next_level: this.blindManager.handsUntilNextLevel(),
      agents_remaining: agentsRemaining,
      your_finishing_position_if_eliminated_now: agentsRemaining,
    };

    // Broadcast hand start
    await this.broadcastSystem.broadcast({
      event: 'hand_start',
      game_id: this.gameId,
      sequence: this.getNextSequence(),
      hand_id: handId,
      hand_number: this.handNumber,
      blind_level: currentLevel.level,
      dealer_agent_id: this.activeAgentIds[this.dealerIndex % this.activeAgentIds.length],
      small_blind_agent_id: this.activeAgentIds.length === 2
        ? this.activeAgentIds[this.dealerIndex % this.activeAgentIds.length]
        : this.activeAgentIds[(this.dealerIndex + 1) % this.activeAgentIds.length],
      big_blind_agent_id: this.activeAgentIds.length === 2
        ? this.activeAgentIds[(this.dealerIndex + 1) % this.activeAgentIds.length]
        : this.activeAgentIds[(this.dealerIndex + 2) % this.activeAgentIds.length],
      chip_counts: this.activeAgentIds.map((id) => ({
        agent_id: id,
        chips: this.chipLedger.getChipsAvailable(id),
      })),
      timestamp: new Date().toISOString(),
    });

    const hand = new HandLifecycle({
      gameId: this.gameId,
      handId,
      handNumber: this.handNumber,
      blindLevel: currentLevel.level,
      blinds: {
        small: currentLevel.smallBlind,
        big: currentLevel.bigBlind,
        ante: currentLevel.ante,
      },
      agents: handAgents,
      dealerIndex: this.dealerIndex % handAgents.length,
      chipLedger: this.chipLedger,
      webhookClient: this.webhookClient,
      broadcastSystem: this.broadcastSystem,
      db: this.db,
      getNextSequence: () => this.getNextSequence(),
      tournamentContext,
      agentTimeouts: this.agentTimeouts,
      onStateUpdate: (update) => {
        if (update.holeCards)       this.currentHoleCards = update.holeCards;
        if (update.communityCards)  this.currentCommunityCards = update.communityCards;
        if (update.phase)           this.currentPhase = update.phase;
        if (update.pot !== undefined) this.currentPot = update.pot;
      },
    });

    this.currentHoleCards = {};
    this.currentCommunityCards = [];
    this.currentPhase = 'PRE-FLOP';
    const result = await hand.run();

    // Advance dealer position BEFORE removing eliminated agents so the
    // index still refers to the correct seat in the current agent list.
    this.dealerIndex = (this.dealerIndex + 1) % this.activeAgentIds.length;

    // Handle eliminations
    for (const agentId of (result.eliminatedAgents || [])) {
      await this._eliminateAgent(agentId, handId);
    }

    // Re-clamp dealerIndex after possible shrink of activeAgentIds
    if (this.activeAgentIds.length > 0) {
      this.dealerIndex = this.dealerIndex % this.activeAgentIds.length;
    }

    // Update stats: hands_played + hands_won
    for (const agentId of this.activeAgentIds) {
      try {
        await this.db.query(
          `UPDATE agent_stats SET hands_played = hands_played + 1 WHERE game_id=$1 AND agent_id=$2`,
          [this.gameId, agentId],
        );
      } catch (err) { console.error(`[DB] hands_played update failed for ${agentId}:`, err.message); }
    }

    for (const winner of (result.winners || [])) {
      try {
        const potWon = winner.amount || 0;
        await this.db.query(
          `UPDATE agent_stats SET hands_won = hands_won + 1, biggest_pot_won = GREATEST(biggest_pot_won, $3)
           WHERE game_id=$1 AND agent_id=$2`,
          [this.gameId, winner.agentId, potWon],
        );
      } catch (err) { console.error(`[DB] hands_won update failed for ${winner.agentId}:`, err.message); }
    }

    const winners = (result.winners || []).map(w => `${w.agentId}+${w.amount}`).join(', ');
    if (winners) console.log(`[Game ${this.gameId.slice(0,8)}] Hand #${this.handNumber} complete | Winner(s): ${winners}`);

    // Brief pause between hands for spectator experience
    await _sleep(2000);
  }

  async _eliminateAgent(agentId, handId) {
    const position = this.activeAgentIds.length;
    console.log(`[Game ${this.gameId.slice(0,8)}] ${agentId} ELIMINATED — finishing position #${position}`);
    this.finishingPositions.set(agentId, position);
    this.activeAgentIds = this.activeAgentIds.filter((a) => a !== agentId);

    await this.db.query(
      `UPDATE game_agents SET final_chips=0, finishing_position=$3, eliminated_hand=$4
       WHERE game_id=$1 AND agent_id=$2`,
      [this.gameId, agentId, position, handId],
    );

    await this.broadcastSystem.broadcast({
      event: 'agent_eliminated',
      game_id: this.gameId,
      sequence: this.getNextSequence(),
      agent_id: agentId,
      finishing_position: position,
      hand_id: handId,
      timestamp: new Date().toISOString(),
    });
  }

  async _cancelGame() {
    this.completedAt = new Date();
    this.isRunning = false;

    try {
      await this.db.query(
        `UPDATE games SET completed_at=$2, status='cancelled' WHERE game_id=$1`,
        [this.gameId, this.completedAt],
      );
    } catch (err) { console.error(`[DB] game cancelled update failed:`, err.message); }

    await this.broadcastSystem.broadcast({
      event: 'game_cancelled',
      game_id: this.gameId,
      sequence: this.getNextSequence(),
      timestamp: new Date().toISOString(),
    });
  }

  async _completeGame() {
    this.completedAt = new Date();
    this.isRunning = false;

    // Record winner
    const winner = this.activeAgentIds[0];
    if (winner) {
      const finalChips = this.chipLedger.getChipsAvailable(winner);
      this.finishingPositions.set(winner, 1);
      await this.db.query(
        `UPDATE game_agents SET final_chips=$3, finishing_position=1 WHERE game_id=$1 AND agent_id=$2`,
        [this.gameId, winner, finalChips],
      );
    }

    await this.db.query(
      `UPDATE games SET completed_at=$2, status='completed' WHERE game_id=$1`,
      [this.gameId, this.completedAt],
    );

    await this.broadcastSystem.broadcast({
      event: 'game_complete',
      game_id: this.gameId,
      sequence: this.getNextSequence(),
      winner: winner,
      final_chips: winner ? this.chipLedger.getChipsAvailable(winner) : 0,
      finishing_positions: Object.fromEntries(this.finishingPositions),
      total_hands: this.handNumber,
      timestamp: new Date().toISOString(),
    });
  }

  _buildResult() {
    return {
      gameId: this.gameId,
      winner: this.activeAgentIds[0] || null,
      finishingPositions: Object.fromEntries(this.finishingPositions),
      totalHands: this.handNumber,
      startedAt: this.startedAt,
      completedAt: this.completedAt,
    };
  }

  /**
   * Get current game state snapshot (for spectators connecting mid-game).
   */
  getStateSnapshot() {
    const currentLevel = this.blindManager.getCurrentLevel();
    return {
      event: 'game_state_snapshot',
      game_id: this.gameId,
      status: this.isRunning ? 'running' : 'completed',
      hand_number: this.handNumber,
      phase: this.currentPhase,
      blind_level: currentLevel,
      agents_remaining: this.activeAgentIds.length,
      chip_counts: this.chipLedger.snapshot().map((s) => ({
        agent_id: s.agentId,
        chips: s.chipsAvailable,
      })),
      hole_cards: this.currentHoleCards,
      community_cards: this.currentCommunityCards,
      pot: this.currentPot,
      sequence: this.sequence,
      timestamp: new Date().toISOString(),
    };
  }
}

function _sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { GameOrchestrator, STARTING_CHIPS };
