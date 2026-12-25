/**
 * Ad markup contract and its removal (JBP §4.4 step 3). Pages mark every ad
 * slot; when the gate refuses ads, HTMLRewriter drops them while the page
 * streams:
 *   <div data-ad="top|middle|bottom"> <ins class="adsbygoogle" …> <script>push</script> </div>
 * adsbygoogle.js itself is inserted by the page's guard (Base.astro), after its checks (and the visitor's first input with ADS_ON_INTERACTION),
 * and only when slots are left on the page; the push calls queue until then.
 */
import { visitorZones } from './timezones.ts';

export const AD_SLOT_ATTR = 'data-ad';
/** Response header the page sets when it rendered ad markup (so the gate runs only then). */
export const ADS_HEADER = 'x-jl-ads';

export function stripAds(response: Response): Response {
  return new HTMLRewriter()
    .on(`[${AD_SLOT_ATTR}]`, { element: (el) => void el.remove() })
    .transform(response);
}

/** The page's guard, which loads Google Analytics and the ads (Base.astro): <script data-ga="G-…" data-ad-client="ca-pub-…">. */
export const GA_ATTR = 'data-ga';
/** Set on the loader per request: the User-Agent header as the Worker saw it, for the page to compare with the browser's own. */
export const GA_UA_ATTR = 'data-ga-ua';
/** Set on the loader per request: the IANA time zone Cloudflare places the request's IP in (`cf.timezone`) and its country's others (timezones.ts). */
export const GA_TZ_ATTR = 'data-ga-tz';

/**
 * GA and ads per request, on a page that may come from the cache: `block` drops the guard (gate.ts: neither GA nor ads);
 * otherwise it gets the request's User-Agent and time zone, and the page starts GA and ads only when the browser reports
 * the same User-Agent (a scraper that fetches with a phone's User-Agent and renders in a desktop browser doesn't) and a
 * clock at a UTC offset of the IP's country (a scraper that fetches through a home proxy abroad and runs in a data centre doesn't).
 */
export function tagAnalytics(response: Response, block: boolean, ua: string, tz = '', country = ''): Response {
  const zones = visitorZones(tz, country);
  return new HTMLRewriter()
    .on(`script[${GA_ATTR}]`, {
      element: (el) => {
        if (block) return void el.remove();
        el.setAttribute(GA_UA_ATTR, ua.slice(0, 400));
        if (zones) el.setAttribute(GA_TZ_ATTR, zones);
      },
    })
    .transform(response);
}
