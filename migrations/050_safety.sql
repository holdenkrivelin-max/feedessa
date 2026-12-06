-- Trust & safety: code of conduct acceptance, roles, account standing, two-step verification,
-- passkeys, richer sessions, sign-in alerts, mutes, generalized reports, moderation actions with an
-- audit log, appeals and anti-spam fingerprints. Idempotent. No seed data: the only data change is
-- granting the owner account (hkrivelin_19) the admin role if it exists.

ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE users ADD COLUMN IF NOT EXISTS conduct_version TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS conduct_accepted_at TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS standing TEXT NOT NULL DEFAULT 'good';
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_until TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;          -- AES-256-GCM sealed, never plain
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT NOT NULL DEFAULT 0; -- replay guard
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS webauthn_user_id TEXT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('user','admin'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_standing_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_standing_check CHECK (standing IN ('good','suspended','banned'));
  END IF;
END $$;

-- Sessions: device info for the "active sessions" list and the second step of sign-in.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_agent TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ip_hint TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'password';

CREATE TABLE IF NOT EXISTS mfa_recovery_codes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,                       -- HMAC-SHA256, the code itself is shown once
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS mfa_recovery_user ON mfa_recovery_codes(user_id);

CREATE TABLE IF NOT EXISTS passkeys (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,            -- base64url
  public_key TEXT NOT NULL,                      -- base64url COSE key
  counter BIGINT NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT '',
  backed_up BOOLEAN NOT NULL DEFAULT false,
  name TEXT NOT NULL DEFAULT 'Passkey',
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys(user_id);

-- Devices we have seen a user sign in from (to alert on new ones). Hash of the user agent only.
CREATE TABLE IF NOT EXISTS known_devices (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_hash TEXT NOT NULL,
  first_seen_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (user_id, device_hash)
);

-- Safety notices for a user: new sign-ins, security changes, moderation decisions on their content.
CREATE TABLE IF NOT EXISTS safety_notices (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                            -- signin | security | moderation | appeal
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  action_id INTEGER,                             -- moderation_actions.id when kind = moderation
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS safety_notices_user ON safety_notices(user_id, id DESC);

CREATE TABLE IF NOT EXISTS user_mutes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (user_id, muted_id),
  CHECK (user_id <> muted_id)
);

-- Reports (created by the social layer) become general: any content type, a reason category,
-- optional details, and a lifecycle. Old rows keep working (reason text, status 'open').
ALTER TABLE reports ADD COLUMN IF NOT EXISTS target_type TEXT;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS target_id INTEGER;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS details TEXT;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS snapshot TEXT;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS automatic BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS resolved_at TEXT;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS action_id INTEGER;
ALTER TABLE reports ALTER COLUMN reporter_id DROP NOT NULL;  -- automatic flags have no human reporter
CREATE INDEX IF NOT EXISTS reports_open ON reports(status, id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS reports_target ON reports(target_type, target_id);

-- Every moderation decision, with its reason. Also the audit trail (append-only by convention).
CREATE TABLE IF NOT EXISTS moderation_actions (
  id SERIAL PRIMARY KEY,
  moderator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- NULL = automatic
  target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN ('dismiss','remove','warn','suspend','ban','restore','reinstate','flag')),
  target_type TEXT,
  target_id INTEGER,
  rule TEXT,                                     -- code of conduct rule key
  reason TEXT NOT NULL,
  snapshot TEXT,                                 -- JSON of removed content so an appeal can restore it
  report_id INTEGER,
  suspend_days INTEGER,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS moderation_actions_user ON moderation_actions(target_user_id, id DESC);

CREATE TABLE IF NOT EXISTS appeals (
  id SERIAL PRIMARY KEY,
  action_id INTEGER NOT NULL UNIQUE REFERENCES moderation_actions(id) ON DELETE CASCADE, -- one appeal per action
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','upheld','overturned')),
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decision_note TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS appeals_open ON appeals(status, id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  event TEXT NOT NULL,
  subject_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS audit_log_time ON audit_log(id DESC);

-- Duplicate-content spam detection: a normalized hash per thing a person writes.
CREATE TABLE IF NOT EXISTS content_fingerprints (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS content_fingerprints_user ON content_fingerprints(user_id, hash, created_at);
CREATE INDEX IF NOT EXISTS content_fingerprints_hash ON content_fingerprints(hash, created_at);

-- The owner account is the first moderator. Nothing else about it changes.
UPDATE users SET role = 'admin' WHERE lower(username) = 'hkrivelin_19' AND role <> 'admin';

DO $$
DECLARE
  t text;
  tables text[] := ARRAY['mfa_recovery_codes','passkeys','known_devices','safety_notices','user_mutes',
    'moderation_actions','appeals','audit_log','content_fingerprints'];
  roles text := 'PUBLIC';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN roles := roles || ', anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN roles := roles || ', authenticated'; END IF;
  FOREACH t IN ARRAY tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM ', t) || roles;
    END IF;
  END LOOP;
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ' || roles;
END
$$;
