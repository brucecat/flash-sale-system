import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { buildApp, type BuildAppOptions } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import { openDb, runSql, txImmediate, type AppDb } from '../src/db.js';
import { hashPassword, hashToken } from '../src/security.js';

export const FIXED_NOW = 1_800_000_000_000;
export const WRITE_HEADERS = { 'x-requested-with': 'flashdrop-web' } as const;

export interface TestApp {
  app: FastifyInstance;
  db: AppDb;
  dir: string;
  clock: { now: number };
  close(): Promise<void>;
}

export async function makeTestApp(
  overrides: Partial<AppConfig> = {},
  options: Omit<BuildAppOptions, 'now'> & { now?: () => number; db?: AppDb } = {},
): Promise<TestApp> {
  const dir = mkdtempSync(join(tmpdir(), 'flashdrop-app-'));
  const clock = { now: FIXED_NOW };
  const db = options.db ?? openDb(join(dir, 'test.db'));
  const app = await buildApp(
    {
      dbPath: join(dir, 'test.db'),
      logLevel: 'silent',
      seedDemo: true,
      sweepIntervalMs: 0,
      host: '127.0.0.1',
      port: 0,
      ...overrides,
    },
    {
      ...options,
      db,
      now: options.now ?? (() => clock.now),
    },
  );
  return {
    app,
    db,
    dir,
    clock,
    async close() {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function cookieFromSetCookie(setCookie: unknown): string {
  const first = Array.isArray(setCookie) ? String(setCookie[0]) : String(setCookie ?? '');
  return first.split(';')[0] ?? '';
}

export async function loginAs(app: FastifyInstance, email: string, password: string): Promise<{ cookie: string; user: { id: number; name: string; email: string; role: string } }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { ...WRITE_HEADERS, 'content-type': 'application/json' },
    payload: { email, password },
  });
  if (response.statusCode !== 200) throw new Error(`login failed: ${response.statusCode} ${response.body}`);
  const body = response.json() as { user: { id: number; name: string; email: string; role: string } };
  return { cookie: cookieFromSetCookie(response.headers['set-cookie']), user: body.user };
}

export interface FixtureUser {
  id: number;
  cookie: string;
  email: string;
}

export interface ConcurrencyFixture {
  activityId: number;
  users: FixtureUser[];
  salePriceCents: number;
}

/** 直接写入压测夹具：仅创建活动、用户与会话，不绕过待测业务规则。 */
export async function insertFixture(
  db: AppDb,
  options: { userCount: number; stock: number; now: number; prefix: string; priceCents?: number; limit?: number },
): Promise<ConcurrencyFixture> {
  const passwordHash = await hashPassword('Fixture@12345');
  const priceCents = options.priceCents ?? 1000;
  const users: FixtureUser[] = [];
  const result = txImmediate(db, () => {
    const productId = runSql(
      db,
      `INSERT INTO products(name, subtitle, description, category, image_file, original_price_cents)
       VALUES (?, ?, ?, ?, ?, ?)`,
      `压测商品-${options.prefix}`,
      '并发夹具',
      '仅用于自动化并发验证',
      '压测',
      'coffee.svg',
      priceCents * 2,
    ).lastInsertRowid;
    const activityId = runSql(
      db,
      `INSERT INTO flash_sales(product_id, sale_price_cents, total_stock, remaining_stock, per_user_limit, starts_at, ends_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      productId,
      priceCents,
      options.stock,
      options.stock,
      options.limit ?? 1,
      options.now - 60_000,
      options.now + 3_600_000,
      options.now - 120_000,
    ).lastInsertRowid;
    for (let index = 0; index < options.userCount; index += 1) {
      const email = `${options.prefix}-${index}@fixture.local`;
      const userId = runSql(
        db,
        'INSERT INTO users(email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
        email,
        `${options.prefix}${index}`,
        passwordHash,
        'CUSTOMER',
        options.now - 60_000,
      ).lastInsertRowid;
      const token = randomBytes(32).toString('base64url');
      runSql(
        db,
        'INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
        hashToken(token),
        userId,
        options.now,
        options.now + 7 * 24 * 3_600_000,
      );
      users.push({ id: userId, cookie: `fs_session=${token}`, email });
    }
    return activityId;
  });
  return { activityId: result, users, salePriceCents: priceCents };
}
