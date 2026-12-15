// TFRs: reading tfr.faa.gov, keeping the copy, and finding the ones near a route.
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { NotamResult } from '../lib/apiTypes';
import { altitudesFromText, parseTfrXml, routeTfrs, syncTfrs, tfrsFromNotams } from '../../worker/tfrs';
import { fakeD1 } from './backend';

const XML = readFileSync(new URL('./fixtures/tfr-detail.xml', import.meta.url), 'utf8');
const ITEM = { notam_id: '6/1870', type: 'VIP', facility: 'ZDC', state: 'VA', description: 'Middleburg, VA, Saturday, October 24, 2026 through Sunday, October 25, 2026 Local' };
const NOW = Date.UTC(2026, 9, 24, 12);
// KJYO (Leesburg) to KCHO (Charlottesville) passes right by Middleburg; KJYO to KFDK (Frederick) stays about 7 NM away.
const JYO = { lat: 39.078, lon: -77.558 };
const CHO = { lat: 38.139, lon: -78.453 };
const FDK = { lat: 39.418, lon: -77.374 };
const MIDDLEBURG = { lat: 38.9647, lon: -77.7558 };

const list = (items: object[]) => new Response(JSON.stringify(items), { headers: { 'Content-Type': 'application/json' } });

function faa(items: object[], details: Record<string, string>, log: string[] = []) {
  return async (url: string) => {
    log.push(url);
    if (url.endsWith('exportTfrList')) return list(items);
    const id = /detail_(\d+_\d+)\.xml/.exec(url)?.[1];
    return id && details[id] ? new Response(details[id]) : new Response('not found', { status: 404 });
  };
}

describe('reading a TFR detail file', () => {
  it('gets the shape, altitudes and times', () => {
    const t = parseTfrXml(XML, ITEM);
    expect(t).toMatchObject({ id: '6/1870', type: 'VIP', purpose: 'Temporary flight restrictions for VIP Movement', start: '2026-10-24T15:00:00.000Z', end: '2026-10-25T22:30:00.000Z' });
    expect(t.areas).toHaveLength(1);
    expect(t.areas[0]).toMatchObject({ floorFt: 0, floorRef: 'AGL', ceilingFt: 4999, ceilingRef: 'AGL' });
    expect(t.areas[0].shape.p).toHaveLength(5);
    expect(t.areas[0].shape.p![0][1]).toBeCloseTo(-77.7558, 3);
  });

  it('uses the circle when there is no merged outline', () => {
    const t = parseTfrXml(XML.replace(/<abdMergedArea>[\s\S]*<\/abdMergedArea>/, ''), ITEM);
    expect(t.areas[0].shape).toEqual({ c: [38.96472222, -77.75583333], r: 5 });
  });

  it('reads altitudes from NOTAM text (for when tfr.faa.gov is down)', () => {
    expect(altitudesFromText('5NM RADIUS OF 385300N0774500W SFC-3000FT AGL')).toEqual({ floorFt: 0, floorRef: 'AGL', ceilingFt: 3000, ceilingRef: 'AGL' });
    expect(altitudesFromText('FROM THE SURFACE UP TO AND INCLUDING 17999FT MSL')).toMatchObject({ floorFt: 0, ceilingFt: 17999, ceilingRef: 'MSL' });
    expect(altitudesFromText('2000FT MSL-FL180')).toMatchObject({ floorFt: 2000, floorRef: 'MSL', ceilingFt: 18000 });
    expect(altitudesFromText('NO ALTITUDES HERE')).toEqual({ floorFt: 0, floorRef: 'AGL', ceilingFt: null, ceilingRef: 'MSL' });
  });
});

describe('keeping the copy and checking a route', () => {
  it('downloads new TFRs, then only the list until a re-read is due, and drops ended ones', async () => {
    const db = fakeD1();
    const log: string[] = [];
    expect(await syncTfrs({ DB: db }, faa([ITEM], { '6_1870': XML }, log), NOW)).toBe('TFRs: 1 on the list, 1 read');
    expect(log).toHaveLength(2);
    // Too soon: nothing asked.
    expect(await syncTfrs({ DB: db }, faa([ITEM], {}, log), NOW + 60_000)).toMatch(/skipped/);
    // 15 minutes later: only the list.
    log.length = 0;
    await syncTfrs({ DB: db }, faa([ITEM], { '6_1870': XML }, log), NOW + 15 * 60_000);
    expect(log).toHaveLength(1);
    // Off the list: gone.
    await syncTfrs({ DB: db }, faa([], {}), NOW + 30 * 60_000);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM tfrs').get()).toEqual({ n: 0 });
  });

  it('finds a TFR the route goes through, and not one far away', async () => {
    const db = fakeD1();
    await syncTfrs({ DB: db }, faa([ITEM], { '6_1870': XML }), NOW);
    const notams = () => Promise.reject(new Error('should not be asked'));
    const on = await routeTfrs({ DB: db }, { from: JYO, to: CHO, widthNm: 10 }, NOW, notams);
    expect(on.status).toBe('ok');
    expect(on.tfrs).toHaveLength(1);
    expect(on.tfrs[0]).toMatchObject({ id: '6/1870', offRouteNm: 0 });
    const off = await routeTfrs({ DB: db }, { from: JYO, to: FDK, widthNm: 3 }, NOW, notams);
    expect(off.tfrs).toHaveLength(0);
  });

  it('uses the TFR NOTAMs when tfr.faa.gov has been unreachable', async () => {
    const db = fakeD1();
    expect(await syncTfrs({ DB: db }, async () => new Response('blocked', { status: 403 }), NOW)).toMatch(/failed: tfr.faa.gov list answered 403/);
    const fromNotams: NotamResult = {
      status: 'ok', message: '', notams: [], asOf: new Date(NOW).toISOString(),
      route: { widthNm: 10, notams: [{
        id: 'x1', icao: '', number: '6/1870', text: '!FDC 6/1870 ZDC VA..AIRSPACE MIDDLEBURG, VA..TEMPORARY FLIGHT RESTRICTIONS. 5NM RADIUS OF 385753N0774521W SFC-4999FT AGL',
        start: '2026-10-24T15:00:00Z', end: '2026-10-25T22:30:00Z', offRouteNm: 0, alongNm: 12, direction: 'on the route',
        shape: { c: [MIDDLEBURG.lat, MIDDLEBURG.lon], r: 5 },
      }] },
    };
    const r = await routeTfrs({ DB: db }, { from: JYO, to: CHO, widthNm: 10 }, NOW, async () => fromNotams);
    expect(r.status).toBe('notams');
    expect(r.message).toMatch(/403/);
    expect(r.tfrs[0]).toMatchObject({ id: '6/1870', offRouteNm: 0, areas: [{ floorFt: 0, ceilingFt: 4999, ceilingRef: 'AGL' }] });
    expect(tfrsFromNotams([{ ...fromNotams.route!.notams[0], text: '!FDC 6/1 ZDC OBST CRANE' }])).toEqual([]);
  });

  it('says so when there is nothing to go on', async () => {
    const r = await routeTfrs({ DB: fakeD1() }, { from: JYO, to: CHO, widthNm: 10 }, NOW, async () => ({ status: 'not_connected', message: '', notams: [] }));
    expect(r.status).toBe('error');
    expect(r.message).toMatch(/tfr\.faa\.gov/);
  });
});
