// Saving on this PC: the desktop app's local /api (src/desktop/localApi.ts) over an in-memory database.
import { describe, expect, it } from 'vitest';
import backup from './fixtures/sample-fleet.json';
import { useTestBackend } from './backend';

const mem = await useTestBackend();
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`http://tauri.localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() as any };
};

describe('saving on this PC', () => {
  it('keeps every aircraft’s empty weight and moment exactly, to the decimal', async () => {
    await mem.clear();
    expect((await call('PUT', '/api/store', { aircraft: backup.aircraft, loadings: backup.loadings })).status).toBe(200);
    const back = (await call('GET', '/api/store')).body;
    expect(back.aircraft).toHaveLength(backup.aircraft.length);
    for (const a of backup.aircraft) {
      const b = back.aircraft.find((x: { id: string }) => x.id === a.id);
      expect([b.emptyWeight, b.emptyMoment]).toEqual([a.emptyWeight, a.emptyMoment]);
    }
    expect(back.aircraft.find((x: { tailNumber: string }) => x.tailNumber === 'N101RU')).toMatchObject({ emptyWeight: 1736.28, emptyMoment: 74209.14 });
  });

  it('a bad import changes nothing (all or nothing)', async () => {
    await mem.clear();
    await call('PUT', '/api/store', { aircraft: backup.aircraft, loadings: backup.loadings });
    const r = await call('PUT', '/api/store', { aircraft: [{ id: 'x' }], loadings: [] });
    expect(r.status).toBe(400);
    expect((await call('GET', '/api/store')).body.aircraft).toHaveLength(backup.aircraft.length);
  });

  it('saves briefings, lists newest first, records your decision, and deletes', async () => {
    await mem.clear();
    const save = (savedAt: string, level: string) => call('POST', '/api/briefings', { savedAt, route: { from: 'KBOI', to: 'KTWF' }, verdict: { level }, aircraft: { tailNumber: 'N101RU' } });
    const first = (await save('2026-10-19T15:00:00Z', 'GO')).body.id;
    const second = (await save('2026-10-20T15:00:00Z', 'NO-GO')).body.id;
    const list = (await call('GET', '/api/briefings')).body;
    expect(list.map((b: { id: string }) => b.id)).toEqual([second, first]);
    expect(list[0]).toMatchObject({ route: 'KBOI → KTWF', level: 'NO-GO', tailNumber: 'N101RU' });
    await call('PATCH', `/api/briefings/${first}`, { decision: 'Flew it. Smooth.' });
    expect((await call('GET', `/api/briefings/${first}`)).body.decision).toBe('Flew it. Smooth.');
    await call('DELETE', `/api/briefings/${first}`);
    expect((await call('GET', `/api/briefings/${first}`)).status).toBe(404);
  });

  it('deleting an aircraft deletes its loadings and POH imports too', async () => {
    await mem.clear();
    await call('PUT', '/api/store', { aircraft: backup.aircraft, loadings: backup.loadings });
    const a = backup.aircraft[0];
    await call('PUT', '/api/poh/drafts/d1', { id: 'd1', aircraftId: a.id, fileName: 'poh.pdf' });
    expect((await call('GET', `/api/poh/drafts?aircraft=${a.id}`)).body).toHaveLength(1);
    await call('DELETE', `/api/aircraft/${a.id}`);
    const back = (await call('GET', '/api/store')).body;
    expect(back.aircraft.find((x: { id: string }) => x.id === a.id)).toBeUndefined();
    expect(back.loadings.filter((l: { aircraftId: string }) => l.aircraftId === a.id)).toEqual([]);
    expect((await call('GET', `/api/poh/drafts?aircraft=${a.id}`)).body).toEqual([]);
  });

  it('the backup has everything, with no account or fuel prices', async () => {
    await mem.clear();
    await call('PUT', '/api/store', { aircraft: backup.aircraft, loadings: backup.loadings });
    const file = (await call('GET', '/api/desktop/backup')).body;
    expect(file).toMatchObject({ app: 'runup', schemaVersion: 3 });
    expect(file.aircraft).toHaveLength(backup.aircraft.length);
    expect(file).not.toHaveProperty('account');
    expect(file).not.toHaveProperty('fuelPrices');
  });
});
