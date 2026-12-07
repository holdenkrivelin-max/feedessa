// Process entry point: boot, serve, background workers, graceful shutdown.
// Prefer IPv4 for outbound calls (map services): some hosts have no working IPv6 egress, and fetch then fails outright.
require('dns').setDefaultResultOrder(process.env.DNS_ORDER || 'ipv4first');
const { init, close, IS_PROD } = require('./db');
const storage = require('./storage');
const log = require('./log');

const PORT = process.env.PORT || 3000;

async function main() {
  await init();
  const sources = require('./sources');
  // Catalog of real public sources (verified feeds) before the first request, so topic pages are never empty.
  await sources.seedCatalog().then((n) => log.info('sources.catalog', { sources: n })).catch((e) => log.error('sources.seed_failed', { err: e.message }));
  const { buildApp, state } = require('./app');
  const realtime = require('./realtime');
  const jobs = require('./jobs');
  const app = buildApp();
  const server = app.listen(PORT, () => log.info('server.listening', { port: Number(PORT), env: IS_PROD ? 'production' : 'development', media: storage.enabled() ? 'supabase' : 'local-disk', build: app.locals.assets.version }));
  server.keepAliveTimeout = 65000; // longer than typical LB idle timeouts (avoids 502s on reused sockets)
  server.headersTimeout = 66000;
  server.requestTimeout = 120000;
  realtime.start();
  if (process.env.JOBS_WORKER !== '0') jobs.start(); // set JOBS_WORKER=0 when running `node src/worker.js` separately
  if (process.env.JOBS_WORKER !== '0') sources.start();

  let stopping = false;
  const stop = async (sig) => {
    if (stopping) return;
    stopping = true;
    state.shuttingDown = true;
    log.info('server.shutdown_begin', { sig });
    const force = setTimeout(() => { log.warn('server.shutdown_forced'); process.exit(1); }, Number(process.env.SHUTDOWN_TIMEOUT_MS) || 15000);
    force.unref();
    server.close(); // stop accepting; in-flight requests finish
    server.closeIdleConnections?.();
    try { require('./social/realtime').closeAll(); } catch { /* social layer absent */ }
    await realtime.stop(); // ends SSE streams so server.close can complete
    try { require('./sources').stop(); } catch { /* ignore */ }
    await jobs.stop(); // lets the running job finish
    await new Promise((r) => { const iv = setInterval(() => { server.getConnections((e, n) => { if (e || !n) { clearInterval(iv); r(); } }); }, 100); });
    await close();
    log.info('server.shutdown_done');
    process.exit(0);
  };
  shutdown = stop;
}
// Graceful shutdown. The handlers are installed when this module loads, before main() opens the port, so a
// SIGTERM right after the first health check (tests, orchestrators) is never lost to Node's default behaviour.
// Until the server exists, stopping is simply exiting 0.
let shutdown = () => process.exit(0);
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => log.error('unhandled_rejection', { err: e && e.message, stack: e && e.stack }));
main().catch((e) => { log.error('startup_failed', { err: 'Startup failed: ' + e.message }); process.exit(1); });
