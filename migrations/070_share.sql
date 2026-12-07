-- Sharing + attribution. Everything here is first-party and minimal:
--   share_events    one row each time a signed-in person taps a share channel (what was shared, how)
--   share_clicks    a public link carrying ?ref=<username> was opened by a person (deduped per visitor per day; the
--                   visitor value is a keyed hash of network+browser+day, never an address)
--   referrals       a new account was created after following a ?ref= link (exactly one row per new account)
--   share_snapshots Becka / Beck "picks" a person chose to share: a frozen, public-safe copy behind an unguessable token
CREATE TABLE IF NOT EXISTS share_events (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT 'link',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS share_events_user ON share_events (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS share_clicks (
  id BIGSERIAL PRIMARY KEY,
  referrer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  visitor TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (referrer_id, kind, target, visitor)
);
CREATE INDEX IF NOT EXISTS share_clicks_ref ON share_clicks (referrer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS referrals (
  id SERIAL PRIMARY KEY,
  referrer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'app',
  target TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS referrals_referrer ON referrals (referrer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS share_snapshots (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('becka', 'beck')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS share_snapshots_user ON share_snapshots (user_id, created_at DESC);

-- Same Data API lockdown as 003: RLS on, no grants to PostgREST roles.
DO $$
DECLARE
  t text;
  roles text := 'PUBLIC';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN roles := roles || ', anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN roles := roles || ', authenticated'; END IF;
  FOREACH t IN ARRAY ARRAY['share_events', 'share_clicks', 'referrals', 'share_snapshots'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM ', t) || roles;
  END LOOP;
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ' || roles;
END
$$;
