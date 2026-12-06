# Scaling Feedessa

What the app does to stay fast as it grows, what we measured, and what to buy when it outgrows free hosting.
Hosting today is **$0**: Render free web service + Supabase free (Postgres + Storage). Nothing here needs a paid
service. The product rules haven't changed: the feed is follow-only and newest-first, nothing is ranked by
engagement, and Becka only ever proposes.

## Architecture at a glance

```
 browser (PWA: service worker, offline shell, live updates)
    │  HTTPS                      ▲ SSE /api/stream (falls back to polling /api/feed/updates)
    ▼                             │
 Render web service (Node 22, Express 5, stateless; N copies can run side by side)
    ├── API + static assets (brotli/gzip, ETags, immutable fingerprinted assets)
    ├── job worker (in-process by default; or `npm run worker` as its own service)
    └── LISTEN feedessa_events (1 connection per instance)
    │
    ▼
 Supabase Postgres ── triggers: like/comment counters, NOTIFY on new posts / counts / follows / notifications
   tables: app data, sessions, jobs (SKIP LOCKED queue), rate_limits (UNLOGGED), becka_cache
 Supabase Storage ── originals + WebP/AVIF variants, served through long-lived signed URLs
```

**Stateless servers.** Sessions live in Postgres (`sessions`), the shared rate limits in Postgres (`rate_limits`), background
work in Postgres (`jobs`), and media in Supabase Storage. Any instance can serve any request, so adding instances is a
setting rather than a rewrite. Local disk is only used in development.

## What was done

### Database
- **Migration runner**: `migrations/*.sql` run in order, once each, under a transaction-scoped advisory lock (works behind
  the Supabase pooler and with several instances booting together). `npm run migrate` runs them on their own. With
  `MIGRATE_ON_BOOT=0`, booting no longer runs them. `009_scale.sql` is idempotent: running it twice is a no-op (tested).
- **Hot-path indexes**, each tied to a query. Examples: `posts (user_id, id DESC) INCLUDE (kind, subject_id, category_id)`
  makes the followed-creator part of the feed an index-only scan; there is a saved-posts keyset index, a partial index
  for unread notifications, session expiry, the job queue (`WHERE status='queued'`), and media-path lookups. Indexes
  that duplicated a primary key or another index were dropped, so writes do less work.
- **Home feed = bounded fan-out on read.** For each followed source (creator, subject, community, category, center and
  its sub-centers) a `LATERAL` top-N takes that source's newest posts through its own index; the results are merged and
  cut to 20. The cost grows with *sources × page size*, not with the total number of posts. It returns exactly the same
  rows as the visibility rule (`VISIBLE_SQL`), newest first.
- **Keyset pagination everywhere** (`?before=<id>` for feed, profiles, communities, centers, search and notifications;
  `?after=<id>` for comments and "new posts"; an opaque cursor for saved posts). No `OFFSET`, so deep pages cost the same
  as page 1.
- **Search**: a generated `tsvector` column with a GIN index (prefix matching, `simple` config, so names and places
  aren't stemmed), plus `pg_trgm` GIN indexes for substring matches on posts, places, centers, interests, communities
  and users. Each way a post can match is its own index-backed branch with its own top-N. A no-hit search on 400k posts
  went from **406 ms → 9.7 ms**. Results stay newest-first, never ranked.
- **Counters kept by triggers**: `posts.like_count` / `comment_count` are kept exact by row triggers (tested with 20
  parallel likers and with parallel like/unlike flips). No `COUNT(*)` on the hot path.
- **Pool sized for the pooler**: `DATABASE_POOL_MAX` (default 8) + 1 LISTEN connection per instance, keep-alive,
  a 20 s query timeout, and connections recycled every 7,500 uses.

### Server
helmet with a strict CSP (no inline scripts), HSTS in production, Permissions-Policy; brotli/gzip (but not SSE);
ETags + `no-cache` for HTML and the service worker; `immutable` 1-year caching for fingerprinted assets (`?v=<hash>`);
`private, no-store` for API responses. JSON body limit 50 kB, urlencoded 10 kB, uploads by `MAX_IMAGE_MB`/`MAX_VIDEO_MB`.
zod validation with strict ids (`"12abc"` is no longer read as 12). Rate limits:
- sign-in and sign-up per IP, posts and comments per user, shared across instances via Postgres
- a broad per-user/IP API ceiling and a write ceiling, counted in memory per instance
- every limit sends `RateLimit-*` and `Retry-After` headers, and fails open if the store is down.

Also: JSON logs with a request id (`X-Request-Id` in and out, secrets redacted); `/healthz` (liveness, no DB) and
`/readyz` (DB, pool, realtime, jobs); one central error handler (parse errors → 400, too large → 413, bad values → 400,
otherwise 500 with a request id and no stack). Graceful shutdown on SIGTERM: stop accepting, close SSE, let in-flight
requests and jobs finish, then close the pool.

### Media
Uploads are re-encoded with sharp. That strips **all** metadata, including EXIF GPS, and caps the long edge at
`MAX_IMAGE_EDGE`. A background job then makes a 480 px WebP thumbnail, a 1280 px WebP and a 1280 px AVIF. Cards use
`<picture>` with AVIF/WebP `srcset`, `loading="lazy"`, `decoding="async"` and fixed dimensions (no layout shift). Media
names are random and immutable, so signed URLs live 7 days (`MEDIA_URL_TTL`), and browsers and the service worker cache
them for that long. Signed URLs are batched: one Storage call per page, not one per image.

### Realtime
Triggers `NOTIFY feedessa_events` on new posts, counter changes, follows and notifications. Each instance `LISTEN`s and
pushes Server-Sent Events only to viewers who follow the source (or own the post). The client shows a "N new posts" pill
(it never inserts posts on its own), live like/comment counts and the bell badge. Without SSE (`REALTIME=off`, a
transaction pooler, or a proxy that buffers) the client polls `/api/feed/updates`, which honours Feed Control. Limits:
`SSE_MAX_PER_USER`, `SSE_MAX_CONNECTIONS`, a 25 s heartbeat.

### Background jobs
A Postgres queue claimed with `FOR UPDATE SKIP LOCKED`: any number of workers, no double processing (tested). It has
retries with exponential backoff, dedupe keys, delayed jobs, reclaiming of crashed workers' jobs (`JOB_LOCK_TIMEOUT_MS`),
done jobs deleted, and failed jobs kept 7 days for inspection. Jobs: `media.variants`, `becka.refresh` (the Becka badge
count is cached, not recomputed per screen), `capture.autotag` (finishes photo recognition after a slow upload),
`maintenance.sweep` (stale drafts, expired sessions).

### PWA and front end
Manifest (id, scope, shortcuts), a service worker that serves the offline app shell, uses cache-first for fingerprinted
assets, network-first for the first feed page and `/api/me`, and keeps a bounded media cache. Private caches are cleared
on sign-out and on 401. It also has an install prompt card, infinite scroll (IntersectionObserver + keyset cursors),
optimistic like/save/follow/comment with rollback, skeleton loaders, an offline bar, and `content-visibility:auto` on
cards. Same design and brand.

**Lighthouse** (mobile, local server, landing page): Performance **100**, Accessibility **100**, Best Practices **96**
(the one ding is the expected 401 from `/api/me` before sign-in), SEO **100**. FCP 0.8 s, LCP 1.5 s, TBT 0 ms, CLS 0.

## Measured

All numbers come from throwaway local Postgres clusters full of synthetic rows (20k users, 400k posts, 550k follows,
600k likes, 150k comments). The clusters are deleted afterwards. Re-run with `npm run explain` and `npm run loadtest`.

**Query plans** (`perf/EXPLAIN.md`, viewer following ~330 sources):

| query | median |
|---|---|
| Home feed, first page | ~9 ms |
| Home feed, deep page | ~9 ms |
| Saved posts page (60k saves) | ~10 ms |
| "New posts" check | ~3 ms |
| Search posts (no hits / common word) | ~10 ms / ~5 ms |
| Comments page on the busiest post | <1 ms |
| Notifications page | <1 ms |
| Job claim (SKIP LOCKED) | 0.1 ms |

No query in that set does a sequential scan of a big table.

**Load** (`perf/LOADTEST.md`): one Node process in production mode, pool of 8, 50 concurrent keep-alive connections, on
an 8-vCPU box with Postgres on the same machine:

| endpoint | req/s | p50 | p95 | p99 |
|---|---|---|---|---|
| `GET /api/feed` first page (20 posts + header facts) | **568** | 85 ms | **109 ms** | 130 ms |
| `GET /api/feed?before=` deep page | 629 | 78 ms | 94 ms | 104 ms |
| `GET /api/feed/updates` | 1,678 | 29 ms | 40 ms | 46 ms |
| `GET /api/search?q=museum` | 576 | 83 ms | 112 ms | 129 ms |
| `GET /` app shell | 12,259 | 4 ms | 7 ms | 10 ms |

With 50 requests in flight and 8 DB connections, most of that latency is queueing for a connection. A single
feed request takes about 10–15 ms of database time.

**Honest translation to free hosting.** Render free gives 0.1 CPU and 512 MB, and Supabase is ~10–40 ms away per query.
Expect roughly **30–60 feed req/s** per instance with p95 in the low hundreds of ms. That is comfortably thousands of
daily active users browsing normally (a person opening the app makes a few feed requests per minute, not per second).

## Social layer (messages, weekly) and scaling
Messages, groups, predictions and polls (`src/social/*`) use the same Postgres, jobs-free request path and rate limits as
the rest. Their SSE stream (`/api/messages/stream`) is excluded from compression and from the API ceiling and is closed
on graceful shutdown. **One known single-instance limit:** the message event bus and typing state live in process memory
(`src/social/realtime.js`), so with 2+ instances a message reaches live viewers only on the instance they're connected to.
Clients fall back to polling every 5 s, so nothing is lost, but delivery is not instant across instances. The fix before
scaling out is to publish through Postgres `NOTIFY` (the app already has a LISTEN connection per instance for feed updates)
or Redis.

## Free-tier realities
- **Render free sleeps after ~15 minutes without traffic.** The next visitor waits ~30–60 s while it wakes. An open
  SSE connection counts as traffic, so the service stays awake while someone has the app open, and sleeps when nobody
  does. Free instance hours are capped per month (750 h, enough for one always-on service).
- **Supabase free pauses a project after about a week with no activity** and has size caps (500 MB database, 1 GB
  storage, 5 GB egress at the time of writing). Paused projects must be resumed from the dashboard. Any real usage keeps it
  active.
- The free Supabase pooler allows a limited number of client connections. Keep
  `instances × (DATABASE_POOL_MAX + 1) + workers × (pool + 1)` under it. The default (8 + 1) is right for one instance.
- `LISTEN` needs a session connection. The Session pooler (`:5432`, what `render.yaml` asks for) works. If you switch
  `DATABASE_URL` to the Transaction pooler (`:6543`), set `REALTIME_DATABASE_URL` to the Session pooler URL; otherwise
  the app detects it and clients fall back to polling.

## Upgrade path (in the order you will probably need it)
1. **Render Starter or Standard ($7–$25/mo per instance)**: no sleeping, real CPU. Then turn on **autoscaling** (more
   instances on CPU/memory). Nothing to change in code: instances are stateless, rate limits and jobs are already
   shared through Postgres. Optionally run `npm run worker` as a separate Background Worker and set `JOBS_WORKER=0` on
   the web service, so image processing never competes with requests.
2. **Supabase Pro ($25/mo)**: no pausing, daily backups and point-in-time recovery, a bigger database and pooler, read
   replicas later. Raise `DATABASE_POOL_MAX` to fit the pooler size divided by the instance count.
3. **A CDN in front** (Cloudflare free/pro, or Render's built-in): the app shell and fingerprinted assets are already
   `immutable` and ETagged, so a CDN can serve them with no changes. For media, put Supabase Storage behind its CDN or a
   custom domain. Signed URLs are long-lived and cacheable.
4. **Redis (Upstash, Render Key Value)** when there are many instances: move the in-memory per-instance API ceilings and the
   realtime fan-out to Redis (`ratelimit.js` already takes a pluggable store with `hit(key, windowMs)`; realtime would
   publish to a Redis channel instead of `NOTIFY`). Until then Postgres does both jobs well.
5. **Bigger feed scale**: after millions of posts and heavy follow graphs, add per-user feed materialization for heavy
   followers (fan-out on write into a `feed_items` table driven by the job queue) and keep fan-out on read for everyone
   else. The feed would still be follow-only and newest-first; this would only change where the rows come from.

## Knobs
See `.env.example` for every variable with defaults. The ones added for scale are: `LOG_LEVEL`, `LOG_FORMAT`,
`LOG_REQUESTS`, `MIGRATE_ON_BOOT`, `DATABASE_QUERY_TIMEOUT_MS`, `RATE_LIMIT_STORE`, `RATE_LIMIT_DISABLED`,
`API_RATE_PER_MIN`, `API_WRITE_RATE_PER_MIN`, `POST_RATE_PER_MIN`, `COMMENT_RATE_PER_MIN`, `JOBS_WORKER`,
`JOB_CONCURRENCY`, `JOB_POLL_MS`, `JOB_LOCK_TIMEOUT_MS`, `REALTIME`, `REALTIME_DATABASE_URL`, `SSE_MAX_PER_USER`,
`SSE_MAX_CONNECTIONS`, `MEDIA_URL_TTL`, `MAX_IMAGE_EDGE`, `VISION_SYNC_BUDGET_MS`, `FOLLOW_LIMIT`, `SHUTDOWN_TIMEOUT_MS`.
