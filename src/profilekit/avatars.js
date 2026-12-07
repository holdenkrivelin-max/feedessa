// Avatars: what a person looks like everywhere they appear (posts, comments, DMs, search, notifications, share pages, OG cards).
//   initials  a coloured initial on the colour of their top interest (a followed category/topic), never plain beige
//   drawn     one of the 24 built-in line-art avatars on any of the 10 category colours
//   photo     an uploaded, square-cropped photo (served publicly at /avatar/<username>, since share pages are public)
// The colour of "their top interest": the first topic they chose to show as a top interest, else the first category or
// topic they followed (oldest follow), else the first interest they picked in onboarding, else a stable colour from
// their user id (still one of the 10 category colours).
const { db } = require('../db');
const { CATEGORY_COLORS, shades } = require('../category-colors');
const art = require('../../public/js/avatar-art');

const CAT_SLUGS = Object.keys(CATEGORY_COLORS);
const isCat = (s) => typeof s === 'string' && Object.prototype.hasOwnProperty.call(CATEGORY_COLORS, s);
const DRAWN = new Set(art.KEYS);

// Columns to add to any SELECT that returns users as `alias` (default u). Returns the avatar fields with fixed names.
function avatarCols(alias = 'u') {
  const a = alias;
  return `${a}.avatar_kind AS av_kind, ${a}.avatar_key AS av_key, ${a}.avatar_color AS av_color, ${a}.avatar_media AS av_media,
    COALESCE(
      (SELECT COALESCE(pc.slug, sc.slug) FROM profile_top_interests t JOIN interests i ON i.id = t.target_id
         LEFT JOIN interests pc ON pc.id = i.id AND pc.kind = 'category' LEFT JOIN interests sc ON sc.id = i.parent_id
         WHERE t.user_id = ${a}.id ORDER BY t.position LIMIT 1),
      (SELECT COALESCE(fc.slug, fsc.slug) FROM follows f
         LEFT JOIN interests fi ON fi.id = f.target_id
         LEFT JOIN interests fc ON fc.id = fi.id AND fc.kind = 'category' LEFT JOIN interests fsc ON fsc.id = fi.parent_id
         WHERE f.user_id = ${a}.id AND f.target_type IN ('category', 'subject') ORDER BY f.created_at, f.id LIMIT 1),
      (SELECT i.slug FROM user_interests ui JOIN interests i ON i.id = ui.interest_id WHERE ui.user_id = ${a}.id ORDER BY ui.interest_id LIMIT 1)
    ) AS av_tint`;
}

// Row -> avatar descriptor. `id` is the user's id (for the stable fallback colour and cache key).
function avatarOf(r, { id, username } = {}) {
  const uid = id ?? r.id ?? r.user_id;
  const uname = username ?? r.username;
  const tint = isCat(r.av_tint) ? r.av_tint : CAT_SLUGS[Math.abs(Number(uid) || 0) % CAT_SLUGS.length];
  const rawKind = r.av_kind ?? r.avatar_kind;
  const kind = ['drawn', 'photo'].includes(rawKind) ? rawKind : 'initials';
  const media = r.av_media ?? r.avatar_media;
  if (kind === 'photo' && media) {
    const v = String(media).slice(0, 8);
    return { kind: 'photo', color: tint, url: `/avatar/${encodeURIComponent(uname)}?v=${encodeURIComponent(v)}` };
  }
  const key = r.av_key ?? r.avatar_key, col = r.av_color ?? r.avatar_color;
  if (kind === 'drawn' && DRAWN.has(key)) return { kind: 'drawn', key, color: isCat(col) ? col : tint };
  return { kind: 'initials', color: tint };
}

// Batched lookup for payloads whose query doesn't join the avatar columns (comments, messages, notifications...).
// Mutates each user object in `list` by adding `.avatar`.
async function attachAvatars(list, idKey = 'id') {
  const users = (list || []).filter((u) => u && Number.isInteger(Number(u[idKey])));
  const ids = [...new Set(users.map((u) => Number(u[idKey])))];
  if (!ids.length) return list;
  const rows = await db.all(`SELECT u.id, u.username, ${avatarCols('u')} FROM users u WHERE u.id IN (${ids.map(() => '?').join(',')})`, ids);
  const by = new Map(rows.map((r) => [r.id, r]));
  for (const u of users) { const r = by.get(Number(u[idKey])); if (r) u.avatar = avatarOf(r, { id: r.id, username: r.username }); }
  return list;
}

// SVG for a drawn avatar / initial, on a circle of a category colour. size in px.
const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
function avatarSvg(av, initial, size = 128) {
  const c = shades(isCat(av.color) ? av.color : 'lifestyle');
  const inner = av.kind === 'drawn' && art.ART[av.key]
    ? `<g transform="translate(0 0) scale(1)" style="color:${c.ink}">${art.ART[av.key]}</g>`
    : `<text x="32" y="32" text-anchor="middle" dominant-baseline="central" font-family="DejaVu Sans, sans-serif" font-weight="700" font-size="30" fill="${c.ink}">${xml(initial)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${c.bg}"/>${inner}</svg>`;
}

module.exports = { avatarCols, avatarOf, attachAvatars, avatarSvg, isCat, CAT_SLUGS, DRAWN };
