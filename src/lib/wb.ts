// Weight & balance.
//
//   moment = weight × arm
//   CG     = total moment ÷ total weight
//
// Ramp    = empty + people/bags + fuel on board
// Takeoff = ramp − taxi fuel
// Landing = takeoff − trip fuel
import { emptyArm, FUEL_DENSITY, type AircraftProfile, type Loading } from './aircraft';
import { checkEnvelope, type EnvelopeResult } from './envelope';

export interface LineItem {
  name: string;
  weight: number;
  arm: number;
  moment: number;
  gallons?: number;
}

export interface Condition {
  weight: number;
  moment: number;
  cg: number;
}

export interface WbProblem {
  level: 'fail' | 'note';
  text: string; // plain words, with the amount
  /** The planned burn is more than the fuel on board (the briefing's Route & fuel check reports this itself). */
  fuelShort?: true;
}

export interface WbResult {
  items: LineItem[]; // empty weight, each station, each tank
  ramp: Condition;
  takeoff: Condition;
  landing: Condition;
  fuelAtLandingGal: number;
  takeoffEnvelope: EnvelopeResult;
  landingEnvelope: EnvelopeResult;
  /** Utility category result, when the profile has a utility envelope. */
  takeoffUtility: EnvelopeResult | null;
  landingUtility: EnvelopeResult | null;
  /** Can this loading be flown in the utility category? null if the aircraft has no utility envelope. */
  utility: { eligible: boolean; reasons: string[] } | null;
  problems: WbProblem[];
  ok: boolean; // no 'fail' problems
}

const lb = (n: number) => `${Math.round(n).toLocaleString('en-US')} lb`;
const inch = (n: number) => `${n.toFixed(2)} in`;
const gal = (n: number) => `${n.toFixed(1)} gal`;

const condition = (weight: number, moment: number): Condition => ({ weight, moment, cg: weight ? moment / weight : 0 });

/** Takes `burnGal` out of the tanks in proportion to what's in each. Returns pounds and moment removed. */
function burn(p: AircraftProfile, fuelGal: Record<string, number>, burnGal: number) {
  const total = p.fuelTanks.reduce((s, t) => s + (fuelGal[t.id] ?? 0), 0);
  let weight = 0;
  let moment = 0;
  const left: Record<string, number> = {};
  for (const t of p.fuelTanks) {
    const inTank = fuelGal[t.id] ?? 0;
    const share = total > 0 ? Math.min(inTank, (burnGal * inTank) / total) : 0;
    const w = share * FUEL_DENSITY[t.fuelType];
    weight += w;
    moment += w * t.arm;
    left[t.id] = inTank - share;
  }
  return { weight, moment, left };
}

function describeEnvelope(label: string, w: number, cg: number, r: EnvelopeResult, category: string): string | null {
  if (r.inside) return null;
  switch (r.problem) {
    case 'forward': return `${label} CG ${inch(cg)} is ${r.by.toFixed(2)} in forward of the ${inch(r.range.forward)} ${category} limit at ${lb(w)}.`;
    case 'aft': return `${label} CG ${inch(cg)} is ${r.by.toFixed(2)} in aft of the ${inch(r.range.aft)} ${category} limit at ${lb(w)}.`;
    case 'above': return `${label} weight ${lb(w)} is ${lb(r.by)} above the top of the ${category} envelope (${lb(r.limitWeight)}).`;
    case 'below': return `${label} weight ${lb(w)} is below the bottom of the ${category} envelope (${lb(r.limitWeight)}); check the envelope points.`;
  }
}

/** The utility category needs: inside the utility envelope, under its weights, and the listed stations empty. */
function utilityCheck(
  p: AircraftProfile, l: Loading, ramp: Condition, takeoff: Condition, landing: Condition,
  to: EnvelopeResult, ldg: EnvelopeResult,
): { eligible: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const u = p.utilityLimits;
  if (u) {
    if (u.maxRampWeight !== null && ramp.weight > u.maxRampWeight) reasons.push(`ramp ${lb(ramp.weight)} is over the ${lb(u.maxRampWeight)} utility limit`);
    if (takeoff.weight > u.maxTakeoffWeight) reasons.push(`takeoff ${lb(takeoff.weight)} is over the ${lb(u.maxTakeoffWeight)} utility limit`);
    if (u.maxLandingWeight !== null && landing.weight > u.maxLandingWeight) reasons.push(`landing ${lb(landing.weight)} is over the ${lb(u.maxLandingWeight)} utility limit`);
    for (const id of u.emptyStationIds) {
      const w = l.stationWeights[id] ?? 0;
      const s = p.stations.find((x) => x.id === id);
      if (w > 0 && s) reasons.push(`${s.name} must be empty (has ${lb(w)})`);
    }
  }
  // Weight over the top is already covered above, so only report CG here.
  for (const [label, c, r] of [['takeoff', takeoff, to], ['landing', landing, ldg]] as const) {
    if (!r.inside && (r.problem === 'forward' || r.problem === 'aft')) {
      reasons.push(`${label} CG ${inch(c.cg)} is ${r.by.toFixed(2)} in ${r.problem} of the utility limit`);
    } else if (!r.inside && r.problem === 'above' && !u) {
      reasons.push(`${label} weight is above the utility envelope`);
    }
  }
  return { eligible: reasons.length === 0, reasons };
}

export function computeWb(p: AircraftProfile, l: Loading): WbResult {
  const items: LineItem[] = [];
  items.push({ name: 'Basic empty weight', weight: p.emptyWeight, arm: emptyArm(p), moment: p.emptyMoment });
  for (const s of p.stations) {
    const w = l.stationWeights[s.id] ?? 0;
    items.push({ name: s.name, weight: w, arm: s.arm, moment: w * s.arm });
  }
  for (const t of p.fuelTanks) {
    const g = l.fuelGal[t.id] ?? 0;
    const w = g * FUEL_DENSITY[t.fuelType];
    items.push({ name: t.name, weight: w, arm: t.arm, moment: w * t.arm, gallons: g });
  }

  const rampW = items.reduce((s, i) => s + i.weight, 0);
  const rampM = items.reduce((s, i) => s + i.moment, 0);
  const fuelOnBoard = p.fuelTanks.reduce((s, t) => s + (l.fuelGal[t.id] ?? 0), 0);

  const taxi = burn(p, l.fuelGal, Math.min(l.taxiGal, fuelOnBoard));
  const takeoffW = rampW - taxi.weight;
  const takeoffM = rampM - taxi.moment;
  const afterTaxi = fuelOnBoard - Math.min(l.taxiGal, fuelOnBoard);
  const trip = burn(p, taxi.left, Math.min(l.tripGal, afterTaxi));
  const landingW = takeoffW - trip.weight;
  const landingM = takeoffM - trip.moment;

  const ramp = condition(rampW, rampM);
  const takeoff = condition(takeoffW, takeoffM);
  const landing = condition(landingW, landingM);

  const problems: WbProblem[] = [];
  const fail = (text: string) => problems.push({ level: 'fail', text });

  // Fuel
  if (l.taxiGal + l.tripGal > fuelOnBoard + 1e-9) {
    problems.push({ level: 'fail', fuelShort: true, text: `Planned burn ${gal(l.taxiGal + l.tripGal)} is ${gal(l.taxiGal + l.tripGal - fuelOnBoard)} more than the ${gal(fuelOnBoard)} on board.` });
  }
  for (const t of p.fuelTanks) {
    const g = l.fuelGal[t.id] ?? 0;
    if (g > t.usableGal + 1e-9) fail(`${t.name} ${gal(g)} is ${gal(g - t.usableGal)} over its ${gal(t.usableGal)} usable capacity.`);
  }

  // Stations and combined limits
  for (const s of p.stations) {
    const w = l.stationWeights[s.id] ?? 0;
    if (s.maxWeight !== null && w > s.maxWeight) fail(`${s.name} ${lb(w)} is ${lb(w - s.maxWeight)} over its ${lb(s.maxWeight)} limit.`);
  }
  for (const c of p.combinedLimits) {
    const w = c.stationIds.reduce((sum, id) => sum + (l.stationWeights[id] ?? 0), 0);
    if (w > c.maxWeight) fail(`${c.name}: ${lb(w)} is ${lb(w - c.maxWeight)} over the ${lb(c.maxWeight)} combined limit.`);
  }

  // Weight limits
  if (p.maxRampWeight !== null && rampW > p.maxRampWeight) fail(`Ramp ${lb(rampW)} is ${lb(rampW - p.maxRampWeight)} over the ${lb(p.maxRampWeight)} max ramp weight.`);
  if (takeoffW > p.maxTakeoffWeight) fail(`Takeoff ${lb(takeoffW)} is ${lb(takeoffW - p.maxTakeoffWeight)} over the ${lb(p.maxTakeoffWeight)} max takeoff weight.`);
  if (p.maxLandingWeight !== null && landingW > p.maxLandingWeight) fail(`Landing ${lb(landingW)} is ${lb(landingW - p.maxLandingWeight)} over the ${lb(p.maxLandingWeight)} max landing weight.`);

  // CG envelope (takeoff and landing; ramp is a ground condition)
  const takeoffEnvelope = checkEnvelope(takeoffW, takeoff.cg, p.envelopeNormal);
  const landingEnvelope = checkEnvelope(landingW, landing.cg, p.envelopeNormal);
  for (const [label, c, r] of [['Takeoff', takeoff, takeoffEnvelope], ['Landing', landing, landingEnvelope]] as const) {
    // Weight over max takeoff is already reported above; don't repeat it as "above the envelope".
    if (!r.inside && r.problem === 'above' && c.weight > p.maxTakeoffWeight) continue;
    const text = describeEnvelope(label, c.weight, c.cg, r, 'normal category');
    if (text) fail(text);
  }

  let takeoffUtility: EnvelopeResult | null = null;
  let landingUtility: EnvelopeResult | null = null;
  if (p.envelopeUtility && p.envelopeUtility.length >= 3) {
    takeoffUtility = checkEnvelope(takeoffW, takeoff.cg, p.envelopeUtility);
    landingUtility = checkEnvelope(landingW, landing.cg, p.envelopeUtility);
  }
  const utility = takeoffUtility && landingUtility ? utilityCheck(p, l, ramp, takeoff, landing, takeoffUtility, landingUtility) : null;
  // Utility is shown on the W&B screen, not as a problem: most flights are normal category.

  return {
    items,
    ramp,
    takeoff,
    landing,
    fuelAtLandingGal: Math.max(0, fuelOnBoard - l.taxiGal - l.tripGal),
    takeoffEnvelope,
    landingEnvelope,
    takeoffUtility,
    landingUtility,
    utility,
    problems,
    ok: !problems.some((x) => x.level === 'fail'),
  };
}
