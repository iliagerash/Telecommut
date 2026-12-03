/** Workers Analytics Engine SQL API and Cloudflare GraphQL, for the analyzer and the rollups. */

export interface CfAccess {
  accountId: string;
  /** Account Analytics: Read (and Zone Analytics: Read for GraphQL). */
  token: string;
}

export const configured = (a: Partial<CfAccess>): a is CfAccess => Boolean(a.accountId && a.token);

export async function aeQuery<T = Record<string, string | number>>(a: CfAccess, sql: string): Promise<T[]> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${a.accountId}/analytics_engine/sql`, {
    method: 'POST',
    headers: { authorization: `Bearer ${a.token}` },
    body: sql,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Analytics Engine: HTTP ${res.status} ${text.slice(0, 300)}`);
  return (JSON.parse(text) as { data: T[] }).data ?? [];
}

export async function graphql<T>(token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length || !body.data) throw new Error(`GraphQL: ${body.errors?.[0]?.message ?? res.status}`);
  return body.data;
}

const zoneIds = new Map<string, string>();

/**
 * The zone id of a zone name. It never changes, so it is looked up from the API
 * once and kept: per isolate, and in `store` (a board database's traffic_state,
 * key `zone_id:<zone>`) when given.
 */
export async function zoneId(token: string, zoneName: string, store?: D1Database): Promise<string> {
  const hit = zoneIds.get(zoneName);
  if (hit) return hit;
  const key = `zone_id:${zoneName}`;
  const saved = store
    ? await store.prepare('SELECT value FROM traffic_state WHERE key = ?').bind(key).first<{ value: string }>().catch(() => null)
    : null;
  if (saved?.value) {
    zoneIds.set(zoneName, saved.value);
    return saved.value;
  }
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(zoneName)}`, { headers: { authorization: `Bearer ${token}` } });
  const body = (await res.json()) as { result?: { id: string }[] };
  const id = body.result?.[0]?.id;
  if (!id) throw new Error(`zone ${zoneName} not visible to the token (needs Zone: Read)`);
  zoneIds.set(zoneName, id);
  await store
    ?.prepare('INSERT INTO traffic_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind(key, id, `${new Date().toISOString().slice(0, 19)}Z`)
    .run()
    .catch(() => undefined);
  return id;
}

/** The registrable zone of a host: berlin.ujob.uk → ujob.uk (two labels; fine for these zones). */
export const zoneOf = (host: string) => host.split('.').slice(-2).join('.');
