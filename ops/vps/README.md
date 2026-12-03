# Scripts host: imports on cron

The host (london or the Mac) only runs `ops/import.mjs` (drip, expiry, duplicates, logos). It reads the parser's MariaDB
over TLS and posts to the Worker's internal API (`/internal/import`, `/internal/logos`, `/internal/maintenance`).

1. `git clone git@github.com:iliagerash/Telecommut.git ~/Telecommut && cd ~/Telecommut`, `corepack enable --install-directory ~/.local/bin`,
   `pnpm install --frozen-lockfile --filter . --prod` (root dependencies only: mysql2, dotenv).
2. Copy the root `.env` from the Mac (`scp .env webadmin@HOST:Telecommut/.env`, `chmod 600`). Set `IMPORT_ENABLED=true` only at launch.
3. Parser: the `telecommut` user (REQUIRE SSL) on `usa` and `canada`; allow the host's IP. The CA certificate is `ops/ca.pem`.
4. Add `ops/vps/crontab` to the crontab. Run scripts as `node ops/<script>.mjs` (not through `pnpm run`, which warns about the workspace).
5. Check: `node ops/import.mjs --dry-run` prints the candidates without writing; logs are in `~/logs/telecommut/`.
