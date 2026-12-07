// Public, server-rendered /conduct and /safety pages (readable without an account, linkable, and fast
// on a phone). Same Bright theme files as the app. Transparency numbers come straight from the
// database; when there are none the page says so instead of inventing any.
const { wrap } = require('../lib');
const conduct = require('./conduct');
const guard = require('./guard');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const copyright = () => `© ${new Date().getFullYear()} Viresa Labs. All rights reserved.`;

function layout(req, res, { title, description, body }) {
  res.type('html').set('Cache-Control', 'public, max-age=120, must-revalidate');
  res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#fbf6ea">
  <meta name="color-scheme" content="light">
  <style>html,body{background:#fbf6ea;color:#1f1a17;color-scheme:light}</style>
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="author" content="Viresa Labs">
  <meta name="copyright" content="${esc(copyright())}">
  <meta property="og:site_name" content="Feedessa">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32.png?r=bright1">
  <link rel="apple-touch-icon" sizes="180x180" href="/brand/favicon-180.png?r=bright1">
  <link rel="stylesheet" href="/css/app.css">
  <link rel="stylesheet" href="/css/theme.css">
  <link rel="stylesheet" href="/css/safety.css">
</head>
<body>
  <div class="shell doc-page">
    <header class="topbar">
      <a class="brand" href="/"><img class="mark" src="/brand/icon-192.png?r=bright1" width="34" height="34" alt=""><span class="brand-name">Feedessa</span></a>
      <nav class="doc-nav" aria-label="Safety pages"><a href="/conduct"${req.path === '/conduct' ? ' aria-current="page"' : ''}>Code of Conduct</a><a href="/safety"${req.path === '/safety' ? ' aria-current="page"' : ''}>Safety</a></nav>
    </header>
    <main id="main">${body}</main>
    <footer class="footer"><div class="eona">Powered by Eona OS</div><div class="copyright">${esc(copyright())}</div></footer>
  </div>
</body>
</html>`);
}

function conductPage(req, res) {
  layout(req, res, {
    title: 'Code of Conduct — Feedessa',
    description: 'Feedessa moderates conduct, never viewpoints. The short version and the full rules.',
    body: `<p class="kicker">Code of Conduct · version ${esc(conduct.VERSION)}</p>
      <h1>Say what you think. Don’t hurt, cheat or fake.</h1>
      <p class="lead">Feedessa is a feed you build yourself, so you never see posts you didn’t choose to follow. These rules are about how people behave, not what they believe.</p>
      <section class="doc-card" aria-labelledby="short"><h2 id="short">The short version</h2><ul class="doc-list">${conduct.SUMMARY.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></section>
      <section aria-labelledby="rules"><h2 id="rules">The full rules</h2>
        ${conduct.RULES.map((r) => `<article class="doc-rule" id="rule-${esc(r.key)}"><h3>${esc(r.title)}${r.severity === 'zero' ? ' <span class="doc-tag">Zero tolerance</span>' : ''}</h3><p>${esc(r.text)}</p></article>`).join('')}
      </section>
      <section class="doc-card" aria-labelledby="free"><h2 id="free">What we will not remove</h2><ul class="doc-list">${conduct.FREE_EXPRESSION.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
        <p class="muted small">Don’t like something legal? Unfollow, mute or block. Your feed only ever shows what you follow, so you are always in control of what you see.</p></section>
      <section aria-labelledby="enforce"><h2 id="enforce">How rules are enforced</h2>
        <p>Every decision cites one of the rules above and a written reason that the person sees. Depending on how serious it is, we remove the content, warn, suspend for a set number of days, or ban. Anyone can appeal a decision once (except decisions about child sexual abuse material), and the appeal goes back to a person for review.</p>
        <p><a class="btn accent" href="/safety">How safety works at Feedessa</a></p></section>`,
  });
}

async function safetyPage(req, res, app) {
  const t = await app.locals.transparency();
  const total = Object.values(t.actions).reduce((a, b) => a + b, 0);
  const actionsLine = total ? Object.entries(t.actions).map(([k, n]) => `${n} ${esc({ dismiss: 'dismissed (no violation)', remove: 'removals', warn: 'warnings', suspend: 'suspensions', ban: 'bans', restore: 'restored after appeal', reinstate: 'reinstated after appeal' }[k] || k)}`).join(' · ') : 'None yet.';
  const appealsTotal = Object.values(t.appeals).reduce((a, b) => a + b, 0);
  layout(req, res, {
    title: 'Safety at Feedessa',
    description: 'What we remove and why, how appeals work, our free-speech stance and the security features that protect your account.',
    body: `<p class="kicker">Trust &amp; safety</p>
      <h1>Safe without being policed</h1>
      <p class="lead">Feedessa has no algorithm deciding what you see, so there is nothing to game and no shadow-bans: your feed is only the people, topics and places you follow, newest first. Moderation exists for one job — keeping fraud, fakes and abuse out.</p>
      <section class="doc-card" aria-labelledby="removed"><h2 id="removed">What gets removed, and why</h2>
        <ul class="doc-list">${conduct.RULES.map((r) => `<li><b>${esc(r.title)}.</b> ${esc(r.text)}</li>`).join('')}</ul>
        <p class="small"><a href="/conduct">Read the full Code of Conduct</a></p></section>
      <section aria-labelledby="speech"><h2 id="speech">Free expression</h2>
        <p>We moderate conduct, never viewpoints. An opinion is never removed for being unpopular, controversial or critical — including criticism of Feedessa. Content is never secretly down-ranked or hidden: either it breaks a rule and is removed with a notice and a reason, or it stays up for the people who follow its author.</p></section>
      <section class="doc-card" aria-labelledby="automatic"><h2 id="automatic">Automatic protections (always explained)</h2>
        <ul class="doc-list">
          <li>Sign-ups from throwaway email services, bots that fill hidden fields or submit forms instantly, and rapid repeat sign-ups from one network are refused.</li>
          <li>Links are checked for phishing tricks: look-alike brand addresses, special characters that imitate real sites, hidden “@” redirects and known scam wording. Clear scams are refused; anything doubtful shows a warning before you leave Feedessa.</li>
          <li>Usernames that copy an existing account or a well-known brand are refused; look-alike display names go to a person for review.</li>
          <li>Posting the same text again and again, copy-paste campaigns across accounts, and mass-following or mass-messaging are limited.</li>
          <li>Brand-new accounts have gentler limits on links, message requests to people who don’t follow them, and follows for their first ${guard.NEW_ACCOUNT_DAYS} days. The limits lift automatically.</li>
        </ul>
        <p class="small muted">Every automatic refusal tells you exactly why. If it got it wrong, use “Tell us we got this wrong” and a person will check.</p></section>
      <section aria-labelledby="report"><h2 id="report">Reporting, blocking and muting</h2>
        <p>Every post, comment, profile, message and group has a Report option in its ⋯ menu. Pick what’s wrong, add details if you like, and block or mute the person in the same step. Blocking stops messages both ways and hides each other’s posts and comments (unblocking undoes it); muting quietly hides someone’s posts and comments from your feed. Neither is ever shown to the other person.</p>
        <p>Reports about a minor are reviewed first and reported to the National Center for Missing &amp; Exploited Children (NCMEC); you can also report directly at <a href="https://report.cybertip.org/" rel="noopener noreferrer">report.cybertip.org</a>.</p></section>
      <section class="doc-card" aria-labelledby="appeals"><h2 id="appeals">How appeals work</h2>
        <ol class="doc-list"><li>When we act on your account or content you get a notice with the rule and the reason.</li><li>You can appeal each decision once, within 30 days, from Profile › Security &amp; privacy.</li><li>A moderator reviews it. If the decision was wrong we reverse it and restore your content.</li><li>You get a notice with the outcome and a note explaining it.</li></ol></section>
      <section aria-labelledby="security"><h2 id="security">Security features</h2>
        <ul class="doc-list">
          <li><b>Two-step verification</b> with any authenticator app, plus one-time recovery codes (stored only as secure hashes).</li>
          <li><b>Passkeys</b> — sign in with Face ID, Touch ID, Windows Hello or a security key. Phishing-resistant by design.</li>
          <li><b>Active sessions</b> — see every device signed in to your account and sign out any of them, or all at once.</li>
          <li><b>Sign-in alerts</b> in the app whenever a new device signs in.</li>
          <li><b>Breached-password protection</b> — new passwords are checked against known data breaches using a privacy-preserving lookup (only the first 5 characters of a hash ever leave our server).</li>
          <li>Your current password is required for sensitive changes. Sessions use secure, HTTP-only cookies; every page is served with a strict content security policy.</li>
        </ul></section>
      <section class="doc-card" aria-labelledby="numbers"><h2 id="numbers">Transparency</h2>
        <p class="small muted">Live counts since launch, straight from our moderation log.</p>
        <dl class="doc-stats">
          <div><dt>Reports from people</dt><dd>${t.reports ? esc(t.reports) : 'None yet'}</dd></div>
          <div><dt>Automatic flags sent to a person</dt><dd>${t.automaticFlags ? esc(t.automaticFlags) : 'None yet'}</dd></div>
          <div><dt>Decisions</dt><dd>${actionsLine}</dd></div>
          <div><dt>Appeals</dt><dd>${appealsTotal ? `${appealsTotal} filed · ${t.appeals.overturned || 0} overturned · ${t.appeals.upheld || 0} upheld · ${t.appeals.open || 0} open` : 'None yet'}</dd></div>
        </dl>
        ${t.byRule.length ? `<p class="small">By rule: ${t.byRule.map((r) => `${esc(r.title)} ${esc(r.n)}`).join(' · ')}</p>` : ''}</section>
      <p class="center"><a class="btn accent" href="/#/auth">Join Feedessa</a></p>`,
  });
}

module.exports = (app) => {
  app.get('/conduct', conductPage);
  app.get('/safety', wrap((req, res) => safetyPage(req, res, app)));
  app.get('/api/conduct', (req, res) => res.json({ version: conduct.VERSION, summary: conduct.SUMMARY, rules: conduct.RULES, freeExpression: conduct.FREE_EXPRESSION }));
};
module.exports.copyright = copyright;
