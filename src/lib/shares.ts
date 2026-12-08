import { toLatinDigits } from "./digits";

/**
 * Shares of 100%, in basis points (10000 = 100%), so splits stay exact.
 * Used for nominee shares; safe in the browser.
 */

/** "33.33" or "৫০%" -> basis points (3333, 5000); null if not a percentage with up to two decimals. */
export function parseSharePercent(input: string): number | null {
  const text = toLatinDigits(input).trim().replace(/\s*%$/, "");
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const bp = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return bp >= 1 && bp <= 10_000 ? bp : null;
}

/** Splits 100% across n shares, giving the leftover basis points to the first ones. */
export function equalShares(n: number): number[] {
  if (n <= 0) return [];
  const base = Math.floor(10_000 / n);
  return Array.from({ length: n }, (_, i) => base + (i < 10_000 - base * n ? 1 : 0));
}

/** Basis points back to the plain percent people type: 3334 -> "33.34", 5000 -> "50". */
export function bpToPercentInput(bp: number): string {
  return (bp / 100).toFixed(2).replace(/\.?0+$/, "");
}

/**
 * Splits `total` paisa by basis-point shares that add to 10000. Each gets
 * the floor of its share; the paisa left over go one each to the largest
 * remainders, earlier ones first on a tie. The parts always add to total.
 */
export function splitByShares(total: bigint, sharesBp: readonly number[]): bigint[] {
  if (total <= 0n) return sharesBp.map(() => 0n);
  const parts = sharesBp.map((bp) => (total * BigInt(bp)) / 10_000n);
  const rem = sharesBp.map((bp, i) => ({ i, r: (total * BigInt(bp)) % 10_000n }));
  let left = total - parts.reduce((s, p) => s + p, 0n);
  rem.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of rem) {
    if (left === 0n) break;
    parts[i]! += 1n;
    left -= 1n;
  }
  return parts;
}
