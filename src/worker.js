// Optional standalone job worker: `node src/worker.js` (run web instances with JOBS_WORKER=0).
// Same queue, same handlers; add as many workers as you like - SKIP LOCKED keeps them from colliding.
const { init, close } = require('./db');
const log = require('./log');

(async () => {
  await init();
  const { buildApp } = require('./app');
  buildApp(); // registers every job handler
  const jobs = require('./jobs');
  jobs.start({ concurrency: Number(process.env.JOB_CONCURRENCY) || 4 });
  const sources = require('./sources');
  await sources.seedCatalog().catch((e) => log.error('sources.seed_failed', { err: e.message }));
  sources.start();
  const stop = async () => { await jobs.stop(); await close(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
})().catch((e) => { log.error('worker.startup_failed', { err: e.message }); process.exit(1); });
