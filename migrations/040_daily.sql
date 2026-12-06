-- 040: daily habits. "Since you were last here" brief + caught-up marker, check-in streaks (in the user's own
-- time zone), today's prompt per topic, opt-in "near you" alerts (+ optional Web Push), and the weekly review card.
-- Idempotent: safe to re-run. No seed data of any kind: the prompt bank lives in code (src/daily/prompts.js).

-- Per-user daily state. last_active_at / visit_since drive the brief: a new visit starts after 30 idle minutes,
-- and the brief + "You're all caught up" marker cover everything since the previous visit.
CREATE TABLE IF NOT EXISTS user_daily (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tz TEXT NOT NULL DEFAULT 'America/New_York',
  last_active_at TIMESTAMPTZ,
  visit_since TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per local day the person opened their brief (the personal streak).
CREATE TABLE IF NOT EXISTS user_checkins (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day)
);

-- Answers to the daily topic prompt. One answer per person, per topic, per day (ET day, shared by everyone).
CREATE TABLE IF NOT EXISTS prompt_answers (
  id SERIAL PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES interests(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  prompt_key TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE (user_id, category_id, day)
);
CREATE INDEX IF NOT EXISTS prompt_answers_day ON prompt_answers (category_id, day, id DESC);
CREATE INDEX IF NOT EXISTS prompt_answers_user ON prompt_answers (user_id, created_at);
ALTER TABLE reports ADD COLUMN IF NOT EXISTS prompt_answer_id INTEGER REFERENCES prompt_answers(id) ON DELETE SET NULL;

-- "Near you" alerts: opt-in (off by default), delivered through the normal notifications inbox.
ALTER TABLE notification_prefs ADD COLUMN IF NOT EXISTS on_nearby BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS detail TEXT;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notifications_type_check' AND conrelid = 'public.notifications'::regclass) THEN
    ALTER TABLE notifications DROP CONSTRAINT notifications_type_check;
  END IF;
  ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (type IN ('like','comment','follow','nearby'));
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_nearby_once ON notifications (user_id, post_id) WHERE type = 'nearby';

-- Optional Web Push (only used when VAPID keys are configured).
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  fail_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions (user_id);

-- Week in review. Private until the person shares it; the share stores ONLY the sections they chose.
CREATE TABLE IF NOT EXISTS week_reviews (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  is_public BOOLEAN NOT NULL DEFAULT false,
  sections JSONB NOT NULL DEFAULT '{}'::jsonb,
  snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, week_start)
);

-- Same Data API lockdown as 003: RLS on, no grants to PostgREST roles.
DO $$
DECLARE
  t text;
  roles text := 'PUBLIC';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN roles := roles || ', anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN roles := roles || ', authenticated'; END IF;
  FOREACH t IN ARRAY ARRAY['user_daily', 'user_checkins', 'prompt_answers', 'push_subscriptions', 'week_reviews'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM ', t) || roles;
  END LOOP;
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ' || roles;
END
$$;
