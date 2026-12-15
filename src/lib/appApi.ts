// Talking to the app's local /api (src/desktop/localApi.ts) about the welcome notice and settings.
import type { UserSettings } from './userSettings';

/** Whether this PC's user has accepted the welcome notice (DESKTOP_TERMS_TEXT). */
export interface Welcome {
  termsAccepted: boolean;
  termsVersion: number;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch { /* not JSON */ }
  if (!r.ok) throw new Error((data as { error?: string } | null)?.error ?? `Runup answered ${r.status}`);
  return data as T;
}

export const getWelcome = () => call<Welcome>('GET', '/me');
export const acceptTerms = (version: number) => call<{ ok: true }>('POST', '/terms/accept', { version });
export const getSettingsApi = () => call<UserSettings | null>('GET', '/settings');
export const putSettingsApi = (s: UserSettings) => call<UserSettings>('PUT', '/settings', s);
