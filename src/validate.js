// Request validation with zod. validate({ body, query, params }) parses and REPLACES the inputs with the
// parsed (typed, trimmed, defaulted) values, or answers 400 with the first human-readable message.
const { z } = require('zod');

const MAX_ID = 2147483647;
// Strict positive int32 ids: "12abc", "1e3", "-1", "0" are rejected (parseInt used to accept "12abc").
const id = z.union([z.number(), z.string()]).transform((v, ctx) => {
  const s = String(v).trim();
  if (!/^[1-9][0-9]{0,9}$/.test(s) || Number(s) > MAX_ID) { ctx.addIssue({ code: 'custom', message: 'Invalid id.' }); return z.NEVER; }
  return Number(s);
});
// Opaque keyset cursor helpers. Numeric "before" ids stay supported for older clients.
const cursor = z.string().max(200).optional();
const encodeCursor = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
function decodeCursor(s) {
  if (!s) return null;
  try { const v = JSON.parse(Buffer.from(String(s), 'base64url').toString('utf8')); return v && typeof v === 'object' ? v : null; } catch { return null; }
}
const before = z.union([z.literal(''), id]).optional().transform((v) => (v ? v : MAX_ID));

function firstMessage(err) {
  const i = err.issues && err.issues[0];
  if (!i) return 'Invalid request.';
  if (!i.message || /^Invalid input|^Too (big|small)|^Unrecognized/i.test(i.message)) return `Invalid ${i.path.join('.') || 'request'}.`;
  return i.message;
}
function validate(schemas) {
  return (req, res, next) => {
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const r = schemas[part].safeParse(req[part] === undefined ? {} : req[part]);
      if (!r.success) return res.status(400).json({ error: firstMessage(r.error) });
      // Express 5 makes req.query a getter; keep parsed values on req.valid as well.
      req.valid = req.valid || {};
      req.valid[part] = r.data;
      if (part !== 'query') req[part] = r.data;
    }
    next();
  };
}
module.exports = { z, validate, id, before, cursor, encodeCursor, decodeCursor, MAX_ID };
