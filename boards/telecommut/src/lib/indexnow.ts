/**
 * IndexNow (Bing, Yandex and others). The key is the Worker secret INDEXNOW_KEY; the
 * board serves it at /indexnow-key.txt (pages/indexnow-key.txt.ts). No Google Indexing API.
 */
import { readEnv } from "@/lib/env";

export async function submitIndexNow(urls: string[], baseUrl: string): Promise<void> {
  const key = readEnv("INDEXNOW_KEY");
  if (!key || urls.length === 0) return;
  const host = new URL(baseUrl).host;
  if (/^localhost(:|$)/.test(host)) return;

  for (let i = 0; i < urls.length; i += 10000) {
    const response = await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host, key, keyLocation: `${new URL(baseUrl).origin}/indexnow-key.txt`, urlList: urls.slice(i, i + 10000) }),
    });
    if (!response.ok && response.status !== 202) {
      throw new Error(`IndexNow failed (${response.status})`);
    }
  }
}
