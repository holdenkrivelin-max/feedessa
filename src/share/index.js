// Sharing: the one server side of the Share button on every surface.
//
//   ?ref=<username>   Any public link may carry the sharer's username. The first request sets a signed 30-day cookie
//                     (so it survives the trip to the sign-up form), counts one "open" per visitor per day (crawlers
//                     and link-preview bots are not counted) and, when that visitor creates an account, one
//                     `referrals` row credits the sharer. Self-referrals and suspended/banned sharers never count.
//   /s/...            Public preview pages with Open Graph cards (topic, category, community, place, source, the app
//                     itself, and frozen Becka / Beck "picks" snapshots). They show only what is already public.
//   /api/share/...    Event log, "your reach" stats, and snapshot create/revoke (signed in).
const crypto = require('crypto');
const { db, bad, wrap, intParam } = require('../lib');
const sc = require('../safety/crypto');
const kb = require('../knowledge');
const CATEGORIES = require('../categories');
const { page, publicOrigin, esc } = require('../permalink');
const card = require('./card');

const USER_RE = /^[A-Za-z0-9_]{3,20}$/;
const KINDS = ['post', 'user', 'topic', 'category', 'community', 'place', 'source', 'item', 'tag', 'product', 'ftf', 'week', 'becka', 'beck', 'app', 'feed', 'prompt'];
const CHANNELS = ['native', 'copy', 'sms', 'email', 'x', 'whatsapp', 'qr', 'image'];
const COOKIE = 'fref';
const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|facebot|embedly|whatsapp|telegram|skype|discord|slack|twitter|linkedin|pinterest|applebot|imessage|curl|wget|python|node-fetch|undici|headless|lighthouse|monitor|uptime|render/i;

// What a public path means, for stats ("topic", "science/space") and as the cookie's "where did they come from".
function describe(p) {
  const s = String(p || '/').split('?')[0];
  let m;
  if ((m = s.match(/^\/p\/(\d+)$/))) return { kind: 'post', target: m[1] };
  if ((m = s.match(/^\/u\/([^/]+)$/))) return { kind: 'user', target: m[1].toLowerCase() };
  if ((m = s.match(/^\/s\/topic\/([^/]+)\/([^/]+)$/))) return { kind: 'topic', target: `${m[1]}/${m[2]}` };
  if ((m = s.match(/^\/s\/cat\/([^/]+)$/))) return { kind: 'category', target: m[1] };
  if ((m = s.match(/^\/s\/c\/(\d+)$/))) return { kind: 'community', target: m[1] };
  if ((m = s.match(/^\/s\/place\/(\d+)$/))) return { kind: 'place', target: m[1] };
  if ((m = s.match(/^\/s\/source\/(\d+)$/))) return { kind: 'source', target: m[1] };
  if ((m = s.match(/^\/s\/(becka|beck)\/([A-Za-z0-9_-]+?)(?:\.png)?$/))) return { kind: m[1], target: m[2].slice(0, 6) };
  if (/^\/s\/(person|subject)\/\d+$/.test(s)) return { kind: 'hop', target: '' }; // redirects to a real page: that page counts the open
  if ((m = s.match(/^\/t\/(\d+)$/))) return { kind: 'tag', target: m[1] };
  if ((m = s.match(/^\/product\/([^/]+)$/))) return { kind: 'product', target: m[1].slice(0, 60) };
  if (s === '/ff') return { kind: 'ftf', target: '' };
  if ((m = s.match(/^\/w\/([A-Za-z0-9_-]+)$/))) return { kind: 'week', target: m[1].slice(0, 6) };
  return { kind: 'app', target: '' };
}
const cleanTarget = (t) => String(t || '').replace(/[^A-Za-z0-9/_.:-]/g, '').slice(0, 60);

// ---------- ?ref= capture ----------
const refCache = new Map(); // lower(username) -> { at, row }
async function lookupRef(name) {
  const k = String(name).toLowerCase();
  const hit = refCache.get(k);
  if (hit && Date.now() - hit.at < 60000) return hit.row;
  const row = (await db.get("SELECT id, username, display_name FROM users WHERE lower(username) = lower(?) AND standing = 'good'", [name])) || null;
  if (refCache.size > 2000) refCache.clear();
  refCache.set(k, { at: Date.now(), row });
  return row;
}
const parseCookie = (v) => {
  if (typeof v !== 'string') return null;
  const [id, username, kind, target] = v.split('~');
  return /^\d+$/.test(id || '') && USER_RE.test(username || '') ? { id: Number(id), username, kind: kind || 'app', target: target || '' } : null;
};
const visitorKey = (req) => {
  const day = new Date().toISOString().slice(0, 10);
  return sc.hmac('share-visitor', `${req.ip}|${String(req.get('user-agent') || '').slice(0, 200)}|${day}`).slice(0, 24);
};

function refMiddleware(app) {
  return async (req, res, next) => {
    try {
      const c = parseCookie(req.signedCookies && req.signedCookies[COOKIE]);
      if (c) req.shareRef = c;
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/') || typeof req.query.ref !== 'string' || !USER_RE.test(req.query.ref)) return next();
      const u = await lookupRef(req.query.ref);
      if (!u || (req.user && req.user.id === u.id)) return next();
      let d = describe(req.path);
      // The join link on a preview page lands on "/": keep what they originally opened (a topic, a picks page...) as the source.
      if (c && c.id === u.id && d.kind === 'app') d = { kind: c.kind, target: c.target };
      const target = cleanTarget(d.target);
      req.shareRef = { id: u.id, username: u.username, kind: d.kind === 'hop' ? 'app' : d.kind, target };
      if (!req.user) res.cookie(COOKIE, `${u.id}~${u.username}~${d.kind === 'hop' ? 'app' : d.kind}~${target}`, { httpOnly: true, sameSite: 'lax', signed: true, maxAge: 30 * 864e5, secure: app.locals.cookieSecure, path: '/' });
      const human = req.method === 'GET' && d.kind !== 'hop' && !BOT_RE.test(String(req.get('user-agent') || '')) && (req.get('sec-fetch-dest') || 'document') === 'document';
      if (human) db.run('INSERT INTO share_clicks (referrer_id, kind, target, visitor) VALUES (?,?,?,?) ON CONFLICT DO NOTHING', [u.id, d.kind, target, visitorKey(req)]).catch(() => {});
    } catch { /* attribution must never break a page */ }
    next();
  };
}

// Called once, right after a new account is created: credit whoever's link brought this person here.
async function attribute(req, res, newUserId) {
  try {
    let ref = req.shareRef && parseCookie(`${req.shareRef.id}~${req.shareRef.username}~${req.shareRef.kind}~${req.shareRef.target}`);
    if (!ref && req.body && typeof req.body.ref === 'string' && USER_RE.test(req.body.ref)) {
      const u = await lookupRef(req.body.ref);
      if (u) ref = { id: u.id, username: u.username, kind: 'app', target: '' };
    }
    if (!ref || ref.id === newUserId) return null;
    if (!(await db.get("SELECT 1 AS x FROM users WHERE id = ? AND standing = 'good'", [ref.id]))) return null;
    await db.run('INSERT INTO referrals (referrer_id, referred_id, kind, target) VALUES (?,?,?,?) ON CONFLICT DO NOTHING', [ref.id, newUserId, ref.kind, cleanTarget(ref.target)]);
    res.clearCookie(COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: req.app.locals.cookieSecure });
    return ref.id;
  } catch { return null; }
}

// ---------- public-safe views of the things people share ----------
const catName = Object.fromEntries(CATEGORIES.map((c) => [c.slug, c.name]));
const IN_APP = 'Open in Feedessa';
const joinHref = '/#/auth'; // page() adds ?ref= when there is one
const sharedBy = (req) => (req.shareRef ? `<p class="small muted">Shared by <b>@${esc(req.shareRef.username)}</b></p>` : '');
const cta = (req, label = 'Join Feedessa', href) => (req.user
  ? `<p class="permalink-cta"><a class="btn accent block" href="${esc(href || '/')}">${IN_APP}</a></p>`
  : `<p class="permalink-cta"><a class="btn accent block" href="${joinHref}">${esc(label)}</a></p><p class="center small"><a href="/#/tour">See how Feedessa works</a></p>`);
const list = (items) => `<ul class="share-list">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
const notFound = (req, res, what) => page({ status: 404, title: `This ${what} isn’t available — Feedessa`, body: `<p class="kicker">Shared on Feedessa</p><h1>This ${esc(what)} isn’t available</h1><p class="muted">It may have been removed, or the link might be wrong.</p><p class="permalink-cta"><a class="btn accent" href="/">Back to Feedessa</a></p>` })(req, res);

async function publicSources(where, params, limit = 6) {
  return db.all(`SELECT id, name, kind FROM sources WHERE active AND NOT user_added AND ${where} ORDER BY name LIMIT ${limit}`, params);
}
const KIND_LABEL = () => require('../sources').KIND_LABEL;

module.exports = (app) => {
  const auth = app.locals.auth;
  const limit = app.locals.limit;

  // =============== API ===============
  app.post('/api/share/event', auth, limit(120, 60000), wrap(async (req, res) => {
    const { kind, target, channel } = req.body || {};
    if (!KINDS.includes(kind)) return bad(res, 'Unknown share type.');
    const ch = CHANNELS.includes(channel) ? channel : 'copy';
    await db.run('INSERT INTO share_events (user_id, kind, target, channel) VALUES (?,?,?,?)', [req.user.id, kind, cleanTarget(target), ch]);
    res.json({ ok: true });
  }));

  app.get('/api/share/stats', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const [shared, opened, joined, byShared, byOpened, byJoined, snaps] = await Promise.all([
      db.get('SELECT COUNT(*) AS n FROM share_events WHERE user_id = ?', [me]),
      db.get('SELECT COUNT(*) AS n FROM share_clicks WHERE referrer_id = ?', [me]),
      db.get('SELECT COUNT(*) AS n FROM referrals WHERE referrer_id = ?', [me]),
      db.all('SELECT kind, COUNT(*) AS n FROM share_events WHERE user_id = ? GROUP BY kind', [me]),
      db.all('SELECT kind, COUNT(*) AS n FROM share_clicks WHERE referrer_id = ? GROUP BY kind', [me]),
      db.all('SELECT kind, COUNT(*) AS n FROM referrals WHERE referrer_id = ? GROUP BY kind', [me]),
      db.all('SELECT token, kind, payload, created_at FROM share_snapshots WHERE user_id = ? ORDER BY created_at DESC LIMIT 10', [me]),
    ]);
    const map = {};
    for (const [key, rows] of [['shared', byShared], ['opened', byOpened], ['joined', byJoined]]) for (const r of rows) (map[r.kind] = map[r.kind] || { kind: r.kind, shared: 0, opened: 0, joined: 0 })[key] = Number(r.n);
    const origin = publicOrigin(req);
    res.json({
      shared: Number(shared.n), opened: Number(opened.n), joined: Number(joined.n),
      byKind: Object.values(map).sort((a, b) => b.opened + b.joined * 5 + b.shared - (a.opened + a.joined * 5 + a.shared)),
      inviteUrl: `${origin}/s/join?ref=${encodeURIComponent(req.user.username)}`,
      snapshots: snaps.map((s) => ({ token: s.token, kind: s.kind, items: (s.payload.items || []).length, createdAt: s.created_at, url: `${origin}/s/${s.kind}/${s.token}?ref=${encodeURIComponent(req.user.username)}` })),
    });
  }));

  // Who sent me? (for the "invited by" line on the sign-up screen; reads only the signed cookie)
  app.get('/api/share/ref', wrap(async (req, res) => {
    const c = req.shareRef;
    const u = c ? await lookupRef(c.username) : null;
    res.json({ referrer: u ? { username: u.username, displayName: u.display_name } : null });
  }));

  // ---- Becka / Beck "picks" snapshots: choose what goes on the page, then it is frozen behind a token ----
  const publicRow = {
    user: async (id) => { const u = await db.get("SELECT username, display_name, account_type FROM users WHERE id = ? AND standing = 'good'", [id]); return u && { t: 'person', name: u.display_name || u.username, handle: '@' + u.username, role: u.account_type === 'publisher' ? 'Publisher' : 'Creator', path: `/u/${u.username}` }; },
    community: async (id) => { const c = await db.get('SELECT co.id, co.name, i.name AS cat FROM communities co JOIN interests i ON i.id = co.category_id WHERE co.id = ?', [id]); return c && { t: 'community', name: c.name, role: `Community · ${c.cat}`, path: `/s/c/${c.id}` }; },
    source: async (id) => { const s = await db.get('SELECT id, name, kind FROM sources WHERE id = ? AND active', [id]); return s && { t: 'source', name: s.name, role: `${KIND_LABEL()[s.kind] || 'Source'} · public feed`, path: `/s/source/${s.id}` }; },
    center: async (id) => { const c = await db.get('SELECT id, name, place_kind FROM centers WHERE id = ?', [id]); return c && { t: 'place', name: c.name, role: c.place_kind ? `Place · ${c.place_kind}` : 'Place', path: `/s/place/${c.id}` }; },
    subject: async (id) => { const s = await db.get("SELECT s.name, c.slug AS cat FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.id = ? AND s.kind = 'subject'", [id]); return s && { t: 'topic', name: s.name, role: `Topic · ${catName[s.cat] || ''}`.replace(/ · $/, ''), path: `/s/cat/${s.cat}` }; },
  };
  async function candidates(who, me) {
    const out = [];
    if (who === 'becka') {
      const payload = await app.locals.beckaPayload(me);
      for (const s of payload.suggestions) {
        if (!['creator', 'publisher', 'community', 'source', 'center', 'subject'].includes(s.kind) || !s.accept || !publicRow[s.accept.type]) continue;
        const row = await publicRow[s.accept.type](s.accept.id);
        if (row) out.push({ key: s.key, ...row });
      }
    } else {
      const payload = await app.locals.beckPayload(me);
      for (const s of payload.suggestions) {
        const t = s.topic && kb.topic(s.topic.key);
        if (t) out.push({ key: s.key, t: 'topic', name: t.name, role: `Topic · ${t.categoryName}`, path: `/s/topic/${t.category}/${t.slug}` });
      }
      for (const p of payload.followingPlaces || []) { const row = await publicRow.center(p.id); if (row) out.push({ key: `place:${p.id}`, ...row }); }
    }
    const seen = new Set();
    return out.filter((x) => !seen.has(x.path) && seen.add(x.path)).slice(0, 12);
  }
  const WHO = (req, res, next) => (['becka', 'beck'].includes(req.params.who) ? next() : bad(res, 'Pick Becka or Beck.', 404));
  app.get('/api/share/picks/:who', auth, WHO, limit(20, 60000), wrap(async (req, res) => {
    res.json({ who: req.params.who, items: (await candidates(req.params.who, req.user.id)).map(({ key, name, role, handle }) => ({ key, name, role, handle })) });
  }));
  app.post('/api/share/picks/:who', auth, WHO, limit(10, 60000), wrap(async (req, res) => {
    const who = req.params.who;
    const keys = Array.isArray(req.body.keys) ? new Set(req.body.keys.filter((k) => typeof k === 'string').slice(0, 30)) : null;
    // The server rebuilds the list itself: what the browser sends only chooses among real, current picks.
    const items = (await candidates(who, req.user.id)).filter((c) => !keys || keys.has(c.key)).map(({ key, ...rest }) => rest);
    if (!items.length) return bad(res, `Choose at least one of ${who === 'becka' ? 'Becka' : 'Beck'}’s picks to share.`);
    const token = crypto.randomBytes(12).toString('base64url');
    const payload = { name: req.user.display_name || req.user.username, username: req.user.username, items };
    await db.run('INSERT INTO share_snapshots (token, user_id, kind, payload) VALUES (?,?,?,?::jsonb)', [token, req.user.id, who, JSON.stringify(payload)]);
    res.json({ ok: true, token, url: `/s/${who}/${token}`, items: items.length });
  }));
  app.delete('/api/share/snapshot/:token', auth, wrap(async (req, res) => {
    await db.run('DELETE FROM share_snapshots WHERE token = ? AND user_id = ?', [String(req.params.token).slice(0, 40), req.user.id]);
    res.json({ ok: true });
  }));

  // =============== signed Open Graph card ===============
  const pngCache = new Map();
  app.get('/og/card.png', wrap(async (req, res) => {
    const n = card.fromQuery(req.query);
    if (!n) return res.status(404).type('text').send('Not found');
    card.setAvatarRenderer(require('../profilekit/og-avatar').avatarPng);
    // A card with an avatar changes when the person changes their avatar, so those are rendered fresh.
    const key = n.a ? null : JSON.stringify(n);
    let png = pngCache.get(key);
    if (!png) { png = await card.render(n); if (key) { if (pngCache.size > 200) pngCache.clear(); pngCache.set(key, png); } }
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400', 'Cross-Origin-Resource-Policy': 'cross-origin' }).send(png);
  }));

  // =============== public preview pages ===============
  const origin = (req) => publicOrigin(req);

  app.get('/s/join', (req, res) => {
    if (req.user) return res.redirect(302, '/');
    return page({
      title: 'Feedessa — Your Interests. Your Feed.',
      description: 'A personal feed you build yourself: follow the people, topics and places you care about. Never an algorithm.',
      canonical: `${origin(req)}/s/join`,
      og: { kicker: 'Join Feedessa', title: 'Your Interests. Your Feed.', subtitle: 'Follow what you care about. Nothing else.', lines: ['Only what you follow, newest first', 'Becka finds people, Beck explores topics and places', 'Real public sources from day one'] },
      body: `<p class="kicker">Join Feedessa</p><h1>Your Interests. Your Feed.</h1>
        <div class="card permalink-card"><p style="margin:0">A personal feed you build yourself. You only see what you follow, newest first — never an algorithm.</p>
        ${list(['Real public sources and topics from day one', 'Becka finds people worth following, Beck explores topics and places', 'Nothing is ever followed for you'])}</div>
        ${sharedBy(req)}${cta(req)}`,
    })(req, res);
  });

  app.get('/s/cat/:slug', wrap(async (req, res) => {
    const c = kb.category(String(req.params.slug));
    if (!c) return notFound(req, res, 'interest');
    if (req.user) return res.redirect(302, `/#/cat/${c.slug}`);
    const sources = await publicSources('? = ANY(categories)', [c.slug], 6);
    const lines = c.topics.slice(0, 4).map((t) => t.name);
    return page({
      cat: c.slug,
      title: `${c.name} on Feedessa`,
      description: `${clipText(c.intro, 150)} Follow what you like. Your Interests. Your Feed.`,
      canonical: `${origin(req)}/s/cat/${c.slug}`,
      og: { kicker: 'Interest on Feedessa', title: c.name, subtitle: clipText(c.intro, 130), lines },
      body: `<p class="kicker">Interest</p><h1>${esc(c.name)}</h1><p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card"><p style="margin:0">${esc(c.intro)}</p>
        <h3 class="share-h">Topics</h3>${list(c.topics.slice(0, 8).map((t) => esc(t.name)))}
        ${sources.length ? `<h3 class="share-h">Real public sources</h3>${list(sources.map((s) => `${esc(s.name)} <span class="muted small">· ${esc(KIND_LABEL()[s.kind] || 'Source')}</span>`))}` : ''}</div>
        ${sharedBy(req)}${cta(req, 'Join Feedessa', `/#/cat/${c.slug}`)}`,
    })(req, res);
  }));

  app.get('/s/topic/:cat/:slug', wrap(async (req, res) => {
    const t = kb.topic(`${req.params.cat}/${req.params.slug}`);
    if (!t) return notFound(req, res, 'topic');
    if (req.user) return res.redirect(302, `/#/topic/${t.key}`);
    const sources = await publicSources('? = ANY(topics)', [t.key], 6);
    const rel = kb.related(t).slice(0, 5);
    return page({
      cat: t.category,
      title: `${t.name} — ${t.categoryName} on Feedessa`,
      description: `${clipText(t.about, 150)} Follow what you like. Your Interests. Your Feed.`,
      canonical: `${origin(req)}/s/topic/${t.key}`,
      og: { kicker: `Topic · ${t.categoryName}`, title: t.name, subtitle: clipText(t.about, 130), lines: sources.slice(0, 3).map((s) => s.name) },
      body: `<p class="kicker">Topic · ${esc(t.categoryName)}</p><h1>${esc(t.name)}</h1><p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card"><p style="margin:0">${esc(t.about)}</p>
        ${sources.length ? `<h3 class="share-h">Real public sources</h3>${list(sources.map((s) => `${esc(s.name)} <span class="muted small">· ${esc(KIND_LABEL()[s.kind] || 'Source')}</span>`))}` : ''}
        ${t.sources && t.sources.length ? `<h3 class="share-h">What to look for</h3>${list(t.sources.slice(0, 5).map((x) => esc(x[0].toUpperCase() + x.slice(1))))}` : ''}
        ${rel.length ? `<h3 class="share-h">Related</h3><p class="muted" style="margin:0">${rel.map((r) => esc(r.name)).join(' · ')}</p>` : ''}</div>
        ${sharedBy(req)}${cta(req, 'Join Feedessa', `/#/topic/${t.key}`)}`,
    })(req, res);
  }));

  app.get('/s/c/:id', wrap(async (req, res) => {
    const id = intParam(req.params.id);
    const c = id && await db.get('SELECT co.id, co.name, co.description, i.name AS cat, (SELECT COUNT(*) FROM follows f WHERE f.target_type = \'community\' AND f.target_id = co.id) AS followers FROM communities co JOIN interests i ON i.id = co.category_id WHERE co.id = ?', [id]);
    if (!c) return notFound(req, res, 'community');
    if (req.user) return res.redirect(302, `/#/c/${c.id}`);
    const n = Number(c.followers);
    return page({
      cat: (require('../categories').find((x) => x.name === c.cat) || {}).slug || '',
      title: `${c.name} — a community on Feedessa`,
      description: `${c.cat} · ${n === 1 ? '1 follower' : n + ' followers'}. Join Feedessa to follow it. Your Interests. Your Feed.`,
      canonical: `${origin(req)}/s/c/${c.id}`,
      og: { kicker: `Community · ${c.cat}`, title: c.name, subtitle: clipText(c.description, 130), lines: [n === 1 ? '1 follower' : `${n} followers`] },
      body: `<p class="kicker">Community · ${esc(c.cat)}</p><h1>${esc(c.name)}</h1><p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card">${c.description ? `<p style="margin:0">${esc(c.description)}</p>` : ''}<p class="muted small" style="margin:.6rem 0 0">${n === 1 ? '1 follower' : n + ' followers'} · posts stay in Feedessa for people who follow it.</p></div>
        ${sharedBy(req)}${cta(req, 'Join Feedessa to follow', `/#/c/${c.id}`)}`,
    })(req, res);
  }));

  app.get('/s/place/:id', wrap(async (req, res) => {
    const id = intParam(req.params.id);
    const c = id && await db.get('SELECT ce.id, ce.name, ce.place_kind, ce.description, (SELECT COUNT(*) FROM follows f WHERE f.target_type = \'center\' AND f.target_id = ce.id) AS followers FROM centers ce WHERE ce.id = ?', [id]);
    if (!c) return notFound(req, res, 'place');
    if (req.user) return res.redirect(302, `/#/center/${c.id}`);
    const n = Number(c.followers);
    const kind = c.place_kind || 'Place';
    return page({
      title: `${c.name} on Feedessa`,
      description: `${kind}${n ? ` · ${n === 1 ? '1 follower' : n + ' followers'}` : ''}. Follow places you care about on Feedessa. Your Interests. Your Feed.`,
      canonical: `${origin(req)}/s/place/${c.id}`,
      og: { kicker: `Place · ${kind}`, title: c.name, subtitle: clipText(c.description, 130), lines: n ? [n === 1 ? '1 follower' : `${n} followers`] : [] },
      body: `<p class="kicker">Place · ${esc(kind)}</p><h1>${esc(c.name)}</h1><p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card">${c.description ? `<p style="margin:0">${esc(clipText(c.description, 300))}</p>` : ''}<p class="muted small" style="margin:.6rem 0 0">Follow a place and what is posted there joins your feed — only after you tap Follow.</p></div>
        ${sharedBy(req)}${cta(req, 'Join Feedessa to follow', `/#/center/${c.id}`)}`,
    })(req, res);
  }));

  app.get('/s/source/:id', wrap(async (req, res) => {
    const id = intParam(req.params.id);
    const s = id && await db.get('SELECT id, name, kind, homepage, why FROM sources WHERE id = ? AND active', [id]);
    if (!s) return notFound(req, res, 'source');
    if (req.user) return res.redirect(302, `/#/source/${s.id}`);
    const items = await db.all('SELECT title FROM source_items WHERE source_id = ? ORDER BY published_at DESC LIMIT 3', [s.id]);
    const label = KIND_LABEL()[s.kind] || 'Source';
    let host = ''; try { host = new URL(s.homepage).hostname.replace(/^www\./, ''); } catch { /* none */ }
    return page({
      title: `${s.name} on Feedessa`,
      description: `${label} · ${clipText(s.why, 120)} Follow it on Feedessa. Your Interests. Your Feed.`,
      canonical: `${origin(req)}/s/source/${s.id}`,
      og: { kicker: `${label} on Feedessa`, title: s.name, subtitle: clipText(s.why, 130), lines: items.map((i) => i.title) },
      body: `<p class="kicker">${esc(label)}</p><h1>${esc(s.name)}</h1><p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card"><p style="margin:0">${esc(s.why)}</p>
        ${items.length ? `<h3 class="share-h">Latest${host ? ` from ${esc(host)}` : ''}</h3>${list(items.map((i) => esc(i.title)))}` : ''}
        <p class="muted small" style="margin:.6rem 0 0">Titles come from the publisher’s public feed; Feedessa links back to the original.</p></div>
        ${sharedBy(req)}${cta(req, 'Join Feedessa to follow', `/#/source/${s.id}`)}`,
    })(req, res);
  }));

  // Id-based entry points used by Becka / Beck cards (they know ids, not usernames or slugs): hop to the real page, keeping ?ref=.
  const qsOf = (req) => { const i = req.originalUrl.indexOf('?'); return i < 0 ? '' : req.originalUrl.slice(i); };
  app.get('/s/person/:id', wrap(async (req, res) => {
    const id = intParam(req.params.id);
    const u = id && await db.get("SELECT username FROM users WHERE id = ? AND standing = 'good'", [id]);
    if (!u) return notFound(req, res, 'profile');
    res.redirect(302, `/u/${encodeURIComponent(u.username)}${qsOf(req)}`);
  }));
  app.get('/s/subject/:id', wrap(async (req, res) => {
    const id = intParam(req.params.id);
    const s = id && await db.get("SELECT s.name, s.slug, c.slug AS cat FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.id = ? AND s.kind = 'subject'", [id]);
    if (!s) return notFound(req, res, 'topic');
    const t = kb.topicsIn(s.cat).find((x) => x.slug === s.slug || x.name.toLowerCase() === s.name.toLowerCase());
    res.redirect(302, (t ? `/s/topic/${t.key}` : `/s/cat/${s.cat}`) + qsOf(req));
  }));
  // A map place Beck found (OpenStreetMap, not yet a Feedessa place): the link carries a signed copy of the three facts shown.
  app.get('/s/osm', (req, res) => {
    const q = req.query; const n = String(q.n || '').slice(0, 120); const k = String(q.k || '').slice(0, 60); const r = String(q.r || '').slice(0, 40);
    if (!n || String(q.sig || '') !== osmSig(n, k, r)) return notFound(req, res, 'place');
    const osm = /^osm:(node|way|relation)\/\d+$/.test(r) ? `https://www.openstreetmap.org/${r.replace('osm:', '')}` : '';
    return page({
      title: `${n} on Feedessa`, description: `${k || 'Place'} found with Beck on Feedessa. Your Interests. Your Feed.`,
      canonical: `${origin(req)}/s/osm?${new URLSearchParams({ n, k, r, sig: String(q.sig) })}`,
      og: { kicker: `Place${k ? ' · ' + k : ''}`, title: n, subtitle: 'Found with Beck, Feedessa’s explorer' },
      body: `<p class="kicker">Place${k ? ' · ' + esc(k) : ''}</p><h1>${esc(n)}</h1><p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card"><p style="margin:0">Beck, Feedessa’s explorer, found this on the map. Follow places and what is posted there joins your feed — only after you tap Follow.</p>
        <p class="muted small" style="margin:.6rem 0 0">Place data © OpenStreetMap contributors${osm ? ` · <a href="${esc(osm)}" rel="noopener nofollow">see on the map</a>` : ''}</p></div>
        ${sharedBy(req)}${cta(req, 'Join Feedessa', '/')}`,
    })(req, res);
  });

  // Becka / Beck picks, frozen at the moment they were shared.
  const SNAP = {
    becka: { who: 'Becka', kicker: 'Becka’s picks', line: 'people, communities and sources worth following' },
    beck: { who: 'Beck', kicker: 'Beck’s picks', line: 'topics and places worth exploring' },
  };
  const TOKEN_RE = /^[A-Za-z0-9_-]{16}$/;
  async function snapshot(req) {
    const t = String(req.params.token);
    return TOKEN_RE.test(t) ? db.get('SELECT token, kind, payload FROM share_snapshots WHERE token = ? AND kind = ?', [t, req.params.who]) : null;
  }
  for (const who of ['becka', 'beck']) {
    app.get(`/s/${who}/:token`, wrap(async (req, res) => {
      req.params.who = who;
      const s = await snapshot(req);
      if (!s) return notFound(req, res, 'list of picks');
      const meta = SNAP[who]; const p = s.payload;
      const items = p.items || [];
      return page({
        title: `${meta.who}’s picks for ${p.name} — Feedessa`,
        description: `${p.name} (@${p.username}) shared ${meta.who}’s picks on Feedessa: ${meta.line}. Your Interests. Your Feed.`,
        canonical: `${origin(req)}/s/${who}/${s.token}`,
        og: { kicker: `${meta.kicker} · shared by @${p.username}`, title: `${meta.who}’s picks for ${p.name}`, subtitle: `${items.length} ${meta.line}`, lines: items.slice(0, 4).map((i) => `${i.name} · ${i.role}`) },
        body: `<p class="kicker">${esc(meta.kicker)}</p><h1>${esc(meta.who)}’s picks for ${esc(p.name)}</h1><p class="tagline">Your Interests. Your Feed.</p>
          <div class="card permalink-card">${list(items.map((i) => `<a href="${esc(i.path)}"><b>${esc(i.name)}</b></a> <span class="muted small">${i.handle ? esc(i.handle) + ' · ' : ''}${esc(i.role)}</span>`))}
          <p class="muted small" style="margin:.6rem 0 0">A frozen list chosen by @${esc(p.username)}. Nothing is followed for you.</p></div>
          ${cta(req, 'Join Feedessa', '/')}`,
      })(req, res);
    }));
  }
};

function clipText(s, n) { return card.clip(s, n); }
function osmSig(n, k, r) { return sc.hmac('osm-place', `${n}|${k}|${r}`).slice(0, 24); }
// Public path for a map place (name, kind, osm ref) found by Beck.
module.exports.osmPath = (p) => `/s/osm?${new URLSearchParams({ n: String(p.name).slice(0, 120), k: String(p.kind || '').slice(0, 60), r: String(p.ref || '').slice(0, 40), sig: osmSig(String(p.name).slice(0, 120), String(p.kind || '').slice(0, 60), String(p.ref || '').slice(0, 40)) })}`;
module.exports.refMiddleware = refMiddleware;
module.exports.attribute = attribute;
module.exports.describe = describe;
module.exports.KINDS = KINDS;
