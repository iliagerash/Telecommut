/**
 * IndexNow pings from the ops scripts (PLAN.md §7). Not from the Worker:
 * Worker requests leave from Cloudflare IPs shared with many other sites, and
 * IndexNow answers those with 429 (seen 2026-11-23: every Worker ping 429,
 * the same ping from the Mac 200).
 */
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const BATCH = 10_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends `urls`. Skipped without a key, with SITE_NOINDEX, or for
 * local hosts. One retry after a pause on 429 and 5xx.
 * @returns {Promise<{sent: number, skipped?: string, error?: string}>}
 */
export async function pingIndexNow(vars, urls) {
  if (!urls?.length) return { sent: 0 };
  if (!vars.INDEXNOW_KEY) return { sent: 0, skipped: 'no INDEXNOW_KEY' };
  if (String(vars.SITE_NOINDEX).toLowerCase() === 'true') return { sent: 0, skipped: 'SITE_NOINDEX' };

  // One request per host:
  const byHost = new Map();
  for (const u of urls) {
    let url;
    try {
      url = new URL(u);
    } catch {
      continue;
    }
    if (url.hostname === 'localhost' || url.hostname.endsWith('.localhost')) continue;
    if (!byHost.has(url.host)) byHost.set(url.host, { origin: url.origin, list: [] });
    byHost.get(url.host).list.push(u);
  }
  if (!byHost.size) return { sent: 0, skipped: 'local site' };

  let sent = 0;
  for (const [host, { origin, list }] of byHost) {
    for (let i = 0; i < list.length; i += BATCH) {
      const urlList = list.slice(i, i + BATCH);
      const body = JSON.stringify({ host, key: vars.INDEXNOW_KEY, keyLocation: `${origin}/indexnow-key.txt`, urlList });
      let res;
      for (let attempt = 0; attempt < 2; attempt++) {
        res = await fetch(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body }).catch((err) => ({ ok: false, status: err.message }));
        if (res.ok || !(res.status === 429 || res.status >= 500)) break;
        await sleep(5000);
      }
      // 200 and 202 both mean accepted.
      if (!res.ok) return { sent, error: `IndexNow HTTP ${res.status} (${host})` };
      sent += urlList.length;
    }
  }
  return { sent };
}
