# Scripts host: imports on cron

The host (rekrut or the Mac) only runs `ops/import.mjs` (drip, expiry, duplicates, logos). It reads the parser's export API
(`EXPORT_API_URL`, TLS with `ops/ca.pem`) and posts to the Worker's internal API (`/internal/import`, `/internal/logos`, `/internal/maintenance`).

1. `git clone git@github.com:iliagerash/Telecommut.git ~/Telecommut && cd ~/Telecommut`, `corepack enable --install-directory ~/.local/bin`,
   `pnpm install --frozen-lockfile --filter . --prod` (root dependencies only).
2. Copy the root `.env` from the Mac (`scp .env webadmin@HOST:Telecommut/.env`, `chmod 600`). Set `IMPORT_ENABLED=true` only at launch.
3. Parser: the export API admits the host's IP (rekrut is allowed in its nginx); the token is the parser's `EXPORT_API_TOKEN`.
4. Add `ops/vps/crontab` to the crontab. Run scripts as `node ops/<script>.mjs` (not through `pnpm run`, which warns about the workspace).
5. Check: `node ops/import.mjs --dry-run` prints the candidates without writing; logs are in `~/logs/telecommut/`.
