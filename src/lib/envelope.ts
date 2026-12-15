// CG envelope math.
//
// The envelope is a polygon on a chart of CG (across) vs weight (up).
// To check a loading, we slice the polygon horizontally at the loading's
// weight. Where the slice meets the polygon's edges are the forward and
// aft CG limits at that weight. Then it's easy to say "inside" or
// "0.6 in aft of the limit".
import type { EnvelopePoint } from './aircraft';

export interface CgRange {
  forward: number;
  aft: number;
}

/** Forward and aft CG limits at a given weight, or null if the weight is above/below the envelope. */
export function cgRangeAt(weight: number, poly: EnvelopePoint[]): CgRange | null {
  const xs: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const lo = Math.min(a.weight, b.weight);
    const hi = Math.max(a.weight, b.weight);
    if (weight < lo - 1e-9 || weight > hi + 1e-9) continue;
    if (a.weight === b.weight) {
      // A flat edge (like the max-weight line): both ends count.
      xs.push(a.cg, b.cg);
    } else {
      const t = (weight - a.weight) / (b.weight - a.weight);
      xs.push(a.cg + t * (b.cg - a.cg));
    }
  }
  if (!xs.length) return null;
  return { forward: Math.min(...xs), aft: Math.max(...xs) };
}

export type EnvelopeResult =
  | { inside: true; range: CgRange }
  | { inside: false; problem: 'forward' | 'aft'; range: CgRange; by: number }
  | { inside: false; problem: 'above' | 'below'; limitWeight: number; by: number };

const TOLERANCE = 0.005; // inches; ignore differences smaller than rounding

export function checkEnvelope(weight: number, cg: number, poly: EnvelopePoint[]): EnvelopeResult {
  const range = cgRangeAt(weight, poly);
  if (!range) {
    const weights = poly.map((p) => p.weight);
    const top = Math.max(...weights);
    const bottom = Math.min(...weights);
    return weight > top
      ? { inside: false, problem: 'above', limitWeight: top, by: weight - top }
      : { inside: false, problem: 'below', limitWeight: bottom, by: bottom - weight };
  }
  if (cg < range.forward - TOLERANCE) return { inside: false, problem: 'forward', range, by: range.forward - cg };
  if (cg > range.aft + TOLERANCE) return { inside: false, problem: 'aft', range, by: cg - range.aft };
  return { inside: true, range };
}
