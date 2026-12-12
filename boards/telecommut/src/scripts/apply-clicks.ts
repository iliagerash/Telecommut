/**
 * Apply clicks by source: one event per click on a link in the apply box (pages/b.ts), the way to apply (signed in) or
 * the login link (anonymous). Page views are counted by Google Analytics (PublicLayout.astro).
 */
const referrer = document.referrer;

document.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest?.("[data-apply-box] a");
  const box = link?.closest<HTMLElement>("[data-apply-box]");
  if (!box) return;
  const body = JSON.stringify({ k: box.dataset.applyKind, i: Number(box.dataset.jobId), r: referrer });
  if (navigator.sendBeacon) navigator.sendBeacon("/b", body);
  else void fetch("/b", { method: "POST", body, keepalive: true });
});
