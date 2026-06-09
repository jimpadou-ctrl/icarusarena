'use strict';

/**
 * BroadcastSystem - sends events to all agents and spectators.
 *
 * Agent broadcasts: fire-and-forget via webhookClient.broadcastToAll().
 * Spectator broadcasts: synchronous via spectatorServer.broadcast().
 */
class BroadcastSystem {
  /**
   * @param {WebhookClient} webhookClient
   * @param {SpectatorServer|null} spectatorServer
   */
  constructor(webhookClient, spectatorServer) {
    this.webhookClient = webhookClient;
    this.spectatorServer = spectatorServer;
  }

  /**
   * Broadcast an event to all registered agents and connected spectators.
   * Agent delivery is fire-and-forget (non-blocking).
   * @param {object} event - the event payload
   */
  async broadcast(event) {
    // Forward to WebSocket spectators synchronously (in-process, cheap)
    if (this.spectatorServer) {
      this.spectatorServer.broadcast(event);
    }

    // Fire-and-forget to all agent broadcast URLs
    if (this.webhookClient) {
      this.webhookClient.broadcastToAll(event);
    }
  }

  /**
   * Update the spectator server reference (used when server is created after BroadcastSystem).
   */
  setSpectatorServer(spectatorServer) {
    this.spectatorServer = spectatorServer;
  }
}

module.exports = { BroadcastSystem };
