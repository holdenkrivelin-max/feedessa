-- Social layer: iMessage-style direct messages + group chats, blocks/reports, weekly "What's In"
-- predictions with free points (no real money, points can never be bought), and weekly
-- "Best of the Week" polls. Idempotent: safe to re-run. No seed data of any kind.

CREATE TABLE IF NOT EXISTS conversations (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('dm','group')),
  dm_key TEXT,                                   -- 'small:big' user ids for DMs (one DM per pair)
  name TEXT NOT NULL DEFAULT '',
  emoji TEXT NOT NULL DEFAULT '',
  photo_path TEXT,
  topic_id INTEGER REFERENCES interests(id) ON DELETE SET NULL,  -- category or subject
  is_public BOOLEAN NOT NULL DEFAULT false,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  last_message_id INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE UNIQUE INDEX IF NOT EXISTS conversations_dm_key ON conversations(dm_key) WHERE dm_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversations_public_topic ON conversations(topic_id) WHERE is_public;

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','request','left')),
  muted BOOLEAN NOT NULL DEFAULT false,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  last_read_at TEXT,
  last_delivered_message_id INTEGER NOT NULL DEFAULT 0,
  cleared_before_id INTEGER NOT NULL DEFAULT 0, -- "delete conversation for me": hides messages up to this id
  joined_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX IF NOT EXISTS conversation_members_user ON conversation_members(user_id, status);

CREATE TABLE IF NOT EXISTS messages (
  id SERIAL PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','image','video','system')),
  body TEXT NOT NULL DEFAULT '',
  media_path TEXT,
  media_type TEXT,
  reply_to_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS messages_conv ON messages(conversation_id, id DESC);
CREATE INDEX IF NOT EXISTS messages_reply ON messages(reply_to_id) WHERE reply_to_id IS NOT NULL;

-- "Delete for me": the message disappears only for this user.
CREATE TABLE IF NOT EXISTS message_hidden (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, message_id)
);

-- Tapbacks: one per person per message, like iMessage.
CREATE TABLE IF NOT EXISTS message_reactions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('heart','like','dislike','haha','emphasis','question')),
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (message_id, user_id)
);

CREATE TABLE IF NOT EXISTS blocks (
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX IF NOT EXISTS blocks_blocked ON blocks(blocked_id);

CREATE TABLE IF NOT EXISTS reports (
  id SERIAL PRIMARY KEY,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  message_body TEXT,                    -- snapshot so moderators can review even after deletion
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);

-- ---------- weekly predictions (free points only) ----------
-- week_start is the local date (YYYY-MM-DD) of Monday 00:00 America/New_York that begins the week.
CREATE TABLE IF NOT EXISTS points_ledger (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('allowance','stake','payout','refund')),
  week_start TEXT NOT NULL,
  ref_id INTEGER,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS points_ledger_user ON points_ledger(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS points_allowance_once ON points_ledger(user_id, week_start) WHERE reason = 'allowance';
CREATE UNIQUE INDEX IF NOT EXISTS points_settle_once ON points_ledger(ref_id, reason) WHERE reason IN ('payout','refund');

CREATE TABLE IF NOT EXISTS predictions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES interests(id) ON DELETE CASCADE,
  stake INTEGER NOT NULL CHECK (stake > 0),
  payout INTEGER,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS predictions_week ON predictions(week_start, category_id);
CREATE INDEX IF NOT EXISTS predictions_user ON predictions(user_id, week_start);

CREATE TABLE IF NOT EXISTS prediction_weeks (
  week_start TEXT PRIMARY KEY,
  resolved_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  scores JSONB NOT NULL,
  winners INTEGER[] NOT NULL DEFAULT '{}'
);

-- ---------- weekly "Best of the Week" polls (one per topic per week) ----------
CREATE TABLE IF NOT EXISTS poll_nominations (
  id SERIAL PRIMARY KEY,
  week_start TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES interests(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('post','user','subject','community')),
  target_id INTEGER NOT NULL,
  nominated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE (week_start, category_id, target_type, target_id)
);
CREATE TABLE IF NOT EXISTS poll_votes (
  week_start TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES interests(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nomination_id INTEGER NOT NULL REFERENCES poll_nominations(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (week_start, category_id, user_id)
);
CREATE INDEX IF NOT EXISTS poll_votes_nom ON poll_votes(nomination_id);

-- Same Data API lockdown as 003: RLS on, no grants to PostgREST roles.
DO $$
DECLARE
  t text;
  tables text[] := ARRAY['conversations','conversation_members','messages','message_hidden','message_reactions',
    'blocks','reports','points_ledger','predictions','prediction_weeks','poll_nominations','poll_votes'];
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
