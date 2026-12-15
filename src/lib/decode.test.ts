import { describe, expect, it } from 'vitest';
import { ceilingFt, describeClouds, describeWeather, describeWind, parseVisibility, zRange } from './decode';
import { flightCategory } from './category';

describe('parseVisibility', () => {
  it('reads the formats the API uses', () => {
    expect(parseVisibility(10)).toBe(10);
    expect(parseVisibility('10+')).toBe(10);
    expect(parseVisibility('6+')).toBe(6);
    expect(parseVisibility('1/2')).toBe(0.5);
    expect(parseVisibility('1 1/2')).toBe(1.5);
    expect(parseVisibility('P6SM')).toBe(6);
    expect(parseVisibility(null)).toBeNull();
  });
});

describe('ceilingFt', () => {
  it('uses the lowest broken or overcast layer', () => {
    expect(ceilingFt([{ cover: 'FEW', base: 1000 }, { cover: 'BKN', base: 2500 }, { cover: 'OVC', base: 4000 }])).toBe(2500);
  });
  it('has no ceiling with only few or scattered clouds', () => {
    expect(ceilingFt([{ cover: 'SCT', base: 800 }])).toBeNull();
  });
  it('counts vertical visibility as a ceiling', () => {
    expect(ceilingFt([], 300)).toBe(300);
  });
});

describe('plain English', () => {
  it('describes wind', () => {
    expect(describeWind(180, 12, 20)).toBe('From 180° at 12 kt, gusting 20');
    expect(describeWind(90, 5, null)).toBe('From 090° at 5 kt');
    expect(describeWind('VRB', 3, null)).toBe('Variable at 3 kt');
    expect(describeWind(0, 0, null)).toBe('Calm');
  });
  it('describes clouds', () => {
    expect(describeClouds([{ cover: 'FEW', base: 4500 }, { cover: 'OVC', base: 2500 }])).toBe(
      'Few clouds at 4,500 ft, Overcast at 2,500 ft',
    );
    expect(describeClouds([{ cover: 'CLR', base: null }])).toBe('Clear');
  });
  it('describes weather codes', () => {
    expect(describeWeather('-RA BR')).toBe('Light rain, mist');
    expect(describeWeather('+TSRA')).toBe('Heavy thunderstorm with rain');
    expect(describeWeather('VCSH')).toBe('Showers nearby');
    expect(describeWeather('')).toBeNull();
  });
  it('formats time ranges in Zulu', () => {
    const t = Date.UTC(2026, 9, 20, 18) / 1000;
    expect(zRange(t, t + 3 * 3600)).toBe('18–21Z');
  });
});

describe('flightCategory', () => {
  it('follows the FAA definitions', () => {
    expect(flightCategory(null, 10)).toBe('VFR');
    expect(flightCategory(3500, 6)).toBe('VFR');
    expect(flightCategory(3000, 10)).toBe('MVFR');
    expect(flightCategory(null, 4)).toBe('MVFR');
    expect(flightCategory(800, 10)).toBe('IFR');
    expect(flightCategory(null, 2)).toBe('IFR');
    expect(flightCategory(400, 10)).toBe('LIFR');
    expect(flightCategory(null, 0.5)).toBe('LIFR');
  });
});
