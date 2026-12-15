// NOTAMs in plain English: spells out the common FAA contractions, sorts by
// what matters most for a flight, and writes times in your local time zone.
// Anything not in the list below is left exactly as written; nothing is guessed.
// Single letters (taxiway E, N...) are never expanded, so taxiway names stay names.
import type { Notam } from './apiTypes';

// Multi-word contractions first, so "AD AP" isn't read as two words.
const PHRASES: [RegExp, string][] = [
  [/\bAD AP\b/g, 'airport'],
  [/\bOBST LGT\b/g, 'obstacle light'],
  [/\bNOT AVBL\b/g, 'not available'],
  [/\bU\/S\b/g, 'out of service'],
  [/\bOUT OF SERVICE\b/g, 'out of service'],
  [/\bRTS\b/g, 'returned to service'],
];

const WORDS: Record<string, string> = {
  ABN: 'airport beacon', ABV: 'above', ACFT: 'aircraft', ACT: 'active', AD: 'aerodrome', ADJ: 'adjacent',
  AGL: 'above ground', ALS: 'approach lights', ALT: 'altitude', ALTN: 'alternate', AMDT: 'amendment', AP: 'airport',
  APCH: 'approach', APN: 'apron', ARPT: 'airport', ASOS: 'ASOS', ATIS: 'ATIS', AVBL: 'available', AWOS: 'AWOS',
  BCN: 'beacon', BLW: 'below', BTN: 'between', CL: 'centerline', CLSD: 'closed', CONC: 'concrete', CONST: 'construction',
  CTC: 'contact', DALGT: 'daylight', DCMSND: 'decommissioned', DLY: 'daily', DME: 'DME', DSPLCD: 'displaced',
  EXC: 'except', FAC: 'facility', FICON: 'field condition', FLW: 'following', FREQ: 'frequency', FRI: 'Friday',
  GP: 'glide path', GS: 'glideslope', HEL: 'helicopter', HIRL: 'high-intensity runway lights', HR: 'hours', IAP: 'instrument approach',
  ILS: 'ILS', INOP: 'inoperative', INTL: 'international', LGT: 'light', LGTD: 'lighted', LGTS: 'lights', LOC: 'localizer',
  MAINT: 'maintenance', MALSR: 'approach lights (MALSR)', MIRL: 'medium-intensity runway lights', MON: 'Monday', MSL: 'above sea level',
  NDB: 'NDB', NM: 'NM', NML: 'normal', OBST: 'obstacle', OPN: 'open', OPR: 'operating', OPS: 'operations', OTS: 'out of service',
  PAPI: 'PAPI', PERM: 'permanent', PPR: 'prior permission required', PROC: 'procedure', RCL: 'runway centerline lights',
  REIL: 'runway end identifier lights', REQ: 'required', RMNDR: 'remainder', RNAV: 'RNAV', RWY: 'runway',
  SAT: 'Saturday', SFC: 'surface', SN: 'snow', SUN: 'Sunday', SVC: 'service', TDZ: 'touchdown zone', TFC: 'traffic', TFR: 'TFR',
  THR: 'threshold', THU: 'Thursday', TUE: 'Tuesday', TWR: 'tower', TWY: 'taxiway', TWYS: 'taxiways', UAS: 'drone (UAS)',
  UNL: 'unlimited', UNLGTD: 'unlit', VASI: 'VASI', VOR: 'VOR', WED: 'Wednesday', WEF: 'from', WI: 'within', WIP: 'work in progress',
};

// Plain English words FAA writes in capitals; shown in lower case so the sentence reads naturally.
const LOWER = new Set(['AND', 'OR', 'OF', 'TO', 'FOR', 'THE', 'AT', 'ON', 'BY', 'AS', 'AN', 'IS', 'NOT', 'SIDE', 'EAST', 'WEST', 'NORTH', 'SOUTH',
  'CHANGED', 'AREA', 'DEFINED', 'RADIUS', 'FLAGGED', 'TOWER', 'CRANE', 'CLOSED', 'END', 'ONLY', 'WITH', 'FROM', 'ALL', 'LEFT', 'RIGHT', 'CENTER']);

export type NotamCategory = 'Airport closed' | 'Runway closed' | 'Runway' | 'Taxiway' | 'Lighting' | 'Airspace' | 'Tower' | 'Approach' | 'Obstacle' | 'Other';

/** Lower number = more important. */
const RANK: Record<NotamCategory, number> = {
  'Airport closed': 0, 'Runway closed': 1, Runway: 2, Taxiway: 3, Lighting: 4, Airspace: 5, Tower: 6, Approach: 7, Obstacle: 8, Other: 9,
};

/** The NOTAM's own words, without the "!HOU 10/123 HOU" header or the YYMMDDHHMM time range at the end. */
export function notamBody(text: string): string {
  return text
    .replace(/^!\S+\s+\d{1,2}\/\d{3,4}\s+\S+\s+/, '')
    .replace(/\s*\d{10}(EST)?\s*-\s*(\d{10}(EST)?|PERM)\s*$/, '')
    .trim();
}

export function categorize(text: string): NotamCategory {
  const b = ` ${notamBody(text).toUpperCase()} `;
  const has = (re: RegExp) => re.test(b);
  if (has(/\bTFR\b|\bAIRSPACE\b|FLIGHT RESTRICTION|\bUAS\b|\bSECURITY\b|\bPARACHUTE|\bAEROBATIC/)) return 'Airspace';
  if (has(/\bOBST\b(?! LGT)|\bCRANE\b/) && !has(/\bRWY\b|\bTWY\b/)) return 'Obstacle';
  if (has(/\bLGTS?\b|\bLGTD\b|\bALS\b|\bMALSR?\b|\bPAPI\b|\bVASI\b|\bREIL\b|\b[HM]IRL\b|\bBCN\b|\bABN\b|\bRCL\b/)) return 'Lighting';
  if (has(/\b(AD AP|AD|AP|ARPT)\s+CLSD\b/) && !has(/\bRWY\b|\bTWY\b/)) return 'Airport closed';
  if (has(/\bRWY\b/)) return has(/\bCLSD\b/) && !has(/\bTWY\b/) ? 'Runway closed' : 'Runway';
  if (has(/\bTWYS?\b|\bAPN\b|\bAPRON\b/)) return 'Taxiway';
  if (has(/\bTWR\b|\bATCT\b|\bATIS\b|\bCLNC\b|\bFREQ\b/)) return 'Tower';
  if (has(/\bIAP\b|\bILS\b|\bLOC\b|\bGS\b|\bRNAV\b|\bVOR\b|\bNDB\b|\bDME\b|\bGPS\b|\bAPCH\b|\bPROC\b/)) return 'Approach';
  if (has(/\bOBST\b/)) return 'Obstacle';
  return 'Other';
}

/** Spells out the contractions it knows; everything else is kept as written. */
export function plainText(text: string): string {
  let s = notamBody(text);
  for (const [re, word] of PHRASES) s = s.replace(re, word);
  // A navaid's id ("ACT VOR" is the Waco VOR, not "active VOR") stays as it is.
  const kept: string[] = [];
  s = s.replace(/\b[A-Z]{2,3}(?=\s+(?:VORTAC|VOR\/DME|VOR|TACAN|NDB|DME)\b)/g, (w) => `\u0001${kept.push(w) - 1}\u0001`);
  s = s.replace(/\b[A-Z]{1,7}\b/g, (w) => WORDS[w] ?? (LOWER.has(w) ? w.toLowerCase() : w));
  s = s.replace(/\u0001(\d+)\u0001/g, (_, k: string) => kept[Number(k)]);
  s = s.replace(/\s+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** e.g. "Mon 20 Oct, 9:00 AM CDT" in this device's time zone. */
export function localTime(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone })
    .replace(/^(\w{3}), (\w{3}) (\d+),/, '$1 $3 $2,');
}

/** "In effect until …", "From … until …", or "Permanent", in local time. */
export function whenText(n: Notam, now = Date.now(), timeZone?: string): string {
  const start = n.start ? new Date(n.start).getTime() : NaN;
  const endYear = n.end ? new Date(n.end).getUTCFullYear() : NaN;
  const perm = !n.end || endYear >= 9000;
  const until = perm ? '' : `until ${localTime(n.end!, timeZone)}${n.estimated ? ' (estimated)' : ''}`;
  const future = !Number.isNaN(start) && start > now;
  const parts = [future ? `From ${localTime(n.start!, timeZone)}${perm ? ', permanent' : ` ${until}`}` : perm ? 'In effect, permanent' : `In effect ${until}`];
  if (n.schedule) parts.push(`Schedule (Zulu): ${n.schedule}`);
  return parts.join(' · ');
}

/** "Up to date as of Tue 20 Oct, 3:42 PM CDT (6 min ago)" */
export function asOfText(iso: string, now = Date.now(), timeZone?: string): string {
  const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  const ago = mins < 1 ? 'just now' : mins < 90 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} hours ago` : `${Math.round(mins / 1440)} days ago`;
  return `Up to date as of ${localTime(iso, timeZone)} (${ago})`;
}

/** NOTAMs not updated for this long get an amber warning. */
export const NOTAM_OLD_MS = 60 * 60_000;

/** Most important first; ties keep the FAA's order. */
export function sortNotams(list: Notam[]): Notam[] {
  return list.map((n, i) => ({ n, i, r: RANK[categorize(n.text)] })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.n);
}
