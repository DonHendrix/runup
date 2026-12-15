import { describe, expect, it } from 'vitest';
import type { Metar, Taf, TafPeriod } from './api';
import { DEFAULT_MINIMUMS } from './minimums';
import { arrivalWindow, departureWindow, estimateArrival, nearestTaf, periodsInWindow, tripRow, worseningTrend } from './tafWindow';
import { briefingVerdict } from './verdict';

const NOW = Date.UTC(2026, 9, 23, 12) / 1000; // 1200Z
const HOUR = 3600;
const runways = [{ id: '18/36' }];

function metar(o: Partial<Metar> = {}): Metar {
  return {
    icaoId: 'KDAL', obsTime: NOW - 600, rawOb: '', wdir: 180, wspd: 8, wgst: null, visib: '10+',
    altim: 1015, temp: 20, dewp: 10, wxString: null, clouds: [{ cover: 'FEW', base: 5000 }], ...o,
  };
}
function period(o: Partial<TafPeriod> = {}): TafPeriod {
  return {
    timeFrom: NOW - HOUR, timeTo: NOW + 30 * HOUR, fcstChange: null, probability: null,
    wdir: 180, wspd: 8, wgst: null, visib: '6+', wxString: null, clouds: [{ cover: 'FEW', base: 5000 }], ...o,
  };
}
const taf = (fcsts: TafPeriod[], o: Partial<Taf> = {}): Taf => ({ icaoId: 'KDAL', rawTAF: '', issueTime: '', validTimeFrom: NOW - HOUR, validTimeTo: NOW + 24 * HOUR, fcsts, ...o });

// Low clouds from 1600Z on.
const lowLater = period({ timeFrom: NOW + 4 * HOUR, timeTo: NOW + 10 * HOUR, fcstChange: 'FM', clouds: [{ cover: 'BKN', base: 1200 }] });
const titles = (v: ReturnType<typeof briefingVerdict>) => v.findings.map((f) => `${f.level}: ${f.title}`);

describe('windows', () => {
  it('departure is your time to an hour after; arrival is an hour either side', () => {
    expect(departureWindow(NOW)).toMatchObject({ from: NOW, to: NOW + HOUR });
    expect(arrivalWindow(NOW + 2 * HOUR)).toMatchObject({ from: NOW + HOUR, to: NOW + 3 * HOUR });
  });

  it('arrival comes from the plan, else 100 kt', () => {
    expect(estimateArrival(NOW, 150, NOW + 5000)).toEqual({ arriveSec: NOW + 5000, estimated: false });
    expect(estimateArrival(NOW, 150, null)).toEqual({ arriveSec: NOW + 1.5 * HOUR, estimated: true });
  });

  it('picks the TAF periods that overlap', () => {
    const t = taf([period(), lowLater]);
    expect(periodsInWindow(t, arrivalWindow(NOW + HOUR))).toHaveLength(1);
    expect(periodsInWindow(t, arrivalWindow(NOW + 3.5 * HOUR))).toHaveLength(2);
  });
});

describe('verdict at your times', () => {
  it('main forecast failing at arrival is NO-GO, even though it is fine now', () => {
    const v = briefingVerdict([{ icao: 'KDAL', metar: metar(), taf: taf([period(), lowLater]), runways, window: arrivalWindow(NOW + 5 * HOUR) }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('NO-GO');
    expect(titles(v)).toContain('fail: KDAL forecast at arrival: ceiling 1,200 ft');
    expect(titles(v)).toContain('caution: KDAL getting worse before you land');
  });

  it('arriving before it turns bad is GO', () => {
    const v = briefingVerdict([{ icao: 'KDAL', metar: metar(), taf: taf([period(), lowLater]), runways, window: arrivalWindow(NOW + 2 * HOUR) }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('GO');
  });

  it('a TEMPO failing at your time is only CAUTION', () => {
    const tempo = period({ timeFrom: NOW + HOUR, timeTo: NOW + 4 * HOUR, fcstChange: 'TEMPO', visib: '3', clouds: [{ cover: 'BKN', base: 2000 }] });
    const v = briefingVerdict([{ icao: 'KDAL', metar: metar(), taf: taf([period(), tempo]), runways, window: arrivalWindow(NOW + 2 * HOUR) }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('CAUTION');
    expect(v.findings.every((f) => f.level === 'caution')).toBe(true);
  });

  it('a later departure: a bad METAR now is only CAUTION when the forecast for then is good', () => {
    const fog = metar({ visib: '1/2', clouds: [{ cover: 'OVC', base: 200 }] });
    const clears = period({ timeFrom: NOW + 2 * HOUR, timeTo: NOW + 20 * HOUR, fcstChange: 'FM' });
    const t = taf([period({ visib: '1/2', clouds: [{ cover: 'OVC', base: 200 }], timeTo: NOW + 2 * HOUR }), clears]);
    const later = briefingVerdict([{ icao: 'KDAL', metar: fog, taf: t, runways, window: departureWindow(NOW + 3 * HOUR) }], DEFAULT_MINIMUMS, NOW);
    expect(later.level).toBe('CAUTION');
    expect(titles(later)).toContain('caution: KDAL now: ceiling 200 ft');
    // Leaving now, the METAR still decides.
    const now = briefingVerdict([{ icao: 'KDAL', metar: fog, taf: t, runways, window: departureWindow(NOW) }], DEFAULT_MINIMUMS, NOW);
    expect(now.level).toBe('NO-GO');
  });

  it('time past the end of the TAF is a CAUTION', () => {
    const v = briefingVerdict([{ icao: 'KDAL', metar: metar(), taf: taf([period()], { validTimeTo: NOW + 6 * HOUR }), runways, window: arrivalWindow(NOW + 8 * HOUR) }], DEFAULT_MINIMUMS, NOW);
    expect(titles(v)).toContain('caution: KDAL: forecast doesn’t reach your arrival yet');
  });

  it('no TAF for a far-off time is a CAUTION; within the hour it is fine', () => {
    expect(briefingVerdict([{ icao: 'KDAL', metar: metar(), runways, window: arrivalWindow(NOW + 3 * HOUR) }], DEFAULT_MINIMUMS, NOW).level).toBe('CAUTION');
    expect(briefingVerdict([{ icao: 'KDAL', metar: metar(), runways, window: departureWindow(NOW) }], DEFAULT_MINIMUMS, NOW).level).toBe('GO');
  });

  it('a borrowed TAF says whose it is', () => {
    const v = briefingVerdict([{ icao: 'KADS', metar: metar(), taf: taf([period(), lowLater]), tafFrom: { icao: 'KDAL', distNm: 9 }, runways, window: arrivalWindow(NOW + 5 * HOUR) }], DEFAULT_MINIMUMS, NOW);
    expect(v.findings.find((f) => f.level === 'fail')!.detail).toContain('KDAL TAF, 9 NM away');
  });
});

describe('trend and nearby TAF', () => {
  it('VFR now → MVFR by 1600Z', () => {
    const t = taf([period(), lowLater]);
    const tr = worseningTrend(metar(), periodsInWindow(t, arrivalWindow(NOW + 4.5 * HOUR)), NOW);
    expect(tr).toMatchObject({ now: 'VFR', then: 'MVFR', bySec: NOW + 4 * HOUR });
    expect(worseningTrend(metar(), periodsInWindow(t, arrivalWindow(NOW + HOUR)), NOW)).toBeNull();
  });

  it('the trip row shows the trend and forecast lines', () => {
    const r = tripRow({ icao: 'KDAL', metar: metar(), taf: taf([period(), lowLater]), window: arrivalWindow(NOW + 4.5 * HOUR) }, NOW);
    expect(r.category).toBe('MVFR');
    expect(r.trend).toBe('Getting worse: VFR now → MVFR by 1600Z');
    expect(r.lines).toHaveLength(2);
  });

  it('borrows the closest TAF within 25 NM', () => {
    const here = { lat: 32.85, lon: -96.85 };
    const tafs = [taf([], { icaoId: 'KDFW', lat: 32.9, lon: -97.04 }), taf([], { icaoId: 'KFTW' }), taf([], { icaoId: 'KXXX', lat: 34, lon: -96 })];
    const n = nearestTaf(here, tafs, { KFTW: { lat: 32.82, lon: -97.36 } }, 'KDAL');
    expect(n?.icao).toBe('KDFW');
    expect(n?.distNm).toBe(10);
    expect(nearestTaf(here, [tafs[2]], {}, 'KDAL')).toBeNull();
  });
});
