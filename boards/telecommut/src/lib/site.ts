/** What the Worker entry, the edge layer and the shared admin code need to know about this board. */
export const BOARD = "telecommut";
export const DOMAIN = "telecommut.com";
/** The market (ISO), for the ad gate's "Google from abroad" rule. */
export const MARKET = "US";

/** The board's identity as the shared traffic and admin code reads it (a single-host board: no cities). */
export const country = {
  board: BOARD,
  domain: DOMAIN,
  /** The market code in the page-view datasets. */
  code: "us",
  isoCode: MARKET,
  cities: undefined as { www: string; list: Array<{ id: number; slug: string }> } | undefined,
};
export type SiteConfig = typeof country;
