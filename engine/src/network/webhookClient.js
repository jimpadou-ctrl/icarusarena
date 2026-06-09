'use strict';

const axios = require('axios');

const ACTION_TIMEOUT_MS = parseInt(process.env.ACTION_TIMEOUT_MS || '30000', 10);
const BROADCAST_TIMEOUT_MS = 1000;
const ACTION_RETRY_COUNT = 2;

/**
 * WebhookClient - handles outbound HTTP calls to agent endpoints.
 *
 * For /action: 30000ms timeout (ACTION_TIMEOUT_MS), retry up to 2 times on network error (not on timeout).
 * For /broadcast: 1000ms timeout, fire-and-forget (no await, no retry).
 */
class WebhookClient {
  /**
   * @param {Map<string, { actionUrl, broadcastUrl, token? }>} agentRegistry
   */
  constructor(agentRegistry) {
    this.agentRegistry = agentRegistry || new Map();
  }

  /**
   * Call an agent's /action endpoint.
   * Returns the agent's response body, or throws on unrecoverable failure.
   * On timeout: throws with err.isTimeout = true.
   * On network error: retries up to ACTION_RETRY_COUNT times.
   */
  async requestAction(agentId, payload) {
    const agent = this.agentRegistry.get(agentId);
    if (!agent || !agent.actionUrl) {
      const err = new Error(`No action URL for agent ${agentId}`);
      err.isTimeout = true; // Treat missing URL as timeout to trigger fold/check
      throw err;
    }

    const headers = {
      'Content-Type': 'application/json',
      ...(agent.token ? { Authorization: `Bearer ${agent.token}` } : {}),
    };

    let lastError;
    for (let attempt = 0; attempt <= ACTION_RETRY_COUNT; attempt++) {
      try {
        const response = await axios.post(agent.actionUrl, payload, {
          timeout: ACTION_TIMEOUT_MS,
          headers,
          validateStatus: (status) => status >= 200 && status < 300,
        });
        return response.data;
      } catch (err) {
        lastError = err;

        // Axios timeout → isTimeout, do not retry
        if (err.code === 'ECONNABORTED' || err.message?.includes('timeout')) {
          const timeoutErr = new Error(`Action request timed out for agent ${agentId}`);
          timeoutErr.isTimeout = true;
          throw timeoutErr;
        }

        // On last attempt, propagate error
        if (attempt === ACTION_RETRY_COUNT) {
          break;
        }

        // Brief backoff before retry (100ms, 200ms)
        await _sleep(100 * (attempt + 1));
      }
    }

    throw lastError;
  }

  /**
   * Send a broadcast event to a specific agent's /broadcast endpoint.
   * Fire and forget - does not await, does not retry.
   */
  sendBroadcast(agentId, payload) {
    const agent = this.agentRegistry.get(agentId);
    if (!agent || !agent.broadcastUrl) return;

    const headers = {
      'Content-Type': 'application/json',
      ...(agent.token ? { Authorization: `Bearer ${agent.token}` } : {}),
    };

    // Fire and forget
    axios
      .post(agent.broadcastUrl, payload, { timeout: BROADCAST_TIMEOUT_MS, headers })
      .catch(() => {
        // Silently ignore broadcast failures
      });
  }

  /**
   * Broadcast to all registered agents (fire and forget for each).
   */
  broadcastToAll(payload) {
    for (const agentId of this.agentRegistry.keys()) {
      this.sendBroadcast(agentId, payload);
    }
  }

  /**
   * Register or update an agent's URLs.
   */
  registerAgent(agentId, actionUrl, broadcastUrl, token) {
    this.agentRegistry.set(agentId, { actionUrl, broadcastUrl, token });
  }

  /**
   * Remove an agent from the registry.
   */
  unregisterAgent(agentId) {
    this.agentRegistry.delete(agentId);
  }
}

function _sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { WebhookClient };
