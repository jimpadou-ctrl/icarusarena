'use strict';

const fs = require('fs');
const path = require('path');
const { query } = require('./db');

async function migrate() {
  const sqlFile = path.join(__dirname, 'migrations', '001_schema.sql');
  const sql = fs.readFileSync(sqlFile, 'utf8');

  console.log('Running database migrations...');
  try {
    await query(sql);
    console.log('Migrations complete.');
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }
  process.exit(0);
}

migrate();
