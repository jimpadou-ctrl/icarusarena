'use strict';

const { WebSocketServer } = require('ws');

/**
 * SpectatorServer - WebSocket server for real-time game spectation.
 *
 * Clients connect to: wss://host/spectate/:game_id
 * On connect: sends game_state_snapshot for the requested game.
 * Ongoing: receives all broadcast events for that game.
 */
class SpectatorServer {
  /**
   * @param {http.Server} httpServer - the Express HTTP server to attach to
   */
  constructor(httpServer) {
    // Map of gameId -> Set of WebSocket clients
    this.gameClients = new Map();
    // Map of gameId -> state provider function
    this.gameStateProviders = new Map();

    this.wss = new WebSocketServer({ noServer: true });

    // Handle upgrade manually to extract game_id from path
    httpServer.on('upgrade', (request, socket, head) => {
      const match = new URL(request.url, 'http://localhost').pathname.match(/^\/spectate\/(.+)$/);

      if (!match) {
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(request, socket, head, (ws) => {
        const gameId = match[1];
        this.wss.emit('connection', ws, request, gameId);
      });
    });

    this.wss.on('connection', (ws, request, gameId) => {
      // Register client for this game
      if (!this.gameClients.has(gameId)) {
        this.gameClients.set(gameId, new Set());
      }
      this.gameClients.get(gameId).add(ws);

      // Send game state snapshot immediately
      const provider = this.gameStateProviders.get(gameId);
      if (provider) {
        try {
          const snapshot = provider();
          ws.send(JSON.stringify(snapshot));
        } catch (err) {
          // Non-critical
        }
      } else {
        // Send a minimal not-found message
        ws.send(JSON.stringify({
          event: 'error',
          message: `Game ${gameId} not found or not yet started`,
        }));
      }

      ws.on('close', () => {
        const clients = this.gameClients.get(gameId);
        if (clients) {
          clients.delete(ws);
          if (clients.size === 0) this.gameClients.delete(gameId);
        }
      });

      ws.on('error', () => {
        const clients = this.gameClients.get(gameId);
        if (clients) {
          clients.delete(ws);
        }
      });
    });
  }

  /**
   * Broadcast an event to all spectators of a specific game.
   * @param {object} event - must have game_id field
   */
  broadcast(event) {
    const gameId = event.game_id;
    if (!gameId) {
      // Broadcast to all clients across all games (e.g., system events)
      this._broadcastToAll(event);
      return;
    }

    const clients = this.gameClients.get(gameId);
    if (!clients || clients.size === 0) return;

    const message = JSON.stringify(event);
    for (const client of clients) {
      try {
        if (client.readyState === 1 /* OPEN */) {
          client.send(message);
        }
      } catch {
        // Ignore individual send errors
      }
    }
  }

  _broadcastToAll(event) {
    const message = JSON.stringify(event);
    for (const clients of this.gameClients.values()) {
      for (const client of clients) {
        try {
          if (client.readyState === 1) {
            client.send(message);
          }
        } catch { /* ignore */ }
      }
    }
  }

  /**
   * Register a state provider function for a game.
   * Called when a new spectator connects to return the current snapshot.
   * @param {string} gameId
   * @param {function} fn - () => gameStateSnapshot
   */
  setGameStateProvider(gameId, fn) {
    this.gameStateProviders.set(gameId, fn);
  }

  /**
   * Remove the state provider when a game ends.
   */
  removeGameStateProvider(gameId) {
    this.gameStateProviders.delete(gameId);
  }

  /**
   * Get count of spectators for a game.
   */
  spectatorCount(gameId) {
    const clients = this.gameClients.get(gameId);
    return clients ? clients.size : 0;
  }
}

module.exports = { SpectatorServer };
