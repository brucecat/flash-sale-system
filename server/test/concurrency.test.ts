import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { FastifyInstance } from 'fastify';
import { insertFixture, makeTestApp, WRITE_HEADERS } from './test-utils.js';
import { getRow, type AppDb } from '../src/db.js';

async function startServer(app: FastifyInstance): Promise<string> {
  return app.listen({ host: '127.0.0.1', port: 0 });
}

const agents = new Map<string, http.Agent>();

function agentFor(base: string): http.Agent {
  let agent = agents.get(base);
  if (!agent) {
    agent = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 16 });
    agents.set(base, agent);
  }
  return agent;
}

function closeAgents(): void {
  for (const agent of agents.values()) agent.destroy();
  agents.clear();
}

interface JsonResponse {
  status: number;
  body: any;
  headers: http.IncomingHttpHeaders;
}

function httpJson(
  base: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<JsonResponse> {
  const target = new URL(path, base);
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method: options.method ?? 'GET',
        agent: agentFor(base),
        headers: {
          ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) }),
          ...options.headers,
        },
      },
      (response) => {
        let data = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          data += chunk;
        });
        response.on('end', () => {
          try {
            resolve({ status: response.statusCode ?? 0, body: data ? JSON.parse(data) : null, headers: response.headers });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

async function placeOrder(
  base: string,
  cookie: string,
  activityId: number,
  key: string,
  quantity: number = 1,
): Promise<{ status: number; body: any }> {
  const response = await httpJson(base, `/api/activities/${activityId}/orders`, {
    method: 'POST',
    headers: { ...WRITE_HEADERS, cookie, 'idempotency-key': key },
    body: { quantity },
  });
  return { status: response.status, body: response.body };
}

async function payOrder(base: string, cookie: string, orderNo: string): Promise<{ status: number; body: any }> {
  const response = await httpJson(base, `/api/orders/${orderNo}/pay`, {
    method: 'POST',
    headers: { ...WRITE_HEADERS, cookie },
    body: {},
  });
  return { status: response.status, body: response.body };
}

function checkIdentity(db: AppDb, activityId: number): { remaining: number; locked: number; paid: number; total: number } {
  const sale = getRow<{ remaining_stock: number; total_stock: number }>(db, 'SELECT remaining_stock, total_stock FROM flash_sales WHERE id = ?', activityId)!;
  const locked = getRow<{ units: number }>(db, `SELECT COALESCE(SUM(quantity), 0) AS units FROM orders WHERE flash_sale_id = ? AND status = 'PENDING_PAYMENT'`, activityId)!;
  const paid = getRow<{ units: number }>(db, `SELECT COALESCE(SUM(quantity), 0) AS units FROM orders WHERE flash_sale_id = ? AND status = 'PAID'`, activityId)!;
  const result = { remaining: Number(sale.remaining_stock), locked: Number(locked.units), paid: Number(paid.units), total: Number(sale.total_stock) };
  assert.equal(result.remaining + result.locked + result.paid, result.total);
  assert.ok(result.remaining >= 0);
  return result;
}

test('真实 HTTP 并发：300 个不同用户抢 60 件，恰好 60 单且库存不超卖', async () => {
  const ctx = await makeTestApp({ seedDemo: false, orderRateMax: 0, authRateMax: 0 });
  try {
    const fixture = await insertFixture(ctx.db, { userCount: 300, stock: 60, now: ctx.clock.now, prefix: 'flood' });
    const base = await startServer(ctx.app);
    const responses = await Promise.all(
      fixture.users.map((user, index) => placeOrder(base, user.cookie, fixture.activityId, `flood-${index}`)),
    );
    const created = responses.filter((item) => item.status === 201);
    const soldOut = responses.filter((item) => item.status === 409 && item.body.error?.code === 'SOLD_OUT');
    const unexpected = responses.filter((item) => item.status !== 201 && !(item.status === 409 && item.body.error?.code === 'SOLD_OUT'));
    assert.equal(created.length, 60);
    assert.equal(soldOut.length, 240);
    assert.equal(unexpected.length, 0);
    assert.ok(created.every((item) => item.body.order.status === 'PENDING_PAYMENT' && item.body.replayed === false));

    const orderRows = ctx.db.prepare('SELECT order_no, user_id FROM orders WHERE flash_sale_id = ?').all(fixture.activityId) as Array<{ order_no: string; user_id: number }>;
    assert.equal(orderRows.length, 60);
    assert.equal(new Set(orderRows.map((row) => row.order_no)).size, 60);
    assert.equal(new Set(orderRows.map((row) => row.user_id)).size, 60);
    const identity = checkIdentity(ctx.db, fixture.activityId);
    assert.deepEqual({ remaining: identity.remaining, locked: identity.locked, paid: identity.paid }, { remaining: 0, locked: 60, paid: 0 });
  } finally {
    closeAgents();
    await ctx.close();
  }
});

test('真实 HTTP 并发：同一用户 25 次同幂等键重试只生成一张订单并只扣一次库存', async () => {
  const ctx = await makeTestApp({ seedDemo: false, orderRateMax: 0, authRateMax: 0 });
  try {
    const fixture = await insertFixture(ctx.db, { userCount: 1, stock: 10, now: ctx.clock.now, prefix: 'idem' });
    const base = await startServer(ctx.app);
    const responses = await Promise.all(
      Array.from({ length: 25 }, () => placeOrder(base, fixture.users[0]!.cookie, fixture.activityId, 'same-intent-key')),
    );
    const first = responses.filter((item) => item.status === 201);
    const replays = responses.filter((item) => item.status === 200 && item.body.replayed === true);
    assert.equal(first.length, 1);
    assert.equal(replays.length, 24);
    const orderNos = new Set(responses.map((item) => item.body.order.orderNo));
    assert.equal(orderNos.size, 1);
    const count = getRow<{ count: number }>(ctx.db, 'SELECT COUNT(*) AS count FROM orders WHERE flash_sale_id = ?', fixture.activityId)!;
    assert.equal(Number(count.count), 1);
    const identity = checkIdentity(ctx.db, fixture.activityId);
    assert.deepEqual({ remaining: identity.remaining, locked: identity.locked }, { remaining: 9, locked: 1 });

    const conflictQty = await placeOrder(base, fixture.users[0]!.cookie, fixture.activityId, 'same-intent-key', 2);
    assert.equal(conflictQty.status, 409);
    assert.equal(conflictQty.body.error.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal(checkIdentity(ctx.db, fixture.activityId).remaining, 9);
  } finally {
    closeAgents();
    await ctx.close();
  }
});

test('真实 HTTP 并发：同一用户 20 个不同幂等键只成功一单，其余 ALREADY_PURCHASED', async () => {
  const ctx = await makeTestApp({ seedDemo: false, orderRateMax: 0, authRateMax: 0 });
  try {
    const fixture = await insertFixture(ctx.db, { userCount: 1, stock: 10, now: ctx.clock.now, prefix: 'oneper' });
    const base = await startServer(ctx.app);
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, index) => placeOrder(base, fixture.users[0]!.cookie, fixture.activityId, `different-key-${index}`)),
    );
    const created = responses.filter((item) => item.status === 201);
    const already = responses.filter((item) => item.status === 409 && item.body.error?.code === 'ALREADY_PURCHASED');
    assert.equal(created.length, 1);
    assert.equal(already.length, 19);
    assert.equal(already.every((item) => typeof item.body.error.details.orderNo === 'string'), true);
    const count = getRow<{ count: number }>(ctx.db, 'SELECT COUNT(*) AS count FROM orders WHERE flash_sale_id = ?', fixture.activityId)!;
    assert.equal(Number(count.count), 1);
    const identity = checkIdentity(ctx.db, fixture.activityId);
    assert.deepEqual({ remaining: identity.remaining, locked: identity.locked }, { remaining: 9, locked: 1 });
  } finally {
    closeAgents();
    await ctx.close();
  }
});

test('到期竞争：15 个支付与 5 个读取并发，全部过期且库存只回补一次，其他用户可购买', async () => {
  const ctx = await makeTestApp({ seedDemo: false, orderTtlSeconds: 1, sweepIntervalMs: 0, orderRateMax: 0, authRateMax: 0 });
  try {
    const fixture = await insertFixture(ctx.db, { userCount: 2, stock: 3, now: ctx.clock.now, prefix: 'race' });
    const base = await startServer(ctx.app);
    const order = await placeOrder(base, fixture.users[0]!.cookie, fixture.activityId, 'race-intent');
    assert.equal(order.status, 201);
    assert.equal(checkIdentity(ctx.db, fixture.activityId).remaining, 2);
    const expiresAt = order.body.order.expiresAt as number;
    assert.equal(expiresAt, ctx.clock.now + 1000);
    ctx.clock.now += 1000;

    const payRequests = Array.from({ length: 15 }, () => payOrder(base, fixture.users[0]!.cookie, order.body.order.orderNo));
    const readRequests = Array.from({ length: 5 }, async () => {
      const response = await httpJson(base, '/api/orders', { headers: { cookie: fixture.users[0]!.cookie } });
      return { status: response.status, body: response.body };
    });
    const [pays, reads] = await Promise.all([Promise.all(payRequests), Promise.all(readRequests)]);
    assert.equal(pays.every((item) => item.status === 409 && item.body.error?.code === 'ORDER_EXPIRED'), true);
    assert.equal(reads.every((item) => item.status === 200), true);
    assert.equal(reads.every((item) => item.body.orders[0]?.status === 'EXPIRED'), true);

    const stored = ctx.db.prepare('SELECT status, paid_at, expired_at, expires_at FROM orders WHERE order_no = ?').get(order.body.order.orderNo) as {
      status: string; paid_at: number | null; expired_at: number; expires_at: number;
    };
    assert.equal(stored.status, 'EXPIRED');
    assert.equal(stored.paid_at, null);
    assert.equal(stored.expired_at, stored.expires_at);
    const identity = checkIdentity(ctx.db, fixture.activityId);
    assert.deepEqual({ remaining: identity.remaining, locked: identity.locked, paid: identity.paid }, { remaining: 3, locked: 0, paid: 0 });

    const other = await placeOrder(base, fixture.users[1]!.cookie, fixture.activityId, 'race-other');
    assert.equal(other.status, 201);
    assert.equal(checkIdentity(ctx.db, fixture.activityId).remaining, 2);
  } finally {
    closeAgents();
    await ctx.close();
  }
});

test('后台扫描器在没有任何 API 请求时自动过期订单并回补库存', async () => {
  const ctx = await makeTestApp({ seedDemo: false, orderTtlSeconds: 1, sweepIntervalMs: 25, orderRateMax: 0, authRateMax: 0 });
  try {
    const fixture = await insertFixture(ctx.db, { userCount: 1, stock: 3, now: ctx.clock.now, prefix: 'sweep' });
    const base = await startServer(ctx.app);
    const order = await placeOrder(base, fixture.users[0]!.cookie, fixture.activityId, 'sweep-intent');
    assert.equal(order.status, 201);
    ctx.clock.now += 1000;

    const deadline = Date.now() + 2000;
    let status = '';
    while (Date.now() < deadline) {
      const row = ctx.db.prepare('SELECT status FROM orders WHERE order_no = ?').get(order.body.order.orderNo) as { status: string };
      status = row.status;
      if (status === 'EXPIRED') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(status, 'EXPIRED');
    const identity = checkIdentity(ctx.db, fixture.activityId);
    assert.deepEqual({ remaining: identity.remaining, locked: identity.locked, paid: identity.paid }, { remaining: 3, locked: 0, paid: 0 });
  } finally {
    closeAgents();
    await ctx.close();
  }
});
