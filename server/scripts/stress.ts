import http from 'node:http';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { buildApp } from '../src/app.js';
import { openDb, runSql, txImmediate, getRow, type AppDb } from '../src/db.js';
import { hashPassword, hashToken } from '../src/security.js';

interface ScenarioUser {
  id: number;
  cookie: string;
}

interface ScenarioFixture {
  activityId: number;
  users: ScenarioUser[];
  priceCents: number;
}

interface HttpResponse {
  status: number;
  body: any;
  headers: http.IncomingHttpHeaders;
  durationMs: number;
}

interface Assertion {
  name: string;
  expected: string | number | boolean;
  actual: string | number | boolean;
  passed: boolean;
}

interface ScenarioReport {
  name: string;
  description: string;
  passed: boolean;
  config: { users: number; stock: number; concurrency: number; activityId: number };
  results: Record<string, number>;
  invariants: { remaining: number; locked: number; paid: number; total: number; identityHolds: boolean; orderRows: number; uniqueUsers: number; uniqueOrderNos: number };
  latencyMs: { p50: number; p90: number; p95: number; p99: number; max: number; average: number };
  throughputRps: number;
  wallMs: number;
  assertions: Assertion[];
  metrics: { inventoryViolations: number; stockRemainingByActivity: Record<string, number>; orderAttempts: Record<string, number>; httpRequestsSample: string[] };
}

const REPORT_PATH = resolve(process.cwd(), 'docs/evidence/stress-report.json');

function readIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) throw new Error(`${name} 必须是整数`);
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} 必须在 ${min}–${max} 之间`);
  return value;
}

function round(value: number, digits: number = 2): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return round(sorted[index]!);
}

function latencySummary(samples: number[]): ScenarioReport['latencyMs'] {
  const sorted = [...samples].sort((a, b) => a - b);
  const average = sorted.length ? sorted.reduce((sum, value) => sum + value, 0) / sorted.length : 0;
  return {
    p50: percentile(sorted, 0.5),
    p90: percentile(sorted, 0.9),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: round(sorted[sorted.length - 1] ?? 0),
    average: round(average),
  };
}

function makeHttpClient(base: string, maxSockets: number): { request: (path: string, options?: RequestOptions) => Promise<HttpResponse>; close: () => void } {
  const agent = new http.Agent({ keepAlive: true, maxSockets, maxFreeSockets: Math.min(32, maxSockets) });
  const url = new URL(base);
  const request = (path: string, options: RequestOptions = {}): Promise<HttpResponse> => {
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
    const headers: Record<string, string | number> = { Accept: 'application/json', ...(options.headers ?? {}) };
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    return new Promise((resolvePromise, reject) => {
      const startedAt = performance.now();
      const req = http.request(
        { hostname: url.hostname, port: url.port, path, method: options.method ?? 'GET', agent, headers },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => { text += chunk; });
          res.on('end', () => {
            let body: any = null;
            if (text) {
              try { body = JSON.parse(text); } catch { body = text; }
            }
            resolvePromise({
              status: res.statusCode ?? 0,
              body,
              headers: res.headers,
              durationMs: performance.now() - startedAt,
            });
          });
        },
      );
      req.setTimeout(30_000, () => req.destroy(new Error('请求超时 30s')));
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  };
  return { request, close: () => agent.destroy() };
}

interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

async function insertFixture(db: AppDb, prefix: string, stock: number, userCount: number, priceCents: number): Promise<ScenarioFixture> {
  const passwordHash = await hashPassword('Stress@12345');
  const now = Date.now();
  const users: ScenarioUser[] = [];
  const activityId = txImmediate(db, () => {
    const productId = runSql(
      db,
      `INSERT INTO products(name, subtitle, description, category, image_file, original_price_cents)
       VALUES (?, '并发压测夹具', '隔离临时库，仅用于真实 HTTP 压测', '压测', 'coffee.svg', ?)`,
      `压测商品-${prefix}`,
      priceCents * 2,
    ).lastInsertRowid;
    const saleId = runSql(
      db,
      `INSERT INTO flash_sales(product_id, sale_price_cents, total_stock, remaining_stock, per_user_limit, starts_at, ends_at, created_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
      productId,
      priceCents,
      stock,
      stock,
      now - 60_000,
      now + 3_600_000,
      now - 120_000,
    ).lastInsertRowid;
    for (let index = 0; index < userCount; index += 1) {
      const userId = runSql(
        db,
        'INSERT INTO users(email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
        `${prefix}-${index}@stress.local`,
        `${prefix}${index}`,
        passwordHash,
        'CUSTOMER',
        now,
      ).lastInsertRowid;
      const token = randomBytes(32).toString('base64url');
      runSql(
        db,
        'INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
        hashToken(token),
        userId,
        now,
        now + 24 * 3_600_000,
      );
      users.push({ id: userId, cookie: `fs_session=${token}` });
    }
    return saleId;
  });
  return { activityId, users, priceCents };
}

function readInvariants(db: AppDb, activityId: number): ScenarioReport['invariants'] {
  const sale = getRow<{ remaining_stock: number; total_stock: number }>(db, 'SELECT remaining_stock, total_stock FROM flash_sales WHERE id = ?', activityId)!;
  const locked = getRow<{ units: number }>(db, `SELECT COALESCE(SUM(quantity), 0) AS units FROM orders WHERE flash_sale_id = ? AND status = 'PENDING_PAYMENT'`, activityId)!;
  const paid = getRow<{ units: number }>(db, `SELECT COALESCE(SUM(quantity), 0) AS units FROM orders WHERE flash_sale_id = ? AND status = 'PAID'`, activityId)!;
  const rows = getRow<{ orders: number; users: number; orderNos: number }>(
    db,
    'SELECT COUNT(*) AS orders, COUNT(DISTINCT user_id) AS users, COUNT(DISTINCT order_no) AS orderNos FROM orders WHERE flash_sale_id = ?',
    activityId,
  )!;
  const remaining = Number(sale.remaining_stock);
  const lockedUnits = Number(locked.units);
  const paidUnits = Number(paid.units);
  const total = Number(sale.total_stock);
  return {
    remaining,
    locked: lockedUnits,
    paid: paidUnits,
    total,
    identityHolds: remaining + lockedUnits + paidUnits === total,
    orderRows: Number(rows.orders),
    uniqueUsers: Number(rows.users),
    uniqueOrderNos: Number(rows.orderNos),
  };
}

function parseMetrics(text: string, activityId: number): ScenarioReport['metrics'] {
  const stockRemainingByActivity: Record<string, number> = {};
  const orderAttempts: Record<string, number> = {};
  const httpRequestsSample: string[] = [];
  let inventoryViolations = 0;
  for (const line of text.split(/\r?\n/)) {
    const violation = /^flashdrop_inventory_invariant_violations\s+([\d.]+)/.exec(line);
    if (violation) inventoryViolations = Number(violation[1]);
    const stock = /^flashdrop_activity_stock_remaining\{activity_id="(\d+)"\}\s+([\d.]+)/.exec(line);
    if (stock) stockRemainingByActivity[stock[1]!] = Number(stock[2]);
    const attempt = /^flashdrop_order_attempts_total\{result="([^"]+)"\}\s+([\d.]+)/.exec(line);
    if (attempt) orderAttempts[attempt[1]!] = Number(attempt[2]);
    if (httpRequestsSample.length < 4 && /^flashdrop_http_requests_total\{/.test(line)) httpRequestsSample.push(line);
  }
  const result = { inventoryViolations, stockRemainingByActivity, orderAttempts, httpRequestsSample };
  if (!text.includes(`flashdrop_activity_stock_remaining{activity_id="${activityId}"}`)) {
    result.stockRemainingByActivity[String(activityId)] = -1;
  }
  return result;
}

async function runScenario(
  name: 'flash' | 'idempotency' | 'conflict',
  options: { users: number; stock: number; concurrency: number },
): Promise<ScenarioReport> {
  const dir = mkdtempSync(join(os.tmpdir(), `flashdrop-stress-${name}-`));
  const dbPath = join(dir, 'stress.db');
  const db = openDb(dbPath);
  const app = await buildApp(
    {
      dbPath,
      host: '127.0.0.1',
      port: 0,
      logLevel: 'silent',
      seedDemo: false,
      sweepIntervalMs: 0,
      orderRateMax: 0,
      authRateMax: 0,
      orderTtlSeconds: 900,
      cookieSecure: false,
    },
    { db, now: Date.now },
  );
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const client = makeHttpClient(base, options.concurrency);
  try {
    const userCount = name === 'flash' ? options.users : 1;
    const stock = name === 'flash' ? options.stock : 10;
    const fixture = await insertFixture(db, name, stock, userCount, 1000);
    const assertions: Assertion[] = [];
    const results: Record<string, number> = {};
    const startedAt = performance.now();
    let responses: HttpResponse[] = [];

    if (name === 'flash') {
      responses = await Promise.all(
        fixture.users.map((user, index) =>
          client.request(`/api/activities/${fixture.activityId}/orders`, {
            method: 'POST',
            headers: { 'X-Requested-With': 'flashdrop-web', Cookie: user.cookie, 'Idempotency-Key': `flood-${index}` },
            body: { quantity: 1 },
          }),
        ),
      );
      const created = responses.filter((item) => item.status === 201).length;
      const soldOut = responses.filter((item) => item.status === 409 && item.body?.error?.code === 'SOLD_OUT').length;
      const unexpected = responses.length - created - soldOut;
      results.created = created;
      results.soldOut = soldOut;
      results.unexpected = unexpected;
      assertions.push(
        { name: '成功订单数等于库存', expected: stock, actual: created, passed: created === stock },
        { name: '售罄响应数等于请求数减库存', expected: options.users - stock, actual: soldOut, passed: soldOut === options.users - stock },
        { name: '非预期响应为零', expected: 0, actual: unexpected, passed: unexpected === 0 },
      );
    } else if (name === 'idempotency') {
      responses = await Promise.all(
        Array.from({ length: 24 }, () =>
          client.request(`/api/activities/${fixture.activityId}/orders`, {
            method: 'POST',
            headers: { 'X-Requested-With': 'flashdrop-web', Cookie: fixture.users[0]!.cookie, 'Idempotency-Key': 'same-intent-key' },
            body: { quantity: 1 },
          }),
        ),
      );
      const created = responses.filter((item) => item.status === 201).length;
      const replayed = responses.filter((item) => item.status === 200 && item.body?.replayed === true).length;
      const unexpected = responses.length - created - replayed;
      results.created = created;
      results.replayed = replayed;
      results.unexpected = unexpected;
      const orderIds = new Set(responses.map((item) => item.body?.order?.id).filter(Boolean));
      results.uniqueOrderIds = orderIds.size;
      assertions.push(
        { name: '同键并发只创建一单', expected: 1, actual: created, passed: created === 1 },
        { name: '其余请求全部幂等重放', expected: 23, actual: replayed, passed: replayed === 23 && unexpected === 0 },
        { name: '响应指向同一订单', expected: 1, actual: orderIds.size, passed: orderIds.size === 1 },
      );
    } else {
      responses = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          client.request(`/api/activities/${fixture.activityId}/orders`, {
            method: 'POST',
            headers: { 'X-Requested-With': 'flashdrop-web', Cookie: fixture.users[0]!.cookie, 'Idempotency-Key': `different-${index}` },
            body: { quantity: 1 },
          }),
        ),
      );
      const created = responses.filter((item) => item.status === 201).length;
      const already = responses.filter((item) => item.status === 409 && item.body?.error?.code === 'ALREADY_PURCHASED').length;
      const unexpected = responses.length - created - already;
      results.created = created;
      results.alreadyPurchased = already;
      results.unexpected = unexpected;
      assertions.push(
        { name: '同用户不同键只成功一单', expected: 1, actual: created, passed: created === 1 },
        { name: '其余请求返回已购买', expected: 19, actual: already, passed: already === 19 && unexpected === 0 },
      );
    }
    const wallMs = performance.now() - startedAt;
    const invariants = readInvariants(db, fixture.activityId);
    const expectedRemaining = name === 'flash' ? 0 : 9;
    assertions.push(
      { name: '库存恒等式成立', expected: true, actual: invariants.identityHolds, passed: invariants.identityHolds },
      { name: '剩余库存与只扣一次一致', expected: expectedRemaining, actual: invariants.remaining, passed: invariants.remaining === expectedRemaining && invariants.remaining >= 0 },
      { name: '订单行数符合预期', expected: name === 'flash' ? stock : 1, actual: invariants.orderRows, passed: invariants.orderRows === (name === 'flash' ? stock : 1) },
      { name: '订单号全部唯一', expected: invariants.orderRows, actual: invariants.uniqueOrderNos, passed: invariants.uniqueOrderNos === invariants.orderRows },
    );

    const metricResponse = await client.request('/metrics');
    const metrics = parseMetrics(String(metricResponse.body ?? ''), fixture.activityId);
    assertions.push({ name: '指标报告库存恒等差异为零', expected: 0, actual: metrics.inventoryViolations, passed: metrics.inventoryViolations === 0 });
    const latencyMs = latencySummary(responses.map((item) => item.durationMs));
    const passed = assertions.every((item) => item.passed);
    return {
      name,
      description: name === 'flash'
        ? `${options.users} 个不同用户同时抢 ${options.stock} 件，每人限购 1 件`
        : name === 'idempotency'
          ? '同一用户 24 次并发请求复用同一幂等键'
          : '同一用户 20 个并发请求使用不同幂等键',
      passed,
      config: { users: userCount, stock, concurrency: options.concurrency, activityId: fixture.activityId },
      results: { ...results, totalRequests: responses.length },
      invariants,
      latencyMs,
      throughputRps: round(responses.length / (wallMs / 1000), 1),
      wallMs: round(wallMs),
      assertions,
      metrics,
    };
  } finally {
    client.close();
    await app.close();
    try { db.close(); } catch { /* 已关闭 */ }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const users = readIntEnv('STRESS_USERS', 500, 2, 5000);
  const stock = readIntEnv('STRESS_STOCK', 100, 1, users);
  const concurrency = readIntEnv('STRESS_CONCURRENCY', 64, 1, 1024);
  const requested = (process.env.STRESS_SCENARIO ?? 'all').trim().toLowerCase();
  const scenarios: Array<'flash' | 'idempotency' | 'conflict'> =
    requested === 'all' ? ['flash', 'idempotency', 'conflict']
      : requested === 'flash' ? ['flash']
        : requested === 'idempotency' ? ['idempotency']
          : requested === 'conflict' ? ['conflict']
            : [];
  if (scenarios.length === 0) throw new Error('STRESS_SCENARIO 仅支持 flash / idempotency / conflict / all');

  const reports: ScenarioReport[] = [];
  for (const scenario of scenarios) {
    const report = await runScenario(scenario, { users, stock, concurrency });
    reports.push(report);
    const label = scenario === 'flash' ? '并发抢购' : scenario === 'idempotency' ? '幂等重放' : '同用户冲突';
    process.stdout.write(`${report.passed ? 'PASS' : 'FAIL'}  ${label} · ${report.description}\n`);
    process.stdout.write(`      请求 ${report.results.totalRequests}，耗时 ${report.wallMs} ms，吞吐 ${report.throughputRps} req/s，P50 ${report.latencyMs.p50} ms / P95 ${report.latencyMs.p95} ms / P99 ${report.latencyMs.p99} ms\n`);
    process.stdout.write(`      库存：可售 ${report.invariants.remaining} + 锁定 ${report.invariants.locked} + 已支付 ${report.invariants.paid} = 总量 ${report.invariants.total}；订单 ${report.invariants.orderRows} 行\n`);
    for (const assertion of report.assertions.filter((item) => !item.passed)) {
      process.stdout.write(`      FAILED: ${assertion.name} (expected ${assertion.expected}, actual ${assertion.actual})\n`);
    }
  }
  const allPassed = reports.every((report) => report.passed);
  const output = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    command: 'npm run test:stress',
    environment: {
      platform: `${os.platform()} ${os.release()}`,
      architecture: os.arch(),
      cpu: os.cpus()[0]?.model ?? 'unknown',
      logicalCpus: os.cpus().length,
      totalMemoryGiB: round(os.totalmem() / 1024 ** 3, 1),
      node: process.version,
      sqlite: 'node:sqlite (WAL)',
    },
    input: { scenario: requested, users, stock, concurrency },
    allPassed,
    scenarios: reports,
  };
  mkdirSync(resolve(process.cwd(), 'docs/evidence'), { recursive: true });
  writeFileSync(REPORT_PATH, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  process.stdout.write(`${allPassed ? 'STRESS PASS' : 'STRESS FAIL'} — 报告：${REPORT_PATH}\n`);
  if (!allPassed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
