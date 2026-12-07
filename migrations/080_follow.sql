-- Follow with Beck & Becka. Nothing here follows anything: follows are still only ever a user's tap.
-- follow_opens: what a person keeps opening (topic, category, source, place, person, community, product pages),
-- one row per thing per day, so Becka can offer "You keep opening Film - follow it?". Private to that person,
-- never shown to anyone else, deleted with the account, pruned after 30 days.
CREATE TABLE IF NOT EXISTS follow_opens (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,                          -- 'topic:food/coffee' | 'category:food' | 'source:12' | 'center:5' | 'user:alice' | 'community:3' | 'product:7'
  day DATE NOT NULL,
  n INTEGER NOT NULL DEFAULT 1,
  last_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, ref, day)
);
CREATE INDEX IF NOT EXISTS follow_opens_user_day ON follow_opens (user_id, day DESC);
CREATE INDEX IF NOT EXISTS follow_opens_day ON follow_opens (day);

-- Same Data API lockdown as 003: RLS on, no grants to PostgREST roles.
DO $$
DECLARE
  roles text := 'PUBLIC';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN roles := roles || ', anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN roles := roles || ', authenticated'; END IF;
  EXECUTE 'ALTER TABLE public.follow_opens ENABLE ROW LEVEL SECURITY';
  EXECUTE 'REVOKE ALL ON TABLE public.follow_opens FROM ' || roles;
END
$$;
