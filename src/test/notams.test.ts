// Runup's copy of the FAA NOTAMs, with a pretend FAA (no real requests, no real keys).
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { aixmMessages, maybeGunzip, parseAixmMessage } from '../../worker/aixm';
import { FAA_SPACING_MS, fetchNotams, parseNotams, resetNmsToken, setFaaSpacing } from '../../worker/notams';
import { notamStatus, syncNotams } from '../../worker/notamSync';
import { fakeD1 } from './backend';

// The FAA's own sample of the daily file: two NOTAMs (8WC runway light, a ZBW drone area).
const SAMPLE = readFileSync(new URL('./fixtures/faa-initial-load-sample.xml', import.meta.url), 'utf8');
const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2025, 8, 12, 18); // 35 minutes after the sample file was made
const KEYS = { FAA_NMS_CLIENT_ID: 'test-id', FAA_NMS_CLIENT_SECRET: 'test-secret' };

/** A daily file with n made-up NOTAMs, at airports A000, A001, ... */
function bigFile(n: number) {
  const one = (i: number) => `<aixm:member><AIXMBasicMessage gml:id="NMS_ID_${1000 + i}"><hasMember><event:Event><event:textNOTAM><event:NOTAM gml:id="N${i}">
<event:number>${i}</event:number><event:type>N</event:type><event:location>A${String(i).padStart(3, '0')}</event:location>
<event:effectiveStart>202509010000</event:effectiveStart><event:effectiveEnd>PERM</event:effectiveEnd><event:text>TWY A CLSD &amp; MARKED</event:text>
</event:NOTAM></event:textNOTAM></event:Event></hasMember></AIXMBasicMessage></aixm:member>`;
  return `<?xml version="1.0"?><ns3:FeatureCollection timeStamp="2025-09-12T17:24:02.017Z">${Array.from({ length: n }, (_, i) => one(i)).join('\n')}</ns3:FeatureCollection>`;
}

const feature = (n: { id: string; location: string; icaoLocation?: string; text: string; type?: string; end?: string; cancelationDate?: string }) => ({
  type: 'Feature',
  properties: { coreNOTAMData: {
    notam: { id: n.id, number: '09/001', type: n.type ?? 'N', location: n.location, icaoLocation: n.icaoLocation, text: n.text, effectiveStart: '2025-09-12T18:00:00.000Z', effectiveEnd: n.end ?? '2025-09-20T23:59:00.000Z', cancelationDate: n.cancelationDate },
    notamTranslation: [{ type: 'LOCAL_FORMAT', simpleText: `!${n.location} 09/001 ${n.location} ${n.text}` }],
  } },
});

/** A pretend FAA that records every call. */
function fakeFaa(opts: { file?: string; badKeys?: boolean; brokenFile?: boolean; updates?: unknown[]; expireOnce?: boolean; noAllFile?: boolean; relativeLink?: boolean } = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  let expired = opts.expireOnce;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith('/v1/auth/token')) {
      return opts.badKeys ? json({ ErrorCode: 'invalid_client' }, 401) : json({ access_token: `tok${calls.length}`, expires_in: '1799' });
    }
    if (expired) { expired = false; return json({ status: '401' }, 401); }
    if (url.includes('/nmsapi/v1/notams/il?') && opts.noAllFile) return json({ timestamp: '2026-10-20T21:05:49Z', status: '404', message: 'Not Found' }, 404);
    if (url.includes('/nmsapi/v1/notams/il')) {
      return json({ status: 'Success', data: { url: opts.relativeLink ? '/v1/content/abc' : 'https://storage.example/initial_load_aixm.gz?sig=abc' } });
    }
    if (url.endsWith('/v1/content/abc')) return url.includes('/nmsapi/') ? json({ status: '404' }, 404) : new Response(gzipSync(opts.file ?? SAMPLE));
    if (url.startsWith('https://storage.example/')) {
      return opts.brokenFile ? new Response('nope', { status: 500 }) : new Response(gzipSync(opts.file ?? SAMPLE));
    }
    if (url.includes('/nmsapi/v1/notams?lastUpdatedDate=')) return json({ status: 'Success', data: { geojson: opts.updates ?? [] } });
    return json({ status: '404' }, 404);
  };
  return { calls, fetcher, faaCalls: () => calls.filter((c) => !c.url.endsWith('/token')).length };
}

const stream = (text: string, size: number) => {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream<Uint8Array>({ pull(c) { if (at >= bytes.length) c.close(); else { c.enqueue(bytes.slice(at, at + size)); at += size; } } });
};

describe('reading the FAA daily file', () => {
  it('reads the FAA’s sample NOTAMs', async () => {
    const msgs: string[] = [];
    for await (const m of aixmMessages(stream(SAMPLE, 1 << 16))) msgs.push(m);
    const rows = msgs.map(parseAixmMessage);
    expect(rows.map((r) => r && { ...r, notam: { ...r.notam } })).toEqual([
      {
        id: 'NMS_ID_1757609538792382', location: '8WC', icaoLocation: null, endsAt: Date.UTC(2025, 9, 1, 23, 59), cancelled: false, shape: null, nav: null,
        notam: { id: 'NMS_ID_1757609538792382', icao: '8WC', text: '!STL 08/430 8WC RWY 20 RWY END ID LGT U/S 2508210234-2510012359', number: '08/430', start: '2025-08-21T02:34:00.000Z', end: '2025-10-01T23:59:00.000Z', estimated: false, schedule: undefined },
      },
      {
        id: 'NMS_ID_1757609468919567', location: 'ZBW', icaoLocation: 'KZBW', endsAt: Date.UTC(2025, 10, 2, 0, 1), cancelled: false, shape: expect.objectContaining({ r: 1.5 }), nav: null,
        notam: expect.objectContaining({ icao: 'KZBW', number: '04/221', schedule: 'Daily:1100-0001~DLY 1100-0001' }),
      },
    ]);
  });

  it('gives the same answer however the download is cut up, zipped or not', async () => {
    const read = async (s: ReadableStream<Uint8Array>) => {
      let made: string | null = null;
      const ids: string[] = [];
      for await (const m of aixmMessages(await maybeGunzip(s), (t) => { made = t; })) ids.push(parseAixmMessage(m)!.id);
      return { made, ids };
    };
    const expected = { made: '2025-09-12T17:24:02.017Z', ids: ['NMS_ID_1757609538792382', 'NMS_ID_1757609468919567'] };
    expect(await read(stream(SAMPLE, 7))).toEqual(expected);
    expect(await read(new Response(gzipSync(SAMPLE)).body!)).toEqual(expected);
    const zipped = gzipSync(SAMPLE);
    let at = 0;
    expect(await read(new ReadableStream({ pull(c) { if (at >= zipped.length) c.close(); else { c.enqueue(zipped.subarray(at, at + 5)); at += 5; } } }))).toEqual(expected);
  });

  it('reads FAA updates (GeoJSON) and spots cancelled or ended NOTAMs', () => {
    const rows = parseNotams([
      feature({ id: 'a', location: 'BOI', icaoLocation: 'KBOI', text: 'RWY 10L/28R CLSD' }),
      feature({ id: 'b', location: 'BOI', text: 'TWY A CLSD', cancelationDate: '2025-09-12T17:00:00.000Z' }),
      feature({ id: 'c', location: 'BOI', text: 'TWY B CLSD', end: '2025-09-12T17:00:00.000Z' }),
      feature({ id: 'd', location: 'BOI', text: 'CANCEL', type: 'C' }),
      feature({ id: 'e', location: 'BOI', text: 'PERM THING', end: '9999-12-31T23:59:00.000Z' }),
    ], NOW);
    expect(rows.map((r) => [r.id, r.cancelled, r.endsAt])).toEqual([
      ['a', false, Date.UTC(2025, 8, 20, 23, 59)], ['b', true, Date.UTC(2025, 8, 20, 23, 59)], ['c', true, Date.UTC(2025, 8, 12, 17)], ['d', true, Date.UTC(2025, 8, 20, 23, 59)], ['e', false, null],
    ]);
    expect(rows[0].notam).toMatchObject({ id: 'a', icao: 'KBOI', text: '!BOI 09/001 BOI RWY 10L/28R CLSD' });
  });
});

describe('Runup’s copy of the FAA NOTAMs', () => {
  beforeEach(() => { resetNmsToken(); setFaaSpacing(0); }); // no real waiting, except in the test about it
  const setup = (over: Record<string, string> = {}) => ({ ...KEYS, ...over, DB: fakeD1() });

  it('says "NOTAMs not yet connected" until both keys are set, and the timer does nothing', async () => {
    expect(await fetchNotams({}, ['KBOI'])).toMatchObject({ status: 'not_connected', message: 'NOTAMs not yet connected' });
    expect(await syncNotams({ FAA_NMS_CLIENT_ID: 'x', DB: fakeD1() }, fakeFaa().fetcher, NOW)).toBe('NOTAMs not connected');
  });

  it('before the first download, a briefing says so', async () => {
    const r = await fetchNotams(setup(), ['KBOI'], NOW);
    expect(r).toMatchObject({ status: 'error', notams: [] });
    expect(r.message).toContain('not downloaded from the FAA yet');
  });

  it('the first run downloads the daily file; briefings then read the copy, never the FAA', async () => {
    const env = setup();
    const faa = fakeFaa();
    expect(await syncNotams(env, faa.fetcher, NOW)).toBe('daily download: 2 NOTAMs (file made 2025-09-12T17:24:02.017Z)');
    expect(faa.calls.map((c) => c.url)).toEqual([
      'https://api-staging.cgifederal-aim.com/v1/auth/token',
      'https://api-staging.cgifederal-aim.com/nmsapi/v1/notams/il?allowRedirect=false',
      'https://storage.example/initial_load_aixm.gz?sig=abc',
    ]);
    expect((faa.calls[1].init?.headers as Record<string, string>).Authorization).toBe('Bearer tok1');
    expect(faa.calls[2].init).toBeUndefined(); // the file link is signed; our FAA token is never sent to it

    const r = await fetchNotams(env, ['8WC', 'KZBW'], NOW);
    expect(r.status).toBe('test');
    expect(r.message).toContain('not for flight');
    expect(r.asOf).toBe('2025-09-12T17:24:02.017Z');
    expect(r.notams.map((n) => [n.icao, n.number])).toEqual([['8WC', '08/430'], ['KZBW', '04/221']]);
    expect(faa.calls).toHaveLength(3);

    // An ended NOTAM is not shown.
    expect((await fetchNotams(env, ['8WC'], Date.UTC(2025, 9, 2))).notams).toEqual([]);
  });

  it('updates add new NOTAMs and remove cancelled ones, from where the last one left off', async () => {
    const env = setup();
    await syncNotams(env, fakeFaa().fetcher, NOW);
    const faa = fakeFaa({ updates: [
      feature({ id: 'new1', location: 'BOI', text: 'RWY 10L/28R CLSD' }), // filed as BOI, asked for as KBOI
      feature({ id: 'NMS_ID_1757609538792382', location: '8WC', text: 'RWY 20 RWY END ID LGT U/S', cancelationDate: '2025-09-12T18:01:00.000Z' }),
    ] });
    expect(await syncNotams(env, faa.fetcher, NOW + 5 * MIN)).toBe('update: 1 new or changed, 1 removed');
    const ask = faa.calls.find((c) => c.url.includes('lastUpdatedDate'))!;
    expect(ask.url).toBe('https://api-staging.cgifederal-aim.com/nmsapi/v1/notams?lastUpdatedDate=2025-09-12T17%3A23%3A02Z');
    expect((ask.init?.headers as Record<string, string>).nmsResponseFormat).toBe('GEOJSON');

    const r = await fetchNotams(env, ['KBOI', '8WC'], NOW + 6 * MIN);
    expect(r.notams.map((n) => [n.icao, n.id])).toEqual([['KBOI', 'new1']]);
    expect(r.asOf).toBe(new Date(NOW + 5 * MIN).toISOString());

    // The next update starts a minute before this one asked.
    await syncNotams(env, faa.fetcher, NOW + 10 * MIN);
    expect(faa.calls.filter((c) => c.url.includes('lastUpdatedDate')).at(-1)!.url).toContain('lastUpdatedDate=2025-09-12T18%3A04%3A00Z');
  });

  it('never asks the FAA for updates more often than every 3 minutes, whatever the timer says', async () => {
    const env = setup();
    await syncNotams(env, fakeFaa().fetcher, NOW);
    const faa = fakeFaa();
    expect(await syncNotams(env, faa.fetcher, NOW + MIN)).toMatch(/^update/);
    await syncNotams(env, faa.fetcher, NOW + 2 * MIN);
    expect(await syncNotams(env, faa.fetcher, NOW + 3.5 * MIN)).toBe('skipped: less than 3 minutes since the last update');
    expect(faa.faaCalls()).toBe(1);
    expect(await syncNotams(env, faa.fetcher, NOW + 4.1 * MIN)).toMatch(/^update/);
    expect(faa.faaCalls()).toBe(2);
  });

  it('downloads the daily file once a day, swaps to it whole, and clears the old copy', async () => {
    const env = setup();
    await syncNotams(env, fakeFaa().fetcher, NOW);
    const faa = fakeFaa({ file: bigFile(1500) });
    expect(await syncNotams(env, faa.fetcher, NOW + 6 * HOUR)).toMatch(/^update/);
    expect(await syncNotams(env, faa.fetcher, NOW + 24 * HOUR)).toBe('daily download: 1500 NOTAMs (file made 2025-09-12T17:24:02.017Z)');
    expect(env.DB.sqlite.prepare('SELECT gen, COUNT(*) AS n FROM notams GROUP BY gen').all()).toEqual([{ gen: 2, n: 1500 }]);
    const r = await fetchNotams(env, ['A007', '8WC'], NOW + 24 * HOUR);
    expect(r.notams.map((n) => [n.icao, n.text])).toEqual([['A007', '7 TWY A CLSD & MARKED']]);
    // That file was made more than a day before: the gap is noted.
    expect((await notamStatus(env, NOW + 24 * HOUR)).note).toContain('may be missing');
  });

  it('a failed daily download keeps nothing half-done, says why, and waits before trying again', async () => {
    const env = setup();
    expect(await syncNotams(env, fakeFaa({ brokenFile: true }).fetcher, NOW)).toBe('failed: couldn’t download the daily file (500)');
    const r = await fetchNotams(env, ['8WC'], NOW + MIN);
    expect(r.message).toContain('couldn’t download the daily file (500)');
    const faa = fakeFaa();
    expect(await syncNotams(env, faa.fetcher, NOW + 5 * MIN)).toBe('waiting: the daily download can’t be retried yet');
    expect(faa.calls).toHaveLength(0);
    expect(await syncNotams(env, faa.fetcher, NOW + 11 * MIN)).toMatch(/^daily download: 2/); // 10 minutes on the test environment
    expect((await notamStatus(env, NOW + 12 * MIN)).lastError).toBeNull();

    // Production, with no copy yet: waits 3 hours (the FAA allows one daily file per 24 hours).
    const prod = setup({ NMS_ENV: 'production' });
    await syncNotams(prod, fakeFaa({ brokenFile: true }).fetcher, NOW);
    expect(await syncNotams(prod, faa.fetcher, NOW + 2 * HOUR)).toBe('waiting: the daily download can’t be retried yet');
    expect(await syncNotams(prod, faa.fetcher, NOW + 3 * HOUR + MIN)).toMatch(/^daily download: 2/);

    // Production, with a working copy: a failed daily download waits the full 24 hours; updates carry on meanwhile.
    const at = NOW + 3 * HOUR + MIN;
    expect(await syncNotams(prod, faa.fetcher, at + 5 * MIN)).toMatch(/^update/);
    expect(await syncNotams(prod, faa.fetcher, at + 20 * HOUR)).toMatch(/^update/);
    expect(await syncNotams(prod, fakeFaa({ brokenFile: true }).fetcher, at + 24 * HOUR)).toMatch(/^failed/);
    expect(await syncNotams(prod, faa.fetcher, at + 30 * HOUR)).toMatch(/^update/);
    expect(await syncNotams(prod, faa.fetcher, at + 40 * HOUR)).toMatch(/^update/);
    expect(await syncNotams(prod, faa.fetcher, at + 48 * HOUR - 10 * MIN)).not.toMatch(/^daily download/);
    expect(await syncNotams(prod, faa.fetcher, at + 48 * HOUR)).toMatch(/^daily download/);
  });

  it('if the FAA has no all-in-one file, it reads the domestic and FDC files; links on the FAA server work too', async () => {
    const env = setup();
    const faa = fakeFaa({ noAllFile: true, relativeLink: true });
    expect(await syncNotams(env, faa.fetcher, NOW)).toMatch(/^daily download: 4 NOTAMs/); // the same 2-NOTAM sample, twice
    expect(faa.calls.map((c) => c.url.replace('https://api-staging.cgifederal-aim.com', ''))).toEqual([
      '/v1/auth/token',
      '/nmsapi/v1/notams/il?allowRedirect=false',
      '/nmsapi/v1/notams/il/DOMESTIC?allowRedirect=false', '/nmsapi/v1/content/abc', '/v1/content/abc',
      '/nmsapi/v1/notams/il/FDC?allowRedirect=false', '/nmsapi/v1/content/abc', '/v1/content/abc',
    ]);
  });

  it('a "not found" from the FAA says which request and what the FAA said', async () => {
    const env = setup();
    const faa = fakeFaa({ noAllFile: true });
    const fetcher = async (url: string, init?: RequestInit) => (url.includes('/il/') ? new Response('{"message":"No file today"}', { status: 404 }) : faa.fetcher(url, init));
    expect(await syncNotams(env, fetcher, NOW)).toBe('failed: the FAA NOTAM service answered 404 for /v1/notams/il/DOMESTIC (No file today)');
  });

  it('a failed update keeps the copy, and after an hour the NOTAMs are marked out of date (production)', async () => {
    const env = setup({ NMS_ENV: 'production' });
    const faa = fakeFaa();
    await syncNotams(env, faa.fetcher, NOW);
    expect(faa.calls[1].url).toBe('https://api-nms.aim.faa.gov/nmsapi/v1/notams/il?allowRedirect=false');
    expect((await fetchNotams(env, ['8WC'], NOW + 10 * MIN)).status).toBe('ok');

    expect(await syncNotams(env, fakeFaa({ badKeys: true }).fetcher, NOW + 30 * MIN)).toBe('failed: the FAA didn’t accept the client ID or secret');
    const r = await fetchNotams(env, ['8WC'], NOW + 2 * HOUR);
    expect(r.status).toBe('stale');
    expect(r.message).toBe('These NOTAMs were last updated 3 hours ago; updates from the FAA have stopped. Check NOTAMs another way before flight.');
    expect(r.notams).toHaveLength(1);
    const s = await notamStatus(env, NOW + 2 * HOUR);
    expect(s).toMatchObject({ environment: 'production', downloaded: true, notamsInCopy: 2, stale: true, lastError: 'the FAA didn’t accept the client ID or secret' });
  });

  it('only one run at a time', async () => {
    const env = setup();
    const faa = fakeFaa();
    const both = await Promise.all([syncNotams(env, faa.fetcher, NOW), syncNotams(env, faa.fetcher, NOW)]);
    expect(both.sort()).toEqual(['daily download: 2 NOTAMs (file made 2025-09-12T17:24:02.017Z)', 'skipped: another run is busy']);
  });

  it('every run shares one sign-in for 25 minutes, even after the Worker restarts', async () => {
    const env = setup();
    const faa = fakeFaa();
    await syncNotams(env, faa.fetcher, NOW);
    for (const m of [5, 10, 15, 20]) {
      resetNmsToken(); // a fresh Worker: nothing remembered in memory
      expect(await syncNotams(env, faa.fetcher, NOW + m * MIN)).toMatch(/^update/);
    }
    expect(faa.calls.filter((c) => c.url.endsWith('/token'))).toHaveLength(1);
    resetNmsToken();
    await syncNotams(env, faa.fetcher, NOW + 26 * MIN);
    expect(faa.calls.filter((c) => c.url.endsWith('/token'))).toHaveLength(2);
    // The client ID is never stored, only the short-lived sign-in.
    expect(JSON.stringify(env.DB.sqlite.prepare('SELECT * FROM nms_token').all())).not.toContain('test-id');
  });

  it('in production, requests to the FAA are at least a second apart (the FAA allows one per second)', async () => {
    setFaaSpacing(FAA_SPACING_MS);
    const env = setup({ NMS_ENV: 'production' });
    const faa = fakeFaa({ relativeLink: true });
    const times: number[] = [];
    const fetcher = async (url: string, init?: RequestInit) => { times.push(Date.now()); return faa.fetcher(url, init); };
    expect(await syncNotams(env, fetcher, NOW)).toMatch(/^daily download: 2 NOTAMs/);
    expect(times.length).toBe(4); // sign-in, daily file link, the file on the FAA server (tried two ways)
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(1000);
  }, 10_000);

  it('"too many requests" says which request, when to try again and the FAA gateway’s reason', async () => {
    const env = setup();
    const faa = fakeFaa();
    const body = '{"fault":{"faultstring":"Rate limit quota violation. Quota limit exceeded.","detail":{"errorcode":"policies.ratelimit.QuotaViolation"}}}';
    const fetcher = async (url: string, init?: RequestInit) => (url.includes('/il')
      ? new Response(body, { status: 429, headers: { 'Retry-After': '3600' } })
      : faa.fetcher(url, init));
    expect(await syncNotams(env, fetcher, NOW)).toBe('failed: the FAA says too many requests for /v1/notams/il, try again after 3600 (Rate limit quota violation. Quota limit exceeded.)');
  });

  it('a refused sign-in says what the FAA said', async () => {
    const env = setup();
    const fetcher = async () => new Response('{"ErrorCode":"access_denied"}', { status: 403 });
    expect(await syncNotams(env, fetcher, NOW)).toBe('failed: the FAA sign-in answered 403 (access_denied)');
  });

  it('signs in again once if the token is refused', async () => {
    const env = setup();
    const faa = fakeFaa({ expireOnce: true });
    expect(await syncNotams(env, faa.fetcher, NOW)).toMatch(/^daily download/);
    expect(faa.calls.filter((c) => c.url.endsWith('/token'))).toHaveLength(2);
  });
});
