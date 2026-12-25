/**
 * The time zones a visitor's clock may be in: the one Cloudflare places the IP in, and the others of its country. In a country with several
 * zones a phone's IP is often placed in another city than the phone (Tijuana or Cancún behind a Mexico City gateway), and that is a person.
 */
const byCountry = new Map<string, string[]>();

/** One zone for each clock a country uses, from the runtime's own list (CLDR), so there is no table to keep up to date. */
function countryZones(country: string): string[] {
  let zones = byCountry.get(country);
  if (!zones) {
    zones = [];
    try {
      const locale = new Intl.Locale('und', { region: country }) as Intl.Locale & { getTimeZones?: () => string[]; timeZones?: string[] };
      const year = new Date().getUTCFullYear();
      const clocks = new Set<string>();
      // Node 22 has the list as a property only.
      for (const timeZone of locale.getTimeZones?.() ?? locale.timeZones ?? []) {
        // January and July: zones that differ only in summer time are different clocks.
        const format = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
        const clock = [0, 6].map((month) => format.formatToParts(Date.UTC(year, month, 1)).find((p) => p.type === 'timeZoneName')?.value).join();
        if (clocks.has(clock)) continue;
        clocks.add(clock);
        zones.push(timeZone);
      }
    } catch {
      // Not a country (Tor's "T1"): the IP's own zone only.
    }
    byCountry.set(country, zones);
  }
  return zones;
}

/** For the page's clock check: IANA names joined by commas, the IP's zone first; '' when that is unknown, which skips the check. */
export function visitorZones(timezone: string | undefined, country: string | undefined): string {
  if (!timezone || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(timezone)) return '';
  return [timezone, ...(country ? countryZones(country) : []).filter((zone) => zone !== timezone)].join(',');
}
