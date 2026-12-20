# Telecommut: from the old host to Cloudflare (runbook)

**Status 2026-12-04: steps 0 to 4 are done and the site is live on Cloudflare; see DEV_PLAN.md (Stage 4) for what is left (Search Console, user notice, AdSense check, old host).**

The owner runs these steps; the numbered checks say what must be true before going on. Commands are from the repo root (`~/Work/Telecommut`).
Shell: `export PATH="$HOME/Library/pnpm/bin:$HOME/.nvm/versions/node/v26.14.0/bin:/opt/homebrew/bin:$PATH"`.

## 0. Before step 1

- [x] Root `.env` filled (parser user `telecommut`, keys, `ADMIN_EMAILS`, `CF_*` tokens). Check with `node ops/secrets-put.mjs --dry-run` (every secret says "would be set").
- [ ] **Google OAuth client** for telecommut.com (redirect URI `https://telecommut.com/auth/google-callback`; the test Worker needs its own `https://telecommut.<account>.workers.dev/auth/google-callback` added) → `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- [x] **Email** (owner, 2026-12-04): sending and receiving are on Cloudflare; `no-reply@telecommut.com` sends the sign-in links, `support@telecommut.com` receives the contact form (no `info@`).
- [x] **Created 2026-12-04:** R2 bucket `telecommut-files`, queue `cv-parse-telecommut`, D1 `telecommut` (WNAM, schema applied). Still yours: an R2 API token (Object Read & Write on that bucket) → `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (only for the image copy with `rclone`).
- [x] **Access to the old database:** SSH to the old host works (key login): `--ssh webadmin@178.156.183.172 --app-dir Telecommut/telecommut.com` (the folder is relative to the home directory; no `~`).
- [ ] A copy of the old images: `rsync -a webadmin@178.156.183.172:Telecommut/telecommut.com/public/images/ ~/telecommut-images/` (candidates ≈ 272 MB, employers ≈ 26 MB), and `brew install rclone`.

## 1. Resources and the first deploy (test Worker)

```sh
node ops/db-migrate.mjs --remote                       # schema + traffic tables into D1 `telecommut`
node ops/run.mjs deploy --test --url https://telecommut.iliagerash.workers.dev   # builds, deploys to telecommut.<account>.workers.dev only (no routes yet); ads off, noindex
node ops/secrets-put.mjs                               # secrets from .env (runbook of `--dry-run` first)
```
Check: the test Worker's home page loads (empty lists, no jobs yet); `/internal/*` answers 401 without the token; `/indexnow-key.txt` shows the key.

## 2. Test migration (local D1 first)

_Done. `ops/migrate-mysql.mjs` was retired 2026-12-20, the migration being done; the commands below are the record._

```sh
node ops/migrate-mysql.mjs --ssh webadmin@178.156.183.172 --app-dir Telecommut/telecommut.com   # local D1, all phases except files (done 2026-12-04: 5 minutes, counts match)
cd boards/telecommut && pnpm dev                                                                  # look at / , /jobs, a job, a category, /resumes (signed in)
```
Check: the report table says `yes` for every table (users: duplicates and deleted accounts are left out on purpose, the report shows them); a migrated job page shows its text; an old `/jobs/<id>` of a removed job answers 410.
Then the same with `--remote` (it writes the production D1, which nothing serves yet):
```sh
node ops/migrate-mysql.mjs --ssh … --app-dir … --remote
node ops/migrate-mysql.mjs --phases files --images ~/telecommut-images --rclone --remote
```
Check on the test Worker: a few `/images/candidates/…` and `/images/employers/…` URLs from the old site load; sign in by email link with an old address (the link arrives; the account has its old jobs or resumes).

## 3. Importer dry run

```sh
node ops/import.mjs --dry-run                 # candidates from the parser (none yet: the old host still imports them)
node ops/import.mjs --mode expire --remote    # moves expired jobs to job_removals (410 pages)
```
The old host marks parser rows as exported; the new importer only sees rows after the old cron stops (step 4).

## 4. Cutover (a quiet hour)

1. Old host: stop the import cron (`node scripts/import.mjs`) and `daily`/`weekly`/`sitemap`/`analyze` entries. Nothing writes to the old database but users.
2. **Delta migration:** `node ops/migrate-mysql.mjs --ssh … --app-dir … --remote --since '<the time of the test migration>'` (jobs, users, resumes changed since; the report shows `delta run`). Photos changed since: `--phases files … --rclone` again (existing files are skipped).
3. DNS: delete the old A/AAAA/CNAME records of `telecommut.com` and `www` (the Worker's custom domains replace them). `node ops/run.mjs deploy` (the routes are in `wrangler.jsonc`). Check `https://telecommut.com/` and `www` (301 to the apex).
4. `SHOW_ADS=true` in `.env`, deploy again; check an ad page opened from a Google search result (ad slots appear) and directly (they do not).
5. `node ops/purge.mjs`; `/sitemap.xml` (the only sitemap) submitted in Search Console and Bing Webmaster Tools; IndexNow: `IMPORT_ENABLED=true`, then the first drip pings the new URLs.
6. Scripts host: install `ops/vps/crontab` (see `ops/vps/README.md`) and set `IMPORT_ENABLED=true` in its `.env`.
7. Tell the users: passwords are gone, "Sign in" with the email link or Google (a banner or mail).

## 5. After

- Watch 48 hours: `wrangler tail`, Search Console coverage, `/admin` (Stage 2b brings the Traffic page).
- The old host `178.156.183.172` is freed only after the other boards on it have moved (JBP §17); stop and archive the telecommut pm2 app and nginx host, keep the database dump.
- Rollback before DNS: nothing changed for visitors. After: point DNS back to the old host (the old database is untouched except users who signed up after the delta).
