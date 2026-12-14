/**
 * Worker entry (JBP §4.4 "Option 2"). The Worker runs on every request; Cloudflare's own Worker
 * cache in front of it is off (wrangler.jsonc `cache.enabled: false`), so cache hits are seen,
 * classified and logged too.
 *
 *   1. classify the request (crawler, verified bot, network);
 *   2. public pages: the Cache API, or render with Astro and store (lib/edge/cache.ts);
 *   3. crawlers' If-Modified-Since on pages → 304;
 *   4. pages with ad slots: the ad gate, and HTMLRewriter strips the slots when refused;
 *   5. the visit cookie for the gate's landing rule, set after the cache read;
 *   6. one Analytics Engine row per request (packages/traffic/src/record.ts).
 * `scheduled` runs the crawler and firewall rollups every 6 hours. Copied from the other boards'
 * `packages/core/src/worker.ts`, reduced to one host.
 */
import { handle } from "@astrojs/cloudflare/handler";
import { browserTag, crawlerName, ipPrefix } from "@telecommut/traffic/classify.ts";
import { analyticsBlock, decideAds, landingState, type VisitState } from "@telecommut/traffic/gate.ts";
import { toDataPoint } from "@telecommut/traffic/record.ts";
import { ADS_HEADER, stripAds, tagAnalytics } from "@telecommut/traffic/rewrite.ts";
import { fetchChromeStable, runRollups } from "@telecommut/traffic/rollup.ts";
import { readVisit, visitCookie } from "@telecommut/traffic/visit.ts";

import { sessionCookieName } from "@/auth";
import { expireWafEntries } from "@/lib/admin/waf";
import { consumeCvParses, type CvParseMessage } from "@/lib/cv/service";
import { refreshSeo } from "@/lib/seo/refresh";
import { cacheMeta, lookup, normalizedUrl, refreshInBackground, store, toClient, type CacheState } from "@/lib/edge/cache";
import { boardRules, gateConfig } from "@/lib/edge/traffic";
import { BOARD, DOMAIN } from "@/lib/site";

interface Bindings {
  DB: D1Database;
  TRAFFIC?: AnalyticsEngineDataset;
  /** Rate Limiting binding: page requests per IP per minute, for the ad gate (JBP §7.1). */
  PAGE_RATE?: RateLimit;
  INTERNAL_API_TOKEN?: string;
  BROWSER_MAX_CHROME?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CF_ANALYTICS_TOKEN?: string;
}

/** Never looked up in or stored to the page cache. */
const BYPASS_PREFIX = ["/admin", "/auth/", "/app/", "/api/", "/internal/", "/resumes", "/errors/"];
/** Not logged: static assets and the runner's calls. */
const NO_LOG = /^\/(?:_astro|internal|images)\/|^\/favicon/;

const bypass = (path: string) => BYPASS_PREFIX.some((x) => path === x.replace(/\/$/, "") || path.startsWith(x));

/** Page type for the request record. */
function pageType(path: string, status: number): string {
  if (path === "/") return "home";
  const fixed: Record<string, string> = { "/sitemap.xml": "sitemap", "/robots.txt": "robots", "/ads.txt": "ads-txt", "/contact": "contact", "/help": "help", "/b": "apply" };
  if (fixed[path]) return fixed[path];
  const [first, second] = path.split("/").filter(Boolean);
  if (first === "api" && second === "autocomplete") return "suggest";
  if (first === "admin" || first === "auth" || first === "internal" || first === "api") return first;
  if (first === "app") return "account";
  if (first === "resumes") return "resumes";
  if (first === "jobs") return second ? (status === 410 ? "expired" : "job") : "listing";
  if (first === "categories" || first === "category") return "listing";
  if (first === "privacy-policy" || first === "terms-and-conditions") return "legal";
  return "other";
}

async function fetchHandler(request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> {
  const env = workerEnv as unknown as Bindings;
  const started = Date.now();
  const url = new URL(request.url);
  const method = request.method;
  const cf = (request.cf ?? {}) as { asn?: number; asOrganization?: string; country?: string; verifiedBotCategory?: string; timezone?: string };
  const ua = request.headers.get("user-agent") ?? "";
  const ip = request.headers.get("cf-connecting-ip") ?? "";

  const cookies = request.headers.get("cookie") ?? "";
  const crawler = crawlerName(ua, cf.verifiedBotCategory ?? "");

  // 2. The page cache. Visitors with a session bypass it (their pages render fresh). Not under
  // `astro dev` or on the test Worker (<name>.<account>.workers.dev): a zone tag purge can't reach those copies.
  let response: Response;
  let state: CacheState = "bypass";
  const cacheable =
    !import.meta.env.DEV &&
    !url.hostname.endsWith(".workers.dev") &&
    (method === "GET" || method === "HEAD") &&
    !cookies.includes(`${sessionCookieName()}=`) &&
    !bypass(url.pathname);
  if (cacheable) {
    const key = new Request(normalizedUrl(url).toString(), { method: "GET" });
    // Rendered as GET under the normalized URL (no tracking parameters), so the copy fits every visitor.
    const render = () => handle(new Request(key.url, { method: "GET", headers: request.headers }), workerEnv, ctx);
    const hit = await lookup(key).catch((err) => {
      console.error("cache lookup failed", err);
      return null;
    });
    if (hit) {
      response = hit.response;
      state = hit.state;
      if (hit.state === "stale") refreshInBackground(key, render, BOARD, ctx);
    } else {
      response = await render();
      const meta = cacheMeta(response);
      if (meta) {
        state = "miss";
        const copy = response.clone();
        ctx.waitUntil(store(key, copy, meta, BOARD).catch((err) => console.error("cache store failed", err)));
      }
    }
  } else {
    response = await handle(request, workerEnv, ctx);
  }

  // 3. Search crawlers re-checking a page that hasn't changed.
  if (method === "GET" && (crawler === "Googlebot" || crawler === "Bingbot") && response.status === 200) {
    const since = Date.parse(request.headers.get("if-modified-since") ?? "");
    const modified = Date.parse(response.headers.get("last-modified") ?? "");
    if (Number.isFinite(since) && Number.isFinite(modified) && modified <= since) {
      response = new Response(null, { status: 304, headers: { "last-modified": response.headers.get("last-modified")!, "x-cache": state } });
    }
  }

  // 4–5. The ad gate and the visit cookie (HTML pages, not /admin).
  let ads = "";
  let adReason = "";
  let setCookie: string | null = null;
  const html = method === "GET" && (response.headers.get("content-type") ?? "").includes("text/html") && !url.pathname.startsWith("/admin");
  if (html) {
    const secret = env.INTERNAL_API_TOKEN || "dev-local-token";
    const visit = await readVisit(cookies, secret);
    const referer = request.headers.get("referer") ?? "";
    const utmSource = (url.searchParams.get("utm_source") ?? "").slice(0, 40);
    let next: VisitState = visit ?? landingState({ referer, utmSource, host: url.host }, gateConfig([], null).internalHosts);
    if (response.headers.get(ADS_HEADER) === "1") {
      try {
        const { rules, chromeStable } = await boardRules(env.DB);
        const rateExceeded = env.PAGE_RATE && ip ? !(await env.PAGE_RATE.limit({ key: ip })).success : false;
        const d = decideAds(
          { ua, referer, utmSource, ip, asn: cf.asn ?? null, asOrg: cf.asOrganization ?? "", country: cf.country ?? "", verifiedBotCategory: cf.verifiedBotCategory ?? "", host: url.host, visit, rateExceeded },
          gateConfig(rules, chromeStable, env.BROWSER_MAX_CHROME),
        );
        ads = d.ads ? "ads" : "none";
        adReason = d.reason;
        next = d.visit;
        if (!d.ads) response = stripAds(response);
      } catch (err) {
        // Failure means no ads.
        console.error("ad gate failed", err);
        ads = "none";
        adReason = "error";
        response = stripAds(response);
      }
    }
    // Analytics: no GA loader for requests no real visitor makes; the others get the request's User-Agent and time zone
    // to check in the page.
    // Every HTML page, error pages (404, 410) included: they carry the same layout and loader.
    if (response.body) {
      response = tagAnalytics(response, Boolean(analyticsBlock({ referer, host: url.host, visit, asn: cf.asn ?? null, asOrg: cf.asOrganization ?? "" })), ua, cf.timezone ?? "");
    }
    if (!crawler) setCookie = await visitCookie(next, secret);
  }

  let out = toClient(response, state);
  // The test Worker (<name>.<account>.workers.dev) must never be indexed.
  if (url.hostname.endsWith(".workers.dev")) out.headers.set("x-robots-tag", "noindex, nofollow");
  if (setCookie) out.headers.append("set-cookie", setCookie);
  if (method === "HEAD") out = new Response(null, out);

  // 6. One row per request.
  if (env.TRAFFIC && !NO_LOG.test(url.pathname)) {
    const referer = request.headers.get("referer") ?? "";
    const refererHost = (() => {
      try {
        return referer ? new URL(referer).hostname.replace(/^www\./, "") : "";
      } catch {
        return "?";
      }
    })();
    try {
      env.TRAFFIC.writeDataPoint(
        toDataPoint({
          board: BOARD, ip, prefix: ipPrefix(ip), asn: cf.asn ?? null, asOrg: cf.asOrganization ?? "", country: cf.country ?? "", ua,
          path: url.pathname, pageType: pageType(url.pathname, out.status), refererHost, hasReferer: Boolean(referer),
          utmSource: (url.searchParams.get("utm_source") ?? "").toLowerCase().slice(0, 40), verifiedBotCategory: cf.verifiedBotCategory ?? "", crawler,
          ads, adReason, cache: state, method, host: url.host, browser: browserTag(ua), status: out.status, ms: Date.now() - started,
        }),
      );
    } catch (err) {
      console.error("traffic row failed", err);
    }
  }
  return out;
}

async function scheduled(env: Bindings): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const now = `${new Date().toISOString().slice(0, 19)}Z`;
  const chrome = await fetchChromeStable().catch(() => null);
  if (chrome) {
    await env.DB.prepare(
      "INSERT INTO traffic_state (key, value, updated_at) VALUES ('chrome_stable', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    ).bind(String(chrome), now).run();
    out.chrome_stable = chrome;
  }
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CF_ANALYTICS_TOKEN) {
    out.rollups = await runRollups(env.DB, { accountId: env.CLOUDFLARE_ACCOUNT_ID, token: env.CF_ANALYTICS_TOKEN }, BOARD, DOMAIN, { pageCrawls: true });
  } else out.rollups = "skipped: CLOUDFLARE_ACCOUNT_ID or CF_ANALYTICS_TOKEN missing";
  out.waf = await expireWafEntries().catch((err) => ({ error: String(err) }));
  return out;
}

/** The nightly trigger in wrangler.jsonc: the SEO check only. */
const SEO_CRON = "29 2 * * *";

/** www.<domain> → the apex, before anything else. */
function fetchWithHost(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname.startsWith("www.")) return Response.redirect(`https://${url.hostname.slice(4)}${url.pathname}${url.search}`, 301);
  return fetchHandler(request, env, ctx);
}

export default {
  fetch: (request, env, ctx) => fetchWithHost(request, env, ctx),
  async queue(batch, env) {
    await consumeCvParses(batch as MessageBatch<CvParseMessage>, env as unknown as { AI: Ai });
  },
  async scheduled(controller, env, ctx) {
    const job = controller.cron === SEO_CRON ? refreshSeo().then((seo) => ({ seo })) : scheduled(env as unknown as Bindings);
    ctx.waitUntil(
      job.then(
        (r) => console.log(JSON.stringify({ scheduled: r })),
        (err) => console.error("scheduled run failed", err),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
