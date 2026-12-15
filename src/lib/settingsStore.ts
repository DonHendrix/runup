// Loading and saving your settings (minimums, safety margin, route NOTAM distance, theme)
// in the database. A copy is kept in the app's storage so the colours are right while loading.
import { getSettingsApi, putSettingsApi } from './appApi';
import { loadMinimums, saveMinimums } from './minimums';
import { readJson, writeJson } from './storage';
import { cleanSettings, type Theme, type UserSettings } from './userSettings';

const THEME_KEY = 'runup.theme';

export function cachedTheme(): Theme {
  const saved = readJson<string | null>(THEME_KEY, null);
  return saved === 'day' || saved === 'dusk' || saved === 'night'
    ? saved
    : globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dusk' : 'day';
}

function cache(s: UserSettings) {
  writeJson(THEME_KEY, s.theme);
  saveMinimums(s.minimums);
}

/** Your settings from the database. The first time, it starts from the copy in the app's storage. */
export async function loadSettings(): Promise<UserSettings> {
  const saved = await getSettingsApi();
  if (saved) {
    cache(saved);
    return saved;
  }
  const stored = await putSettingsApi(cleanSettings({ minimums: loadMinimums(), theme: cachedTheme() }));
  cache(stored);
  return stored;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let pending: UserSettings | null = null;

/** Saves a moment after the last change, so pressing + five times is one save. */
export function saveSettings(s: UserSettings, onError: (msg: string) => void) {
  cache(s);
  pending = s;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void flushSettings(onError), 600);
}

export async function flushSettings(onError?: (msg: string) => void) {
  if (timer) clearTimeout(timer);
  timer = null;
  const p = pending;
  pending = null;
  if (!p) return;
  try {
    await putSettingsApi(p);
  } catch (e) {
    onError?.(`Your settings couldn’t be saved: ${e instanceof Error ? e.message : String(e)}`);
  }
}
