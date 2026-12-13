/**
 * The ad gate (JBP §7.1, DEV_PLAN.md A5): ads or no ads for one page request,
 * with the reason, decided in the Worker. Nothing about the rules reaches the
 * browser: a refusal means the Worker strips the ad markup (rewrite.ts).
 *
 * Baseline: jobca's Laravel `DisableAds` middleware, then the JBP §7.1
 * additions. Order matters: the first rule that decides wins.
 *   1. a board ASN whitelist bypasses everything;
 *   2. AdSense's own bots get ads; Googlebot and bingbot only when Cloudflare verified them;
 *   3. job aggregators, board UA rules, the board's BOT_UA, other verified bots → no ads;
 *   4. ASN groups (cloud, meta, indeed, board rules), IP/CIDR rules, data-centre networks → no ads;
 *   5. over the per-IP rate cap, or a Chrome newer than the current stable → no ads;
 *   6. outside the board's ad target countries → no ads;
 *   7. a Google referer from abroad without utm_source → no ads (Laravel);
 *   8. the landing rule: a visit is ad-eligible only if it landed with an
 *      external referer or utm_source, and that holds for the visit (Laravel
 *      keeps it in the session; here a short-lived signed cookie, visit.ts).
 * Failure (an exception anywhere) means no ads: the caller catches and strips.
 */
import {
  asnGroup, ASN_GROUPS, BOT_UA, chromeMajor, ipInCidr, isDatacenter, matchAdBotUa, matchAggregator, matchUa, matchVerifiedAdBot,
} from './classify.ts';

export type VisitState = 'eligible' | 'ineligible';

export interface GateRequest {
  ua: string;
  /** The Referer header ('' when absent). */
  referer: string;
  /** utm_source of the URL ('' when absent). */
  utmSource: string;
  ip: string;
  asn: number | null;
  asOrg: string;
  /** request.cf.country of the visitor ('' unknown). */
  country: string;
  /** request.cf.verifiedBotCategory ('' when not a verified bot). */
  verifiedBotCategory: string;
  /** This board's host, for "internal referer". */
  host: string;
  /** The visit state from the cookie; null = no valid cookie, so this request is a landing. */
  visit: VisitState | null;
  /** The per-IP rate cap was exceeded (Rate Limiting binding). */
  rateExceeded: boolean;
}

/** A board rule from /admin (traffic_rules), already filtered to unexpired ones. */
export interface TrafficRule {
  kind: 'ip' | 'cidr' | 'asn' | 'ua';
  value: string;
  action: 'no-ads' | 'allow-no-ads' | 'good';
}

export interface GateConfig {
  /** The board's market (ISO, uppercase): Laravel's openjb.country_code. */
  boardCountry: string;
  /** Hosts that count as internal referers besides `host` (sibling boards in the zone). */
  internalHosts: string[];
  denyUserAgents: string[];
  denyAsns: number[];
  allowAsns: number[];
  /** Ads only for these visitor countries; empty = everywhere. */
  targetCountries: string[];
  /** The current stable Chrome major; null = the check is off. */
  chromeStable: number | null;
  rules: TrafficRule[];
}

export interface GateDecision {
  ads: boolean;
  /** Short machine-readable reason, logged with the request (JBP §7.1: every decision is logged). */
  reason: string;
  /** The visit state to keep in the cookie. */
  visit: VisitState;
}

function refererHost(referer: string): string {
  if (!referer) return '';
  try {
    return new URL(referer).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function isInternalReferer(referer: string, host: string, internalHosts: string[] = []): boolean {
  const h = refererHost(referer);
  if (!h) return false;
  const own = host.toLowerCase().replace(/^www\./, '');
  return h === own || internalHosts.some((x) => h === x || h.endsWith(`.${x}`));
}

/** The landing rule (Laravel ensureSessionFlag): external referer or utm_source, and not an internal referer. */
export function landingState(r: Pick<GateRequest, 'referer' | 'utmSource' | 'host'>, internalHosts: string[] = []): VisitState {
  const internal = isInternalReferer(r.referer, r.host, internalHosts);
  return (r.referer || r.utmSource) && !internal ? 'eligible' : 'ineligible';
}

/**
 * Requests that must not reach Google Analytics, whatever the page does later (the page's own checks, Base.astro, cover the
 * rest): a short reason, or null. Two signs no real visitor produces:
 *   - a cloud or hosting network (the same lists the ad gate uses);
 *   - a referer on this very host without the visit cookie: a browser that followed a link here got the cookie with the
 *     page it came from. Scripted browsers send the board's own address as a referer and keep no cookies. (A visitor back
 *     after the cookie's 30 minutes loses one page view; sibling boards are other hosts, so they don't count.)
 */
export function analyticsBlock(r: Pick<GateRequest, 'referer' | 'host' | 'visit' | 'asn' | 'asOrg'>): string | null {
  if (asnGroup(r.asn) || isDatacenter(r.asOrg, r.asn)) return 'network';
  if (!r.visit && r.referer && refererHost(r.referer) === r.host.toLowerCase().replace(/^www\./, '')) return 'self-referer';
  return null;
}

export function decideAds(r: GateRequest, c: GateConfig): GateDecision {
  const visit: VisitState = r.visit ?? landingState(r, c.internalHosts);
  const no = (reason: string): GateDecision => ({ ads: false, reason, visit });
  const yes = (reason: string): GateDecision => ({ ads: true, reason, visit });

  // 1. Board whitelist.
  if (r.asn && c.allowAsns.includes(r.asn)) return yes('asn-allow');

  // 2. Bots that keep their ads.
  if (matchAdBotUa(r.ua)) return yes('ad-bot');
  if (matchVerifiedAdBot(r.ua)) return r.verifiedBotCategory ? yes('verified-search-bot') : no('fake-search-bot');

  // 3. User agents.
  if (matchAggregator(r.ua)) return no('aggregator');
  if (c.denyUserAgents.length && matchUa(r.ua, c.denyUserAgents)) return no('ua-board');
  const uaRule = c.rules.find((x) => x.kind === 'ua' && x.action !== 'good' && r.ua.toLowerCase().includes(x.value.toLowerCase()));
  if (uaRule) return no(`ua-rule:${uaRule.action}`);
  if (BOT_UA.test(r.ua) || !r.ua.trim()) return no('bot-ua');
  if (r.verifiedBotCategory) return no('verified-bot');

  // 4. Networks.
  const group = asnGroup(r.asn);
  if (group) return no(`asn-group:${group}`);
  if (r.asn && c.denyAsns.includes(r.asn)) return no('asn-board');
  const netRule = c.rules.find(
    (x) => x.action !== 'good' && ((x.kind === 'asn' && Number(x.value) === r.asn) || ((x.kind === 'ip' || x.kind === 'cidr') && r.ip && ipInCidr(r.ip, x.value))),
  );
  if (netRule) return no(`${netRule.kind}-rule:${netRule.action}`);
  if (isDatacenter(r.asOrg, r.asn)) return no('datacenter');

  // 5. Rate and browser version.
  if (r.rateExceeded) return no('rate');
  const chrome = chromeMajor(r.ua);
  if (c.chromeStable && chrome && chrome > c.chromeStable) return no('future-browser');

  // 6. Target countries.
  if (c.targetCountries.length && r.country && !c.targetCountries.includes(r.country.toUpperCase())) return no('country');

  // 7. Google from abroad without utm_source (Laravel).
  if (/google/i.test(r.referer) && !r.utmSource && r.country && c.boardCountry && r.country.toUpperCase() !== c.boardCountry.toUpperCase()) {
    return no('google-foreign');
  }

  // 8. Landing rule.
  if (visit === 'ineligible') return no(r.visit ? 'visit' : 'landing');
  return yes('ok');
}

/** The ASN groups and their actions, for the admin (read-only defaults). */
export const DEFAULT_GROUPS = ASN_GROUPS;
