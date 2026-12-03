/**
 * Request classification (JBP §4.4 step 2, §8): crawler name, aggregator,
 * known bot user agents, ASN groups, data-centre networks, browser version,
 * IP prefixes. Pure functions over plain values; no Worker or board imports.
 */

/** Named crawlers, matched on the user agent; the first match wins. */
export const CRAWLERS: [string, RegExp][] = [
  ['Bingbot', /bingbot|bingpreview|msnbot|adidxbot/i],
  ['Googlebot', /googlebot|google-inspectiontool|googleother|google-extended|storebot-google/i],
  ['Mediapartners-Google', /mediapartners-google/i],
  ['AdsBot-Google', /adsbot-google/i],
  ['OAI-SearchBot', /oai-searchbot/i],
  ['ChatGPT-User', /chatgpt-user/i],
  ['GPTBot', /gptbot/i],
  ['Claude-SearchBot', /claude-searchbot/i],
  ['Claude-User', /claude-user/i],
  ['ClaudeBot', /claudebot|anthropic-ai|claude-web/i],
  ['Perplexity-User', /perplexity-user/i],
  ['PerplexityBot', /perplexitybot/i],
  ['Applebot', /applebot/i],
  ['DuckDuckBot', /duckduckbot|duckassistbot/i],
  ['YandexBot', /yandex/i],
  ['Amazonbot', /amazonbot/i],
  ['Meta', /meta-externalagent|meta-externalfetcher|facebookexternalhit|facebookbot/i],
  ['Bytespider', /bytespider/i],
  ['Baiduspider', /baiduspider|baidu/i],
  ['CCBot', /ccbot/i],
  ['PetalBot', /petalbot/i],
  ['SemrushBot', /semrush/i],
  ['AhrefsBot', /ahrefs/i],
];

/** Crawlers whose traffic is the point of the board: Bing and the AI assistants (PLAN.md §7). */
export const KEY_CRAWLERS = ['Bingbot', 'OAI-SearchBot', 'ChatGPT-User', 'GPTBot', 'Claude-SearchBot', 'Claude-User', 'ClaudeBot', 'Perplexity-User', 'PerplexityBot'];

const GENERIC_BOT = /bot|crawl|spider|slurp|scrapy|python-requests|curl|wget|go-http-client|headless|httpclient|java\//i;
/** Our own ops scripts (VPS, Mac): not crawlers. */
const OURS = /^node$|^undici$/i;

/** Crawler name for a request, or '' for a person (or our own scripts). */
export function crawlerName(userAgent: string, verifiedCategory = ''): string {
  if (OURS.test(userAgent.trim())) return '';
  for (const [name, re] of CRAWLERS) if (re.test(userAgent)) return name;
  if (verifiedCategory) return `${verifiedCategory} (unnamed)`;
  return GENERIC_BOT.test(userAgent) ? 'Other bots' : '';
}

/** User agents of crawlers, monitors and scripts (the board's BOT_UA; page views and apply clicks leave them out). */
export const BOT_UA = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|headless|lighthouse|pingdom|uptime|python-requests|curl|wget|httpclient|java\/|go-http-client|scrapy|axios|node-fetch|okhttp|libwww|semrush|ahrefs|mj12|dotbot|petalbot|bytespider|gptbot|ccbot|claudebot|perplexity|amazonbot|applebot|yandex|baidu/i;

/** Bots that keep getting ads (Laravel DisableAds $whitelistedBots). */
export const AD_BOTS_BY_UA = ['Mediapartners-Google', 'AdsBot-Google'];
/** Search crawlers that get ads only when Cloudflare verified them (a spoofed "Googlebot" gets none). */
export const AD_BOTS_IF_VERIFIED = ['bingbot', 'Googlebot'];

/** Job aggregators: no ads (Laravel DisableAds $jobAggregatorBots). */
export const AGGREGATOR_UA = ['Jobrapido', 'Jooble', 'Indeed', 'Careerjet', 'Adzuna', 'Jora', 'BeBee'];

const has = (ua: string, needles: string[]) => {
  const low = ua.toLowerCase();
  return needles.find((n) => low.includes(n.toLowerCase())) ?? null;
};
export const matchAdBotUa = (ua: string) => has(ua, AD_BOTS_BY_UA);
export const matchVerifiedAdBot = (ua: string) => has(ua, AD_BOTS_IF_VERIFIED);
export const matchAggregator = (ua: string) => has(ua, AGGREGATOR_UA);
export const matchUa = has;

/**
 * Default ASN groups (JBP §7.2), from mycarriera's
 * OPENJB_BYPASS_BOTS_EXCLUDE_ASNS. A board adds its own in /admin.
 */
export const ASN_GROUPS: Record<string, { asns: number[]; action: 'no-ads' | 'allow-no-ads'; note: string }> = {
  cloud: { asns: [16509, 14618, 15830, 8075, 396982, 15169, 14061, 24940, 16276, 63949, 20473, 31898, 45102, 132203], action: 'no-ads', note: 'cloud and hosting networks (AWS, Equinix, Azure, Google Cloud, DigitalOcean, Hetzner, OVH, Linode, Vultr, Oracle, Alibaba, Tencent)' },
  meta: { asns: [32934], action: 'no-ads', note: 'Meta' },
  indeed: { asns: [13213, 39572, 29854, 198717], action: 'allow-no-ads', note: 'Indeed scrapes without identifying itself (mycarriera)' },
};

export function asnGroup(asn: number | null | undefined): string | null {
  if (!asn) return null;
  for (const [name, g] of Object.entries(ASN_GROUPS)) if (g.asns.includes(asn)) return name;
  return null;
}

/** AS organizations of cloud and hosting networks: visits from them are bots that run JavaScript. */
export const DATACENTER = /amazon|aws|google|microsoft|azure|digitalocean|hetzner|ovh|linode|akamai|oracle|alibaba|tencent|contabo|scaleway|leaseweb|m247|choopa|vultr|datacamp|cloudflare|hostinger|ionos|netcup|upcloud|interserver|psychz|colocrossing|quadranet|tzulo|g-core|gcore|zenlayer/i;

/**
 * Networks the DATACENTER pattern matches that carry real people: iCloud
 * Private Relay's Akamai egress (Safari users). Cloudflare (13335) stays a
 * data centre: Workers egress and WARP share it.
 */
export const RELAY_ASNS = [36183];

export const isDatacenter = (asOrg: string | null | undefined, asn?: number | null) =>
  Boolean(asOrg && DATACENTER.test(asOrg) && !(asn && RELAY_ASNS.includes(asn)));

/** Chrome (or Chromium-based Edge/Opera) major version from a user agent, or null. */
export function chromeMajor(ua: string): number | null {
  const m = /(?:Chrome|CriOS|Edg|EdgA|EdgiOS)\/(\d{2,3})\./.exec(ua);
  return m ? Number(m[1]) : null;
}

/** "chrome/131", "firefox/133", "safari/18", "other": the browser family and major, for the version distribution. */
export function browserTag(ua: string): string {
  const pick = (re: RegExp, name: string) => {
    const m = re.exec(ua);
    return m ? `${name}/${m[1]}` : null;
  };
  return (
    pick(/Edg(?:A|iOS)?\/(\d+)/, 'edge') ??
    pick(/(?:Chrome|CriOS)\/(\d+)/, 'chrome') ??
    pick(/(?:Firefox|FxiOS)\/(\d+)/, 'firefox') ??
    pick(/Version\/(\d+)[\d.]* (?:Mobile\/\S+ )?Safari\//, 'safari') ??
    'other'
  );
}

/** The /24 of an IPv4 address or the /64 of an IPv6 address ("203.0.113.0/24", "2001:db8:1:2::/64"). */
export function ipPrefix(ip: string): string {
  if (ip.includes(':')) {
    const parts = expandIpv6(ip);
    return parts ? `${compressIpv6([...parts.slice(0, 4), 0, 0, 0, 0])}/64` : '';
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip);
  return m ? `${m[1]}.${m[2]}.${m[3]}.0/24` : '';
}

/** The 8 hextets of an IPv6 address, or null. */
export function expandIpv6(ip: string): number[] | null {
  let s = ip.trim().toLowerCase();
  if (s.includes('%')) s = s.slice(0, s.indexOf('%'));
  // An embedded IPv4 tail ("::ffff:1.2.3.4").
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (v4) s = s.slice(0, v4.index) + `${((+v4[1] << 8) | +v4[2]).toString(16)}:${((+v4[3] << 8) | +v4[4]).toString(16)}`;
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const out = all.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  return out.length === 8 && out.every((x) => Number.isInteger(x)) ? out : null;
}

export function compressIpv6(parts: number[]): string {
  // The longest run of zeros becomes "::" (RFC 5952).
  let best = { at: -1, len: 0 };
  for (let i = 0; i < 8; ) {
    if (parts[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && parts[j] === 0) j++;
    if (j - i > best.len && j - i > 1) best = { at: i, len: j - i };
    i = j;
  }
  const hex = parts.map((p) => p.toString(16));
  if (best.at < 0) return hex.join(':');
  return `${hex.slice(0, best.at).join(':')}::${hex.slice(best.at + best.len).join(':')}`;
}

/** Whether an IP is inside a CIDR (or equal to a bare IP). IPv4 and IPv6. */
export function ipInCidr(ip: string, cidr: string): boolean {
  const [net, bitsRaw] = cidr.split('/');
  const v6 = ip.includes(':');
  if (v6 !== net.includes(':')) return false;
  const bits = bitsRaw === undefined ? (v6 ? 128 : 32) : Number(bitsRaw);
  if (!Number.isInteger(bits) || bits < 0 || bits > (v6 ? 128 : 32)) return false;
  const a = toBits(ip);
  const b = toBits(net);
  if (!a || !b) return false;
  for (let i = 0; i < bits; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Whether CIDR `inner` lies inside CIDR `outer`. */
export function cidrInCidr(inner: string, outer: string): boolean {
  const [net, bitsRaw] = inner.split('/');
  const innerBits = bitsRaw === undefined ? (net.includes(':') ? 128 : 32) : Number(bitsRaw);
  const outerBits = Number(outer.split('/')[1] ?? (outer.includes(':') ? 128 : 32));
  return innerBits >= outerBits && ipInCidr(net, outer);
}

function toBits(ip: string): number[] | null {
  if (ip.includes(':')) {
    const parts = expandIpv6(ip);
    return parts ? parts.flatMap((p) => Array.from({ length: 16 }, (_, i) => (p >> (15 - i)) & 1)) : null;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  if (octets.some((o) => o > 255)) return null;
  return octets.flatMap((o) => Array.from({ length: 8 }, (_, i) => (o >> (7 - i)) & 1));
}

/** Is this a valid IP or CIDR? */
export function isIpOrCidr(value: string): boolean {
  const [net, bits] = value.split('/');
  if (!toBits(net)) return false;
  if (bits === undefined) return true;
  const max = net.includes(':') ? 128 : 32;
  return /^\d{1,3}$/.test(bits) && Number(bits) <= max;
}
