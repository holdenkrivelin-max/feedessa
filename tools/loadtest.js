#!/usr/bin/env node
// Load test: the real server (NODE_ENV=production) against a THROWAWAY local Postgres full of synthetic rows.
//   npm run loadtest                     -> writes perf/LOADTEST.md, then deletes the scratch cluster
//   LOAD_SECONDS=30 LOAD_CONNECTIONS=100 npm run loadtest
// Never touches DATABASE_URL from your env; the server it starts listens on PORT (default 3100).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const autocannon = require('autocannon');
const { Pool } = require('pg');
const dev = require('./dev-postgres');
const { seed } = require('./synthetic');

const N = (k, d) => Number(process.env[k]) || d;
const PORT = N('PORT', 3100);
const SECONDS = N('LOAD_SECONDS', 20);
const CONNS = N('LOAD_CONNECTIONS', 50);
const BASE = `http://127.0.0.1:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-load-'));
let server; let pool;

const pct = (arr, p) => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };

function run(title, opts) {
  return new Promise((resolve, reject) => {
    const lat = []; const codes = {}; let bytes = 0;
    // NB: autocannon ignores a top-level `path` option; the path has to be part of `url`.
    const { path: p, ...rest } = opts;
    const inst = autocannon({ url: BASE + p, connections: CONNS, duration: SECONDS, ...rest }, (err, r) => {
      if (err) return reject(err);
      resolve({ title, rps: r.requests.average, total: r.requests.total, p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), errors: r.errors + r.timeouts, non2xx: r.non2xx, codes, avgBytes: lat.length ? bytes / lat.length : 0 });
    });
    inst.on('response', (c, status, b, ms) => { lat.push(ms); bytes += b; codes[status] = (codes[status] || 0) + 1; });
  });
}

async function main() {
  const pgPort = N('LOAD_PG_PORT', 0) || await dev.freePort(56000, 58000);
  const pg = dev.start(path.join(scratch, 'pg'), pgPort);
  await pg.ensureDb();
  const env = {
    ...process.env, NODE_ENV: 'production', PORT: String(PORT), DATABASE_URL: pg.url, DATABASE_SSL: 'off',
    SESSION_SECRET: crypto.randomBytes(24).toString('hex'), COOKIE_SECURE: '0', RATE_LIMIT_DISABLED: '1',
    DATA_DIR: scratch, UPLOAD_DIR: path.join(scratch, 'uploads'), LOG_LEVEL: 'warn', LOG_REQUESTS: '0',
    SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_KEY: '', SUPABASE_BUCKET: '', VISION_API_KEY: '', BECKA_AI_API_KEY: '', GEOCODER_DISABLED: '1', REALTIME_DATABASE_URL: '',
    DATABASE_QUERY_TIMEOUT_MS: '900000',
  };
  const boot = () => new Promise((resolve, reject) => {
    const s = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env, stdio: ['ignore', 'ignore', 'inherit'] });
    s.on('exit', (c) => reject(new Error('server exited ' + c)));
    const t0 = Date.now();
    const tick = async () => {
      try { if ((await fetch(BASE + '/readyz')).ok) return resolve(s); } catch { /* not yet */ }
      if (Date.now() - t0 > 60000) return reject(new Error('server did not become ready'));
      setTimeout(tick, 300);
    };
    tick();
  });
  server = await boot(); // runs the migrations on the empty scratch DB
  pool = new Pool({ connectionString: pg.url, max: 2 });
  console.log(`scratch Postgres :${pgPort}, server :${PORT}; seeding synthetic rows...`);
  await seed({ exec: (sql) => pool.query(sql), get: async (sql) => (await pool.query(sql)).rows[0] }, { posts: N('LOAD_POSTS', 400000) });

  // A load-test account (signup through the API), following exactly what synthetic heavy user #1 follows.
  const un = 'zz_synth_load';
  const r = await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ acceptConduct: true, username: un, email: un + '@example.invalid', password: crypto.randomBytes(12).toString('hex') }) });
  if (!r.ok) throw new Error('signup failed ' + r.status + ' ' + await r.text());
  const cookie = r.headers.get('set-cookie').split(';')[0];
  await pool.query(`INSERT INTO follows (user_id, target_type, target_id)
    SELECT (SELECT id FROM users WHERE username = $1), target_type, target_id FROM follows WHERE user_id = (SELECT id FROM users WHERE username = 'zz_synth_1')`, [un]);
  const follows = (await pool.query('SELECT COUNT(*)::int n FROM follows WHERE user_id = (SELECT id FROM users WHERE username = $1)', [un])).rows[0].n;
  const deep = (await (await fetch(BASE + '/api/feed', { headers: { cookie } })).json());
  if (!deep.posts || !deep.posts.length) throw new Error('feed came back empty');
  const mid = (await pool.query('SELECT id FROM posts ORDER BY id DESC OFFSET 5000 LIMIT 1')).rows[0].id;
  const headers = { cookie, 'accept-encoding': 'br, gzip' };

  const results = [];
  const scen = [
    ['GET /api/feed (first page, 20 posts, header facts)', { path: '/api/feed', headers }],
    ['GET /api/feed?before= (deep page)', { path: '/api/feed?before=' + mid, headers }],
    ['GET /api/feed/updates (new-posts check)', { path: '/api/feed/updates?after=' + mid, headers }],
    ['GET /api/search?q=museum', { path: '/api/search?q=museum', headers }],
    ['GET /healthz (no DB)', { path: '/healthz' }],
    ['GET / (app shell, brotli + ETag)', { path: '/', headers: { 'accept-encoding': 'br, gzip' } }],
  ];
  for (const [title, opts] of scen) {
    process.stdout.write(`${title} ... `);
    // Sanity check that the scenario really exercises the endpoint (not a login page or an error).
    const probe = await fetch(BASE + opts.path, { headers: opts.headers || {} });
    const probeBody = await probe.text();
    if (!probe.ok) throw new Error(`${opts.path} -> ${probe.status} ${probeBody.slice(0, 120)}`);
    if (opts.path.startsWith('/api/feed') && !opts.path.includes('updates') && JSON.parse(probeBody).posts.length !== 20) throw new Error(opts.path + ' did not return a full page');
    const x = await run(title, opts);
    console.log(`${x.rps.toFixed(0)} req/s, ~${(x.avgBytes / 1024).toFixed(1)} KB/resp, p50 ${x.p50.toFixed(1)} ms, p95 ${x.p95.toFixed(1)} ms, p99 ${x.p99.toFixed(1)} ms, non-2xx ${x.non2xx}, errors ${x.errors}`);
    results.push(x);
  }
  const sizes = (await pool.query(`SELECT relname AS t, n_live_tup AS rows FROM pg_stat_user_tables WHERE relname IN ('users','posts','follows','likes','comments') ORDER BY n_live_tup DESC`)).rows;
  const md = `# Load test\n\nGenerated by \`npm run loadtest\` (tools/loadtest.js) on ${new Date().toLocaleDateString('en-CA')}. `
    + `One server process (NODE_ENV=production, default pool of 8, rate limits off) and a throwaway local Postgres on the same `
    + `${os.cpus().length}-vCPU box (${os.cpus()[0].model.trim()}), deleted afterwards. All rows were synthetic.\n\n`
    + `autocannon: ${CONNS} connections, ${SECONDS}s per endpoint, keep-alive. Viewer follows **${follows}** sources.\n\n`
    + `| table | rows |\n|---|---|\n${sizes.map((s) => `| ${s.t} | ${Number(s.rows).toLocaleString('en-US')} |`).join('\n')}\n\n`
    + `| endpoint | req/s | p50 | p95 | p99 | avg response (wire) | non-2xx | errors |\n|---|---|---|---|---|---|---|---|\n`
    + results.map((x) => `| ${x.title} | ${x.rps.toFixed(0)} | ${x.p50.toFixed(1)} ms | ${x.p95.toFixed(1)} ms | ${x.p99.toFixed(1)} ms | ${(x.avgBytes / 1024).toFixed(1)} KB | ${x.non2xx} | ${x.errors} |`).join('\n')
    + `\n\nThese are upper bounds for one instance on a fast local network. On Render free (0.1 CPU, shared) expect roughly a tenth of the`
    + ` req/s, plus 10-40 ms per query of network latency to Supabase. See SCALING.md.\n`;
  fs.mkdirSync(path.join(__dirname, '..', 'perf'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', 'perf', 'LOADTEST.md'), md);
  console.log('wrote perf/LOADTEST.md');
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => {
  if (server) { server.removeAllListeners('exit'); server.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 1500)); }
  if (pool) await pool.end().catch(() => {});
  dev.stop(path.join(scratch, 'pg'));
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log('scratch cluster stopped and deleted');
});
