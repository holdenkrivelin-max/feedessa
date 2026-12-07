-- Invite-only sign-up: invite codes, the waitlist, and the "Founding member" number.
--   invite_codes   one row per code. A code is single use: redeemed_by is set once, atomically, at sign-up.
--                  owner_id = the member who holds the code and can give it away (NULL = made by the admin for the waitlist / anyone).
--   invite_rewards one row per invited account that stayed active (3 separate active days in its first 14 days);
--                  each row earned its inviter one extra code. Never more than one reward per invited account.
--   waitlist       people without a code. token_hash = sha256 of the private status-link token (the token itself is never stored).
--   users.founder_no  "Founding member #N" for the first 1,000 accounts, in sign-up order. hkrivelin_19 (the owner) is always #1.
-- No seed data: existing members get their 3 codes from the app the first time they open their Invites card.
ALTER TABLE users ADD COLUMN IF NOT EXISTS founder_no INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS users_founder_no_uq ON users (founder_no) WHERE founder_no IS NOT NULL;

CREATE TABLE IF NOT EXISTS invite_codes (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,                       -- normalised: 'FEED7KQ2M9' (shown as FEED-7KQ2-M9)
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'signup' CHECK (source IN ('signup', 'earned', 'admin', 'waitlist')),
  sent_at TIMESTAMPTZ,
  redeemed_by INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  redeemed_at TIMESTAMPTZ,
  waitlist_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invite_codes_owner ON invite_codes (owner_id, id);

CREATE TABLE IF NOT EXISTS invite_rewards (
  invitee_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  inviter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rewarded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invite_rewards_inviter ON invite_rewards (inviter_id);

CREATE TABLE IF NOT EXISTS waitlist (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  username TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  referred_by INTEGER REFERENCES waitlist(id) ON DELETE SET NULL,
  released_at TIMESTAMPTZ,
  code_id INTEGER REFERENCES invite_codes(id) ON DELETE SET NULL,
  joined_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_email_ci ON waitlist (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_username_ci ON waitlist (lower(username));
CREATE INDEX IF NOT EXISTS waitlist_referred ON waitlist (referred_by);

-- Founding members, in sign-up order; the owner account is moved to #1.
DO $$
DECLARE
  owner_id integer;
  owner_no integer;
  first_id integer;
BEGIN
  WITH ordered AS (
    SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM users WHERE founder_no IS NULL
  )
  UPDATE users u SET founder_no = o.n + COALESCE((SELECT MAX(founder_no) FROM users), 0)
    FROM ordered o WHERE u.id = o.id AND o.n + COALESCE((SELECT MAX(founder_no) FROM users), 0) <= 1000;

  SELECT id, founder_no INTO owner_id, owner_no FROM users WHERE lower(username) = 'hkrivelin_19';
  IF owner_id IS NOT NULL AND owner_no IS DISTINCT FROM 1 THEN
    SELECT id INTO first_id FROM users WHERE founder_no = 1;
    IF first_id IS NOT NULL THEN UPDATE users SET founder_no = NULL WHERE id = first_id; END IF;
    UPDATE users SET founder_no = 1 WHERE id = owner_id;
    IF first_id IS NOT NULL THEN UPDATE users SET founder_no = owner_no WHERE id = first_id; END IF;
  END IF;
END
$$;

-- Same Data API lockdown as 003: RLS on, no grants to PostgREST roles.
DO $$
DECLARE
  t text;
  roles text := 'PUBLIC';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN roles := roles || ', anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN roles := roles || ', authenticated'; END IF;
  FOREACH t IN ARRAY ARRAY['invite_codes', 'invite_rewards', 'waitlist'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM ', t) || roles;
  END LOOP;
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ' || roles;
END
$$;
