/// <reference types="node" />
// POH import: page finding and table reading with a pretend
// AI, the checks before Verified, and copying only verified data into a profile.
import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { extractPoh, scanPoh, tidySection } from '../../worker/pohImport';
import { blankProfile, type AircraftProfile } from '../lib/aircraft';
import { climbBetween, cruiseAt, lookupTable } from '../lib/performance';
import { applyVerified, editSection, newDraft, verifyBlockers, withSection } from '../lib/pohImport';
import { NOT_IN_POH, type ClimbTfdExtract, type CruiseExtract, type DistanceExtract, type EnvelopeExtract, type LimitsExtract, type LoadingExtract, type PohCell, type PohDraft, type PohSection, type PohSectionData, type PohSource, type PohValue, type TakeoffExtract } from '../lib/pohTypes';
import { useTestBackend } from './backend';


const fakeClient = (answer: unknown, seen?: (body: Record<string, unknown>) => void) =>
  ({ messages: { create: async (body: Record<string, unknown>) => { seen?.(body); return { model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }] }; } } }) as unknown as Anthropic;

const c = (v: number | null, why: string | null = null): PohCell => ({ v, why });

/** A small piece of a Cessna 172S short-field takeoff table, as Claude might return it. */
const TABLE: TakeoffExtract = {
  grids: [{
    weight: 2550, page: 1, printedPage: '5-11', source: 'table',
    altitudes: [0, 1000], temps: [0, 10, 20],
    groundRoll: [[c(845), c(910), c(980)], [c(925), c(995), c(1070)]],
    over50: [[c(1510), c(1625), c(1745)], [c(1660), c(1790), c(null, 'smudged, 1915 or 1945')]],
  }],
  corrections: [
    { kind: 'headwind', percent: 10, perKt: 9, maxKt: null, name: '', page: 1, quote: 'Decrease distances 10% for each 9 knots headwind.' },
    { kind: 'tailwind', percent: 10, perKt: 2, maxKt: 10, name: '', page: 1, quote: 'For operation with tail winds up to 10 knots, increase distances by 10% for each 2 knots.' },
    { kind: 'grass', percent: 15, perKt: null, maxKt: null, name: '', page: 1, quote: 'For operation on dry, grass runway, increase distances by 15% of the "ground roll" figure.' },
  ],
  conditions: 'Flaps 10°, full throttle prior to brake release, paved level dry runway, zero wind.',
  problems: ['One 50 ft figure at 1000 ft, 20 °C is smudged.'],
};

describe('finding the pages', () => {
  it('sends each page’s text with its PDF page number, and keeps only sensible answers', async () => {
    let sent: Record<string, unknown> = {};
    const r = await scanPoh({}, {
      fileName: 'N101RU POH.pdf', pageCount: 3, wanted: ['takeoff'],
      text: [{ page: 1, text: 'SECTION 5 PERFORMANCE' }, { page: 2, text: 'SHORT FIELD TAKEOFF DISTANCE AT 2550 POUNDS' }, { page: 3, text: '' }],
    }, fakeClient({ picks: [
      { page: 2, section: 'takeoff', contains: 'Short field takeoff distance, 2550 lb' },
      { page: 2, section: 'takeoff', contains: 'repeat' },
      { page: 9, section: 'takeoff', contains: 'no such page' },
    ], note: '' }, (b) => { sent = b; }));
    expect(r.picks).toEqual([{ page: 2, section: 'takeoff', contains: 'Short field takeoff distance, 2550 lb' }]);
    const text = (sent.messages as { content: string }[])[0].content;
    expect(text).toContain('=== PDF page 2 ===\nSHORT FIELD TAKEOFF DISTANCE');
    expect(text).toContain('(no text on this page');
    expect((sent.output_config as { format: { type: string } }).format.type).toBe('json_schema');
  });

  it('sends pictures for a scanned PDF', async () => {
    let content: { type: string }[] = [];
    await scanPoh({}, { fileName: 'scan.pdf', pageCount: 2, wanted: ['takeoff'], images: [{ page: 1, jpeg: 'AAAA' }, { page: 2, jpeg: 'BBBB' }] },
      fakeClient({ picks: [], note: 'Not found.' }, (b) => { content = (b.messages as { content: { type: string }[] }[])[0].content; }));
    expect(content.map((x) => x.type)).toEqual(['text', 'text', 'image', 'text', 'image']);
  });

  it('refuses page numbers outside the PDF', async () => {
    await expect(scanPoh({}, { fileName: 'x', pageCount: 2, wanted: ['takeoff'], text: [{ page: 3, text: 'x' }] }, fakeClient({}))).rejects.toMatchObject({ status: 400 });
  });
});

describe('reading a takeoff table (pretend Claude)', () => {
  it('sends the page picture and returns the table with its blanks explained', async () => {
    let content: { type: string; source?: { media_type: string } }[] = [];
    let system = '';
    const r = await extractPoh({}, { section: 'takeoff', pages: [{ page: 1, jpeg: 'AAAA' }] }, fakeClient(TABLE, (b) => { content = (b.messages as { content: typeof content }[])[0].content; system = b.system as string; }));
    expect(content[2]).toMatchObject({ type: 'image', source: { media_type: 'image/jpeg' } });
    expect(system).toContain('Never calculate');
    expect(r.grids[0].over50![1][2]).toEqual({ v: null, why: 'smudged, 1915 or 1945' });
    expect(r.grids[0].groundRoll![0]).toEqual([c(845), c(910), c(980)]);
    expect(r.corrections.map((x) => x.kind)).toEqual(['headwind', 'tailwind', 'grass']);
  });

  it('never fills in a missing cell: short rows become blanks', () => {
    const ragged = { ...TABLE, grids: [{ ...TABLE.grids[0], groundRoll: [[c(845)], []], page: 7 }] };
    const t = tidySection('takeoff', ragged as unknown as Record<string, unknown>, [1]);
    expect(t.grids[0].groundRoll).toEqual([[c(845), c(null, 'not read'), c(null, 'not read')], [c(null, 'not read'), c(null, 'not read'), c(null, 'not read')]]);
    expect(t.grids[0].page).toBe(1); // a page that wasn't sent is replaced by one that was
  });

  it('reads printed dashes as “not in POH”', async () => {
    let system = '';
    const dashed = { ...TABLE, grids: [{ ...TABLE.grids[0], over50: [TABLE.grids[0].over50![0], [c(1660), c(1790), c(null, 'Not in POH (shown as dashes)')]] }] };
    const r = await extractPoh({}, { section: 'takeoff', pages: [{ page: 1, jpeg: 'AAAA' }] }, fakeClient(dashed, (b) => { system = b.system as string; }));
    expect(system).toContain('dashes');
    expect(r.grids[0].over50![1][2]).toEqual(c(null, NOT_IN_POH));
  });

  it('asks for each part with its own instructions', async () => {
    for (const section of ['landing', 'climb', 'climbTfd', 'cruise', 'limits', 'envelope', 'loading'] as PohSection[]) {
      let system = '';
      let format: { schema: { properties: Record<string, unknown> } } | undefined;
      await extractPoh({}, { section, pages: [{ page: 1, jpeg: 'AAAA' }] }, fakeClient({}, (b) => { system = b.system as string; format = (b.output_config as { format: typeof format }).format; }));
      expect(system).toContain({ landing: 'LANDING DISTANCE', climb: 'RATE OF CLIMB', climbTfd: 'TIME, FUEL AND DISTANCE TO CLIMB', cruise: 'CRUISE PERFORMANCE', limits: 'WEIGHT LIMITS', envelope: 'CENTER OF GRAVITY', loading: 'LOADING' }[section as 'landing']);
      expect(Object.keys(format!.schema.properties).length).toBeGreaterThan(1);
      if (section === 'climb') expect(system).toContain('Skip "time, fuel and distance to climb" tables');
    }
  });

  it('refuses an unknown part', async () => {
    await expect(extractPoh({}, { section: 'fuel' as never, pages: [{ page: 1, jpeg: 'AAAA' }] }, fakeClient(TABLE))).rejects.toMatchObject({ status: 400 });
  });
});

// ---------- Checking and using ----------

const AT = '2026-10-21T15:00:00Z';
const val = (v: number | null, page = 2, source: PohSource = 'text', why: string | null = null): PohValue => ({ v, why: v === null ? why ?? NOT_IN_POH : why, page, source });
const verified = <K extends PohSection>(d: PohDraft, k: K): PohDraft => ({ ...d, sections: { ...d.sections, [k]: { ...d.sections[k]!, verified: true, verifiedAt: AT } } });
const draftWith = <K extends PohSection>(k: K, data: PohSectionData[K], pages = [1]) => withSection(newDraft('a1', 'N101RU POH.pdf'), k, structuredClone(data), pages);

describe('checking and using a takeoff table', () => {
  const fixedDraft = () => {
    const d = draftWith('takeoff', TABLE);
    const s = d.sections.takeoff!;
    const data = structuredClone(s.data);
    data.grids[0].over50![1][2] = c(1915);
    return { ...d, sections: { takeoff: editSection(s, data, '0/over50/1/2') } };
  };

  it('can’t be verified while a cell is blank', () => {
    expect(verifyBlockers('takeoff', draftWith('takeoff', TABLE).sections.takeoff!)).toEqual(['2550 lb table: 1 blank cell. Fill them in from the page, or press “Not in POH” if the page shows dashes there.']);
    expect(verifyBlockers('takeoff', fixedDraft().sections.takeoff!)).toEqual([]);
  });

  it('a whole table the POH doesn’t give is fine', () => {
    const data = structuredClone(TABLE);
    data.grids[0].over50 = data.grids[0].over50!.map((r) => r.map(() => c(null, NOT_IN_POH)));
    const d = verified(draftWith('takeoff', data), 'takeoff');
    expect(verifyBlockers('takeoff', d.sections.takeoff!)).toEqual([]);
    expect(applyVerified(blankProfile(), d).profile.performance.tables.to50).toBeUndefined();
  });

  it('cells printed as dashes can be marked “not in POH” and verified; the briefing treats them as outside the table', () => {
    const data = structuredClone(TABLE);
    data.grids[0].over50![1][2] = c(null, NOT_IN_POH);
    data.grids[0].groundRoll![1][2] = c(null, NOT_IN_POH);
    const d = verified(draftWith('takeoff', data), 'takeoff');
    expect(verifyBlockers('takeoff', d.sections.takeoff!)).toEqual([]);
    const tables = applyVerified(blankProfile(), d).profile.performance.tables;
    expect(tables.to50!.grids[0].values[1]).toEqual([1660, 1790, null]);
    expect(lookupTable(tables.to50!, 1000, 20, 2550)).toMatchObject({ value: null, outside: 'The POH table gives no figure at 1,000 ft, 20 °C' });
    expect(lookupTable(tables.to50!, 500, 5, 2550).value).not.toBeNull(); // cells away from the dashes still work
  });

  it('changing anything un-verifies it', () => {
    const s = { ...fixedDraft().sections.takeoff!, verified: true, verifiedAt: AT };
    const again = editSection(s, s.data, '0/groundRoll/0/0');
    expect(again.verified).toBe(false);
    expect(again.edited).toEqual(['0/over50/1/2', '0/groundRoll/0/0']);
  });

  it('copies nothing that isn’t verified', () => {
    const p = blankProfile();
    expect(applyVerified(p, fixedDraft())).toEqual({ profile: p, applied: [] });
  });

  it('copies a verified table and its notes into the profile, with where they came from', () => {
    const p = blankProfile();
    p.performance.corrections = [
      { id: 'h', kind: 'headwind', appliesTo: 'both', percent: 10, perKt: 9, maxKt: null, name: '', when: 'always' },
      { id: 'g', kind: 'grass', appliesTo: 'landing', percent: 45, perKt: 0, maxKt: null, name: '', when: 'always' },
    ];
    p.sources = [{ item: 'Takeoff ground roll table', source: 'old' }];
    const { profile: next, applied } = applyVerified(p, verified(fixedDraft(), 'takeoff'));
    expect(applied).toEqual(['takeoff']);
    expect(next.performance.tables.toRoll!.grids[0]).toMatchObject({ weight: 2550, altitudes: [0, 1000], temps: [0, 10, 20], values: [[845, 910, 980], [925, 995, 1070]], origin: { page: 1, printedPage: '5-11', fromGraph: false } });
    expect(next.performance.tables.to50!.grids[0].values[1]).toEqual([1660, 1790, 1915]);
    const corr = next.performance.corrections.map((x) => `${x.kind}/${x.appliesTo}/${x.percent}`);
    expect(corr).toEqual(['headwind/landing/10', 'grass/landing/45', 'headwind/takeoff/10', 'tailwind/takeoff/10', 'grass/takeoff/15']);
    expect(next.sources.filter((x) => x.item === 'Takeoff ground roll table').map((x) => x.source)).toEqual(['N101RU POH.pdf, 2550 lb: PDF page 1 (POH 5-11). Verified 2026-10-21.']);
    expect(p.performance.tables.toRoll).toBeUndefined(); // the original is untouched
  });

  it('replaces only the weights it read; other weights stay', () => {
    const p = blankProfile();
    const grid = (weight: number) => ({ weight, altitudes: [0], temps: [0], values: [[1]] });
    p.performance.tables.toRoll = { grids: [grid(2550), grid(2400), grid(2200)] };
    const next = applyVerified(p, verified(fixedDraft(), 'takeoff')).profile;
    expect(next.performance.tables.toRoll!.grids.map((g) => [g.weight, g.values[0][0]])).toEqual([[2550, 845], [2400, 1], [2200, 1]]);
    expect(next.performance.tables.to50!.grids.map((g) => g.weight)).toEqual([2550]);
  });

  it('marks tables read from a graph', () => {
    const d = fixedDraft();
    d.sections.takeoff!.data.grids[0].source = 'graph';
    const next = applyVerified(blankProfile(), verified(d, 'takeoff')).profile;
    expect(next.performance.tables.toRoll!.grids[0].origin?.fromGraph).toBe(true);
    expect(next.sources[0].source).toContain('READ FROM A GRAPH');
  });
});

describe('landing and climb', () => {
  it('landing goes into the landing tables, with landing corrections', () => {
    const data: DistanceExtract = { ...structuredClone(TABLE), corrections: [{ kind: 'grass', percent: 45, perKt: null, maxKt: null, name: '', page: 1, quote: 'dry grass +45%' }] };
    data.grids[0].over50![1][2] = c(1915);
    const p = blankProfile();
    p.performance.corrections = [{ id: 'g', kind: 'grass', appliesTo: 'both', percent: 15, perKt: 0, maxKt: null, name: '', when: 'always' }];
    const next = applyVerified(p, verified(draftWith('landing', data), 'landing')).profile;
    expect(next.performance.tables.ldgRoll!.grids[0].values[0]).toEqual([845, 910, 980]);
    expect(next.performance.tables.toRoll).toBeUndefined();
    expect(next.performance.corrections.map((x) => `${x.kind}/${x.appliesTo}/${x.percent}`)).toEqual(['grass/takeoff/15', 'grass/landing/45']);
  });

  it('climb goes into the climb table', () => {
    const climb = { grids: [{ weight: 2550, page: 3, printedPage: null, source: 'table' as const, altitudes: [0, 2000], temps: [-20, 0], rate: [[c(855), c(785)], [c(760), c(695)]] }], conditions: 'Flaps up, 74 KIAS', problems: [] };
    expect(verifyBlockers('climb', draftWith('climb', climb).sections.climb!)).toEqual([]);
    const next = applyVerified(blankProfile(), verified(draftWith('climb', climb, [3]), 'climb')).profile;
    expect(next.performance.tables.climb!.grids[0].values).toEqual([[855, 785], [760, 695]]);
  });
});

const LIMITS: LimitsExtract = {
  maxRampWeight: val(2558), maxTakeoffWeight: val(2550), maxLandingWeight: val(2550),
  utilityRampWeight: val(2208), utilityTakeoffWeight: val(2200), utilityLandingWeight: val(2200),
  va: val(105), vaWeight: val(2550),
  vaTable: [{ weight: val(2550), va: val(105) }, { weight: val(2200), va: val(98) }, { weight: val(1900), va: val(90) }],
  speeds: [{ name: 'VNE', kias: val(163), note: 'Never exceed speed' }, { name: 'VNO', kias: val(129), note: 'Maximum structural cruising speed' }],
  problems: [],
};

describe('weight limits and airspeeds', () => {
  it('a blank Claude couldn’t read blocks Verified until filled in or marked “not in POH”', () => {
    const data = { ...structuredClone(LIMITS), maxLandingWeight: val(null, 2, 'text', 'cut off') };
    expect(verifyBlockers('limits', draftWith('limits', data).sections.limits!)).toEqual(['Max landing weight is blank (cut off). Fill it in, or press “Not in POH”.']);
    data.maxLandingWeight = val(null);
    expect(verifyBlockers('limits', draftWith('limits', data).sections.limits!)).toEqual([]);
  });

  it('copies weights, utility limits, Va and speeds; a blank leaves your value alone', () => {
    const p: AircraftProfile = { ...blankProfile(), maxLandingWeight: 2400, speeds: [{ name: 'VNE', kias: 160, note: 'old' }, { name: 'VS0', kias: 40, note: 'mine' }] };
    const data = { ...structuredClone(LIMITS), maxLandingWeight: val(null) };
    const next = applyVerified(p, verified(draftWith('limits', data), 'limits')).profile;
    expect([next.maxRampWeight, next.maxTakeoffWeight, next.maxLandingWeight]).toEqual([2558, 2550, 2400]);
    expect(next.utilityLimits).toMatchObject({ maxRampWeight: 2208, maxTakeoffWeight: 2200, maxLandingWeight: 2200 });
    expect([next.vaMax, next.vaMaxWeight]).toEqual([105, 2550]);
    expect(next.vaTable).toEqual([{ weight: 2550, va: 105 }, { weight: 2200, va: 98 }, { weight: 1900, va: 90 }]);
    expect(next.speeds.map((x) => `${x.name} ${x.kias}`)).toEqual(['VS0 40', 'VNE 163', 'VNO 129']);
    expect(next.sources.find((x) => x.item === 'Max takeoff weight 2550')?.source).toBe('N101RU POH.pdf, PDF page 2. Verified 2026-10-21.');
  });
});

describe('CG envelope', () => {
  const pt = (w: number, cg: number, source: PohSource = 'text') => ({ weight: val(w, 4, source), cg: val(cg, 4, source) });
  const ENV: EnvelopeExtract = { normal: [pt(1500, 35), pt(1950, 35), pt(2550, 41), pt(2550, 47.3), pt(1500, 47.3)], utility: [pt(1500, 35), pt(1950, 35), pt(2200, 37.5), pt(2200, 40.5), pt(1500, 40.5)], notes: '', problems: [] };

  it('needs at least 3 complete points', () => {
    const d = { ...structuredClone(ENV), normal: [pt(1500, 35), { weight: val(1950), cg: val(null, 4, 'graph', 'hard to read') }] };
    expect(verifyBlockers('envelope', draftWith('envelope', d).sections.envelope!)).toEqual(['The normal envelope needs at least 3 points.', 'The normal envelope has a point with a blank weight or CG. Fill it in or remove the point.']);
  });

  it('copies both envelopes and flags graph corners', () => {
    const d = structuredClone(ENV);
    d.normal[2] = pt(2550, 41, 'graph');
    const next = applyVerified(blankProfile(), verified(draftWith('envelope', d, [4]), 'envelope')).profile;
    expect(next.envelopeNormal).toEqual([{ weight: 1500, cg: 35 }, { weight: 1950, cg: 35 }, { weight: 2550, cg: 41 }, { weight: 2550, cg: 47.3 }, { weight: 1500, cg: 47.3 }]);
    expect(next.envelopeUtility).toHaveLength(5);
    expect(next.sources.find((x) => x.item === 'CG envelope (normal)')?.source).toContain('READ FROM A GRAPH');
  });
});

describe('stations, fuel and empty weight', () => {
  const LOAD: LoadingExtract = {
    emptyWeight: val(1680), emptyArm: val(null), emptyMoment: val(66.2), emptyMomentUnit: 'lb-in/1000',
    stations: [{ name: 'Front seats', arm: val(37), maxWeight: val(null), note: 'arm range 34–46 in' }, { name: 'Rear seats', arm: val(73), maxWeight: val(null), note: '' }, { name: 'Baggage A', arm: val(95), maxWeight: val(120), note: '' }, { name: 'Baggage B', arm: val(123), maxWeight: val(50), note: '' }],
    fuelTanks: [{ name: 'Fuel', usableGal: val(53), arm: val(48) }],
    combinedLimits: [{ name: 'Baggage A + B', stations: ['Baggage A', 'Baggage B'], maxWeight: val(120) }],
    problems: [],
  };

  it('a combined limit must name stations in the list', () => {
    const d = structuredClone(LOAD);
    d.combinedLimits[0].stations = ['Baggage A', 'Hat shelf'];
    expect(verifyBlockers('loading', draftWith('loading', d).sections.loading!)).toEqual(['Baggage A + B names Hat shelf, which isn’t in the station list.']);
  });

  it('matches your stations by name so saved loadings keep working', () => {
    const p = blankProfile(); // Front seats, Rear seats, Baggage
    const frontId = p.stations[0].id;
    const next = applyVerified(p, verified(draftWith('loading', LOAD), 'loading')).profile;
    expect(next.stations[0]).toMatchObject({ id: frontId, name: 'Front seats', arm: 37, note: 'arm range 34–46 in' });
    expect(next.stations.map((s) => s.name)).toEqual(['Front seats', 'Rear seats', 'Baggage', 'Baggage A', 'Baggage B']);
    expect(next.combinedLimits[0]).toMatchObject({ name: 'Baggage A + B', maxWeight: 120, stationIds: [next.stations[3].id, next.stations[4].id] });
    expect(next.fuelTanks.map((t) => `${t.name} ${t.usableGal} ${t.arm}`)).toEqual(['Main tanks 0 0', 'Fuel 53 48']);
    expect([next.emptyWeight, next.emptyMoment]).toEqual([1680, 66200]);
  });
});

describe('several parts at once', () => {
  it('only the verified ones are used', () => {
    let d = draftWith('limits', LIMITS);
    d = withSection(d, 'takeoff', structuredClone(TABLE), [1]);
    d = verified(d, 'limits');
    const { profile, applied } = applyVerified(blankProfile(), d);
    expect(applied).toEqual(['limits']);
    expect(profile.maxTakeoffWeight).toBe(2550);
    expect(profile.performance.tables.toRoll).toBeUndefined();
    expect(d.pages).toEqual([1]);
  });
});

describe('imports waiting to be checked', () => {
  it('are saved per aircraft', async () => {
    await useTestBackend();
    const call = (method: string, path: string, body?: unknown) => fetch(`http://tauri.localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    const d = draftWith('takeoff', TABLE);
    expect((await call('PUT', `/api/poh/drafts/${d.id}`, d)).status).toBe(200);
    expect(await (await call('GET', '/api/poh/drafts?aircraft=a1')).json()).toHaveLength(1);
    expect(await (await call('GET', '/api/poh/drafts?aircraft=a2')).json()).toEqual([]);
    await call('DELETE', `/api/poh/drafts/${d.id}`);
    expect(await (await call('GET', '/api/poh/drafts?aircraft=a1')).json()).toEqual([]);
  });
});

describe('climb and cruise tables for the fuel plan', () => {
  const TFD: ClimbTfdExtract = {
    tables: [{
      weight: 2550, page: 3, printedPage: '5-16', source: 'table',
      altitudes: [0, 1000, 2000],
      time: [c(0), c(1), c(3)], fuel: [c(0), c(0.4), c(0.8)], dist: [c(0), c(2), c(null, 'cut off')],
    }],
    startTaxiGal: val(1.4, 3), hotPctPer10C: val(10, 3), conditions: 'Flaps up, full throttle, 74 KIAS', problems: [],
  };
  const CRUISE: CruiseExtract = {
    weight: 2550, page: 4, printedPage: '5-17', isaDevs: [-20, 0, 20],
    rows: [
      { altitude: 2000, rpm: 2400, mp: null, page: 4, cells: [{ pct: c(72), ktas: c(111), gph: c(9.5) }, { pct: c(68), ktas: c(111), gph: c(9) }, { pct: c(64), ktas: c(110), gph: c(8.6) }] },
      { altitude: 4000, rpm: 2400, mp: null, page: 4, cells: [{ pct: c(70), ktas: c(113), gph: c(9.2) }, { pct: c(66), ktas: c(113), gph: c(8.8) }, { pct: c(null, NOT_IN_POH), ktas: c(null, NOT_IN_POH), gph: c(null, NOT_IN_POH) }] },
    ],
    conditions: '2550 lb, recommended lean mixture', problems: [],
  };

  it('tidies Claude’s answer: every row the right length, a missing cell is a blank', () => {
    const t = tidySection('climbTfd', { tables: [{ weight: 2550, page: 3, altitudes: [0, 1000], time: [{ v: 0, why: null }], fuel: [], dist: [] }], startTaxiGal: { v: 1.4, page: 3 } }, [3]);
    expect(t.tables[0].time).toHaveLength(2);
    expect(t.tables[0].time[1]).toEqual(c(null, 'not read'));
    expect(t.startTaxiGal.v).toBe(1.4);
    const r = tidySection('cruise', { isaDevs: [-20, 0, 20], rows: [{ altitude: 2000, rpm: 2400, page: 9, cells: [{ pct: { v: 72 }, ktas: { v: 111 }, gph: { v: 9.5 } }] }] }, [4]);
    expect(r.rows[0].page).toBe(4); // a page that wasn't sent becomes the first page
    expect(r.rows[0].cells).toHaveLength(3);
    expect(r.rows[0].cells[2].gph).toEqual(c(null, 'not read'));
  });

  it('can’t be verified with a blank, then copies into the profile', () => {
    expect(verifyBlockers('climbTfd', draftWith('climbTfd', TFD).sections.climbTfd!)).toEqual(['2550 lb table: 1 blank cell. Fill them in from the page, or press “Not in POH”.']);
    const fixed = structuredClone(TFD);
    fixed.tables[0].dist[2] = c(4);
    const d = verified(draftWith('climbTfd', fixed), 'climbTfd');
    expect(verifyBlockers('climbTfd', d.sections.climbTfd!)).toEqual([]);
    const p = applyVerified(blankProfile(), d).profile;
    expect(p.performance.climbTfd).toMatchObject({ startTaxiGal: 1.4, hotPctPer10C: 10 });
    expect(p.performance.climbTfd!.tables[0].rows[2]).toEqual({ altitude: 2000, timeMin: 3, fuelGal: 0.8, distNm: 4 });
    const r = climbBetween(p.performance, 0, 2000, 11, 2550);
    expect('outside' in r ? null : r.fuelGal).toBeCloseTo(0.8);
    expect(p.sources.some((x) => x.item === 'Time, fuel & distance to climb table' && x.source.includes('POH 5-16'))).toBe(true);
  });

  it('cruise: dashes are fine; keeps your RPM if the table has it', () => {
    const d = verified(draftWith('cruise', CRUISE), 'cruise');
    expect(verifyBlockers('cruise', d.sections.cruise!)).toEqual([]);
    const before = blankProfile();
    before.performance.cruiseRpm = 2400;
    const p = applyVerified(before, d).profile;
    expect(p.performance.cruiseRpm).toBe(2400);
    expect(p.performance.cruise!.rows[1].cells[2]).toEqual({ pct: null, ktas: null, gph: null });
    const r = cruiseAt(p.performance, 3000, 2400, 9);
    expect('outside' in r ? null : r.gph).toBeCloseTo(8.9);
    // Hot (where the POH shows dashes) is outside the table
    expect('outside' in cruiseAt(p.performance, 4000, 2400, 20)).toBe(true);
    const other = blankProfile();
    other.performance.cruiseRpm = 2300;
    expect(applyVerified(other, d).profile.performance.cruiseRpm).toBeNull();
  });
});

describe('Va from the airspeed table', () => {
  it('fills Va from the heaviest weight of the list, or moves it out of the speeds', async () => {
    const { fixVa } = await import('../../worker/pohImport');
    const blank = val(null, 2, 'table', 'not read');
    const base: LimitsExtract = {
      maxRampWeight: blank, maxTakeoffWeight: val(3100), maxLandingWeight: blank, utilityRampWeight: blank, utilityTakeoffWeight: blank, utilityLandingWeight: blank,
      va: blank, vaWeight: blank, vaTable: [{ weight: val(2100), va: val(91) }, { weight: val(3100), va: val(110) }, { weight: val(2600), va: val(101) }], speeds: [], problems: [],
    };
    const a = fixVa(base);
    expect(a.va.v).toBe(110);
    expect(a.vaWeight.v).toBe(3100);
    const b = fixVa({ ...base, vaTable: [], speeds: [{ name: 'VA', kias: val(110), note: 'Maneuvering speed' }, { name: 'VNE', kias: val(175), note: '' }] });
    expect(b.va.v).toBe(110);
    expect(b.speeds.map((x) => x.name)).toEqual(['VNE']);
  });
});
