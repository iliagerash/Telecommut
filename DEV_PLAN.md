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

### Stage 2: platform pieces from JobLocator

- [ ] **Worker entry and page cache (Option 2, JBP §4.4):** `worker.ts`, `lib/edge/*` from JobLocator: `caches.default`, cache key without query string, tag purge by `CF_PURGE_TOKEN`, 304 for crawlers by `If-Modified-Since`, HTMLRewriter strips AdSense when the gate says no, one Analytics Engine row per page request (datasets `telecommut_pageviews`, `telecommut_apply_clicks`, `telecommut_traffic`). Logged-in, `/app`, `/admin`, `/auth`, `/api`, `/resumes` never cached; resume pages `noindex`, no ads.
- [ ] **Ad gate and traffic:** `packages/traffic` copied as a folder; the current middleware rules become the board's groups config in `site.ts` (JBP §7.2). Replaces `scripts/analyze.mjs`, `scripts/cloudflare.mjs`, the `cloudflare_events`/`direct_traffic` tables and the admin traffic pages (`logs*.ts`) (JBP §8). `analyze` stops writing the parser's `analyze.crawler`: check who reads that table before dropping it.
- [ ] **`/admin`** per JBP §4.5: the existing pages (jobs, resumes, users, seo, traffic) keep their role-based access (`role = admin`), plus `ADMIN_EMAILS` if the owner wants it identical to the other boards; long sliding session, `no-store`, `noindex`, no ads.
- [ ] **SEO and indexing (JBP §10):** sitemap index from dynamic routes (replaces `scripts/sitemap.mjs` and the generated `public/*.xml`), IndexNow from the Worker/runner (`indexnow-key.txt`); **no Google Indexing API, no Bing API** (`google.mjs`, `bing.mjs`, `seo.mjs`, `reindex.mjs` become the Worker's nightly SEO check or are dropped; decide per script in the command sweep, §3). `job_removals` → 410 pages.
- [ ] **Images:** `/images/candidates/*`, `/images/employers/*` read from R2 (same URLs); upload endpoints write to R2 (resize in the Worker as in JobLocator, WebP; today `services/profile/images.ts` writes to disk).
- [ ] **Cron:** `daily.mjs` (expire → `job_removals`), `weekly.mjs` (orphan logos), `process.mjs` (duplicates) become runner tasks or Worker `scheduled` handlers; the importer runs on the scripts host (below).

### Stage 3: importer and the Laravel-free migration

- [ ] **Importer:** `scripts/import.mjs` → `ops/import.mjs` on the runner pattern (parser `usa` + `canada`, `AGG_*` env, drip every 30 min, backfill mode, category mapping kept as is, logos downloaded to R2, IndexNow of new URLs, write-back of the exported marker, tag purge). Keep the custom parts (`CATEGORY_MAP`, `POSITION_MAP`, contract normalization, per-country currency, `AGG_IMAGE_URL`); take JobLocator's `ops/lib/*` for the D1 HTTP calls, batching and progress. Crontab offsets for this board: choose after JobDE/UJob/JobLocator (taken: :03/:33, :07/:37, :18/:48 → e.g. `:12/:42`).
- [ ] **`ops/migrate-mysql.mjs`** (MariaDB → D1, replaces `migrate-data.mjs` for this purpose): jobs with ids, categories, countries, contracts, `job_logos`, `job_removals`, `auth_users` (**ids kept**; `onboarded_at` set to the migration time so nobody lands on the welcome page; no accounts or password hashes), resumes, then photos and logos to R2. Skip `auth_sessions` and `auth_accounts` (everyone signs in again, by email link), `auth_verifications`, `cloudflare_events`, `direct_traffic`, empty tables. Progress, dry run, row-count report; test on a local D1 first (as for JobDE).
- [ ] **Counts to compare** with MariaDB, and the R2 file counts (12.6k + 1.6k).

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
