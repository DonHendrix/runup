import { beforeEach, describe, expect, it } from 'vitest';
import { useTestBackend } from '../test/backend';

// The settings store talks to the desktop app's local /api; a small stand-in plays the app's storage.
const mem = await useTestBackend();
const saved = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => void saved.set(k, v),
  removeItem: (k: string) => void saved.delete(k),
  clear: () => saved.clear(),
  key: () => null,
  length: 0,
} as Storage;
const store = await import('./settingsStore');

describe('settings are saved in the database', () => {
  beforeEach(() => {
    saved.clear();
    mem.DB.sqlite.exec('DELETE FROM user_settings');
  });

  it('the first time, starts from the copy in the app’s storage', async () => {
    saved.set('runup.minimums', JSON.stringify({ ceilingFt: 4500, perfMarginPct: 70, routeNotamNm: 20 }));
    saved.set('runup.theme', JSON.stringify('night'));
    const s = await store.loadSettings();
    expect(s).toMatchObject({ theme: 'night', minimums: { ceilingFt: 4500, perfMarginPct: 70, routeNotamNm: 20, visibilitySm: 5 } });

    // With the storage copy gone, the database still has them.
    saved.clear();
    expect(await store.loadSettings()).toEqual(s);
  });

  it('a change is saved', async () => {
    const s = await store.loadSettings();
    store.saveSettings({ ...s, minimums: { ...s.minimums, maxCrosswindKt: 9 } }, () => {});
    await store.flushSettings();
    saved.clear();
    expect((await store.loadSettings()).minimums.maxCrosswindKt).toBe(9);
  });
});
