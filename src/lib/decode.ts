// Turns the API's weather fields into plain English.
import type { CloudLayer, Metar, TafPeriod } from './api';

// ---------- Small helpers ----------

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

/** "10+", "6+", "1 1/2", "1/2", "P6SM", 3 → a number of statute miles. */
export function parseVisibility(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  const s = v.replace(/SM$/i, '').replace(/^[PM]/i, '').replace('+', '').trim();
  let total = 0;
  for (const part of s.split(/\s+/)) {
    if (part.includes('/')) {
      const [a, b] = part.split('/').map(Number);
      if (!b) return null;
      total += a / b;
    } else {
      const n = Number(part);
      if (Number.isNaN(n)) return null;
      total += n;
    }
  }
  return total;
}

/** True when visibility was reported as "or more" (10+, 6+, P6SM). */
const isPlus = (v: number | string | null | undefined) => typeof v === 'string' && /\+|^P/i.test(v);

/** Lowest broken, overcast or obscured layer, in feet. null = no ceiling. */
export function ceilingFt(clouds: CloudLayer[], vertVis?: number | null): number | null {
  const bases = clouds
    .filter((c) => ['BKN', 'OVC', 'OVX', 'VV'].includes(c.cover) && c.base !== null)
    .map((c) => c.base as number);
  if (vertVis) bases.push(vertVis);
  return bases.length ? Math.min(...bases) : null;
}

/** Unix seconds → "1853Z". */
export function zTime(sec: number): string {
  const d = new Date(sec * 1000);
  return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z`;
}

/** Unix seconds → "18–21Z" (or "1830–2100Z" when not on the hour). */
export function zRange(from: number, to: number): string {
  const a = zTime(from).slice(0, -1);
  const b = zTime(to).slice(0, -1);
  if (a.endsWith('00') && b.endsWith('00')) return `${a.slice(0, 2)}–${b.slice(0, 2)}Z`;
  return `${a}–${b}Z`;
}

export const hPaToInHg = (hPa: number) => hPa * 0.0295300;

// ---------- Plain-English pieces ----------

export function describeWind(wdir: Metar['wdir'], wspd: number | null, wgst: number | null): string {
  if (wspd === null) return 'Not reported';
  if (wspd === 0) return 'Calm';
  const from = wdir === 'VRB' || wdir === null ? 'Variable' : `From ${String(wdir).padStart(3, '0')}°`;
  return `${from} at ${wspd} kt${wgst ? `, gusting ${wgst}` : ''}`;
}

export function describeVisibility(v: number | string | null): string {
  const sm = parseVisibility(v);
  if (sm === null) return 'Not reported';
  const miles = sm < 1 ? `${sm} mile` : `${sm} miles`;
  return isPlus(v) ? `${miles} or more` : miles;
}

const COVER: Record<string, string> = {
  FEW: 'Few clouds',
  SCT: 'Scattered clouds',
  BKN: 'Broken clouds',
  OVC: 'Overcast',
  OVX: 'Sky obscured',
  VV: 'Sky obscured',
};

export function describeClouds(clouds: CloudLayer[], vertVis?: number | null): string {
  if (vertVis) return `Sky obscured, vertical visibility ${fmt(vertVis)} ft`;
  const layers = clouds.filter((c) => COVER[c.cover]);
  if (!layers.length) return 'Clear';
  return layers
    .map((c) => `${COVER[c.cover]}${c.base !== null ? ` at ${fmt(c.base)} ft` : ''}`)
    .join(', ');
}

export function describeCeiling(ceiling: number | null): string {
  return ceiling === null ? 'None' : `${fmt(ceiling)} ft`;
}

// Weather codes like "-TSRA BR" → "light thunderstorm with rain, mist"
const WX: Record<string, string> = {
  MI: 'shallow', PR: 'partial', BC: 'patches of', DR: 'low drifting', BL: 'blowing',
  SH: 'showers of', TS: 'thunderstorm with', FZ: 'freezing',
  DZ: 'drizzle', RA: 'rain', SN: 'snow', SG: 'snow grains', IC: 'ice crystals', PL: 'ice pellets',
  GR: 'hail', GS: 'small hail', UP: 'unknown precipitation',
  BR: 'mist', FG: 'fog', FU: 'smoke', VA: 'volcanic ash', DU: 'dust', SA: 'sand', HZ: 'haze', PY: 'spray',
  PO: 'dust whirls', SQ: 'squalls', FC: 'funnel cloud', SS: 'sandstorm', DS: 'duststorm',
};

function describeOneWx(code: string): string {
  let s = code;
  let prefix = '';
  if (s.startsWith('-')) { prefix = 'light '; s = s.slice(1); }
  else if (s.startsWith('+')) { prefix = 'heavy '; s = s.slice(1); }
  let nearby = false;
  if (s.startsWith('VC')) { nearby = true; s = s.slice(2); }
  const words: string[] = [];
  for (let i = 0; i < s.length; i += 2) words.push(WX[s.slice(i, i + 2)] ?? s.slice(i, i + 2));
  // "thunderstorm with" on its own (just "TS") reads better as "thunderstorm".
  let text = words.join(' ').replace(/ (with|of)$/, '');
  if (nearby) text += ' nearby';
  return prefix + text;
}

export function describeWeather(wx: string | null): string | null {
  if (!wx || !wx.trim()) return null;
  const text = wx.trim().split(/\s+/).map(describeOneWx).join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ---------- Whole reports ----------

export interface DecodedMetar {
  wind: string;
  visibility: string;
  weather: string | null;
  clouds: string;
  ceiling: string;
  tempDew: string;
  altimeter: string;
  observed: string;
}

export function decodeMetar(m: Metar): DecodedMetar {
  return {
    wind: describeWind(m.wdir, m.wspd, m.wgst),
    visibility: describeVisibility(m.visib),
    weather: describeWeather(m.wxString),
    clouds: describeClouds(m.clouds ?? [], m.vertVis),
    ceiling: describeCeiling(ceilingFt(m.clouds ?? [], m.vertVis)),
    tempDew: m.temp !== null && m.dewp !== null ? `${Math.round(m.temp)}°C / ${Math.round(m.dewp)}°C` : 'Not reported',
    altimeter: m.altim ? `${hPaToInHg(m.altim).toFixed(2)} inHg` : 'Not reported',
    observed: zTime(m.obsTime),
  };
}

/** "From 1800Z", "Temporarily 02–06Z", "30% chance 02–06Z", "Becoming 21–23Z". */
export function tafPeriodTitle(p: TafPeriod): string {
  const range = zRange(p.timeFrom, p.timeTo);
  switch (p.fcstChange) {
    case 'TEMPO': return `Temporarily ${range}`;
    case 'BECMG': return `Becoming ${range}`;
    case 'PROB': return `${p.probability ?? ''}% chance ${range}`;
    default: return range;
  }
}

/** One TAF period as a short sentence. Missing parts are left out. */
export function describeTafPeriod(p: TafPeriod): string {
  const parts: string[] = [];
  if (p.wspd !== null) parts.push(`Wind ${describeWind(p.wdir, p.wspd, p.wgst).replace(/^From /, '').toLowerCase()}`);
  if (p.visib !== null) parts.push(`visibility ${describeVisibility(p.visib)}`);
  const wx = describeWeather(p.wxString);
  if (wx) parts.push(wx.toLowerCase());
  if (p.clouds?.length || p.vertVis) parts.push(describeClouds(p.clouds ?? [], p.vertVis).toLowerCase());
  const text = parts.join(', ');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'No change';
}
