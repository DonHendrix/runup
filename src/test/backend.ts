/// <reference types="node" />
// For tests only: an in-memory SQLite database that behaves like D1 (and like the desktop
// app's database), and a way to point the app's fetch at the desktop app's local /api.
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { D1Like, D1Stmt } from '../../worker/db';

const WORKER_MIGRATIONS = new URL('../../worker/migrations/', import.meta.url);
const DESKTOP_MIGRATIONS = new URL('../desktop/migrations/', import.meta.url);

/** The migrations in the same order as the desktop app runs them (src/desktop/db.ts). */
function migrations(desktop: boolean): URL[] {
  const dirs = desktop ? [WORKER_MIGRATIONS, DESKTOP_MIGRATIONS] : [WORKER_MIGRATIONS];
  return dirs.flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => new URL(f, dir)));
}

/** A D1 look-alike over node:sqlite. With desktop: true it also has the desktop app's tables. */
export function fakeD1({ desktop = true } = {}): D1Like & { sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of migrations(desktop)) sqlite.exec(readFileSync(f, 'utf8'));
  const stmt = (sql: string, values: unknown[] = []): D1Stmt & { exec(): void } => {
    const args = () => values.map((v) => (v === undefined ? null : v)) as (string | number | null)[];
    return {
      bind: (...v: unknown[]) => stmt(sql, v),
      all: async <T,>() => ({ results: sqlite.prepare(sql).all(...args()) as T[] }),
      first: async <T,>() => (sqlite.prepare(sql).get(...args()) as T | undefined) ?? null,
      run: async () => sqlite.prepare(sql).run(...args()),
      exec: () => void sqlite.prepare(sql).run(...args()),
    };
  };
  return {
    sqlite,
    prepare: (sql) => stmt(sql),
    // Like D1: all statements succeed together, or none do.
    batch: async (stmts) => {
      sqlite.exec('BEGIN');
      try {
        for (const s of stmts) (s as ReturnType<typeof stmt>).exec();
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
      return [];
    },
  };
}

/** Sends the app's /api requests to the desktop app's local /api, on a fresh database. */
export async function useTestBackend() {
  const DB = fakeD1();
  const { localApi, useDatabase } = await import('../desktop/localApi');
  useDatabase(DB);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://tauri.localhost');
    const { keepalive: _k, credentials: _c, ...rest } = init ?? {};
    return localApi(new Request(url, rest));
  }) as typeof fetch;
  return {
    DB,
    async clear() {
      for (const t of ['aircraft', 'loadings', 'working_loadings', 'checklist', 'briefings', 'poh_imports']) DB.sqlite.exec(`DELETE FROM ${t}`);
      (await import('../lib/aircraftStore')).refresh();
    },
  };
}
