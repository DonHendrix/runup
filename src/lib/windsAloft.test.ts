import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeGroup, forecastFor, parseFb, routeWinds, windAt } from './windsAloft';

const TEXT = readFileSync(new URL('../test/fixtures/fb-winds-sample.txt', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 9, 22, 15, 0) / 1000; // 22 Oct 2026 15:00Z

describe('reading FB winds aloft', () => {
  it('decodes groups', () => {
    expect(decodeGroup('2635+03', 9000)).toEqual({ dir: 260, spd: 35, temp: 3 });
    expect(decodeGroup('1812', 3000)).toEqual({ dir: 180, spd: 12, temp: null });
    expect(decodeGroup('9900', 3000)).toEqual({ dir: null, spd: 0, temp: null });
    // 73 − 50 = 23 → 230°, 15 + 100 = 115 kt
    expect(decodeGroup('7315-01', 12000)).toEqual({ dir: 230, spd: 115, temp: -1 });
    // Above 24,000 ft temperatures are negative without a sign
    expect(decodeGroup('266038', 30000)).toEqual({ dir: 260, spd: 60, temp: -38 });
  });

  it('matches groups to levels by column, so a blank 3,000 ft stays blank', () => {
    const f = parseFb(TEXT, NOW)!;
    expect(f.levels).toEqual([3000, 6000, 9000, 12000, 18000, 24000, 30000, 34000, 39000]);
    expect(f.stations.ABI[3000]).toBeUndefined();
    expect(f.stations.ABI[6000]).toEqual({ dir: 240, spd: 20, temp: 15 });
    expect(f.stations.ABQ[6000]).toBeUndefined();
    expect(f.stations.ABQ[9000]).toEqual({ dir: 270, spd: 25, temp: 6 });
    expect(f.stations.AUS[3000]).toEqual({ dir: 180, spd: 12, temp: null });
  });

  it('reads the valid and for-use times', () => {
    const f = parseFb(TEXT, NOW)!;
    expect(new Date(f.validAt * 1000).toISOString()).toBe('2026-10-22T18:00:00.000Z');
    expect(new Date(f.useFrom * 1000).toISOString()).toBe('2026-10-22T14:00:00.000Z');
    expect(new Date(f.useTo * 1000).toISOString()).toBe('2026-10-22T21:00:00.000Z');
    expect(f.basedOn).toBe('Data based on 1200Z on the 22');
  });

  it('handles a for-use window across midnight', () => {
    const f = parseFb(TEXT.replace('VALID 221800Z   FOR USE 1400-2100Z', 'VALID 230000Z   FOR USE 2100-0600Z'), NOW)!;
    expect(new Date(f.useFrom * 1000).toISOString()).toBe('2026-10-22T21:00:00.000Z');
    expect(new Date(f.useTo * 1000).toISOString()).toBe('2026-10-23T06:00:00.000Z');
  });

  it('picks the forecast for the departure time', () => {
    const a = parseFb(TEXT, NOW)!;
    const b = { ...a, validAt: a.validAt + 6 * 3600, useFrom: a.useTo, useTo: a.useTo + 6 * 3600 };
    expect(forecastFor([a, b], NOW)).toBe(a);
    expect(forecastFor([a, b], a.useTo + 60)).toBe(b);
    expect(forecastFor([a, b], a.useTo + 24 * 3600)).toBe(b); // none covers it: closest valid time
  });

  it('gives nothing for text that isn’t an FB', () => {
    expect(parseFb('<html>error</html>', NOW)).toBeNull();
  });
});

describe('winds along the route', () => {
  const f = parseFb(TEXT, NOW)!;
  const pts = { AUS: { lat: 30.29, lon: -97.70 }, DAL: { lat: 32.85, lon: -96.85 }, ELP: { lat: 31.81, lon: -106.28 } };
  const from = { lat: 30.19, lon: -97.67 }; // KAUS
  const to = { lat: 32.85, lon: -96.85 }; // KDAL

  it('uses the places near the route, not far ones', () => {
    const w = routeWinds(f, pts, from, to)!;
    expect(w.stations.map((s) => s.id)).toEqual(['DAL', 'AUS']);
    const at9 = w.levels.find((l) => l.level === 9000)!;
    // AUS 220/20 and DAL 220/24: blended, it is 220° at between 20 and 24 kt
    expect(at9.dir).toBe(220);
    expect(at9.spd).toBeGreaterThanOrEqual(20);
    expect(at9.spd).toBeLessThanOrEqual(24);
  });

  it('blends between levels and fills the 3,000 ft temperature', () => {
    const w = routeWinds(f, { AUS: pts.AUS }, from, from)!;
    const at = windAt(w, 7500)!;
    // Halfway from 6,000 (200°/15) to 9,000 (220°/20), +16 to +10 °C
    expect(at.temp).toBe(13);
    expect(at.dir).toBeGreaterThan(201);
    expect(at.dir).toBeLessThan(220);
    // 3,000 ft has no temperature: 6,000 ft's +16 plus 2 °C per 1,000 ft lower = +22
    expect(windAt(w, 3000)!.temp).toBe(22);
  });

  it('nothing when no FB place is near', () => {
    expect(routeWinds(f, { ELP: pts.ELP }, from, to)).toBeNull();
  });
});

describe('winds along a route with waypoints', () => {
  const f = parseFb(TEXT, NOW)!;
  const pts = { AUS: { lat: 30.29, lon: -97.70 }, DAL: { lat: 32.85, lon: -96.85 }, ELP: { lat: 31.81, lon: -106.28 } };
  it('samples every leg, so a dog-leg west picks up places out there', () => {
    const aus = { lat: 30.19, lon: -97.67 }, west = { lat: 31.6, lon: -104.5 }, dal = { lat: 32.85, lon: -96.85 };
    expect(routeWinds(f, pts, aus, dal)!.stations.map((s) => s.id)).not.toContain('ELP');
    expect(routeWinds(f, pts, aus, west, dal)!.stations.map((s) => s.id)).toContain('ELP');
  });
});
