/**
 * The hosts of the board, for the admin's host filters (family D boards have a host per city, DEV_PLAN §4; a single-host board has one).
 */
import type { SiteConfig } from '@/lib/site';

/** Every host the board answers on, www first: [ujob.uk, www.ujob.uk, berlin.ujob.uk, …]. A single-host board: its domain. */
export function boardHosts(country: Pick<SiteConfig, 'domain' | 'cities'>): string[] {
  if (!country.cities) return [country.domain];
  return [country.domain, `${country.cities.www}.${country.domain}`, ...country.cities.list.map((c) => `${c.slug}.${country.domain}`)];
}

/** The `?host=` of an admin page when it is one of the board's hosts, else '' (all hosts). */
export function readHost(url: URL, country: Pick<SiteConfig, 'domain' | 'cities'>): string {
  const host = url.searchParams.get('host') ?? '';
  return boardHosts(country).includes(host) ? host : '';
}

/** The `?city=` of an admin list when it is one of the board's cities (family D), else undefined (all cities). */
export function readCity(url: URL, country: Pick<SiteConfig, 'cities'>): number | undefined {
  const id = Number(url.searchParams.get('city'));
  return country.cities?.list.some((c) => c.id === id) ? id : undefined;
}
