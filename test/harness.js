// Shared test harness. Keeps test servers independent of whatever the box exports:
// - NODE_ENV=test unless a test sets it explicitly (the box exports NODE_ENV=production, which turns on the
//   production signup guard and the Postgres rate-limit store and broke tests at random);
// - production service credentials are blanked so a test can never reach the live database or storage;
// - ports come from the OS (listen on port 0), so parallel workers' servers never collide.
const net = require('net');

const PROD_SECRETS = ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_KEY', 'SUPABASE_BUCKET', 'RENDER_API_KEY'];
function cleanEnv(extra = {}) {
  const e = { ...process.env };
  for (const k of PROD_SECRETS) e[k] = '';
  e.NODE_ENV = 'test';
  return { ...e, ...extra };
}

// n distinct free TCP ports on 127.0.0.1, held open until all are chosen, then released together.
async function freePorts(n = 1) {
  const held = [];
  for (let i = 0; i < n; i++) {
    const s = net.createServer();
    await new Promise((res, rej) => { s.once('error', rej); s.listen(0, '127.0.0.1', res); });
    held.push(s);
  }
  const ports = held.map((s) => s.address().port);
  await Promise.all(held.map((s) => new Promise((r) => s.close(r))));
  return n === 1 ? ports[0] : ports;
}
module.exports = { cleanEnv, freePorts };
