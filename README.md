# Feedessa

**Your Interests. Your Feed.**

A personal feed that is *follow-built, never algorithmic*. Your home feed shows posts only from the creators, publishers,
subjects, communities and (optionally) whole categories **you** follow — newest first. No trending pile, no injected
content, no fake activity, no seeded demo data: a brand-new install has zero users and zero posts.

Brand: **"Bright"**: warm cream paper, clean warm-ink text, and the ten category jewel colours as bold surfaces. All colours are CSS custom properties (`:root` in `public/css/app.css`); never hard-code a colour. Gold is the brand mark only (the spiral logo and the FEEDESSA wordmark), never a theme colour.

| Variable | Value | Use |
| --- | --- | --- |
| `--bg` / `--bg-deep` | `#fbf6ea` / `#efe6d1` | page paper / media wells |
| `--surface` / `--raised` | `#fffdf7` / `#f6efdf` | cards, posts, inputs, sheets / hover surfaces |
| `--text` / `--muted` | `#1f1a17` / `#5b5249` | text (both pass AA on every surface) |
| `--primary` / `--on-accent` | `#27211d` / `#fffaf0` | generic buttons when no category is in scope (ink) |
| `--ctl` | `#8d8166` | control borders (3:1 on paper) |
| `--ring` | `#1b1630` | focus ring (3px, with a cream halo) |
| `--gold` | `#946a00` | wordmark text on paper (the logo itself is the original gold spiral) |
| `--cat`, `--cat-ink`, `--cat-soft`, `--cat-text`, `--cat-deep` | set per category | bold surface, text on it, pale wash, readable text colour, edge |

**Category colours.** One map, `src/category-colors.js`: technology sapphire, business emerald, food coral, entertainment amethyst, sports topaz, travel teal, fashion ruby, news garnet, education indigo, lifestyle peridot. White or dark text is chosen per tone so every pairing passes WCAG AA. `node tools/make-category-css.js` generates `public/css/categories.css` (the scoping rules) and `public/js/catmap.js` from it; `test/theme.test.js` checks contrast, distinctness and that nothing drifted. A category is "in scope" on its own page (`html[data-cat]`, set by `public/js/theme.js`), on any link to it, on every post tagged with it, and on category tiles/tabs/chips; buttons, section headers, post bands, chips and tiles inside that scope take its colour. Share pages and the OG/week PNG cards use the same map.

Theme colour (`<meta theme-color>`, manifest `theme_color`/`background_color`, launch screens in `public/brand/splash/`) is the cream `#fbf6ea`. The logo is the original gold spiral (`assets/brand/spiral-1024.png`, cropped from the owner's logo file); `node tools/make-brand-assets.js` renders the app icons, favicon, full logo and launch screens from it. After regenerating, bump `BRAND_REV` (`public/js/components.js`) and the `?r=` tags (`src/permalink.js`, `src/safety/pages.js`, `public/manifest.webmanifest`).

Use `.btn.accent` for the primary action. Text pairings meet WCAG AA.

## What's in the app

| Stage | Features |
|---|---|
| 1 Core | Real accounts (bcrypt, signed HttpOnly session cookie stored in Postgres), onboarding with the 10 fixed interest categories, follow creators/subjects, home feed (text / image / video / link), like, comment, honest empty states |
| 2 Discover | Discover (interests, creators, publishers, subjects, communities — nothing enters the feed unless followed), Search (interests, topics, creators, content), Following manager, Profile (interests, followed creators, saved posts, gallery), save/bookmark on every post |
| 3 Control | Feed Control (add/remove interests, hide topics, choose sources & post types, reset personalization, in-app notification prefs, private search history with an off switch), **Becka** (builds a transparent “What I know you like” profile from your interests, searches, likes, saves, comments, captures, follows and who those follows follow; ranked suggestions with a plain Why; Ask Becka searches real records only; she only *proposes*), "Powered by Eona OS" footer |
| 4 Capture | Capture button on every screen (camera or upload), auto-tags (place from photo GPS / device location + OpenStreetMap Nominatim, category/subject from place type, your note and your history; optional vision API), edit before posting, posts in one tap, lands in your profile gallery |
| 5 Expansion | Each post/capture has a **center** (main attraction + the whole it belongs to, up to 3 levels). Posts sharing a center/whole join an expanding thread (“N related captures at …”). Related items are shown only from you + sources you follow |

## Becka and Beck (two helpers, proposals only)

- **Becka — people curator** (`src/routes/becka.js`): creators, chefs, friends (people who follow you), companies and
  communities. Signals: your interests, follows, likes, saves, searches, captures and who your follows follow. Every card says why.
- **Beck — explorer** (`src/routes/beck.js`): topics and places. Knows a built-in knowledge base
  (`src/knowledge/topics.json`: 124 topics across all 10 categories, with subtopics, related topics, short explainers and
  what kinds of sources to look for) and finds real places on OpenStreetMap (`src/places.js`: Overpass, with a Nominatim
  fallback, then Photon; serialized ≤1 req/s, cached in `geocache`, User-Agent with `GEOCODER_CONTACT`). Topics are followed as subjects,
  places as centers (`migrations/020_beck_places.sql` adds `osm_ref/lat/lng/place_kind` to centers and `helper_prefs` for a saved city).
- Each has an Ask box (keyword + knowledge base; an optional `BECKA_AI_*` key only widens the words it matches) and hands
  off to the other ("Ask Beck about places for this" / "Ask Becka who posts about X").
- **Both only propose.** Nothing is followed until you tap Follow; "Not now" is remembered; the feed stays follow-only.
- Entry points: top bar, feed, Discover, category pages, topic pages (`#/topic/<cat>/<slug>`) and the Capture result screen.

## The app sells itself (no demo data)

The value of Feedessa is shown *inside* the app, with zero users and zero database rows:

- **Landing** (`public/js/landing.js`): problem → promise → features, an interactive "follow six sample sources" preview, and the real sign-in / create-account form.
- **Guided tour** (`#/tour`, also linked from Profile, About and the footer): 10 illustrated steps plus a finish screen. Works signed out and signed in.
- **Rich empty states** (`public/js/showcase.js`) on every screen: feed, Discover, Search, Following, Profile, Saved, Gallery, expansion, Becka, notifications, Capture.
- **Onboarding** (`public/js/onboarding.js`): welcome, 10 icon tiles, creator profile, follow suggestions, progress stepper.

Hard rule: every sample is rendered by the client, wrapped in a visible **Preview** label, uses role names ("A baker") and never touches the database or API.

## Share (a walking billboard)

One component, `public/js/share.js`, behind every Share button: posts, source items, topics, categories, communities, places, sources, profiles, Becka / Beck cards, Becka / Beck picks, Feed the Feed pages, digital tags and the week in review, plus "Invite friends" (feed + profile). `feShare(spec)` opens the phone's share sheet when there is one (straight from the tap), otherwise Feedessa's own sheet (copy, text, email, X, WhatsApp).

- **Public preview pages** (`src/share/index.js`, `/s/...`): `/s/join`, `/s/topic/:cat/:slug`, `/s/cat/:slug`, `/s/c/:id`, `/s/place/:id`, `/s/source/:id`, `/s/osm` (a signed map place), `/s/becka/:token`, `/s/beck/:token`; the older `/p/:id`, `/u/:name`, `/t/:id`, `/product/:key`, `/ff`, `/w/:token` use the same shell. They show only what is already public, a **Join Feedessa** button, and a 1200x630 Open Graph card from `src/share/card.js`. The card URL (`/og/card.png?...&sig=`) is HMAC-signed, so only text the server put in a page can be rendered on our domain.
- **Becka / Beck picks**: a share chip on every proposal card, and "Share my picks" freezes a chosen list (names, @handles, roles; never the private "why") behind an unguessable token. The server rebuilds the list from real, current picks; the browser only chooses among them. Stop sharing deletes the link.
- **Attribution**: shared links carry `?ref=<username>`. The first visit sets a signed 30-day `fref` cookie, counts one open per visitor per day (link-preview bots are not counted; suspended/banned sharers and self-opens never count), and sign-up writes exactly one `referrals` row. Profile -> **Your reach** shows shared / opened / joined by surface. Migration `070_share.sql`: `share_events`, `share_clicks`, `referrals`, `share_snapshots` (RLS on, no Data API grants).
- Tests: `npm run test:share`, `npm run e2e:share` (screenshots in `/workspace/feedessa-shots/share`).

## Follow with Beck & Becka (followed means on your feed)

Your feed is only what you follow, newest first. Nothing is ever followed for you.

- **Beck's map** (`src/follow/map.js`, Discover + the Home "Build your feed" strip). Beck offers topics, news sources, public figures and celebrities, publishers and creators, real people, and places. Each one has a one-tap Follow and an honest reason line, for example "Because you follow Technology and innovation". Suggestions come only from the catalog and real users. Bundles such as "Tech News" have a **Follow all** button. Public figures are listed only if they have an official channel (a YouTube channel feed or their own blog) that is checked to be working (`tools/sources/figures.js`). Anyone without one is left out.
- **Becka** confirms every follow ("Tech News is on your feed now · 18 posts are there now"). If Feed Control hides it, she says so and offers a one-tap way to turn it back on.
- **Nudges.** Becka nudges with "You keep opening Film — follow it?" after 3 opens in 14 days without a follow. Opens are counted server-side in `follow_opens`, migration `080_follow.sql`. Tap **Not now** and she won't ask about it again.
- **Following screen.** Becka tidies (a subject already covered by a followed category, duplicates, follows never opened) and Beck names the gaps. Tidying is a proposal only.
- **What each follow brings** (`src/follow/index.js` `feedSources` + `FEED_SQL`):
  - a person or publisher brings their posts
  - a subject or topic (a brand is a subject) brings posts tagged with it, plus every catalog source on that topic
  - a whole category brings all of its topics and sources
  - a place or attraction brings posts at it and inside it, Digital Tags there and the claimed place's own updates
  - a community brings its posts
  - a product brings its Digital Tags
  - a news source or figure brings its items
- **When posts arrive.** Following fetches the sources at once (within a time limit). New items send a live `post` event over SSE, and `/api/feed/updates?since=` counts them. The feed refreshes in place without a reload. Unfollowing removes an item unless another follow still covers it, and "Why you see this" lists every follow that brings it.
- **Knobs:** `FOLLOW_NUDGE_OPENS` (3), `FOLLOW_NUDGE_DAYS` (14), `FOLLOW_OPEN_DEDUPE_MIN` (3).
- **Tests:** `node test/follow.test.js` and `node test/e2e-follow.js`. Screenshots are saved in `/workspace/feedessa-shots/follow`.

## Run locally

```bash
npm install
npm start            # http://localhost:3000
```

With no `DATABASE_URL` set (development only) the app starts a local throw-away-able Postgres from the
`embedded-postgres` dev dependency under `./data/pg`, and stores uploads in `./uploads`. Nothing to install system-wide.
Or point it at any Postgres: `DATABASE_URL=postgres://user:pass@host/db npm start`.

```bash
npm test             # API + security, scale (queue, pagination, rate limits, SSE, caching) and bug-sweep suites (own temp Postgres)
npm run e2e          # Playwright phone-viewport end-to-end run + screenshots (needs Chrome; CHROME=/path, SHOTS=/dir)
npm run migrate      # apply pending migrations and exit (or let the server do it on boot; MIGRATE_ON_BOOT=0 to stop that)
npm run worker       # standalone background-job worker (set JOBS_WORKER=0 on the web service when you run this)
npm run explain      # EXPLAIN ANALYZE the hot queries on a throwaway DB of synthetic rows -> perf/EXPLAIN.md
npm run loadtest     # autocannon against the real server on a throwaway DB of synthetic rows -> perf/LOADTEST.md
npm run reset-db     # delete every user/post (schema + the 10 categories stay)
```

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `NODE_ENV` | prod: `production` | Production mode: requires `DATABASE_URL` + `SESSION_SECRET`, secure cookies, HSTS, trust proxy |
| `DATABASE_URL` | **prod** | Postgres connection string. Use the Supabase *Session pooler* string (IPv4-friendly, works on Render). Copy the host from the Connect dialog — the `aws-N` cluster index is not always 0. SSL is automatic for non-local hosts |
| `SESSION_SECRET` | **prod** | 16+ random characters; signs the session cookie (`render.yaml` generates one) |
| `SUPABASE_URL` | **prod** | `https://<project-ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | **prod** | Storage API key, server-side only; never sent to browsers. A service-role key is preferred. `SUPABASE_KEY` is an accepted alias (for example a legacy anon key used only on the server with bucket RLS policies) |
| `SUPABASE_BUCKET` | **prod** | Storage bucket name (private is fine — media is served via short-lived signed URLs, only to signed-in users) |
| `PORT` | no | Default `3000` (Render sets it) |
| `GEOCODER_CONTACT` | recommended | Your email/URL, put in the User-Agent for OpenStreetMap Nominatim (their usage policy) |
| `NOMINATIM_URL` / `GEOCODER_DISABLED` | no | Alternate geocoder / `1` to turn reverse geocoding off |
| `VISION_API_KEY` | no | Turns on photo-recognition tags. Without it, tags come only from place, note and history — never invented |
| `VISION_API_URL` / `VISION_MODEL` | no | OpenAI-compatible chat-completions endpoint and model (default OpenAI / `gpt-4o-mini`) |
| `BECKA_AI_API_KEY` | no | Optional. Lets Ask Becka expand your words into related topics (it still only matches real creators, subjects and places). Leave empty for keyword-only matching |
| `BECKA_AI_API_URL` / `BECKA_AI_MODEL` | no | OpenAI-compatible endpoint and model for Ask Becka / Ask Beck (default OpenAI / `gpt-4o-mini`) |
| `OVERPASS_URL` | no | Overpass API endpoint(s) for Beck's place search, comma-separated (default overpass-api.de, then maps.mail.ru); falls back to Nominatim, then Photon, if all are down |
| `PHOTON_URL` | no | Second free OSM geocoder used when Nominatim refuses or fails (default `https://photon.komoot.io`; empty turns it off) |
| `MAX_IMAGE_MB` / `MAX_VIDEO_MB` | no | Upload limits, default `10` / `50` |
| `TRUST_PROXY` | no | Default `1` in production (one proxy hop, as on Render) |
| `COOKIE_SECURE` | no | Default on in production; `0` only for plain-http testing |
| `DATABASE_SSL` | no | `off` for a Postgres without SSL |
| `DATABASE_POOL_MAX` | no | Default `8` (Supabase free pooler allows ~15 clients) |
| `DATA_DIR`, `UPLOAD_DIR` | dev only | Local dev data / media folders. Not used in production |
| Scale knobs | no | Logging, rate limits, job worker, realtime, media variants, timeouts: see `.env.example` and [SCALING.md](SCALING.md#knobs). Defaults suit one free instance |

If any of `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET` is missing, media is saved on local disk —
fine for development, **not** for Render's free tier (its disk is wiped on every restart).

## Deploy: Render (free) + Supabase (free)

1. **Supabase** → New project (note the database password).
   - *Storage* → New bucket, e.g. `feedessa-media` (leave **private**).
   - *Project Settings → API*: copy the Project URL and the `service_role` key.
   - *Project Settings → Database → Connection string → **Session pooler***: copy it (replace `[YOUR-PASSWORD]`).
2. Push this repo to GitHub.
3. **Render** → New → *Blueprint* → pick the repo (it reads `render.yaml`: free web service, Node 22, health check `/healthz`).
   Fill in the prompted variables: `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET`, `GEOCODER_CONTACT`.
   `SESSION_SECRET` is generated automatically.
4. Deploy. Tables are created automatically on first boot (`migrations/001_init.sql`). Open the URL and create the first account.

Free-tier notes: Render's free service sleeps after ~15 min idle (first request takes ~30–60 s to wake); Supabase free
projects pause after a week of inactivity and have storage/database size caps — fine for launch, not for heavy video.
Upload limits (10 MB images / 50 MB videos) are set with that in mind. Photo EXIF/GPS is always stripped from images;
video metadata is stripped when `ffmpeg` exists (the Dockerfile installs it; Render's native Node runtime has none).

### Docker
```bash
docker build -t feedessa .
docker run -p 3000:3000 -e NODE_ENV=production -e DATABASE_URL=... -e SESSION_SECRET=... \
  -e SUPABASE_URL=... -e SUPABASE_SERVICE_ROLE_KEY=... -e SUPABASE_BUCKET=... feedessa
```
`docker-compose.yml` runs the app + Postgres locally.

## Architecture

```
src/server.js          Express app: security headers/CSP, signed cookie sessions in Postgres, CSRF origin check, static + /uploads
src/db.js              pg pool, @named/? parameter helper, migrations runner, dev Postgres bootstrap
migrations/*.sql       Append-only schema (users, interests[categories+subjects], follows[polymorphic], posts, likes, comments,
                       communities, saved_posts, hidden_topics, feed_prefs, notification_prefs, notifications, becka_dismissals,
                       centers, capture_drafts, geocache, helper_prefs)
src/categories.js      The 10 fixed categories (config, not demo data)
src/storage.js         Supabase Storage / local disk, signed-URL redirects
src/media.js           Image verification, EXIF GPS read, metadata strip + auto-rotate (sharp), video strip (ffmpeg if present)
src/geo.js suggest.js vision.js keywords.js profile.js   Reverse geocoding, tag suggestions, vision hook, keyword→category map, Becka's interest profile
src/knowledge.js places.js helperai.js   Beck's topic knowledge base (knowledge/topics.json), OpenStreetMap places, optional AI term expansion
src/routes/*           account (auth/me/feed control/notifications/search history), discover, posts (feed/centers), captures, becka, beck
public/                Vanilla-JS SPA (no build step, no inline scripts: strict CSP)
tools/                 dev-postgres.js, reset-db.js, make-brand-assets.py
test/                  api.test.js, e2e.js
```

**The follow rule** lives in one place (`VISIBLE_SQL` in `src/lib.js`): a post reaches your feed or an expansion thread
only if it is yours, or its author / subject / community / whole category is followed by you. Feed Control (`PREFS_SQL`)
can only narrow that, never widen it.

## Logo / brand assets

The app looks for the official logo files in `public/brand/` and falls back to a text wordmark if they're missing:

```bash
python3 tools/make-brand-assets.py /path/to/official-logo.png
# writes logo-full.png (landing page), logo-mark.png (square spiral mark), favicon-32/180, icon-192/512
# auto-detects the spiral at the top; override with --mark-box=left,top,right,bottom
```

## Security notes

bcrypt password hashing (≤72 chars), unique case-insensitive usernames/emails, signed HttpOnly SameSite=Lax cookies,
same-origin check on every state-changing API call, sign-in/sign-up/comment/capture rate limits (in-memory, per instance),
strict CSP (no inline scripts), all user text rendered via `textContent`, upload allow-list + real image decoding +
size limits + metadata stripping, media only for signed-in users, parameterized SQL everywhere.

## Known limitations

No password reset / email verification / account deletion yet; rate limits are per-instance; Capture isn't shown during
onboarding (before an account is set up); the Eona OS "Face" is a simple placeholder glyph until the real symbol is supplied.

## Scaling

The app is stateless (sessions, rate limits and background jobs live in Postgres; media in Supabase Storage), so it runs
as many instances as you like. It has keyset pagination, trigger-maintained counters, full-text + trigram search, a
Postgres `SKIP LOCKED` job queue, live updates over SSE (Postgres LISTEN/NOTIFY, with a polling fallback), WebP/AVIF image
variants, and an installable offline-capable PWA. Health checks: `/healthz` (liveness) and `/readyz` (database, realtime,
jobs). Architecture, measured query times and load numbers, free-tier limits and the paid upgrade path are in
**[SCALING.md](SCALING.md)**. CI (`.github/workflows/ci.yml`) runs every test suite on each push and pull request.

## Social layer (Messages, groups, weekly)

- **Messages** (`#/messages`): iMessage-style DMs with anyone you follow. If they don't follow you back, the
  message waits in their **Requests** until they accept or reply (no read receipts until then). Group chats
  (named, emoji/photo, optional topic) with people you follow or who follow you; the creator is admin.
  Public topic groups are listed on the topic page and joining is opt-in; new members don't see older history.
  Typing dots, Delivered/Read receipts, tapbacks (❤️ 👍 👎 😂 ‼️ ❓), reply threads, photo/video messages
  (same upload + Supabase Storage path as posts), delete-for-me, mute, block and report.
- **Realtime**: Server-Sent Events at `/api/messages/stream`; the client falls back to polling every 5s.
  The event bus is in-process (`src/social/realtime.js`), which fits a single instance (Render free).
  For multiple instances, replace `publish()` with Postgres LISTEN/NOTIFY or Redis.
- **What's In** (`#/predict`): stake free points (100 every week, never purchasable, no cash value) on the
  hottest topic. `score = 3 × new follows + 2 × new posts + 1 × new likes` in the week (Mon 00:00 ET → Mon 00:00 ET).
  Picks for the current week lock Thursday 00:00 ET, and after that picks go to next week. Winning stakes pay 2×,
  and a week with no activity refunds. Resolution is idempotent and runs on startup and lazily on requests
  (`src/social/weekly.js`), so a sleeping free host still settles weeks.
- **Best of the Week** (`#/polls`, `#/poll/:topic`): one poll per topic per week. Users nominate real posts,
  creators, subjects and communities (3 per person per poll, no self-nomination). One vote per person, and
  results show after you vote or once the week ends. A past-weeks archive is available. Becka *proposes*
  following last week's winners; nothing is followed automatically.
- Migration: `migrations/010_social.sql` (idempotent, RLS enabled, no grants to Data API roles). No new env vars.
- Tests: `npm run test:social` (API) and `npm run e2e:social` (Playwright, phone viewport; screenshots in
  `/workspace/feedessa-shots/social` or `$SHOTS`).
