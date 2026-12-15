import { describe, expect, it } from 'vitest';
import { categorize, localTime, notamBody, plainText, sortNotams, whenText } from './notamPlain';

const n = (text: string, extra = {}) => ({ id: text, icao: 'KHOU', text, ...extra });

describe('plain-English NOTAMs', () => {
  it('drops the header and the time range', () => {
    expect(notamBody('!TYR 10/014 TYR RWY 04/22 CLSD 2010201400-2010202200')).toBe('RWY 04/22 CLSD');
    expect(notamBody('!HOU 10/123 HOU AD AP BCN U/S 2510191200-2510262359EST')).toBe('AD AP BCN U/S');
  });

  it('spells out the common contractions', () => {
    expect(plainText('!TYR 10/014 TYR RWY 04/22 CLSD 2010201400-2010202200')).toBe('Runway 04/22 closed');
    expect(plainText('!HOU 10/123 HOU AD AP BCN U/S')).toBe('Airport beacon out of service');
    expect(plainText('!HOU 10/124 HOU TWY B BTN TWY A AND TWY C CLSD')).toBe('Taxiway B between taxiway A and taxiway C closed');
    expect(plainText('!HOU 10/125 HOU RWY 13R PAPI U/S')).toBe('Runway 13R PAPI out of service');
  });

  it('never expands taxiway letters or unknown words', () => {
    expect(plainText('!HOU 10/126 HOU TWY E CLSD')).toBe('Taxiway E closed');
    expect(plainText('!HOU 10/127 HOU XYZZY FOO')).toBe('XYZZY FOO');
  });

  it('sorts runway closures before taxiways, lighting and the rest', () => {
    const list = [
      n('!HOU 1/1 HOU OBST TOWER LGT U/S 1.2NM E'),
      n('!HOU 1/2 HOU TWY B CLSD'),
      n('!HOU 1/3 HOU RWY 13R PAPI U/S'),
      n('!HOU 1/4 HOU RWY 04/22 CLSD'),
      n('!HOU 1/5 HOU AIRSPACE UAS WI AN AREA DEFINED AS 2NM RADIUS'),
    ];
    expect(sortNotams(list).map((x) => categorize(x.text))).toEqual(['Runway closed', 'Taxiway', 'Lighting', 'Airspace', 'Obstacle']);
  });

  it('writes times in the local time zone', () => {
    expect(localTime('2026-10-20T22:00:00Z', 'America/Chicago')).toBe('Tue 20 Oct, 5:00 PM CDT');
    const now = Date.parse('2026-10-20T18:00:00Z');
    expect(whenText(n('x', { start: '2026-10-20T14:00:00Z', end: '2026-10-20T22:00:00Z' }), now, 'America/Chicago')).toBe('In effect until Tue 20 Oct, 5:00 PM CDT');
    expect(whenText(n('x', { start: '2026-10-21T14:00:00Z', end: '2026-10-21T22:00:00Z', estimated: true }), now, 'America/Chicago'))
      .toBe('From Wed 21 Oct, 9:00 AM CDT until Wed 21 Oct, 5:00 PM CDT (estimated)');
    expect(whenText(n('x', { start: '2026-10-20T14:00:00Z' }), now, 'America/Chicago')).toBe('In effect, permanent');
  });
  it('strips the header of FDC NOTAMs too (one-digit year)', () => {
    expect(notamBody('!FDC 6/4512 ZHU LA..AIRSPACE BATON ROUGE, LA..TEMPORARY FLIGHT RESTRICTIONS 2610211400-2610212200')).toBe('LA..AIRSPACE BATON ROUGE, LA..TEMPORARY FLIGHT RESTRICTIONS');
  });
});

describe('navaid ids', () => {
  it('keeps a navaid id that looks like a contraction', () => {
    expect(plainText('!FTW 10/220 ZFW AIRSPACE PJE WI 3NM RADIUS OF ACT VOR SFC-FL120')).toMatch(/ACT VOR/);
    expect(plainText('!FTW 10/221 ZFW RWY ACT')).not.toMatch(/ACT/);
  });
});
