-- Feed the Feed + Digital Tag products + small-business place control.
-- Nothing here follows anything or seeds any content: products come only from the open product databases
-- (Open Food/Beauty/Products/Pet Food Facts) or from what a user typed; places only from OpenStreetMap.

-- Products (open-database facts or a user-typed name/brand; never invented details).
CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  barcode TEXT UNIQUE,                       -- GTIN/EAN/UPC digits when known
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  brand TEXT,
  image_url TEXT,                            -- only from the open database
  categories TEXT[] NOT NULL DEFAULT '{}',   -- the open database's own category labels
  quantity TEXT,
  source TEXT NOT NULL CHECK (source IN ('openfoodfacts','openbeautyfacts','openproductsfacts','openpetfoodfacts','user')),
  source_url TEXT,
  category_slug TEXT,                        -- inferred Feedessa category
  topic_keys TEXT[] NOT NULL DEFAULT '{}',   -- inferred Beck topics
  brand_subject_id INTEGER REFERENCES interests(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Raw lookups from the open databases (positive and negative), so a barcode is asked about at most once a month.
CREATE TABLE IF NOT EXISTS product_lookups (
  barcode TEXT PRIMARY KEY,
  found BOOLEAN NOT NULL,
  response JSONB,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A product tag is a post (posts.product_id) plus where it was. Exact coordinates stay private to the tagger;
-- everyone else sees pub_lat/pub_lng (the public place itself, or coarsened to ~500 m).
CREATE TABLE IF NOT EXISTS product_tags (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  post_id INTEGER UNIQUE REFERENCES posts(id) ON DELETE CASCADE,
  place_name TEXT,
  place_ref TEXT,                            -- osm:node/123 when tagged at a public place
  center_id INTEGER REFERENCES centers(id) ON DELETE SET NULL,
  exact_lat DOUBLE PRECISION, exact_lng DOUBLE PRECISION,
  pub_lat DOUBLE PRECISION, pub_lng DOUBLE PRECISION,
  precision TEXT NOT NULL DEFAULT 'none' CHECK (precision IN ('place','city','approx','none')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_tags_product ON product_tags (product_id, id DESC);
CREATE INDEX IF NOT EXISTS product_tags_user ON product_tags (user_id, id DESC);
CREATE INDEX IF NOT EXISTS product_tags_center ON product_tags (center_id) WHERE center_id IS NOT NULL;

ALTER TABLE posts ADD COLUMN IF NOT EXISTS product_id INTEGER REFERENCES products(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS posts_product ON posts (product_id, id DESC) WHERE product_id IS NOT NULL;
-- audience = 'place': a claimed place's update/offer. It reaches ONLY that place's followers (and its author).
ALTER TABLE posts ADD COLUMN IF NOT EXISTS audience TEXT CHECK (audience IN ('place'));
ALTER TABLE posts ADD COLUMN IF NOT EXISTS place_post_kind TEXT CHECK (place_post_kind IN ('update','offer'));

-- Saved Feed the Feed pages (private shelf).
CREATE TABLE IF NOT EXISTS ftf_saves (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('post','product','topic','text','link')),
  ref TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind, ref)
);

-- Small-business control: claims, owner-edited details, honest page-view counts.
ALTER TABLE centers ADD COLUMN IF NOT EXISTS claimed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE centers ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE centers ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE centers ADD COLUMN IF NOT EXISTS hours TEXT;
ALTER TABLE centers ADD COLUMN IF NOT EXISTS links TEXT[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS place_claims (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  center_id INTEGER NOT NULL REFERENCES centers(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS place_claims_one_pending ON place_claims (user_id, center_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS place_claims_status ON place_claims (status, id);

CREATE TABLE IF NOT EXISTS place_views (
  center_id INTEGER NOT NULL REFERENCES centers(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (center_id, day)
);

-- Same Data API lockdown as 003: RLS on, no grants to PostgREST roles.
DO $$
DECLARE
  t text;
  roles text := 'PUBLIC';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN roles := roles || ', anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN roles := roles || ', authenticated'; END IF;
  FOREACH t IN ARRAY ARRAY['products', 'product_lookups', 'product_tags', 'ftf_saves', 'place_claims', 'place_views'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM ', t) || roles;
  END LOOP;
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ' || roles;
END
$$;

-- Live updates carry the product and audience too, so product followers get "new posts" and place updates
-- only ping that place's followers.
CREATE OR REPLACE FUNCTION feedessa_post_route(p posts) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', p.id, 'u', p.user_id, 's', p.subject_id, 'co', p.community_id, 'c', p.category_id, 'k', p.kind,
    'pr', p.product_id, 'au', p.audience,
    'ce', (SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT p.center_id AS x WHERE p.center_id IS NOT NULL
      UNION SELECT c1.parent_id FROM centers c1 WHERE c1.id = p.center_id AND c1.parent_id IS NOT NULL
      UNION SELECT c2.parent_id FROM centers c1 JOIN centers c2 ON c2.id = c1.parent_id WHERE c1.id = p.center_id AND c2.parent_id IS NOT NULL) z))
$$;
