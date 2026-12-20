import test from 'node:test';
import assert from 'node:assert/strict';
import { cookieFromSetCookie, FIXED_NOW, loginAs, makeTestApp, WRITE_HEADERS } from './test-utils.js';

const JSON_HEADERS = { ...WRITE_HEADERS, 'content-type': 'application/json' } as const;

test('健康检查、请求标识、trace 透传与安全响应头', async () => {
  const ctx = await makeTestApp();
  try {
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    const health = await ctx.app.inject({
      method: 'GET',
      url: '/api/health',
      headers: {
        'x-request-id': 'req-health-0001',
        traceparent: `00-${traceId}-00f067aa0ba902b7-01`,
      },
    });
    assert.equal(health.statusCode, 200);
    const body = health.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.db, 'ok');
    assert.equal(body.time, FIXED_NOW);
    assert.equal(health.headers['x-request-id'], 'req-health-0001');
    assert.equal(health.headers['x-trace-id'], traceId);
    assert.equal(health.headers['x-server-time'], String(FIXED_NOW));
    assert.equal(health.headers['cache-control'], 'no-store');
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    assert.equal(health.headers['x-frame-options'], 'DENY');
    assert.equal(health.headers['referrer-policy'], 'no-referrer');
    assert.match(String(health.headers['content-security-policy']), /default-src 'self'/);
    assert.equal(health.headers['access-control-allow-origin'], undefined);

    const auto = await ctx.app.inject({ method: 'GET', url: '/api/ready' });
    assert.equal(auto.statusCode, 200);
    assert.equal(auto.json().ready, true);
    assert.match(String(auto.headers['x-trace-id']), /^[0-9a-f]{32}$/);
    assert.match(String(auto.headers['x-request-id']), /^[0-9a-f-]{36}$/);

    const maliciousReqId = await ctx.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-request-id': 'bad id with spaces' } });
    assert.notEqual(maliciousReqId.headers['x-request-id'], 'bad id with spaces');
    assert.match(String(maliciousReqId.headers['x-request-id']), /^[0-9a-f-]{36}$/);
  } finally {
    await ctx.close();
  }
});

test('静态首页与图片白名单阻止路径穿越', async () => {
  const ctx = await makeTestApp();
  try {
    const home = await ctx.app.inject({ method: 'GET', url: '/' });
    assert.equal(home.statusCode, 200);
    assert.match(String(home.headers['content-type']), /text\/html/);
    assert.match(String(home.headers['content-security-policy']), /script-src 'self'/);
    assert.match(String(home.headers['content-security-policy']), /frame-ancestors 'none'/);

    const image = await ctx.app.inject({ method: 'GET', url: '/images/coffee.svg' });
    assert.equal(image.statusCode, 200);
    assert.match(String(image.headers['content-type']), /image\/svg\+xml/);
    assert.equal(image.headers['cache-control'], 'public, max-age=3600');

    for (const url of [
      '/images/..%2F..%2Fpackage.json',
      '/images/not-exist.svg',
      '/images/coffee.svg%00.png',
      '/api/does-not-exist',
    ]) {
      const response = await ctx.app.inject({ method: 'GET', url });
      assert.equal(response.statusCode, 404, url);
      const parsed = response.json() as { error?: { code?: string } };
      assert.equal(parsed.error?.code, 'NOT_FOUND', url);
    }
  } finally {
    await ctx.close();
  }
});

test('注册登录注销：来源头、Cookie 属性、重复邮箱与错误格式', async () => {
  const ctx = await makeTestApp();
  try {
    const missingOrigin = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { 'content-type': 'application/json' },
      payload: { name: '测试用户', email: 'x@example.com', password: 'Password@123' },
    });
    assert.equal(missingOrigin.statusCode, 403);
    assert.equal(missingOrigin.json().error.code, 'BAD_REQUEST_ORIGIN');

    const unsupported = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { ...WRITE_HEADERS, 'content-type': 'text/plain' },
      payload: 'hello',
    });
    assert.equal(unsupported.statusCode, 415);
    assert.equal(unsupported.json().error.code, 'BAD_REQUEST');

    const register = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: JSON_HEADERS,
      payload: { name: '  测试   买家 ', email: 'TestUser@Example.com', password: 'Password@123' },
    });
    assert.equal(register.statusCode, 201);
    assert.equal(register.json().user.email, 'testuser@example.com');
    assert.equal(register.json().user.name, '测试 买家');
    const setCookie = String(register.headers['set-cookie']);
    assert.match(setCookie, /^fs_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.match(setCookie, /Path=\//);
    const cookie = cookieFromSetCookie(register.headers['set-cookie']);

    const me = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().user.name, '测试 买家');

    const duplicate = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: JSON_HEADERS,
      payload: { name: '另一人', email: 'TESTUSER@example.com', password: 'Password@123' },
    });
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.json().error.code, 'EMAIL_EXISTS');

    const wrong = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: JSON_HEADERS,
      payload: { email: 'testuser@example.com', password: 'WrongPassword' },
    });
    assert.equal(wrong.statusCode, 401);
    assert.equal(wrong.json().error.code, 'INVALID_CREDENTIALS');

    const malformed = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { ...WRITE_HEADERS, 'content-type': 'application/json' },
      payload: '{"email":',
    });
    assert.equal(malformed.statusCode, 400);
    assert.equal(malformed.json().error.code, 'BAD_REQUEST');

    const logout = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { ...JSON_HEADERS, cookie },
      payload: {},
    });
    assert.equal(logout.statusCode, 200);
    assert.match(String(logout.headers['set-cookie']), /Max-Age=0/);
    const afterLogout = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    assert.equal(afterLogout.json().user, null);
  } finally {
    await ctx.close();
  }
});

test('权限与归属：管理接口拒绝买家，支付拒绝非本人，错误统一格式', async () => {
  const ctx = await makeTestApp();
  try {
    const anonymousOrders = await ctx.app.inject({ method: 'GET', url: '/api/orders' });
    assert.equal(anonymousOrders.statusCode, 401);
    assert.equal(anonymousOrders.json().error.code, 'AUTH_REQUIRED');

    const demo = await loginAs(ctx.app, 'demo@flashdrop.local', 'Demo@12345');
    const buyerAdmin = await ctx.app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie: demo.cookie } });
    assert.equal(buyerAdmin.statusCode, 403);
    assert.equal(buyerAdmin.json().error.code, 'FORBIDDEN');

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/activities/1/orders',
      headers: { ...JSON_HEADERS, cookie: demo.cookie, 'idempotency-key': 'api-intent-1' },
      payload: { quantity: 1 },
    });
    assert.equal(created.statusCode, 201);
    const order = created.json().order;
    assert.equal(order.status, 'PENDING_PAYMENT');
    assert.equal(created.json().replayed, false);

    const replay = await ctx.app.inject({
      method: 'POST',
      url: '/api/activities/1/orders',
      headers: { ...JSON_HEADERS, cookie: demo.cookie, 'idempotency-key': 'api-intent-1' },
      payload: { quantity: 1 },
    });
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.json().replayed, true);
    assert.equal(replay.json().order.orderNo, order.orderNo);

    const other = await loginAs(ctx.app, 'buyer55@flashdrop.local', 'Buyer@12345');
    const otherPay = await ctx.app.inject({
      method: 'POST',
      url: `/api/orders/${order.orderNo}/pay`,
      headers: { ...JSON_HEADERS, cookie: other.cookie },
      payload: {},
    });
    assert.equal(otherPay.statusCode, 404);
    assert.deepEqual(Object.keys(otherPay.json()), ['error']);
    assert.equal(otherPay.json().error.code, 'NOT_FOUND');
    assert.equal(otherPay.json().error.stack, undefined);

    const paid = await ctx.app.inject({
      method: 'POST',
      url: `/api/orders/${order.orderNo}/pay`,
      headers: { ...JSON_HEADERS, cookie: demo.cookie },
      payload: {},
    });
    assert.equal(paid.statusCode, 200);
    assert.equal(paid.json().order.status, 'PAID');
    const paidAgain = await ctx.app.inject({
      method: 'POST',
      url: `/api/orders/${order.orderNo}/pay`,
      headers: { ...JSON_HEADERS, cookie: demo.cookie },
      payload: {},
    });
    assert.equal(paidAgain.statusCode, 200);
    assert.equal(paidAgain.json().replayed, true);

    const orders = await ctx.app.inject({ method: 'GET', url: '/api/orders', headers: { cookie: demo.cookie } });
    assert.equal(orders.statusCode, 200);
    assert.equal(orders.json().orders.length, 1);
    assert.equal(orders.json().orders[0].status, 'PAID');

    const admin = await loginAs(ctx.app, 'admin@flashdrop.local', 'Admin@12345');
    const overview = await ctx.app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie: admin.cookie } });
    assert.equal(overview.statusCode, 200);
    assert.equal(overview.json().metrics.gmvCents, 4_675_300 + 8_900);
    assert.equal(overview.json().metrics.paidOrders, 138);
    assert.equal(overview.json().metrics.sellThroughRatePercent, 34.5);
  } finally {
    await ctx.close();
  }
});

test('限流在业务处理之前生效并返回标准头与 Retry-After', async () => {
  const appCtx = await makeTestApp({ authRateMax: 3, orderRateMax: 2, authRateWindowMs: 60_000, orderRateWindowMs: 10_000 });
  try {
    for (let i = 0; i < 3; i += 1) {
      const res = await appCtx.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: JSON_HEADERS,
        payload: { email: 'nobody@example.com', password: 'WrongPass@123' },
      });
      assert.equal(res.statusCode, 401);
      assert.equal(res.headers['ratelimit-limit'], '3');
    }
    const blocked = await appCtx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: JSON_HEADERS,
      payload: { email: 'nobody@example.com', password: 'WrongPass@123' },
    });
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.json().error.code, 'RATE_LIMITED');
    assert.equal(blocked.headers['ratelimit-remaining'], '0');
    assert.equal(blocked.headers['retry-after'], '60');
    assert.equal(blocked.json().error.details.retryAfterSeconds, 60);
    assert.equal(blocked.headers['x-request-id'] !== undefined, true);
  } finally {
    await appCtx.close();
  }

  const orderCtx = await makeTestApp({ orderRateMax: 2 });
  try {
    const demo = await loginAs(orderCtx.app, 'demo@flashdrop.local', 'Demo@12345');
    const first = await orderCtx.app.inject({
      method: 'POST', url: '/api/activities/1/orders',
      headers: { ...JSON_HEADERS, cookie: demo.cookie, 'idempotency-key': 'rate-1' }, payload: { quantity: 1 },
    });
    assert.equal(first.statusCode, 201);
    assert.equal(first.headers['ratelimit-limit'], '2');
    const second = await orderCtx.app.inject({
      method: 'POST', url: '/api/activities/1/orders',
      headers: { ...JSON_HEADERS, cookie: demo.cookie, 'idempotency-key': 'rate-2' }, payload: { quantity: 1 },
    });
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().error.code, 'ALREADY_PURCHASED');
    const third = await orderCtx.app.inject({
      method: 'POST', url: '/api/activities/1/orders',
      headers: { ...JSON_HEADERS, cookie: demo.cookie, 'idempotency-key': 'rate-3' }, payload: { quantity: 1 },
    });
    assert.equal(third.statusCode, 429);
    assert.equal(third.json().error.code, 'RATE_LIMITED');
    assert.equal(third.headers['retry-after'], '10');
  } finally {
    await orderCtx.close();
  }
});

test('请求体限制与内容类型错误映射为受控错误', async () => {
  const ctx = await makeTestApp();
  try {
    const huge = await ctx.app.inject({
      method: 'POST', url: '/api/auth/login', headers: JSON_HEADERS,
      payload: JSON.stringify({ email: 'demo@flashdrop.local', password: 'x'.repeat(40_000) }),
    });
    assert.equal(huge.statusCode, 413);
    assert.equal(huge.json().error.code, 'PAYLOAD_TOO_LARGE');

    const invalid = await ctx.app.inject({
      method: 'POST', url: '/api/auth/login',
      headers: { ...WRITE_HEADERS, 'content-type': 'application/json' },
      payload: '{bad',
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.json().error.code, 'BAD_REQUEST');

    const noBody = await ctx.app.inject({
      method: 'POST', url: '/api/auth/login', headers: JSON_HEADERS, payload: '',
    });
    assert.equal(noBody.statusCode, 400);
    assert.equal(noBody.json().error.code, 'BAD_REQUEST');

    const unauthOrders = await ctx.app.inject({
      method: 'POST', url: '/api/activities/1/orders',
      headers: { ...WRITE_HEADERS, 'content-type': 'application/json', cookie: 'fs_session=invalid' },
      payload: { quantity: 1 },
    });
    assert.equal(unauthOrders.statusCode, 401);
    assert.equal(unauthOrders.json().error.code, 'AUTH_REQUIRED');
  } finally {
    await ctx.close();
  }
});
