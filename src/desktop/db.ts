// The desktop app's database: a SQLite file on the PC (src-tauri/src/db.rs), with the
// same small D1-style interface the Worker code uses (worker/db.ts D1Like), so the
// Worker's own functions save and load here without changes.
import { invoke } from '@tauri-apps/api/core';
import type { D1Like, D1Stmt } from '../../worker/db';

type Param = string | number | null;

class Stmt implements D1Stmt {
  constructor(readonly sql: string, readonly params: Param[] = []) {}
  bind(...values: unknown[]): D1Stmt {
    return new Stmt(this.sql, values.map(param));
  }
  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    return { results: await invoke<T[]>('db_all', { stmt: this.wire() }) };
  }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    // Like D1: a statement that changes rows and returns some (… RETURNING) runs once.
    const rows = await invoke<T[]>('db_all', { stmt: this.wire() });
    return rows[0] ?? null;
  }
  run(): Promise<unknown> {
    return invoke('db_run', { stmt: this.wire() });
  }
  wire() {
    return { sql: this.sql, params: this.params };
  }
}

function param(v: unknown): Param {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string') return v;
  return String(v);
}

export const localDb: D1Like = {
  prepare: (sql) => new Stmt(sql),
  batch: (stmts) => invoke('db_batch', { stmts: stmts.map((s) => (s as Stmt).wire()) }),
};

// The Worker's migrations (worker/migrations) build the NOTAM and TFR tables, the same as
// the relay's; then the desktop's own (src/desktop/migrations) add your data. Each runs once.
const WORKER = import.meta.glob<string>('../../worker/migrations/*.sql', { query: '?raw', import: 'default', eager: true });
const DESKTOP = import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true });

/** Opens runup.db and brings its tables up to date. Returns where the file is. */
export async function openDatabase(): Promise<string> {
  const path = await invoke<string>('db_open');
  await invoke('db_script', { sql: 'CREATE TABLE IF NOT EXISTS desktop_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)' });
  const done = new Set((await localDb.prepare('SELECT name FROM desktop_migrations').all<{ name: string }>()).results.map((r) => r.name));
  const all = [
    ...Object.entries(WORKER).map(([file, sql]) => ({ name: `worker/${file.split('/').pop()}`, sql })),
    ...Object.entries(DESKTOP).map(([file, sql]) => ({ name: `desktop/${file.split('/').pop()}`, sql })),
  ];
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  for (const m of [...all.filter((m) => m.name.startsWith('worker/')).sort(byName), ...all.filter((m) => m.name.startsWith('desktop/')).sort(byName)]) {
    if (done.has(m.name)) continue;
    await invoke('db_script', { sql: `${m.sql}\n;INSERT INTO desktop_migrations (name, applied_at) VALUES ('${m.name}', '${new Date().toISOString()}');` });
  }
  return path;
}
