#!/usr/bin/env node
// Wipes ALL users, posts, drafts, sessions (keeps schema + the 10 fixed categories) and local uploads.
// Usage: node tools/reset-db.js --yes     (uses DATABASE_URL, or the local dev Postgres). Does NOT clear Supabase Storage.
const fs = require('fs');
const path = require('path');
const { db, init, close, UPLOAD_DIR } = require('../src/db');
(async () => {
  if (!process.argv.includes('--yes')) { console.log('This deletes every user and post. Re-run with --yes to confirm.'); process.exit(1); }
  await init();
  for (const t of ['conversations', 'poll_nominations', 'prediction_weeks', 'reports', 'users', 'communities', 'centers', 'geocache', 'capture_drafts', 'sessions']) await db.run(`DELETE FROM ${t}`); // users cascades to posts, follows, likes, comments, prefs...
  await db.run("DELETE FROM interests WHERE kind = 'subject'");
  for (const f of fs.existsSync(UPLOAD_DIR) ? fs.readdirSync(UPLOAD_DIR) : []) if (f !== '.gitkeep') fs.rmSync(path.join(UPLOAD_DIR, f), { force: true, recursive: true });
  console.log('Feedessa reset: all users/posts/uploads removed.');
  await close();
})().catch((e) => { console.error(e.message); process.exit(1); });
