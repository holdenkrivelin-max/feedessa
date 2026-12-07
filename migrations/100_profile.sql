-- Avatars and profile customisation.
--   users.avatar_kind    'initials' (default: coloured initial) | 'drawn' (one of the built-in line-art avatars) | 'photo'
--   users.avatar_key     drawn avatar id (only when avatar_kind = 'drawn')
--   users.avatar_color   background: one of the 10 category slugs (drawn avatars); NULL = the top interest's colour
--   users.avatar_media   stored square photo (storage name, + _t.webp/_d.webp/_d.avif variants) when avatar_kind = 'photo'
--   users.banner_color   banner colour: one of the 10 category slugs
--   users.banner_media   uploaded banner image (storage name + variants)
--   users.pronouns, users.city (city only, free text)
--   users.profile_links  up to 3 links [{url, label}], checked by the scam/link scanner when saved
--   users.pinned_post_id one of the person's own posts
--   profile_media        every avatar/banner file uploaded by a person (so unsaved previews can be saved later and old files removed)
--   profile_top_interests up to 5 followed categories/topics the person chose to show on their profile
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_kind TEXT NOT NULL DEFAULT 'initials';
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_key TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_color TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_media TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_color TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_media TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pronouns TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS city TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_links JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pinned_post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_avatar_kind_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_avatar_kind_check CHECK (avatar_kind IN ('initials', 'drawn', 'photo'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS profile_media (
  name TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('avatar', 'banner')),
  variants JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS profile_media_user ON profile_media (user_id, kind);

CREATE TABLE IF NOT EXISTS profile_top_interests (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('category', 'subject')),
  target_id INTEGER NOT NULL REFERENCES interests(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, position)
);

DO $$
DECLARE
  t text;
  roles text := 'PUBLIC';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN roles := roles || ', anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN roles := roles || ', authenticated'; END IF;
  FOREACH t IN ARRAY ARRAY['profile_media', 'profile_top_interests'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM ', t) || roles;
  END LOOP;
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ' || roles;
END
$$;
