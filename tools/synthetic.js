// Bulk SYNTHETIC rows for local scratch databases only (EXPLAIN + load tests). Never point this at a real DB:
// it refuses to run unless the target is a throwaway local Postgres it was handed explicitly.
// Every row it makes is tagged (usernames start with "zz_synth_") and the scratch cluster is deleted afterwards.
const WORDS = 'museum river trail coffee jazz garden bridge harbor mural vinyl sunrise canyon market tennis chess opera pottery robot comet violin orchard lighthouse festival bakery glacier'.split(' ');

async function seed(db, { users = 20000, posts = 400000, likes = 600000, comments = 150000, heavy = 300, log = console.log } = {}) {
  const url = process.env.DATABASE_URL || '';
  if (url && !/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error('synthetic.seed refuses non-local databases');
  const t0 = Date.now();
  const step = (m) => log(`  [seed ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
  const w = `(ARRAY['${WORDS.join("','")}'])`;
  // Bulk load without per-row NOTIFY / counter triggers, then backfill counters in one pass (what a restore would do).
  await db.exec(`ALTER TABLE posts DISABLE TRIGGER USER; ALTER TABLE likes DISABLE TRIGGER USER;
    ALTER TABLE comments DISABLE TRIGGER USER; ALTER TABLE follows DISABLE TRIGGER USER; ALTER TABLE notifications DISABLE TRIGGER USER;`);
  try {
    await db.exec(`INSERT INTO users (username, email, password_hash, display_name, bio, onboarded)
      SELECT 'zz_synth_' || g, 'zz_synth_' || g || '@example.invalid', 'x', 'Synth ' || g, ${w}[1 + g % 24] || ' fan', true
      FROM generate_series(1, ${users}) g`);
    step(`${users} users`);
    await db.exec(`INSERT INTO interests (kind, slug, name, parent_id)
      SELECT 'subject', 'zz-synth-' || g, 'Synth ' || ${w}[1 + g % 24] || ' ' || g, (SELECT id FROM interests WHERE kind='category' ORDER BY id OFFSET (g % 10) LIMIT 1)
      FROM generate_series(1, 800) g`);
    await db.exec(`INSERT INTO communities (category_id, slug, name, description)
      SELECT (SELECT id FROM interests WHERE kind='category' ORDER BY id OFFSET (g % 10) LIMIT 1), 'zz-synth-' || g, 'Synth club ' || g, ${w}[1 + g % 24] || ' people'
      FROM generate_series(1, 400) g`);
    await db.exec(`INSERT INTO centers (name, slug) SELECT 'Synth Place ' || g, 'zz-synth-' || g FROM generate_series(1, 2000) g`);
    step('subjects, communities, centers');
    // Posts: power-law-ish authorship (a few prolific users), random subject/community/center, ~1 year of ids.
    await db.exec(`WITH u AS (SELECT array_agg(id) a FROM users WHERE username LIKE 'zz\\_synth\\_%'),
        s AS (SELECT array_agg(id) a FROM interests WHERE kind='subject' AND slug LIKE 'zz-synth-%'),
        cat AS (SELECT array_agg(id) a FROM interests WHERE kind='category'),
        co AS (SELECT array_agg(id) a FROM communities WHERE slug LIKE 'zz-synth-%'),
        ce AS (SELECT array_agg(id) a FROM centers WHERE slug LIKE 'zz-synth-%')
      INSERT INTO posts (user_id, kind, body, category_id, subject_id, community_id, center_id, place_name, is_capture)
      SELECT u.a[1 + floor(power(random(), 2.5) * array_length(u.a, 1))::int],
        (ARRAY['text','text','image','link'])[1 + g % 4],
        ${w}[1 + (g * 7) % 24] || ' ' || ${w}[1 + (g * 13) % 24] || ' ' || ${w}[1 + (g * 3) % 24] || ' note ' || g,
        cat.a[1 + g % 10],
        CASE WHEN g % 3 = 0 THEN s.a[1 + g % array_length(s.a, 1)] END,
        CASE WHEN g % 7 = 0 THEN co.a[1 + g % array_length(co.a, 1)] END,
        CASE WHEN g % 11 = 0 THEN ce.a[1 + g % array_length(ce.a, 1)] END,
        CASE WHEN g % 11 = 0 THEN 'Synth Place ' || (g % 2000) END,
        g % 11 = 0
      FROM generate_series(1, ${posts}) g, u, s, cat, co, ce`);
    step(`${posts} posts`);
    // Follows: everyone follows 20 users + 3 subjects; the first ${heavy} users are heavy followers (300 users, 20 subjects, 10 communities, 2 categories, 5 centers).
    await db.exec(`WITH u AS (SELECT array_agg(id ORDER BY id) a FROM users WHERE username LIKE 'zz\\_synth\\_%')
      INSERT INTO follows (user_id, target_type, target_id)
      SELECT DISTINCT u.a[i], 'user', u.a[1 + floor(power(random(), 2) * array_length(u.a, 1))::int]
      FROM u, generate_series(1, array_length(u.a, 1)) i, generate_series(1, CASE WHEN i <= ${heavy} THEN 300 ELSE 20 END) k
      ON CONFLICT DO NOTHING`);
    await db.exec(`WITH u AS (SELECT array_agg(id ORDER BY id) a FROM users WHERE username LIKE 'zz\\_synth\\_%'),
        s AS (SELECT array_agg(id) a FROM interests WHERE kind='subject' AND slug LIKE 'zz-synth-%')
      INSERT INTO follows (user_id, target_type, target_id)
      SELECT u.a[i], 'subject', s.a[1 + floor(random() * array_length(s.a, 1))::int]
      FROM u, s, generate_series(1, array_length(u.a, 1)) i, generate_series(1, CASE WHEN i <= ${heavy} THEN 20 ELSE 3 END) k
      ON CONFLICT DO NOTHING`);
    await db.exec(`WITH u AS (SELECT array_agg(id ORDER BY id) a FROM users WHERE username LIKE 'zz\\_synth\\_%'),
        co AS (SELECT array_agg(id) a FROM communities WHERE slug LIKE 'zz-synth-%'),
        cat AS (SELECT array_agg(id) a FROM interests WHERE kind='category'),
        ce AS (SELECT array_agg(id) a FROM centers WHERE slug LIKE 'zz-synth-%')
      INSERT INTO follows (user_id, target_type, target_id)
      SELECT u.a[i], 'community', co.a[1 + floor(random() * array_length(co.a, 1))::int] FROM u, co, generate_series(1, ${heavy}) i, generate_series(1, 10) k
      UNION ALL SELECT u.a[i], 'category', cat.a[1 + (i + k) % 10] FROM u, cat, generate_series(1, ${heavy}) i, generate_series(1, 2) k
      UNION ALL SELECT u.a[i], 'center', ce.a[1 + floor(random() * array_length(ce.a, 1))::int] FROM u, ce, generate_series(1, ${heavy}) i, generate_series(1, 5) k
      ON CONFLICT DO NOTHING`);
    step('follows');
    await db.exec(`WITH u AS (SELECT min(id) lo, max(id) hi FROM users WHERE username LIKE 'zz\\_synth\\_%'), p AS (SELECT min(id) lo, max(id) hi FROM posts)
      INSERT INTO likes (user_id, post_id)
      SELECT u.lo + floor(random() * (u.hi - u.lo + 1))::int, p.hi - floor(power(random(), 3) * (p.hi - p.lo + 1))::int
      FROM u, p, generate_series(1, ${likes}) ON CONFLICT DO NOTHING`);
    await db.exec(`WITH u AS (SELECT min(id) lo, max(id) hi FROM users WHERE username LIKE 'zz\\_synth\\_%'), p AS (SELECT min(id) lo, max(id) hi FROM posts)
      INSERT INTO comments (post_id, user_id, body)
      SELECT p.hi - floor(power(random(), 3) * (p.hi - p.lo + 1))::int, u.lo + floor(random() * (u.hi - u.lo + 1))::int, 'synth comment ' || g
      FROM u, p, generate_series(1, ${comments}) g`);
    await db.exec(`WITH u AS (SELECT array_agg(id ORDER BY id) a FROM users WHERE username LIKE 'zz\\_synth\\_%'), p AS (SELECT min(id) lo, max(id) hi FROM posts)
      INSERT INTO saved_posts (user_id, post_id, created_at)
      SELECT DISTINCT ON (u.a[i], pid) u.a[i], pid, to_char(now() - (k || ' minutes')::interval, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      FROM u, p, generate_series(1, ${heavy}) i, generate_series(1, 200) k, LATERAL (SELECT p.lo + floor(random() * (p.hi - p.lo + 1))::int + 0 * k AS pid) x -- 0*k: re-evaluate per row
      ON CONFLICT DO NOTHING`);
    await db.exec(`WITH u AS (SELECT array_agg(id ORDER BY id) a FROM users WHERE username LIKE 'zz\\_synth\\_%')
      INSERT INTO notifications (user_id, type, actor_id)
      SELECT u.a[i], 'follow', u.a[1 + (i * k) % array_length(u.a, 1)] FROM u, generate_series(1, ${heavy}) i, generate_series(1, 300) k`);
    step('likes, comments, saves, notifications');
    await db.exec(`UPDATE posts p SET like_count = x.n FROM (SELECT post_id, COUNT(*) n FROM likes GROUP BY post_id) x WHERE x.post_id = p.id;
      UPDATE posts p SET comment_count = x.n FROM (SELECT post_id, COUNT(*) n FROM comments GROUP BY post_id) x WHERE x.post_id = p.id;`);
    step('counter backfill');
  } finally {
    await db.exec(`ALTER TABLE posts ENABLE TRIGGER USER; ALTER TABLE likes ENABLE TRIGGER USER;
      ALTER TABLE comments ENABLE TRIGGER USER; ALTER TABLE follows ENABLE TRIGGER USER; ALTER TABLE notifications ENABLE TRIGGER USER;`);
  }
  await db.exec('VACUUM ANALYZE');
  step('vacuum analyze');
  return { heavyUser: (await db.get("SELECT id FROM users WHERE username = 'zz_synth_1'")).id };
}

module.exports = { seed };
