// Background jobs on Postgres: a durable queue claimed with FOR UPDATE SKIP LOCKED, so any number of
// workers (in-process or `node src/worker.js`) can run side by side without double-processing.
//   enqueue(type, payload, { runAt, delayMs, dedupeKey, maxAttempts })
//   register(type, async (payload, job) => {...})
//   start({ concurrency }) / stop()
// Failures retry with exponential backoff (5s, 20s, 80s, ...); after max_attempts the job is kept as
// 'failed' (pruned after 7 days) for inspection. Successful jobs are deleted to keep the table tiny.
// A crashed worker's 'running' jobs are reclaimed after JOB_LOCK_TIMEOUT_MS.
const os = require('os');
const crypto = require('crypto');
const { db } = require('./db');
const log = require('./log');

const handlers = new Map();
const WORKER_ID = `${os.hostname()}:${process.pid}:${crypto.randomBytes(3).toString('hex')}`;
const lockTimeoutMs = () => Number(process.env.JOB_LOCK_TIMEOUT_MS) || 5 * 60e3;
let running = false;
let active = 0;
let wake = null;
let loops = [];
let maintTimer = null;

const register = (type, fn) => handlers.set(type, fn);

async function enqueue(type, payload = {}, { runAt, delayMs, dedupeKey, maxAttempts = 5, exec = db } = {}) {
  const at = runAt ? new Date(runAt) : new Date(Date.now() + (delayMs || 0));
  const id = await exec.get(`INSERT INTO jobs (type, payload, run_at, dedupe_key, max_attempts) VALUES (?, ?::jsonb, ?, ?, ?)
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued','running') DO NOTHING RETURNING id`,
  [type, JSON.stringify(payload), at.toISOString(), dedupeKey || null, maxAttempts]);
  if (running && wake && !delayMs && !runAt) wake();
  return id ? id.id : null; // null = an identical job is already queued
}

async function claim() {
  return db.get(`UPDATE jobs SET status = 'running', locked_at = now(), locked_by = ?, attempts = attempts + 1
    WHERE id = (
      SELECT id FROM jobs WHERE status = 'queued' AND run_at <= now()
      ORDER BY run_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING *`, [WORKER_ID]);
}

async function runOne() {
  const job = await claim();
  if (!job) return false;
  const fn = handlers.get(job.type);
  const t0 = Date.now();
  active++;
  try {
    if (!fn) throw new Error('no handler for job type ' + job.type);
    await fn(job.payload || {}, job);
    await db.run('DELETE FROM jobs WHERE id = ?', [job.id]);
    log.debug('job.done', { id: job.id, type: job.type, ms: Date.now() - t0 });
  } catch (e) {
    const final = job.attempts >= job.max_attempts;
    const backoff = Math.min(3600e3, 5000 * 4 ** (job.attempts - 1));
    await db.run(`UPDATE jobs SET status = ?, locked_at = NULL, locked_by = NULL, last_error = ?, run_at = now() + (? || ' milliseconds')::interval WHERE id = ?`,
      [final ? 'failed' : 'queued', String(e && e.message || e).slice(0, 1000), String(backoff), job.id]).catch(() => {});
    log.warn('job.failed', { id: job.id, type: job.type, attempt: job.attempts, final, err: e && e.message });
  } finally { active--; }
  return true;
}

async function maintenance() {
  try {
    await db.run(`UPDATE jobs SET status = 'queued', locked_at = NULL, locked_by = NULL WHERE status = 'running' AND locked_at < now() - (? || ' milliseconds')::interval`, [String(lockTimeoutMs())]);
    await db.run("DELETE FROM jobs WHERE status = 'failed' AND created_at < now() - interval '7 days'");
  } catch (e) { log.warn('job.maintenance_failed', { err: e.message }); }
}

function start({ concurrency = Number(process.env.JOB_CONCURRENCY) || 2, idleMs = Number(process.env.JOB_POLL_MS) || 2000 } = {}) {
  if (running) return;
  running = true;
  const sleepers = new Set();
  wake = () => { for (const s of sleepers) s(); };
  const firstSweep = maintenance(); // reclaim crashed workers' jobs before the first claim
  const loop = async () => {
    await firstSweep;
    while (running) {
      let did = false;
      try { did = await runOne(); } catch (e) { log.warn('job.claim_failed', { err: e.message }); }
      if (!did && running) await new Promise((r) => { const t = setTimeout(done, idleMs + Math.random() * 500); function done() { clearTimeout(t); sleepers.delete(done); r(); } sleepers.add(done); });
    }
  };
  loops = Array.from({ length: concurrency }, loop);
  maintTimer = setInterval(maintenance, 60e3); maintTimer.unref();
  log.info('jobs.worker_started', { worker: WORKER_ID, concurrency });
}

async function stop(timeoutMs = 8000) {
  if (!running) return;
  running = false;
  if (wake) wake();
  clearInterval(maintTimer);
  await Promise.race([Promise.all(loops), new Promise((r) => setTimeout(r, timeoutMs))]);
}
// For tests/tools: process everything that's due right now.
async function drain(max = 100) { let n = 0; while (n < max && await runOne()) n++; return n; }

module.exports = { register, enqueue, start, stop, drain, runOne, WORKER_ID, stats: () => ({ running, active }) };
