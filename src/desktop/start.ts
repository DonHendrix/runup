// Starts the desktop app's insides before the screens appear:
//   1. opens the database on this PC (and adds any new tables),
//   2. sends the app's /api requests to the local Worker instead of the internet,
//   3. opens web links in the normal browser,
//   4. keeps TFRs (and NOTAMs, with your own FAA keys) up to date while Runup is open.
import { openUrl } from '@tauri-apps/plugin-opener';
import { openDatabase } from './db';
import { browserFetch, externalFetch, isTauriInternal } from './http';
import { keepNotamsUpToDate, keepTfrsUpToDate, localApi, setDataFile } from './localApi';

function installFetch() {
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href, window.location.href);
    // The app's own address on Windows is http://tauri.localhost, so check for /api first.
    if (url.origin === window.location.origin) {
      if (url.pathname.startsWith('/api/')) {
        const req = input instanceof Request ? new Request(input, init) : new Request(url, init);
        return localApi(req);
      }
      return browserFetch(input, init); // the app's own files (pdf.js helpers, …)
    }
    if (isTauriInternal(url)) return browserFetch(input, init); // Tauri's own messages (ipc.localhost)
    if (url.protocol === 'http:' || url.protocol === 'https:') return externalFetch(input, init);
    return browserFetch(input, init);
  };
}

/** Links to other sites open in the pilot's web browser, not inside Runup. */
function openLinksOutside() {
  document.addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a) return;
    const url = new URL(a.href, window.location.href);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.origin !== window.location.origin) {
      e.preventDefault();
      void openUrl(url.href);
    }
  }, true);
}

/** If anything breaks before or while the screens draw, say so instead of showing a blank window. */
function showCrashes() {
  const show = (what: unknown) => {
    const root = document.getElementById('root');
    if (!root || root.childElementCount) return;
    const msg = what instanceof Error ? what.message : String((what as { reason?: unknown })?.reason ?? what);
    root.innerHTML = '<main class="gate"><div class="card gate-card"><h1 class="t-h2">Runup ran into a problem</h1><p></p><p class="t-sm mut">Please send a screenshot of this to whoever gave you Runup.</p></div></main>';
    root.querySelector('p')!.textContent = msg;
  };
  window.addEventListener('error', (e) => setTimeout(() => show(e.error ?? e.message), 0));
  window.addEventListener('unhandledrejection', (e) => setTimeout(() => show(e.reason), 0));
}

export async function startDesktop() {
  showCrashes();
  installFetch();
  openLinksOutside();
  setDataFile(await openDatabase());
  const tick = () => {
    void keepTfrsUpToDate().catch(() => undefined);
    void keepNotamsUpToDate().catch(() => undefined);
  };
  setTimeout(tick, 3000);
  setInterval(tick, 5 * 60_000); // the FAA's own limits are checked inside (worker/notamSync.ts)
}
