// POH import: Claude finds the pages with the data, then copies the numbers off them.
//
// Claude is told to copy, never to calculate, and to leave a number blank (with a
// reason) whenever it isn't sure. Nothing it returns is saved into an aircraft:
// the app shows it to you next to the page, and only what you mark Verified is used.
import Anthropic from '@anthropic-ai/sdk';
import { HttpError } from './db';
import {
  NOT_IN_POH, POH_SECTIONS, POH_SECTION_LABEL,
  type ClimbExtract, type ClimbTfdExtract, type CruiseExtract, type DistanceExtract, type EnvelopeExtract, type LimitsExtract, type LoadingExtract, type PohCell,
  type PohExtractRequest, type PohGrid, type PohPageImage, type PohPagePick, type PohPoint, type PohScanRequest, type PohSection,
  type PohSectionData, type PohSource, type PohValue,
} from '../src/lib/pohTypes';

export interface PohEnv {
  ANTHROPIC_API_KEY?: string;
  AI_MODEL?: string;
}

/** What each section is, for the page finder. */
const LOOK_FOR: Record<PohSection, string> = {
  takeoff: 'the TAKEOFF DISTANCE table or chart (ground roll and total distance over a 50 ft obstacle, by pressure altitude and temperature, often one table per weight), together with the notes under it (headwind, tailwind and grass corrections)',
  landing: 'the LANDING DISTANCE table or chart (ground roll and total distance over a 50 ft obstacle, by pressure altitude and temperature), together with its notes (wind and grass corrections)',
  climb: 'the MAXIMUM RATE OF CLIMB table or chart (feet per minute by pressure altitude and temperature, for takeoff or climb configuration)',
  climbTfd: 'the TIME, FUEL AND DISTANCE TO CLIMB table (minutes, gallons and nautical miles from sea level to each pressure altitude), together with its notes (fuel for start, taxi and takeoff; increase for temperature above standard)',
  cruise: 'the CRUISE PERFORMANCE table (by pressure altitude and RPM: % brake horsepower, KTAS and GPH, usually at 20 °C below standard, standard and 20 °C above standard); it often runs over two pages',
  limits: 'the WEIGHT LIMITS (maximum ramp, takeoff and landing weight, for normal and utility category) and the AIRSPEED LIMITATIONS (VNE, VNO, VFE, maneuvering speed Va, usually with Va at several weights), normally in Section 2',
  envelope: 'the CENTER OF GRAVITY LIMITS or CG envelope (the weight and CG corner values, or the chart of the envelope), for normal and utility category, normally in Section 2 or 6',
  loading: 'the LOADING ARRANGEMENTS / station arms (seats, baggage areas and their maximum weights), the FUEL capacity and arm (usable fuel), combined baggage limits, and this aircraft\'s own WEIGHT AND BALANCE RECORD (basic empty weight, arm, moment), normally in Section 6',
};

export const MAX_SCAN_TEXT = 350_000; // characters of page text in one scan
export const MAX_SCAN_IMAGES = 100;
export const MAX_EXTRACT_PAGES = 10;
const MAX_IMAGE_B64 = 3_000_000; // one page picture, base64

// ---------- Talking to Claude ----------

/** A plain reason, never the raw error. */
function reason(e: unknown): string {
  if (e instanceof Anthropic.APIError) {
    if (e.status === 401) return 'the API key was rejected (expired or wrong)';
    if (e.status === 402) return 'the Claude account is out of credits';
    if (e.status === 403) return 'the API key isn’t allowed to use this model';
    if (e.status === 413) return 'the pages are too large to send; try fewer pages';
    if (e.status === 429) return 'too many requests right now; try again in a minute';
    if ((e.status ?? 0) >= 500) return 'Claude is having trouble right now';
    if (e.status === 400) return 'Claude couldn’t read what was sent';
  }
  if (e instanceof Anthropic.APIConnectionError) return 'couldn’t reach Claude';
  return 'something went wrong';
}

/** Thrown when Claude can't be used; the request is given back to your daily count. */
export class ClaudeFailed extends HttpError {
  constructor(why: string) {
    super(502, `Claude couldn’t do this: ${why}.`);
  }
}

type Content = Anthropic.MessageParam['content'];

async function askForJson<T>(env: PohEnv, client: Anthropic | undefined, system: string, content: Content, schema: Record<string, unknown>, effort: 'low' | 'medium', maxTokens: number): Promise<T> {
  if (!env.ANTHROPIC_API_KEY && !client) throw new HttpError(503, 'POH import isn’t available: no Claude API key set up yet.');
  const anthropic = client ?? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 180_000 });
  let msg: Anthropic.Message;
  try {
    msg = await anthropic.messages.create({
      model: env.AI_MODEL || 'claude-sonnet-5-5',
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content }],
      output_config: { effort, format: { type: 'json_schema', schema } },
    });
  } catch (e) {
    throw new ClaudeFailed(reason(e));
  }
  if (msg.stop_reason === 'refusal') throw new ClaudeFailed('the request was declined');
  if (msg.stop_reason === 'max_tokens') throw new ClaudeFailed('the answer was too long; try fewer pages');
  const text = msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ClaudeFailed('the answer wasn’t in the expected form');
  }
}

// JSON schema helpers (structured outputs need every field listed and no extras).
const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const arr = (items: unknown) => ({ type: 'array', items });
const str = { type: 'string' };
const int = { type: 'integer' };
const nullable = (t: Record<string, unknown>) => ({ anyOf: [t, { type: 'null' }] });
const num = { type: 'number' };

// ---------- 1. Scan: which pages hold the data ----------

const SCAN_SYSTEM = `You help a pilot import data from an aircraft Pilot's Operating Handbook (POH) or weight and balance record.
You are given each page of a PDF, labelled with its PDF page number. Find the pages that contain the data asked for.
- Use the PDF page numbers from the labels, not the page numbers printed in the POH.
- List the most likely pages first. At most 6 pages per kind of data, except "cruise": list every page of the cruise performance table (it often has one or two pages per altitude, up to 16 pages).
- A table often runs onto the next page, or its notes are on the next page: include that page too.
- If you aren't sure a page has it, you may include it, and say so in "contains".
- "contains": a few plain words on what the page shows, e.g. "Short field takeoff distance table, 2550, 2400 and 2200 lb, with wind and grass notes".
- "note": one short plain sentence for the pilot. Say if something wasn't found, or if the pages were hard to read. Otherwise an empty string.`;

const SCAN_SCHEMA = obj({
  picks: arr(obj({ page: int, section: { type: 'string', enum: POH_SECTIONS }, contains: str })),
  note: str,
});

function checkWanted(wanted: unknown): PohSection[] {
  const list = Array.isArray(wanted) ? wanted.filter((w): w is PohSection => POH_SECTIONS.includes(w as PohSection)) : [];
  if (!list.length) throw new HttpError(400, 'Say which data to look for');
  return [...new Set(list)];
}

function checkImages(images: unknown, max: number, pageCount: number): PohPageImage[] {
  if (!Array.isArray(images) || !images.length) throw new HttpError(400, 'No page pictures were sent');
  if (images.length > max) throw new HttpError(400, `At most ${max} pages at a time`);
  return images.map((i) => {
    const page = Number(i?.page);
    const jpeg = typeof i?.jpeg === 'string' ? i.jpeg : '';
    if (!Number.isInteger(page) || page < 1 || page > pageCount) throw new HttpError(400, 'A page number is out of range');
    if (!jpeg || jpeg.length > MAX_IMAGE_B64 || !/^[A-Za-z0-9+/=]+$/.test(jpeg.slice(0, 200))) throw new HttpError(400, `The picture of page ${page} is missing or too large`);
    return { page, jpeg };
  });
}

function pageImages(images: PohPageImage[]): Exclude<Content, string> {
  return images.flatMap((i) => [
    { type: 'text' as const, text: `PDF page ${i.page}:` },
    { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: i.jpeg } },
  ]);
}

export async function scanPoh(env: PohEnv, body: PohScanRequest, client?: Anthropic): Promise<{ picks: PohPagePick[]; note: string }> {
  const wanted = checkWanted(body?.wanted);
  const pageCount = Number(body?.pageCount);
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 2000) throw new HttpError(400, 'The PDF’s page count is missing');
  const ask = `Find these:\n${wanted.map((w) => `- section "${w}": ${LOOK_FOR[w]}`).join('\n')}\n\nThe file is "${String(body.fileName ?? '').slice(0, 120)}", ${pageCount} pages.`;

  let content: Content;
  if (Array.isArray(body.text) && body.text.length) {
    let total = 0;
    const pages = body.text.map((t) => {
      const page = Number(t?.page);
      if (!Number.isInteger(page) || page < 1 || page > pageCount) throw new HttpError(400, 'A page number is out of range');
      const text = String(t?.text ?? '').replace(/\s+/g, ' ').trim();
      total += text.length;
      return `=== PDF page ${page} ===\n${text || '(no text on this page; it may be a picture or chart)'}`;
    });
    if (total > MAX_SCAN_TEXT) throw new HttpError(413, 'Too much page text in one scan');
    content = `${ask}\n\n${pages.join('\n\n')}`;
  } else {
    content = [{ type: 'text', text: ask }, ...pageImages(checkImages(body?.images, MAX_SCAN_IMAGES, pageCount))];
  }

  const r = await askForJson<{ picks: PohPagePick[]; note: string }>(env, client, SCAN_SYSTEM, content, SCAN_SCHEMA, 'low', 4000);
  // Keep only sensible answers: real pages, sections that were asked for, no repeats.
  const seen = new Set<string>();
  const picks = (r.picks ?? []).filter((p) => {
    const key = `${p.section}/${p.page}`;
    const ok = Number.isInteger(p.page) && p.page >= 1 && p.page <= pageCount && wanted.includes(p.section) && !seen.has(key);
    seen.add(key);
    return ok;
  }).map((p) => ({ page: p.page, section: p.section, contains: String(p.contains ?? '').slice(0, 300) }));
  return { picks, note: String(r.note ?? '').slice(0, 500) };
}

// ---------- 2. Extract: copy the numbers ----------

const RULES = `You copy data from pictures of pages of an aircraft Pilot's Operating Handbook (POH) or weight and balance record.
A pilot will check every number you give against the page before it is used for flight planning, so accuracy matters more than completeness.

Rules for every number:
- Copy each number exactly as printed. Never calculate, convert, interpolate, extrapolate, round or fill in a value.
- If a number is unreadable, cut off, blurred, hidden, or you are not completely sure of it, set "v" to null and say why in "why" (for example "smudged, looks like 1385 or 1365"). A blank is always better than a guess.
- If the pages simply don't give a value, set "v" to null and "why" to "${NOT_IN_POH}".
- If a number is clear, set "why" to null.
- "page" is the PDF page number from the label before each picture, not the page number printed on the POH page.
- "source": "table" when printed in a table, "text" when printed in a sentence, list or label, "graph" when you read it off a chart (an estimate; only give one when you can read the chart at that point reasonably well, and prefer numbers printed on the chart).
- "problems": short plain sentences about anything that looks wrong or that you couldn't read. Empty if none.`;

const GRID_RULES = `
Tables:
- Make one grid per weight. If the table has only one weight, give that weight; null if it gives none.
- "altitudes": pressure altitude in feet, lowest first ("S.L." or "Sea Level" is 0). "temps": degrees C, coldest first. Use null for a heading you can't read.
- Each table is [row][column], rows in the order of "altitudes" and columns in the order of "temps".
- A cell printed as dashes ("- - -", "—") or left empty on the page means the POH gives no figure there (usually hot, high conditions). Set "v" to null and "why" to "${NOT_IN_POH}". Never fill it from the cells around it.
- "printedPage" is the page number printed on the POH page (e.g. "5-12"), or null if you can't see one.
- Grid "source" is "table" or "graph".
- "conditions": the conditions the table is for, in the POH's words (flaps, power, technique, runway, wind, climb speed).`;

const SECTION_RULES: Record<PohSection, string> = {
  takeoff: `${GRID_RULES}
Copy the TAKEOFF DISTANCE data.
- "groundRoll" is the ground roll; "over50" is the total distance to clear a 50 ft obstacle. If the POH gives only one of them, fill the other with v null and why "${NOT_IN_POH}".
- "corrections": the notes that change the distances. headwind: "percent" decrease for each "perKt" knots. tailwind: "percent" increase for each "perKt" knots, and "maxKt" if the note gives a maximum tailwind. grass: "percent" of the ground roll figure added (dry grass). Anything else (e.g. wet grass, slope): kind "custom" with a short "name" and "percent" added. Put the note's own words in "quote". Use null for a number the note doesn't give.
- If the pages do not contain a takeoff distance table, return no grids and say so in "problems".`,
  landing: `${GRID_RULES}
Copy the LANDING DISTANCE data.
- "groundRoll" is the ground roll; "over50" is the total distance over a 50 ft obstacle. If the POH gives only one of them, fill the other with v null and why "${NOT_IN_POH}".
- "corrections": the notes that change the distances. headwind: "percent" decrease for each "perKt" knots. tailwind: "percent" increase for each "perKt" knots, and "maxKt" if the note gives a maximum tailwind. grass: "percent" of the ground roll figure added (dry grass). Anything else: kind "custom" with a short "name" and "percent" added. Put the note's own words in "quote". Use null for a number the note doesn't give.
- If the pages do not contain a landing distance table, return no grids and say so in "problems".`,
  climb: `${GRID_RULES}
Copy the MAXIMUM RATE OF CLIMB data: "rate" is the rate of climb in feet per minute. Put the climb speed and configuration in "conditions" (if the climb speed changes with altitude, list it there, e.g. "Climb speed 74 KIAS at S.L., 72 at 4000 ft").
- Only copy a table that has a column for each temperature. Skip "time, fuel and distance to climb" tables and any table given only at standard temperature, and mention you skipped it in "problems".
- If the pages do not contain a rate of climb table, return no grids and say so in "problems".`,
  climbTfd: `
Copy the TIME, FUEL AND DISTANCE TO CLIMB table.
- Make one entry in "tables" per weight (null weight if the table gives none). "altitudes": pressure altitude in feet, lowest first ("S.L." is 0).
- Some POHs give two tables at the same weight: "maximum rate of climb" and "normal climb" (a cruise climb at a higher speed). Copy only the NORMAL CLIMB one, because that is what is flown on a trip, and say in "problems" that you skipped the maximum rate of climb table. If there is only one, copy it.
- "time" (minutes), "fuel" (US gallons) and "dist" (nautical miles) are the "from sea level" totals, one per altitude, in the same order. Skip the temperature, climb speed and rate of climb columns.
- A cell printed as dashes or left empty: v null, why "${NOT_IN_POH}".
- "startTaxiGal": from a note like "Add 1.1 gallons of fuel for engine start, taxi and takeoff allowance"; v null with why "${NOT_IN_POH}" if there's no such note.
- "hotPctPer10C": from a note like "Increase time, fuel and distance by 10% for each 10°C above standard temperature": the percent (10); v null with why "${NOT_IN_POH}" if there's no such note. If the note uses another step than 10 °C, give v null and copy the note into "problems".
- "printedPage": the page number printed on the POH page, or null. "source" is "table" or "graph".
- "conditions": the conditions the table is for (flaps, power, climb speed, zero wind…), in the POH's words.
- If the pages do not contain this table, return no tables and say so in "problems".`,
  cruise: `
Copy the CRUISE PERFORMANCE table.
- "isaDevs": the temperature columns as printed in the column headings as degrees C from standard, in the order printed (usually -20, 0, 20; "standard temperature" is 0).
- "rows": one row per altitude and RPM (and manifold pressure, if the table has an MP column), in the order printed. "altitude": pressure altitude in feet. The POH often prints it only on the first row of each group, or once at the top of each page ("PRESSURE ALTITUDE 4000 FEET", "SEA LEVEL" = 0): repeat it on every row it applies to (copying the printed heading is not a calculation). The same goes for an RPM printed only on the first row of its group. "rpm": the RPM. "mp": the manifold pressure in inches of mercury for a constant-speed propeller table, else null. "page": the PDF page the row is on.
- Copy every row on every page you are given. The table often runs over many pages, one or two per altitude.
- "cells": one per temperature column, in the same order as "isaDevs": "pct" (% BHP), "ktas" (true airspeed, knots) and "gph" (fuel flow, gallons per hour).
- A value printed as dashes or left empty (often high RPM at low altitude): v null, why "${NOT_IN_POH}". Never fill it from the cells around it.
- "weight": the weight the table is for, or null. "page"/"printedPage": where the table starts.
- "conditions": the conditions in the POH's words (weight, mixture leaning, wheel fairings…).
- If the pages do not contain a cruise performance table, return no rows and say so in "problems".`,
  limits: `
Copy the WEIGHT LIMITS and AIRSPEED LIMITATIONS, in pounds and knots indicated (KIAS; if only CAS is given, say so in "problems" and leave the value null).
- maxRampWeight, maxTakeoffWeight, maxLandingWeight: normal category. utilityRampWeight, utilityTakeoffWeight, utilityLandingWeight: utility category, or v null with why "${NOT_IN_POH}" if there is no utility category.
- va and vaWeight: the maneuvering speed (VA, "Maneuvering Speed"; some POHs call it VO, "Operating Maneuvering Speed") at maximum weight, and that weight. It is usually a row of the airspeed limitations table with one line per weight, e.g. "VA Maneuvering Speed: 3100 Pounds 110, 2600 Pounds 101, 2100 Pounds 91". vaTable: every weight/Va pair the POH lists (empty if it gives just one). Always fill va and vaWeight from the heaviest weight when there is a list.
- speeds: the limiting speeds from the airspeed limitations table (VNE, VNO, VFE with its flap setting in "name" if there are several, etc.), not Va. "note" is the POH's remark, e.g. "Never exceed speed".`,
  envelope: `
Copy the CENTER OF GRAVITY LIMITS as corner points (weight in pounds, CG in inches aft of datum), for the normal category in "normal" and the utility category in "utility" (empty if none).
- List the corners in order around the shape, starting at the lowest weight on the forward limit, going up the forward limit, across the top, and down the aft limit. Include both ends of every straight edge.
- Prefer numbers printed in text or on the chart (e.g. "35.0 inches aft of datum at 1950 lbs or less, with straight line variation to 41.0 inches at 2550 lbs"); those are source "text". Read a corner off the chart (source "graph") only if no number is printed for it.
- If the envelope is given only as moment (lb-in/1000) against weight, don't convert: leave the points empty and say so in "problems".
- "notes": the POH's own words describing the limits.`,
  loading: `
Copy the LOADING data. Weights in pounds, arms in inches aft of datum, fuel in US gallons.
- stations: each seat row and baggage area. "arm": the arm the POH's loading arrangement or sample loading uses; if it gives a range, put the range in "note" and use the arm the POH uses in its sample loading, or v null with why "a range: see note" if it gives none. "maxWeight": its maximum weight, or v null with why "${NOT_IN_POH}".
- fuelTanks: usable fuel and its arm (one entry if the POH gives all fuel as one).
- combinedLimits: limits across stations, e.g. "Baggage areas A + B, 120 lb"; "stations" lists the station names exactly as you wrote them in "stations".
- emptyWeight, emptyArm, emptyMoment: from this aircraft's weight and balance record (not the POH's sample loading problem). emptyMomentUnit "lb-in/1000" if the record prints moment divided by 1000, else "lb-in". If there is no record in the pages, set them to v null with why "${NOT_IN_POH}".`,
};

const CELL = obj({ v: nullable(num), why: nullable(str) });
const VALUE = obj({ v: nullable(num), why: nullable(str), page: int, source: { type: 'string', enum: ['table', 'text', 'graph'] } });
const GRID = (tables: string[]) => obj({
  weight: nullable(num),
  page: int,
  printedPage: nullable(str),
  source: { type: 'string', enum: ['table', 'graph'] },
  altitudes: arr(nullable(num)),
  temps: arr(nullable(num)),
  ...Object.fromEntries(tables.map((t) => [t, arr(arr(CELL))])),
});
const CORRECTIONS = arr(obj({
  kind: { type: 'string', enum: ['headwind', 'tailwind', 'grass', 'custom'] },
  percent: nullable(num),
  perKt: nullable(num),
  maxKt: nullable(num),
  name: str,
  page: int,
  quote: str,
}));
const DISTANCE_SCHEMA = obj({ grids: arr(GRID(['groundRoll', 'over50'])), corrections: CORRECTIONS, conditions: str, problems: arr(str) });
const POINT = obj({ weight: VALUE, cg: VALUE });
const CRUISE_CELL = obj({ pct: CELL, ktas: CELL, gph: CELL });

const SCHEMAS: Record<PohSection, Record<string, unknown>> = {
  takeoff: DISTANCE_SCHEMA,
  landing: DISTANCE_SCHEMA,
  climb: obj({ grids: arr(GRID(['rate'])), conditions: str, problems: arr(str) }),
  climbTfd: obj({
    tables: arr(obj({
      weight: nullable(num), page: int, printedPage: nullable(str), source: { type: 'string', enum: ['table', 'graph'] },
      altitudes: arr(nullable(num)), time: arr(CELL), fuel: arr(CELL), dist: arr(CELL),
    })),
    startTaxiGal: VALUE, hotPctPer10C: VALUE, conditions: str, problems: arr(str),
  }),
  cruise: obj({
    weight: nullable(num), page: int, printedPage: nullable(str),
    isaDevs: arr(nullable(num)),
    rows: arr(obj({ altitude: nullable(num), rpm: nullable(num), mp: nullable(num), page: int, cells: arr(CRUISE_CELL) })),
    conditions: str, problems: arr(str),
  }),
  limits: obj({
    maxRampWeight: VALUE, maxTakeoffWeight: VALUE, maxLandingWeight: VALUE,
    utilityRampWeight: VALUE, utilityTakeoffWeight: VALUE, utilityLandingWeight: VALUE,
    va: VALUE, vaWeight: VALUE,
    vaTable: arr(obj({ weight: VALUE, va: VALUE })),
    speeds: arr(obj({ name: str, kias: VALUE, note: str })),
    problems: arr(str),
  }),
  envelope: obj({ normal: arr(POINT), utility: arr(POINT), notes: str, problems: arr(str) }),
  loading: obj({
    emptyWeight: VALUE, emptyArm: VALUE, emptyMoment: VALUE,
    emptyMomentUnit: { type: 'string', enum: ['lb-in', 'lb-in/1000'] },
    stations: arr(obj({ name: str, arm: VALUE, maxWeight: VALUE, note: str })),
    fuelTanks: arr(obj({ name: str, usableGal: VALUE, arm: VALUE })),
    combinedLimits: arr(obj({ name: str, stations: arr(str), maxWeight: VALUE })),
    problems: arr(str),
  }),
};

// ---------- Making Claude's answer safe to show ----------

const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? v : []);

/** A blank always says why; a number Claude was sure of has no why. */
export function tidyCell(c: unknown): PohCell {
  const x = (c ?? {}) as { v?: unknown; why?: unknown };
  const v = finite(x.v);
  const why = typeof x.why === 'string' && x.why.trim() ? x.why.trim().slice(0, 200) : null;
  // "Not in POH (dashes)" and the like count as the POH not giving a value.
  const notInPoh = v === null && why !== null && why.toLowerCase().startsWith(NOT_IN_POH.toLowerCase());
  return { v, why: v === null ? (notInPoh ? NOT_IN_POH : why ?? 'not read') : why };
}

function tidyValue(c: unknown, pages: number[]): PohValue {
  const x = (c ?? {}) as { page?: unknown; source?: unknown };
  const page = Number(x.page);
  return {
    ...tidyCell(c),
    page: pages.includes(page) ? page : pages[0],
    source: (['table', 'graph', 'text'] as PohSource[]).includes(x.source as PohSource) ? x.source as PohSource : 'text',
  };
}

const problemsOf = (raw: { problems?: unknown }) => list<unknown>(raw?.problems).map((p) => text(p, 400)).filter(Boolean);

/** Every row and column the right length; a missing cell becomes a blank, never a guess. */
function tidyGrids(raw: unknown, tables: ('groundRoll' | 'over50' | 'rate')[], pages: number[]): PohGrid[] {
  return list<Record<string, unknown>>(raw).map((g) => {
    const altitudes = list<unknown>(g.altitudes).map(finite);
    const temps = list<unknown>(g.temps).map(finite);
    const shape = (rows: unknown) => altitudes.map((_, i) => temps.map((_, j) => tidyCell(list<unknown[]>(rows)[i]?.[j])));
    const grid: PohGrid = {
      weight: finite(g.weight),
      page: pages.includes(Number(g.page)) ? Number(g.page) : pages[0],
      printedPage: text(g.printedPage, 20) || null,
      source: g.source === 'graph' ? 'graph' : 'table',
      altitudes,
      temps,
    };
    for (const t of tables) grid[t] = shape(g[t]);
    return grid;
  });
}

function tidyDistance(raw: Record<string, unknown>, pages: number[]): DistanceExtract {
  return {
    grids: tidyGrids(raw?.grids, ['groundRoll', 'over50'], pages),
    corrections: list<Record<string, unknown>>(raw?.corrections).map((c) => ({
      kind: (['headwind', 'tailwind', 'grass', 'custom'] as const).find((k) => k === c.kind) ?? 'custom',
      percent: finite(c.percent),
      perKt: finite(c.perKt),
      maxKt: finite(c.maxKt),
      name: text(c.name, 80),
      page: pages.includes(Number(c.page)) ? Number(c.page) : pages[0],
      quote: text(c.quote, 400),
    })),
    conditions: text(raw?.conditions, 600),
    problems: problemsOf(raw),
  };
}

/**
 * Va is sometimes left in the speed list (as VA or VO), or given only as a list by weight.
 * Moves it to Va, and fills Va from the heaviest weight of the list. Copies values, never calculates.
 */
export function fixVa(d: LimitsExtract): LimitsExtract {
  const out = { ...d, speeds: [...d.speeds] };
  const i = out.speeds.findIndex((x) => /^V\s?[AO]\b/i.test(x.name.trim()) && x.kias.v !== null);
  if (i >= 0 && out.va.v === null && !out.vaTable.length) {
    out.va = out.speeds[i].kias;
    out.speeds.splice(i, 1);
    out.problems = [...out.problems, 'Va was listed with the other speeds; moved it to Va. Check its weight.'];
  }
  const rows = out.vaTable.filter((r) => r.weight.v !== null && r.va.v !== null).sort((a, b) => b.weight.v! - a.weight.v!);
  if (out.va.v === null && rows.length) {
    out.va = rows[0].va;
    out.vaWeight = rows[0].weight;
  }
  return out;
}

/** Makes Claude's answer for one section safe to show. */
export function tidySection<K extends PohSection>(section: K, raw: Record<string, unknown>, pages: number[]): PohSectionData[K] {
  const val = (v: unknown) => tidyValue(v, pages);
  const pageOf = (v: unknown) => (pages.includes(Number(v)) ? Number(v) : pages[0]);
  const point = (p: Record<string, unknown>): PohPoint => ({ weight: val(p.weight), cg: val(p.cg) });
  const out: { [S in PohSection]: () => PohSectionData[S] } = {
    takeoff: () => tidyDistance(raw, pages),
    landing: () => tidyDistance(raw, pages),
    climb: (): ClimbExtract => ({ grids: tidyGrids(raw?.grids, ['rate'], pages), conditions: text(raw?.conditions, 600), problems: problemsOf(raw) }),
    climbTfd: (): ClimbTfdExtract => ({
      tables: list<Record<string, unknown>>(raw?.tables).map((t) => {
        const altitudes = list<unknown>(t.altitudes).map(finite);
        const col = (v: unknown) => altitudes.map((_, i) => tidyCell(list<unknown>(v)[i]));
        return {
          weight: finite(t.weight),
          page: pageOf(t.page),
          printedPage: text(t.printedPage, 20) || null,
          source: t.source === 'graph' ? 'graph' as const : 'table' as const,
          altitudes, time: col(t.time), fuel: col(t.fuel), dist: col(t.dist),
        };
      }),
      startTaxiGal: val(raw?.startTaxiGal), hotPctPer10C: val(raw?.hotPctPer10C),
      conditions: text(raw?.conditions, 600), problems: problemsOf(raw),
    }),
    cruise: (): CruiseExtract => {
      const isaDevs = list<unknown>(raw?.isaDevs).map(finite);
      return {
        weight: finite(raw?.weight),
        page: pageOf(raw?.page),
        printedPage: text(raw?.printedPage, 20) || null,
        isaDevs,
        rows: list<Record<string, unknown>>(raw?.rows).map((r) => ({
          altitude: finite(r.altitude),
          rpm: finite(r.rpm),
          mp: finite(r.mp),
          page: pageOf(r.page),
          cells: isaDevs.map((_, j) => {
            const c = (list<Record<string, unknown>>(r.cells)[j] ?? {}) as Record<string, unknown>;
            return { pct: tidyCell(c.pct), ktas: tidyCell(c.ktas), gph: tidyCell(c.gph) };
          }),
        })),
        conditions: text(raw?.conditions, 600), problems: problemsOf(raw),
      };
    },
    limits: (): LimitsExtract => fixVa({
      maxRampWeight: val(raw?.maxRampWeight), maxTakeoffWeight: val(raw?.maxTakeoffWeight), maxLandingWeight: val(raw?.maxLandingWeight),
      utilityRampWeight: val(raw?.utilityRampWeight), utilityTakeoffWeight: val(raw?.utilityTakeoffWeight), utilityLandingWeight: val(raw?.utilityLandingWeight),
      va: val(raw?.va), vaWeight: val(raw?.vaWeight),
      vaTable: list<Record<string, unknown>>(raw?.vaTable).map((r) => ({ weight: val(r.weight), va: val(r.va) })),
      speeds: list<Record<string, unknown>>(raw?.speeds).map((r) => ({ name: text(r.name, 30), kias: val(r.kias), note: text(r.note, 120) })),
      problems: problemsOf(raw),
    }),
    envelope: (): EnvelopeExtract => ({
      normal: list<Record<string, unknown>>(raw?.normal).map(point),
      utility: list<Record<string, unknown>>(raw?.utility).map(point),
      notes: text(raw?.notes, 800),
      problems: problemsOf(raw),
    }),
    loading: (): LoadingExtract => ({
      emptyWeight: val(raw?.emptyWeight), emptyArm: val(raw?.emptyArm), emptyMoment: val(raw?.emptyMoment),
      emptyMomentUnit: raw?.emptyMomentUnit === 'lb-in/1000' ? 'lb-in/1000' : 'lb-in',
      stations: list<Record<string, unknown>>(raw?.stations).map((r) => ({ name: text(r.name, 60), arm: val(r.arm), maxWeight: val(r.maxWeight), note: text(r.note, 120) })),
      fuelTanks: list<Record<string, unknown>>(raw?.fuelTanks).map((r) => ({ name: text(r.name, 60), usableGal: val(r.usableGal), arm: val(r.arm) })),
      combinedLimits: list<Record<string, unknown>>(raw?.combinedLimits).map((r) => ({ name: text(r.name, 80), stations: list<unknown>(r.stations).map((n) => text(n, 60)), maxWeight: val(r.maxWeight) })),
      problems: problemsOf(raw),
    }),
  };
  return out[section]();
}

export async function extractPoh<K extends PohSection>(env: PohEnv, body: PohExtractRequest & { section: K }, client?: Anthropic): Promise<PohSectionData[K]> {
  if (!POH_SECTIONS.includes(body?.section)) throw new HttpError(400, 'Say which part of the POH to read');
  const section = body.section;
  const images = checkImages(body.pages, MAX_EXTRACT_PAGES, 2000);
  const content: Content = [
    { type: 'text', text: `Copy the ${POH_SECTION_LABEL[section].toLowerCase()} data from these ${images.length === 1 ? 'page' : 'pages'}.` },
    ...pageImages(images),
  ];
  const raw = await askForJson<Record<string, unknown>>(env, client, `${RULES}\n${SECTION_RULES[section]}`, content, SCHEMAS[section], 'medium', 16000);
  return tidySection(section, raw, images.map((i) => i.page));
}
