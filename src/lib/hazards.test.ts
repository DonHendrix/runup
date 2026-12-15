import { describe, expect, it } from 'vitest';
import type { RouteTfr } from './apiTypes';
import { forecastHours, hazardChecks, hazardItems, hazardLines, intensity, toSec, type AirSigmet, type GAirmet, type HazardContext, type HazardData, type Pirep } from './hazards';

// KAUS (30.19, -97.67) to KDAL (32.85, -96.85): about 165 NM.
const AUS = { lat: 30.195, lon: -97.67 };
const DAL = { lat: 32.847, lon: -96.852 };
const MID = { lat: (AUS.lat + DAL.lat) / 2, lon: (AUS.lon + DAL.lon) / 2 };
const NOW = Date.UTC(2026, 9, 24, 15) / 1000;
const iso = (sec: number) => new Date(sec * 1000).toISOString();

const ctx = (over: Partial<HazardContext> = {}): HazardContext => ({
  path: [AUS, DAL], departSec: NOW, arriveSec: NOW + 5400, nowSec: NOW, cruiseFt: 7500,
  minimums: { pirepNm: 25, pirepHours: 2 }, ...over,
});
const empty: HazardData = { tfr: { status: 'ok', message: '', widthNm: 10, tfrs: [] }, sigmets: [], gairmets: [], cwas: [], pireps: [] };
const box = (c: { lat: number; lon: number }, d: number) => [
  { lat: c.lat - d, lon: c.lon - d }, { lat: c.lat - d, lon: c.lon + d }, { lat: c.lat + d, lon: c.lon + d }, { lat: c.lat + d, lon: c.lon - d }, { lat: c.lat - d, lon: c.lon - d },
];

const tfr = (over: Partial<RouteTfr> = {}): RouteTfr => ({
  id: '6/1870', type: 'VIP', description: '', start: iso(NOW - 3600), end: iso(NOW + 86400),
  areas: [{ shape: { c: [MID.lat, MID.lon], r: 5 }, floorFt: 0, floorRef: 'AGL', ceilingFt: 4999, ceilingRef: 'AGL' }],
  offRouteNm: 0, alongNm: 80, direction: 'on the route', ...over,
});
const levels = (data: Partial<HazardData>, c = ctx()) => hazardItems({ ...empty, ...data }, c).map((x) => [x.kind, x.level]);

describe('TFRs', () => {
  it('through an active one = NO-GO; nearby = CAUTION; not while you fly = gray', () => {
    expect(levels({ tfr: { ...empty.tfr!, tfrs: [tfr()] } })).toEqual([['tfr', 'fail']]);
    expect(levels({ tfr: { ...empty.tfr!, tfrs: [tfr({ offRouteNm: 2, direction: 'east' })] } })).toEqual([['tfr', 'caution']]);
    expect(levels({ tfr: { ...empty.tfr!, tfrs: [tfr({ offRouteNm: 7, direction: 'east' })] } })).toEqual([['tfr', 'info']]);
    expect(levels({ tfr: { ...empty.tfr!, tfrs: [tfr({ start: iso(NOW + 4 * 3600) })] } })).toEqual([['tfr', 'off']]);
  });

  it('a floor well above your cruise altitude is only a CAUTION', () => {
    const high = tfr({ areas: [{ shape: { c: [MID.lat, MID.lon], r: 5 }, floorFt: 10000, floorRef: 'MSL', ceilingFt: 18000, ceilingRef: 'MSL' }] });
    expect(levels({ tfr: { ...empty.tfr!, tfrs: [high] } })).toEqual([['tfr', 'caution']]);
    expect(levels({ tfr: { ...empty.tfr!, tfrs: [high] } }, ctx({ cruiseFt: 9500 }))).toEqual([['tfr', 'fail']]);
  });

  it('no TFR answer at all is a CAUTION, never a silent GO', () => {
    const r = hazardChecks({ ...empty, tfr: null }, []);
    expect(r.findings).toEqual([expect.objectContaining({ level: 'caution', title: 'Couldn’t check TFRs along your route' })]);
    expect(r.passed).toBe(3);
  });
});

describe('SIGMETs', () => {
  const sig = (over: Partial<AirSigmet> = {}): AirSigmet => ({
    airSigmetType: 'SIGMET', hazard: 'CONVECTIVE', seriesId: '24C', validTimeFrom: NOW - 600, validTimeTo: NOW + 7200, altitudeHi1: 45000, coords: box(MID, 0.3), ...over,
  });
  it('touching the route while you fly = NO-GO, close = CAUTION, outlook ignored', () => {
    expect(levels({ sigmets: [sig()] })).toEqual([['sigmet', 'fail']]);
    expect(levels({ sigmets: [sig({ coords: box({ lat: MID.lat, lon: MID.lon + 0.55 }, 0.2) })] })).toEqual([['sigmet', 'caution']]);
    expect(levels({ sigmets: [sig({ airSigmetType: 'OUTLOOK' })] })).toEqual([]);
    expect(levels({ sigmets: [sig({ validTimeFrom: NOW + 3 * 3600, validTimeTo: NOW + 5 * 3600 })] })).toEqual([['sigmet', 'off']]);
  });
  it('a turbulence SIGMET up high is above you', () => {
    expect(levels({ sigmets: [sig({ hazard: 'TURB', altitudeLow1: 25000, altitudeHi1: 39000 })] })).toEqual([['sigmet', 'off']]);
  });
});

describe('AIRMETs', () => {
  const g = (over: Partial<GAirmet> = {}): GAirmet => ({ product: 'SIERRA', hazard: 'IFR', validTime: iso(NOW), geometryType: 'AREA', coords: box(MID, 0.4), ...over });
  it('IFR on the route at your time = CAUTION; at another time = left out', () => {
    expect(levels({ gairmets: [g()] })).toEqual([['airmet', 'caution']]);
    expect(levels({ gairmets: [g({ validTime: iso(NOW + 9 * 3600) })] })).toEqual([]);
  });
  it('icing counts only at your cruise altitude; high turbulence is information', () => {
    const ice = g({ product: 'ZULU', hazard: 'ICE', base: 'FZL', fzlbase: '080', top: '200' });
    expect(levels({ gairmets: [ice] })).toEqual([['airmet', 'off']]); // 8,000–20,000, you're at 7,500
    expect(levels({ gairmets: [ice] }, ctx({ cruiseFt: 9500 }))).toEqual([['airmet', 'caution']]);
    expect(levels({ gairmets: [g({ product: 'TANGO', hazard: 'TURB-HI', base: '180', top: '390' })] })).toEqual([['airmet', 'info']]);
  });
  it('freezing level along the route is information only', () => {
    const line = (lv: string, d: number): GAirmet => ({ product: 'ZULU', hazard: 'FZLVL', level: lv, validTime: iso(NOW), geometryType: 'LINE', coords: [{ lat: MID.lat + d, lon: MID.lon - 1 }, { lat: MID.lat + d, lon: MID.lon + 1 }] });
    const items = hazardItems({ ...empty, gairmets: [line('040', 0), line('080', 0.5), line('120', 5)] }, ctx());
    expect(items.map((x) => x.title)).toEqual(['Freezing level along your route: 4,000 ft to 8,000 ft']);
  });
});

describe('PIREPs', () => {
  const p = (over: Partial<Pirep> = {}): Pirep => ({ obsTime: NOW - 1500, lat: MID.lat, lon: MID.lon + 0.1, fltLvl: 65, acType: 'C172', tbInt1: 'MOD', pirepType: 'PIREP', rawOb: 'ACT UA /OV ...', ...over });
  it('moderate near your altitude = CAUTION, severe = NO-GO, light = shown, far from your altitude = gray', () => {
    expect(levels({ pireps: [p()] })).toEqual([['pirep', 'caution']]);
    expect(levels({ pireps: [p({ tbInt1: 'MOD-SEV' })] })).toEqual([['pirep', 'fail']]);
    expect(levels({ pireps: [p({ tbInt1: 'LGT' })] })).toEqual([['pirep', 'info']]);
    expect(levels({ pireps: [p({ fltLvl: 120 })] })).toEqual([['pirep', 'off']]);
  });
  it('jets up high, old reports and reports far from the route are left out of the verdict', () => {
    const jet = hazardItems({ ...empty, pireps: [p({ fltLvl: 390 })] }, ctx());
    expect(jet[0]).toMatchObject({ level: 'info', high: true });
    expect(levels({ pireps: [p({ obsTime: NOW - 3 * 3600 })] })).toEqual([]);
    expect(levels({ pireps: [p({ lon: MID.lon + 2 })] })).toEqual([]);
  });
  it('a report is about now: for a departure hours away it only informs', () => {
    expect(levels({ pireps: [p({ tbInt1: 'SEV' })] }, ctx({ departSec: NOW + 5 * 3600, arriveSec: NOW + 6.5 * 3600 }))).toEqual([['pirep', 'info']]);
  });
  it('reads intensities', () => {
    expect([intensity('NEG'), intensity('SMTH-LGT'), intensity('LGT-MOD'), intensity('MOD-SEV'), intensity('EXTRM'), intensity('')]).toEqual([null, 'light', 'moderate', 'severe', 'severe', null]);
  });
});

describe('the verdict and the summary', () => {
  it('counts four checks, and passes the ones with nothing found', () => {
    const data = { ...empty, tfr: { ...empty.tfr!, tfrs: [tfr()] } };
    const items = hazardItems(data, ctx());
    const r = hazardChecks(data, items);
    expect(r).toMatchObject({ checked: 4, passed: 3 });
    expect(r.findings[0]).toMatchObject({ level: 'fail', title: 'FDC 6/1870 VIP TFR' });
    expect(hazardLines(data, items)[0]).toMatch(/^NO-GO: FDC 6\/1870 VIP TFR/);
    expect(hazardLines(empty, [])).toEqual(['Route hazards: no TFRs, SIGMETs, AIRMETs or significant PIREPs found along the route for the flight times.']);
  });
});

describe('small things', () => {
  it('times in seconds, milliseconds or ISO', () => {
    expect(toSec(1792800540)).toBe(1792800540);
    expect(toSec(1792800540000)).toBe(1792800540);
    expect(toSec('1792800540')).toBe(1792800540);
    expect(toSec('2026-10-23T12:00:00.000Z')).toBe(Date.UTC(2026, 9, 23, 12) / 1000);
  });
  it('asks only for the AIRMET snapshots that cover the flight', () => {
    expect(forecastHours(NOW, NOW, NOW + 5400)).toEqual([0, 3, 6]);
    expect(forecastHours(NOW, NOW + 8 * 3600, NOW + 9 * 3600)).toEqual([6, 9, 12]);
  });
});
