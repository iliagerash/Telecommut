# Telecommut (telecommut.com): development plan

The work plan for **telecommut.com**, the one board that is **already Astro** (Astro 6 SSR on `@astrojs/node`, pm2, MariaDB via Drizzle). The platform plan is `~/Work/JOB_BOARDS_PLAN.md` (**JBP §n**; the board's case study is §16.4). The reference for the platform pieces (page cache, ad gate, traffic, admin, ops, importer) is `~/Work/JobLocator` (`DEV_PLAN.md` there, JBP §18); JobDE and UJob show a finished second repo.

**Approach (JBP §2, §16.4: "ported in place"):** this is not a copy of JobLocator. The existing app (pages, components, auth, resumes, moderation, services) stays and is ported; the platform pieces are copied from JobLocator **as folders** into the standard layout (`packages/core`, `packages/traffic`, `packages/db`, `boards/telecommut`, `ops/`), so later ports are a diff. Tailwind stays (JBP §2: CSS); logins moved to the platform's magic link + Google (owner, 2026-12-04).

**Working rules (owner):** progress indicators on long scripts; never print `.env` values; the owner runs imports, production migrations and `wrangler secret put`; stop dev servers after tests; commits: one one-line message, the owner commits.

## 1. Facts (to confirm on the first read of the data)

| | telecommut.com |
|---|---|
| Source | `~/Work/Telecommut` (git, GitHub `iliagerash/Telecommut` after the rename, was `telecommut.com`; HEAD `cc341b8`); production `178.156.183.172` (pm2, nginx, ~146 MB RAM) |
| Stack today | Astro 6 + `@astrojs/node`, React 19 islands (15 `.tsx`, ~1.7k lines, five islands), Tailwind 4 + shadcn/Radix, Tiptap, better-auth 1.4 (bcrypt, Mailgun mails), Drizzle `mysql-core`; ~13k lines in `src/`, 4.4k in `scripts/`, 16 test files |
| Traffic | ~4–6k requests a day; ~3 sign-ups a month |
| Data (MariaDB, 107 MB) | ~3.1k live jobs, `resumes` 17.8k, `auth_users`/`auth_accounts` 41.5k (accounts only needed for the passwords, which are not migrated), `job_removals` 30.7k, `cloudflare_events` 5.8k; empty: `subscriptions`, `subscription_items`, `seo_pages`, `app_meta` |
| Files | candidate photos 272 MB (12.6k), employer logos 26 MB (1.6k), served by `/images/[...path]` from disk → R2 |
| Parser | DBs `usa` (id 1, USD) and `canada` (id 2, CAD); destination `telecommut.com`; import quota `AGG_IMPORT_MIN/MAX` per run; parser user `telecommut` (owner creates it, granted on `usa` and `canada` only) |
| Categories | 16 own categories (`categories` table: slug, meta title, page text, icon), mapped by `CATEGORY_MAP` (company industry) and `POSITION_MAP` (title keywords) in `scripts/import.mjs` |
| D1, R2 | `telecommut` (no jurisdiction decision yet, see §4), WAF none (single zone, no subdomains); R2 `telecommut-files` (EU) + `telecommut-logos`; queue none unless CV parsing is added |
| Operator | Rekrut LTD, England and Wales; support `support@telecommut.com` |
| Auth | was: better-auth email + password (bcrypt). Now: magic link + Google (Stage 1). Roles `candidate`, `employer`, `admin` kept in `auth_users.role` |
| Ad gate | already in `src/middleware.ts` (aggregator UAs, AS32934/AS16509 via `X-Client-ASN`, no ads on `/jobs/*` and `/categories/*` without referrer or `utm_source`) → becomes the §7.2 groups config in `packages/traffic` |

## 2. Stages

### Stage 0: remove React, on the current Node deploy (JBP §16.4, can ship before the move) — done 2026-12-04, uncommitted

- [x] The islands are Astro components with small scripts: `PublicNav.astro` (desktop + mobile menu with `<details>`, closes on an outside click), `HomeSearchForm.astro` (native form GET to `/jobs`, `fetch` autocomplete, category-only search goes to the category page), `RichTextField.astro` (own `contenteditable` editor, textarea fallback without JS; the JobLocator editor was not reused because it needs its i18n, link and CV-upload parts), logout is `data-logout` handled by `LogoutScript.astro` (POST `/api/auth/sign-out`).
- [x] `Badge`, `Input` and `Icon` (inline Lucide markup in `ui/icons.ts`, generated from lucide-react) replace the shadcn pieces; `dialog`, `sheet`, `select`, `popover`, `command`, `button`, `table` were unused and are gone.
- [x] Removed: `react`, `react-dom`, `@astrojs/react`, `@tiptap/*`, `radix-ui`, `cmdk`, `lucide-react`, `class-variance-authority`, `clsx`, `tailwind-merge`, `shadcn`, `tw-animate-css`, `@types/react*`, `src/auth/client.ts`, `lib/utils.ts`, `components.json`; GA snippet out of `PublicLayout`.
- [x] `ci:check`: typecheck 0 errors, lint clean, tests 33 pass; the 4 `auth-routes` tests need a local MariaDB (they failed the same way before the change). Build has no client JS bundle except the inline scripts. Editor, search form and menus checked in headless Chrome on a throwaway page.
- [ ] Not tested in a browser with a real session (needs MariaDB): logout, the job and resume forms with the new editor. **Check after deploy:** logout, post a job with a formatted text, edit a resume.
- Note for Stage 2: `sanitizeDescription` in `services/*/form.ts` is a regex filter; the editor now produces `<b>`/`<i>` (was `<strong>`/`<em>`). Replace it with JobLocator's allowlist sanitizer when the code moves to Workers.

### Stage 1: repo layout, pnpm, Cloudflare adapter — built 2026-12-04, uncommitted

- [x] **Layout:** pnpm workspace, the app in `boards/telecommut/` (a single-board repo: no `packages/core`; the shared pieces arrive as `packages/traffic` in Stage 2), `packages/db/migrations`, old scripts in `ops/legacy/`. The Node version stays on the branch `node-final` (hotfixes for the current host go there).
- [x] **Adapter:** Astro 7 + `@astrojs/cloudflare`; `wrangler.jsonc` has the bindings DB (`telecommut`, id `PENDING-telecommut`), FILES (R2 `telecommut-files`), EMAIL, and routes apex + www. Settings are read with `lib/env.ts` (`cloudflare:workers` env; `.dev.vars` locally).
- [x] **D1:** `schema.ts` ported to `sqlite-core` (timestamps are epoch seconds, booleans 0/1); unused tables and columns dropped (`app_meta`, `seo_pages`, `subscriptions*`, `cloudflare_events`, `direct_traffic`, Stripe columns, `remember_token`); indexes on `jobs` and `resumes` added; one migration `0000_init.sql`. `affectedRows` → `changedRows()`, raw SQL → drizzle.
- [x] **Auth (owner, 2026-12-04): the platform's login instead of better-auth:** magic link + Google (as JobLocator), cookie sessions (`src/auth/index.ts`; `getSession(request)`), tables `sessions` and `login_tokens` (hashes only), `auth_users` gains `google_sub`, `last_login_at`, `onboarded_at`; `auth_accounts`, `auth_sessions`, `auth_verifications` are gone. Pages: `/auth/login` (one page for sign-in and sign-up; `/auth/register` redirects), `/auth/email`, `/auth/verify` (confirm button, link used on POST), `/auth/google[-callback]`, `/auth/welcome` (first sign-in: candidate or employer), `/auth/logout`. **No passwords anywhere:** the `bcryptjs`, `better-auth` dependencies, the password forms, reset and verify-email pages are removed; the help FAQ is rewritten. A user is matched by email (Google by `google_sub`, then email).
- [x] **Mail:** the Cloudflare `EMAIL` binding (`services/mail/send.ts`, `sendMail`), printed to the console in dev; Mailgun removed. The sender domain needs Email Routing/Service set up on the zone (owner).
- [x] **Images:** `/images/candidates|employers/*` read from and written to R2 (same URLs and keys).
- [x] **IndexNow:** `lib/indexnow.ts` + `/indexnow-key.txt` (secret `INDEXNOW_KEY`); the Google Indexing and Bing code is gone.
- [x] **Removed for Stage 2:** admin Traffic and SEO pages (nginx-log based; replaced by `packages/traffic` and the SEO check), `scripts` GA. The in-memory rate limiter stays until the Rate Limiting binding (Stage 2).
- [x] **Tests:** Miniflare D1/R2 per test file (`tests/setup.ts`, stub for `cloudflare:workers`); 37 pass, `astro check` 0 errors, eslint clean, `wrangler deploy --dry-run` OK. Checked on a local D1 with `astro dev`: sign-up, sign-in, protected pages, photo upload and serving from R2, job create, sign-out.
- [ ] **Owner:** D1 `telecommut` created (id in `wrangler.jsonc`, 2026-12-04); still to do: `wrangler r2 bucket create telecommut-files` (answer No to "add to config"); Email Service for `no-reply@telecommut.com`; secrets `INTERNAL_API_TOKEN`, `INDEXNOW_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; the plain vars (they are not in `wrangler.jsonc` yet: add a `vars` block or `--var` at deploy when the ops scripts come in Stage 2).

### Stage 2: platform pieces from JobLocator — 2a and 2b built 2026-12-04 (uncommitted)

**2a, built:**
- [x] **Worker entry** `src/worker.ts` (reduced from the other boards': one host, www → apex 301): Cache API page cache (`lib/edge/cache.ts`; key without query string except `page`, `position`, `category`, `category_id`; sessions bypass; skipped under `astro dev` and on `*.workers.dev`), tag purge, crawlers' `If-Modified-Since` → 304, ad gate + HTMLRewriter strip (`data-ad`, `data-ad-loader` markup in `components/ads/*`), visit cookie, one Analytics Engine row per request (`telecommut_traffic`), cron every 6 hours for the crawler and firewall rollups.
- [x] **`packages/traffic`** copied as a folder (`@telecommut/traffic`; dataset `telecommut_traffic`); its tests pass. D1 tables in `packages/db/migrations/0001_traffic.sql` (`traffic_rules`, `traffic_state`, `crawler_daily`, `page_crawls`, `firewall_events`). The old middleware ad rules (aggregator UAs, AS32934/AS16509, no ads without referrer on `/jobs/*`) are now the gate's (same logic and more); `SHOW_ADS` stays as the on/off switch.
- [x] **Cache profile** (`lib/cache-profile.ts`, applied in the middleware via the internal `x-jl-*` headers): home, listings, job pages, categories, help/contact/legal, sitemaps; tags `home`, `jobs`, `job-<id>`, `category-<slug>`, `static`. Pages that change jobs purge their tags (`lib/purge.ts`, after create-approve/update/delete/renew/moderation). `POST /internal/purge` (Bearer `INTERNAL_API_TOKEN`) purges by tag; `node ops/purge.mjs [tags]`.
- [x] **Sitemaps** as dynamic routes with the old URLs: `/sitemap.xml` (jobs), `/sitemap_core.xml`, `/categories.xml`; `robots.txt` lists them; `/indexnow-key.txt`.
- [x] **Admins** are the logins in `ADMIN_EMAILS` (secret, as on the other boards; also `auth_users.role = 'admin'` rows migrate as they are).
- [x] **Ops (single board):** `ops/lib/env.mjs`, `env.mjs` (`.dev.vars` from the root `.env`), `run.mjs` (`dev`, `preview`, `build`, `deploy [--test|--dry-run]`), `db-migrate.mjs [--remote]`, `secrets-put.mjs`, `purge.mjs`. `deploy --dry-run` lists the right bindings and 7 plain vars.
- [x] Checked on `wrangler dev`: page cache miss then hit, session bypass, the gate strips ads for a data-centre visitor and keeps them for Mediapartners-Google. 43 tests pass.
- Note for Stage 3: **D1 allows 100 bound variables per statement** (a `jobs` insert is 26 columns: 3 rows at most); the migration script must use `wrangler d1 execute --file` with literal SQL, as `ops/migrate-laravel.mjs` does.

**2b, built 2026-12-04 (uncommitted):**
- [x] **`/admin`** (copied from the other boards, adapted): **Overview** (active jobs, +24 h, expired, last import and expiry with warnings, users, resumes, crawlers yesterday, visitors of the last 24 hours), **Traffic** with four tabs: Bots (suspect IPs, subnets and user agents with WAF actions), Statistics, Crawlers, Settings (the ad gate's own rules, the zone's WAF destinations, snapshots and rollback, the `$cloud_bots` copy), the WAF preview/apply pages, **SEO** (Google URL Inspection status of the home page, the job list, the category pages and the 40 newest jobs; Bing's last crawl from `page_crawls`; "Check Now" and the nightly cron at 02:29). They use the Pico shell (`layouts/AdminPico.astro`); the older Jobs, Resumes and Employers pages keep their Tailwind shell, both menus list the same six items.
- [x] **Behaviour:** admins are the `ADMIN_EMAILS` logins; every `/admin` response is `no-store`, `noindex`, `referrer-policy: same-origin`; a cross-origin POST to `/admin` is refused (403); the Worker's page cache and ad gate skip `/admin`.
- [x] **Data:** migration `0002_admin.sql` (`admin_actions`, `waf_*`, `seo_pages`; the zone has one board, so the WAF tables live in the board database). The Worker cron also expires WAF entries and refreshes `$cloud_bots`. The importer endpoints note their last run in `traffic_state` for the Overview.
- [x] Checked locally on `astro dev` with a signed-in admin: all pages render, a traffic rule can be added and removed, a cross-origin POST is refused. The WAF write actions and the Google check were **not** exercised (they change the real zone / need the service JSON).
- **No browser beacon on this board:** Statistics counts visitors from the Worker's request rows (distinct IPs, crawlers and data-centre networks left out), and the analyzer has no "this client ran JavaScript" signal; `/api/autocomplete` counts as a real-user marker. Add a beacon later if the bot lists get noisy.
- [ ] **Owner, to use them:** `CF_WAF_TOKEN` and `CF_LISTS_TOKEN` as Worker secrets for the WAF tools; the Search Console service account JSON as the secret `GOOGLE_SERVICE_JSON` (`wrangler secret put GOOGLE_SERVICE_JSON < key.json`) with the account added to the property `https://telecommut.com/`; the zone's WAF inventory/destinations set up once in Traffic → Settings.
- [ ] Still open from Stage 2: the remote tag-purge check (JBP §19), converting the three Tailwind admin pages to the Pico shell if the mixed look bothers.

### Stage 3: importer and the Laravel-free migration — built 2026-12-04 (uncommitted)

- [x] **Importer** `ops/import.mjs` (modes `drip`, `backfill`, `expire`, `dedupe`, `logos`): the parser's `usa` and `canada` over TLS (`ops/ca.pem`, user `telecommut`; **connection checked 2026-12-04**: 1,437 + 1,787 jobs for `telecommut.com`, all already exported by the old host, so nothing to import until its cron stops), the category mapping moved to `ops/lib/categories.mjs`, logos through `/internal/logos`, jobs through `/internal/import` (dedupe on category + position + company, sanitizing, insert, tag purge), write-back (`ctime`, `export`, `job_exclude` for duplicates), IndexNow from the script. `--dry-run`, `IMPORT_ENABLED` gate for remote drips, local dev never writes back.
- [x] **Worker endpoints** (Bearer `INTERNAL_API_TOKEN`; 404 without a token): `/internal/import`, `/internal/logos`, `/internal/maintenance` (expire → `job_removals` + purge, dedupe: all but the oldest copy expire, orphaned R2 logos), `/internal/purge`. Descriptions are cleaned by `lib/sanitize.ts` (HTMLRewriter allowlist) on import and on every job and resume save.
- [x] **Migration** `ops/migrate-mysql.mjs` (MariaDB read-only → D1; phases `reference, jobs, logos, removals, users, resumes, files, report`; `--since` delta; SSH tunnel with the DATABASE_URL read from the old app's `.env`; progress per 10 s with ETA; INSERT OR REPLACE so it can be repeated; rclone for the 14k images). The conversion (`ops/lib/migrate-transform.mjs`) reads the new columns from the migration SQL; 4 unit tests; the generated SQL for every table was applied to a local D1. **Test migration run 2026-12-04 into the local D1** (over SSH to `webadmin@178.156.183.172`, app folder `Telecommut/telecommut.com`, 5 minutes): every table matches MariaDB: categories 16, countries 198, country_groups 16, contracts 7, jobs 3,090, job_logos 1,586, job_removals 60,935, resumes 18,216, auth_users 42,059 (75 soft-deleted accounts left out, no duplicate emails); no description needed cutting. Checked on `astro dev`: home, listing, search, a job, a category, the three sitemaps (2,517 jobs, 10 categories), a removed job answers 410, a migrated employer signs in by email link and lands on his jobs. The first run stopped at resumes (D1 rejects statements over 100 KB, SQLITE_TOOBIG): statements are now sized by bytes. **Not yet run:** the remote migration and the images (`--phases files --rclone`, needs the R2 token and `rclone`).
- [x] **Cron** `ops/cron.sh`, `ops/vps/crontab` (`:12/:42`, 03:50, Sundays 05:10 and 05:30), `ops/vps/README.md`.
- [x] **Runbook** `ops/stage-telecommut.md` (resources, test Worker, test migration, cutover, rollback).
- [ ] **Owner:** Google OAuth client, Email Service, R2 bucket and token (`R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY`), `brew install rclone`; the images are on the old host (`~/Telecommut/telecommut.com/public/images`: candidates 272 MB, employers 25 MB), so `--images` can be fetched with rsync first (runbook step 0).
- Observation: 2,300 of the 3,090 live jobs (74%) are in the category `other` (id 16, the mapping's default), as the old importer set them; the category pages of the other 15 categories are thin. A better `CATEGORY_MAP`/`POSITION_MAP` (or the parser's own categories) would help SEO; not changed.

### Stage 4: brand, legal, launch

- [ ] Brand files exist (`public/brand.jpg`, `logo.png`, favicons): decide whether they are kept (§4); `site.webmanifest` theme colour.
- [ ] Legal: `privacy-policy`, `terms-and-conditions` with Rekrut LTD (`PRIVACY_CONTROLLER`, address, England and Wales; JBP §18.1); `help`, `contact` (Mailgun now; Resend/Mail route per the other boards?). Consent: AdSense's own message.
- [ ] Runbook `ops/stage-telecommut.md` (the JobDE format: resources, secrets, test worker, test migration, delta migration, DNS/cutover, purge, IndexNow, verification, rollback), then the cutover by the owner. The single zone telecommut.com needs the WAF custom rules and `$cloud_bots` as on the other zones (§8.3 inventory).
- [ ] After launch: Laravel-era leftovers off the host (`178.156.183.172` is freed only after all its boards moved, JBP §17).

## 3. Sweeps before porting (JBP §17)

- **`.env` keys** (names only): `PUBLIC_APP_URL`, `SHOW_ADS`, `MAIN_DOMAIN`, `PUBLIC_GA_MEASUREMENT_ID` (drop, GA), `DATABASE_URL` (drop, D1), `BETTER_AUTH_*` (drop: no better-auth), `MAILGUN_*` (secret; keep Mailgun or move to the platform mailer), `CONTACT_INBOX` (→ `CONTACT_EMAIL`), `AGG_*` (runner only), `SITEMAP_*` (drop), `GOOGLE_SERVICE_*` and `BING_API_KEY` (drop: no Google Indexing API, no Bing key), `RESUBMIT_START`, `JOBS_THRESHOLD` (drop with the resubmit scripts), `CLOUDFLARE_API_KEY`/`CLOUDFLARE_ZONE_ID` (drop: the `CF_*` tokens and the stored zone id), `GEOIP_ENDPOINT` (drop: `request.cf`).
- **Scripts:** `import` (port), `daily`/`weekly`/`process` (port as tasks), `sitemap` (dynamic routes), `analyze`/`cloudflare` (→ JBP §8), `google`/`bing`/`seo`/`reindex` (decide: the manual ones the owner still runs, e.g. `reindex bing`; the rest dropped), `migrate-data` (one-off, replaced).
- **Shell history on the host** (read-only, only if the owner allows SSH) to see which of these are still run by hand.

## 4. Open items (owner)

- **Brand (owner, 2026-12-04): keep the current brand;** create the missing pieces from it (square/maskable icons, `og.jpg`, dark logo if needed).
- **D1 (owner, 2026-12-04): US**, the board targets the US and Canada: no EU jurisdiction (`--location wnam`-style hint only), R2 `telecommut-files` likewise not EU.
- **Mail (owner, 2026-12-04): move to the Cloudflare mailer** (as JobLocator `mail.ts`); Mailgun goes.
- **Logins (owner, 2026-12-04): switched to magic link + Google** like the other boards; passwords are dropped. Needs the Google Cloud OAuth client for telecommut.com (redirect `https://telecommut.com/auth/google-callback`) → `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`.
- **Resumes:** all pages need a verified login today (matches the platform rule); keep as is.
- **Parser user** `telecommut` (owner is creating it) on `usa` and `canada`; root `.env` with the `CF_*` tokens (copy from JobLocator, account-wide) and `INTERNAL_API_TOKEN`, `INDEXNOW_KEY`.
- **GitHub (owner, 2026-12-04):** repo renamed to `iliagerash/Telecommut`, folder moved to `~/Work/Telecommut`; run `git remote set-url origin git@github.com:iliagerash/Telecommut.git`.
