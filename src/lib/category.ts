// Flight category from ceiling and visibility, using the FAA definitions.
//
//   VFR   ceiling above 3,000 ft  and visibility above 5 SM
//   MVFR  ceiling 1,000–3,000 ft  or  visibility 3–5 SM
//   IFR   ceiling 500–999 ft      or  visibility 1 to under 3 SM
//   LIFR  ceiling below 500 ft    or  visibility below 1 SM
//
// The worse of the two decides.

export type Category = 'VFR' | 'MVFR' | 'IFR' | 'LIFR';

/** ceilingFt: null means no ceiling. visibilitySm: null means not reported. */
export function flightCategory(ceilingFt: number | null, visibilitySm: number | null): Category {
  const c = ceilingFt ?? Infinity;
  const v = visibilitySm ?? Infinity;
  if (c < 500 || v < 1) return 'LIFR';
  if (c < 1000 || v < 3) return 'IFR';
  if (c <= 3000 || v <= 5) return 'MVFR';
  return 'VFR';
}
