// Capture: upload (draft) -> auto-tags (place + subject + category + center) -> adjust -> publish in one tap.
const crypto = require('crypto');
const { db, bad, wrap, cleanName, shapePost, getPost, uploadOne, rmTmp, storage } = require('../lib');
const { processUpload } = require('../media');
const geo = require('../geo');
const vision = require('../vision');
const { suggest } = require('../suggest');
const jobs = require('../jobs');
const log = require('../log');
const { VARIANTS, variantName } = require('../media');

// Vision gets this long on the request path; if it's slower, the draft is returned right away with
// visionPending=true and the result lands in the background (the client re-asks /suggest).
const VISION_BUDGET_MS = Number(process.env.VISION_SYNC_BUDGET_MS) || 6000;
const saveVision = async (draftId, vis) => {
  const d = await db.get('SELECT place_json FROM capture_drafts WHERE id = ?', [draftId]);
  if (!d) return;
  const stored = JSON.parse(d.place_json || '{}');
  await db.run('UPDATE capture_drafts SET place_json = ? WHERE id = ?', [JSON.stringify({ ...stored, vision: vis, visionPending: false }), draftId]);
};
// Safety net when the instance that started vision went away: re-run it from the stored file.
jobs.register('capture.autotag', async ({ draftId }) => {
  const d = await db.get('SELECT media_path, media_type, place_json FROM capture_drafts WHERE id = ?', [draftId]);
  if (!d) return;
  const stored = JSON.parse(d.place_json || '{}');
  if (!stored.visionPending) return;
  const buf = await storage.read(d.media_path);
  await saveVision(draftId, await vision.analyze(buf, d.media_type));
});
// Hourly housekeeping (any instance may run it; it's idempotent).
async function sweepDrafts() {
  const old = await db.all('SELECT id, media_path FROM capture_drafts WHERE created_at < ? LIMIT 500', [Date.now() - 864e5]);
  for (const d of old) {
    // Delete the row first (atomically) so a concurrent publish can't end up pointing at removed media.
    const gone = await db.get('DELETE FROM capture_drafts WHERE id = ? RETURNING media_path', [d.id]);
    if (gone && !(await db.get('SELECT 1 AS x FROM posts WHERE media_path = ?', [gone.media_path]))) await storage.remove(gone.media_path);
  }
  await db.run('DELETE FROM sessions WHERE expires_at < ?', [Date.now()]);
}
jobs.register('maintenance.sweep', sweepDrafts);

const num = (v) => (v === undefined || v === '' || v === null ? NaN : Number(v));

module.exports = (app) => {
  const auth = app.locals.auth;

  // stale drafts (never published) are removed after 24h by the maintenance.sweep job
  const schedule = () => jobs.enqueue('maintenance.sweep', {}, { dedupeKey: 'sweep:' + Math.floor(Date.now() / 3600e3), maxAttempts: 2 }).catch((e) => log.warn('captures.sweep_enqueue_failed', { err: e.message }));
  setInterval(schedule, 3600e3).unref();
  setTimeout(schedule, 5000).unref();

  const getDraft = async (req, res) => {
    const d = await db.get('SELECT * FROM capture_drafts WHERE id = ? AND user_id = ?', [String(req.params.id), req.user.id]);
    if (!d) { bad(res, 'Capture not found (it may have expired). Please capture again.', 404); return null; }
    return d;
  };
  const publicSuggestions = (s) => ({ category: s.category, categoryAlt: s.categoryAlt, subjects: s.subjects, center: s.center, existingCenter: s.existingCenter || null });

  app.post('/api/captures', auth, app.locals.limit(40, 60000), uploadOne, wrap(async (req, res) => {
    const f = req.file;
    if (!f) return bad(res, 'Choose a photo or video to capture.');
    let exif;
    try { ({ exif } = await processUpload(f)); } catch (e) { rmTmp(f); return bad(res, e.message); }
    // Place: photo EXIF GPS first, then browser geolocation if the user allowed it.
    let lat = exif.lat, lng = exif.lng, source = exif.lat !== undefined ? 'photo' : null;
    if (source === null) {
      const bl = num(req.body.lat), bg = num(req.body.lng);
      if (Number.isFinite(bl) && Number.isFinite(bg) && Math.abs(bl) <= 90 && Math.abs(bg) <= 180) { lat = bl; lng = bg; source = 'device'; }
    }
    // Geocoding and photo recognition run in PARALLEL (they used to run one after the other).
    const PENDING = Symbol('pending');
    const visP = vision.enabled() ? vision.analyze(f.path, f.mimetype) : Promise.resolve(null);
    const [g, visRace] = await Promise.all([
      source ? geo.reverse(lat, lng) : null,
      Promise.race([visP, new Promise((r) => setTimeout(() => r(PENDING), VISION_BUDGET_MS).unref())]),
    ]);
    let place = null;
    if (source) place = { name: g ? g.name : '', locality: g ? g.locality : '', category: g ? g.category : '', type: g ? g.type : '', lat: +lat.toFixed(4), lng: +lng.toFixed(4), source, resolved: !!g };
    const pending = visRace === PENDING;
    const vis = pending ? null : visRace;
    try { await storage.save(f.path, f.filename, f.mimetype); } catch (e) { rmTmp(f); return bad(res, e.message, 502); }
    const id = crypto.randomBytes(12).toString('hex');
    await db.run('INSERT INTO capture_drafts (id, user_id, media_path, media_type, lat, lng, place_json, created_at) VALUES (?,?,?,?,?,?,?,?)',
      [id, req.user.id, f.filename, f.mimetype, place ? place.lat : null, place ? place.lng : null, JSON.stringify({ place, vision: vis, visionPending: pending }), Date.now()]);
    if (pending) {
      visP.then((v) => saveVision(id, v)).catch((e) => log.warn('captures.vision_late_failed', { err: e.message }));
      jobs.enqueue('capture.autotag', { draftId: id }, { delayMs: 30000, dedupeKey: 'autotag:' + id, maxAttempts: 2 }).catch(() => {});
    }
    const s = await suggest({ userId: req.user.id, note: '', place: place && place.name ? place : null, vision: vis });
    res.json({
      draft: { id, media: { url: '/uploads/' + f.filename, type: f.mimetype }, place, visionUsed: !!vis, visionPending: pending, visionEnabled: vision.enabled(), suggestions: publicSuggestions(s) },
    });
  }));

  // Re-run suggestions when the note (or place) changes.
  app.post('/api/captures/:id/suggest', auth, wrap(async (req, res) => {
    const d = await getDraft(req, res); if (!d) return;
    const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 400) : '';
    const stored = JSON.parse(d.place_json || '{}');
    let place = stored.place && stored.place.name ? stored.place : null;
    const pn = req.body?.place;
    if (pn === null) place = null;
    else if (pn && typeof pn.name === 'string') place = { ...(stored.place || {}), name: cleanName(pn.name).slice(0, 120), category: stored.place?.category || '', type: stored.place?.type || '' };
    const s = await suggest({ userId: req.user.id, note, place: place && place.name ? place : null, vision: stored.vision });
    res.json({ suggestions: publicSuggestions(s), visionUsed: !!stored.vision, visionPending: !!stored.visionPending });
  }));

  // The user allowed browser geolocation after the upload: attach it.
  app.post('/api/captures/:id/locate', auth, wrap(async (req, res) => {
    const d = await getDraft(req, res); if (!d) return;
    const lat = num(req.body?.lat), lng = num(req.body?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return bad(res, 'Invalid location.');
    const g = await geo.reverse(lat, lng);
    const place = { name: g ? g.name : '', locality: g ? g.locality : '', category: g ? g.category : '', type: g ? g.type : '', lat: +lat.toFixed(4), lng: +lng.toFixed(4), source: 'device', resolved: !!g };
    const stored = JSON.parse(d.place_json || '{}');
    await db.run('UPDATE capture_drafts SET lat = ?, lng = ?, place_json = ? WHERE id = ?', [place.lat, place.lng, JSON.stringify({ ...stored, place }), d.id]);
    const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 400) : '';
    const s = await suggest({ userId: req.user.id, note, place: place.name ? place : null, vision: stored.vision });
    res.json({ place, suggestions: publicSuggestions(s) });
  }));

  app.post('/api/captures/:id/publish', auth, wrap(async (req, res) => {
    const d = await getDraft(req, res); if (!d) return;
    const note = typeof req.body?.note === 'string' ? req.body.note.replace(/\s+/g, ' ').trim() : '';
    if (note.length > 280) return bad(res, 'Keep the note to one line (280 characters).');
    let tags;
    try { tags = await app.locals.resolveTags(req.body || {}, req.user.id); } catch (e) { return bad(res, e.message); }
    const pl = req.body?.place;
    let place = null;
    if (pl && typeof pl.name === 'string' && cleanName(pl.name)) {
      const stored = JSON.parse(d.place_json || '{}').place || {};
      const keepCoords = pl.includeLocation !== false && d.lat !== null;
      place = { name: cleanName(pl.name).slice(0, 120), type: stored.type ? `${stored.category}/${stored.type}` : null, lat: keepCoords ? d.lat : null, lng: keepCoords ? d.lng : null };
    }
    const kind = d.media_type.startsWith('image/') ? 'image' : 'video';
    const id = await db.tx(async (t) => {
      // Claim the draft first, atomically: a double-tapped Publish creates exactly one post.
      if (!(await t.get('DELETE FROM capture_drafts WHERE id = ? AND user_id = ? RETURNING id', [d.id, req.user.id]))) return null;
      const pid = await t.insert(`INSERT INTO posts (user_id, kind, body, media_path, media_type, category_id, subject_id, community_id, center_id, is_capture, place_name, place_lat, place_lng, place_type)
        VALUES (?,?,?,?,?,?,?,?,?,true,?,?,?,?)`, [req.user.id, kind, note, d.media_path, d.media_type, tags.categoryId, tags.subjectId, tags.communityId, tags.centerId,
        place ? place.name : null, place ? place.lat : null, place ? place.lng : null, place ? place.type : null]);
      await t.run('INSERT OR IGNORE INTO creator_categories (user_id, interest_id) VALUES (?,?)', [req.user.id, tags.categoryId]);
      return pid;
    });
    if (!id) return bad(res, 'Capture not found (it may have expired). Please capture again.', 404);
    if (/^image\/(jpeg|png|webp)$/.test(d.media_type)) await jobs.enqueue('media.variants', { postId: id, name: d.media_path }, { dedupeKey: 'variants:' + d.media_path });
    if (place || tags.centerId) require('../daily/nearby').onNewPost(id); // opt-in "near you" alerts
    res.json({ post: await shapePost(await getPost(id, req.user.id), req.user.id) });
  }));

  app.delete('/api/captures/:id', auth, wrap(async (req, res) => {
    const d = await getDraft(req, res); if (!d) return;
    const gone = await db.get('DELETE FROM capture_drafts WHERE id = ? AND user_id = ? RETURNING media_path', [d.id, req.user.id]);
    if (gone) await storage.remove(gone.media_path);
    res.json({ ok: true });
  }));
};
