import { beforeEach, describe, expect, it } from 'vitest';
import backup from '../test/fixtures/sample-fleet.json';

import { useTestBackend } from '../test/backend';

// The store talks to the desktop app's local /api, with an in-memory database.
const mem = await useTestBackend();

const store = await import('./aircraftStore');

describe('aircraft store', () => {
  beforeEach(() => mem.clear());

  it('imports the spreadsheet file and exports it back', async () => {
    const summary = await store.importAll(JSON.stringify(backup), 'replace');
    expect(summary.aircraft).toBe(8);
    const list = await store.listAircraft();
    expect(list.map((a) => a.tailNumber)).toContain('N101RU');
    const again = JSON.parse(await store.exportAll());
    expect(again.aircraft).toHaveLength(8);
  });

  it('checks the empty weights after importing (read back from the database)', async () => {
    const summary = await store.importAll(JSON.stringify(backup), 'replace');
    expect(summary.check.every((c) => c.matches)).toBe(true);
    expect(summary.check.find((c) => c.tailNumber === 'N101RU')).toMatchObject({ emptyWeight: 1736.28, emptyMoment: 74209.14 });
  });

  it('upgrades older backups (no performance tables) when importing', async () => {
    await store.importAll(JSON.stringify(backup), 'replace');
    const a = (await store.listAircraft())[0];
    expect(a.performance).toEqual({ tables: {}, corrections: [] });
  });

  it('merges by tail number instead of duplicating', async () => {
    await store.importAll(JSON.stringify(backup), 'replace');
    await store.importAll(JSON.stringify(backup), 'merge');
    expect(await store.listAircraft()).toHaveLength(8);
  });

  it('deletes an aircraft and its loadings', async () => {
    await store.importAll(JSON.stringify(backup), 'replace');
    const plane1 = (await store.listAircraft()).find((a) => a.tailNumber === 'N101RU')!;
    expect(await store.listLoadings(plane1.id)).toHaveLength(1);
    await store.deleteAircraft(plane1.id);
    expect(await store.listLoadings(plane1.id)).toHaveLength(0);
    expect(await store.listAircraft()).toHaveLength(7);
  });

  it('rejects files that aren’t backups', async () => {
    await expect(store.importAll('not json', 'merge')).rejects.toThrow('isn’t valid JSON');
    await expect(store.importAll('{"hello":1}', 'merge')).rejects.toThrow('doesn’t look like a Runup backup');
  });
});
