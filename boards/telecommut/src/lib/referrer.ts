/**
 * Where a visit came from, as one class (JBP §9 own analytics; same function as the other boards').
 * Shared by the page-view and apply-click events so the funnel lines up.
 */
import { DOMAIN } from "@/lib/site";

export type ReferrerClass = "bing" | "google" | "ai" | "search" | "internal" | "direct" | "other";

const AI_HOSTS = ["chatgpt.com", "chat.openai.com", "claude.ai", "perplexity.ai", "copilot.microsoft.com", "gemini.google.com", "chat.mistral.ai", "you.com", "phind.com"];

export function referrerHost(referer: string | null): string {
  if (!referer) return "";
  try {
    return new URL(referer).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** `ownHost`: the host the request was made to; this site (and its www) is internal traffic. */
export function classifyReferrer(referer: string | null, ownHost: string): ReferrerClass {
  if (!referer) return "direct";
  const host = referrerHost(referer);
  if (!host) return "other";
  if (host === ownHost.replace(/^www\./, "") || host === DOMAIN || host.endsWith(`.${DOMAIN}`)) return "internal";
  if (AI_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return "ai";
  if (host === "bing.com" || host.endsWith(".bing.com")) return "bing";
  // Google has its own class; gemini.google.com was caught above as "ai".
  if (/(^|\.)google\.[a-z.]+$/.test(host)) return "google";
  if (/(^|\.)(duckduckgo|yahoo|yandex|ecosia|brave|seznam|qwant|startpage)\./.test(host)) return "search";
  return "other";
}

/** User agents of crawlers, monitors and scripts (page views and apply clicks leave them out). */
export const BOT_UA = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|headless|lighthouse|pingdom|uptime|python-requests|curl|wget|httpclient|java\/|go-http-client|scrapy|axios|node-fetch|okhttp|libwww|semrush|ahrefs|mj12|dotbot|petalbot|bytespider|gptbot|ccbot|claudebot|perplexity|amazonbot|applebot|yandex|baidu/i;
