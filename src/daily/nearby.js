// Beck's "near you" alerts. When a new post that reaches someone through their own follows (the same follow
// rule as the home feed) happens close to the city or location they saved, they get an in-app notification
// (and a Web Push, if they turned that on and the server has VAPID keys). Opt-in only, off by default.
// Locations come only from the post itself (capture coordinates) or the place it is tagged at - never guessed.
const { db, VISIBLE_SQL } = require('../lib');
const jobs = require('../jobs');
const log = require('../log');
const push = require('./push');

const RADIUS_KM = () => Number(process.env.NEARBY_KM) || 25;
const VIS_FOR = VISIBLE_SQL.replaceAll('@me', 'cand.user_id');

function onNewPost(postId) {
  if (!postId) return;
  jobs.enqueue('daily.nearby', { postId }, { dedupeKey: 'nearby:' + postId, maxAttempts: 3 }).catch((e) => log.warn('nearby.enqueue_failed', { err: e.message }));
}

async function postLocation(postId) {
  return db.get(`SELECT p.id, p.user_id, p.place_name, u.username, u.display_name,
      COALESCE(p.place_lat, ce.lat, cp.lat, cg.lat) AS lat, COALESCE(p.place_lng, ce.lng, cp.lng, cg.lng) AS lng,
      COALESCE(p.place_name, ce.name, cp.name) AS where_name
    FROM posts p JOIN users u ON u.id = p.user_id
    LEFT JOIN centers ce ON ce.id = p.center_id LEFT JOIN centers cp ON cp.id = ce.parent_id LEFT JOIN centers cg ON cg.id = cp.parent_id
    WHERE p.id = ?`, [postId]);
}

async function run({ postId }) {
  const p = await postLocation(Number(postId));
  if (!p || p.lat === null || p.lng === null || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return 0;
  const km = RADIUS_KM();
  // Opted-in people with a saved location within the radius (bounding box first, then the great-circle distance),
  // who can see this post through their follows, who are not the author, and with no block either way.
  const cands = await db.all(`WITH cand AS (
      SELECT hp.user_id, hp.city, hp.city_lat, hp.city_lng,
        6371 * 2 * asin(sqrt(power(sin(radians(@lat::float8 - hp.city_lat) / 2), 2) + cos(radians(hp.city_lat)) * cos(radians(@lat::float8)) * power(sin(radians(@lng::float8 - hp.city_lng) / 2), 2))) AS km
      FROM helper_prefs hp JOIN notification_prefs np ON np.user_id = hp.user_id AND np.on_nearby
      WHERE hp.city_lat BETWEEN @lat::float8 - @dlat::float8 AND @lat::float8 + @dlat::float8 AND hp.user_id <> @author::int)
    SELECT cand.user_id, cand.city, cand.km FROM cand JOIN posts p ON p.id = @pid::int
    WHERE cand.km <= @km::float8 AND ${VIS_FOR}
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = cand.user_id AND b.blocked_id = @author::int) OR (b.blocker_id = @author::int AND b.blocked_id = cand.user_id))`,
  { lat: p.lat, lng: p.lng, dlat: km / 111, km, author: p.user_id, pid: p.id });
  let n = 0;
  for (const c of cands) {
    const dist = c.km < 1 ? 'under 1 km' : `${Math.round(c.km)} km`;
    const detail = `${p.where_name ? p.where_name + ' · ' : ''}${dist} from ${c.city || 'your saved location'}`.slice(0, 200);
    const r = await db.run("INSERT INTO notifications (user_id, type, actor_id, post_id, detail) VALUES (?, 'nearby', ?, ?, ?) ON CONFLICT (user_id, post_id) WHERE type = 'nearby' DO NOTHING", [c.user_id, p.user_id, p.id, detail]);
    if (!r.changes) continue;
    n++;
    push.sendTo(c.user_id, { title: 'Near you on Feedessa', body: `${p.display_name} posted ${p.where_name ? 'at ' + p.where_name : 'nearby'} (${dist} away)`, url: '/#/post/' + p.id, tag: 'nearby-' + p.id })
      .catch((e) => log.warn('nearby.push_failed', { err: e.message }));
  }
  return n;
}
jobs.register('daily.nearby', run);

module.exports = { onNewPost, run, RADIUS_KM };
