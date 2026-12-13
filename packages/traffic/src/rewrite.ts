/**
 * Ad markup contract and its removal (JBP §4.4 step 3). Pages mark every ad
 * element; when the gate refuses ads, HTMLRewriter drops them while the page
 * streams:
 *   <script data-ad-loader async src="…adsbygoogle.js?client=…">  (in <head>)
 *   <div data-ad="top|middle|bottom"> <ins class="adsbygoogle" …> <script>push</script> </div>
 */

export const AD_SLOT_ATTR = 'data-ad';
export const AD_LOADER_ATTR = 'data-ad-loader';
/** Response header the page sets when it rendered ad markup (so the gate runs only then). */
export const ADS_HEADER = 'x-jl-ads';

export function stripAds(response: Response): Response {
  return new HTMLRewriter()
    .on(`[${AD_SLOT_ATTR}]`, { element: (el) => void el.remove() })
    .on(`script[${AD_LOADER_ATTR}]`, { element: (el) => void el.remove() })
    .transform(response);
}

/** The Google Analytics loader of a page (Base.astro): <script data-ga="G-…">. */
export const GA_ATTR = 'data-ga';
/** Set on the loader per request: the User-Agent header as the Worker saw it, for the page to compare with the browser's own. */
export const GA_UA_ATTR = 'data-ga-ua';

/**
 * Analytics per request, on a page that may come from the cache: `block` drops the loader (gate.ts analyticsBlock);
 * otherwise the loader gets the request's User-Agent, and the page starts GA only when the browser reports the same one
 * (a scraper that fetches with a phone's User-Agent and renders in a desktop browser doesn't).
 */
export function tagAnalytics(response: Response, block: boolean, ua: string): Response {
  return new HTMLRewriter()
    .on(`script[${GA_ATTR}]`, { element: (el) => void (block ? el.remove() : el.setAttribute(GA_UA_ATTR, ua.slice(0, 400))) })
    .transform(response);
}
