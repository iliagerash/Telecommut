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
