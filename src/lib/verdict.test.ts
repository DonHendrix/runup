import { describe, expect, it } from 'vitest';
import type { Metar, Taf, TafPeriod } from './api';
import { DEFAULT_MINIMUMS } from './minimums';
import { briefingVerdict, completeTafPeriods } from './verdict';

const NOW = Date.UTC(2026, 9, 20, 18) / 1000;
const HOUR = 3600;
const runways = [{ id: '18/36' }];

// A nice day: wind down the runway, no ceiling, 10+ miles.
function metar(overrides: Partial<Metar> = {}): Metar {
  return {
    icaoId: 'KMSY', obsTime: NOW - 600, rawOb: '',
    wdir: 180, wspd: 8, wgst: null, visib: '10+', altim: 1015, temp: 25, dewp: 15,
    wxString: null, clouds: [{ cover: 'FEW', base: 5000 }],
    ...overrides,
  };
}

function period(overrides: Partial<TafPeriod> = {}): TafPeriod {
  return {
    timeFrom: NOW - HOUR, timeTo: NOW + 6 * HOUR, fcstChange: null, probability: null,
    wdir: 180, wspd: 8, wgst: null, visib: '6+', wxString: null, clouds: [{ cover: 'FEW', base: 5000 }],
    ...overrides,
  };
}

const taf = (fcsts: TafPeriod[]): Taf => ({ icaoId: 'KMSY', rawTAF: '', issueTime: '', validTimeFrom: NOW - HOUR, validTimeTo: NOW + 24 * HOUR, fcsts });

describe('briefingVerdict', () => {
  it('is GO on a nice day', () => {
    const v = briefingVerdict([{ icao: 'KMSY', metar: metar(), taf: taf([period()]), runways }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('GO');
    expect(v.findings).toEqual([]);
  });

  it('is NO-GO when the ceiling is below minimums', () => {
    const v = briefingVerdict([{ icao: 'KMSY', metar: metar({ clouds: [{ cover: 'BKN', base: 1500 }] }), runways }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('NO-GO');
    expect(v.findings[0].title).toBe('KMSY ceiling 1,500 ft');
  });

  it('is CAUTION when a value is within 10% of a limit', () => {
    // Ceiling 3,200 ft is above 3,000 but within 10%.
    const v = briefingVerdict([{ icao: 'KMSY', metar: metar({ clouds: [{ cover: 'OVC', base: 3200 }] }), runways }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('CAUTION');
  });

  it('is NO-GO when the gust is too strong', () => {
    const v = briefingVerdict([{ icao: 'KMSY', metar: metar({ wspd: 15, wgst: 28 }), runways }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('NO-GO');
    expect(v.findings.map((f) => f.title)).toContain('KMSY gusts 28 kt');
  });

  it('is NO-GO when crosswind is too strong', () => {
    const v = briefingVerdict([{ icao: 'KMSY', metar: metar({ wdir: 260, wspd: 15 }), runways }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('NO-GO');
    expect(v.findings[0].title).toBe('KMSY runway 18 crosswind 15 kt');
  });

  it('is CAUTION when the TAF fails soon', () => {
    const soonIfr = period({ fcstChange: 'TEMPO', timeFrom: NOW + HOUR, timeTo: NOW + 4 * HOUR, wspd: null, visib: 2, clouds: [] });
    const v = briefingVerdict([{ icao: 'KMSY', metar: metar(), taf: taf([period(), soonIfr]), runways }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('CAUTION');
    expect(v.findings[0].title).toBe('KMSY forecast visibility 2 SM');
  });

  it('ignores TAF trouble well beyond the next few hours', () => {
    const later = period({ fcstChange: 'FM', timeFrom: NOW + 10 * HOUR, timeTo: NOW + 20 * HOUR, clouds: [{ cover: 'OVC', base: 500 }] });
    const v = briefingVerdict([{ icao: 'KMSY', metar: metar(), taf: taf([period(), later]), runways }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('GO');
  });

  it('is NO-GO when an airport has no METAR', () => {
    const v = briefingVerdict([{ icao: 'KXYZ' }], DEFAULT_MINIMUMS, NOW);
    expect(v.level).toBe('NO-GO');
  });
});

describe('completeTafPeriods', () => {
  it('fills TEMPO gaps from the period before', () => {
    const [, tempo] = completeTafPeriods([period(), period({ fcstChange: 'TEMPO', wspd: null, visib: 3, clouds: [] })]);
    expect(tempo.wspd).toBe(8);
    expect(tempo.visib).toBe(3);
    expect(tempo.clouds).toEqual([{ cover: 'FEW', base: 5000 }]);
  });
});

describe('briefingVerdict with weight & balance', () => {
  it('a W&B failure makes the briefing NO-GO even in good weather', () => {
    const v = briefingVerdict([], DEFAULT_MINIMUMS, 0, {
      checked: 1,
      passed: 0,
      findings: [{ level: 'fail', title: 'N101RU: Takeoff 2,623 lb is 73 lb over the 2,550 lb max takeoff weight.', detail: 'Weight & balance' }],
    });
    expect(v.level).toBe('NO-GO');
    expect(v.checked).toBe(1);
  });
});
