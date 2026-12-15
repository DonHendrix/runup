import { describe, expect, it } from 'vitest';
import type { Metar, Taf, TafPeriod } from './api';
import { alternateLines, checkAlternate, findAlternates, type AltCandidate, type AltInput } from './alternates';
import { DEFAULT_MINIMUMS } from './minimums';

const NOW = Date.UTC(2026, 9, 23, 12) / 1000;
const HOUR = 3600;
const DEST = { lat: 32.85, lon: -96.85 }; // KDAL

const metar = (o: Partial<Metar> = {}): Metar => ({
  icaoId: 'KXXX', obsTime: NOW, rawOb: '', wdir: 160, wspd: 8, wgst: null, visib: '10+', altim: 1015, temp: 20, dewp: 10,
  wxString: null, clouds: [{ cover: 'FEW', base: 5000 }], ...o,
});
const period = (o: Partial<TafPeriod> = {}): TafPeriod => ({
  timeFrom: NOW - HOUR, timeTo: NOW + 24 * HOUR, fcstChange: null, probability: null,
  wdir: 160, wspd: 8, wgst: null, visib: '6+', wxString: null, clouds: [{ cover: 'FEW', base: 5000 }], ...o,
});
const taf = (fcsts: TafPeriod[]): Taf => ({ icaoId: 'KXXX', rawTAF: '', issueTime: '', validTimeFrom: NOW - HOUR, validTimeTo: NOW + 24 * HOUR, fcsts });

function cand(icao: string, dLat: number, o: Partial<AltCandidate> = {}): AltCandidate {
  return {
    icao, pos: { lat: DEST.lat + dLat, lon: DEST.lon }, variation: 0,
    metar: metar({ icaoId: icao }), taf: taf([period()]),
    airport: { icaoId: icao, runways: [{ id: '16/34', dimension: '6000x150', surface: 'A' }] },
    ...o,
  };
}

const input: AltInput = { destPos: DEST, arriveSec: NOW + 2 * HOUR, nowSec: NOW, minimums: DEFAULT_MINIMUMS, speedKt: 120, fuel: { landingGal: 20, gph: 9 } };

describe('alternates', () => {
  it('a good airport passes, with distance, direction, ETA and fuel left', () => {
    const r = checkAlternate(cand('KADS', 0.15), input); // 9 NM north
    expect(r.status).toBe('ok');
    expect(r.distNm).toBe(9);
    expect(r.direction).toBe('N');
    expect(r.etaSec).toBeCloseTo(input.arriveSec + (9 / 120) * HOUR, -1);
    expect(r.fuelLeftGal).toBeCloseTo(20 - (9 / 120) * 9, 1);
    expect(r.runway).toBe('6,000 ft');
  });

  it('main forecast below minimums at the ETA is a no', () => {
    const r = checkAlternate(cand('KTKI', 0.4, { taf: taf([period({ clouds: [{ cover: 'BKN', base: 2800 }] })]) }), input);
    expect(r.status).toBe('fail');
    expect(r.reasons[0]).toContain('ceiling 2,800 ft');
  });

  it('a TEMPO below minimums is a caution', () => {
    const r = checkAlternate(cand('KGKY', -0.3, { taf: taf([period(), period({ fcstChange: 'TEMPO', timeFrom: NOW + HOUR, timeTo: NOW + 4 * HOUR, visib: '3' })]) }), input);
    expect(r.status).toBe('caution');
  });

  it('runway too short without POH tables', () => {
    const short = cand('KSHT', 0.1, { airport: { icaoId: 'KSHT', runways: [{ id: '18/36', dimension: '2400x50', surface: 'T' }] } });
    const r = checkAlternate(short, input);
    expect(r.status).toBe('fail');
    expect(r.reasons).toContain('longest runway 2,400 ft (your shortest 3,000 ft)');
  });

  it('uses the POH landing check when there is one', () => {
    const r = checkAlternate(cand('KADS', 0.15), { ...input, landing: () => ({ status: 'caution', text: 'runway 16: too long' }) });
    expect(r.status).toBe('fail');
    expect(r.runway).toBe('runway 16: too long');
  });

  it('helipads only = no runway', () => {
    const r = checkAlternate(cand('KHEL', 0.1, { airport: { icaoId: 'KHEL', runways: [{ id: 'H1', dimension: '60x60' }] } }), input);
    expect(r.reasons).toContain('no runway data');
  });

  it('no TAF: current weather only, a caution', () => {
    const r = checkAlternate(cand('KNOT', 0.1, { taf: undefined }), input);
    expect(r.status).toBe('caution');
    expect(r.noForecast).toBe(true);
  });

  it('fuel under the reserve is a caution', () => {
    const r = checkAlternate(cand('KFAR', 0.7), { ...input, fuel: { landingGal: 10, gph: 9 } });
    expect(r.status).toBe('caution');
    expect(r.reasons[0]).toMatch(/under your 60 min reserve/);
  });

  it('sorts: good ones first, closest first; the no’s separately', () => {
    const r = findAlternates([
      cand('KFAR', 0.6), cand('KNOT', 0.1, { taf: undefined }), cand('KADS', 0.15),
      cand('KBAD', 0.05, { taf: taf([period({ visib: '2' })]) }),
    ], input);
    expect(r.passing.map((a) => a.icao)).toEqual(['KADS', 'KFAR', 'KNOT']);
    expect(r.failing.map((a) => a.icao)).toEqual(['KBAD']);
    expect(alternateLines('KDAL', 50, r)[0]).toMatch(/^Alternate KADS: 9 NM N of KDAL, VFR/);
    expect(alternateLines('KDAL', 50, { passing: [], failing: [] })[0]).toContain('none within 50 NM');
  });
});
