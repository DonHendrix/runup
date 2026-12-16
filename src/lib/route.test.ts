import { describe, expect, it } from 'vitest';
import { distanceNm } from './geo';
import { isOutage, isVorOrNdb, kindsFor, legsOf, nearNavaids, pickWaypoints, readAirports, readFixes, readNavaids, routeText, splitVia, type Waypoint } from './route';

const AUS = { lat: 30.19, lon: -97.67 };
const DAL = { lat: 32.85, lon: -96.85 };

describe('typing waypoints', () => {
  it('splits what you type, leaving out DCT and junk', () => {
    expect(splitVia('cwk, act dct blubl')).toEqual(['CWK', 'ACT', 'BLUBL']);
    expect(splitVia('  ')).toEqual([]);
    expect(splitVia('A TOOLONGNAME CWK')).toEqual(['CWK']);
    expect(splitVia(Array(50).fill('ACT').join(' '))).toHaveLength(40);
  });

  it('knows what kind of place an id can be', () => {
    expect(kindsFor('BLUBL')).toEqual(['fix']);
    expect(kindsFor('ACT')).toEqual(['navaid', 'airport']);
    expect(kindsFor('KTPL')).toEqual(['airport']);
    expect(kindsFor('T82')).toEqual(['airport']);
  });
});

describe('reading the lookups', () => {
  it('navaids, fixes and airports (by the id you typed)', () => {
    expect(readNavaids([{ id: 'ACT', type: 'VORTAC', name: 'WACO', lat: 31.662, lon: -97.269 }, { id: 'BAD' }])).toEqual([
      { id: 'ACT', kind: 'navaid', type: 'VORTAC', name: 'Waco VORTAC', pos: { lat: 31.662, lon: -97.269 } },
    ]);
    expect(readFixes([{ id: 'BLUBL', lat: '31.1', lon: '-97.2' }])[0]).toMatchObject({ id: 'BLUBL', kind: 'fix', pos: { lat: 31.1, lon: -97.2 } });
    expect(readAirports([{ icaoId: 'KTPL', name: 'DRAUGHON-MILLER CENTRAL TEXAS RGNL', lat: 31.15, lon: -97.41 }], { KTPL: 'KTPL' })[0])
      .toMatchObject({ id: 'KTPL', kind: 'airport', name: 'Draughon-Miller Central Texas Rgnl' });
    // "ACT" typed, the airport answers as KACT
    expect(readAirports([{ icaoId: 'KACT', lat: 31.61, lon: -97.23 }], { ACT: 'ACT', KACT: 'ACT' })[0].id).toBe('ACT');
  });
});

describe('picking the right place', () => {
  const vor: Waypoint = { id: 'ACT', kind: 'navaid', type: 'VORTAC', pos: { lat: 31.662, lon: -97.269 } };
  const airport: Waypoint = { id: 'ACT', kind: 'airport', pos: { lat: 31.61, lon: -97.23 } };
  const farNdb: Waypoint = { id: 'XYZ', kind: 'navaid', type: 'NDB', pos: { lat: 45, lon: -120 } };
  const nearNdb: Waypoint = { id: 'XYZ', kind: 'navaid', type: 'NDB', pos: { lat: 30.6, lon: -97.5 } };

  it('a navaid before an airport, and the nearest of two with one name', () => {
    const [a, b, c] = pickWaypoints(['ACT', 'XYZ', 'NOPE'], { ACT: [airport, vor], XYZ: [farNdb, nearNdb], NOPE: [] }, AUS);
    expect(a).toBe(vor);
    expect(b).toBe(nearNdb);
    expect(c).toBeNull();
    expect(pickWaypoints(['ACT'], { ACT: [airport] }, AUS)[0]).toBe(airport);
  });

  it('makes legs', () => {
    const legs = legsOf([{ id: 'KAUS', pos: AUS }, { id: 'ACT', pos: vor.pos }, { id: 'KDAL', pos: DAL }]);
    expect(legs.map((l) => `${l.from}-${l.to}`)).toEqual(['KAUS-ACT', 'ACT-KDAL']);
    expect(legs[0].distanceNm).toBeCloseTo(distanceNm(AUS, vor.pos), 6);
    expect(legs[0].courseTrue).toBeGreaterThan(0);
    expect(legs[0].courseTrue).toBeLessThan(30);
    expect(routeText('KAUS', ['ACT'], 'KDAL')).toBe('KAUS → ACT → KDAL');
  });
});

describe('navaids near the route', () => {
  const path = [AUS, DAL];
  const n = (id: string, type: string, lat: number, lon: number): Waypoint => ({ id, kind: 'navaid', type, pos: { lat, lon } });

  it('VORs and NDBs within the distance, in route order; waypoint navaids always', () => {
    const found = [
      n('TTT', 'VOR/DME', 32.87, -97.04), // near DAL
      n('CWK', 'VORTAC', 30.38, -97.53), // near AUS
      n('FAR', 'VOR', 31.5, -100), // far west
      n('TAC', 'TACAN', 31.5, -97.3), // not a VOR or NDB
      n('CWK', 'VORTAC', 30.38, -97.53), // twice in the answers
    ];
    const way = n('ELP', 'VORTAC', 31.81, -106.28);
    const list = nearNavaids(found, path, 25, [way]);
    expect(list.map((x) => x.id)).toEqual(['ELP', 'CWK', 'TTT'].sort((a, b) => list.find((x) => x.id === a)!.alongNm - list.find((x) => x.id === b)!.alongNm));
    expect(list.find((x) => x.id === 'ELP')).toMatchObject({ waypoint: true });
    expect(list.find((x) => x.id === 'CWK')!.offRouteNm).toBeLessThan(25);
    expect(list.map((x) => x.id)).not.toContain('FAR');
    expect(list.map((x) => x.id)).not.toContain('TAC');
    expect(isVorOrNdb('NDB/DME')).toBe(true);
    expect(isVorOrNdb('VOT')).toBe(false);
  });

  it('knows an outage', () => {
    expect(isOutage('!ACT 10/012 ACT NAV VORTAC U/S')).toBe(true);
    expect(isOutage('!AUS 10/013 AUS NAV VOR/DME DME UNUSABLE 180-240')).toBe(true);
    expect(isOutage('!AUS 10/014 AUS NAV VOR/DME UNMONITORED')).toBe(false);
  });
});

describe('the navaid list Runup carries', () => {
  it('has the navaids aviationweather.gov didn’t return, named plainly', async () => {
    const { allNavaids } = await import('./route');
    const list = await allNavaids();
    expect(list.length).toBeGreaterThan(2000);
    const szw = list.find((w) => w.id === 'SZW')!;
    expect(szw).toMatchObject({ kind: 'navaid', type: 'VORTAC', name: 'Seminole VORTAC' });
    expect(szw.pos.lat).toBeCloseTo(30.556, 2);
    for (const id of ['GPT', 'BFM', 'OCF', 'ACT', 'CWK']) expect(list.some((w) => w.id === id)).toBe(true);
  });

  it('a navaid on the list is used before an airport with the same name', async () => {
    const { lookupWaypoints } = await import('./route');
    const calls: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: string) => { calls.push(String(u)); return new Response('[]'); }) as typeof fetch;
    try {
      const found = await lookupWaypoints(['GPT', 'SZW']);
      expect(found.SZW[0]).toMatchObject({ kind: 'navaid', name: 'Seminole VORTAC' });
      expect(found.GPT[0].kind).toBe('navaid');
      expect(calls).toEqual([]); // nothing to ask aviationweather.gov
    } finally {
      globalThis.fetch = real;
    }
  });
});
