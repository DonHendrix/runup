// Maneuvering speed (Va) at a given weight.
//
// Va goes DOWN as weight goes down. If the POH gives a table, we interpolate
// between the two nearest weights. Otherwise: Va × √(actual weight ÷ max weight).
// When the profile has no Va of its own, Va entries in its speed list are used
// ("VA 110", "Va at 3100 lb", "VO"), which is where some POH imports put them.
import type { AircraftProfile, VaPoint } from './aircraft';

export const VA_NOTE =
  'Va does not protect against full or alternating control deflections. Full deflection in one direction followed by the opposite can overstress the airframe even below Va.';

export interface VaResult {
  va: number | null;
  method: string;
  /** True when the number is an estimate outside the POH's own figures. */
  estimate?: boolean;
}

/** Va from the speed list: each entry named VA / VO / maneuvering, with its weight if the name or note gives one (0 = none). */
export function vaFromSpeeds(p: AircraftProfile): VaPoint[] {
  return (p.speeds ?? [])
    .filter((s) => s.kias > 0 && (/^\s*V\s?[AO]\b/i.test(s.name) || /maneuver/i.test(`${s.name} ${s.note}`)))
    .map((s) => {
      const w = /(\d[\d,]{2,5})\s*(lb|lbs|pounds|#)?/i.exec(`${s.name} ${s.note}`);
      const weight = w ? Number(w[1].replace(/,/g, '')) : 0;
      return { weight: weight >= 500 && weight <= 20000 ? weight : 0, va: s.kias };
    });
}

export function vaAt(weight: number, p: AircraftProfile): VaResult {
  const own = (p.vaTable ?? []).some((r) => r.weight > 0 && r.va > 0) || p.vaMax;
  if (!own) {
    const listed = vaFromSpeeds(p);
    if (listed.length) {
      const withWeight = listed.filter((r) => r.weight > 0);
      const r = vaAt(weight, { ...p, speeds: [], vaTable: withWeight, vaMax: withWeight.length ? null : listed[0].va, vaMaxWeight: null });
      return { ...r, method: `${r.method} (Va from the speed list)` };
    }
  }
  const table = [...(p.vaTable ?? [])].filter((r) => r.weight > 0 && r.va > 0).sort((a, b) => a.weight - b.weight);

  if (table.length >= 2) {
    const top = table[table.length - 1];
    if (weight > top.weight) return { va: null, method: `Above the heaviest table weight (${top.weight} lb)` };
    if (weight < table[0].weight) {
      // Below the table: estimate from the lightest row with the √(weight ratio) rule.
      const va = table[0].va * Math.sqrt(weight / table[0].weight);
      return { va, method: `Estimate below the POH table: ${table[0].va} kt × √(${Math.round(weight)} ÷ ${table[0].weight})`, estimate: true };
    }
    for (let i = 0; i < table.length - 1; i++) {
      const a = table[i];
      const b = table[i + 1];
      if (weight >= a.weight && weight <= b.weight) {
        const va = a.va + ((weight - a.weight) / (b.weight - a.weight)) * (b.va - a.va);
        return { va, method: `Interpolated between ${a.weight} lb (${a.va} kt) and ${b.weight} lb (${b.va} kt)` };
      }
    }
  }

  const vaMax = p.vaMax ?? (table.length === 1 ? table[0].va : null);
  const atWeight = p.vaMaxWeight ?? (table.length === 1 ? table[0].weight : p.maxTakeoffWeight);
  if (!vaMax || !atWeight) return { va: null, method: 'No Va entered in this aircraft’s profile' };
  if (weight > atWeight) return { va: null, method: `Not valid above ${atWeight} lb` };
  const va = vaMax * Math.sqrt(weight / atWeight);
  return { va, method: `${vaMax} kt × √(${Math.round(weight)} ÷ ${atWeight})` };
}
