// The shapes passed between the app and the AI code (worker/pohImport.ts) when importing POH data from a PDF.
//
// How an import works:
//   1. You pick which parts of the POH to import. The app reads the PDF in your
//      browser and sends each page's text (or, for a scanned PDF, small pictures
//      of the pages) to your AI: "scan".
//   2. The AI says which pages hold each part. You confirm or change the pages.
//   3. For each part, the app sends pictures of its pages: "extract". The AI copies the numbers.
//   4. You check every number against the page, fix any, and tick "Verified".
//      Only verified parts are copied into the aircraft profile.

/** The parts of the POH an import can read. */
export type PohSection = 'takeoff' | 'landing' | 'climb' | 'climbTfd' | 'cruise' | 'limits' | 'envelope' | 'loading';
export const POH_SECTIONS: PohSection[] = ['takeoff', 'landing', 'climb', 'climbTfd', 'cruise', 'limits', 'envelope', 'loading'];
export const POH_SECTION_LABEL: Record<PohSection, string> = {
  takeoff: 'Takeoff distance',
  landing: 'Landing distance',
  climb: 'Rate of climb',
  climbTfd: 'Time, fuel & distance to climb',
  cruise: 'Cruise performance',
  limits: 'Weight limits & airspeeds',
  envelope: 'CG envelope',
  loading: 'Stations, fuel & empty weight',
};
/** Where each part usually is, to help you find pages yourself. */
export const POH_SECTION_HINT: Record<PohSection, string> = {
  takeoff: 'Section 5: takeoff distance table and its notes',
  landing: 'Section 5: landing distance table and its notes',
  climb: 'Section 5: maximum rate of climb table',
  climbTfd: 'Section 5: time, fuel and distance to climb table and its notes',
  cruise: 'Section 5: cruise performance table (RPM, % BHP, KTAS, GPH)',
  limits: 'Section 2: weight limits, airspeed limitations, maneuvering speed',
  envelope: 'Section 6: center of gravity limits / envelope',
  loading: 'Section 6: loading arrangements, fuel, and your aircraft’s weight & balance record',
};

// ---------- Scan: which pages hold the data ----------

export interface PohPageText {
  page: number; // PDF page number, from 1
  text: string;
}

export interface PohPageImage {
  page: number;
  /** JPEG, base64 (no "data:" prefix). */
  jpeg: string;
}

export interface PohScanRequest {
  fileName: string;
  pageCount: number;
  wanted: PohSection[];
  /** Page text, when the PDF has text in it. */
  text?: PohPageText[];
  /** Small page pictures, when it is a scan with no text. */
  images?: PohPageImage[];
}

export interface PohPagePick {
  page: number;
  section: PohSection;
  /** In plain words, e.g. "Short field takeoff distance table, 2550 lb". */
  contains: string;
}

export interface PohScanResult {
  picks: PohPagePick[];
  /** A sentence for you from Claude, e.g. when something wasn't found. */
  note: string;
}

// ---------- Extract: the numbers ----------

/** "table": printed in a table. "text": printed in a sentence or list. "graph": read off a chart, so an estimate. */
export type PohSource = 'table' | 'graph' | 'text';

/**
 * Text Claude (or you) puts in `why` when the POH simply doesn't give a value.
 * That kind of blank is fine; any other blank must be filled in or marked like this before Verified.
 */
export const NOT_IN_POH = 'not in POH';

/** One number in a table. v is null when it couldn't be read for sure; why says what was wrong. */
export interface PohCell {
  v: number | null;
  why: string | null;
}

/** One number on its own (a weight limit, an arm…), with where it came from. */
export interface PohValue extends PohCell {
  page: number;
  source: PohSource;
}

/** The tables in a grid: ground roll and 50 ft for takeoff and landing, rate for climb. */
export type GridTable = 'groundRoll' | 'over50' | 'rate';

/** One weight's table, as printed. */
export interface PohGrid {
  weight: number | null;
  page: number; // PDF page number
  /** The page number printed in the POH, e.g. "5-12", if Claude could see it. */
  printedPage: string | null;
  /** "table": numbers printed in the POH. "graph": read off a chart, so they are estimates. */
  source: 'table' | 'graph';
  altitudes: (number | null)[]; // pressure altitude, ft, lowest first
  temps: (number | null)[]; // °C, coldest first
  groundRoll?: PohCell[][]; // [altitude][temperature]
  over50?: PohCell[][]; // total distance over a 50 ft obstacle
  rate?: PohCell[][]; // rate of climb, ft/min
}

/** A correction from the table's notes, e.g. "Decrease distances 10% for each 9 knots headwind". */
export interface PohCorrection {
  kind: 'headwind' | 'tailwind' | 'grass' | 'custom';
  percent: number | null;
  perKt: number | null;
  maxKt: number | null;
  name: string;
  page: number;
  /** The note's own words. */
  quote: string;
}

/** Takeoff or landing distance. */
export interface DistanceExtract {
  grids: PohGrid[];
  corrections: PohCorrection[];
  /** The conditions the table is for (flaps, technique, runway), in the POH's words. */
  conditions: string;
  /** Anything Claude thought looked wrong or couldn't read. */
  problems: string[];
}
/** The first section built; kept as a name for older drafts. */
export type TakeoffExtract = DistanceExtract;

export interface ClimbExtract {
  grids: PohGrid[]; // each with `rate`
  conditions: string;
  problems: string[];
}

/** "Time, fuel and distance to climb": totals from sea level, one table per weight. */
export interface ClimbTfdExtract {
  tables: {
    weight: number | null;
    page: number;
    printedPage: string | null;
    source: 'table' | 'graph';
    altitudes: (number | null)[]; // lowest first
    time: PohCell[]; // minutes, one per altitude
    fuel: PohCell[]; // gallons
    dist: PohCell[]; // nautical miles
  }[];
  /** "Add 1.1 gallons of fuel for engine start, taxi and takeoff allowance." */
  startTaxiGal: PohValue;
  /** "Increase time, fuel and distance by 10% for each 10 °C above standard temperature." */
  hotPctPer10C: PohValue;
  conditions: string;
  problems: string[];
}

export interface PohCruiseCell {
  pct: PohCell;
  ktas: PohCell;
  gph: PohCell;
}

/** Cruise performance: rows of altitude and RPM, with % power, KTAS and GPH at each temperature column. */
export interface CruiseExtract {
  weight: number | null;
  page: number;
  printedPage: string | null;
  /** Temperature columns as °C from standard, e.g. −20, 0, 20. */
  isaDevs: (number | null)[];
  rows: { altitude: number | null; rpm: number | null; /** Manifold pressure (constant-speed propeller), else null. */ mp: number | null; page: number; cells: PohCruiseCell[] }[];
  conditions: string;
  problems: string[];
}

export interface PohSpeed {
  name: string; // "VNE"
  kias: PohValue;
  note: string;
}

export interface LimitsExtract {
  maxRampWeight: PohValue;
  maxTakeoffWeight: PohValue;
  maxLandingWeight: PohValue;
  /** Utility category weights, when the POH has a utility category. */
  utilityRampWeight: PohValue;
  utilityTakeoffWeight: PohValue;
  utilityLandingWeight: PohValue;
  /** Va at its weight (usually max weight). */
  va: PohValue;
  vaWeight: PohValue;
  /** Va at several weights, when the POH gives a table. */
  vaTable: { weight: PohValue; va: PohValue }[];
  speeds: PohSpeed[];
  problems: string[];
}

export interface PohPoint {
  weight: PohValue;
  cg: PohValue; // inches aft of datum
}

export interface EnvelopeExtract {
  /** Corners in order around the shape. */
  normal: PohPoint[];
  utility: PohPoint[];
  notes: string;
  problems: string[];
}

export interface PohStation {
  name: string;
  arm: PohValue;
  maxWeight: PohValue;
  /** e.g. "arm range 34–46 in". */
  note: string;
}

export interface PohTank {
  name: string;
  usableGal: PohValue;
  arm: PohValue;
}

export interface PohCombinedLimit {
  name: string;
  stations: string[]; // station names
  maxWeight: PohValue;
}

export interface LoadingExtract {
  /** From this aircraft's weight & balance record, if one of the pages is. */
  emptyWeight: PohValue;
  emptyArm: PohValue;
  emptyMoment: PohValue;
  emptyMomentUnit: 'lb-in' | 'lb-in/1000';
  stations: PohStation[];
  fuelTanks: PohTank[];
  combinedLimits: PohCombinedLimit[];
  problems: string[];
}

export interface PohSectionData {
  takeoff: DistanceExtract;
  landing: DistanceExtract;
  climb: ClimbExtract;
  climbTfd: ClimbTfdExtract;
  cruise: CruiseExtract;
  limits: LimitsExtract;
  envelope: EnvelopeExtract;
  loading: LoadingExtract;
}

export interface PohExtractRequest {
  section: PohSection;
  pages: PohPageImage[];
}

export interface PohExtractResult<K extends PohSection = PohSection> {
  section: K;
  data: PohSectionData[K];
}

// ---------- Drafts: an import waiting for you to check it ----------

export interface PohDraftSection<T = PohSectionData[PohSection]> {
  data: T;
  /** The PDF pages this part was read from. */
  pages?: number[];
  verified: boolean;
  verifiedAt: string | null;
  /** Things you changed by hand, so the review can show them. */
  edited: string[];
}

export type PohDraftSections = { [K in PohSection]?: PohDraftSection<PohSectionData[K]> };

export interface PohDraft {
  id: string;
  aircraftId: string;
  fileName: string;
  pages: number[];
  sections: PohDraftSections;
  createdAt: string;
  updatedAt: string;
}
