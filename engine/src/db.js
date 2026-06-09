'use strict';

const { Pool } = require('pg');

let pool;

function getPool() {
  if (!pool) {
    if (process.env.DATABASE_URL) {
      pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
      });
    } else {
      pool = new Pool({
        host: process.env.PGHOST || 'localhost',
        port: parseInt(process.env.PGPORT || '5432', 10),
        database: process.env.PGDATABASE || 'arena_poker',
        user: process.env.PGUSER || 'postgres',
        password: process.env.PGPASSWORD || '',
      });
    }

    pool.on('error', (err) => {
      console.error('Unexpected error on idle PostgreSQL client:', err);
    });
  }
  return pool;
}

/**
 * Execute a single query, returning all rows.
 */
async function query(text, params) {
  const client = getPool();
  return client.query(text, params);
}

/**
 * Get a client for transaction use.
 * Caller must call client.release() when done.
 */
async function getClient() {
  return getPool().connect();
}

/**
 * Run a function inside a transaction. Automatically commits or rolls back.
 */
async function withTransaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { query, getClient, withTransaction };
