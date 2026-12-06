// Optional Web Push. Works only when VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set; otherwise every call
// is a no-op and the app keeps using the in-app notifications inbox alone.
const { db } = require('../db');
const log = require('../log');

let webpush = null;
function enabled() {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return false;
  if (!webpush) {
    try {
      webpush = require('web-push');
      webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:hello@feedessa.app', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    } catch (e) { log.warn('push.init_failed', { err: e.message }); webpush = false; }
  }
  return !!webpush;
}
const publicKey = () => (enabled() ? process.env.VAPID_PUBLIC_KEY : null);

async function sendTo(uid, payload) {
  if (!enabled()) return 0;
  const subs = await db.all('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? ORDER BY id DESC LIMIT 5', [uid]);
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 6 * 3600, urgency: 'normal' });
      sent++;
      await db.run('UPDATE push_subscriptions SET fail_count = 0 WHERE id = ?', [s.id]);
    } catch (e) {
      // 404/410: the browser dropped the subscription. Anything else: count failures and give up after a few.
      if (e && (e.statusCode === 404 || e.statusCode === 410)) await db.run('DELETE FROM push_subscriptions WHERE id = ?', [s.id]);
      else await db.run('UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?', [s.id]).then(() => db.run('DELETE FROM push_subscriptions WHERE id = ? AND fail_count >= 5', [s.id]));
      log.warn('push.send_failed', { status: e && e.statusCode, err: e && e.message && e.message.slice(0, 200) });
    }
  }
  return sent;
}

// Only https endpoints at real push services; keys are base64url.
const B64U = /^[A-Za-z0-9_-]{16,200}$/;
function validSubscription(s) {
  if (!s || typeof s !== 'object' || typeof s.endpoint !== 'string' || s.endpoint.length > 1000) return null;
  let u; try { u = new URL(s.endpoint); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const k = s.keys || {};
  if (!B64U.test(String(k.p256dh || '')) || !B64U.test(String(k.auth || ''))) return null;
  return { endpoint: s.endpoint, p256dh: k.p256dh, auth: k.auth };
}

module.exports = { enabled, publicKey, sendTo, validSubscription };
