// Profile customisation: avatar (photo / drawn / initials), banner, bio, links, pronouns, city, top interests, pinned post.
const fs = require('fs');
const path = require('path');
const os = require('os');
const sharp = require('sharp');
const { db, bad, wrap, uploadOne, rmTmp, storage } = require('../lib');
const guard = require('../safety/guard');
const links = require('../safety/links');
const names = require('../safety/names');
const av = require('./avatars');
const art = require('../../public/js/avatar-art');

const BIO_MAX = 160;
const SIZES = {
  avatar: { w: 512, h: 512, ratio: 1, thumb: 128 },
  banner: { w: 1500, h: 500, ratio: 3, thumb: 600 },
};
const TMP_DIR = process.env.UPLOAD_TMP_DIR || path.join(os.tmpdir(), 'feedessa-uploads');

// Avatar columns joined to a stored-file date for cache busting: not needed (names are random and change on every upload).

async function profileExtras(uid) {
  const u = await db.get(`SELECT u.*, ${av.avatarCols('u')} FROM users u WHERE u.id = ?`, [uid]);
  const top = await topInterests(uid);
  const pinned = u.pinned_post_id ? await db.get('SELECT id, kind, body, media_path, created_at FROM posts WHERE id = ? AND user_id = ?', [u.pinned_post_id, uid]) : null;
  return {
    avatar: av.avatarOf(u),
    avatarChoice: { kind: u.avatar_kind, key: u.avatar_key, color: u.avatar_color, media: u.avatar_media },
    banner: u.banner_media ? { kind: 'photo', url: `/avatar/${encodeURIComponent(u.username)}/banner?v=${String(u.banner_media).slice(0, 8)}` } : u.banner_color ? { kind: 'color', color: u.banner_color } : null,
    pronouns: u.pronouns || '',
    city: u.city || '',
    links: Array.isArray(u.profile_links) ? u.profile_links : [],
    topInterests: top.shown,
    topInterestsChosen: top.chosen,
    pinnedPostId: pinned ? pinned.id : null,
  };
}

// Top interests shown on the profile: the ones the person picked (and still follows), else their first 5 followed
// categories/topics (oldest first). Only real follows.
async function topInterests(uid) {
  const follows = await db.all(`SELECT f.target_type AS type, f.target_id AS id, i.slug, i.name, i.kind,
      COALESCE(CASE WHEN i.kind = 'category' THEN i.slug END, c.slug) AS "categorySlug", c.name AS "categoryName"
    FROM follows f JOIN interests i ON i.id = f.target_id LEFT JOIN interests c ON c.id = i.parent_id
    WHERE f.user_id = ? AND f.target_type IN ('category', 'subject') ORDER BY f.created_at, f.id`, [uid]);
  const chosen = await db.all('SELECT target_type AS type, target_id AS id FROM profile_top_interests WHERE user_id = ? ORDER BY position', [uid]);
  const key = (t, id) => t + ':' + id;
  const byKey = new Map(follows.map((f) => [key(f.type, f.id), f]));
  const picked = chosen.map((c) => byKey.get(key(c.type, c.id))).filter(Boolean);
  const shape = (f) => ({ type: f.type, id: f.id, slug: f.slug, name: f.name, categorySlug: f.categorySlug, categoryName: f.categoryName });
  return { shown: (picked.length ? picked : follows.slice(0, 5)).map(shape), chosen: picked.map(shape), options: follows.map(shape) };
}

// Square (avatar) or 3:1 (banner) crop. crop = { x, y, size } in pixels of the oriented source image, where size is the
// crop WIDTH (height = size / ratio). Missing crop = centred crop of the largest fitting area.
async function cropTo(file, kind, crop) {
  const spec = SIZES[kind];
  const oriented = await sharp(file, { failOn: 'error', limitInputPixels: 80e6 }).rotate().toBuffer();
  const m = await sharp(oriented).metadata();
  const W = m.width, H = m.height;
  let x, y, w, h;
  if (crop && [crop.x, crop.y, crop.size].every((n) => Number.isFinite(n)) && crop.size > 0) {
    w = crop.size; h = crop.size / spec.ratio; x = crop.x; y = crop.y;
  } else {
    w = Math.min(W, H * spec.ratio); h = w / spec.ratio; x = (W - w) / 2; y = (H - h) / 2;
  }
  // clamp inside the image
  w = Math.min(w, W); h = w / spec.ratio;
  if (h > H) { h = H; w = h * spec.ratio; }
  x = Math.max(0, Math.min(W - w, x)); y = Math.max(0, Math.min(H - h, y));
  const region = { left: Math.round(x), top: Math.round(y), width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
  if (region.left + region.width > W) region.width = W - region.left;
  if (region.top + region.height > H) region.height = H - region.top;
  const base = sharp(oriented).extract(region);
  const full = await base.clone().resize(spec.w, spec.h, { fit: 'cover' }).webp({ quality: 84 }).toBuffer();
  const thumb = await base.clone().resize(spec.thumb, Math.round(spec.thumb / spec.ratio), { fit: 'cover' }).webp({ quality: 76 }).toBuffer();
  let avif = null;
  try { avif = await base.clone().resize(spec.w, spec.h, { fit: 'cover' }).avif({ quality: 50, effort: 3 }).toBuffer(); } catch { /* AVIF optional */ }
  return { full, thumb, avif };
}

async function deleteMedia(name) {
  if (!name) return;
  await storage.remove(name);
  await storage.remove(name.replace(/\.[a-z0-9]+$/, '') + '_t.webp');
  await storage.remove(name.replace(/\.[a-z0-9]+$/, '') + '_d.avif');
}

// Remove this person's uploaded profile files that are neither in use nor referenced (keeps the one being previewed? no:
// a preview is client-side only, so anything not saved can go).
async function cleanupUnused(uid) {
  const u = await db.get('SELECT avatar_media, banner_media FROM users WHERE id = ?', [uid]);
  const rows = await db.all('SELECT name FROM profile_media WHERE user_id = ?', [uid]);
  for (const r of rows) {
    if (r.name === u.avatar_media || r.name === u.banner_media) continue;
    await deleteMedia(r.name);
    await db.run('DELETE FROM profile_media WHERE name = ?', [r.name]);
  }
}

const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max + 1);

module.exports = (app) => {
  const auth = app.locals.auth;
  const limit = app.locals.limit;

  // ---------- drawn avatar catalogue (for the picker) ----------
  app.get('/api/profile/avatars', auth, (req, res) => {
    res.json({ avatars: art.KEYS.map((k) => ({ key: k, name: art.NAMES[k] })), colors: av.CAT_SLUGS });
  });

  // ---------- my profile settings (editor) ----------
  app.get('/api/profile', auth, wrap(async (req, res) => {
    const x = await profileExtras(req.user.id);
    const t = await topInterests(req.user.id);
    const posts = await db.all("SELECT id, kind, body, created_at FROM posts WHERE user_id = ? AND (audience IS NULL OR audience <> 'place') ORDER BY id DESC LIMIT 30", [req.user.id]);
    res.json({ ...x, topInterestOptions: t.options, myPosts: posts.map((p) => ({ id: p.id, kind: p.kind, body: (p.body || '').slice(0, 120), createdAt: p.created_at })) });
  }));

  // ---------- upload a photo (avatar: square crop, banner: 3:1 crop) ----------
  // The crop is chosen in the browser; the server cuts it, strips all metadata and stores webp + variants.
  // Nothing changes on the profile until the person saves (preview before saving).
  app.post('/api/profile/media', auth, limit(20, 3600e3, { by: 'user' }), uploadOne, wrap(async (req, res) => {
    const f = req.file;
    const kind = req.body.kind === 'banner' ? 'banner' : 'avatar';
    if (!f) return bad(res, 'Choose a photo first.');
    if (!/^image\/(jpeg|png|webp)$/.test(f.mimetype)) { rmTmp(f); return bad(res, 'Use a JPEG, PNG or WebP photo.'); }
    let crop = null;
    try { crop = req.body.crop ? JSON.parse(req.body.crop) : null; } catch { crop = null; }
    let out;
    try {
      await sharp(f.path).metadata();
      out = await cropTo(f.path, kind, crop);
    } catch (e) { rmTmp(f); return bad(res, 'That image could not be read. Try a different file.'); }
    rmTmp(f);
    const name = path.basename(f.filename).replace(/\.[a-z0-9]+$/, '') + '.webp';
    const stored = [];
    try {
      await storage.saveBuffer(name, out.full, 'image/webp'); stored.push(name);
      await storage.saveBuffer(name.replace(/\.webp$/, '_t.webp'), out.thumb, 'image/webp'); stored.push('t');
      if (out.avif) { try { await storage.saveBuffer(name.replace(/\.webp$/, '_d.avif'), out.avif, 'image/avif'); } catch { /* optional */ } }
    } catch (e) { for (const s of stored) if (s === name) await storage.remove(name); return bad(res, 'Could not store the photo. Please try again.', 502); }
    await db.run('INSERT INTO profile_media (name, user_id, kind) VALUES (?,?,?)', [name, req.user.id, kind]);
    res.json({ ok: true, media: name, kind, url: `/api/profile/media/${name}` });
  }));

  // Preview of one's own uploaded (not yet saved) photo.
  app.get('/api/profile/media/:name', auth, wrap(async (req, res) => {
    const row = await db.get('SELECT name FROM profile_media WHERE name = ? AND user_id = ?', [String(req.params.name), req.user.id]);
    if (!row) return res.status(404).end();
    const buf = await storage.read(row.name);
    res.set('Content-Type', 'image/webp'); res.set('Cache-Control', 'private, max-age=3600');
    res.send(buf);
  }));

  // ---------- save ----------
  app.put('/api/profile', auth, wrap(async (req, res) => {
    const b = req.body || {};
    const uid = req.user.id;
    const cur = await db.get('SELECT * FROM users WHERE id = ?', [uid]);
    const sets = [], vals = [];
    const set = (col, v) => { sets.push(`${col} = ?`); vals.push(v); };
    try {
      if (b.avatar !== undefined) {
        const a = b.avatar || {};
        if (a.kind === 'initials') { set('avatar_kind', 'initials'); set('avatar_key', null); set('avatar_media', null); }
        else if (a.kind === 'drawn') {
          if (!av.DRAWN.has(a.key)) throw new Error('Choose one of the drawn avatars.');
          if (a.color != null && !av.isCat(a.color)) throw new Error('Choose one of the category colours.');
          set('avatar_kind', 'drawn'); set('avatar_key', a.key); set('avatar_color', a.color || null); set('avatar_media', null);
        } else if (a.kind === 'photo') {
          const own = typeof a.media === 'string' && await db.get("SELECT 1 AS x FROM profile_media WHERE name = ? AND user_id = ? AND kind = 'avatar'", [a.media, uid]);
          if (!own) throw new Error('Upload a photo first.');
          set('avatar_kind', 'photo'); set('avatar_media', a.media);
        } else throw new Error('Unknown avatar choice.');
      }
      if (b.banner !== undefined) {
        const bn = b.banner || {};
        if (bn.kind === 'none' || bn.kind == null) { set('banner_color', null); set('banner_media', null); }
        else if (bn.kind === 'color') { if (!av.isCat(bn.color)) throw new Error('Choose one of the category colours.'); set('banner_color', bn.color); set('banner_media', null); }
        else if (bn.kind === 'photo' && bn.keep && !bn.media) { /* unchanged uploaded banner */ }
        else if (bn.kind === 'photo') {
          const own = typeof bn.media === 'string' && await db.get("SELECT 1 AS x FROM profile_media WHERE name = ? AND user_id = ? AND kind = 'banner'", [bn.media, uid]);
          if (!own) throw new Error('Upload a banner image first.');
          set('banner_media', bn.media); set('banner_color', null);
        } else throw new Error('Unknown banner choice.');
      }
      if (b.displayName !== undefined) {
        if (typeof b.displayName !== 'string' || !b.displayName.trim() || b.displayName.trim().length > 50) throw new Error('Display name must be 1–50 characters.');
        if (b.displayName.trim() !== cur.display_name) {
          const chk = await names.checkDisplayName(db, b.displayName.trim(), { selfId: uid });
          if (!chk.ok) throw new Error(chk.reason);
          if (chk.flag) req.nameFlag = chk.flag;
        }
        set('display_name', b.displayName.trim());
      }
      if (b.bio !== undefined) {
        if (typeof b.bio !== 'string') throw new Error('Bio must be text.');
        const bio = b.bio.trim();
        if (bio.length > BIO_MAX) throw new Error(`Bio must be ${BIO_MAX} characters or fewer.`);
        if (bio && bio !== cur.bio) await guard.checkContent(req.user, { kind: 'bio', text: bio });
        set('bio', bio);
      }
      if (b.pronouns !== undefined) {
        const p = clean(b.pronouns, 30);
        if (p.length > 30) throw new Error('Pronouns must be 30 characters or fewer.');
        if (/https?:|www\./i.test(p)) throw new Error('Pronouns can’t contain links.');
        set('pronouns', p || null);
      }
      if (b.city !== undefined) {
        const c = clean(b.city, 60);
        if (c.length > 60) throw new Error('City must be 60 characters or fewer.');
        if (/https?:|www\./i.test(c)) throw new Error('City can’t contain links.');
        if (/-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/.test(c) || /\d+[a-z]?\s+(\S+\s+){1,3}(st|street|ave|avenue|rd|road|blvd|boulevard|lane|ln|drive|dr|way|court|ct|place|pl|terrace|highway|hwy)\b/i.test(c) || /\d{3,}/.test(c)) throw new Error('Add a city only, not a street address or coordinates.');
        set('city', c || null);
      }
      if (b.links !== undefined) {
        if (!Array.isArray(b.links) || b.links.length > 3) throw new Error('You can add up to 3 links.');
        const out = [];
        for (const l of b.links) {
          let url = typeof l === 'string' ? l.trim() : typeof l?.url === 'string' ? l.url.trim() : '';
          if (!url) continue;
          if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
          let u; try { u = new URL(url); } catch { throw new Error(`“${url}” isn’t a valid link.`); }
          if (!['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.')) throw new Error(`“${url}” isn’t a valid web link.`);
          if (url.length > 300) throw new Error('That link is too long.');
          const scan = links.scanUrl(u);
          if (scan.level === 'block') throw new Error('This link looks like a scam or phishing attempt, so it wasn’t saved: ' + scan.findings.join(' '));
          const label = typeof l?.label === 'string' ? clean(l.label, 40).slice(0, 40) : '';
          out.push({ url: u.toString(), label });
        }
        if (out.length) await guard.checkContent(req.user, { kind: 'bio', text: '', link: out[0].url });
        set('profile_links', JSON.stringify(out));
      }
      if (b.pinnedPostId !== undefined) {
        if (b.pinnedPostId === null) set('pinned_post_id', null);
        else {
          const p = await db.get('SELECT id FROM posts WHERE id = ? AND user_id = ?', [Number(b.pinnedPostId) || 0, uid]);
          if (!p) throw new Error('You can only pin one of your own posts.');
          set('pinned_post_id', p.id);
        }
      }
      let topList = null;
      if (b.topInterests !== undefined) {
        if (!Array.isArray(b.topInterests) || b.topInterests.length > 5) throw new Error('Pick up to 5 top interests.');
        topList = [];
        for (const t of b.topInterests) {
          const type = t && t.type, id = Number(t && t.id);
          if (!['category', 'subject'].includes(type)) throw new Error('Top interests are categories or topics you follow.');
          const f = await db.get('SELECT 1 AS x FROM follows WHERE user_id = ? AND target_type = ? AND target_id = ?', [uid, type, id]);
          if (!f) throw new Error('Top interests must be categories or topics you follow.');
          if (!topList.some((x) => x.type === type && x.id === id)) topList.push({ type, id });
        }
      }
      await db.tx(async (t) => {
        if (sets.length) await t.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...vals, uid]);
        if (topList) {
          await t.run('DELETE FROM profile_top_interests WHERE user_id = ?', [uid]);
          for (let i = 0; i < topList.length; i++) await t.run('INSERT INTO profile_top_interests (user_id, position, target_type, target_id) VALUES (?,?,?,?)', [uid, i, topList[i].type, topList[i].id]);
        }
      });
    } catch (e) {
      if (e.name === 'SafetyError') return guard.answer(res, e);
      if (e.code) throw e;
      return bad(res, e.message);
    }
    if (req.nameFlag) await require('../safety/moderation').flag({ targetType: 'user', targetId: uid, targetUserId: uid, category: 'impersonation', details: req.nameFlag });
    await cleanupUnused(uid);
    res.json(await profileExtras(uid));
  }));

  // Reset the avatar back to initials (the coloured initial). Uploaded photo files that are no longer used are removed.
  app.delete('/api/profile/avatar', auth, wrap(async (req, res) => {
    await db.run("UPDATE users SET avatar_kind = 'initials', avatar_key = NULL, avatar_media = NULL WHERE id = ?", [req.user.id]);
    await cleanupUnused(req.user.id);
    res.json(await profileExtras(req.user.id));
  }));

  // ---------- public avatar / banner images (share pages and link previews are public) ----------
  const serveProfileImage = (which) => wrap(async (req, res) => {
    const un = String(req.params.username || '').slice(0, 40);
    const u = await db.get(`SELECT u.id, u.username, u.display_name, u.standing, u.banner_media, ${av.avatarCols('u')} FROM users u WHERE lower(u.username) = lower(?)`, [un]);
    if (!u || u.standing === 'banned') return res.status(404).end();
    res.set('X-Content-Type-Options', 'nosniff');
    // Versioned URLs (?v=) are immutable; a bare URL is revalidated so a changed avatar shows up right away.
    res.set('Cache-Control', req.query.v ? 'public, max-age=86400, immutable' : 'public, max-age=0, must-revalidate');
    if (which === 'banner') {
      if (!u.banner_media) return res.status(404).end();
      return res.type('image/webp').send(await storage.read(u.banner_media));
    }
    const a = av.avatarOf(u);
    if (a.kind === 'photo') return res.type('image/webp').send(await storage.read(u.av_media));
    const initial = (String(u.display_name || u.username).trim()[0] || '?').toUpperCase();
    res.type('image/svg+xml'); res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.send(av.avatarSvg(a, initial, 256));
  });
  app.get('/avatar/:username', serveProfileImage('avatar'));
  app.get('/avatar/:username/banner', serveProfileImage('banner'));
};

module.exports.profileExtras = profileExtras;
module.exports.topInterests = topInterests;
module.exports.cleanupUnused = cleanupUnused;
module.exports.BIO_MAX = BIO_MAX;

// The pinned post, shaped like any post card (only if the viewer may see it: public audience posts, or their own).
async function pinnedPost(uid, me) {
  const u = await db.get('SELECT pinned_post_id FROM users WHERE id = ?', [uid]);
  if (!u || !u.pinned_post_id) return null;
  const { POST_SELECT, shapePost } = require('../lib');
  const row = await db.get(`${POST_SELECT} WHERE p.id = @pid AND p.user_id = @uid AND (p.audience IS NULL OR p.user_id = @me)`, { me, pid: u.pinned_post_id, uid });
  return row ? shapePost(row, me) : null;
}
module.exports.pinnedPost = pinnedPost;
