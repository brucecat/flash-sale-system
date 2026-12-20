import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type AppDb = DatabaseSync;
export type SqlParam = string | number | bigint | null | Uint8Array;

export function getRow<T>(db: AppDb, sql: string, ...params: SqlParam[]): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}

export function allRows<T>(db: AppDb, sql: string, ...params: SqlParam[]): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}

export function runSql(
  db: AppDb,
  sql: string,
  ...params: SqlParam[]
): { changes: number; lastInsertRowid: number } {
  const result = db.prepare(sql).run(...params);
  return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
}

/** SQLite 写事务：BEGIN IMMEDIATE 取得写锁，异常时完整回滚。 */
export function txImmediate<T>(db: AppDb, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // 事务可能已被 SQLite 自动回滚。
    }
    throw error;
  }
}

const MIGRATION_V1 = `
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'ADMIN')),
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  subtitle TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  image_file TEXT NOT NULL,
  original_price_cents INTEGER NOT NULL CHECK (original_price_cents > 0)
);

CREATE TABLE flash_sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  sale_price_cents INTEGER NOT NULL CHECK (sale_price_cents > 0),
  total_stock INTEGER NOT NULL CHECK (total_stock > 0),
  remaining_stock INTEGER NOT NULL CHECK (remaining_stock >= 0 AND remaining_stock <= total_stock),
  per_user_limit INTEGER NOT NULL CHECK (per_user_limit BETWEEN 1 AND 20),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (ends_at > starts_at)
);
CREATE INDEX idx_sales_window ON flash_sales(starts_at, ends_at);
CREATE INDEX idx_sales_product ON flash_sales(product_id);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  flash_sale_id INTEGER NOT NULL REFERENCES flash_sales(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
  total_cents INTEGER NOT NULL CHECK (total_cents = quantity * unit_price_cents),
  status TEXT NOT NULL CHECK (status IN ('PENDING_PAYMENT', 'PAID', 'EXPIRED')),
  idempotency_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  paid_at INTEGER,
  expired_at INTEGER,
  UNIQUE (flash_sale_id, user_id),
  UNIQUE (user_id, idempotency_key),
  CHECK ((status = 'PAID' AND paid_at IS NOT NULL) OR (status <> 'PAID' AND paid_at IS NULL)),
  CHECK ((status = 'EXPIRED' AND expired_at IS NOT NULL) OR (status <> 'EXPIRED' AND expired_at IS NULL)),
  CHECK (paid_at IS NULL OR paid_at <= expires_at),
  CHECK (expired_at IS NULL OR expired_at = expires_at)
);
CREATE INDEX idx_orders_user_created ON orders(user_id, created_at DESC);
CREATE INDEX idx_orders_sale_status ON orders(flash_sale_id, status);
CREATE INDEX idx_orders_status_expires ON orders(status, expires_at);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  request_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_audit_created ON audit_logs(created_at DESC);
`;

export function openDb(path: string): AppDb {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);
  const current = getRow<{ version: number }>(db, 'SELECT MAX(version) AS version FROM schema_migrations');
  if (!current?.version) {
    txImmediate(db, () => {
      db.exec(MIGRATION_V1);
      runSql(db, 'INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)', Date.now());
    });
  }
  return db;
}
