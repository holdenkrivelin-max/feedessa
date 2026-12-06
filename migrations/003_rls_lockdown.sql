-- Lock down the Data API: enable RLS on every app table and revoke privileges
-- from PostgREST roles (anon, authenticated) and PUBLIC. The app connects as
-- feedessa_app, which owns these tables (or has BYPASSRLS) and is unaffected.
-- No policies are created for anon/authenticated, so the Data API cannot read
-- or write application data even if someone has the publishable/anon key.

DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'schema_migrations',
    'users', 'sessions', 'interests', 'user_interests', 'creator_categories',
    'communities', 'follows', 'centers', 'posts', 'likes', 'comments',
    'saved_posts', 'hidden_topics', 'feed_prefs', 'notification_prefs',
    'notifications', 'becka_dismissals', 'capture_drafts', 'geocache',
    'search_queries', 'becka_hidden_signals'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    END IF;
  END LOOP;

  -- Sequences used by SERIAL columns
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated';
END
$$;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
