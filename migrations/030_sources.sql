-- Real public sources (outlets, creators, companies, communities) and the items their syndication feeds publish.
-- The catalog rows come from src/sources/catalog.json (verified feeds) and are upserted at boot; users can add
-- more by pasting a site or feed URL. source_items is a bounded cache of public feed entries (title, short
-- excerpt, link, timestamp) - never full articles - pruned by age and per-source count.
-- Following a source is an ordinary follows row with target_type = 'source' (only ever inserted by a user's tap).

CREATE TABLE IF NOT EXISTS sources (
  id SERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'outlet',
  homepage TEXT NOT NULL,
  feed_url TEXT NOT NULL UNIQUE,
  why TEXT NOT NULL DEFAULT '',
  topics TEXT[] NOT NULL DEFAULT '{}',
  categories TEXT[] NOT NULL DEFAULT '{}',
  tags TEXT[] NOT NULL DEFAULT '{}',
  catalog_version INTEGER,
  user_added BOOLEAN NOT NULL DEFAULT false,
  added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  etag TEXT,
  last_modified TEXT,
  last_fetched_at TIMESTAMPTZ,
  last_ok_at TIMESTAMPTZ,
  next_fetch_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  fail_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_viewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sources_due ON sources (next_fetch_at) WHERE active;
CREATE INDEX IF NOT EXISTS sources_topics ON sources USING GIN (topics);
CREATE INDEX IF NOT EXISTS sources_categories ON sources USING GIN (categories);

CREATE TABLE IF NOT EXISTS source_items (
  id BIGSERIAL PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  guid TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  excerpt TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  published_at TIMESTAMPTZ NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_id, guid)
);
CREATE INDEX IF NOT EXISTS source_items_source_time ON source_items (source_id, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS source_items_time ON source_items (published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS source_items_url ON source_items (source_id, url);

-- A user's saved feed items (private shelf, like saved_posts).
CREATE TABLE IF NOT EXISTS saved_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id BIGINT NOT NULL REFERENCES source_items(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_id)
);
CREATE INDEX IF NOT EXISTS saved_items_item ON saved_items (item_id);

-- Feed Control: a toggle for items from followed sources (on by default, like every other source toggle).
ALTER TABLE feed_prefs ADD COLUMN IF NOT EXISTS src_sources BOOLEAN NOT NULL DEFAULT true;

-- Same Data API lockdown as 003: RLS on, no grants to PostgREST roles.
DO $$
DECLARE
  t text;
  roles text := 'PUBLIC';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN roles := roles || ', anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN roles := roles || ', authenticated'; END IF;
  FOREACH t IN ARRAY ARRAY['sources', 'source_items', 'saved_items'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM ', t) || roles;
  END LOOP;
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ' || roles;
END
$$;
