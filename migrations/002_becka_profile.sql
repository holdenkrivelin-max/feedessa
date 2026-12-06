-- Becka's private interest profile: search history (user-owned), hidden profile signals, followable centers.

ALTER TABLE feed_prefs ADD COLUMN IF NOT EXISTS src_centers BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE feed_prefs ADD COLUMN IF NOT EXISTS record_searches BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE search_queries (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  query TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  last_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE UNIQUE INDEX search_queries_user_q ON search_queries (user_id, lower(query));

-- Signals the user removed from "What I know you like". Does not undo likes/follows.
CREATE TABLE becka_hidden_signals (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (user_id, key)
);
