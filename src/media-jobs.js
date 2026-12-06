// Background media work: modern-format variants for posted images (see media.js / VARIANTS).
const { db } = require('./db');
const storage = require('./storage');
const jobs = require('./jobs');
const log = require('./log');
const { makeVariants, variantName } = require('./media');

jobs.register('media.variants', async ({ postId, name }) => {
  const post = await db.get('SELECT id, media_path, media_variants FROM posts WHERE id = ?', [postId]);
  if (!post || post.media_path !== name || post.media_variants) return; // deleted, replaced or already done
  const buf = await storage.read(name);
  const { variants, width, height } = await makeVariants(buf);
  const out = { width, height };
  const stored = [];
  for (const v of variants) {
    const vn = variantName(name, v.suffix);
    // One refused format (e.g. a bucket that doesn't allow image/avif) must not throw away the others:
    // skip it, and the browser simply uses the variants that did store.
    try { await storage.saveBuffer(vn, v.buffer, v.mime); } catch (e) { log.warn('media.variant_skipped', { postId, variant: v.key, err: e.message }); continue; }
    stored.push(v);
    out[v.key] = { name: vn, w: v.w, h: v.h, type: v.mime };
  }
  if (!stored.length) throw new Error('No image variant could be stored.');
  const r = await db.run('UPDATE posts SET media_variants = ?::jsonb WHERE id = ? AND media_path = ?', [JSON.stringify(out), postId, name]);
  if (!r.changes) for (const v of stored) await storage.remove(variantName(name, v.suffix)); // post deleted meanwhile
});
