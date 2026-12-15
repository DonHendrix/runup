import { describe, expect, it } from 'vitest';
import { densityAltitude } from './densityAltitude';
import { distanceNm, distanceToRouteNm } from './geo';
import { formatVariation, modelVariation, parseMagdec } from './magvar';

describe('densityAltitude', () => {
  it('matches the worked example: 5,434 ft, 30°C, 30.12 inHg', () => {
    const d = densityAltitude(5434, 30, 30.12);
    expect(Math.round(d.pressureAltitude)).toBe(5234);
    expect(d.standardTemp).toBeCloseTo(4.5, 1);
    expect(Math.round(d.densityAltitude / 10) * 10).toBe(8290);
  });
  it('equals field elevation on a standard day at sea level', () => {
    expect(densityAltitude(0, 15, 29.92).densityAltitude).toBeCloseTo(0);
  });
});

describe('magnetic variation', () => {
  it('reads the airport data format', () => {
    expect(parseMagdec('01W')).toBe(-1);
    expect(parseMagdec('15E')).toBe(15);
    expect(parseMagdec(null)).toBeNull();
    expect(formatVariation(-1)).toBe('1°W');
  });
  it('computes it from the World Magnetic Model when needed', () => {
    // Seattle is about 15°E, New Orleans about 1–2°W.
    expect(modelVariation(47.45, -122.31)).toBeGreaterThan(13);
    expect(modelVariation(47.45, -122.31)).toBeLessThan(17);
    expect(modelVariation(29.99, -90.26)).toBeLessThan(1);
    expect(modelVariation(29.99, -90.26)).toBeGreaterThan(-4);
  });
});

describe('geo', () => {
  const KMSY = { lat: 29.9933, lon: -90.259 };
  const KBTR = { lat: 30.5332, lon: -91.1496 };
  it('measures distance (KMSY to KBTR is about 55 nm)', () => {
    expect(Math.round(distanceNm(KMSY, KBTR))).toBeGreaterThan(50);
    expect(Math.round(distanceNm(KMSY, KBTR))).toBeLessThan(60);
  });
  it('measures distance from the route line', () => {
    // A point 0.25° of latitude (15 nm) north of a west-east route.
    const a = { lat: 30, lon: -91 }, b = { lat: 30, lon: -89 };
    expect(distanceToRouteNm({ lat: 30.25, lon: -90 }, a, b)).toBeCloseTo(15, 0);
    // Beyond the end of the line, it measures to the end point.
    expect(distanceToRouteNm({ lat: 30, lon: -88.5 }, a, b)).toBeGreaterThan(20);
  });
});
