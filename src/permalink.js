// Public post permalinks at /p/:id.
// Privacy: posts are not viewable without signing in. Media at /uploads requires a
// session, every post API requires auth, and the home feed is follow-only. A
// logged-out visitor therefore sees the author and a join call to action, never
// the post body, media, tags, or comments. Open Graph / Twitter tags use the same
// public fields plus the Feedessa brand image, so iMessage can show a rich bubble
// without leaking private content. Signed-in visitors are sent to the in-app post.
const { db, wrap, intParam } = require('./lib');
const card = require('./share/card');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function publicOrigin(req) {
  const env = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
  if (env) {
    try { return new URL(env).origin; } catch { /* ignore bad env */ }
  }
  const host = req.get('host') || 'localhost';
  const proto = (req.protocol || 'http').split(',')[0].trim() || 'http';
  return `${proto}://${host}`;
}

// og: { kicker, title, subtitle, lines } renders a signed 1200x630 card (src/share/card.js) as the preview image, so every
// shared link unfurls as a Feedessa card. Pages that bring their own image keep it.
function page({ status = 200, title, description, canonical, image, body, large = false, og = null, cat = '' }) {
  return (req, res) => {
    const origin = publicOrigin(req);
    const url = canonical || `${origin}${req.path}`;
    if (og && !image) { image = card.cardUrl(origin, cat && !og.cat ? { ...og, cat } : og); large = true; }
    const img = image || `${origin}/brand/icon-512.png?r=bright1`;
    // Keep the sharer's ?ref= on every join link so attribution survives the trip to the sign-up form.
    const ref = req.shareRef && req.shareRef.username;
    if (ref) body = String(body).replaceAll('href="/#/auth"', `href="/?ref=${encodeURIComponent(ref)}#/auth"`);
    const desc = description || 'Your Interests. Your Feed.';
    // A page that carries someone's ?ref= (cookie, "shared by", join links) is per-visitor: never cache it in a shared cache.
    res.status(status).type('html').set('Cache-Control', status !== 200 ? 'no-store' : ref ? 'private, max-age=60, must-revalidate' : 'public, max-age=60, must-revalidate');
    res.send(`<!doctype html>
<html lang="en"${/^[a-z]+$/.test(cat) ? ` data-cat="${cat}"` : ''}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#fbf6ea">
  <meta name="color-scheme" content="light">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <style>html,body{background:#fbf6ea;color:#1f1a17;color-scheme:light}</style>
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}">
  <meta name="author" content="Viresa Labs">
  <meta name="copyright" content="© ${new Date().getFullYear()} Viresa Labs. All rights reserved.">
  <link rel="canonical" href="${esc(url)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Feedessa">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:url" content="${esc(url)}">
  <meta property="og:image" content="${esc(img)}">${large ? '\n  <meta property="og:image:width" content="1200">\n  <meta property="og:image:height" content="630">' : ''}
  <meta name="twitter:card" content="${large ? 'summary_large_image' : 'summary'}">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(desc)}">
  <meta name="twitter:image" content="${esc(img)}">
  <link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32.png?r=bright1">
  <link rel="apple-touch-icon" sizes="180x180" href="/brand/favicon-180.png?r=bright1">
  <link rel="stylesheet" href="/css/app.css">
  <link rel="stylesheet" href="/css/showcase.css">
  <link rel="stylesheet" href="/css/categories.css">
  <link rel="stylesheet" href="/css/theme.css">
  <link rel="stylesheet" href="/css/daily.css">
  <link rel="stylesheet" href="/css/share.css">
  <link rel="stylesheet" href="/css/profile.css">
</head>
<body>
  <div class="shell permalink-page">
    <header class="topbar">
      <a class="brand" href="/">
        <img class="mark" src="/brand/icon-192.png?r=bright1" width="34" height="34" alt="">
        <span class="brand-name">Feedessa</span>
      </a>
    </header>
    <main>${body}</main>
    <footer class="footer"><div class="eona">Powered by Eona OS</div><div class="copyright">© ${new Date().getFullYear()} Viresa Labs. All rights reserved.</div></footer>
  </div>
</body>
</html>`);
  };
}

module.exports = (app) => {
  app.get('/p/:id', wrap(async (req, res) => {
    const id = intParam(req.params.id);
    const miss = () => page({
      status: 404,
      title: 'This post isn’t available — Feedessa',
      description: 'Your Interests. Your Feed.',
      canonical: `${publicOrigin(req)}${req.path}`,
      body: `<p class="kicker">Permalink</p>
        <h1>This post isn’t available</h1>
        <p class="muted">It may have been deleted, or the link might be wrong.</p>
        <p class="permalink-cta"><a class="btn accent" href="/">Back to Feedessa</a></p>`,
    })(req, res);

    if (!id) return miss();
    const row = await db.get('SELECT p.id, u.username, u.display_name, u.account_type FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id = ?', [id]);
    if (!row) return miss();

    if (req.user) return res.redirect(302, `/#/post/${row.id}`);

    const name = row.display_name || row.username;
    const at = '@' + row.username;
    const publisher = row.account_type === 'publisher' ? ' · Publisher' : '';
    const title = `${name} (${at}) on Feedessa`;
    const description = `Join Feedessa to follow ${at}. Your Interests. Your Feed.`;
    const initial = (String(name).trim()[0] || '?').toUpperCase();
    return page({
      title,
      description,
      canonical: `${publicOrigin(req)}/p/${row.id}`,
      og: { kicker: 'Shared post' + publisher, title: `A post from ${name}`, subtitle: `${at} on Feedessa. Post content stays in Feedessa for people who follow the source.`, avatar: row.username },
      body: `<p class="kicker">Shared post</p>
        <h1>A post from ${esc(name)}</h1>
        <p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card">
          <div class="row gap">
            <img class="avatar pav" src="/avatar/${encodeURIComponent(row.username)}" alt="" width="40" height="40">
            <div>
              <b>${esc(name)}</b>
              <div class="muted small">${esc(at)}${publisher}</div>
            </div>
          </div>
          <p class="muted" style="margin:.8rem 0 0">Post content stays in Feedessa, for people who follow the source. Sign up to follow ${esc(at)} and see their posts in your feed — never an algorithm.</p>
        </div>
        <p class="permalink-cta"><a class="btn accent block" href="/#/auth">Join Feedessa to follow</a></p>
        <p class="center small"><a href="/#/tour">See how Feedessa works</a></p>`,
    })(req, res);
  }));
};
module.exports.page = page;
module.exports.publicOrigin = publicOrigin;
module.exports.esc = esc;
