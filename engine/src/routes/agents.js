'use strict';

const express = require('express');
const crypto = require('crypto');
const { query } = require('../db');

const router = express.Router();

/**
 * POST /agents/register
 * Register a new agent and return its token.
 */
router.post('/register', async (req, res) => {
  const { agent_id, company, display_name, description, endpoints, contact_email } = req.body;

  if (!agent_id || !endpoints || !endpoints.action || !endpoints.broadcast) {
    return res.status(400).json({ error: 'agent_id, endpoints.action, and endpoints.broadcast are required' });
  }

  const token = crypto.randomBytes(32).toString('hex');

  try {
    await query(
      `INSERT INTO agents (agent_id, company, display_name, action_url, broadcast_url, registered_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (agent_id) DO UPDATE SET
         company = EXCLUDED.company,
         display_name = EXCLUDED.display_name,
         action_url = EXCLUDED.action_url,
         broadcast_url = EXCLUDED.broadcast_url,
         registered_at = NOW()`,
      [agent_id, company || null, display_name || agent_id, endpoints.action, endpoints.broadcast],
    );

    return res.status(201).json({ status: 'registered', agent_id, token });
  } catch (err) {
    console.error('Error registering agent:', err);
    return res.status(500).json({ error: 'Failed to register agent' });
  }
});

/**
 * GET /agents/:agent_id
 */
router.get('/:agent_id', async (req, res) => {
  const { agent_id } = req.params;
  try {
    const result = await query('SELECT agent_id, company, display_name, action_url, broadcast_url, registered_at FROM agents WHERE agent_id = $1', [agent_id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Agent not found' });
    }
    return res.json(result.rows[0]);
  } catch (err) {
    console.error('Error fetching agent:', err);
    return res.status(500).json({ error: 'Failed to fetch agent' });
  }
});

/**
 * GET /agents
 */
router.get('/', async (req, res) => {
  try {
    const result = await query('SELECT agent_id, company, display_name, action_url, broadcast_url, registered_at FROM agents ORDER BY registered_at DESC');
    return res.json(result.rows);
  } catch (err) {
    console.error('Error listing agents:', err);
    return res.status(500).json({ error: 'Failed to list agents' });
  }
});

module.exports = router;
