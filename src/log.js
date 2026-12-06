// Structured JSON logging (one line per event) with the current request id attached automatically
// (AsyncLocalStorage), so logs from any instance can be grepped/joined in Render's log stream.
// LOG_LEVEL = debug | info | warn | error (default info; tests/dev can use LOG_LEVEL=warn).
// LOG_FORMAT = json (default) | pretty (human-readable, for local dev).
const { AsyncLocalStorage } = require('async_hooks');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const als = new AsyncLocalStorage();
const min = () => LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] || LEVELS.info;
const SECRET_KEYS = /pass(word)?|secret|token|authorization|cookie|api[_-]?key|service_role/i;

function scrub(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 3) return obj;
  if (obj instanceof Error) return { message: obj.message, code: obj.code, stack: obj.stack };
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) out[k] = SECRET_KEYS.test(k) ? '[redacted]' : scrub(v, depth + 1);
  return out;
}
function emit(level, msg, fields) {
  if (LEVELS[level] < min()) return;
  const ctx = als.getStore();
  const rec = { t: new Date().toISOString(), level, msg, ...(ctx && ctx.reqId ? { reqId: ctx.reqId } : {}), ...scrub(fields || {}) };
  let line;
  if (process.env.LOG_FORMAT === 'pretty') line = `${rec.t} ${level.toUpperCase()} ${msg}${rec.reqId ? ' [' + rec.reqId + ']' : ''} ${fields ? JSON.stringify(scrub(fields)) : ''}`;
  else { try { line = JSON.stringify(rec); } catch { line = JSON.stringify({ t: rec.t, level, msg }); } }
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n');
}
module.exports = {
  debug: (m, f) => emit('debug', m, f),
  info: (m, f) => emit('info', m, f),
  warn: (m, f) => emit('warn', m, f),
  error: (m, f) => emit('error', m, f),
  als,
  context: () => als.getStore() || {},
};
