// Answers the app's /api requests inside the desktop app: your data in the database on
// this PC (store.ts), weather from aviationweather.gov, your own AI key, and NOTAMs from
// the Runup NOTAM relay (or your own FAA keys). The NOTAM, TFR, AI summary and POH code
// in worker/ is shared with the relay.
import { HttpError, type D1Like } from '../../worker/db';
import { fetchNotams as fetchNotamCopy, MAX_NAVAIDS, MAX_PATH, type NotamEnv } from '../../worker/notams';
import { notamStatus as copyStatus, syncNotams } from '../../worker/notamSync';
import { extractPoh, scanPoh } from '../../worker/pohImport';
import { summarize } from '../../worker/summary';
import { routeTfrs, syncTfrs, tfrStatus } from '../../worker/tfrs';
import type { NotamResult, RouteLine, SummaryRequest } from '../lib/apiTypes';
import {
  DEFAULT_PREFS, DESKTOP_TERMS_VERSION, providerInfo,
  type AiProvider, type DesktopPrefs, type DesktopPrefsChange, type DesktopPrefsView,
} from '../lib/desktopPrefs';
import type { PohExtractRequest, PohScanRequest } from '../lib/pohTypes';
import { aiClient, aiName, modelFor, testAi, type AiSetup } from './ai';
import { localDb } from './db';
import { externalFetch } from './http';
import * as db from './store';

let DB: D1Like = localDb;
/** Tests use a database of their own. */
export const useDatabase = (d: D1Like) => { DB = d; };
const ICAO = /^[A-Z0-9]{3,4}$/;
let dataFile = '';
export const setDataFile = (p: string) => { dataFile = p; };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function readBody(request: Request): Promise<unknown> {
  try {
    return JSON.parse(await request.text());
  } catch {
    throw new HttpError(400, 'Not valid JSON');
  }
}

// ---------- Desktop settings (desktop_prefs table) ----------

const SECRET = { relayKey: 'secret.relayKey', faaId: 'secret.faaClientId', faaSecret: 'secret.faaClientSecret', ai: (p: AiProvider) => `secret.ai.${p}` };

async function getPref(key: string): Promise<string | null> {
  return (await DB.prepare('SELECT value FROM desktop_prefs WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null;
}
async function setPref(key: string, value: string | null) {
  if (value === null || value === '') await DB.prepare('DELETE FROM desktop_prefs WHERE key = ?').bind(key).run();
  else await DB.prepare('INSERT OR REPLACE INTO desktop_prefs (key, value) VALUES (?, ?)').bind(key, value).run();
}

export async function readPrefs(): Promise<DesktopPrefs> {
  const raw = await getPref('prefs');
  let saved: Partial<DesktopPrefs> = {};
  try { saved = raw ? JSON.parse(raw) : {}; } catch { /* start again */ }
  return { ...DEFAULT_PREFS, ...saved };
}

async function viewPrefs(): Promise<DesktopPrefsView> {
  const prefs = await readPrefs();
  const rows = (await DB.prepare("SELECT key, value FROM desktop_prefs WHERE key LIKE 'secret.%'").all<{ key: string; value: string }>()).results;
  const has = new Map(rows.map((r) => [r.key, r.value]));
  const aiKeySet: DesktopPrefsView['aiKeySet'] = {};
  for (const p of ['claude', 'openai', 'gemini'] as AiProvider[]) {
    const k = has.get(SECRET.ai(p));
    if (k) aiKeySet[p] = k.slice(-4);
  }
  return {
    ...prefs,
    aiKeySet,
    relayKeySet: has.has(SECRET.relayKey),
    faaKeysSet: has.has(SECRET.faaId) && has.has(SECRET.faaSecret),
    dataFile,
    version: __APP_VERSION__,
  };
}

const clean = (s: unknown, max = 500) => String(s ?? '').trim().slice(0, max);

async function changePrefs(body: unknown): Promise<DesktopPrefsView> {
  const c = db.need(body, 'Settings') as DesktopPrefsChange;
  const prefs = await readPrefs();
  const next: DesktopPrefs = { ...prefs };
  if (c.aiProvider !== undefined) {
    if (!['none', 'claude', 'openai', 'gemini', 'ollama'].includes(c.aiProvider)) throw new HttpError(400, 'Unknown AI');
    if (c.aiProvider !== prefs.aiProvider) next.aiModel = '';
    next.aiProvider = c.aiProvider;
  }
  if (c.aiModel !== undefined) next.aiModel = clean(c.aiModel, 100);
  if (c.ollamaUrl !== undefined) next.ollamaUrl = clean(c.ollamaUrl, 200) || DEFAULT_PREFS.ollamaUrl;
  if (c.notamSource !== undefined) {
    if (!['relay', 'faa', 'off'].includes(c.notamSource)) throw new HttpError(400, 'Unknown NOTAM source');
    next.notamSource = c.notamSource;
  }
  if (c.relayUrl !== undefined) {
    const u = clean(c.relayUrl, 200).replace(/\/+$/, '') || DEFAULT_PREFS.relayUrl;
    if (!/^https:\/\/[^\s/]+$/.test(u)) throw new HttpError(400, 'The relay address must look like https://name.example.com');
    next.relayUrl = u;
  }
  if (c.faaEnv !== undefined) next.faaEnv = c.faaEnv === 'test' ? 'test' : 'production';
  if (c.termsVersion !== undefined) next.termsVersion = Number(c.termsVersion) || 0;
  await setPref('prefs', JSON.stringify(next));

  if (c.aiKey) {
    if (!['claude', 'openai', 'gemini'].includes(c.aiKey.provider)) throw new HttpError(400, 'That AI doesn’t use a key');
    await setPref(SECRET.ai(c.aiKey.provider), clean(c.aiKey.key, 400));
  }
  if (c.relayKey !== undefined) await setPref(SECRET.relayKey, clean(c.relayKey, 200));
  if (c.faaClientId !== undefined) await setPref(SECRET.faaId, clean(c.faaClientId, 200));
  if (c.faaClientSecret !== undefined) await setPref(SECRET.faaSecret, clean(c.faaClientSecret, 200));
  if (c.faaClientId !== undefined || c.faaClientSecret !== undefined || c.faaEnv !== undefined || c.notamSource !== undefined) {
    void keepNotamsUpToDate(); // start the first download straight away
  }
  return viewPrefs();
}

// ---------- AI ----------

async function aiSetup(): Promise<AiSetup | null> {
  const p = await readPrefs();
  if (p.aiProvider === 'none') return null;
  const key = p.aiProvider === 'ollama' ? '' : (await getPref(SECRET.ai(p.aiProvider))) ?? '';
  if (p.aiProvider !== 'ollama' && !key) return null;
  return { provider: p.aiProvider, model: p.aiModel, key, ollamaUrl: p.ollamaUrl };
}

/** The Worker's messages say "Claude"; say the AI actually used. */
const renamed = (text: string, ai: AiSetup) => (ai.provider === 'claude' ? text : text.replaceAll('Claude', aiName(ai.provider)));

// ---------- NOTAMs ----------

async function faaEnv(): Promise<NotamEnv & { DB: D1Like }> {
  const p = await readPrefs();
  return { DB, NMS_ENV: p.faaEnv, FAA_NMS_CLIENT_ID: (await getPref(SECRET.faaId)) ?? undefined, FAA_NMS_CLIENT_SECRET: (await getPref(SECRET.faaSecret)) ?? undefined };
}

/** The same query string the web app sends to /api/notams. */
export function notamQuery(ids: string[], route?: RouteLine | null): string {
  const q = new URLSearchParams({ ids: ids.join(',') });
  if (route) {
    const pts = route.path ?? [route.from, route.to];
    q.set('route', pts.flatMap((p) => [p.lat, p.lon]).map((v) => v.toFixed(5)).join(','));
    q.set('width', String(route.widthNm));
    if (route.navaids) q.set('nav', route.navaids.map((n) => `${n.id}:${n.lat.toFixed(4)}:${n.lon.toFixed(4)}`).join(','));
  }
  return q.toString();
}

const OFF: NotamResult = { status: 'not_connected', message: 'NOTAMs are turned off in Settings → NOTAMs. Use the FAA NOTAM Search button.', notams: [] };

/** NOTAMs from wherever Settings says. Never throws. */
async function getNotams(ids: string[], route: RouteLine | null | undefined, query?: string): Promise<NotamResult> {
  const p = await readPrefs();
  if (p.notamSource === 'off') return OFF;
  if (p.notamSource === 'faa') {
    const env = await faaEnv();
    if (!env.FAA_NMS_CLIENT_ID || !env.FAA_NMS_CLIENT_SECRET) return { status: 'not_connected', message: 'Add your FAA NOTAM keys in Settings → NOTAMs.', notams: [] };
    return fetchNotamCopy(env, ids, Date.now(), route);
  }
  try {
    const key = await getPref(SECRET.relayKey);
    const r = await externalFetch(`${p.relayUrl}/relay/notams?${query ?? notamQuery(ids, route)}`, { headers: key ? { 'X-Runup-Relay-Key': key } : {} });
    if (r.status === 403) return { status: 'error', message: 'The Runup NOTAM relay isn’t open to the public yet.', notams: [] };
    if (r.status === 429) return { status: 'error', message: 'The Runup NOTAM relay is busy. Try again in a minute.', notams: [] };
    if (!r.ok) return { status: 'error', message: `The Runup NOTAM relay answered ${r.status}.`, notams: [] };
    return (await r.json()) as NotamResult;
  } catch {
    return { status: 'error', message: 'Couldn’t reach the Runup NOTAM relay (no internet?).', notams: [] };
  }
}

async function notamStatus() {
  const p = await readPrefs();
  if (p.notamSource === 'faa') return { source: 'faa', ...(await copyStatus(await faaEnv())) };
  if (p.notamSource === 'off') return { source: 'off' };
  try {
    const key = await getPref(SECRET.relayKey);
    const r = await externalFetch(`${p.relayUrl}/relay/notams/status`, { headers: key ? { 'X-Runup-Relay-Key': key } : {} });
    return { source: 'relay', relay: p.relayUrl, answered: r.status, ...(r.ok ? await r.json() : {}) };
  } catch {
    return { source: 'relay', relay: p.relayUrl, answered: null };
  }
}

/** With your own FAA keys: keep this PC's NOTAM copy current while Runup is open. */
let syncing: Promise<string> | null = null;
export async function keepNotamsUpToDate(): Promise<string> {
  const p = await readPrefs();
  if (p.notamSource !== 'faa') return 'not using own FAA keys';
  syncing ??= (async () => syncNotams(await faaEnv(), (u, i) => externalFetch(u, i)))().finally(() => { syncing = null; });
  return syncing;
}

/** TFRs straight from tfr.faa.gov into this PC's copy (at most every 10 minutes). */
export const keepTfrsUpToDate = () => syncTfrs({ DB }, (u, i) => externalFetch(u, i));

// ---------- Weather (aviationweather.gov), with a one-minute memory to be kind to it ----------

const WEATHER = ['/api/data/metar', '/api/data/taf', '/api/data/airport', '/api/data/windtemp', '/api/data/navaid', '/api/data/stationinfo',
  '/api/data/airsigmet', '/api/data/gairmet', '/api/data/cwa', '/api/data/pirep'];
const weatherCache = new Map<string, { at: number; status: number; type: string; body: string }>();

async function weather(url: URL): Promise<Response> {
  const key = `${url.pathname}${url.search}`;
  const hit = weatherCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return new Response(hit.body, { status: hit.status, headers: { 'Content-Type': hit.type } });
  let r: Response;
  try {
    r = await externalFetch(`https://aviationweather.gov${key}`, { headers: { 'User-Agent': 'runup-briefing-app' } });
  } catch {
    return json({ error: 'Couldn’t reach aviationweather.gov' }, 502);
  }
  const body = await r.text();
  const type = r.headers.get('Content-Type') ?? 'application/json';
  if (r.ok) weatherCache.set(key, { at: Date.now(), status: r.status, type, body });
  if (weatherCache.size > 300) weatherCache.delete(weatherCache.keys().next().value!);
  return new Response(body, { status: r.status, headers: { 'Content-Type': type } });
}

/** route=lat,lon,lat,lon&width=10&nav=ID:lat:lon,… (as worker/index.ts reads it). */
function routeFrom(q: URLSearchParams): RouteLine | null {
  const n = (q.get('route') ?? '').split(',').map(Number);
  if (n.length < 4 || n.length % 2 || n.length > 2 * MAX_PATH || n.some((v) => !Number.isFinite(v))) return null;
  const pts = Array.from({ length: n.length / 2 }, (_, k) => ({ lat: n[2 * k], lon: n[2 * k + 1] }));
  const navaids = (q.get('nav') ?? '').split(',').filter(Boolean).slice(0, MAX_NAVAIDS).map((x) => {
    const [id, lat, lon] = x.split(':');
    return { id: (id ?? '').toUpperCase(), lat: Number(lat), lon: Number(lon) };
  });
  return { from: pts[0], to: pts[pts.length - 1], widthNm: Number(q.get('width') ?? 10), ...(pts.length > 2 ? { path: pts } : {}), ...(q.has('nav') ? { navaids } : {}) };
}

const airportsFrom = (raw: unknown): string[] =>
  String(raw ?? '').toUpperCase().split(',').map((s) => s.trim()).filter((s) => ICAO.test(s)).slice(0, 10);

// ---------- Backup / Restore ----------

async function backup() {
  return db.exportAll(DB);
}

/**
 * Loads a backup file.
 * Aircraft, loadings, checklist and settings are replaced by the file's; briefings and POH
 * drafts in the file are added to the ones already here.
 */
async function restore(body: unknown) {
  const b = db.need(body, 'Backup');
  if (b.app !== 'runup') throw new HttpError(400, 'That file isn’t a Runup backup');
  await db.replaceStore(DB, { aircraft: b.aircraft ?? [], loadings: b.loadings ?? [] });
  const working = b.working && typeof b.working === 'object' ? Object.entries(b.working as Record<string, unknown>) : [];
  for (const [id, l] of working) await db.putWorking(DB, id, l).catch(() => undefined);
  if (b.checklist && typeof b.checklist === 'object') await db.putChecklist(DB, b.checklist).catch(() => undefined);
  if (b.settings && typeof b.settings === 'object') await db.putSettings(DB, b.settings).catch(() => undefined);
  const have = new Set((await db.listBriefings(DB)).map((x) => `${x.createdAt}|${x.route}`));
  let briefings = 0;
  for (const x of Array.isArray(b.briefings) ? b.briefings : []) {
    const r = x as Record<string, unknown>;
    const route = r.route as { from?: string; to?: string; via?: string[] } | undefined;
    const label = route ? [route.from, ...(route.via ?? []), route.to].join(' → ') : '';
    if (have.has(`${r.savedAt}|${label}`)) continue;
    const { id } = await db.saveBriefing(DB, r);
    if (r.decision) await db.setDecision(DB, id, { decision: r.decision });
    briefings++;
  }
  let drafts = 0;
  for (const d of Array.isArray(b.pohDrafts) ? b.pohDrafts : []) {
    const id = String((d as { id?: unknown }).id ?? '');
    if (id && await db.putPohDraft(DB, id, d).then(() => true, () => false)) drafts++;
  }
  const aircraft = (Array.isArray(b.aircraft) ? b.aircraft : []).filter((a) => !String((a as { id?: unknown }).id ?? '').startsWith('sh:')).length;
  return { aircraft, briefings, drafts };
}

// ---------- The router ----------

async function route(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const m = request.method;
  const seg = path.split('/').filter(Boolean);
  const id = seg[2] ? decodeURIComponent(seg[2]) : '';

  if (m === 'GET' && path === '/api/me') {
    const p = await readPrefs();
    return json({ termsAccepted: p.termsVersion >= DESKTOP_TERMS_VERSION, termsVersion: DESKTOP_TERMS_VERSION });
  }
  if (m === 'POST' && path === '/api/terms/accept') { await changePrefs({ termsVersion: DESKTOP_TERMS_VERSION }); return json({ ok: true }); }

  if (path === '/api/desktop/prefs') {
    if (m === 'GET') return json(await viewPrefs());
    if (m === 'PUT') return json(await changePrefs(await readBody(request)));
  }
  if (m === 'POST' && path === '/api/desktop/ai-test') {
    const ai = await aiSetup();
    if (!ai) throw new HttpError(400, 'Choose an AI and add its key first.');
    try {
      return json({ ok: true, message: await testAi(ai) });
    } catch (e) {
      const status = (e as { status?: number }).status;
      const why = status === 401 ? 'the key was rejected' : status === 404 ? `the model “${modelFor(ai)}” wasn’t found` : status === 429 ? 'too many requests, or no credit left' : status ? `it answered ${status}` : `couldn’t reach it${ai.provider === 'ollama' ? ' (is Ollama running?)' : ''}`;
      return json({ ok: false, message: `${aiName(ai.provider)} didn’t work: ${why}.` });
    }
  }
  if (m === 'GET' && path === '/api/desktop/backup') return json(await backup());
  if (m === 'POST' && path === '/api/desktop/restore') return json(await restore(await readBody(request)));
  if (m === 'POST' && path === '/api/desktop/sync') return json({ notams: await keepNotamsUpToDate(), tfrs: await keepTfrsUpToDate() });

  if (m === 'GET' && WEATHER.includes(path)) return weather(url);
  if (m === 'GET' && path === '/api/fixes') {
    const { findFixes } = await import('../../worker/fixes'); // a big list: loaded the first time it's needed
    return json(findFixes(url.searchParams.get('ids')));
  }

  if (m === 'GET' && path === '/api/notams/status') return json(await notamStatus());
  if (m === 'GET' && path === '/api/notams') return json(await getNotams(airportsFrom(url.searchParams.get('ids')), routeFrom(url.searchParams), url.search.slice(1)));
  if (m === 'GET' && path === '/api/tfrs/status') return json(await tfrStatus({ DB }));
  if (m === 'GET' && path === '/api/tfrs') {
    const line = routeFrom(url.searchParams);
    if (!line) throw new HttpError(400, 'TFRs need a route');
    await keepTfrsUpToDate().catch(() => undefined);
    return json(await routeTfrs({ DB }, line, Date.now(), () => getNotams([], line)));
  }

  if (m === 'POST' && path === '/api/summary') {
    const req = (await readBody(request)) as SummaryRequest;
    if (!req || !Array.isArray(req.stations)) throw new HttpError(400, 'Summary request needs stations');
    const ids = req.stations.map((s) => s.icao).filter((s) => ICAO.test(s));
    const ai = await aiSetup();
    const notams = await getNotams(ids, req.routeLine);
    if (!ai) return json({ status: 'unavailable', off: true, model: null, notams, createdAt: new Date().toISOString(), text: 'AI summary is off. Add your own AI in Settings → AI.' });
    const result = await summarize({ AI_MODEL: modelFor(ai) }, req, notams, aiClient(ai));
    return json({ ...result, text: renamed(result.text, ai) });
  }
  if (m === 'POST' && (path === '/api/poh/scan' || path === '/api/poh/extract')) {
    const ai = await aiSetup();
    if (!ai) throw new HttpError(503, 'POH import needs an AI. Add your own in Settings → AI.');
    const body = await readBody(request);
    const env = { AI_MODEL: modelFor(ai) };
    try {
      return json(path === '/api/poh/scan'
        ? await scanPoh(env, body as PohScanRequest, aiClient(ai))
        : { section: (body as PohExtractRequest).section, data: await extractPoh(env, body as PohExtractRequest, aiClient(ai)) });
    } catch (e) {
      if (e instanceof HttpError) throw new HttpError(e.status, renamed(e.message, ai));
      throw e;
    }
  }
  if (path === '/api/poh/drafts' && m === 'GET') return json(await db.listPohDrafts(DB, url.searchParams.get('aircraft') ?? ''));
  if (seg[1] === 'poh' && seg[2] === 'drafts' && seg[3]) {
    const draftId = decodeURIComponent(seg[3]);
    if (m === 'PUT') { await db.putPohDraft(DB, draftId, await readBody(request)); return json({ ok: true }); }
    if (m === 'DELETE') { await db.deletePohDraft(DB, draftId); return json({ ok: true }); }
  }

  if (path === '/api/store') {
    if (m === 'GET') return json(await db.getStore(DB));
    if (m === 'PUT') { await db.replaceStore(DB, await readBody(request)); return json({ ok: true }); }
  }
  if (seg[1] === 'aircraft' && id) {
    if (seg.length === 3 && m === 'PUT') return json(await db.putAircraft(DB, id, await readBody(request)));
    if (seg.length === 3 && m === 'DELETE') { await db.deleteAircraft(DB, id); return json({ ok: true }); }
  }
  if (seg[1] === 'loadings' && id) {
    if (m === 'PUT') { await db.putLoading(DB, id, await readBody(request)); return json({ ok: true }); }
    if (m === 'DELETE') { await db.deleteLoading(DB, id); return json({ ok: true }); }
  }
  if (seg[1] === 'working' && id && m === 'PUT') { await db.putWorking(DB, id, await readBody(request)); return json({ ok: true }); }
  if (path === '/api/checklist') {
    if (m === 'GET') return json(await db.getChecklist(DB));
    if (m === 'PUT') { await db.putChecklist(DB, await readBody(request)); return json({ ok: true }); }
  }
  if (path === '/api/settings') {
    if (m === 'GET') return json(await db.getSettings(DB));
    if (m === 'PUT') return json(await db.putSettings(DB, await readBody(request)));
  }
  if (path === '/api/briefings') {
    if (m === 'GET') return json(await db.listBriefings(DB));
    if (m === 'POST') return json(await db.saveBriefing(DB, await readBody(request)));
  }
  if (seg[1] === 'briefings' && id) {
    if (m === 'GET') return json(await db.getBriefing(DB, id));
    if (m === 'PATCH') { await db.setDecision(DB, id, await readBody(request)); return json({ ok: true }); }
    if (m === 'DELETE') { await db.deleteBriefing(DB, id); return json({ ok: true }); }
  }
  return json({ error: 'Not in the desktop app' }, 404);
}

export async function localApi(request: Request): Promise<Response> {
  try {
    return await route(request);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: `Something went wrong: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
}

export { providerInfo };
