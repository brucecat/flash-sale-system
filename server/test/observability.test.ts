import test from 'node:test';
import assert from 'node:assert/strict';
import { loginAs, makeTestApp, WRITE_HEADERS } from './test-utils.js';

const JSON_HEADERS = { ...WRITE_HEADERS, 'content-type': 'application/json' } as const;

function parseLogLines(chunks: string[]): Array<Record<string, any>> {
  return chunks
    .join('')
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('{'))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, any>];
      } catch {
        return [];
      }
    });
}

test('Prometheus 指标覆盖 HTTP 与交易业务，恒等式差异与库存 gauge 实时刷新', async () => {
  const ctx = await makeTestApp({ logLevel: 'silent' });
  try {
    const initial = await ctx.app.inject({ method: 'GET', url: '/metrics' });
    assert.equal(initial.statusCode, 200);
    assert.match(String(initial.headers['content-type']), /text\/plain/);
    assert.match(initial.body, /flashdrop_app_info\{version="1\.0\.0",node_version="v24\./);
    assert.match(initial.body, /flashdrop_activity_stock_remaining\{activity_id="1"\} 67/);
    assert.match(initial.body, /flashdrop_inventory_invariant_violations 0/);
    assert.match(initial.body, /flashdrop_overdue_pending_orders 0/);
    assert.match(initial.body, /process_cpu_user_seconds_total|process_cpu_seconds_total/);
    assert.equal(initial.body.includes('route="/metrics"'), false);

    const demo = await loginAs(ctx.app, 'demo@flashdrop.local', 'Demo@12345');
    const order = await ctx.app.inject({
      method: 'POST', url: '/api/activities/1/orders',
      headers: { ...JSON_HEADERS, cookie: demo.cookie, 'idempotency-key': 'metrics-order-1' },
      payload: { quantity: 1 },
    });
    assert.equal(order.statusCode, 201);
    const replay = await ctx.app.inject({
      method: 'POST', url: '/api/activities/1/orders',
      headers: { ...JSON_HEADERS, cookie: demo.cookie, 'idempotency-key': 'metrics-order-1' },
      payload: { quantity: 1 },
    });
    assert.equal(replay.statusCode, 200);
    const pay = await ctx.app.inject({
      method: 'POST', url: `/api/orders/${order.json().order.orderNo}/pay`,
      headers: { ...JSON_HEADERS, cookie: demo.cookie }, payload: {},
    });
    assert.equal(pay.statusCode, 200);

    const after = await ctx.app.inject({ method: 'GET', url: '/metrics' });
    assert.match(after.body, /flashdrop_order_attempts_total\{result="created"\} 1/);
    assert.match(after.body, /flashdrop_order_attempts_total\{result="replayed"\} 1/);
    assert.match(after.body, /flashdrop_payment_attempts_total\{result="paid"\} 1/);
    assert.match(after.body, /flashdrop_activity_stock_remaining\{activity_id="1"\} 66/);
    assert.match(after.body, /flashdrop_inventory_invariant_violations 0/);
    assert.match(after.body, /flashdrop_http_requests_total\{method="POST",route="\/api\/orders\/:orderNo\/pay",status_code="200"\} 1/);
    assert.match(after.body, /flashdrop_http_request_duration_seconds_bucket\{/);
    assert.equal(after.body.includes('route="/metrics"'), false);
  } finally {
    await ctx.close();
  }
});

test('结构化日志包含 request id、trace id 与耗时，不泄露口令和会话令牌', async () => {
  const chunks: string[] = [];
  const ctx = await makeTestApp({ logLevel: 'info' }, { loggerStream: { write: (chunk: string) => chunks.push(chunk) } });
  try {
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    const password = 'VerySecret@Password123';
    const register = await ctx.app.inject({
      method: 'POST', url: '/api/auth/register',
      headers: { ...JSON_HEADERS, 'x-request-id': 'req-log-register-1', traceparent: `00-${traceId}-b7ad6b7169203331-01` },
      payload: { name: '日志验收', email: 'logger@example.com', password },
    });
    assert.equal(register.statusCode, 201);
    const cookie = String(register.headers['set-cookie']);
    const token = cookie.match(/fs_session=([^;]+)/)?.[1] ?? '';
    assert.ok(token.length > 20);
    const me = await ctx.app.inject({
      method: 'GET', url: '/api/auth/me',
      headers: { cookie: `fs_session=${token}`, 'x-request-id': 'req-log-me-1' },
    });
    assert.equal(me.statusCode, 200);
    await ctx.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-request-id': 'req-log-health-1', traceparent: `00-${traceId}-b7ad6b7169203331-01` } });

    await new Promise((resolve) => setTimeout(resolve, 30));
    const logs = parseLogLines(chunks);
    const registerLog = logs.find((entry) => entry.event === 'http_request' && entry.requestId === 'req-log-register-1');
    assert.ok(registerLog);
    assert.equal(registerLog.traceId, traceId);
    assert.equal(registerLog.method, 'POST');
    assert.equal(registerLog.route, '/api/auth/register');
    assert.equal(registerLog.statusCode, 201);
    assert.equal(typeof registerLog.durationMs, 'number');
    const meLog = logs.find((entry) => entry.event === 'http_request' && entry.requestId === 'req-log-me-1');
    assert.ok(meLog);
    assert.equal(meLog.userId, register.json().user.id);
    assert.notEqual(meLog.traceId, traceId);
    const healthLog = logs.find((entry) => entry.event === 'http_request' && entry.requestId === 'req-log-health-1');
    assert.equal(healthLog?.traceId, traceId);

    const raw = chunks.join('');
    assert.equal(raw.includes(password), false);
    assert.equal(raw.includes(token), false);
    assert.equal(raw.includes('logger@example.com'), false);
    assert.equal(chunks.join('').includes('set-cookie'), false);
  } finally {
    await ctx.close();
  }
});

test('运营观测接口与审计日志受 ADMIN 保护并记录真实请求链路', async () => {
  const ctx = await makeTestApp({ logLevel: 'silent' });
  try {
    const demo = await loginAs(ctx.app, 'demo@flashdrop.local', 'Demo@12345');
    const forbidden = await ctx.app.inject({ method: 'GET', url: '/api/admin/observability', headers: { cookie: demo.cookie } });
    assert.equal(forbidden.statusCode, 403);
    assert.equal(forbidden.json().error.code, 'FORBIDDEN');

    const admin = await loginAs(ctx.app, 'admin@flashdrop.local', 'Admin@12345');
    const before = await ctx.app.inject({ method: 'GET', url: '/api/admin/observability', headers: { cookie: admin.cookie } });
    assert.equal(before.statusCode, 200);
    const beforeBody = before.json();
    assert.equal(beforeBody.snapshot.integrity.inventoryViolations, 0);
    assert.equal(beforeBody.snapshot.totals.requests >= 3, true);
    assert.equal(typeof beforeBody.process.nodeVersion, 'string');
    assert.equal(beforeBody.auditLogs.length, 0);
    assert.equal(beforeBody.metricsEndpoint, '/metrics');

    const create = await ctx.app.inject({
      method: 'POST',
      url: '/api/admin/activities',
      headers: { ...JSON_HEADERS, cookie: admin.cookie, 'x-request-id': 'audit-api-req-0001' },
      payload: {
        productId: 3,
        salePriceCents: 12_345,
        totalStock: 15,
        perUserLimit: 2,
        startsAt: ctx.clock.now + 600_000,
        endsAt: ctx.clock.now + 3_600_000,
      },
    });
    assert.equal(create.statusCode, 201);
    assert.equal(create.json().activity.salePriceCents, 12_345);
    const newId = create.json().activity.id;

    const after = await ctx.app.inject({ method: 'GET', url: '/api/admin/observability', headers: { cookie: admin.cookie } });
    const afterBody = after.json();
    assert.equal(afterBody.snapshot.createdActivities, 1);
    assert.equal(afterBody.auditLogs.length, 1);
    assert.equal(afterBody.auditLogs[0].action, 'ACTIVITY_CREATED');
    assert.equal(afterBody.auditLogs[0].targetId, String(newId));
    assert.equal(afterBody.auditLogs[0].requestId, 'audit-api-req-0001');
    assert.equal(afterBody.auditLogs[0].actorName, '运营官');
    assert.equal(afterBody.auditLogs[0].metadata.salePriceCents, 12_345);
    assert.equal(afterBody.snapshot.recentRequests.some((sample: any) => sample.requestId === 'audit-api-req-0001' && sample.route === '/api/admin/activities' && sample.statusCode === 201), true);

    const logs = await ctx.app.inject({ method: 'GET', url: '/api/admin/audit-logs?limit=5', headers: { cookie: admin.cookie } });
    assert.equal(logs.statusCode, 200);
    assert.equal(logs.json().logs.length, 1);
    const invalidLimit = await ctx.app.inject({ method: 'GET', url: '/api/admin/audit-logs?limit=999', headers: { cookie: admin.cookie } });
    assert.equal(invalidLimit.statusCode, 400);
    const buyerAudit = await ctx.app.inject({ method: 'GET', url: '/api/admin/audit-logs', headers: { cookie: demo.cookie } });
    assert.equal(buyerAudit.statusCode, 403);

    const metrics = await ctx.app.inject({ method: 'GET', url: '/metrics' });
    assert.match(metrics.body, new RegExp(`flashdrop_activity_stock_remaining\\{activity_id="${newId}"\\} 15`));
  } finally {
    await ctx.close();
  }
});

test('METRICS_TOKEN 启用后指标接口要求 Bearer 凭证', async () => {
  const ctx = await makeTestApp({ metricsToken: 'local-scrape-token-42' });
  try {
    const denied = await ctx.app.inject({ method: 'GET', url: '/metrics' });
    assert.equal(denied.statusCode, 401);
    assert.equal(denied.json().error.code, 'AUTH_REQUIRED');
    const wrong = await ctx.app.inject({ method: 'GET', url: '/metrics', headers: { authorization: 'Bearer wrong-token' } });
    assert.equal(wrong.statusCode, 401);
    const allowed = await ctx.app.inject({ method: 'GET', url: '/metrics', headers: { authorization: 'Bearer local-scrape-token-42' } });
    assert.equal(allowed.statusCode, 200);
    assert.match(allowed.body, /flashdrop_inventory_invariant_violations 0/);
  } finally {
    await ctx.close();
  }
});
