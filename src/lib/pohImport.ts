// POH import, the app's side: asking your AI, checking what it read, and
// copying only Verified sections into an aircraft profile.
import { newId, type AircraftProfile, type EnvelopePoint, type SourceNote } from './aircraft';
import { cruiseMps, cruiseRpms, type ClimbTfdTable, type Correction, type CruiseCell, type PerfGrid, type PerfKind, type Phase } from './performance';
import {
  NOT_IN_POH, POH_SECTIONS, POH_SECTION_LABEL,
  type ClimbExtract, type ClimbTfdExtract, type CruiseExtract, type DistanceExtract, type EnvelopeExtract, type GridTable, type LimitsExtract, type LoadingExtract,
  type PohDraft, type PohDraftSection, type PohDraftSections, type PohExtractRequest, type PohExtractResult, type PohGrid, type PohPoint,
  type PohScanRequest, type PohScanResult, type PohSection, type PohSectionData, type PohValue,
} from './pohTypes';

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error((body as { error?: string } | null)?.error ?? `The server answered ${r.status}`);
  return body as T;
}
const post = <T,>(path: string, body: unknown) => call<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const scanPdf = (req: PohScanRequest) => post<PohScanResult>('/api/poh/scan', req);
export const extractPages = <K extends PohSection>(req: PohExtractRequest & { section: K }) => post<PohExtractResult<K>>('/api/poh/extract', req);
export const listDrafts = (aircraftId: string) => call<PohDraft[]>(`/api/poh/drafts?aircraft=${encodeURIComponent(aircraftId)}`);
export const saveDraft = (d: PohDraft) => call<{ ok: true }>(`/api/poh/drafts/${encodeURIComponent(d.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...d, updatedAt: new Date().toISOString() }) });
export const deleteDraft = (id: string) => call<{ ok: true }>(`/api/poh/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' });

export function newDraft(aircraftId: string, fileName: string): PohDraft {
  const at = new Date().toISOString();
  return { id: newId(), aircraftId, fileName, pages: [], sections: {}, createdAt: at, updatedAt: at };
}

/** Adds one section Claude read to a draft. */
export function withSection<K extends PohSection>(d: PohDraft, section: K, data: PohSectionData[K], pages: number[]): PohDraft {
  const sections: PohDraftSections = { ...d.sections, [section]: { data, pages, verified: false, verifiedAt: null, edited: [] } };
  return { ...d, sections, pages: [...new Set([...d.pages, ...pages])].sort((a, b) => a - b) };
}

/** The sections in a draft, in POH order. */
export const draftSections = (d: PohDraft) => POH_SECTIONS.filter((s) => d.sections[s]);

export const cellKey = (g: number, t: GridTable, i: number, j: number) => `${g}/${t}/${i}/${j}`;
export const GRID_TABLES: Record<'takeoff' | 'landing' | 'climb', GridTable[]> = { takeoff: ['groundRoll', 'over50'], landing: ['groundRoll', 'over50'], climb: ['rate'] };

// ---------- What stops Verified ----------

/** A blank that's fine: the POH doesn't give it. Any other blank must be filled in or marked like this. */
export const intentionalBlank = (c: { v: number | null; why: string | null }) => c.v === null && c.why === NOT_IN_POH;
const unresolved = (c: { v: number | null; why: string | null }) => c.v === null && !intentionalBlank(c);

function gridBlockers(grids: PohGrid[], tables: GridTable[]): string[] {
  const out: string[] = [];
  if (!grids.length) out.push('No table was read. Try different pages, or enter the table by hand.');
  grids.forEach((g) => {
    const name = g.weight !== null ? `${g.weight} lb table` : 'Table';
    if (g.altitudes.some((a) => a === null) || g.temps.some((t) => t === null)) out.push(`${name}: a row or column heading is blank.`);
    const asc = (l: (number | null)[]) => l.every((v, i) => i === 0 || (v !== null && l[i - 1] !== null && v > l[i - 1]!));
    if (!asc(g.altitudes)) out.push(`${name}: altitudes must go from lowest to highest.`);
    if (!asc(g.temps)) out.push(`${name}: temperatures must go from coldest to hottest.`);
    // Cells marked "not in POH" (printed as dashes, or a whole table the POH doesn't have) are fine;
    // the briefing treats conditions that need them as outside the table.
    const blanks = tables.flatMap((t) => (g[t] ?? []).flat()).filter(unresolved).length;
    if (blanks) out.push(`${name}: ${blanks} blank ${blanks === 1 ? 'cell' : 'cells'}. Fill them in from the page, or press “Not in POH” if the page shows dashes there.`);
  });
  const weights = grids.map((g) => g.weight);
  if (grids.length > 1 && (weights.includes(null) || new Set(weights).size !== weights.length)) out.push('Each table needs its own weight.');
  return out;
}

function distanceBlockers(d: DistanceExtract): string[] {
  const out = gridBlockers(d.grids, ['groundRoll', 'over50']);
  d.corrections.forEach((c) => {
    const label = c.kind === 'custom' ? c.name || 'A correction' : `The ${c.kind} correction`;
    if (c.percent === null) out.push(`${label} has no percent.`);
    if ((c.kind === 'headwind' || c.kind === 'tailwind') && !c.perKt) out.push(`${label} needs “for each ___ kt”.`);
  });
  return out;
}

const valueBlocker = (label: string, v: PohValue) => (unresolved(v) ? [`${label} is blank (${v.why}). Fill it in, or press “Not in POH”.`] : []);

function pointsBlockers(name: string, pts: PohPoint[], required: boolean): string[] {
  if (!pts.length) return required ? [`The ${name} envelope has no points.`] : [];
  const out: string[] = [];
  if (pts.length < 3) out.push(`The ${name} envelope needs at least 3 points.`);
  if (pts.some((p) => p.weight.v === null || p.cg.v === null)) out.push(`The ${name} envelope has a point with a blank weight or CG. Fill it in or remove the point.`);
  return out;
}

/** What stops a section being marked Verified. Empty = it can be. */
export function verifyBlockers(section: PohSection, s: PohDraftSection): string[] {
  switch (section) {
    case 'takeoff':
    case 'landing':
      return distanceBlockers(s.data as DistanceExtract);
    case 'climb':
      return gridBlockers((s.data as ClimbExtract).grids, ['rate']);
    case 'climbTfd': {
      const d = s.data as ClimbTfdExtract;
      const out: string[] = [];
      if (!d.tables.length) out.push('No table was read. Try different pages, or enter the table by hand.');
      d.tables.forEach((t) => {
        const name = t.weight !== null ? `${t.weight} lb table` : 'Table';
        if (t.altitudes.some((a) => a === null)) out.push(`${name}: an altitude is blank.`);
        if (!t.altitudes.every((a, i) => i === 0 || (a !== null && t.altitudes[i - 1] !== null && a > t.altitudes[i - 1]!))) out.push(`${name}: altitudes must go from lowest to highest.`);
        const blanks = [...t.time, ...t.fuel, ...t.dist].filter(unresolved).length;
        if (blanks) out.push(`${name}: ${blanks} blank ${blanks === 1 ? 'cell' : 'cells'}. Fill them in from the page, or press “Not in POH”.`);
      });
      const weights = d.tables.map((t) => t.weight);
      if (d.tables.length > 1 && (weights.includes(null) || new Set(weights).size !== weights.length)) out.push('Each table needs its own weight.');
      return [...out, ...valueBlocker('Start, taxi and takeoff fuel', d.startTaxiGal), ...valueBlocker('Hot-day increase', d.hotPctPer10C)];
    }
    case 'cruise': {
      const d = s.data as CruiseExtract;
      const out: string[] = [];
      if (!d.rows.length) out.push('No rows were read. Try different pages, or enter the table by hand.');
      if (!d.isaDevs.length || d.isaDevs.some((x) => x === null)) out.push('A temperature column heading is blank.');
      if (d.rows.some((r) => r.altitude === null || r.rpm === null)) out.push('A row has no altitude or RPM.');
      const withMp = d.rows.filter((r) => r.mp != null).length;
      if (withMp && withMp < d.rows.length) out.push('Some rows have a manifold pressure (MP) and some don’t. Fill in the blank MPs.');
      const blanks = d.rows.flatMap((r) => r.cells.flatMap((c) => [c.pct, c.ktas, c.gph])).filter(unresolved).length;
      if (blanks) out.push(`${blanks} blank ${blanks === 1 ? 'cell' : 'cells'}. Fill them in from the page, or press “Not in POH” where the page shows dashes.`);
      return out;
    }
    case 'limits': {
      const d = s.data as LimitsExtract;
      const out = [
        ...(d.maxTakeoffWeight.v === null ? ['Max takeoff weight is needed.'] : []),
        ...valueBlocker('Max ramp weight', d.maxRampWeight), ...valueBlocker('Max landing weight', d.maxLandingWeight),
        ...valueBlocker('Utility ramp weight', d.utilityRampWeight), ...valueBlocker('Utility takeoff weight', d.utilityTakeoffWeight),
        ...valueBlocker('Utility landing weight', d.utilityLandingWeight), ...valueBlocker('Va', d.va), ...valueBlocker('Va weight', d.vaWeight),
      ];
      if (d.vaTable.some((r) => r.weight.v === null || r.va.v === null)) out.push('A Va table row has a blank. Fill it in or remove the row.');
      if (d.speeds.some((x) => !x.name.trim() || x.kias.v === null)) out.push('A speed has no name or no KIAS. Fill it in or remove it.');
      return out;
    }
    case 'envelope': {
      const d = s.data as EnvelopeExtract;
      return [...pointsBlockers('normal', d.normal, true), ...pointsBlockers('utility', d.utility, false)];
    }
    case 'loading': {
      const d = s.data as LoadingExtract;
      const out = [...valueBlocker('Empty weight', d.emptyWeight), ...valueBlocker('Empty arm', d.emptyArm), ...valueBlocker('Empty moment', d.emptyMoment)];
      d.stations.forEach((x, i) => {
        if (!x.name.trim()) out.push(`Station ${i + 1} needs a name.`);
        if (x.arm.v === null) out.push(`${x.name || `Station ${i + 1}`} needs an arm.`);
        out.push(...valueBlocker(`${x.name || `Station ${i + 1}`} max weight`, x.maxWeight));
      });
      d.fuelTanks.forEach((t, i) => {
        if (t.usableGal.v === null || t.arm.v === null) out.push(`${t.name || `Tank ${i + 1}`} needs usable gallons and an arm.`);
      });
      d.combinedLimits.forEach((c) => {
        if (c.maxWeight.v === null) out.push(`${c.name || 'A combined limit'} needs a max weight.`);
        const missing = c.stations.filter((n) => !d.stations.some((x) => same(x.name, n)));
        if (missing.length) out.push(`${c.name || 'A combined limit'} names ${missing.join(', ')}, which isn’t in the station list.`);
      });
      return out;
    }
  }
}

/** Changes a section and un-verifies it: anything changed has to be checked again. */
export function editSection<T>(s: PohDraftSection<T>, data: T, editedKey?: string): PohDraftSection<T> {
  return { ...s, data, verified: false, verifiedAt: null, edited: editedKey && !s.edited.includes(editedKey) ? [...s.edited, editedKey] : s.edited };
}

// ---------- Copying verified sections into the profile ----------

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const pageText = (x: { page: number; printedPage?: string | null }) => `PDF page ${x.page}${x.printedPage ? ` (POH ${x.printedPage})` : ''}`;
const pagesText = (xs: { page: number; printedPage?: string | null }[]) => [...new Set(xs.map(pageText))].join(', ');

/** Sources: the import's notes replace earlier ones for the same item. */
function withSources(old: SourceNote[], add: SourceNote[], replacePrefix: RegExp): SourceNote[] {
  return [...old.filter((x) => !replacePrefix.test(x.item) && !add.some((a) => a.item === x.item)), ...add];
}

/** Imported weights replace the same weights; other weights already in the profile stay. */
function mergeGrids(old: PerfGrid[] | undefined, next: PerfGrid[]): PerfGrid[] {
  if (next.some((g) => g.weight === null)) return next;
  return [...(old ?? []).filter((o) => o.weight !== null && !next.some((n) => n.weight === o.weight)), ...next].sort((x, y) => (y.weight ?? 0) - (x.weight ?? 0));
}

const toGrid = (g: PohGrid, which: GridTable, verifiedAt: string): PerfGrid => ({
  weight: g.weight,
  altitudes: g.altitudes as number[],
  temps: g.temps as number[],
  values: (g[which] ?? []).map((row) => row.map((c) => c.v)),
  origin: { page: g.page, printedPage: g.printedPage, fromGraph: g.source === 'graph', verifiedAt },
});

/** A table counts as imported only if it has numbers (not a table the POH doesn't give). */
const hasTable = (grids: PohGrid[], t: GridTable) => grids.some((g) => (g[t] ?? []).flat().some((c) => c.v !== null));

function applyDistance(p: AircraftProfile, phase: Phase, d: DistanceExtract, at: string, file: string): AircraftProfile {
  const Name = phase === 'takeoff' ? 'Takeoff' : 'Landing';
  const [rollKind, totalKind]: PerfKind[] = phase === 'takeoff' ? ['toRoll', 'to50'] : ['ldgRoll', 'ldg50'];
  const tables = { ...p.performance.tables };
  if (hasTable(d.grids, 'groundRoll')) tables[rollKind] = { grids: mergeGrids(tables[rollKind]?.grids, d.grids.map((g) => toGrid(g, 'groundRoll', at))) };
  if (hasTable(d.grids, 'over50')) tables[totalKind] = { grids: mergeGrids(tables[totalKind]?.grids, d.grids.map((g) => toGrid(g, 'over50', at))) };

  // A correction you had for both phases keeps applying to the other phase; the POH's one replaces it for this phase.
  const other: Phase = phase === 'takeoff' ? 'landing' : 'takeoff';
  let corrections = [...p.performance.corrections];
  const imported: Correction[] = d.corrections.map((c) => ({
    id: newId(), kind: c.kind, appliesTo: phase, percent: c.percent ?? 0, perKt: c.perKt ?? 0, maxKt: c.maxKt, name: c.name, when: c.kind === 'custom' ? 'ask' : 'always',
  }));
  for (const c of imported) {
    const match = (x: Correction) => x.kind === c.kind && (c.kind !== 'custom' || same(x.name, c.name));
    corrections = corrections.filter((x) => !(match(x) && x.appliesTo === phase)).map((x) => (match(x) && x.appliesTo === 'both' ? { ...x, appliesTo: other } : x));
  }
  corrections.push(...imported);

  const graph = d.grids.some((g) => g.source === 'graph') ? '. READ FROM A GRAPH: estimates' : '';
  const day = at.slice(0, 10);
  const weights = d.grids.map((g) => (g.weight === null ? '' : `${g.weight} lb`)).filter(Boolean).join(', ');
  const where = `${file}, ${weights ? `${weights}: ` : ''}${pagesText(d.grids)}${graph}. Verified ${day}.`;
  const add: SourceNote[] = [];
  if (hasTable(d.grids, 'groundRoll')) add.push({ item: `${Name} ground roll table`, source: where });
  if (hasTable(d.grids, 'over50')) add.push({ item: `${Name} · 50 ft table`, source: where });
  if (d.corrections.length) add.push({ item: `${Name} corrections`, source: `${file}, ${pagesText(d.corrections)}: ${d.corrections.map((c) => `“${c.quote}”`).join(' ')} Verified ${day}.` });
  if (d.conditions) add.push({ item: `${Name} table conditions`, source: d.conditions });
  return { ...p, performance: { tables, corrections }, sources: withSources(p.sources, add, new RegExp(`^${Name} (corrections|table conditions)`)) };
}

function applyClimb(p: AircraftProfile, d: ClimbExtract, at: string, file: string): AircraftProfile {
  if (!hasTable(d.grids, 'rate')) return p;
  const tables = { ...p.performance.tables, climb: { grids: mergeGrids(p.performance.tables.climb?.grids, d.grids.map((g) => toGrid(g, 'rate', at))) } };
  const graph = d.grids.some((g) => g.source === 'graph') ? '. READ FROM A GRAPH: estimates' : '';
  const add: SourceNote[] = [{ item: 'Climb table', source: `${file}, ${pagesText(d.grids)}${graph}. Verified ${at.slice(0, 10)}.` }];
  if (d.conditions) add.push({ item: 'Climb table conditions', source: d.conditions });
  return { ...p, performance: { ...p.performance, tables }, sources: withSources(p.sources, add, /^Climb table/) };
}

function applyClimbTfd(p: AircraftProfile, d: ClimbTfdExtract, at: string, file: string): AircraftProfile {
  const tables: ClimbTfdTable[] = d.tables.map((t) => ({
    weight: t.weight,
    rows: t.altitudes.map((a, i) => ({ altitude: a!, timeMin: t.time[i]?.v ?? null, fuelGal: t.fuel[i]?.v ?? null, distNm: t.dist[i]?.v ?? null })),
    origin: { page: t.page, printedPage: t.printedPage, fromGraph: t.source === 'graph', verifiedAt: at },
  }));
  // Imported weights replace the same weights; other weights you entered stay.
  const old = p.performance.climbTfd?.tables ?? [];
  const merged = tables.some((t) => t.weight === null) ? tables : [...old.filter((o) => o.weight !== null && !tables.some((n) => n.weight === o.weight)), ...tables];
  const graph = d.tables.some((t) => t.source === 'graph') ? '. READ FROM A GRAPH: estimates' : '';
  const day = at.slice(0, 10);
  const add: SourceNote[] = [{ item: 'Time, fuel & distance to climb table', source: `${file}, ${pagesText(d.tables)}${graph}. Verified ${day}.` }];
  if (d.startTaxiGal.v !== null) add.push({ item: `Start, taxi & takeoff fuel ${d.startTaxiGal.v} gal`, source: valueSource(file, d.startTaxiGal, at) });
  if (d.hotPctPer10C.v !== null) add.push({ item: `Climb +${d.hotPctPer10C.v}% per 10 °C above standard`, source: valueSource(file, d.hotPctPer10C, at) });
  if (d.conditions) add.push({ item: 'Time, fuel & distance to climb conditions', source: d.conditions });
  return {
    ...p,
    performance: { ...p.performance, climbTfd: { tables: merged, startTaxiGal: d.startTaxiGal.v, hotPctPer10C: d.hotPctPer10C.v } },
    sources: withSources(p.sources, add, /^(Time, fuel & distance to climb|Start, taxi & takeoff fuel|Climb \+)/),
  };
}

function applyCruise(p: AircraftProfile, d: CruiseExtract, at: string, file: string): AircraftProfile {
  const cell = (c: { pct: { v: number | null }; ktas: { v: number | null }; gph: { v: number | null } }): CruiseCell => ({ pct: c.pct.v, ktas: c.ktas.v, gph: c.gph.v });
  const cruise = {
    weight: d.weight,
    isaDevs: d.isaDevs as number[],
    rows: d.rows.map((r) => ({ altitude: r.altitude!, rpm: r.rpm!, ...(r.mp != null ? { mp: r.mp } : {}), cells: r.cells.map(cell) })),
    origin: { page: d.page, printedPage: d.printedPage, fromGraph: false, verifiedAt: at },
  };
  // Keep your usual RPM if the new table has it.
  const rpm = p.performance.cruiseRpm ?? null;
  const cruiseRpm = rpm !== null && cruiseRpms(cruise).includes(rpm) ? rpm : null;
  const mp = p.performance.cruiseMp ?? null;
  const cruiseMp = mp !== null && cruiseMps(cruise, cruiseRpm).includes(mp) ? mp : null;
  const add: SourceNote[] = [{ item: 'Cruise performance table', source: `${file}, ${pagesText([d, ...d.rows.map((r) => ({ page: r.page }))])}. Verified ${at.slice(0, 10)}.` }];
  if (d.conditions) add.push({ item: 'Cruise performance conditions', source: d.conditions });
  return { ...p, performance: { ...p.performance, cruise, cruiseRpm, cruiseMp }, sources: withSources(p.sources, add, /^Cruise performance/) };
}

/** "File, PDF page 3 (from text). Verified 2026-10-21." */
const valueSource = (file: string, v: PohValue, at: string) =>
  `${file}, PDF page ${v.page}${v.source === 'graph' ? ', READ FROM A GRAPH: estimate' : ''}. Verified ${at.slice(0, 10)}.`;

function applyLimits(p: AircraftProfile, d: LimitsExtract, at: string, file: string): AircraftProfile {
  const next = { ...p };
  const add: SourceNote[] = [];
  const set = (label: string, v: PohValue, put: (n: number) => void) => {
    if (v.v === null) return;
    put(v.v);
    add.push({ item: `${label} ${v.v}`, source: valueSource(file, v, at) });
  };
  set('Max ramp weight', d.maxRampWeight, (n) => { next.maxRampWeight = n; });
  set('Max takeoff weight', d.maxTakeoffWeight, (n) => { next.maxTakeoffWeight = n; });
  set('Max landing weight', d.maxLandingWeight, (n) => { next.maxLandingWeight = n; });
  if (d.utilityTakeoffWeight.v !== null) {
    const ul = { ...(p.utilityLimits ?? { maxRampWeight: null, maxTakeoffWeight: 0, maxLandingWeight: null, emptyStationIds: [] }) };
    set('Utility ramp weight', d.utilityRampWeight, (n) => { ul.maxRampWeight = n; });
    set('Utility takeoff weight', d.utilityTakeoffWeight, (n) => { ul.maxTakeoffWeight = n; });
    set('Utility landing weight', d.utilityLandingWeight, (n) => { ul.maxLandingWeight = n; });
    next.utilityLimits = ul;
  }
  set('Va', d.va, (n) => { next.vaMax = n; });
  set('Va weight', d.vaWeight, (n) => { next.vaMaxWeight = n; });
  if (d.vaTable.length) {
    next.vaTable = d.vaTable.map((r) => ({ weight: r.weight.v!, va: r.va.v! })).sort((a, b) => b.weight - a.weight);
    add.push({ item: 'Va table', source: `${file}, ${pagesText(d.vaTable.map((r) => r.va))}. Verified ${at.slice(0, 10)}.` });
  }
  if (d.speeds.length) {
    const imported = d.speeds.map((x) => ({ name: x.name.trim(), kias: x.kias.v!, note: x.note }));
    next.speeds = [...p.speeds.filter((x) => !imported.some((i) => same(i.name, x.name))), ...imported];
    for (const x of d.speeds) add.push({ item: `${x.name.trim()} ${x.kias.v} KIAS`, source: valueSource(file, x.kias, at) });
  }
  next.sources = withSources(p.sources, add, /^(Max (ramp|takeoff|landing) weight|Utility (ramp|takeoff|landing) weight|Va( weight| table)?) /);
  return next;
}

function applyEnvelope(p: AircraftProfile, d: EnvelopeExtract, at: string, file: string): AircraftProfile {
  const pts = (l: PohPoint[]): EnvelopePoint[] => l.map((x) => ({ weight: x.weight.v!, cg: x.cg.v! }));
  const graph = (l: PohPoint[]) => (l.some((x) => x.weight.source === 'graph' || x.cg.source === 'graph') ? ', some corners READ FROM A GRAPH: estimates' : '');
  const add: SourceNote[] = [{ item: 'CG envelope (normal)', source: `${file}, ${pagesText(d.normal.map((x) => x.cg))}${graph(d.normal)}. Verified ${at.slice(0, 10)}.` }];
  const next = { ...p, envelopeNormal: pts(d.normal) };
  if (d.utility.length) {
    next.envelopeUtility = pts(d.utility);
    add.push({ item: 'CG envelope (utility)', source: `${file}, ${pagesText(d.utility.map((x) => x.cg))}${graph(d.utility)}. Verified ${at.slice(0, 10)}.` });
  }
  if (d.notes) add.push({ item: 'CG limits (POH words)', source: d.notes });
  return { ...next, sources: withSources(p.sources, add, /^CG (envelope|limits)/) };
}

/**
 * Stations and tanks are matched to yours by name, so saved loadings keep working:
 * a match gets the POH's arm and max weight; new ones are added; yours that the POH
 * doesn't name are kept (remove them yourself if they're wrong).
 */
function applyLoading(p: AircraftProfile, d: LoadingExtract, at: string, file: string): AircraftProfile {
  const add: SourceNote[] = [];
  const next = { ...p };
  if (d.emptyWeight.v !== null) {
    const w = d.emptyWeight.v;
    const moment = d.emptyMoment.v !== null ? d.emptyMoment.v * (d.emptyMomentUnit === 'lb-in/1000' ? 1000 : 1) : d.emptyArm.v !== null ? d.emptyArm.v * w : null;
    if (moment !== null) {
      next.emptyWeight = w;
      next.emptyMoment = moment;
      add.push({ item: `Basic empty weight ${w} lb, moment ${Math.round(moment)} lb-in`, source: valueSource(file, d.emptyWeight, at) });
    }
  }
  const stations = [...p.stations];
  for (const s of d.stations) {
    const i = stations.findIndex((x) => same(x.name, s.name));
    const st = { ...(i >= 0 ? stations[i] : { id: newId(), name: s.name.trim() }), arm: s.arm.v!, maxWeight: s.maxWeight.v, ...(s.note ? { note: s.note } : {}) };
    if (i >= 0) stations[i] = st; else stations.push(st);
    add.push({ item: `${st.name} arm ${st.arm}${st.maxWeight !== null ? `, max ${st.maxWeight} lb` : ''}`, source: valueSource(file, s.arm, at) });
  }
  const tanks = [...p.fuelTanks];
  for (const t of d.fuelTanks) {
    const i = tanks.findIndex((x) => same(x.name, t.name));
    const tk = { ...(i >= 0 ? tanks[i] : { id: newId(), name: t.name.trim(), fuelType: 'avgas' as const }), usableGal: t.usableGal.v!, arm: t.arm.v! };
    if (i >= 0) tanks[i] = tk; else tanks.push(tk);
    add.push({ item: `${tk.name} ${tk.usableGal} gal usable, arm ${tk.arm}`, source: valueSource(file, t.usableGal, at) });
  }
  let combined = [...p.combinedLimits];
  for (const c of d.combinedLimits) {
    const ids = c.stations.map((n) => stations.find((x) => same(x.name, n))?.id).filter((x): x is string => !!x);
    const i = combined.findIndex((x) => same(x.name, c.name));
    const cl = { id: i >= 0 ? combined[i].id : newId(), name: c.name.trim(), stationIds: ids, maxWeight: c.maxWeight.v! };
    combined = i >= 0 ? combined.map((x, j) => (j === i ? cl : x)) : [...combined, cl];
    add.push({ item: `${cl.name} max ${cl.maxWeight} lb`, source: valueSource(file, c.maxWeight, at) });
  }
  return { ...next, stations, fuelTanks: tanks, combinedLimits: combined, sources: withSources(p.sources, add, /^Basic empty weight /) };
}

/**
 * Copies every Verified section of a draft into the profile, and records where each
 * value came from. Sections not verified are left out. Returns the sections used.
 */
export function applyVerified(p: AircraftProfile, draft: PohDraft): { profile: AircraftProfile; applied: PohSection[] } {
  let next = p;
  const applied: PohSection[] = [];
  for (const section of draftSections(draft)) {
    const s = draft.sections[section]!;
    if (!s.verified || !s.verifiedAt || verifyBlockers(section, s).length) continue;
    const at = s.verifiedAt;
    const f = draft.fileName;
    if (section === 'takeoff' || section === 'landing') next = applyDistance(next, section, s.data as DistanceExtract, at, f);
    if (section === 'climb') next = applyClimb(next, s.data as ClimbExtract, at, f);
    if (section === 'climbTfd') next = applyClimbTfd(next, s.data as ClimbTfdExtract, at, f);
    if (section === 'cruise') next = applyCruise(next, s.data as CruiseExtract, at, f);
    if (section === 'limits') next = applyLimits(next, s.data as LimitsExtract, at, f);
    if (section === 'envelope') next = applyEnvelope(next, s.data as EnvelopeExtract, at, f);
    if (section === 'loading') next = applyLoading(next, s.data as LoadingExtract, at, f);
    applied.push(section);
  }
  return { profile: next, applied };
}

/** Pages of a long cruise table are read a few at a time; this puts the pieces back together. */
export function mergeCruise(a: CruiseExtract, b: CruiseExtract): CruiseExtract {
  return {
    weight: a.weight ?? b.weight,
    page: a.page,
    printedPage: a.printedPage ?? b.printedPage,
    isaDevs: a.isaDevs.length ? a.isaDevs : b.isaDevs,
    rows: [...a.rows, ...b.rows],
    conditions: a.conditions || b.conditions,
    problems: [...a.problems, ...b.problems],
  };
}

/** How many pages of the cruise table go to Claude in one request (a long answer takes a while). */
export const CRUISE_CHUNK = 3;

export const sectionList = (sections: PohSection[]) => sections.map((s) => POH_SECTION_LABEL[s].toLowerCase()).join(', ');
