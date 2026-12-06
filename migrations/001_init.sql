-- Feedessa schema (PostgreSQL). Append new numbered files for later changes; never edit applied ones.
-- Timestamps are ISO-8601 UTC strings (TEXT) so they sort lexicographically and serialize identically everywhere.

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  onboarded BOOLEAN NOT NULL DEFAULT false,
  account_type TEXT NOT NULL DEFAULT 'person' CHECK (account_type IN ('person','publisher')),
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE UNIQUE INDEX users_username_ci ON users (lower(username));
CREATE UNIQUE INDEX users_email_ci ON users (lower(email));

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- interests holds categories (kind='category', parent_id NULL) AND subjects (kind='subject', parent_id = category)
CREATE TABLE interests (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('category','subject')),
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES interests(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE (kind, parent_id, slug)
);
CREATE UNIQUE INDEX idx_interest_category_slug ON interests(slug) WHERE kind = 'category';

-- Categories a user picked in onboarding. Picking is NOT following.
CREATE TABLE user_interests (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  interest_id INTEGER NOT NULL REFERENCES interests(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, interest_id)
);
-- Categories a creator says they post in (makes them discoverable there)
CREATE TABLE creator_categories (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  interest_id INTEGER NOT NULL REFERENCES interests(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, interest_id)
);

CREATE TABLE communities (
  id SERIAL PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES interests(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE (category_id, slug)
);

-- Polymorphic follows: target_type is 'user' (creators AND publishers) | 'subject' | 'category' | 'community'
CREATE TABLE follows (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE (user_id, target_type, target_id)
);
CREATE INDEX idx_follows_target ON follows(target_type, target_id);

-- Centers: the "main attraction" and the whole it belongs to, as a tree (painting -> exhibit -> museum)
CREATE TABLE centers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  parent_id INTEGER REFERENCES centers(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX idx_centers_parent ON centers(parent_id, slug);

CREATE TABLE posts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('text','image','video','link')),
  body TEXT NOT NULL DEFAULT '',
  media_path TEXT,
  media_type TEXT,
  link_url TEXT,
  category_id INTEGER NOT NULL REFERENCES interests(id),
  subject_id INTEGER REFERENCES interests(id),
  community_id INTEGER REFERENCES communities(id),
  is_capture BOOLEAN NOT NULL DEFAULT false,
  place_name TEXT,
  place_lat DOUBLE PRECISION,
  place_lng DOUBLE PRECISION,
  place_type TEXT,
  center_id INTEGER REFERENCES centers(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX idx_posts_user ON posts(user_id, id DESC);
CREATE INDEX idx_posts_category ON posts(category_id, id DESC);
CREATE INDEX idx_posts_subject ON posts(subject_id, id DESC);
CREATE INDEX idx_posts_community ON posts(community_id, id DESC);
CREATE INDEX idx_posts_center ON posts(center_id, id DESC);
CREATE INDEX idx_posts_capture ON posts(user_id, is_capture, id DESC);

CREATE TABLE likes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (user_id, post_id)
);
CREATE INDEX idx_likes_post ON likes(post_id);
CREATE TABLE comments (
  id SERIAL PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX idx_comments_post ON comments(post_id, id);

CREATE TABLE saved_posts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (user_id, post_id)
);

CREATE TABLE hidden_topics (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('subject','category')),
  target_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (user_id, target_type, target_id)
);
CREATE TABLE feed_prefs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  show_text BOOLEAN NOT NULL DEFAULT true, show_image BOOLEAN NOT NULL DEFAULT true,
  show_video BOOLEAN NOT NULL DEFAULT true, show_link BOOLEAN NOT NULL DEFAULT true,
  src_own BOOLEAN NOT NULL DEFAULT true, src_users BOOLEAN NOT NULL DEFAULT true,
  src_subjects BOOLEAN NOT NULL DEFAULT true, src_communities BOOLEAN NOT NULL DEFAULT true,
  src_categories BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE notification_prefs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  on_like BOOLEAN NOT NULL DEFAULT true, on_comment BOOLEAN NOT NULL DEFAULT true, on_follow BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('like','comment','follow')),
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  read_at TEXT
);
CREATE INDEX idx_notifications_user ON notifications(user_id, id DESC);
CREATE TABLE becka_dismissals (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (user_id, key)
);

-- A capture is uploaded + analysed first (draft), then published in one tap.
CREATE TABLE capture_drafts (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_path TEXT NOT NULL,
  media_type TEXT NOT NULL,
  lat DOUBLE PRECISION, lng DOUBLE PRECISION,
  place_json TEXT,
  created_at BIGINT NOT NULL
);
CREATE TABLE geocache (
  key TEXT PRIMARY KEY,
  response TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
