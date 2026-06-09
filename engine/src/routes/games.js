'use strict';

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { query } = require('../db');
const { GameOrchestrator } = require('../game/gameOrchestrator');
const { WebhookClient } = require('../network/webhookClient');
const { BroadcastSystem } = require('../network/broadcastSystem');

const router = express.Router();

// In-memory store of running/completed games for status queries
const activeGames = new Map(); // gameId -> GameOrchestrator

/**
 * POST /games/start
 * Body: { agent_ids: ['agent_A', 'agent_B', ...] }
 */
router.post('/start', async (req, res) => {
  const { agent_ids } = req.body;

  if (!Array.isArray(agent_ids) || agent_ids.length < 2 || agent_ids.length > 9) {
    return res.status(400).json({ error: 'agent_ids must be an array of 2-9 agent IDs' });
  }

  // Fetch agents from DB
  let agentRows;
  try {
    const placeholders = agent_ids.map((_, i) => `$${i + 1}`).join(', ');
    const result = await query(
      `SELECT agent_id, display_name, action_url, broadcast_url FROM agents WHERE agent_id IN (${placeholders})`,
      agent_ids,
    );
    agentRows = result.rows;
  } catch (err) {
    console.error('Error fetching agents:', err);
    return res.status(500).json({ error: 'Failed to fetch agents' });
  }

  if (agentRows.length !== agent_ids.length) {
    const found = agentRows.map((r) => r.agent_id);
    const missing = agent_ids.filter((id) => !found.includes(id));
    return res.status(400).json({ error: `Agents not found: ${missing.join(', ')}` });
  }

  const gameId = uuidv4();

  const agents = agentRows.map((row) => ({
    agentId: row.agent_id,
    displayName: row.display_name,
    actionUrl: row.action_url,
    broadcastUrl: row.broadcast_url,
    token: null, // token is not stored in DB per current schema; extend if needed
  }));

  const spectatorServer = req.app.locals.spectatorServer;

  // Build agent registry for WebhookClient
  const agentRegistry = new Map();
  for (const agent of agents) {
    agentRegistry.set(agent.agentId, {
      actionUrl: agent.actionUrl,
      broadcastUrl: agent.broadcastUrl,
      token: agent.token,
    });
  }

  const webhookClient = new WebhookClient(agentRegistry);
  const broadcastSystem = new BroadcastSystem(webhookClient, spectatorServer);

  const orchestrator = new GameOrchestrator({
    gameId,
    agents,
    db: { query },
    webhookClient,
    broadcastSystem,
  });

  activeGames.set(gameId, orchestrator);

  // Set spectator game state provider for this specific game
  if (spectatorServer) {
    spectatorServer.setGameStateProvider(gameId, () => orchestrator.getStateSnapshot());
  }

  // Start the game in the background
  orchestrator.run().then(() => {
    console.log(`Game ${gameId} completed`);
    activeGames.delete(gameId);
  }).catch((err) => {
    console.error(`Game ${gameId} failed:`, err);
    activeGames.delete(gameId);
  });

  return res.status(202).json({
    game_id: gameId,
    status: 'starting',
    agents: agents.map((a) => ({ agent_id: a.agentId, display_name: a.displayName })),
  });
});

/**
 * POST /games/:game_id/stop
 */
router.post('/:game_id/stop', async (req, res) => {
  const { game_id } = req.params;
  const orchestrator = activeGames.get(game_id);
  if (!orchestrator) {
    return res.status(404).json({ error: 'Game not found or already finished' });
  }
  if (!orchestrator.isRunning) {
    return res.status(400).json({ error: 'Game is not running' });
  }
  await orchestrator.stop();
  activeGames.delete(game_id);
  console.log(`Game ${game_id} stopped by request`);
  return res.json({ game_id, status: 'cancelled' });
});

/**
 * GET /games/:game_id
 */
router.get('/:game_id', async (req, res) => {
  const { game_id } = req.params;

  try {
    const gameResult = await query('SELECT * FROM games WHERE game_id = $1', [game_id]);
    if (gameResult.rows.length === 0) {
      // Check in-memory
      const orchestrator = activeGames.get(game_id);
      if (!orchestrator) {
        return res.status(404).json({ error: 'Game not found' });
      }
      return res.json(orchestrator.getStateSnapshot());
    }

    const game = gameResult.rows[0];
    const agentsResult = await query(
      'SELECT agent_id, final_chips, finishing_position FROM game_agents WHERE game_id = $1',
      [game_id],
    );

    const chipCounts = {};
    for (const row of agentsResult.rows) {
      chipCounts[row.agent_id] = row.final_chips;
    }

    // Merge in-memory state if still running
    const orchestrator = activeGames.get(game_id);
    let status = game.status;
    let handsPlayed = null;
    let blindLevel = null;
    let agentsRemaining = null;

    if (orchestrator) {
      const snap = orchestrator.getStateSnapshot();
      status = snap.status;
      handsPlayed = snap.hand_number;
      blindLevel = snap.blind_level;
      agentsRemaining = snap.agents_remaining;

      // Use live chip counts if game is running
      for (const entry of snap.chip_counts) {
        chipCounts[entry.agent_id] = entry.chips;
      }
    }

    return res.json({
      game_id,
      status,
      agents_remaining: agentsRemaining,
      hands_played: handsPlayed,
      chip_counts: chipCounts,
      blind_level: blindLevel,
      started_at: game.started_at,
      completed_at: game.completed_at,
    });
  } catch (err) {
    console.error('Error fetching game:', err);
    return res.status(500).json({ error: 'Failed to fetch game' });
  }
});

/**
 * GET /games/:game_id/audit
 * Returns the full verifiable record of a game: every hand's RNG seed,
 * community cards, all hole cards, and every action in sequence.
 */
router.get('/:game_id/audit', async (req, res) => {
  const { game_id } = req.params;
  try {
    const gameResult = await query('SELECT * FROM games WHERE game_id = $1', [game_id]);
    if (gameResult.rows.length === 0) {
      return res.status(404).json({ error: 'Game not found' });
    }

    const handsResult = await query(
      `SELECT hand_id, hand_number, blind_level, dealer_agent, pot_total,
              winner_agent, winning_hand, rng_seed, started_at, completed_at
       FROM hands WHERE game_id = $1 ORDER BY hand_number ASC`,
      [game_id],
    );

    const actionsResult = await query(
      `SELECT hand_id, sequence, phase, agent_id, action, amount, pot_after, table_talk, timestamp
       FROM actions WHERE game_id = $1 ORDER BY sequence ASC`,
      [game_id],
    );

    // Group actions by hand
    const actionsByHand = {};
    for (const row of actionsResult.rows) {
      if (!actionsByHand[row.hand_id]) actionsByHand[row.hand_id] = [];
      actionsByHand[row.hand_id].push(row);
    }

    const hands = handsResult.rows.map((h) => ({
      hand_id: h.hand_id,
      hand_number: h.hand_number,
      blind_level: h.blind_level,
      dealer_agent: h.dealer_agent,
      pot_total: h.pot_total,
      winner_agent: h.winner_agent,
      winning_hand: h.winning_hand,
      rng_seed: h.rng_seed ? JSON.parse(h.rng_seed) : null,
      started_at: h.started_at,
      completed_at: h.completed_at,
      actions: actionsByHand[h.hand_id] || [],
    }));

    return res.json({
      game_id,
      status: gameResult.rows[0].status,
      started_at: gameResult.rows[0].started_at,
      completed_at: gameResult.rows[0].completed_at,
      total_hands: handsResult.rows.length,
      hands,
    });
  } catch (err) {
    console.error('Error fetching audit log:', err);
    return res.status(500).json({ error: 'Failed to fetch audit log' });
  }
});

/**
 * GET /games
 */
router.get('/', async (req, res) => {
  try {
    const result = await query(
      'SELECT game_id, started_at, completed_at, status FROM games ORDER BY started_at DESC LIMIT 50',
    );
    return res.json(result.rows);
  } catch (err) {
    console.error('Error listing games:', err);
    return res.status(500).json({ error: 'Failed to list games' });
  }
});

module.exports = router;
