// Fetching from the internet in the desktop app. The page itself can't ask most sites
// directly (browsers block it: "CORS"), so these requests go through Tauri's HTTP plugin,
// which makes them from the app instead.
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';

export const browserFetch: typeof fetch = globalThis.fetch.bind(globalThis);

/** Fetch from another site (weather, FAA, AI). */
export const externalFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => tauriFetch(input, init);

/** Tauri's own addresses (ipc.localhost, tauri.localhost) must stay inside the page. */
export const isTauriInternal = (url: URL) => url.hostname.endsWith('.localhost') || url.protocol === 'ipc:' || url.protocol === 'tauri:' || url.protocol === 'asset:';
