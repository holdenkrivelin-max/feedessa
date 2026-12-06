// PostgreSQL data layer (pg). Works with any Postgres incl. Supabase (SSL auto-enabled for remote hosts).
//
//  - DATABASE_URL set  -> use it (production / Supabase / Render).
//  - DATABASE_URL unset (development only) -> a local Postgres is started automatically from the
//    `embedded-postgres` devDependency under ./data/pg. Never used when NODE_ENV=production.
//
// SQL is written with named (@name) or positional (?) parameters; this module turns them into $n.
// Two tiny dialect conveniences: "INSERT OR IGNORE INTO" -> "INSERT ... ON CONFLICT DO NOTHING" and LIKE -> ILIKE.
const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');
const CATEGORIES = require('./categories');
const log = require('./log');

types.setTypeParser(20, (v) => parseInt(v, 10)); // COUNT(*) etc. as numbers

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(ROOT, 'uploads'));
const IS_PROD = process.env.NODE_ENV === 'production';

let pool = null;
let devPg = null;
let dbUrl = null;
const features = { trgm: false };

function sslFor(url) {
  const mode = (process.env.DATABASE_SSL || '').toLowerCase();
  if (mode === 'off' || mode === 'disable' || mode === 'false') return false;
  let host = '';
  try { host = new URL(url).hostname; } catch { /* ignore */ }
  if (!mode && ['localhost', '127.0.0.1', '::1', ''].includes(host)) return false;
  return { rejectUnauthorized: false }; // Supabase/Render poolers present certs that Node can't chain by default
}

// Strip sslmode from the URL so our ssl option is the source of truth.
// pg-connection-string currently treats sslmode=require as verify-full, which fails on the
// Supabase pooler's intermediate CA; sslFor() already enables TLS with a relaxed chain check.
function stripSslParams(url) {
  try {
    const u = new URL(url);
    u.searchParams.delete('sslmode');
    u.searchParams.delete('ssl');
    return u.toString();
  } catch { return url; }
}

function translate(sql, params) {
  let s = sql;
  let ignore = false;
  if (/^\s*INSERT\s+OR\s+IGNORE\s+INTO/i.test(s)) { s = s.replace(/INSERT\s+OR\s+IGNORE\s+INTO/i, 'INSERT INTO'); ignore = true; }
  s = s.replace(/\bLIKE\b/g, 'ILIKE');
  const values = [];
  if (Array.isArray(params)) {
    let i = 0;
    s = s.replace(/\?/g, () => { values.push(params[i++]); return '$' + values.length; });
  } else if (params && typeof params === 'object') {
    const idx = {};
    s = s.replace(/@([a-zA-Z_][a-zA-Z0-9_]*)/g, (m, name) => {
      if (!(name in params)) throw new Error('Missing SQL parameter @' + name);
      if (!idx[name]) { values.push(params[name]); idx[name] = values.length; }
      return '$' + idx[name];
    });
  }
  return { text: s, values, ignore };
}

class Executor {
  constructor(q) { this.q = q; }
  async _run(sql, params, { returning } = {}) {
    const t = translate(sql, params);
    let text = t.text;
    if (t.ignore) text += ' ON CONFLICT DO NOTHING';
    if (returning) text += ' RETURNING ' + returning;
    return this.q(text, t.values);
  }
  async all(sql, params) { return (await this._run(sql, params)).rows; }
  async get(sql, params) { return (await this._run(sql, params)).rows[0]; }
  async run(sql, params) { const r = await this._run(sql, params); return { changes: r.rowCount }; }
  async insert(sql, params) { const r = await this._run(sql, params, { returning: 'id' }); return r.rows[0] ? r.rows[0].id : null; }
}

const db = new Executor((text, values) => pool.query(text, values));
db.tx = async (fn) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(new Executor((text, values) => client.query(text, values)));
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  } finally { client.release(); }
};

async function init() {
  let url = process.env.DATABASE_URL;
  if (!url) {
    if (IS_PROD) throw new Error('DATABASE_URL is required in production (e.g. your Supabase Postgres connection string).');
    let dev;
    try { dev = require('../tools/dev-postgres'); } catch (e) { throw new Error('Set DATABASE_URL, or `npm install` (with devDependencies) to use the local dev Postgres. ' + e.message); }
    devPg = dev.start(path.join(DATA_DIR, 'pg'), Number(process.env.DEV_PG_PORT) || 54329);
    await devPg.ensureDb();
    url = devPg.url;
    log.info('db.dev_postgres', { url });
  }
  dbUrl = url;
  // Pool sized for the Supabase pooler: every app instance holds at most DATABASE_POOL_MAX server
  // connections (+1 for the realtime listener). Keep instances x (pool + 1) under the pooler's client limit.
  pool = new Pool({
    connectionString: stripSslParams(url), ssl: sslFor(url),
    max: Number(process.env.DATABASE_POOL_MAX) || 8,
    idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000, keepAlive: true,
    query_timeout: Number(process.env.DATABASE_QUERY_TIMEOUT_MS) || 20000,
    maxUses: 7500, // recycle connections now and then (pooler failovers, memory)
  });
  pool.on('error', (e) => log.error('db.idle_client_error', { err: e.message }));
  if (process.env.MIGRATE_ON_BOOT !== '0') await migrate();
  await seedCategories();
  features.trgm = !!(await db.get("SELECT 1 AS x FROM pg_extension WHERE extname = 'pg_trgm'"));
}
async function seedCategories() {
  // The 10 fixed interest categories are product structure, not demo data.
  for (const c of CATEGORIES) {
    await db.run(`INSERT INTO interests (kind, slug, name, parent_id) VALUES ('category', ?, ?, NULL)
      ON CONFLICT (slug) WHERE kind = 'category' DO UPDATE SET name = EXCLUDED.name`, [c.slug, c.name]);
  }
}

async function migrate() {
  // Transaction-scoped advisory lock (safe behind Supabase's transaction pooler too).
  await db.run('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const dir = path.join(ROOT, 'migrations');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    if (await db.get('SELECT 1 AS x FROM schema_migrations WHERE name = ?', [f])) continue;
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(727274)');
      const done = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [f]);
      if (!done.rowCount) {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        log.info('db.migration_applied', { name: f });
      }
      await client.query('COMMIT');
    } catch (e) { try { await client.query('ROLLBACK'); } catch { /* ignore */ } throw e; }
    finally { client.release(); }
  }
}
async function close() { if (pool) await pool.end(); pool = null; }
const getPool = () => pool;
const getUrl = () => dbUrl;
const sslForUrl = sslFor;
const nowIso = () => new Date().toISOString();

module.exports = { db, init, close, migrate, nowIso, ROOT, DATA_DIR, UPLOAD_DIR, IS_PROD, getPool, getUrl, sslForUrl, stripSslParams, features };
