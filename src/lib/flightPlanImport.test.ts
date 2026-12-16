import { describe, expect, it } from 'vitest';
import { allAirways } from './airways';
import { decodeText, parseFpl, parseRouteFile, parseRouteText } from './flightPlanImport';
import { fitPath, fitRoute, fitWidthNm, distanceToPathNm } from './geo';
import { kindsFor, lookupWaypoints, MAX_VIA, pointId, pointPos, splitVia } from './route';

const wp = (id: string, type: string, lat: number, lon: number) => `
    <waypoint>
      <identifier>${id}</identifier>
      <type>${type}</type>
      <country-code>K4</country-code>
      <lat>${lat}</lat>
      <lon>${lon}</lon>
      <comment />
    </waypoint>`;
const rp = (id: string, type: string) => `
    <route-point>
      <waypoint-identifier>${id}</waypoint-identifier>
      <waypoint-type>${type}</waypoint-type>
      <waypoint-country-code>K4</waypoint-country-code>
    </route-point>`;
const fpl = (pts: [string, string, number, number][]) => `<?xml version="1.0" encoding="utf-8"?>
<flight-plan xmlns="http://www8.garmin.com/xmlschemas/FlightPlan/v1">
  <created>2026-12-16T18:00:00Z</created>
  <waypoint-table>${pts.map((p) => wp(...p)).join('')}
  </waypoint-table>
  <route>
    <route-name>KTPL TO KDAL</route-name>
    <flight-plan-index>1</flight-plan-index>${pts.map(([id, type]) => rp(id, type)).join('')}
  </route>
</flight-plan>`;

const TPL: [string, string, number, number] = ['KTPL', 'AIRPORT', 31.152, -97.408];
const DAL: [string, string, number, number] = ['KDAL', 'AIRPORT', 32.847, -96.852];

describe('Garmin .fpl (ForeFlight export)', () => {
  it('fills From, To and Via in order', () => {
    const r = parseFpl(fpl([TPL, ['ACT', 'VOR', 31.662, -97.269], ['BLUBL', 'INT', 32.1, -97.1], ['T82', 'AIRPORT', 30.24, -98.91], DAL]));
    expect(r).toEqual({ from: 'KTPL', to: 'KDAL', via: ['ACT', 'BLUBL', 'T82'], warnings: [] });
  });

  it('brings user waypoints in as lat/long points', () => {
    const r = parseFpl(fpl([TPL, ['LAKE1', 'USER WAYPOINT', 31.5, -97.25], DAL]));
    expect(r.via).toEqual(['3130N09715W']);
    expect(r.warnings.join(' ')).toMatch(/1 waypoint .* lat\/long/);
  });

  it('uses a point for an id Runup can’t look up by name', () => {
    const r = parseFpl(fpl([TPL, ['VPXYZW', 'INT-VRP', 31.5, -97.0], DAL]));
    expect(r.via).toEqual(['3130N09700W']);
  });

  it('says what’s wrong with a file that isn’t a flight plan', () => {
    expect(() => parseFpl('<kml></kml>')).toThrow(/isn’t a Garmin flight plan/);
    expect(() => parseFpl(fpl([TPL]))).toThrow(/no route/);
    expect(() => parseFpl(fpl([['LAKE1', 'USER WAYPOINT', 31.5, -97.25], DAL]))).toThrow(/starts at LAKE1/);
  });

  it('keeps at most MAX_VIA waypoints and says so', () => {
    const mids = Array.from({ length: MAX_VIA + 3 }, (_, k) => [`FX${String.fromCharCode(65 + (k % 26))}${String.fromCharCode(65 + Math.floor(k / 26))}X`, 'INT', 31.2 + k * 0.05, -97.4] as [string, string, number, number]);
    const r = parseFpl(fpl([TPL, ...mids, DAL]));
    expect(r.via).toHaveLength(MAX_VIA);
    expect(r.warnings.join(' ')).toMatch(/3 waypoints before KDAL were left out/);
  });

  // Shaped like a real ForeFlight export: UTF-16 with a byte-order mark, an aircraft and
  // flight-data block, waypoints with an empty altitude, and a 3-character FAA airport at the end.
  const foreflight = `<?xml version="1.0" encoding="utf-8"?>
<flight-plan xmlns="http://www8.garmin.com/xmlschemas/FlightPlan/v1">
<created>20261216T18:06:23Z</created>
<aircraft>
        <aircraft-tailnumber>N00000</aircraft-tailnumber>
</aircraft>
<flight-data>
        <etd-zulu></etd-zulu>
        <altitude-ft>6000</altitude-ft>
</flight-data>
<waypoint-table>
        <waypoint>
                <identifier>KNEW</identifier>
                <type>AIRPORT</type>
                <lat>30.042417</lat>
                <lon>-90.02825</lon>
                <altitude-ft></altitude-ft>
        </waypoint>
        <waypoint>
                <identifier>GPT</identifier>
                <type>VOR</type>
                <lat>30.406831</lat>
                <lon>-89.076781</lon>
                <altitude-ft></altitude-ft>
        </waypoint>
        <waypoint>
                <identifier>1R8</identifier>
                <type>AIRPORT</type>
                <lat>30.870333</lat>
                <lon>-87.819333</lon>
                <altitude-ft></altitude-ft>
        </waypoint>
</waypoint-table>
<route>
        <route-name>KNEW TO 1R8</route-name>
        <flight-plan-index>1</flight-plan-index>
        <route-point>
                <waypoint-identifier>KNEW</waypoint-identifier>
                <waypoint-type>AIRPORT</waypoint-type>
        </route-point>
        <route-point>
                <waypoint-identifier>GPT</waypoint-identifier>
                <waypoint-type>VOR</waypoint-type>
        </route-point>
        <route-point>
                <waypoint-identifier>1R8</waypoint-identifier>
                <waypoint-type>AIRPORT</waypoint-type>
        </route-point>
</route>
</flight-plan>
`.replace(/\n/g, '\r\n');

  it('reads a ForeFlight file saved as UTF-16', () => {
    const bytes = new Uint8Array([0xff, 0xfe, ...Buffer.from(foreflight, 'utf16le')]);
    const text = decodeText(bytes);
    expect(text.startsWith('<?xml')).toBe(true);
    const r = parseRouteFile('ForeFlight.fpl', text);
    expect(r.from).toBe('KNEW');
    expect(r.to).toBe('1R8');
    expect(r.via).toEqual(['GPT']);
    expect(r.warnings[0]).toMatch(/1R8 has no 4-character ICAO id/);
    expect(decodeText(new Uint8Array(Buffer.from(foreflight, 'utf16le')))).toBe(foreflight);
    expect(decodeText(new Uint8Array(Buffer.from(foreflight, 'utf8')))).toBe(foreflight);
  });

  it('picks the reader by file name', () => {
    expect(parseRouteFile('trip.fpl', fpl([TPL, DAL])).to).toBe('KDAL');
    expect(() => parseRouteFile('trip.kml', '<kml/>')).toThrow(/not KML/);
    expect(parseRouteFile('route.txt', 'KTPL ACT KDAL').via).toEqual(['ACT']);
  });
});

describe('pasted route text', () => {
  it('reads a plain route', () => {
    expect(parseRouteText('ktpl dct cwk act dct kdal')).toEqual({ from: 'KTPL', to: 'KDAL', via: ['CWK', 'ACT'], warnings: [] });
    expect(parseRouteText('KTPL → ACT → KDAL').via).toEqual(['ACT']);
    expect(parseRouteText('KTPL-ACT-KDAL').via).toEqual(['ACT']);
  });

  it('reads lat/long points in the usual ways', () => {
    const r = parseRouteText('KTPL 3045N/09712W 3045N09712W 304530N/0971215W N3045/W09712 N30.75/W97.2 30.75/-97.2 KDAL');
    expect(r.via).toEqual(['3045N09712W', '3045N09712W', '304530N0971215W', '3045N09712W', '3045N09712W', '3045N09712W']);
    expect(r.warnings).toEqual([]);
  });

  it('without the airway list, leaves out airways and procedures with a warning, keeps T82', () => {
    const r = parseRouteText('KTPL CWK V17 ACT T254 BLUBL3 T82 KDAL');
    expect(r.via).toEqual(['CWK', 'ACT', 'T82']);
    expect(r.warnings[0]).toMatch(/V17 left out: it isn’t on the FAA airway list/);
    expect(r.warnings[1]).toMatch(/T254 left out/);
    expect(r.warnings[2]).toMatch(/BLUBL3 left out/);
  });

  it('fills in airways from the real FAA list', async () => {
    const airways = await allAirways();
    const r = parseRouteText('KSAT DCT SAT V17 ACT DCT KDAL', airways);
    expect(r.via).toEqual(['SAT', 'SHEPE', 'BETTI', 'ZINGO', 'GARDS', 'CWK', 'DARTE', 'REDDA', 'CONRA', 'ROLAC', 'ACT']);
    expect(r.warnings).toEqual([]);
    expect(r.info).toEqual(['Airways filled in: V17 (SAT to ACT, 9 points).']);
    // Backwards along the airway too.
    expect(parseRouteText('KDAL ACT V17 CWK KTPL', airways).via).toEqual(['ACT', 'ROLAC', 'CONRA', 'REDDA', 'DARTE', 'CWK']);
  });

  it('skips altitudes and speed groups', () => {
    expect(parseRouteText('KTPL N0110A065 ACT 065 KDAL').via).toEqual(['ACT']);
  });

  it('drops the airport repeated at the ends', () => {
    expect(parseRouteText('KTPL KTPL ACT KDAL KDAL').via).toEqual(['ACT']);
  });

  it('needs airports at both ends', () => {
    expect(() => parseRouteText('KTPL')).toThrow(/at least a departure and a destination/);
    expect(() => parseRouteText('TPL ACT KDAL')).toThrow(/first item, TPL/);
  });
});

describe('lat/long points in Via', () => {
  it('reads and writes point ids', () => {
    expect(pointPos('3045N09712W')).toEqual({ lat: 30.75, lon: -97.2 });
    expect(pointPos('304530S0971215E')!.lat).toBeCloseTo(-30.758333, 5);
    expect(pointPos('3075N09712W')).toBeNull();
    expect(pointId({ lat: 30.75, lon: -97.2 })).toBe('3045N09712W');
    expect(pointId({ lat: 30.758333, lon: -97.204167 })).toBe('304530N0971215W');
    expect(kindsFor('3045N09712W')).toEqual(['point']);
  });

  it('splitVia keeps points, with or without the slash, and takes MAX_VIA', () => {
    expect(splitVia('act 3045N/09712W blubl')).toEqual(['ACT', '3045N09712W', 'BLUBL']);
    expect(splitVia(Array(50).fill('ACT').join(' '))).toHaveLength(MAX_VIA);
  });

  it('looks up a point without going online', async () => {
    const found = await lookupWaypoints(['3045N09712W']);
    expect(found['3045N09712W']).toEqual([{ id: '3045N09712W', kind: 'point', name: "30°45'N 97°12'W", pos: { lat: 30.75, lon: -97.2 } }]);
  });
});

describe('long routes sent to the NOTAM search', () => {
  // 27 points, along a gentle zigzag from Temple to Dallas.
  const path = Array.from({ length: 27 }, (_, k) => ({ lat: 31.15 + k * 0.065, lon: -97.4 + k * 0.02 + (k % 2 ? 0.01 : 0) }));

  it('sends at most 14 points and widens the search to still cover the route', () => {
    const fit = fitPath(path);
    expect(fit.path).toHaveLength(14);
    expect(fit.path[0]).toBe(path[0]);
    expect(fit.path[13]).toBe(path[26]);
    for (const p of path) expect(distanceToPathNm(p, fit.path)).toBeLessThanOrEqual(fit.extraNm + 1e-9);
    expect(fit.extraNm).toBeLessThan(1);
    const r = fitRoute({ from: path[0], to: path[26], widthNm: 10, path });
    expect(r.path).toHaveLength(14);
    expect(r.widthNm).toBe(fitWidthNm(10, fit.extraNm));
    expect(r.widthNm).toBe(11);
  });

  it('leaves a short route alone', () => {
    const r = { from: path[0], to: path[3], widthNm: 10, path: path.slice(0, 4) };
    expect(fitRoute(r)).toBe(r);
  });
});
