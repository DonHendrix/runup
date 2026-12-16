import { describe, expect, it } from 'vitest';
import { expandAirways, type AirwayTable } from './airways';

// A made-up pair of airways that cross at MEETS.
const T: AirwayTable = {
  V1: [
    [['AAA', 30, -97], ['BBBBB', 30.5, -97], ['MEETS', 31, -97], ['CCC', 31.5, -97]],
    [['HNL', 21, -158], ['FARAW', 21.5, -158]], // the same name somewhere else
  ],
  V2: [[['WWWWW', 31, -98], ['MEETS', 31, -97], ['EEE', 31, -96], ['', 31, -95.5], ['FFF', 31, -95]]],
  T82: [[['XXX', 40, -100], ['YYY', 40, -101]]],
};

describe('filling in airways', () => {
  it('fills in the points between the entry and exit, either way', () => {
    expect(expandAirways(['KAAA', 'AAA', 'V1', 'CCC', 'KCCC'], T)).toEqual({
      ids: ['KAAA', 'AAA', 'BBBBB', 'MEETS', 'CCC', 'KCCC'], filled: ['V1 (AAA to CCC, 2 points)'], warnings: [],
    });
    expect(expandAirways(['KCCC', 'CCC', 'V1', 'AAA', 'KAAA'], T).ids).toEqual(['KCCC', 'CCC', 'MEETS', 'BBBBB', 'AAA', 'KAAA']);
  });

  it('goes from one airway to the next where they meet', () => {
    const r = expandAirways(['KAAA', 'AAA', 'V1', 'V2', 'FFF', 'KFFF'], T);
    expect(r.ids).toEqual(['KAAA', 'AAA', 'BBBBB', 'MEETS', 'EEE', '3100N09530W', 'FFF', 'KFFF']);
    expect(r.filled).toEqual(['V1 (AAA to MEETS, 1 point)', 'V2 (MEETS to FFF, 2 points)']);
  });

  it('leaves out an airway the points aren’t on, with a warning', () => {
    const r = expandAirways(['KAAA', 'BBBBB', 'V2', 'CCC', 'KCCC'], T);
    expect(r.ids).toEqual(['KAAA', 'BBBBB', 'CCC', 'KCCC']);
    expect(r.warnings[0]).toMatch(/V2 left out: BBBBB and CCC aren’t both on V2/);
  });

  it('keeps an airport that shares a name with an airway', () => {
    expect(expandAirways(['KAAA', 'AAA', 'T82', 'CCC', 'KCCC'], T).ids).toEqual(['KAAA', 'AAA', 'T82', 'CCC', 'KCCC']);
  });
});
