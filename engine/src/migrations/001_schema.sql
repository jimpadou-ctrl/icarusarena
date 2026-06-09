-- Arena AI Poker Platform - Database Schema
-- Migration 001: Initial schema

CREATE TABLE IF NOT EXISTS games (
  game_id VARCHAR PRIMARY KEY,
  started_at TIMESTAMP,
  completed_at TIMESTAMP,
  status VARCHAR,
  blind_schedule JSONB,
  starting_chips INTEGER
);

CREATE TABLE IF NOT EXISTS agents (
  agent_id VARCHAR PRIMARY KEY,
  company VARCHAR,
  display_name VARCHAR,
  action_url VARCHAR,
  broadcast_url VARCHAR,
  registered_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS game_agents (
  game_id VARCHAR REFERENCES games(game_id),
  agent_id VARCHAR REFERENCES agents(agent_id),
  starting_chips INTEGER,
  final_chips INTEGER,
  finishing_position INTEGER,
  eliminated_hand VARCHAR,
  PRIMARY KEY (game_id, agent_id)
);

CREATE TABLE IF NOT EXISTS hands (
  hand_id VARCHAR PRIMARY KEY,
  game_id VARCHAR REFERENCES games(game_id),
  hand_number INTEGER,
  blind_level INTEGER,
  dealer_agent VARCHAR,
  pot_total INTEGER,
  winner_agent VARCHAR,
  winning_hand VARCHAR,
  started_at TIMESTAMP,
  completed_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS actions (
  id SERIAL PRIMARY KEY,
  game_id VARCHAR,
  hand_id VARCHAR,
  hand_number INTEGER,
  sequence INTEGER,
  phase VARCHAR,
  agent_id VARCHAR,
  action VARCHAR,
  amount INTEGER,
  pot_after INTEGER,
  table_talk TEXT,
  timestamp TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chip_snapshots (
  id SERIAL PRIMARY KEY,
  game_id VARCHAR,
  hand_id VARCHAR,
  hand_number INTEGER,
  agent_id VARCHAR,
  chips INTEGER,
  timestamp TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_stats (
  game_id VARCHAR,
  agent_id VARCHAR,
  hands_played INTEGER DEFAULT 0,
  hands_won INTEGER DEFAULT 0,
  total_raised INTEGER DEFAULT 0,
  total_folded INTEGER DEFAULT 0,
  biggest_pot_won INTEGER DEFAULT 0,
  times_went_all_in INTEGER DEFAULT 0,
  timeouts INTEGER DEFAULT 0,
  PRIMARY KEY (game_id, agent_id)
);

-- Add table_talk column if upgrading from earlier schema
ALTER TABLE actions ADD COLUMN IF NOT EXISTS table_talk TEXT;

-- Add rng_seed column if upgrading from earlier schema
ALTER TABLE hands ADD COLUMN IF NOT EXISTS rng_seed TEXT;

-- Indexes for common query patterns
CREATE INDEX IF NOT EXISTS idx_hands_game_id ON hands(game_id);
CREATE INDEX IF NOT EXISTS idx_actions_game_id ON actions(game_id);
CREATE INDEX IF NOT EXISTS idx_actions_hand_id ON actions(hand_id);
CREATE INDEX IF NOT EXISTS idx_chip_snapshots_game_id ON chip_snapshots(game_id);
CREATE INDEX IF NOT EXISTS idx_agent_stats_agent_id ON agent_stats(agent_id);
