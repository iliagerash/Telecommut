/**
 * Whether a page shows AdSense slots (the approach of the other boards): a page opts in, and only then are the slots rendered and the
 * layout's guard given the ad client. The same call marks the response (`x-jl-ads`) so that the Worker's ad gate (packages/traffic) runs for it and strips
 * the markup for visitors the gate refuses. A page that never calls it, or calls it with `false` (errors, empty lists, account, sign-in,
 * legal pages, removed jobs), carries no ad markup at all. `SHOW_ADS` stays as the site-wide switch.
 */
import { readBool } from "@/lib/env";

export const ADS_HEADER = "x-jl-ads";

/** The AdSense publisher: the layout's guard loads adsbygoogle.js for it after the first input (BOT_TRAFFIC_PLAN §3). */
export const AD_CLIENT = "ca-pub-2736122797193888";

export function adsFor(astro: { response: { headers: Headers }; locals: App.Locals }, pageWantsAds: boolean): boolean {
  const on = pageWantsAds && readBool("SHOW_ADS");
  astro.locals.adsOn = on;
  if (on) astro.response.headers.set(ADS_HEADER, "1");
  return on;
}
