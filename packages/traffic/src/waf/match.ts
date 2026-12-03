/**
 * Fast IP/CIDR membership for coverage checks (thousands of $cloud_bots
 * ranges against hundreds of suspect rows): IPv4 as 32-bit numbers, IPv6 as BigInt.
 */
import { expandIpv6 } from '../classify.ts';

interface Range4 { lo: number; hi: number; label: string }
interface Range6 { lo: bigint; hi: bigint; label: string }

function v4(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return null;
  return ((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3];
}

function v6(ip: string): bigint | null {
  const parts = expandIpv6(ip);
  if (!parts) return null;
  return parts.reduce((acc, p) => (acc << 16n) + BigInt(p), 0n);
}

export class CidrSet {
  private r4: Range4[] = [];
  private r6: Range6[] = [];

  /** Adds an IP or CIDR with a label (where it comes from). Bad values are ignored. */
  add(value: string, label: string): void {
    const [net, bitsRaw] = value.trim().split('/');
    if (net.includes(':')) {
      const base = v6(net);
      const bits = bitsRaw === undefined ? 128 : Number(bitsRaw);
      if (base === null || !(bits >= 0 && bits <= 128)) return;
      const size = 1n << BigInt(128 - bits);
      const lo = (base / size) * size;
      this.r6.push({ lo, hi: lo + size - 1n, label });
    } else {
      const base = v4(net);
      const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
      if (base === null || !(bits >= 0 && bits <= 32)) return;
      const size = 2 ** (32 - bits);
      const lo = Math.floor(base / size) * size;
      this.r4.push({ lo, hi: lo + size - 1, label });
    }
  }

  /** Labels of the ranges that contain the whole of `value` (an IP or a CIDR). */
  covering(value: string): string[] {
    const r = this.range(value);
    if (!r) return [];
    const list = (r.v6 ? this.r6 : this.r4) as (Range4 | Range6)[];
    return list.filter((x) => x.lo <= r.lo && x.hi >= r.hi).map((x) => x.label);
  }

  /** Labels of ranges inside `value` that don't cover all of it ("partly covered"). */
  inside(value: string): string[] {
    const r = this.range(value);
    if (!r) return [];
    const list = (r.v6 ? this.r6 : this.r4) as (Range4 | Range6)[];
    return list.filter((x) => x.lo >= r.lo && x.hi <= r.hi && !(x.lo <= r.lo && x.hi >= r.hi)).map((x) => x.label);
  }

  get size(): number {
    return this.r4.length + this.r6.length;
  }

  private range(value: string): { lo: number | bigint; hi: number | bigint; v6: boolean } | null {
    const [net, bitsRaw] = value.trim().split('/');
    if (net.includes(':')) {
      const base = v6(net);
      const bits = bitsRaw === undefined ? 128 : Number(bitsRaw);
      if (base === null) return null;
      const size = 1n << BigInt(128 - bits);
      const lo = (base / size) * size;
      return { lo, hi: lo + size - 1n, v6: true };
    }
    const base = v4(net);
    const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
    if (base === null) return null;
    const size = 2 ** (32 - bits);
    const lo = Math.floor(base / size) * size;
    return { lo, hi: lo + size - 1, v6: false };
  }
}
