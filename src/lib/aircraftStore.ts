// ALL saving and loading of aircraft profiles, loadings, the PAVE / IMSAFE
// checklist and saved briefings lives here.
//
// Everything is saved in the database on this PC, through the app's local /api
// (src/desktop/localApi.ts).
import type { AircraftProfile, Loading } from './aircraft';
import { newId } from './aircraft';
import type { BriefingListItem } from './apiTypes';
import { upgradeChecklist, type ChecklistData } from './checklist';
import { blankPerformance } from './performance';

/** Bump this if the saved shape changes, and add an upgrade step in `upgrade()`. */
export const SCHEMA_VERSION = 3;

interface Saved {
  schemaVersion: number;
  aircraft: AircraftProfile[];
  loadings: Loading[];
  /** The W&B tab's unsaved loading, per aircraft. */
  working: Record<string, Loading>;
}

/** Turns any older saved shape into the current one. */
function upgrade(raw: Partial<Saved>): Saved {
  return {
    schemaVersion: SCHEMA_VERSION,
    // Fill in anything added since the data was saved.
    aircraft: Array.isArray(raw.aircraft)
      ? raw.aircraft.map((a) => ({
          ...a,
          performance: a.performance ?? blankPerformance(), // added in v2
          utilityLimits: a.utilityLimits ?? null, // v3
          speeds: a.speeds ?? [], // v3
          sources: a.sources ?? [], // v3
        }))
      : [],
    loadings: Array.isArray(raw.loadings) ? raw.loadings : [],
    working: raw.working && typeof raw.working === 'object' ? raw.working : {},
  };
}

// ---- Talking to the local /api ----

export class StoreError extends Error {}

const errorListeners = new Set<(message: string | null) => void>();
/** Call `fn` with a message when saving or loading fails, and with null when it works again. */
export function onStoreError(fn: (message: string | null) => void): () => void {
  errorListeners.add(fn);
  return () => errorListeners.delete(fn);
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let r: Response;
  try {
    // keepalive lets a last small save finish even if the page is closing.
    const keepalive = typeof init.body === 'string' && init.body.length < 60_000;
    r = await fetch(`/api${path}`, { ...init, keepalive, headers: init.body ? { 'Content-Type': 'application/json' } : undefined });
  } catch {
    const msg = 'Can’t reach Runup’s database.';
    errorListeners.forEach((fn) => fn(msg));
    throw new StoreError(msg);
  }
  if (!r.ok) {
    let msg = `Runup answered ${r.status}`;
    try {
      msg = ((await r.json()) as { error?: string }).error ?? msg;
    } catch { /* keep the status message */ }
    errorListeners.forEach((fn) => fn(msg));
    throw new StoreError(msg);
  }
  errorListeners.forEach((fn) => fn(null));
  return (await r.json()) as T;
}

const send = (method: string, body?: unknown) => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });

// Everything is read in one request and kept for a moment, because several
// screens ask at once. Any change clears it.
let cache: { at: number; data: Promise<Saved> } | null = null;

function load(): Promise<Saved> {
  if (cache && Date.now() - cache.at < 2000) return cache.data;
  const data = api<Partial<Saved>>('/store').then((raw) => {
    const s = upgrade(raw);
    // Changes to the W&B tab's loading that haven't been sent yet win.
    for (const [id, l] of pendingWorking) s.working[id] = l;
    return s;
  });
  cache = { at: Date.now(), data };
  data.catch(() => { cache = null; });
  return data;
}

/** Forget what was read, so the next read asks the database again. */
export function refresh() {
  cache = null;
}

function changed() {
  cache = null;
  listeners.forEach((fn) => fn());
}

// ---- Change notifications (so other screens refresh) ----

const listeners = new Set<() => void>();
/** Call `fn` whenever aircraft or loadings change. Returns a function that stops listening. */
export function onAircraftChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---- Aircraft ----

export async function listAircraft(): Promise<AircraftProfile[]> {
  return (await load()).aircraft.sort((a, b) => a.tailNumber.localeCompare(b.tailNumber));
}

export async function getAircraft(id: string): Promise<AircraftProfile | undefined> {
  return (await load()).aircraft.find((a) => a.id === id);
}

/** Saves an aircraft. */
export async function saveAircraft(profile: AircraftProfile): Promise<void> {
  const stamped = { ...profile, updatedAt: new Date().toISOString() };
  await api(`/aircraft/${encodeURIComponent(profile.id)}`, send('PUT', stamped));
  changed();
}

/** Deletes an aircraft and its saved loadings. */
export async function deleteAircraft(id: string): Promise<void> {
  await api(`/aircraft/${encodeURIComponent(id)}`, send('DELETE'));
  changed();
}

// ---- Loadings ----

export async function listLoadings(aircraftId: string): Promise<Loading[]> {
  return (await load()).loadings.filter((l) => l.aircraftId === aircraftId).sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveLoading(loading: Loading): Promise<void> {
  const stamped = { ...loading, updatedAt: new Date().toISOString() };
  await api(`/loadings/${encodeURIComponent(loading.id)}`, send('PUT', stamped));
  changed();
}

export async function deleteLoading(id: string): Promise<void> {
  await api(`/loadings/${encodeURIComponent(id)}`, send('DELETE'));
  changed();
}

// ---- The calculator's unsaved working loading (one per aircraft) ----
// Kept so your numbers are still there when you come back, and so the
// briefing can use them without you having to save a named loading.
// Typing changes it on every key, so it's sent at most every half second.

const pendingWorking = new Map<string, Loading>();
const workingTimers = new Map<string, ReturnType<typeof setTimeout>>();

export async function getWorkingLoading(aircraftId: string): Promise<Loading | undefined> {
  return pendingWorking.get(aircraftId) ?? (await load()).working[aircraftId];
}

export async function saveWorkingLoading(loading: Loading): Promise<void> {
  const id = loading.aircraftId;
  pendingWorking.set(id, loading);
  listeners.forEach((fn) => fn()); // other screens see it straight away
  clearTimeout(workingTimers.get(id));
  workingTimers.set(id, setTimeout(() => void flushWorking(id), 500));
}

async function flushWorking(id: string) {
  const l = pendingWorking.get(id);
  if (!l) return;
  try {
    await api(`/working/${encodeURIComponent(id)}`, send('PUT', l));
    if (pendingWorking.get(id) === l) pendingWorking.delete(id);
    cache = null;
  } catch {
    // Kept in pendingWorking; the next change tries again.
  }
}

// ---- Backup ----

/**
 * Everything you own, as a JSON string ready to download: aircraft, loadings,
 * checklist, settings, saved briefings and POH imports waiting to be checked.
 * Import reads the aircraft, loadings and checklist back.
 */
export async function exportAll(): Promise<string> {
  await flushPending(); // so the file has your latest changes
  return JSON.stringify(await api<object>('/desktop/backup'), null, 2);
}

export interface ImportSummary {
  aircraft: number;
  loadings: number;
  /** Read back from the database after saving: each aircraft's empty weight and moment as stored. */
  check: { tailNumber: string; emptyWeight: number; emptyMoment: number; matches: boolean }[];
}

/** Reads a backup file's text and checks it looks right. Throws a plain-English error if not. */
export function parseBackup(text: string): Saved {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('That file isn’t valid JSON. Pick a file made by Export.');
  }
  const obj = raw as Partial<Saved> & { app?: string };
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.aircraft)) {
    throw new Error('That file doesn’t look like a Runup backup (no aircraft list).');
  }
  if ((obj.schemaVersion ?? 1) > SCHEMA_VERSION) {
    throw new Error('That backup was made by a newer version of Runup. Update the app first.');
  }
  for (const a of obj.aircraft) {
    if (!a || typeof a.tailNumber !== 'string' || typeof a.emptyWeight !== 'number' || !Array.isArray(a.envelopeNormal)) {
      throw new Error('One of the aircraft in that file is missing required fields.');
    }
  }
  return upgrade(obj);
}

/**
 * Loads a backup.
 *  - 'merge':   adds new aircraft; replaces any with the same tail number.
 *  - 'replace': wipes everything first.
 * Afterwards it reads the aircraft back from the database and compares empty
 * weight and moment with the file, so you can see nothing was lost.
 */
export async function importAll(text: string, mode: 'merge' | 'replace'): Promise<ImportSummary> {
  const parsed = parseBackup(text);
  // Older backups can hold aircraft someone else shared (ids starting "sh:"): never imported.
  const incoming = { ...parsed, aircraft: parsed.aircraft.filter((a) => !a.id.startsWith('sh:')) };
  const data: Saved = mode === 'replace' ? upgrade({}) : structuredClone(await load());

  // Incoming aircraft id → id it will have here (matters when merging onto an existing tail number).
  const idMap = new Map<string, string>();
  for (const a of incoming.aircraft) {
    const existing = data.aircraft.find((x) => x.tailNumber.toUpperCase() === a.tailNumber.toUpperCase());
    const id = existing?.id ?? a.id ?? newId();
    idMap.set(a.id, id);
    const profile = { ...a, id };
    if (existing) data.aircraft[data.aircraft.indexOf(existing)] = profile;
    else data.aircraft.push(profile);
  }
  let loadings = 0;
  for (const l of incoming.loadings) {
    const aircraftId = idMap.get(l.aircraftId);
    if (!aircraftId) continue; // loading for an aircraft not in the file
    const i = data.loadings.findIndex((x) => x.id === l.id);
    const loading = { ...l, aircraftId };
    if (i >= 0) data.loadings[i] = loading;
    else data.loadings.push(loading);
    loadings++;
  }
  for (const [oldId, w] of Object.entries(incoming.working)) {
    const aircraftId = idMap.get(oldId);
    if (aircraftId && !data.working[aircraftId]) data.working[aircraftId] = { ...w, aircraftId };
  }
  await api('/store', send('PUT', data));
  changed();

  // Backups made since v5 also carry your checklist items and settings.
  const cl = (JSON.parse(text) as { checklist?: Partial<ChecklistData> }).checklist;
  if (cl && Array.isArray(cl.items)) {
    const now = await getChecklist();
    await saveChecklist({ ...now, items: cl.items, settings: cl.settings ?? now.settings });
  }

  // Read back and compare.
  const saved = await load();
  const check = incoming.aircraft.map((a) => {
    const s = saved.aircraft.find((x) => x.id === idMap.get(a.id));
    return {
      tailNumber: a.tailNumber,
      emptyWeight: s?.emptyWeight ?? NaN,
      emptyMoment: s?.emptyMoment ?? NaN,
      matches: !!s && s.emptyWeight === a.emptyWeight && s.emptyMoment === a.emptyMoment,
    };
  });
  return { aircraft: incoming.aircraft.length, loadings, check };
}

// ---- Update files: add data to an existing aircraft without replacing it ----
//
// A file like N101RU-poh-update.json says "for tail N101RU, set these fields".
// It can never change the aircraft's id, tail number, or empty weight and
// moment: those come from the aircraft's own W&B record.

/** Fields an update file is never allowed to change. */
export const PROTECTED_FIELDS = ['id', 'tailNumber', 'emptyWeight', 'emptyMoment', 'updatedAt'] as const;

export interface AircraftUpdate {
  tailNumber: string;
  /** The fields to set. */
  set: Partial<AircraftProfile>;
  /** Old station id → new station id, so saved loadings carry over (weights at the same id are added). */
  stationMap?: Record<string, string>;
}

export interface UpdateFile {
  app: 'runup';
  kind: 'update';
  updates: AircraftUpdate[];
}

export function isUpdateFile(text: string): boolean {
  try {
    return (JSON.parse(text) as { kind?: string }).kind === 'update';
  } catch {
    return false;
  }
}

export interface UpdatePreview {
  tailNumber: string;
  fields: string[]; // fields that will be set
  ignored: string[]; // protected fields found in the file and skipped
  loadings: number; // saved loadings that will be carried over
}

/** Checks an update file against the aircraft you have. Throws a plain-English error if it can't apply. */
export async function previewUpdate(text: string): Promise<UpdatePreview[]> {
  let raw: Partial<UpdateFile>;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('That file isn’t valid JSON.');
  }
  if (raw.kind !== 'update' || !Array.isArray(raw.updates)) throw new Error('That isn’t a Runup update file.');
  const data = await load();
  return raw.updates.map((u) => {
    const a = data.aircraft.find((x) => x.tailNumber.toUpperCase() === String(u.tailNumber).toUpperCase());
    if (!a) throw new Error(`${u.tailNumber} isn’t in the app yet. Import or add it first; this file only adds to an existing aircraft.`);
    const keys = Object.keys(u.set ?? {});
    return {
      tailNumber: a.tailNumber,
      fields: keys.filter((k) => !(PROTECTED_FIELDS as readonly string[]).includes(k)),
      ignored: keys.filter((k) => (PROTECTED_FIELDS as readonly string[]).includes(k)),
      loadings: data.loadings.filter((l) => l.aircraftId === a.id).length,
    };
  });
}

/** Moves a loading's weights onto the new station ids. */
function remap(l: Loading, after: AircraftProfile, stationMap: Record<string, string> | undefined): Loading {
  const stationIds = new Set(after.stations.map((s) => s.id));
  const tankIds = new Set(after.fuelTanks.map((t) => t.id));
  const weights: Record<string, number> = {};
  for (const [k, v] of Object.entries(l.stationWeights)) {
    const to = stationMap?.[k] ?? k;
    if (stationIds.has(to)) weights[to] = (weights[to] ?? 0) + v;
  }
  const fuel = Object.fromEntries(Object.entries(l.fuelGal).filter(([k]) => tankIds.has(k)));
  return { ...l, stationWeights: weights, fuelGal: fuel };
}

export async function applyUpdate(text: string): Promise<UpdatePreview[]> {
  const preview = await previewUpdate(text); // throws before changing anything
  const file = JSON.parse(text) as UpdateFile;
  const data = structuredClone(await load());
  for (const u of file.updates) {
    const i = data.aircraft.findIndex((x) => x.tailNumber.toUpperCase() === u.tailNumber.toUpperCase());
    const before = data.aircraft[i];
    const set: Record<string, unknown> = { ...u.set };
    for (const k of PROTECTED_FIELDS) delete set[k];
    const after = upgrade({ aircraft: [{ ...before, ...set, updatedAt: new Date().toISOString() } as AircraftProfile] }).aircraft[0];
    data.aircraft[i] = after;
    // Carry saved loadings, and the W&B tab's loading, over to the new stations.
    data.loadings = data.loadings.map((l) => (l.aircraftId === before.id ? remap(l, after, u.stationMap) : l));
    const w = pendingWorking.get(before.id) ?? data.working[before.id];
    if (w) {
      data.working[before.id] = remap(w, after, u.stationMap);
      pendingWorking.delete(before.id);
    }
  }
  await api('/store', send('PUT', data));
  changed();
  return preview;
}

// ---- PAVE and IMSAFE checklists ----

const checklistListeners = new Set<() => void>();

/** Call `fn` whenever the checklist (items, settings or answers) changes. */
export function onChecklistChange(fn: () => void): () => void {
  checklistListeners.add(fn);
  return () => checklistListeners.delete(fn);
}

// Notes are typed a key at a time, so changes are sent at most every half second.
let pendingChecklist: ChecklistData | null = null;
let checklistTimer: ReturnType<typeof setTimeout> | undefined;

export async function getChecklist(): Promise<ChecklistData> {
  return pendingChecklist ?? upgradeChecklist(await api<Partial<ChecklistData> | null>('/checklist'));
}

export async function saveChecklist(data: ChecklistData): Promise<void> {
  pendingChecklist = upgradeChecklist(data);
  checklistListeners.forEach((fn) => fn());
  clearTimeout(checklistTimer);
  await new Promise<void>((resolve) => {
    checklistTimer = setTimeout(() => void flushChecklist().finally(resolve), 500);
  });
}

async function flushChecklist() {
  const c = pendingChecklist;
  if (!c) return;
  try {
    await api('/checklist', send('PUT', { schemaVersion: 1, ...c }));
    if (pendingChecklist === c) pendingChecklist = null;
  } catch {
    // Kept; the next change tries again.
  }
}

/** Sends anything still waiting (before the page closes, and in tests). */
export async function flushPending(): Promise<void> {
  clearTimeout(checklistTimer);
  await flushChecklist();
  for (const [id, t] of workingTimers) {
    clearTimeout(t);
    await flushWorking(id);
  }
}

// ---- Saved briefings ----

export async function listBriefings(): Promise<BriefingListItem[]> {
  return api<BriefingListItem[]>('/briefings');
}

export async function saveBriefing(snapshot: object): Promise<string> {
  const r = await api<{ id: string }>('/briefings', send('POST', snapshot));
  briefingListeners.forEach((fn) => fn());
  return r.id;
}

export async function getBriefing<T>(id: string): Promise<T> {
  return api<T>(`/briefings/${encodeURIComponent(id)}`);
}

export async function setBriefingDecision(id: string, decision: string): Promise<void> {
  await api(`/briefings/${encodeURIComponent(id)}`, send('PATCH', { decision }));
  briefingListeners.forEach((fn) => fn());
}

export async function deleteBriefing(id: string): Promise<void> {
  await api(`/briefings/${encodeURIComponent(id)}`, send('DELETE'));
  briefingListeners.forEach((fn) => fn());
}

const briefingListeners = new Set<() => void>();
export function onBriefingsChange(fn: () => void): () => void {
  briefingListeners.add(fn);
  return () => briefingListeners.delete(fn);
}
