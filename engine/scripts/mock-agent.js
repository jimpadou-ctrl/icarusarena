'use strict';

/**
 * mock-agent.js — spins up N mock poker agent HTTP servers.
 *
 * CLI args:
 *   --agents N   number of agents (default 3, max 9)
 *   --port P     starting port (default 4001)
 */

const http = require('http');

// Parse CLI args
const args = process.argv.slice(2);
function getArg(name, defaultVal) {
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1] !== undefined) return args[idx + 1];
  return defaultVal;
}

const NUM_AGENTS = Math.min(9, Math.max(1, parseInt(getArg('--agents', '3'), 10)));
const START_PORT = parseInt(getArg('--port', '4001'), 10);

const AGENT_NAMES = [
  'AlphaBluff', 'DeepStack', 'NeuralAce', 'PokerBot9000',
  'SkyNet_v2', 'GTO_Ghost', 'RiverRaider', 'BluffMaster', 'AllInAI',
];

/**
 * Choose a random valid action given available_actions from the engine.
 */
function chooseAction(body) {
  const available = body.available_actions || [];

  const hasFold  = available.some((a) => a.action === 'fold');
  const hasCall  = available.some((a) => a.action === 'call');
  const hasRaise = available.some((a) => a.action === 'raise');
  const hasCheck = available.some((a) => a.action === 'check');

  // Weighted random
  const rand = Math.random();

  if (hasRaise && rand < 0.30) {
    const raiseOpt = available.find((a) => a.action === 'raise');
    const min = raiseOpt.min || 0;
    const max = raiseOpt.max || min;
    const amount = Math.floor(min + Math.random() * (max - min));
    return { action: 'raise', amount };
  }

  if (hasCheck && rand < 0.40) {
    return { action: 'check' };
  }

  if (hasCall && rand < 0.80) {
    const callOpt = available.find((a) => a.action === 'call');
    return { action: 'call', amount: callOpt.amount };
  }

  if (hasFold) return { action: 'fold' };
  if (hasCheck) return { action: 'check' };
  if (hasCall) {
    const callOpt = available.find((a) => a.action === 'call');
    return { action: 'call', amount: callOpt.amount };
  }

  return { action: 'fold' };
}

/**
 * Read JSON body from an IncomingMessage.
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

/**
 * Create and start a single mock agent server.
 */
function startAgent(name, port) {
  const server = http.createServer(async (req, res) => {
    const method = req.method;
    const path = req.url.split('?')[0];

    // GET /ping
    if (method === 'GET' && path === '/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', agent: name }));
      return;
    }

    // POST /action
    if (method === 'POST' && path === '/action') {
      const body = await readBody(req);
      const action = chooseAction(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(action));
      return;
    }

    // POST /broadcast
    if (method === 'POST' && path === '/broadcast') {
      const body = await readBody(req);
      const eventType = body.event || 'unknown';
      console.log(`[${name}:${port}] broadcast: ${eventType}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  server.listen(port, () => {
    // Output parsed by setup-and-run.js
    console.log(`AGENT_URL http://localhost:${port} ${name}`);
  });

  server.on('error', (err) => {
    console.error(`[${name}] Failed to start on port ${port}: ${err.message}`);
    process.exit(1);
  });

  return server;
}

// Start all agents
for (let i = 0; i < NUM_AGENTS; i++) {
  const name = AGENT_NAMES[i % AGENT_NAMES.length];
  const port = START_PORT + i;
  startAgent(name, port);
}

console.log(`Started ${NUM_AGENTS} mock agent(s) on ports ${START_PORT}–${START_PORT + NUM_AGENTS - 1}`);
