import { describe, expect, it } from 'vitest';
import type { Metar } from './api';
import type { NotamResult } from './apiTypes';
import { KB_NOTAMS, kneeboard, shortMetar, shortWind } from './kneeboard';

const metar = (extra: Partial<Metar> = {}): Metar => ({
  icaoId: 'KNEW', obsTime: Date.UTC(2026, 9, 23, 15, 53) / 1000, rawOb: 'KNEW 231553Z 20012G18KT 10SM BKN035 22/14 A3002',
  wdir: 200, wspd: 12, wgst: 18, visib: '10+', altim: 1016.6, temp: 22, dewp: 14, wxString: null,
  clouds: [{ cover: 'BKN', base: 3500 }], elev: 1, ...extra,
});

const baseArgs = (notams: NotamResult | null = null): Parameters<typeof kneeboard>[0] => ({
  from: 'KNEW', to: 'KRSN',
  stations: {
    KNEW: { metar: metar(), airport: { icaoId: 'KNEW', runways: [{ id: '18/36', alignment: 180, dimension: '6879x150', surface: 'A' }] } },
    KRSN: { metar: metar({ icaoId: 'KRSN', wspd: 0, wgst: null, clouds: [], visib: 7 }) },
  },
  variations: { KNEW: 0, KRSN: 0 },
  fetchedAt: Date.UTC(2026, 9, 23, 16, 0) / 1000,
  departSec: Date.UTC(2026, 9, 23, 17, 0) / 1000,
  arriveSec: Date.UTC(2026, 9, 23, 18, 30) / 1000,
  arriveEstimated: false,
  distanceNm: 241.4, courseTrue: 315.2,
  verdict: { level: 'CAUTION', passed: 4, checked: 5, findings: [
    { level: 'caution', title: 'KRSN gusts', detail: '' },
    { level: 'fail', title: 'KNEW crosswind', detail: '' },
  ] },
  tripRows: [], perf: [], rf: null, choice: null, alternates: null, notams,
});
const base = (notams: NotamResult | null = null) => kneeboard(baseArgs(notams));

describe('kneeboard', () => {
  it('shortens the METAR to one line', () => {
    expect(shortMetar(metar())).toBe('VFR · 200° 12G18 · 10+ SM · BKN035 · 22/14 · A30.02');
    expect(shortWind({ wdir: 'VRB', wspd: 4, wgst: null })).toBe('VRB 04');
    expect(shortWind({ wdir: 90, wspd: 0, wgst: null })).toBe('Calm');
  });

  it('puts the route, times and NO-GO reasons first', () => {
    const kb = base();
    expect(kb.title).toBe('KNEW → KRSN');
    expect(kb.times).toBe('Depart 1700Z · Arrive 1830Z');
    expect(kb.reasons).toEqual(['KNEW crosswind', 'KRSN gusts']);
    expect(kb.route).toContainEqual(['Course', '315° T']);
    expect(kb.airports[0].wind).toBe('Best rwy 18: 11 kt head, 6 kt cross from the right (gusts)');
    expect(kb.airports[1].metar).toBe('VFR · Calm · 7 SM · Sky clear · 22/14 · A30.02');
  });

  it('keeps only the important NOTAMs, and says how many more there are', () => {
    const list = ['TWY B CLSD', 'RWY 18/36 CLSD', 'OBST CRANE 300FT', ...Array.from({ length: 8 }, (_, i) => `RWY 18 PAPI U/S ${i}`)]
      .map((t, i) => ({ id: String(i), icao: 'KNEW', text: `!NEW 10/${100 + i} NEW ${t}` }));
    const kb = base({ status: 'ok', message: '', notams: list });
    expect(kb.notams[0]).toBe('KNEW: Runway 18/36 closed');
    expect(kb.notams.filter((n) => n.startsWith('KNEW')).length).toBe(KB_NOTAMS);
    expect(kb.notams.at(-1)).toBe('5 more in the app (taxiways, obstacles and the rest).');
  });

  it('with fuel stops: a line per flight and per stop instead of one fuel plan', () => {
    const rows: [string, string][] = [['Flight 1', 'KNEW → KORG · 10,500 ft · 1:47 · 13.6 gal · land 17.0 ✓'], ['Stop KORG', 'Refuel to 53.0 gal · 45 min'], ['Flight 2', 'KORG → KRSN · 2:01 · 14.0 gal · land 37.7 ✓']];
    const kb = kneeboard({ ...baseArgs(), via: ['KORG'], stopsRoute: rows });
    expect(kb.route).toEqual([['Distance', '241 NM with 1 fuel stop'], ...rows]);
    expect(kb.navlog).toBeNull();
  });

  it('says when the NOTAMs are test data', () => {
    expect(base({ status: 'test', message: '', notams: [] }).notams).toEqual(['NOTAMs are FAA test data, not for flight.', 'No NOTAMs for these airports.']);
  });
});

describe('kneeboard with waypoints', () => {
  const leg = (from: string, to: string, crs: number, hdg: number, ok = true) => ({
    from, to, distNm: 50, courseTrue: crs, courseMag: crs, headingMag: hdg, wind: null, tri: { headwind: 0, crosswind: 0, wca: 0, gs: 120 },
    tas: 120, gph: 9, climb: { timeMin: 0, fuelGal: 0, distNm: 0 }, cruise: { distNm: 50, timeMin: 25, fuelGal: 3.75 }, timeMin: 25, fuelGal: 3.75, vfrOk: ok,
  });
  const option = { altitude: 6500, wind: null, tri: { headwind: 0, crosswind: 0, wca: 0, gs: 120 }, tas: 120, gph: 9, pct: 65, climb: { timeMin: 0, fuelGal: 0, distNm: 0 },
    cruise: { distNm: 150, timeMin: 75, fuelGal: 11.25 }, timeMin: 75, tripGal: 11.25, steps: [], edges: [],
    legs: [leg('KNEW', 'MCB', 350, 345), leg('MCB', 'HRV', 20, 18, false), leg('HRV', 'KRSN', 300, 296)] };
  const rf = { plan: { courseMag: 315, chosen: { option, onBoard: 50, taxi: 1, landing: 37.75, landingMin: 250, status: 'ok' } }, power: { rpm: 2400, mp: null } } as never;
  const metar = { icaoId: 'X', obsTime: 0, rawOb: '', wdir: 0, wspd: 0, wgst: null, visib: 10, altim: 1013, temp: 15, dewp: 10, wxString: null, clouds: [] };

  it('a nav log, one row per leg, and the waypoints in the title', () => {
    const kb = kneeboard({
      from: 'KNEW', to: 'KRSN', via: ['MCB', 'HRV'], stations: { KNEW: { metar }, KRSN: { metar } }, variations: {},
      fetchedAt: 0, departSec: 0, arriveSec: 4500, arriveEstimated: false, distanceNm: 150, courseTrue: 315,
      verdict: { level: 'GO', passed: 1, checked: 1, findings: [] }, tripRows: [], perf: [], rf, choice: null, alternates: null, notams: null,
    });
    expect(kb.title).toBe('KNEW → MCB → HRV → KRSN');
    expect(kb.navlog?.altitude).toBe('6,500 ft');
    expect(kb.navlog?.rows).toEqual([
      ['KNEW–MCB', '350°', '50', '345°', '120', '0:25', '3.8'],
      ['MCB–HRV ⚠', '020°', '50', '018°', '120', '0:25', '3.8'],
      ['HRV–KRSN', '300°', '50', '296°', '120', '0:25', '3.8'],
    ]);
    expect(kb.route.find(([k]) => k === 'Heading')).toBeUndefined();
    expect(kb.route[0]).toEqual(['Distance', '150 NM along 3 legs (nav log on the right)']);
  });
});

describe('kneeboard frequencies', () => {
  it('fills in each airport from the list, by any of its codes', async () => {
    const { airportFreqs, loadFrequencies } = await import('./frequencies');
    const data = await loadFrequencies();
    expect(airportFreqs(data, 'KNEW')).toContainEqual(['TWR', '118.95']);
    expect(airportFreqs(data, 'knew')).toEqual(airportFreqs(data, 'KNEW'));
    expect(airportFreqs(data, 'ZZZZ')).toEqual([]);
    expect(airportFreqs(null, 'KNEW')).toEqual([]);
    const fake = { freqs: { KNEW: [['TWR', '118.95']] as [string, string][] }, alias: { NEW: 'KNEW' } };
    expect(airportFreqs(fake, 'NEW')).toEqual([['TWR', '118.95']]);
  });

  it('leaves them to write in without the list', () => {
    expect(base().airports.map((a) => a.freqs)).toEqual([[], []]);
  });
});
