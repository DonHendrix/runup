// Keeps Runup's copy of the FAA's NOTAMs up to date. Run by the relay's timer in
// wrangler.toml ([triggers] crons), or by the desktop app with your own FAA keys.
//
// Each run does ONE of these, whichever is due:
//   - The daily download: the FAA's file of every active NOTAM ("initial load").
//     Once a day; the FAA allows one a day. It is written as a new copy, and
//     briefings switch to it only when it has been read completely.
//   - An update: "what changed since last time" (new, changed, cancelled NOTAMs).
//     Never more often than every 3 minutes, the FAA's limit, whatever the timer says.
//
// Nothing here is per user, so more users never means more FAA requests.
import { aixmMessages, maybeGunzip, parseAixmMessage, type MirrorRow } from './aixm';
import type { D1Like, D1Stmt } from './db';
import { shapeBox } from './notamShapes';
import {
  faaGet, HOSTS, NmsError, parseNotams, readState, STALE_MS, whichEnv,
  type Fetcher, type NmsEnv, type NotamEnv, type SyncState,
} from './notams';

const HOUR = 60 * 60_000;
export const MIN_UPDATE_GAP_MS = 3 * 60_000 - 10_000; // the FAA allows one update every 3 minutes (10 s slack for timer jitter)
const FULL_EVERY_MS = 24 * HOUR;
const FULL_MIN_GAP_MS = 24 * HOUR; // between daily downloads: the FAA allows one bulk pull per 24 hours
const FULL_RETRY_MS = 3 * HOUR; // after a failed one, only when there's no working copy to keep updating
const FULL_RETRY_TEST_MS = 10 * 60_000; // the FAA test environment allows more requests
const UPDATE_WINDOW_MS = 23.5 * HOUR; // the FAA's "what changed" looks back at most 24 hours
const LOCK_MS = 14 * 60_000;
/** Bump when the copy stores something new; the test environment then downloads a fresh copy right away. */
export const COPY_FORMAT = 2; // 1 = NOTAM positions for route checks; 2 = places given from a navaid
const MAX_JSON = 1_000_000; // characters per statement
const ROWS_PER_BATCH = 2000;

/** The FAA's time format: 2026-10-20T18:05:00Z */
const faaTime = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Many rows per statement, passed as one JSON value, so a full download of ~50,000
 * NOTAMs is about a hundred database statements instead of thousands (D1 limits how
 * many one run may make). Each JSON value stays under D1's 2 MB size limit.
 */
function insertRows(db: D1Like, which: NmsEnv, gen: number, rows: MirrorRow[]): D1Stmt[] {
  const stmts: D1Stmt[] = [];
  let chunk: string[] = [];
  let size = 0;
  const done = () => {
    if (chunk.length) {
      stmts.push(db.prepare(`INSERT OR REPLACE INTO notams (env, gen, id, location, icao_location, ends_at, data, shape, min_lat, max_lat, min_lon, max_lon, navaid, nav_ref)
        SELECT ?, ?, json_extract(value, '$.id'), json_extract(value, '$.l'), json_extract(value, '$.i'), json_extract(value, '$.e'), json_extract(value, '$.d'),
          json_extract(value, '$.s'), json_extract(value, '$.b[0]'), json_extract(value, '$.b[1]'), json_extract(value, '$.b[2]'), json_extract(value, '$.b[3]'),
          json_extract(value, '$.n'), json_extract(value, '$.f')
        FROM json_each(?)`).bind(which, gen, `[${chunk.join(',')}]`));
    }
    chunk = [];
    size = 0;
  };
  for (const r of rows) {
    const box = r.shape ? shapeBox(r.shape) : null;
    const one = JSON.stringify({
      id: r.id, l: r.location, i: r.icaoLocation, e: r.endsAt, d: JSON.stringify(r.notam),
      s: r.shape ? JSON.stringify(r.shape) : null, b: box ? [box.minLat, box.maxLat, box.minLon, box.maxLon] : null,
      n: r.nav?.id ?? null, f: r.nav ? JSON.stringify(r.nav) : null,
    });
    if (size + one.length > MAX_JSON) done();
    chunk.push(one);
    size += one.length + 1;
  }
  done();
  return stmts;
}

/** Deletes in pieces, so one huge delete never runs into D1's time limit. */
async function deleteWhere(db: D1Like, where: string, args: unknown[]) {
  for (let i = 0; i < 1000; i++) {
    if (!(await db.prepare(`SELECT 1 AS x FROM notams WHERE ${where} LIMIT 1`).bind(...args).first())) return;
    await db.prepare(`DELETE FROM notams WHERE rowid IN (SELECT rowid FROM notams WHERE ${where} LIMIT 5000)`).bind(...args).run();
  }
}

const setState = (db: D1Like, which: NmsEnv, fields: Partial<SyncState>) => {
  const keys = Object.keys(fields);
  return db.prepare(`UPDATE notam_sync SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE env = ?`)
    .bind(...keys.map((k) => fields[k as keyof SyncState] ?? null), which).run();
};

// ---- The daily download ----

/** The FAA answers with a short-lived link to the file; this follows it. */
async function dailyFile(env: NotamEnv, path: string, fetcher: Fetcher, now: number): Promise<ReadableStream<Uint8Array>> {
  const r = await faaGet(env, `${path}?allowRedirect=false`, fetcher, now, { nmsResponseFormat: 'AIXM' });
  let file = r;
  if ((r.headers.get('Content-Type') ?? '').includes('json')) {
    const url = ((await r.json()) as { data?: { url?: string } }).data?.url;
    if (!url) throw new NmsError('the FAA sent no link to the daily file');
    if (/^https:\/\//.test(url)) {
      const f = await fetcher(url).catch(() => null);
      if (!f?.ok) throw new NmsError(`couldn’t download the daily file (${f?.status ?? 'no answer'})`);
      file = f;
    } else {
      // A link on the FAA's own server, like /v1/content/abc.
      const rel = url.startsWith('/') ? url : `/${url}`;
      file = await faaGet(env, `/nmsapi${rel}`, fetcher, now).catch((e: unknown) => {
        if (e instanceof NmsError && e.status === 404) return faaGet(env, rel, fetcher, now);
        throw e;
      });
    }
  }
  if (!file.body) throw new NmsError('the daily file was empty');
  return file.body;
}

async function fullDownload(env: NotamEnv & { DB: D1Like }, which: NmsEnv, state: SyncState, fetcher: Fetcher, now: number): Promise<string> {
  const db = env.DB;
  const gen = state.gen + 1;
  await setState(db, which, { full_tried_at: now });
  await deleteWhere(db, 'env = ? AND gen = ?', [which, gen]); // leftovers of a download that didn't finish

  let made: string | null = null;
  let count = 0;
  let pending: MirrorRow[] = [];
  const flush = async () => {
    if (pending.length) await db.batch(insertRows(db, which, gen, pending));
    count += pending.length;
    pending = [];
  };
  const read = async (path: string) => {
    for await (const xml of aixmMessages(await maybeGunzip(await dailyFile(env, path, fetcher, now)), (t) => { if (t && (!made || t < made)) made = t; })) {
      const row = parseAixmMessage(xml);
      if (!row || row.cancelled || (row.endsAt !== null && row.endsAt <= now)) continue;
      pending.push(row);
      if (pending.length >= ROWS_PER_BATCH) await flush();
    }
    await flush();
  };

  // One file with everything; if the FAA doesn't offer that, the domestic and FDC files.
  try {
    await read('/nmsapi/v1/notams/il');
  } catch (e) {
    if (!(e instanceof NmsError && e.status === 404)) throw e;
    for (const kind of ['DOMESTIC', 'FDC']) await read(`/nmsapi/v1/notams/il/${kind}`);
  }
  if (!count) throw new NmsError('the daily file had no NOTAMs in it');

  // The file says when the FAA made it; updates carry on from there.
  const madeMs = Math.min(Date.parse(made ?? '') || now, now);
  const tooOld = madeMs < now - UPDATE_WINDOW_MS;
  await setState(db, which, {
    gen,
    format: COPY_FORMAT,
    full_at: now,
    fresh_at: madeMs,
    delta_from: faaTime(Math.max(madeMs - 60_000, now - UPDATE_WINDOW_MS)),
    count,
    last_error: null,
    last_error_at: null,
    note: tooOld ? `The FAA’s daily file was made ${made}; changes between then and ${faaTime(now - UPDATE_WINDOW_MS)} may be missing.` : null,
  });
  await deleteWhere(db, 'env = ? AND gen <> ?', [which, gen]); // the old copy
  return `daily download: ${count} NOTAMs (file made ${made ?? 'unknown'})`;
}

// ---- An update ----

async function update(env: NotamEnv & { DB: D1Like }, which: NmsEnv, state: SyncState, fetcher: Fetcher, now: number): Promise<string> {
  const db = env.DB;
  await setState(db, which, { delta_at: now });
  const r = await faaGet(env, `/nmsapi/v1/notams?lastUpdatedDate=${encodeURIComponent(state.delta_from!)}`, fetcher, now, { nmsResponseFormat: 'GEOJSON' });
  const body = (await r.json()) as { data?: { geojson?: unknown } };
  const rows = parseNotams(body.data?.geojson, now);
  const keep = rows.filter((x) => !x.cancelled);
  const gone = rows.filter((x) => x.cancelled).map((x) => x.id);

  const stmts = insertRows(db, which, state.gen, keep);
  if (gone.length) {
    stmts.push(db.prepare('DELETE FROM notams WHERE env = ? AND gen = ? AND id IN (SELECT value FROM json_each(?))').bind(which, state.gen, JSON.stringify(gone)));
  }
  stmts.push(db.prepare('DELETE FROM notams WHERE env = ? AND gen = ? AND ends_at IS NOT NULL AND ends_at <= ?').bind(which, state.gen, now));
  await db.batch(stmts);

  await setState(db, which, { fresh_at: now, delta_from: faaTime(now - 60_000), last_error: null, last_error_at: null });
  return `update: ${keep.length} new or changed, ${gone.length} removed`;
}

// ---- What the timer calls ----

export async function syncNotams(env: NotamEnv, fetcher: Fetcher = (u, i) => fetch(u, i), now = Date.now()): Promise<string> {
  if (!env.FAA_NMS_CLIENT_ID || !env.FAA_NMS_CLIENT_SECRET || !env.DB) return 'NOTAMs not connected';
  const db = env.DB;
  const which = whichEnv(env);
  await db.prepare('INSERT OR IGNORE INTO notam_sync (env) VALUES (?)').bind(which).run();

  // Only one run at a time.
  const state = await db.prepare('UPDATE notam_sync SET busy_until = ? WHERE env = ? AND (busy_until IS NULL OR busy_until < ?) RETURNING *')
    .bind(now + LOCK_MS, which, now).first<SyncState>();
  if (!state) return 'skipped: another run is busy';

  const e2 = { ...env, DB: db };
  try {
    const canUpdate = state.gen > 0 && !!state.delta_from && now - Date.parse(state.delta_from) < UPDATE_WINDOW_MS;
    const oldFormat = (state.format ?? 0) < COPY_FORMAT;
    const fullDue = !canUpdate || !state.full_at || now - state.full_at >= FULL_EVERY_MS || oldFormat;
    const lastFailed = !!state.full_tried_at && (state.full_at ?? 0) < state.full_tried_at;
    // In production a failed daily download waits the full 24 hours while updates still keep the
    // copy current; it's retried sooner only when there's no copy to update.
    const retryGap = which === 'test' ? FULL_RETRY_TEST_MS : canUpdate ? FULL_MIN_GAP_MS : FULL_RETRY_MS;
    const fullAllowed = !state.full_tried_at || now - state.full_tried_at >= (lastFailed || (oldFormat && which === 'test') ? retryGap : FULL_MIN_GAP_MS);
    if (fullDue && fullAllowed) return await fullDownload(e2, which, state, fetcher, now);
    if (!canUpdate) return 'waiting: the daily download can’t be retried yet';
    if (state.delta_at && now - state.delta_at < MIN_UPDATE_GAP_MS) return 'skipped: less than 3 minutes since the last update';
    return await update(e2, which, state, fetcher, now);
  } catch (e) {
    const message = e instanceof NmsError ? e.message : `something went wrong (${e instanceof Error ? e.message : String(e)})`;
    await setState(db, which, { last_error: message, last_error_at: now }).catch(() => {});
    return `failed: ${message}`;
  } finally {
    await setState(db, which, { busy_until: null }).catch(() => {});
  }
}

// ---- For /api/notams/status: how the copy is doing, in words ----

export async function notamStatus(env: NotamEnv, now = Date.now()) {
  if (!env.FAA_NMS_CLIENT_ID || !env.FAA_NMS_CLIENT_SECRET) return { connected: false };
  const which = whichEnv(env);
  const s = env.DB ? await readState(env.DB, which).catch(() => null) : null;
  const when = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);
  const live = s?.gen ? await env.DB!.prepare('SELECT COUNT(*) AS n FROM notams WHERE env = ? AND gen = ?').bind(which, s.gen).first<{ n: number }>() : null;
  return {
    connected: true,
    environment: which,
    faa: HOSTS[which],
    downloaded: !!s?.gen,
    notamsInCopy: live?.n ?? 0,
    upToDateAsOf: when(s?.fresh_at),
    minutesOld: s?.fresh_at ? Math.round((now - s.fresh_at) / 60_000) : null,
    stale: s?.fresh_at ? now - s.fresh_at > STALE_MS : true,
    lastDailyDownload: when(s?.full_at),
    lastDailyAttempt: when(s?.full_tried_at),
    lastUpdateAttempt: when(s?.delta_at),
    nextUpdateFrom: s?.delta_from ?? null,
    lastError: s?.last_error ?? null,
    lastErrorAt: when(s?.last_error_at),
    note: s?.note ?? null,
  };
}
