// The shapes of an aircraft profile and a saved loading.
import { blankPerformance, type Performance } from './performance';

// Units throughout: pounds (lb), inches aft of datum (in), US gallons (gal).

export type FuelType = 'avgas' | 'jetA';

/** Pounds per gallon. */
export const FUEL_DENSITY: Record<FuelType, number> = { avgas: 6.0, jetA: 6.7 };
export const FUEL_LABEL: Record<FuelType, string> = { avgas: 'Avgas 6.0 lb/gal', jetA: 'Jet A 6.7 lb/gal' };

export interface Station {
  id: string;
  name: string; // "Pilot", "Rear seats", "Baggage A"
  arm: number;
  maxWeight: number | null;
  /** Extra info shown with the station, e.g. "CG range 34–46 in". */
  note?: string;
}

export interface FuelTank {
  id: string;
  name: string;
  usableGal: number;
  arm: number;
  fuelType: FuelType;
}

/** A limit across several stations, e.g. "Baggage A + B max 120 lb". */
export interface CombinedLimit {
  id: string;
  name: string;
  stationIds: string[];
  maxWeight: number;
}

export interface EnvelopePoint {
  weight: number;
  cg: number;
}

/** Utility category weight limits, and stations that must be empty to fly utility. */
export interface UtilityLimits {
  maxRampWeight: number | null;
  maxTakeoffWeight: number;
  maxLandingWeight: number | null;
  /** e.g. rear seats and baggage: "baggage compartment empty, rear seat not occupied". */
  emptyStationIds: string[];
}

/** A limiting airspeed, e.g. VNE 163 KIAS. */
export interface Speed {
  name: string; // "VNE"
  kias: number;
  note: string; // "Never exceed"
}

/** Where a value came from, e.g. "Max ramp weight 2558 lb" from "POH 2-8". */
export interface SourceNote {
  item: string;
  source: string;
}

export interface VaPoint {
  weight: number;
  va: number; // knots indicated
}

export interface AircraftProfile {
  id: string;
  tailNumber: string;
  makeModel: string;
  notes: string;

  emptyWeight: number;
  /** Empty moment in lb-in (the editor also accepts arm, or moment/1000). */
  emptyMoment: number;

  stations: Station[];
  fuelTanks: FuelTank[];
  combinedLimits: CombinedLimit[];

  maxRampWeight: number | null;
  maxTakeoffWeight: number;
  maxLandingWeight: number | null;

  /** Points in order around the polygon. */
  envelopeNormal: EnvelopePoint[];
  envelopeUtility: EnvelopePoint[] | null;
  utilityLimits: UtilityLimits | null;

  /** Va at maxVaWeight (defaults to max takeoff weight), used when there's no table. */
  vaMax: number | null;
  vaMaxWeight: number | null;
  vaTable: VaPoint[];

  /** Default taxi and run-up fuel for new loadings. */
  defaultTaxiGal: number;

  /** POH performance tables and correction rules. */
  performance: Performance;

  speeds: Speed[];
  sources: SourceNote[];

  /** "W&B data last verified on" (by is always blank). */
  wbVerified?: { on: string; by: string } | null;

  updatedAt: string;
}

export interface Loading {
  id: string;
  aircraftId: string;
  name: string;
  /** Pounds at each station, by station id. */
  stationWeights: Record<string, number>;
  /** Gallons in each tank, by tank id. */
  fuelGal: Record<string, number>;
  taxiGal: number;
  tripGal: number;
  updatedAt: string;
}

export const emptyArm = (p: AircraftProfile) => (p.emptyWeight ? p.emptyMoment / p.emptyWeight : 0);

export const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** A starting point for "Add aircraft". */
export function blankProfile(): AircraftProfile {
  return {
    id: newId(),
    tailNumber: '',
    makeModel: '',
    notes: '',
    emptyWeight: 0,
    emptyMoment: 0,
    stations: [
      { id: newId(), name: 'Front seats', arm: 0, maxWeight: null },
      { id: newId(), name: 'Rear seats', arm: 0, maxWeight: null },
      { id: newId(), name: 'Baggage', arm: 0, maxWeight: null },
    ],
    fuelTanks: [{ id: newId(), name: 'Main tanks', usableGal: 0, arm: 0, fuelType: 'avgas' }],
    combinedLimits: [],
    maxRampWeight: null,
    maxTakeoffWeight: 0,
    maxLandingWeight: null,
    envelopeNormal: [],
    envelopeUtility: null,
    utilityLimits: null,
    vaMax: null,
    vaMaxWeight: null,
    vaTable: [],
    defaultTaxiGal: 1,
    performance: blankPerformance(),
    speeds: [],
    sources: [],
    updatedAt: new Date().toISOString(),
  };
}

/** An empty loading for a profile: zero at every station, tanks full. */
export function blankLoading(p: AircraftProfile): Loading {
  return {
    id: newId(),
    aircraftId: p.id,
    name: '',
    stationWeights: Object.fromEntries(p.stations.map((s) => [s.id, 0])),
    fuelGal: Object.fromEntries(p.fuelTanks.map((t) => [t.id, t.usableGal])),
    taxiGal: p.defaultTaxiGal,
    tripGal: 0,
    updatedAt: new Date().toISOString(),
  };
}

/** Problems that would make a profile unusable. Empty list = OK to save. */
export function validateProfile(p: AircraftProfile): string[] {
  const errs: string[] = [];
  const bad = (n: unknown) => typeof n !== 'number' || !Number.isFinite(n);
  if (!p.tailNumber.trim()) errs.push('Tail number is required.');
  if (bad(p.emptyWeight) || p.emptyWeight <= 0) errs.push('Basic empty weight must be more than 0.');
  if (bad(p.emptyMoment) || p.emptyMoment <= 0) errs.push('Empty-weight arm or moment is required.');
  if (bad(p.maxTakeoffWeight) || p.maxTakeoffWeight <= 0) errs.push('Max takeoff weight is required.');
  p.stations.forEach((s, i) => {
    if (!s.name.trim()) errs.push(`Station ${i + 1} needs a name.`);
    if (bad(s.arm)) errs.push(`${s.name || `Station ${i + 1}`} needs an arm.`);
  });
  p.fuelTanks.forEach((t, i) => {
    if (bad(t.arm)) errs.push(`${t.name || `Tank ${i + 1}`} needs an arm.`);
    if (bad(t.usableGal) || t.usableGal <= 0) errs.push(`${t.name || `Tank ${i + 1}`} needs usable gallons.`);
  });
  if (p.envelopeNormal.length < 3) errs.push('The CG envelope needs at least 3 points.');
  if (p.envelopeUtility && p.envelopeUtility.length > 0 && p.envelopeUtility.length < 3) {
    errs.push('The utility envelope needs at least 3 points (or none).');
  }
  return errs;
}
