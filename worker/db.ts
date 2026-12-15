// The small part of Cloudflare D1 that Runup uses. The desktop app has its own
// version on SQLite (src/desktop/db.ts), and the tests use node:sqlite.

export interface D1Like {
  prepare(sql: string): D1Stmt;
  batch(stmts: D1Stmt[]): Promise<unknown>;
}
export interface D1Stmt {
  bind(...values: unknown[]): D1Stmt;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}

/** An error with the HTTP status to answer with. */
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
