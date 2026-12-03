# telecommut.com

Astro application for Telecommut, with MySQL + Drizzle ORM and a set of Node `.mjs` maintenance scripts.

## Stack

- Astro 6, server-rendered, no client framework (small inline scripts only)
- Node adapter (`@astrojs/node`)
- Tailwind CSS
- MySQL + Drizzle ORM
- Better Auth
- Vitest + ESLint + Astro check

## Layout

- `boards/telecommut/` the Astro app (`src/`, `public/`, `tests/`, `wrangler.jsonc`)
- `packages/db/migrations/` D1 migrations, generated from `src/db/schema.ts` (`pnpm db:generate`)
- `ops/legacy/` the old Node/MariaDB scripts (import, sitemap, daily...), kept as the reference for the new ops scripts (Stage 3); not runnable
- `DEV_PLAN.md` the migration plan and its state

## Commands

```bash
pnpm install
cd boards/telecommut
cp ../../.env.example .dev.vars        # then edit
pnpm exec wrangler d1 migrations apply telecommut --local
pnpm dev                               # astro dev on workerd, local D1 and R2
pnpm check                             # astro check + eslint (+ tests from the root: pnpm test)
```

The pre-Cloudflare Node version lives on the `node-final` branch.
