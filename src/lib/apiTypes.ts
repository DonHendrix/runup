// Shapes the app and the Worker send each other. Used on both sides.

export interface Notam {
  id: string;
  icao: string;
  text: string; // raw NOTAM text
  number?: string; // e.g. "10/108"
  start?: string; // ISO time it takes effect
  end?: string; // ISO time it ends (may be estimated)
  estimated?: boolean; // the end time is an estimate ("EST")
  schedule?: string; // e.g. "DAILY 0500-1900"
}

/** An airspace NOTAM near the route (TFR, drone area, parachute jumping...). */
export interface RouteNotam extends Notam {
  offRouteNm: number; // 0 = the route goes through it
  alongNm: number; // how far after departure
  direction: string; // which side, e.g. "north", or "on the route"
  /** Placed from a navaid ("3NM RADIUS OF ACT VOR"): that navaid's id. The position is worked out, so approximate. */
  placedFrom?: string;
  /** Its shape, for TFRs only (for the map, and when the TFR list isn't available). */
  shape?: TfrArea['shape'];
}

/** One area of a TFR: its shape, floor and ceiling, and (when it has its own) its times. */
export interface TfrArea {
  /** A circle (c = [lat, lon], r = NM) or a polygon (p = points [lat, lon]). */
  shape: { c?: [number, number]; r?: number; p?: [number, number][] };
  floorFt: number; // 0 = the surface
  floorRef: 'AGL' | 'MSL';
  ceilingFt: number | null; // null = no top given (unlimited)
  ceilingRef: 'AGL' | 'MSL';
  start?: string; // ISO; else the TFR's own times
  end?: string;
}

/** A temporary flight restriction (from tfr.faa.gov, or a TFR NOTAM when that isn't available). */
export interface Tfr {
  id: string; // the FDC NOTAM number, "6/1870"
  type: string; // VIP, SECURITY, HAZARDS, SPACE OPERATIONS, ...
  description: string; // "Middleburg, VA, Saturday, October 24, 2026 ... Local"
  purpose?: string; // "Temporary flight restrictions for VIP Movement"
  start?: string; // ISO time it takes effect
  end?: string; // ISO time it ends (none = until further notice)
  areas: TfrArea[];
  /** The NOTAM text, when the TFR came from the NOTAM copy. */
  text?: string;
}

/** A TFR near the route: how far off it is (0 = the route goes through it) and where along the route. */
export interface RouteTfr extends Tfr {
  offRouteNm: number;
  alongNm: number;
  direction: string;
}

export interface TfrResult {
  /** ok = from tfr.faa.gov; notams = tfr.faa.gov unavailable, so from the TFR NOTAMs in the NOTAM copy; error = none available. */
  status: 'ok' | 'notams' | 'error';
  message: string;
  /** Up to date as of (ISO). */
  asOf?: string;
  widthNm: number;
  tfrs: RouteTfr[];
}

/** A NOTAM about a navaid itself (VOR out of service, DME unusable...). */
export interface NavaidNotam extends Notam {
  navaid: string;
}

/** A navaid near the route, for its NOTAMs (and to place NOTAMs given from it). */
export interface RouteNavaid {
  id: string;
  lat: number;
  lon: number;
}

/** The straight line from departure to destination, and how far either side to look. */
export interface RouteLine {
  from: { lat: number; lon: number };
  to: { lat: number; lon: number };
  widthNm: number;
  /** With waypoints: every point in order, departure to destination (the legs). */
  path?: { lat: number; lon: number }[];
  /** VORs and NDBs near the route (and any you used as waypoints). */
  navaids?: RouteNavaid[];
}

export interface NotamResult {
  /**
   * ok = real NOTAMs from the FAA (production).
   * test = from the FAA's test environment: sample data, not for flight.
   * stale = real NOTAMs, but updates from the FAA have stopped for over an hour.
   * not_connected = no FAA key yet; error = no NOTAMs available.
   */
  status: 'ok' | 'test' | 'stale' | 'not_connected' | 'error';
  message: string;
  notams: Notam[];
  /** The NOTAMs are up to date as of this time (ISO). */
  asOf?: string;
  /** Airspace NOTAMs along the route, nearest the departure first (only when a route was given). */
  route?: { widthNm: number; notams: RouteNotam[]; /** How many legs were searched (1 = direct). */ legs?: number };
  /** NOTAMs for the navaids near the route (only when navaids were given): which were checked, and what was found. */
  navaids?: { ids: string[]; notams: NavaidNotam[] };
}

/** What the app sends for the AI summary. */
export interface SummaryStation {
  icao: string;
  role: 'Departure' | 'Destination';
  name?: string;
  elevationFt: number | null;
  metar: string | null; // raw
  taf: string | null; // raw
  /** Plain-English decoded lines, e.g. "Ceiling 3,200 ft (OVC)". */
  decoded: string[];
  /** "Runway 22: 17 kt crosswind from the right (gusts), 6 kt headwind" */
  runwayWinds: string[];
  densityAltitudeFt: number | null;
  category: string | null;
}

export interface SummaryRequest {
  route: { from: string; to: string; distanceNm: number | null; courseTrue: number | null; via?: string[] };
  stations: SummaryStation[];
  minimums: { ceilingFt: number; visibilitySm: number; maxCrosswindKt: number; maxGustKt: number };
  /** The app's own GO / CAUTION / NO-GO findings, so the summary doesn't contradict them. */
  findings: string[];
  aircraft: string | null; // "N101RU Cessna 172S, 2,410 lb takeoff, W&B OK"
  /** For NOTAMs along the route. */
  routeLine?: RouteLine | null;
  /** Forecast at the pilot's departure/arrival times, the trend, and alternates (plain lines). */
  tripWeather?: string[];
  /** Every altitude at every power setting, worked out by the app, for Claude to pick one. */
  altitudeOptions?: AltitudeOptions | null;
}

/** One altitude at one power setting, with the app's own numbers. */
export interface AltitudeChoice {
  /** "9500/2400" or "9500/2300/23" (altitude / RPM / MP). */
  id: string;
  altitudeFt: number;
  rpm: number;
  mp: number | null;
  timeMin: number;
  tripGal: number;
  /** Fuel left at landing, gallons and minutes at cruise burn. */
  landingGal: number;
  landingMin: number;
  /** The app's fuel check: fail = under your reserve or the legal minimum. */
  fuel: 'ok' | 'caution' | 'fail';
  headwindKt: number; // negative = tailwind
  groundSpeedKt: number;
  tasKt: number;
  gph: number;
  pctPower: number | null;
  windText: string; // "226° at 23 kt, 8 °C" or "no wind data"
}

export interface AltitudeOptions {
  fuelOnBoardGal: number;
  reserveMin: number;
  maxAltitudeFt: number;
  options: AltitudeChoice[];
}

/** Claude's pick: one id from the list, and why. */
export interface AltitudePickResult {
  id: string;
  reason: string;
}

export interface SummaryResult {
  status: 'ok' | 'unavailable';
  text: string; // the summary, or why it's unavailable
  model: string | null;
  notams: NotamResult;
  createdAt: string;
  /** Only when altitude options were sent. null = Claude gave no usable pick. */
  altitudePick?: AltitudePickResult | null;
  /** Desktop app with no AI chosen: the summary card is hidden. */
  off?: boolean;
}

/** One row in History. */
export interface BriefingListItem {
  id: string;
  createdAt: string;
  route: string;
  level: string;
  tailNumber: string | null;
  decision: string;
}
