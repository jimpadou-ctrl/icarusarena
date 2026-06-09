'use strict';

const http = require('http');
const express = require('express');
const { SpectatorServer } = require('./network/websocketServer');
const agentsRouter = require('./routes/agents');
const gamesRouter = require('./routes/games');
const debugRouter = require('./routes/debug');

const PORT = parseInt(process.env.PORT || '3000', 10);

const app = express();

// Body parsing
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

// Request logging — skip high-frequency spectator pings
app.use((req, _res, next) => {
  if (req.url !== '/health') {
    console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
  }
  next();
});

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Routes
app.use('/agents', agentsRouter);
app.use('/games', gamesRouter);
app.use('/debug', debugRouter);

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Error handler
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Create HTTP server and attach WebSocket spectator server
const httpServer = http.createServer(app);
const spectatorServer = new SpectatorServer(httpServer);

// Make spectatorServer available to route handlers
app.locals.spectatorServer = spectatorServer;

httpServer.listen(PORT, () => {
  console.log(`Arena AI Poker Engine listening on port ${PORT}`);
  console.log(`WebSocket spectator endpoint: ws://localhost:${PORT}/spectate/:game_id`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down...');
  httpServer.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('SIGINT received, shutting down...');
  httpServer.close(() => {
    process.exit(0);
  });
});

module.exports = { app, httpServer };
