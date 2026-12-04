/**
 * The page type the beacon reports for a public page, from its path and status: the same words as the Worker's request rows
 * (worker.ts pageType), so the two datasets line up. Pure; used by the layout.
 */
export function beaconPageType(pathname: string, status: number): string {
  if (pathname === "/") return "home";
  const [first, second] = pathname.split("/").filter(Boolean);
  if (first === "jobs") return second ? (status === 410 ? "expired" : "job") : "listing";
  if (first === "categories" || first === "category") return "listing";
  if (first === "contact" || first === "help") return first;
  if (first === "privacy-policy" || first === "terms-and-conditions" || first === "employer-terms") return "legal";
  if (first === "auth") return "auth";
  if (first === "app") return "account";
  if (first === "resumes") return "resumes";
  return "other";
}

/** The page types the beacon accepts (b.ts). */
export const BEACON_PAGE_TYPES = new Set(["home", "listing", "job", "expired", "contact", "help", "legal", "auth", "account", "resumes", "other"]);
