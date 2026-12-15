// NOTAMs along the route: finding where a NOTAM is, and whether it's near the line.
/// <reference types="node" />
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseAixmMessage } from '../../worker/aixm';
import { checkRoute, isRouteKind, shapeFromAixm, shapeFromGeoJson, shapeFromText, textCoords } from '../../worker/notamShapes';
import { fetchNotams, parseNotams, resetNmsToken } from '../../worker/notams';
import { syncNotams } from '../../worker/notamSync';
import { fakeD1 } from './backend';

// KHOU (29.645, -95.279) to KDFW (32.897, -97.038)
const HOU = { lat: 29.645, lon: -95.279 };
const DFW = { lat: 32.897, lon: -97.038 };
const NOW = Date.UTC(2026, 9, 20, 22);

describe('where a NOTAM is', () => {
  it('reads coordinates written in the text', () => {
    const [[lat, lon]] = textCoords('1.5NM RADIUS OF 430205N0753903W (12.2NM NW VGC)');
    expect(lat).toBeCloseTo(43 + 2 / 60 + 5 / 3600, 6);
    expect(lon).toBeCloseTo(-(75 + 39 / 60 + 3 / 3600), 6);
    expect(textCoords('4302N07539W')).toEqual([[43 + 2 / 60, -(75 + 39 / 60)]]);
    expect(textCoords('!BDR 04/221 ZBW ... 2505011100-2511020001')).toEqual([]); // the time range is not a position
  });

  it('a radius makes a circle; a list of points makes a polygon', () => {
    expect(shapeFromText('AIRSPACE UAS WI AN AREA DEFINED AS 1.5NM RADIUS OF 430205N0753903W SFC-1200FT AGL')).toMatchObject({ r: 1.5 });
    const poly = shapeFromText('AIRSPACE WI AN AREA DEFINED AS 300000N0950000W TO 300000N0940000W TO 310000N0940000W TO POINT OF ORIGIN');
    expect(poly?.p).toHaveLength(3);
    expect(shapeFromText('AIRSPACE UAS WI 3NM RADIUS OF VGC')).toBeNull(); // relative to a navaid only
  });

  it('knows which NOTAMs are airspace-type', () => {
    expect(isRouteKind('!FDC 6/1234 ZHU TX..AIRSPACE HOUSTON TX..TEMPORARY FLIGHT RESTRICTIONS')).toBe(true);
    expect(isRouteKind('!BDR 04/221 ZBW AIRSPACE UAS WI AN AREA')).toBe(true);
    expect(isRouteKind('!HOU 10/108 HOU RWY 04/22 CLSD')).toBe(false);
    expect(isRouteKind('!DFW 10/001 DFW OBST TOWER LGT U/S')).toBe(false);
  });

  it('uses the FAA’s shape when there is one', () => {
    expect(shapeFromGeoJson({ type: 'GeometryCollection', geometries: [
      { type: 'Point', coordinates: [-95.2, 29.6] }, // the airport: ignored
      { type: 'Polygon', coordinates: [[[-95, 30], [-94, 30], [-94, 31], [-95, 30]]] },
    ] })).toEqual({ p: [[30, -95], [30, -94], [31, -94], [30, -95]] });
    expect(shapeFromAixm('<aixm:Airspace gml:id="a"><gml:CircleByCenterPoint><gml:pos>30.5 -95.5</gml:pos><gml:radius uom="[nmi_i]">3</gml:radius></gml:CircleByCenterPoint></aixm:Airspace>'))
      .toEqual({ c: [30.5, -95.5], r: 3 });
  });
});

describe('is it near the route?', () => {
  it('a TFR on the line, one 8 NM off it, one far away', () => {
    const mid = { lat: (HOU.lat + DFW.lat) / 2, lon: (HOU.lon + DFW.lon) / 2 };
    const on = checkRoute({ c: [mid.lat, mid.lon], r: 3 }, HOU, DFW, 10)!;
    expect(on.offRouteNm).toBe(0);
    expect(on.direction).toBe('on the route');
    expect(on.alongNm).toBeGreaterThan(100);
    expect(on.alongNm).toBeLessThan(115);
    // 11 NM east of the midpoint, radius 3: 8 NM-ish off the route, to the east.
    const east = checkRoute({ c: [mid.lat, mid.lon + 11 / (60 * Math.cos(mid.lat * Math.PI / 180))], r: 3 }, HOU, DFW, 10)!;
    expect(east.offRouteNm).toBeGreaterThan(5);
    expect(east.offRouteNm).toBeLessThan(10);
    expect(['east', 'southeast', 'northeast']).toContain(east.direction);
    expect(checkRoute({ c: [35, -90], r: 3 }, HOU, DFW, 10)).toBeNull();
  });

  it('a big polygon the route crosses, with no corner near the line', () => {
    const box = { p: [[30.5, -97], [30.5, -95], [31.5, -95], [31.5, -97]] as [number, number][] };
    expect(checkRoute(box, HOU, DFW, 0)).toMatchObject({ offRouteNm: 0 });
  });
});

describe('the briefing', () => {
  beforeEach(() => resetNmsToken());
  const KEYS = { FAA_NMS_CLIENT_ID: 'id', FAA_NMS_CLIENT_SECRET: 'secret' };
  const member = (id: string, loc: string, text: string) => `<aixm:member><AIXMBasicMessage gml:id="${id}"><event:NOTAM gml:id="n">
<event:type>N</event:type><event:location>${loc}</event:location><event:effectiveStart>202610200000</event:effectiveStart><event:effectiveEnd>202612312359</event:effectiveEnd>
<event:text>${text}</event:text><event:translation><event:NOTAMTranslation><event:type>LOCAL_FORMAT</event:type><event:simpleText>!${loc} 10/001 ${loc} ${text}</event:simpleText></event:NOTAMTranslation></event:translation>
</event:NOTAM></AIXMBasicMessage></aixm:member>`;
  const FILE = `<x timeStamp="2026-10-20T21:59:00Z">${[
    member('NMS_ID_1', 'HOU', 'RWY 04/22 CLSD'),
    member('NMS_ID_2', 'ZHU', 'AIRSPACE UAS WI AN AREA DEFINED AS 2NM RADIUS OF 311600N0960300W SFC-400FT AGL'), // about 3 NM east of the line
    member('NMS_ID_3', 'ZHU', 'AIRSPACE UAS WI AN AREA DEFINED AS 2NM RADIUS OF 350000N0900000W SFC-400FT AGL'), // far away
    member('NMS_ID_4', 'ZFW', 'AIRSPACE PJE WI 3NM RADIUS OF ACT VOR'), // no position
  ].join('')}</x>`;
  const fetcher = async (url: string) => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/token')) return json({ access_token: 't', expires_in: 1799 });
    if (url.startsWith('https://files.example/')) return new Response(gzipSync(FILE));
    if (url.includes('/notams/il')) return json({ data: { url: 'https://files.example/il.gz' } });
    return json({ data: { geojson: [] } });
  };

  it('shows airspace NOTAMs near the route, in route order, and not the airport ones again', async () => {
    const env = { ...KEYS, DB: fakeD1() };
    expect(await syncNotams(env, fetcher, NOW)).toMatch(/^daily download: 4/);
    const r = await fetchNotams(env, ['KHOU', 'KDFW'], NOW, { from: HOU, to: DFW, widthNm: 10 });
    expect(r.notams.map((n) => n.id)).toEqual(['NMS_ID_1']);
    expect(r.route?.widthNm).toBe(10);
    expect(r.route?.notams.map((n) => n.id)).toEqual(['NMS_ID_2']);
    expect(r.route?.notams[0]).toMatchObject({ icao: 'ZHU', direction: 'northeast', alongNm: 105 });
    expect(r.route?.notams[0].offRouteNm).toBe(2.9); // measured square to the route, which slants northwest
    // Without a route, no route list.
    expect((await fetchNotams(env, ['KHOU'], NOW)).route).toBeUndefined();
    // A narrower setting leaves it out.
    expect((await fetchNotams(env, ['KHOU'], NOW, { from: HOU, to: DFW, widthNm: 1 })).route?.notams).toEqual([]);
  });

  it('updates bring positions too, from the FAA’s GeoJSON', () => {
    const [row] = parseNotams([{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[-96, 31], [-95.9, 31], [-95.9, 31.1], [-96, 31]]] },
      properties: { coreNOTAMData: { notam: { id: 'x', location: 'ZHU', text: 'AIRSPACE TFR', effectiveEnd: '2026-12-31T00:00:00Z' },
        notamTranslation: [{ type: 'LOCAL_FORMAT', simpleText: '!FDC 6/1 ZHU AIRSPACE TFR' }] } } }], NOW);
    expect(row.shape?.p).toHaveLength(4);
  });

  it('the daily file’s sample drone NOTAM gets a position', () => {
    const xml = '<AIXMBasicMessage gml:id="NMS_ID_9"><event:NOTAM gml:id="n"><event:type>N</event:type><event:location>ZBW</event:location><event:text>AIRSPACE UAS WI AN AREA DEFINED AS 1.5NM RADIUS OF 430205N0753903W (12.2NM NW VGC) SFC-1200FT AGL</event:text></event:NOTAM></AIXMBasicMessage>';
    expect(parseAixmMessage(xml)?.shape).toMatchObject({ r: 1.5 });
  });
});
