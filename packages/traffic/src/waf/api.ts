/**
 * Cloudflare API calls of the WAF tooling (JBP §8.3): the zone's custom rules
 * (Rulesets API, phase http_request_firewall_custom; token: Zone WAF Edit) and
 * the account's IP list $cloud_bots (Lists API; token: Account Filter Lists
 * Edit). Plain fetch, usable from a Worker and from Node (ops scripts).
 */

const API = 'https://api.cloudflare.com/client/v4';

export interface CfRule {
  id: string;
  version?: string;
  action: string;
  expression: string;
  description?: string;
  enabled?: boolean;
  last_updated?: string;
  action_parameters?: unknown;
  logging?: unknown;
  ref?: string;
}

export interface CfRuleset {
  id: string;
  name?: string;
  version?: string;
  rules: CfRule[];
}

export interface ListItem {
  id: string;
  ip?: string;
  comment?: string;
  created_on?: string;
}

async function call<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as { success?: boolean; result?: T; errors?: { message: string; code?: number }[]; result_info?: { cursors?: { after?: string } } };
  if (!res.ok || json.success === false) {
    const msg = json.errors?.map((e) => `${e.code ?? ''} ${e.message}`.trim()).join('; ') || `HTTP ${res.status}`;
    throw new Error(`${method} ${path}: ${msg}`);
  }
  return json.result as T;
}

/** The zone's custom-rules entrypoint, or null when the zone has no custom rules yet. */
export async function customRules(token: string, zoneId: string): Promise<CfRuleset | null> {
  try {
    const rs = await call<CfRuleset>(token, 'GET', `/zones/${zoneId}/rulesets/phases/http_request_firewall_custom/entrypoint`);
    return { ...rs, rules: rs.rules ?? [] };
  } catch (err) {
    if (/404|not found|could not find/i.test(String(err))) return null;
    throw err;
  }
}

/**
 * Updates one rule's expression; everything else about the rule is sent back
 * as it was. Only this rule changes (never the whole ruleset).
 */
export async function patchRuleExpression(token: string, zoneId: string, rulesetId: string, rule: CfRule, expression: string): Promise<CfRuleset> {
  const body: Record<string, unknown> = { action: rule.action, expression, description: rule.description ?? '', enabled: rule.enabled ?? true };
  if (rule.action_parameters !== undefined) body.action_parameters = rule.action_parameters;
  if (rule.logging !== undefined) body.logging = rule.logging;
  if (rule.ref !== undefined) body.ref = rule.ref;
  return call<CfRuleset>(token, 'PATCH', `/zones/${zoneId}/rulesets/${rulesetId}/rules/${rule.id}`, body);
}

export async function findList(token: string, accountId: string, name: string): Promise<{ id: string; name: string; num_items: number; kind: string } | null> {
  const lists = await call<{ id: string; name: string; num_items: number; kind: string }[]>(token, 'GET', `/accounts/${accountId}/rules/lists`);
  return lists.find((l) => l.name === name) ?? null;
}

/** Every item of a list (cursor pages of 500). */
export async function listItems(token: string, accountId: string, listId: string, onPage?: (n: number) => void): Promise<ListItem[]> {
  const out: ListItem[] = [];
  let cursor = '';
  for (;;) {
    const res = await fetch(`${API}/accounts/${accountId}/rules/lists/${listId}/items?per_page=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const json = (await res.json()) as { success?: boolean; result?: ListItem[]; result_info?: { cursors?: { after?: string } }; errors?: { message: string }[] };
    if (!res.ok || json.success === false) throw new Error(`list items: ${json.errors?.[0]?.message ?? res.status}`);
    out.push(...(json.result ?? []));
    onPage?.(out.length);
    cursor = json.result_info?.cursors?.after ?? '';
    if (!cursor) break;
  }
  return out;
}

/** The list items matching a search (an IP or CIDR): about 0.6 s, against about 5 s to read a list of 2,000. */
export async function searchListItems(token: string, accountId: string, listId: string, query: string): Promise<ListItem[]> {
  const res = await fetch(`${API}/accounts/${accountId}/rules/lists/${listId}/items?per_page=50&search=${encodeURIComponent(query)}`, { headers: { authorization: `Bearer ${token}` } });
  const json = (await res.json()) as { success?: boolean; result?: ListItem[]; errors?: { message: string }[] };
  if (!res.ok || json.success === false) throw new Error(`list search: ${json.errors?.[0]?.message ?? res.status}`);
  return json.result ?? [];
}

/** Adds items (an async bulk operation); returns the operation id. */
export async function addListItems(token: string, accountId: string, listId: string, items: { ip: string; comment?: string }[]): Promise<string> {
  const r = await call<{ operation_id: string }>(token, 'POST', `/accounts/${accountId}/rules/lists/${listId}/items`, items);
  return r.operation_id;
}

export async function deleteListItems(token: string, accountId: string, listId: string, ids: string[]): Promise<string> {
  const r = await call<{ operation_id: string }>(token, 'DELETE', `/accounts/${accountId}/rules/lists/${listId}/items`, { items: ids.map((id) => ({ id })) });
  return r.operation_id;
}

/** Replaces all items of a list in one operation (the comment backfill). */
export async function replaceListItems(token: string, accountId: string, listId: string, items: { ip: string; comment?: string }[]): Promise<string> {
  const r = await call<{ operation_id: string }>(token, 'PUT', `/accounts/${accountId}/rules/lists/${listId}/items`, items);
  return r.operation_id;
}

/** Waits for a bulk list operation (pending → running → completed | failed). */
export async function waitForOperation(token: string, accountId: string, operationId: string, timeoutMs = 60_000): Promise<'completed' | 'failed' | 'timeout'> {
  const until = Date.now() + timeoutMs;
  let delay = 300;
  while (Date.now() < until) {
    const r = await call<{ status: string; error?: string }>(token, 'GET', `/accounts/${accountId}/rules/lists/bulk_operations/${operationId}`);
    if (r.status === 'completed') return 'completed';
    if (r.status === 'failed') return 'failed';
    await new Promise((res) => setTimeout(res, delay));
    delay = Math.min(1500, delay * 2);
  }
  return 'timeout';
}

/** Every zone the token can see (paged). */
export async function zones(token: string): Promise<{ id: string; name: string; account?: { id: string } }[]> {
  const out: { id: string; name: string; account?: { id: string } }[] = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`${API}/zones?per_page=50&page=${page}`, { headers: { authorization: `Bearer ${token}` } });
    const json = (await res.json()) as { result?: { id: string; name: string; account?: { id: string } }[]; result_info?: { total_pages?: number } };
    out.push(...(json.result ?? []));
    if (!json.result_info?.total_pages || page >= json.result_info.total_pages) break;
  }
  return out;
}
