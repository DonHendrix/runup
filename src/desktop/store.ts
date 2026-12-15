// Saving and loading your data in the database on this PC (src/desktop/migrations).
// Everything belongs to one person, so every row's owner is 'local'.
import type { BriefingListItem } from '../lib/apiTypes';
import { cleanSettings, type UserSettings } from '../lib/userSettings';
import { HttpError, type D1Like, type D1Stmt } from '../../worker/db';

export type Json = Record<string, unknown>;
export const OWNER = 'local';
export const now = () => new Date().toISOString();
const parse = (rows: { data: string }[]) => rows.map((r) => JSON.parse(r.data) as Json);

export function need(obj: unknown, what: string): Json {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new HttpError(400, `${what} must be an object`);
  return obj as Json;
}

function needId(o: Json, id: string, what: string) {
  if (o.id !== id) throw new HttpError(400, `${what} id doesn’t match the address`);
}

/** Fields older versions of Runup added to an aircraft when sending it; never saved. */
const DROPPED_FIELDS = ['version', 'share', 'sharedWith'];
const clean = (a: Json): Json => {
  const out = { ...a };
  for (const k of DROPPED_FIELDS) delete out[k];
  return out;
};

const checkAircraft = (a: Json) => {
  if (typeof a.id !== 'string' || !a.id || typeof a.tailNumber !== 'string' || typeof a.emptyWeight !== 'number') {
    throw new HttpError(400, 'An aircraft is missing its id, tail number or empty weight');
  }
};

// ---------- Aircraft, loadings, the W&B tab's loading ----------

export async function getStore(db: D1Like) {
  const [a, l, w] = await Promise.all([
    db.prepare('SELECT data FROM aircraft WHERE owner = ?').bind(OWNER).all<{ data: string }>(),
    db.prepare('SELECT data FROM loadings WHERE owner = ?').bind(OWNER).all<{ data: string }>(),
    db.prepare('SELECT aircraft_id, data FROM working_loadings WHERE owner = ?').bind(OWNER).all<{ aircraft_id: string; data: string }>(),
  ]);
  return {
    aircraft: parse(a.results).map(clean),
    loadings: parse(l.results),
    working: Object.fromEntries(w.results.map((r) => [r.aircraft_id, { ...JSON.parse(r.data), aircraftId: r.aircraft_id }])) as Record<string, Json>,
  };
}

const putAircraftStmt = (db: D1Like, a: Json) =>
  db.prepare('INSERT OR REPLACE INTO aircraft (owner, id, tail_number, data, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind(OWNER, String(a.id), String(a.tailNumber), JSON.stringify(a), now());
const putLoadingStmt = (db: D1Like, l: Json) =>
  db.prepare('INSERT OR REPLACE INTO loadings (owner, id, aircraft_owner, aircraft_id, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(OWNER, String(l.id), OWNER, String(l.aircraftId ?? ''), JSON.stringify(l), now());
const putWorkingStmt = (db: D1Like, aircraftId: string, l: Json) =>
  db.prepare('INSERT OR REPLACE INTO working_loadings (owner, aircraft_owner, aircraft_id, data, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind(OWNER, OWNER, aircraftId, JSON.stringify({ ...l, aircraftId }), now());

/** Replaces all aircraft and loadings in one go (Import, update files, Restore). All or nothing. */
export async function replaceStore(db: D1Like, body: unknown) {
  const b = need(body, 'Store');
  if (!Array.isArray(b.aircraft) || !Array.isArray(b.loadings)) throw new HttpError(400, 'Store needs aircraft and loadings lists');
  // Older backups can hold aircraft someone else shared with you (ids starting "sh:"): those are skipped.
  const aircraft = b.aircraft.map((a) => need(a, 'Aircraft')).filter((a) => !String(a.id ?? '').startsWith('sh:')).map(clean);
  aircraft.forEach(checkAircraft);
  const ids = aircraft.map((a) => String(a.id));
  const loadings = b.loadings.map((l) => need(l, 'Loading')).filter((l) => ids.includes(String(l.aircraftId ?? '')));
  const stmts: D1Stmt[] = [
    db.prepare('DELETE FROM aircraft WHERE owner = ?').bind(OWNER),
    ...aircraft.map((a) => putAircraftStmt(db, a)),
    db.prepare('DELETE FROM loadings WHERE owner = ?').bind(OWNER),
    ...loadings.map((l) => putLoadingStmt(db, l)),
  ];
  if (b.working && typeof b.working === 'object') {
    for (const [id, l] of Object.entries(b.working as Json)) if (ids.includes(id)) stmts.push(putWorkingStmt(db, id, need(l, 'Loading')));
  }
  // The W&B tab's loadings for aircraft that no longer exist are removed.
  stmts.push(ids.length
    ? db.prepare(`DELETE FROM working_loadings WHERE owner = ? AND aircraft_id NOT IN (${ids.map(() => '?').join(',')})`).bind(OWNER, ...ids)
    : db.prepare('DELETE FROM working_loadings WHERE owner = ?').bind(OWNER));
  await db.batch(stmts);
}

/** Saves one aircraft. "W&B data last verified" keeps only its date. */
export async function putAircraft(db: D1Like, id: string, body: unknown) {
  const a = clean(need(body, 'Aircraft'));
  needId(a, id, 'Aircraft');
  checkAircraft(a);
  const v = a.wbVerified as { on?: unknown } | null | undefined;
  a.wbVerified = v && typeof v.on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.on) ? { on: v.on, by: '' } : null;
  await putAircraftStmt(db, a).run();
  return { ok: true };
}

/** Deletes an aircraft with its loadings and POH imports. */
export async function deleteAircraft(db: D1Like, id: string) {
  await db.batch(['aircraft', 'loadings', 'working_loadings', 'poh_imports'].map((t) =>
    db.prepare(`DELETE FROM ${t} WHERE owner = ? AND ${t === 'aircraft' ? 'id' : 'aircraft_id'} = ?`).bind(OWNER, id)));
}

export async function putLoading(db: D1Like, id: string, body: unknown) {
  const l = need(body, 'Loading');
  needId(l, id, 'Loading');
  await putLoadingStmt(db, l).run();
}

export async function deleteLoading(db: D1Like, id: string) {
  await db.prepare('DELETE FROM loadings WHERE owner = ? AND id = ?').bind(OWNER, id).run();
}

export async function putWorking(db: D1Like, aircraftId: string, body: unknown) {
  await putWorkingStmt(db, aircraftId, need(body, 'Loading')).run();
}

// ---------- Checklist and settings ----------

export async function getChecklist(db: D1Like) {
  const row = await db.prepare('SELECT data FROM checklist WHERE owner = ?').bind(OWNER).first<{ data: string }>();
  return row ? JSON.parse(row.data) : null;
}

export async function putChecklist(db: D1Like, body: unknown) {
  const c = need(body, 'Checklist');
  await db.prepare('INSERT OR REPLACE INTO checklist (owner, data, updated_at) VALUES (?, ?, ?)').bind(OWNER, JSON.stringify(c), now()).run();
}

/** null until settings are saved once. */
export async function getSettings(db: D1Like): Promise<UserSettings | null> {
  const row = await db.prepare('SELECT data FROM user_settings WHERE owner = ?').bind(OWNER).first<{ data: string }>();
  return row ? cleanSettings(JSON.parse(row.data)) : null;
}

export async function putSettings(db: D1Like, body: unknown): Promise<UserSettings> {
  const s = cleanSettings(need(body, 'Settings'));
  await db.prepare('INSERT OR REPLACE INTO user_settings (owner, data, updated_at) VALUES (?, ?, ?)').bind(OWNER, JSON.stringify(s), now()).run();
  return s;
}

// ---------- Saved briefings ----------

export async function listBriefings(db: D1Like): Promise<BriefingListItem[]> {
  const r = await db.prepare('SELECT id, created_at, route, level, tail_number, decision FROM briefings WHERE owner = ? ORDER BY created_at DESC LIMIT 500')
    .bind(OWNER).all<{ id: string; created_at: string; route: string; level: string; tail_number: string | null; decision: string }>();
  return r.results.map((b) => ({ id: b.id, createdAt: b.created_at, route: b.route, level: b.level, tailNumber: b.tail_number, decision: b.decision }));
}

export async function saveBriefing(db: D1Like, body: unknown) {
  const b = need(body, 'Briefing');
  const id = crypto.randomUUID();
  const createdAt = typeof b.savedAt === 'string' ? b.savedAt : now();
  const r = typeof b.route === 'object' && b.route ? (b.route as Json) : null;
  const via = r && Array.isArray(r.via) ? r.via.map(String).slice(0, 12) : [];
  const route = r ? [r.from, ...via, r.to].join(' → ') : '';
  const level = String((b.verdict as Json | undefined)?.level ?? '');
  const tail = ((b.aircraft as Json | undefined)?.tailNumber as string | undefined) ?? null;
  await db.prepare('INSERT INTO briefings (owner, id, created_at, route, level, tail_number, decision, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(OWNER, id, createdAt, route, level, tail, String(b.decision ?? ''), JSON.stringify({ ...b, id })).run();
  return { id };
}

export async function getBriefing(db: D1Like, id: string) {
  const row = await db.prepare('SELECT data, decision FROM briefings WHERE owner = ? AND id = ?').bind(OWNER, id).first<{ data: string; decision: string }>();
  if (!row) throw new HttpError(404, 'No saved briefing with that id');
  return { ...JSON.parse(row.data), decision: row.decision };
}

export async function setDecision(db: D1Like, id: string, body: unknown) {
  const d = need(body, 'Decision');
  await getBriefing(db, id); // 404 if it isn't there
  await db.prepare('UPDATE briefings SET decision = ? WHERE owner = ? AND id = ?').bind(String(d.decision ?? '').slice(0, 5000), OWNER, id).run();
}

export async function deleteBriefing(db: D1Like, id: string) {
  await db.prepare('DELETE FROM briefings WHERE owner = ? AND id = ?').bind(OWNER, id).run();
}

// ---------- POH imports waiting to be checked ----------

export async function listPohDrafts(db: D1Like, aircraftId: string) {
  if (!aircraftId) return [];
  const r = await db.prepare('SELECT data FROM poh_imports WHERE owner = ? AND aircraft_id = ? ORDER BY updated_at DESC')
    .bind(OWNER, aircraftId).all<{ data: string }>();
  return parse(r.results);
}

export async function putPohDraft(db: D1Like, id: string, body: unknown) {
  const d = need(body, 'POH import');
  needId(d, id, 'POH import');
  if (typeof d.aircraftId !== 'string' || !d.aircraftId) throw new HttpError(400, 'POH import needs an aircraft id');
  await db.prepare('INSERT OR REPLACE INTO poh_imports (owner, id, aircraft_owner, aircraft_id, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(OWNER, id, OWNER, d.aircraftId, JSON.stringify(d), now()).run();
}

export async function deletePohDraft(db: D1Like, id: string) {
  await db.prepare('DELETE FROM poh_imports WHERE owner = ? AND id = ?').bind(OWNER, id).run();
}

// ---------- Backup ----------

/** Everything, as one backup file. Same shape as the Aircraft page's Export, plus the rest. */
export async function exportAll(db: D1Like) {
  const [store, checklist, settings, briefings, drafts] = await Promise.all([
    getStore(db),
    getChecklist(db),
    getSettings(db),
    db.prepare('SELECT data, decision FROM briefings WHERE owner = ? ORDER BY created_at DESC').bind(OWNER).all<{ data: string; decision: string }>(),
    db.prepare('SELECT data FROM poh_imports WHERE owner = ? ORDER BY updated_at DESC').bind(OWNER).all<{ data: string }>(),
  ]);
  return {
    app: 'runup',
    schemaVersion: 3,
    exportedAt: new Date().toISOString(),
    ...store,
    checklist,
    settings,
    briefings: briefings.results.map((b) => ({ ...JSON.parse(b.data), decision: b.decision })),
    pohDrafts: drafts.results.map((d) => JSON.parse(d.data)),
  };
}
