'use strict';

/**
 * list-agents.js
 *
 * Scans agents/<name>/agent.json, filters by ACTIVE_AGENTS env var, and prints
 * one TSV line per active agent:
 *
 *   key<TAB>port<TAB>api_key_env<TAB>dir_name
 *
 * Used by start-game.sh via:
 *   while IFS=$'\t' read -r key port api_key_env dir_name; do ...
 *
 * ACTIVE_AGENTS: comma-separated agent keys, e.g. "claude,openai".
 *                If unset or empty, all discovered agents are included.
 */

const fs   = require('fs');
const path = require('path');

const AGENTS_DIR = __dirname;

const activeRaw  = process.env.ACTIVE_AGENTS || '';
const activeKeys = activeRaw
  ? activeRaw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  : null; // null = all

const entries = fs.readdirSync(AGENTS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => {
    const jsonPath = path.join(AGENTS_DIR, d.name, 'agent.json');
    if (!fs.existsSync(jsonPath)) return null;
    try {
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      return { ...data, dir_name: d.name };
    } catch (e) {
      process.stderr.write(`Warning: could not parse ${jsonPath}: ${e.message}\n`);
      return null;
    }
  })
  .filter(Boolean)
  .sort((a, b) => a.port - b.port);

if (entries.length === 0) {
  process.stderr.write('Error: no agent.json files found under agents/\n');
  process.exit(1);
}

const active = activeKeys
  ? entries.filter((e) => activeKeys.includes(e.key))
  : entries;

for (const a of active) {
  process.stdout.write(`${a.key}\t${a.port}\t${a.api_key_env}\t${a.dir_name}\n`);
}
