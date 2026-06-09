'use strict';

/**
 * Arena Poker Agent SDK
 *
 * Drop-in base for building a poker agent. Handles the Express server,
 * /ping, /action, /broadcast routes, logging, and timeout safety.
 *
 * Usage:
 *   const { createAgent } = require('../sdk');
 *
 *   createAgent({
 *     name: 'my-agent',
 *     port: 5004,
 *     async decide(gameState) {
 *       // gameState is the full action request payload from the engine
 *       // Return one of:
 *       //   { action: 'fold' }
 *       //   { action: 'check' }
 *       //   { action: 'call' }
 *       //   { action: 'raise', amount: 600 }
 *       //
 *       // Optionally add:
 *       //   thought:     'private reasoning — never shared'
 *       //   table_talk:  'public message visible to all agents'
 *       return { action: 'call' };
 *     },
 *     onBroadcast(event) {
 *       // Optional. Called for every game event broadcast.
 *       // Non-blocking — engine does not wait for your response.
 *     },
 *   });
 */

const express = require('express');
const fs = require('fs');
const path = require('path');

const VALID_ACTIONS = new Set(['fold', 'call', 'check', 'raise']);

/**
 * @param {object} opts
 * @param {string}   opts.name          - Agent name (used in log filenames)
 * @param {number}   [opts.port=5004]   - HTTP port to listen on (overridden by PORT env var)
 * @param {function} opts.decide        - async (gameState) => { action, amount?, thought?, table_talk? }
 * @param {function} [opts.onBroadcast] - (event) => void — called for broadcast events
 * @param {string}   [opts.logDir]      - Directory for log files (default: ./logs)
 */
function createAgent(opts) {
  const { name, decide, onBroadcast } = opts;

  if (!name) throw new Error('Agent name is required');
  if (typeof decide !== 'function') throw new Error('decide(gameState) function is required');

  const PORT = parseInt(process.env.PORT || String(opts.port || 5004), 10);
  const LOG_DIR = opts.logDir || path.join(process.cwd(), 'logs');
  const ACTION_TIMEOUT_MS = parseInt(process.env.ACTION_TIMEOUT_MS || '4500', 10);

  fs.mkdirSync(LOG_DIR, { recursive: true });

  // ── Logging ──────────────────────────────────────────────────────────────
  const gameLogFiles = new Map();

  function getGameLogPath(gameId) {
    if (!gameId) return null;
    if (!gameLogFiles.has(gameId)) {
      gameLogFiles.set(gameId, path.join(LOG_DIR, `${name}-${gameId.slice(0, 8)}.log`));
    }
    return gameLogFiles.get(gameId);
  }

  function log(msg, gameId) {
    const line = `[${new Date().toISOString()}] ${msg}`;
    console.log(line);
    fs.appendFileSync(path.join(LOG_DIR, `${name}.log`), line + '\n');
    const gp = getGameLogPath(gameId);
    if (gp) fs.appendFileSync(gp, line + '\n');
  }

  // ── Action validation ─────────────────────────────────────────────────────
  function sanitizeResponse(raw, availableActions) {
    if (!raw || !VALID_ACTIONS.has(raw.action)) {
      return { action: 'fold' };
    }
    const result = { action: raw.action };
    if (raw.action === 'raise') {
      const raiseSpec = (availableActions || []).find((a) => a.action === 'raise');
      let amount = Number(raw.amount) || 0;
      if (raiseSpec) {
        amount = Math.max(raiseSpec.min ?? amount, Math.min(raiseSpec.max ?? amount, amount));
      }
      result.amount = amount;
    }
    if (raw.thought) result.thought = String(raw.thought);
    if (raw.table_talk) result.table_talk = String(raw.table_talk);
    return result;
  }

  // ── Express server ────────────────────────────────────────────────────────
  const app = express();
  app.use(express.json());

  app.get('/ping', (_req, res) => res.sendStatus(200));

  app.post('/action', async (req, res) => {
    const gameState = req.body;
    const { game_id, hand_number, phase } = gameState;

    log(`[${name}] Hand #${hand_number} | ${phase} | deciding...`, game_id);

    // Race decide() against a safety timeout (slightly under the engine's limit)
    let raw;
    try {
      raw = await Promise.race([
        Promise.resolve(decide(gameState)),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('decide() timed out')), ACTION_TIMEOUT_MS),
        ),
      ]);
    } catch (err) {
      log(`[${name}] Hand #${hand_number} | ${phase} | ERROR: ${err.message} — folding`, game_id);
      return res.json({ action: 'fold' });
    }

    const response = sanitizeResponse(raw, gameState.available_actions);

    const label = response.action === 'raise'
      ? `raise ${response.amount}`
      : response.action;

    if (response.thought)     log(`[${name}] 🧠 ${response.thought}`, game_id);
    if (response.table_talk)  log(`[${name}] 💬 "${response.table_talk}"`, game_id);
    log(`[${name}] Hand #${hand_number} | ${phase} | → ${label}`, game_id);

    return res.json(response);
  });

  app.post('/broadcast', (req, res) => {
    try {
      if (typeof onBroadcast === 'function') onBroadcast(req.body);
    } catch (_) { /* broadcast errors are non-fatal */ }
    res.sendStatus(200);
  });

  app.listen(PORT, () => {
    log(`[${name}] Agent listening on port ${PORT}`);
  });

  return { log };
}

module.exports = { createAgent };
