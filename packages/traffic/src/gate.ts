/**
 * The gate (JBP §7.1; BOT_TRAFFIC_PLAN §3): for one page request, whether the page may load Google Analytics and the
 * ads, with the reason, decided in the Worker. One answer for both: a refusal means the Worker drops the page's guard
 * (no GA, no ads) and strips the ad markup (rewrite.ts). What it allows, the guard still checks in the browser
 * (Base.astro): the browser must not contradict its request, and both scripts load only after the visitor's first
 * real input. So ads never go where GA does not.
 *
 * Three checks (BOT_TRAFFIC_PLAN §3 item 2); the first that refuses wins:
 *   1. the network: the ASN groups (cloud and hosting, Meta, Indeed; classify.ts);
 *   2. a referer on this very host without the visit cookie: a browser that followed a link here got the cookie with
 *      the page it came from; scripted browsers send the board's own address and keep no cookies (a visitor back after
 *      the cookie's 30 minutes loses one page view; sibling boards are other hosts, so they don't count);
 *   3. over the per-IP page-rate cap.
 * Everything else is the guard's: crawlers and scripts make no input. Gone on 2026-12-15: the landing rule and its
 * visit state, google-foreign, the organisation-name pattern, the user-agent rules, the browser-version rule, the
 * target countries, the board and /admin rules, and the ads for Google's and Bing's crawlers.
 */
import { asnGroup, ASN_GROUPS } from './classify.ts';

export interface GateRequest {
  /** The Referer header ('' when absent). */
  referer: string;
  asn: number | null;
  /** This board's host, for the own-host referer. */
  host: string;
  /** The request carried a valid visit cookie (visit.ts). */
  visit: boolean;
  /** The per-IP rate cap was exceeded (Rate Limiting binding). */
  rateExceeded: boolean;
}

/** A rule saved in /admin (traffic_rules). The gate no longer reads them (2026-12-15); the admin still lists them until §6. */
export interface TrafficRule {
  kind: 'ip' | 'cidr' | 'asn' | 'ua';
  value: string;
  action: 'no-ads' | 'allow-no-ads' | 'good';
}

export interface GateDecision {
  /** The page may load GA and the ads: the guard stays, tagged for the page's checks, and so does the ad markup. */
  ok: boolean;
  /** Short machine-readable reason, logged with the request (JBP §7.1: every decision is logged). */
  reason: string;
}

function refererHost(referer: string): string {
  if (!referer) return '';
  try {
    return new URL(referer).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function decide(r: GateRequest): GateDecision {
  const group = asnGroup(r.asn);
  if (group) return { ok: false, reason: `asn-group:${group}` };
  if (!r.visit && r.referer && refererHost(r.referer) === r.host.toLowerCase().replace(/^www\./, '')) return { ok: false, reason: 'self-referer' };
  if (r.rateExceeded) return { ok: false, reason: 'rate' };
  return { ok: true, reason: 'ok' };
}

/** The ASN groups, for the admin (read-only). */
export const DEFAULT_GROUPS = ASN_GROUPS;
