/**
 * Settings and bindings. On Cloudflare the Worker's `env` holds the plain vars
 * (wrangler.jsonc, `--var`) and the secrets; in `astro dev` they come from
 * `.dev.vars`. `import.meta.env` is the fallback for build-time values and tests.
 */
import { env } from "cloudflare:workers";

type Bindings = Record<string, unknown>;

export function bindings(): Cloudflare.Env {
  return env as Cloudflare.Env;
}

export function readEnv(name: string): string | undefined {
  const raw = (env as unknown as Bindings)[name] ?? (import.meta.env as Bindings)[name];
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (value === "" || value.toLowerCase() === "undefined" || value.toLowerCase() === "null") return undefined;
  return value;
}

export function requiredEnv(name: string): string {
  const value = readEnv(name);
  if (!value) throw new Error(`Missing required setting: ${name}`);
  return value;
}

export function readBool(name: string, fallback = false): boolean {
  const value = readEnv(name);
  return value === undefined ? fallback : ["1", "true", "yes", "on"].includes(value.toLowerCase());
}
