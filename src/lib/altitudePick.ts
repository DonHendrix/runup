// Every cruise altitude at every power setting, for Claude to pick from, and
// checking its pick. The app does all the numbers; Claude only chooses an id.
import type { AltitudeChoice, AltitudeOptions, AltitudePickResult } from './apiTypes';
import { fuelFor, planFlight, type AltitudeOption, type Fuel, type PlanInput } from './flightPlan';
import { cruiseHasMp, cruiseMps, cruiseRpms } from './performance';

export interface PowerAltitude {
  id: string;
  rpm: number;
  mp: number | null;
  option: AltitudeOption;
  fuel: Fuel;
}

export const pickId = (altitude: number, rpm: number, mp: number | null) => `${altitude}/${rpm}${mp !== null ? `/${mp}` : ''}`;

/** Every altitude the plan keeps, at every RPM (and MP) in the cruise table. */
export function everyOption(input: PlanInput): PowerAltitude[] {
  const t = input.perf.cruise;
  if (!t) return [];
  const out: PowerAltitude[] = [];
  for (const rpm of cruiseRpms(t)) {
    for (const mp of cruiseHasMp(t) ? cruiseMps(t, rpm) : [null]) {
      const i = { ...input, perf: { ...input.perf, cruiseRpm: rpm, cruiseMp: mp } };
      for (const o of planFlight(i, null).options) out.push({ id: pickId(o.altitude, rpm, mp), rpm, mp, option: o, fuel: fuelFor(i, o) });
    }
  }
  return out;
}

/** What goes to Claude with the summary request. */
export function choicesFor(input: PlanInput, list: PowerAltitude[]): AltitudeOptions | null {
  if (!list.length) return null;
  return {
    fuelOnBoardGal: input.fuelOnBoardGal,
    reserveMin: input.reserveMin,
    maxAltitudeFt: input.maxAltitudeFt,
    options: list.map((p): AltitudeChoice => ({
      id: p.id, altitudeFt: p.option.altitude, rpm: p.rpm, mp: p.mp,
      timeMin: round(p.option.timeMin, 1), tripGal: round(p.option.tripGal, 2),
      landingGal: round(p.fuel.landing, 2), landingMin: round(p.fuel.landingMin, 0), fuel: p.fuel.status,
      headwindKt: round(p.option.tri.headwind, 0), groundSpeedKt: round(p.option.tri.gs, 0),
      tasKt: round(p.option.tas, 0), gph: round(p.option.gph, 1), pctPower: p.option.pct,
      windText: p.option.wind ? `${String(p.option.wind.dir).padStart(3, '0')}° at ${p.option.wind.spd} kt, ${Math.round(p.option.wind.temp)} °C` : 'no wind data',
    })),
  };
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

export type PickOutcome =
  | { status: 'used'; pick: PowerAltitude; reason: string }
  /** Claude's pick cut into the reserve while another option didn't: the app used that one. */
  | { status: 'replaced'; pick: PowerAltitude; reason: string; aiPick: PowerAltitude }
  /** Claude's pick isn't on today's list (e.g. the departure time changed). */
  | { status: 'not-found'; reason: string };

/** Checks Claude's pick against the app's own list. */
export function checkPick(list: PowerAltitude[], ai: AltitudePickResult): PickOutcome {
  const p = list.find((o) => o.id === ai.id);
  if (!p) return { status: 'not-found', reason: ai.reason };
  if (p.fuel.status === 'fail') {
    const rank = (o: PowerAltitude) => (o.fuel.status === 'ok' ? 0 : 1);
    const better = list.filter((o) => o.fuel.status !== 'fail').sort((a, b) => rank(a) - rank(b) || a.option.timeMin - b.option.timeMin)[0];
    if (better) return { status: 'replaced', pick: better, reason: ai.reason, aiPick: p };
  }
  return { status: 'used', pick: p, reason: ai.reason };
}
