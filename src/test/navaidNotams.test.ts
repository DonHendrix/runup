// Waypoint routes and navaids on the server: NOTAMs along every leg, NOTAMs for the
// navaids themselves, and airspace NOTAMs placed from a navaid ("3NM RADIUS OF ACT VOR").
/// <reference types="node" />
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { isNavaidNotam, navaidRef } from '../../worker/notamShapes';
import { checkPath, fetchNotams, placeFromNavaid, resetNmsToken } from '../../worker/notams';
import { syncNotams } from '../../worker/notamSync';
import { fakeD1 } from './backend';

const AUS = { lat: 30.19, lon: -97.67 };
const ACT = { lat: 31.662, lon: -97.269 }; // Waco VORTAC
const DAL = { lat: 32.85, lon: -96.85 };
const ELP = { lat: 31.81, lon: -106.28 };
const NOW = Date.UTC(2026, 9, 23, 15);

describe('reading navaid NOTAMs', () => {
  it('finds a place given from a navaid', () => {
    expect(navaidRef('!FTW 10/001 ZFW AIRSPACE PJE WI 3NM RADIUS OF ACT VOR SFC-FL180')).toEqual({ id: 'ACT', brg: null, mag: false, dist: 0, r: 3 });
    expect(navaidRef('!FTW 10/002 ZFW AIRSPACE UAS WI AN AREA DEFINED AS 2NM RADIUS OF ACT180010 SFC-400FT AGL')).toEqual({ id: 'ACT', brg: 180, mag: true, dist: 10, r: 2 });
    expect(navaidRef('!FTW 10/003 ZFW AIRSPACE PJE 12NM NW OF ACT 5000FT-FL120')).toEqual({ id: 'ACT', brg: 315, mag: false, dist: 12, r: 0 });
    expect(navaidRef('!FTW 10/004 ZFW AIRSPACE UAS WI 1NM RADIUS 3.5NM SSE CWK SFC-200FT')).toEqual({ id: 'CWK', brg: 157.5, mag: false, dist: 3.5, r: 1 });
    expect(navaidRef('!HOU 10/108 HOU RWY 04/22 CLSD')).toBeNull();
    expect(navaidRef('!FDC 6/1 ZHU AIRSPACE 5NM RADIUS OF THE AREA SFC-FL180')).toBeNull();
  });

  it('knows a NOTAM about the navaid itself, and leaves out the airport’s ILS', () => {
    expect(isNavaidNotam('!ACT 10/012 ACT NAV VORTAC U/S 2610230000-2610302359')).toBe(true);
    expect(isNavaidNotam('!AUS 10/013 AUS NAV VOR/DME DME UNUSABLE 180-240 BEYOND 20NM BLW 3000FT')).toBe(true);
    expect(isNavaidNotam('!ACT 10/014 ACT NAV ILS RWY 19 LOC U/S')).toBe(false);
    expect(isNavaidNotam('!ACT 10/015 ACT RWY 14/32 CLSD')).toBe(false);
  });

  it('works out where a NOTAM given from a navaid is', () => {
    const at = placeFromNavaid({ id: 'ACT', brg: null, mag: false, dist: 0, r: 3 }, { id: 'ACT', ...ACT });
    expect(at).toEqual({ c: [ACT.lat, ACT.lon], r: 3 });
    const nw = placeFromNavaid({ id: 'ACT', brg: 315, mag: false, dist: 12, r: 0 }, { id: 'ACT', ...ACT });
    expect(nw.c![0]).toBeCloseTo(ACT.lat + 12 * Math.SQRT1_2 / 60, 3);
    expect(nw.c![1]).toBeLessThan(ACT.lon);
  });

  it('checks every leg, and measures along the legs', () => {
    // A TFR at ACT: far from the straight AUS–DAL line? No: ACT is near it. One off to the west is near only a dog-leg.
    const west = { c: [31.0, -98.6] as [number, number], r: 2 };
    const dogleg = [AUS, { lat: 31.0, lon: -98.5 }, DAL];
    expect(checkPath(west, [AUS, DAL], 10)).toBeNull();
    const hit = checkPath(west, dogleg, 10)!;
    expect(hit.offRouteNm).toBeLessThan(10);
    expect(hit.alongNm).toBeGreaterThan(60); // past the first leg's start
  });
});

describe('the briefing', () => {
  beforeEach(() => resetNmsToken());
  const KEYS = { FAA_NMS_CLIENT_ID: 'id', FAA_NMS_CLIENT_SECRET: 'secret' };
  const member = (id: string, loc: string, text: string) => `<aixm:member><AIXMBasicMessage gml:id="${id}"><event:NOTAM gml:id="n">
<event:type>N</event:type><event:location>${loc}</event:location><event:effectiveStart>202610200000</event:effectiveStart><event:effectiveEnd>202612312359</event:effectiveEnd>
<event:text>${text}</event:text><event:translation><event:NOTAMTranslation><event:type>LOCAL_FORMAT</event:type><event:simpleText>!${loc} 10/001 ${loc} ${text}</event:simpleText></event:NOTAMTranslation></event:translation>
</event:NOTAM></AIXMBasicMessage></aixm:member>`;
  const FILE = `<x timeStamp="2026-10-23T09:59:00Z">${[
    member('NMS_ID_1', 'ACT', 'NAV VORTAC U/S'),
    member('NMS_ID_2', 'ACT', 'RWY 14/32 CLSD'), // the Waco airport, also "ACT": not a navaid NOTAM
    member('NMS_ID_3', 'ZFW', 'AIRSPACE PJE WI 3NM RADIUS OF ACT VOR SFC-FL180'),
    member('NMS_ID_4', 'ZFW', 'AIRSPACE PJE WI 3NM RADIUS OF ELP VOR SFC-FL180'), // a navaid far away
    member('NMS_ID_5', 'CWK', 'NAV VORTAC DME UNUSABLE 180-240 BEYOND 20NM BLW 3000FT'),
  ].join('')}</x>`;
  const fetcher = async (url: string) => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/token')) return json({ access_token: 't', expires_in: 1799 });
    if (url.startsWith('https://files.example/')) return new Response(gzipSync(FILE));
    if (url.includes('/notams/il')) return json({ data: { url: 'https://files.example/il.gz' } });
    return json({ data: { geojson: [] } });
  };

  it('gives each navaid’s own NOTAMs, and places the ones given from a navaid', async () => {
    const env = { ...KEYS, DB: fakeD1() };
    expect(await syncNotams(env, fetcher, NOW)).toMatch(/^daily download: 5/);
    const route = {
      from: AUS, to: DAL, widthNm: 10, path: [AUS, ACT, DAL],
      navaids: [{ id: 'ACT', ...ACT }, { id: 'CWK', lat: 30.378, lon: -97.53 }, { id: 'ELP', ...ELP }],
    };
    const r = await fetchNotams(env, ['KAUS', 'KDAL'], NOW, route);
    expect(r.navaids?.ids).toEqual(['ACT', 'CWK', 'ELP']);
    expect(r.navaids?.notams.map((n) => [n.navaid, n.id])).toEqual([['ACT', 'NMS_ID_1'], ['CWK', 'NMS_ID_5']]);
    expect(r.route?.legs).toBe(2);
    // The parachute area at ACT is on the route (ACT is a waypoint); the one at ELP is far away.
    expect(r.route?.notams.map((n) => n.id)).toEqual(['NMS_ID_3']);
    expect(r.route?.notams[0]).toMatchObject({ placedFrom: 'ACT', offRouteNm: 0 });
    // Without navaids, neither.
    const plain = await fetchNotams(env, ['KAUS'], NOW, { from: AUS, to: DAL, widthNm: 10 });
    expect(plain.navaids).toBeUndefined();
    expect(plain.route?.notams).toEqual([]);
  });

  it('ignores junk navaids and paths', async () => {
    const env = { ...KEYS, DB: fakeD1() };
    await syncNotams(env, fetcher, NOW);
    const bad = await fetchNotams(env, ['KAUS'], NOW, { from: AUS, to: DAL, widthNm: 10, navaids: [{ id: 'x;DROP', lat: 1, lon: 2 }, { id: 'ACT', lat: 999, lon: 0 }] as never });
    expect(bad.navaids).toEqual({ ids: [], notams: [] });
    const noPath = await fetchNotams(env, ['KAUS'], NOW, { from: AUS, to: DAL, widthNm: 10, path: [AUS] } as never);
    expect(noPath.route).toBeUndefined();
  });
});

describe('named fixes (the Worker\'s own FAA list)', () => {
  it('finds a fix by name, and ignores what isn\'t a fix name', async () => {
    const { findFixes } = await import('../../worker/fixes');
    expect(findFixes('aaall')).toEqual([{ id: 'AAALL', lat: 42.1202, lon: -71.1418 }]);
    expect(findFixes('AAALL,AAALL,KACT,ZZZZZ')).toHaveLength(1);
    expect(findFixes(null)).toEqual([]);
  });
});
