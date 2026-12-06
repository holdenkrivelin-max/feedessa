#!/usr/bin/env node
// Run pending migrations and exit: `npm run migrate` (uses DATABASE_URL, or the local dev Postgres).
// Use as a deploy step with MIGRATE_ON_BOOT=0 on the web service when you run several instances.
process.env.MIGRATE_ON_BOOT = '1';
const { init, close } = require('../src/db');
init().then(() => close()).then(() => { console.log('migrations up to date'); process.exit(0); })
  .catch((e) => { console.error('migration failed:', e.message); process.exit(1); });
