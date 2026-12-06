-- 009: scale-ready schema. Idempotent: safe to re-run, safe on Supabase (no superuser needed except the
-- optional pg_trgm extension, which is skipped with a NOTICE when it can't be created).

-- ---------- denormalized counters (kept exact by row-level triggers) ----------
ALTER TABLE posts ADD COLUMN IF NOT EXISTS like_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS comment_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS media_variants JSONB;
UPDATE posts p SET
  like_count = (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id),
  comment_count = (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id);

CREATE OR REPLACE FUNCTION feedessa_count_likes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN UPDATE posts SET like_count = like_count + 1 WHERE id = NEW.post_id;
  ELSE UPDATE posts SET like_count = GREATEST(like_count - 1, 0) WHERE id = OLD.post_id; END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION feedessa_count_comments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN UPDATE posts SET comment_count = comment_count + 1 WHERE id = NEW.post_id;
  ELSE UPDATE posts SET comment_count = GREATEST(comment_count - 1, 0) WHERE id = OLD.post_id; END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_likes_count ON likes;
CREATE TRIGGER trg_likes_count AFTER INSERT OR DELETE ON likes FOR EACH ROW EXECUTE FUNCTION feedessa_count_likes();
DROP TRIGGER IF EXISTS trg_comments_count ON comments;
CREATE TRIGGER trg_comments_count AFTER INSERT OR DELETE ON comments FOR EACH ROW EXECUTE FUNCTION feedessa_count_comments();

-- ---------- realtime: LISTEN/NOTIFY events (transactional, delivered only on commit) ----------
-- Payload carries the routing keys so each app instance can decide, in memory, which connected
-- viewers follow the source. Content itself is always re-read through the API's follow rule.
CREATE OR REPLACE FUNCTION feedessa_post_route(p posts) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', p.id, 'u', p.user_id, 's', p.subject_id, 'co', p.community_id, 'c', p.category_id, 'k', p.kind,
    'ce', (SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT p.center_id AS x WHERE p.center_id IS NOT NULL
      UNION SELECT c1.parent_id FROM centers c1 WHERE c1.id = p.center_id AND c1.parent_id IS NOT NULL
      UNION SELECT c2.parent_id FROM centers c1 JOIN centers c2 ON c2.id = c1.parent_id WHERE c1.id = p.center_id AND c2.parent_id IS NOT NULL) z))
$$;
CREATE OR REPLACE FUNCTION feedessa_notify_post() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_notify('feedessa_events', (feedessa_post_route(NEW) || jsonb_build_object('t', 'post'))::text);
  ELSIF NEW.like_count IS DISTINCT FROM OLD.like_count OR NEW.comment_count IS DISTINCT FROM OLD.comment_count THEN
    PERFORM pg_notify('feedessa_events', (feedessa_post_route(NEW) || jsonb_build_object('t', 'counts', 'likes', NEW.like_count, 'comments', NEW.comment_count))::text);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_posts_notify ON posts;
CREATE TRIGGER trg_posts_notify AFTER INSERT OR UPDATE OF like_count, comment_count ON posts FOR EACH ROW EXECUTE FUNCTION feedessa_notify_post();

CREATE OR REPLACE FUNCTION feedessa_notify_user() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  PERFORM pg_notify('feedessa_events', jsonb_build_object('t', TG_ARGV[0], 'to', r.user_id)::text);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_follows_notify ON follows;
CREATE TRIGGER trg_follows_notify AFTER INSERT OR DELETE ON follows FOR EACH ROW EXECUTE FUNCTION feedessa_notify_user('follows');
DROP TRIGGER IF EXISTS trg_notifications_notify ON notifications;
CREATE TRIGGER trg_notifications_notify AFTER INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION feedessa_notify_user('notif');

-- ---------- full-text search (language-neutral 'simple' config; prefix queries) ----------
ALTER TABLE posts ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', coalesce(body, '') || ' ' || coalesce(place_name, '') || ' ' || coalesce(link_url, ''))) STORED;
CREATE INDEX IF NOT EXISTS idx_posts_search_tsv ON posts USING gin (search_tsv);

-- ---------- pg_trgm (optional; Supabase ships it) for fast substring search on names ----------
DO $$
DECLARE target text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    -- Supabase's app roles can CREATE the (trusted) extension but often have no USAGE on the `extensions` schema,
    -- and then can't reference its operator class. Install where this role can actually use it.
    target := CASE WHEN EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') AND has_schema_privilege('extensions', 'USAGE') THEN 'extensions' ELSE 'public' END;
    BEGIN
      EXECUTE format('CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA %I', target);
    EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'pg_trgm not available (%); substring search falls back to full-text + sequential ILIKE', SQLERRM;
    END;
  END IF;
END $$;
DO $$
DECLARE sch text; ops text;
BEGIN
  SELECT n.nspname INTO sch FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm';
  IF sch IS NULL OR NOT has_schema_privilege(sch, 'USAGE') THEN RETURN; END IF; -- no usable pg_trgm: skip the trigram indexes
  ops := quote_ident(sch) || '.gin_trgm_ops';
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_trgm_posts_body ON posts USING gin (body %s)', ops);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_trgm_posts_place ON posts USING gin (place_name %s)', ops);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_trgm_centers_name ON centers USING gin (name %s)', ops);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_trgm_interests_name ON interests USING gin (name %s)', ops);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_trgm_communities_name ON communities USING gin ((name || '' '' || description) %s)', ops);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_trgm_users_search ON users USING gin ((username || '' '' || display_name || '' '' || bio) %s)', ops);
END $$;

-- ---------- indexes for hot paths ----------
-- Home feed, followed-creator branch: newest N per creator as an index-only scan (the Feed Control filter
-- columns ride along in INCLUDE, so no heap visits). Replaces the plain (user_id, id DESC) index.
CREATE INDEX IF NOT EXISTS idx_posts_user_feed ON posts (user_id, id DESC) INCLUDE (kind, subject_id, category_id);
DROP INDEX IF EXISTS idx_posts_user;
CREATE INDEX IF NOT EXISTS idx_saved_user_keyset ON saved_posts (user_id, created_at DESC, post_id DESC);
CREATE INDEX IF NOT EXISTS idx_comments_user ON comments (user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications (user_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_dedupe ON notifications (user_id, type, actor_id, post_id);
CREATE INDEX IF NOT EXISTS idx_creator_categories_interest ON creator_categories (interest_id, user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_capture_drafts_created ON capture_drafts (created_at);
CREATE INDEX IF NOT EXISTS idx_capture_drafts_user ON capture_drafts (user_id);
CREATE INDEX IF NOT EXISTS idx_search_queries_recent ON search_queries (user_id, last_at DESC);
CREATE INDEX IF NOT EXISTS idx_interests_parent ON interests (parent_id) WHERE kind = 'subject';
CREATE INDEX IF NOT EXISTS idx_communities_category ON communities (category_id);
CREATE INDEX IF NOT EXISTS idx_notifications_actor ON notifications (actor_id);
CREATE INDEX IF NOT EXISTS idx_notifications_post ON notifications (post_id);

-- Centers: one row per (parent, slug) so concurrent captures of the same attraction join one thread.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM centers GROUP BY COALESCE(parent_id, 0), slug HAVING COUNT(*) > 1) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_centers_parent_slug ON centers (COALESCE(parent_id, 0), slug);
  ELSE
    RAISE NOTICE 'duplicate centers exist; uq_centers_parent_slug not created (merge duplicates, then re-run)';
  END IF;
END $$;

-- ---------- background jobs (Postgres queue, FOR UPDATE SKIP LOCKED) ----------
CREATE TABLE IF NOT EXISTS jobs (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at TIMESTAMPTZ,
  locked_by TEXT,
  last_error TEXT,
  dedupe_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_jobs_ready ON jobs (run_at, id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS idx_jobs_running ON jobs (locked_at) WHERE status = 'running';
CREATE UNIQUE INDEX IF NOT EXISTS uq_jobs_dedupe ON jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'running');

-- ---------- shared rate-limit counters (fixed window; UNLOGGED = fast, losing them on crash is fine) ----------
CREATE UNLOGGED TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start BIGINT NOT NULL,
  count INTEGER NOT NULL
);

-- ---------- Becka badge cache (computed by a background job) ----------
CREATE TABLE IF NOT EXISTS becka_cache (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  total INTEGER NOT NULL DEFAULT 0,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Supabase Data API lockdown for the new tables (no-op on plain Postgres) ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['jobs', 'rate_limits', 'becka_cache'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', t); END IF;
  END LOOP;
  -- Keep the helper functions out of the Data API's /rpc surface too.
  FOREACH t IN ARRAY ARRAY['feedessa_count_likes()', 'feedessa_count_comments()', 'feedessa_post_route(posts)', 'feedessa_notify_post()', 'feedessa_notify_user()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION public.' || t || ' FROM PUBLIC';
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'REVOKE ALL ON FUNCTION public.' || t || ' FROM anon'; END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'REVOKE ALL ON FUNCTION public.' || t || ' FROM authenticated'; END IF;
  END LOOP;
END $$;

-- media lookups (draft sweep safety check, variant jobs)
CREATE INDEX IF NOT EXISTS idx_posts_media_path ON posts (media_path) WHERE media_path IS NOT NULL;
