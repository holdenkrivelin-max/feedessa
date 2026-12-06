-- Beck (the explorer): OpenStreetMap places become followable through the existing 'center' follow type.
-- A center may now carry the OSM element it came from (e.g. 'osm:node/123') and its coordinates.
-- Nothing here follows anything: follows are only ever inserted by the user's own tap.

ALTER TABLE centers ADD COLUMN IF NOT EXISTS osm_ref TEXT;
ALTER TABLE centers ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION;
ALTER TABLE centers ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION;
ALTER TABLE centers ADD COLUMN IF NOT EXISTS place_kind TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS centers_osm_ref ON centers (osm_ref) WHERE osm_ref IS NOT NULL;

-- Per-user helper preferences (the city Beck explores when you have no location). Private to the user.
CREATE TABLE IF NOT EXISTS helper_prefs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  city TEXT,
  city_lat DOUBLE PRECISION,
  city_lng DOUBLE PRECISION,
  updated_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);

-- Same Data API lockdown as 003 for the new table.
DO $$
DECLARE roles text := 'PUBLIC';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN roles := roles || ', anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN roles := roles || ', authenticated'; END IF;
  EXECUTE 'ALTER TABLE public.helper_prefs ENABLE ROW LEVEL SECURITY';
  EXECUTE 'REVOKE ALL ON TABLE public.helper_prefs FROM ' || roles;
END
$$;
