#!/usr/bin/env node
// Local development / test Postgres (no system install needed). Uses the binaries shipped by the
// `embedded-postgres` devDependency.   Usage:
//   node tools/dev-postgres.js start [dataDir] [port]   -> prints DATABASE_URL
//   node tools/dev-postgres.js stop  [dataDir]
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

function binDir() {
  const base = path.join(__dirname, '..', 'node_modules', '@embedded-postgres');
  for (const d of fs.existsSync(base) ? fs.readdirSync(base) : []) {
    const p = path.join(base, d, 'native');
    if (fs.existsSync(path.join(p, 'bin', 'initdb'))) return p;
  }
  throw new Error('Postgres binaries not found. Run `npm install` (devDependencies) or set DATABASE_URL to your own Postgres.');
}
function start(dataDir, port = 54329, dbName = 'feedessa') {
  const native = binDir();
  const env = { ...process.env, LD_LIBRARY_PATH: path.join(native, 'lib') + (process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : '') };
  dataDir = path.resolve(dataDir);
  if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) {
    fs.mkdirSync(dataDir, { recursive: true });
    execFileSync(path.join(native, 'bin', 'initdb'), ['-D', dataDir, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C'], { env, stdio: 'pipe' });
  }
  const running = spawnSync(path.join(native, 'bin', 'pg_ctl'), ['-D', dataDir, 'status'], { env, stdio: 'pipe' }).status === 0;
  const r = running ? { status: 0 } : spawnSync(path.join(native, 'bin', 'pg_ctl'), ['-D', dataDir, '-o', `-p ${port} -k ${dataDir} -c listen_addresses=127.0.0.1`, '-l', path.join(dataDir, 'server.log'), '-w', 'start'], { env, stdio: 'pipe' });
  if (r.status !== 0 && !/already running/.test(String(r.stderr) + String(r.stdout))) throw new Error('pg_ctl start failed: ' + r.stderr + r.stdout);
  return { url: `postgres://postgres@127.0.0.1:${port}/${dbName}`, ensureDb: async () => {
    const c = new Client({ connectionString: `postgres://postgres@127.0.0.1:${port}/postgres` });
    await c.connect();
    const e = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (!e.rowCount) await c.query(`CREATE DATABASE ${dbName}`);
    await c.end();
  } };
}
function stop(dataDir) {
  const native = binDir();
  const env = { ...process.env, LD_LIBRARY_PATH: path.join(native, 'lib') };
  spawnSync(path.join(native, 'bin', 'pg_ctl'), ['-D', path.resolve(dataDir), '-m', 'fast', '-w', 'stop'], { env, stdio: 'pipe' });
}
// A TCP port in [lo, hi) that nothing is listening on right now (the box may run other Postgres/test servers).
function freePort(lo = 55000, hi = 59000) {
  const net = require('net');
  const tryPort = (n) => new Promise((resolve) => {
    const port = lo + Math.floor(Math.random() * (hi - lo));
    const srv = net.createServer();
    srv.once('error', () => resolve(n > 0 ? tryPort(n - 1) : Promise.reject(new Error('no free port'))));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(port)));
  });
  return tryPort(50);
}
module.exports = { start, stop, freePort };
if (require.main === module) {
  const [cmd, dir = path.join(__dirname, '..', 'data', 'pg'), port] = process.argv.slice(2);
  if (cmd === 'start') { const s = start(dir, Number(port) || 54329); s.ensureDb().then(() => console.log(s.url)).catch((e) => { console.error(e.message); process.exit(1); }); }
  else if (cmd === 'stop') stop(dir);
  else console.log('usage: dev-postgres.js start|stop [dataDir] [port]');
}
