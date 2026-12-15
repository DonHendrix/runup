// The desktop app's own settings (Settings → AI and Settings → NOTAMs), shared by the
// Settings page and the local Worker (src/desktop/localApi.ts).

export type AiProvider = 'none' | 'claude' | 'openai' | 'gemini' | 'ollama';
export type NotamSource = 'relay' | 'faa' | 'off';

export const AI_PROVIDERS: { id: AiProvider; label: string; defaultModel: string; keyUrl: string; keyHint: string }[] = [
  { id: 'none', label: 'No AI', defaultModel: '', keyUrl: '', keyHint: '' },
  { id: 'claude', label: 'Claude (Anthropic)', defaultModel: 'claude-sonnet-5-5', keyUrl: 'https://console.anthropic.com/settings/keys', keyHint: 'Starts with sk-ant-' },
  { id: 'openai', label: 'ChatGPT (OpenAI)', defaultModel: 'gpt-6.2-sol', keyUrl: 'https://platform.openai.com/api-keys', keyHint: 'Starts with sk-' },
  { id: 'gemini', label: 'Gemini (Google)', defaultModel: 'gemini-4-argon', keyUrl: 'https://aistudio.google.com/apikey', keyHint: 'From Google AI Studio' },
  { id: 'ollama', label: 'Ollama (free, runs on this PC)', defaultModel: 'gemma3', keyUrl: 'https://ollama.com/download', keyHint: 'No key needed' },
];

export const providerInfo = (p: AiProvider) => AI_PROVIDERS.find((x) => x.id === p) ?? AI_PROVIDERS[0];

/** Don's NOTAM relay (worker/relay.ts). */
export const DEFAULT_RELAY_URL = 'https://runup.dhendrix05.workers.dev';

/** What's saved. Keys and secrets are only ever sent the other way (Settings → local Worker). */
export interface DesktopPrefs {
  aiProvider: AiProvider;
  aiModel: string;
  ollamaUrl: string;
  notamSource: NotamSource;
  relayUrl: string;
  /** For the faa source: "production" or "test". */
  faaEnv: 'production' | 'test';
  termsVersion: number;
}

/** What the Settings page sees: the prefs, and whether each secret is set (never the secret). */
export interface DesktopPrefsView extends DesktopPrefs {
  aiKeySet: Partial<Record<AiProvider, string>>; // provider → last 4 characters
  relayKeySet: boolean;
  faaKeysSet: boolean;
  dataFile: string;
  version: string;
}

/** What the Settings page sends. Leave a secret out to keep it; send '' to remove it. */
export interface DesktopPrefsChange extends Partial<DesktopPrefs> {
  aiKey?: { provider: AiProvider; key: string };
  relayKey?: string;
  faaClientId?: string;
  faaClientSecret?: string;
}

export const DEFAULT_PREFS: DesktopPrefs = {
  aiProvider: 'none',
  aiModel: '',
  ollamaUrl: 'http://localhost:11434',
  notamSource: 'relay',
  relayUrl: DEFAULT_RELAY_URL,
  faaEnv: 'production',
  termsVersion: 0,
};

/** Add 1 to ask everyone to accept the desktop notice again. */
export const DESKTOP_TERMS_VERSION = 1;
export const DESKTOP_TERMS_TEXT = [
  'Runup is a decision aid only.',
  'It does not replace an official weather briefing (1800wxbrief.com or 1-800-WX-BRIEF), NOTAMs from an official source, or your aircraft’s Pilot’s Operating Handbook (POH).',
  'NOTAMs in Runup are a copy and may be late or incomplete. They are not an official FAA source: check NOTAMs with an official source before every flight.',
  'AI summaries can be wrong. Never rely on them alone.',
  'The pilot in command is responsible for every decision about the flight.',
];

/** The FAA's own NOTAM Search (the pilot types the airport there). */
export const FAA_NOTAM_SEARCH_URL = 'https://notams.aim.faa.gov/notamSearch/';

export async function getDesktopPrefs(): Promise<DesktopPrefsView> {
  const r = await fetch('/api/desktop/prefs');
  if (!r.ok) throw new Error(`Settings couldn’t be loaded (${r.status})`);
  return r.json();
}

export async function changeDesktopPrefs(change: DesktopPrefsChange): Promise<DesktopPrefsView> {
  const r = await fetch('/api/desktop/prefs', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.error ?? `Settings couldn’t be saved (${r.status})`);
  return body;
}
