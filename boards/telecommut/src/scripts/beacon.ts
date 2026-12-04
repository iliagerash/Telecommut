/**
 * Visitor statistics: one cookieless beacon per page view, and one event per click on the apply box (pages/b.ts).
 * The page type comes from <meta name="beacon-page-type"> (PublicLayout.astro).
 */
const pageType = document.querySelector<HTMLMetaElement>('meta[name="beacon-page-type"]')?.content ?? "other";
const referrer = document.referrer;

function send(event: Record<string, unknown>): void {
  const body = JSON.stringify(event);
  if (navigator.sendBeacon) navigator.sendBeacon("/b", body);
  else void fetch("/b", { method: "POST", body, keepalive: true });
}

window.addEventListener("load", () => {
  const url = new URL(location.href);
  send({ p: pageType, u: url.pathname, r: referrer, s: url.searchParams.get("utm_source") ?? "" });
});

// A click on a link in the apply box: the way to apply (signed in), or the login link (anonymous).
document.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest?.("[data-apply-box] a");
  const box = link?.closest<HTMLElement>("[data-apply-box]");
  if (box) send({ k: box.dataset.applyKind, i: Number(box.dataset.jobId), r: referrer });
});
