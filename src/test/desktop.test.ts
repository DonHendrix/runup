/// <reference types="node" />
// The desktop app's local Worker (src/desktop/localApi.ts), with Tauri's database
// commands played by node:sqlite and the internet played by a fake fetch.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sqlite = new DatabaseSync(':memory:');
type Wire = { sql: string; params: (string | number | null)[] };
const rowsOf = (s: Wire) => sqlite.prepare(s.sql).all(...s.params);
const runOf = (s: Wire) => {
  const st = sqlite.prepare(s.sql);
  if (st.columns().length) return { changes: st.all(...s.params).length };
  const r = st.run(...s.params);
  return { changes: Number(r.changes), lastRowId: Number(r.lastInsertRowid) };
};

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case 'db_open': return 'C:\\test\\runup.db';
      case 'db_script':
        sqlite.exec('BEGIN');
        try { sqlite.exec(args.sql as string); sqlite.exec('COMMIT'); } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
        return null;
      case 'db_all': return rowsOf(args.stmt as Wire);
      case 'db_run': return runOf(args.stmt as Wire);
      case 'db_batch': {
        sqlite.exec('BEGIN');
        try {
          const out = (args.stmts as Wire[]).map((s) => (sqlite.prepare(s.sql).columns().length ? rowsOf(s) : runOf(s)));
          sqlite.exec('COMMIT');
          return out;
        } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
      }
    }
    throw new Error(`unknown command ${cmd}`);
  },
}));

const net = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: (u: RequestInfo | URL, i?: RequestInit) => net(String(u), i) }));

const { openDatabase } = await import('../desktop/db');
const { localApi } = await import('../desktop/localApi');

const call = async (path: string, init?: RequestInit) => {
  const r = await localApi(new Request(`http://tauri.localhost${path}`, init));
  return { status: r.status, body: await r.json() };
};
const put = (path: string, body: unknown, method = 'PUT') => call(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const SUMMARY = {
  route: { from: 'KBOI', to: 'KTWF', distanceNm: 110, courseTrue: 120 },
  stations: [{ role: 'Departure', icao: 'KBOI', name: 'Boise', elevationFt: 2871, metar: 'KBOI 201453Z 32012G22KT 10SM FEW050 12/M02 A3001', taf: null, category: 'VFR', densityAltitudeFt: 3500, decoded: [], runwayWinds: [] }],
  minimums: { ceilingFt: 3000, visibilitySm: 5, maxCrosswindKt: 12, maxGustKt: 20 },
  findings: [],
  aircraft: 'N101RU Cessna 172S',
};
const AIRCRAFT = { id: 'a1', tailNumber: 'N101RU', emptyWeight: 1700, emptyArm: 39, stations: [] };

await openDatabase();

beforeEach(() => {
  net.mockReset();
});

describe('desktop local Worker', () => {
  it('runs every migration once, and again does nothing', async () => {
    const n = (sqlite.prepare('SELECT COUNT(*) AS n FROM desktop_migrations').get() as { n: number }).n;
    expect(n).toBe(8);
    await openDatabase();
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM desktop_migrations').get() as { n: number }).n).toBe(n);
  });

  it('needs no sign-in, and asks for the notice once', async () => {
    expect((await call('/api/me')).body).toMatchObject({ termsAccepted: false });
    await put('/api/terms/accept', {}, 'POST');
    expect((await call('/api/me')).body).toMatchObject({ termsAccepted: true });
  });

  it('saves aircraft, settings and briefings on this PC', async () => {
    expect((await put('/api/aircraft/a1', AIRCRAFT)).status).toBe(200);
    const store = (await call('/api/store')).body;
    expect(store.aircraft).toHaveLength(1);
    expect(store.aircraft[0].tailNumber).toBe('N101RU');
    const saved = (await put('/api/briefings', { savedAt: '2026-12-15T00:00:00Z', route: { from: 'KMSY', to: 'KTYR' }, verdict: { level: 'GO' } }, 'POST')).body;
    expect((await call('/api/briefings')).body[0]).toMatchObject({ id: saved.id, route: 'KMSY → KTYR', level: 'GO' });
  });

  it('keeps AI keys secret: Settings only learns the last 4 characters', async () => {
    const v = (await put('/api/desktop/prefs', { aiProvider: 'openai', aiKey: { provider: 'openai', key: 'sk-test-abcdWXYZ' } })).body;
    expect(v.aiProvider).toBe('openai');
    expect(v.aiKeySet).toEqual({ openai: 'WXYZ' });
    expect(JSON.stringify(v)).not.toContain('sk-test');
    // …and never in a backup
    expect(JSON.stringify((await call('/api/desktop/backup')).body)).not.toContain('sk-test');
  });

  it('turns the AI summary off without a key', async () => {
    await put('/api/desktop/prefs', { aiProvider: 'none', notamSource: 'off' });
    const r = (await put('/api/summary', { stations: [{ icao: 'KMSY' }] }, 'POST')).body;
    expect(r).toMatchObject({ status: 'unavailable', off: true });
    expect(net).not.toHaveBeenCalled();
  });

  it('sends ChatGPT the summary in its own format and says ChatGPT, not Claude', async () => {
    await put('/api/desktop/prefs', { aiProvider: 'openai', aiKey: { provider: 'openai', key: 'sk-test-1234' }, notamSource: 'off' });
    net.mockImplementation(async (url, init) => {
      expect(url).toBe('https://api.openai.com/v1/chat/completions');
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe('gpt-6.2-sol');
      expect(body.messages[0].role).toBe('developer');
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-test-1234');
      return ok({ model: 'gpt-6.2-sol', choices: [{ finish_reason: 'stop', message: { content: '- Winds fine.' } }] });
    });
    const r = (await put('/api/summary', SUMMARY, 'POST')).body;
    expect(r).toMatchObject({ status: 'ok', text: '- Winds fine.', model: 'gpt-6.2-sol' });

    net.mockImplementation(async () => new Response('{"error":"no"}', { status: 401 }));
    const bad = (await put('/api/summary', SUMMARY, 'POST')).body;
    expect(bad.status).toBe('unavailable');
    expect(bad.text).toContain('rejected');
  });

  it('reads POH pages with Gemini using the same JSON schema', async () => {
    await put('/api/desktop/prefs', { aiProvider: 'gemini', aiKey: { provider: 'gemini', key: 'AIza-test' } });
    net.mockImplementation(async (url, init) => {
      expect(url).toContain('generativelanguage.googleapis.com/v1beta/models/gemini-4-argon:generateContent');
      const body = JSON.parse(String(init?.body));
      expect(body.generationConfig.responseJsonSchema.type).toBe('object');
      expect(body.contents[0].parts.some((p: { inlineData?: unknown }) => p.inlineData)).toBe(true);
      return ok({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"picks":[{"page":2,"section":"takeoff","contains":"Takeoff table"}],"note":""}' }] } }] });
    });
    const r = await put('/api/poh/scan', { fileName: 'poh.pdf', pageCount: 3, wanted: ['takeoff'], images: [{ page: 2, jpeg: 'AAAA' }] }, 'POST');
    expect(r.status).toBe(200);
    expect(r.body.picks[0]).toMatchObject({ page: 2, section: 'takeoff' });
  });

  it('gets NOTAMs from the relay, with the relay key while it is private', async () => {
    await put('/api/desktop/prefs', { notamSource: 'relay', relayKey: 'secret-relay' });
    net.mockImplementation(async (url, init) => {
      expect(url.startsWith('https://runup.dhendrix05.workers.dev/relay/notams?ids=KMSY')).toBe(true);
      expect((init?.headers as Record<string, string>)['X-Runup-Relay-Key']).toBe('secret-relay');
      return ok({ status: 'ok', message: '1 NOTAM', notams: [{ id: 'x', icao: 'KMSY', text: 'RWY 11/29 CLSD' }] });
    });
    expect((await call('/api/notams?ids=KMSY')).body).toMatchObject({ status: 'ok', notams: [{ icao: 'KMSY' }] });

    net.mockImplementation(async () => new Response('closed', { status: 403 }));
    expect((await call('/api/notams?ids=KMSY')).body).toMatchObject({ status: 'error', message: 'The Runup NOTAM relay isn’t open to the public yet.' });

    net.mockImplementation(async () => { throw new Error('offline'); });
    expect((await call('/api/notams?ids=KMSY')).body.status).toBe('error');
  });

  it('says how to set up own FAA keys, and NOTAMs off means none', async () => {
    await put('/api/desktop/prefs', { notamSource: 'faa' });
    expect((await call('/api/notams?ids=KMSY')).body).toMatchObject({ status: 'not_connected' });
    await put('/api/desktop/prefs', { notamSource: 'off' });
    expect((await call('/api/notams?ids=KMSY')).body).toMatchObject({ status: 'not_connected', notams: [] });
    expect(net).not.toHaveBeenCalled();
  });

  it('passes weather through, and remembers it for a minute', async () => {
    net.mockImplementation(async () => ok([{ icaoId: 'KMSY' }]));
    expect((await call('/api/data/metar?ids=KMSY&format=json')).body).toEqual([{ icaoId: 'KMSY' }]);
    await call('/api/data/metar?ids=KMSY&format=json');
    expect(net).toHaveBeenCalledTimes(1);
    expect(net.mock.calls[0][0]).toBe('https://aviationweather.gov/api/data/metar?ids=KMSY&format=json');
  });

  it('restores a backup (also an older one with an account field)', async () => {
    const backup = (await call('/api/desktop/backup')).body;
    expect(backup.aircraft).toHaveLength(1);
    expect(backup.fuelPrices).toBeUndefined();
    const web = {
      ...backup,
      account: 'pilot@example.com',
      aircraft: [{ ...AIRCRAFT, id: 'a2', tailNumber: 'N12345' }, { ...AIRCRAFT, id: 'sh:someone@example.com:z', tailNumber: 'N999' }],
      briefings: [...backup.briefings, { savedAt: '2026-12-01T00:00:00Z', route: { from: 'KDAL', to: 'KAUS' }, verdict: { level: 'CAUTION' }, decision: 'Went' }],
    };
    const r = (await put('/api/desktop/restore', web, 'POST')).body;
    expect(r).toEqual({ aircraft: 1, briefings: 1, drafts: 0 });
    const store = (await call('/api/store')).body;
    expect(store.aircraft.map((a: { tailNumber: string }) => a.tailNumber)).toEqual(['N12345']);
    const list = (await call('/api/briefings')).body;
    expect(list).toHaveLength(2);
    expect(list.find((b: { route: string }) => b.route === 'KDAL → KAUS').decision).toBe('Went');
    expect((await put('/api/desktop/restore', { app: 'other' }, 'POST')).status).toBe(400);
  });
});
