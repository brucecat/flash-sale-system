import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type AppDb } from '../src/db.js';
import { seedDemo } from '../src/seed.js';
import { FlashSaleService } from '../src/service.js';
import { HttpError } from '../src/errors.js';

const FIXED_NOW = 1_800_000_000_000;

async function seeded(): Promise<{ db: AppDb; dir: string; service: FlashSaleService; clock: { now: number } }> {
  const dir = mkdtempSync(join(tmpdir(), 'flashdrop-service-'));
  const db = openDb(join(dir, 'test.db'));
  await seedDemo(db, FIXED_NOW);
  const clock = { now: FIXED_NOW };
  const service = new FlashSaleService(db, {
    orderTtlMs: 900_000,
    sessionTtlMs: 7 * 24 * 3600 * 1000,
    now: () => clock.now,
  });
  return { db, dir, service, clock };
}

async function cleanup(db: AppDb, dir: string): Promise<void> {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}

function expectHttpError(fn: () => unknown, status: number, code: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.equal(error instanceof HttpError, true);
    const httpError = error as HttpError;
    assert.equal(httpError.statusCode, status);
    assert.equal(httpError.code, code);
    return true;
  });
}

test('种子数据满足 62 用户、5 活动、137 已支付订单与精确初始口径', async () => {
  const { db, dir, service } = await seeded();
  try {
    const counts = db.prepare(
      `SELECT (SELECT COUNT(*) FROM users) AS users,
              (SELECT COUNT(*) FROM products) AS products,
              (SELECT COUNT(*) FROM flash_sales) AS sales,
              (SELECT COUNT(*) FROM orders) AS orders`,
    ).get() as { users: number; products: number; sales: number; orders: number };
    assert.deepEqual({ ...counts }, { users: 62, products: 5, sales: 5, orders: 137 });
    const overview = service.getAdminOverview();
    assert.equal(overview.metrics.gmvCents, 4_675_300);
    assert.equal(overview.metrics.paidOrders, 137);
    assert.equal(overview.metrics.paidUnits, 137);
    assert.equal(overview.metrics.pendingOrders, 0);
    assert.equal(overview.metrics.expiredOrders, 0);
    assert.equal(overview.metrics.totalStock, 400);
    assert.equal(overview.metrics.sellThroughRatePercent, 34.3);
    const phases = overview.activities.map((a) => a.phase).sort();
    assert.deepEqual(phases, ['ACTIVE', 'ACTIVE', 'SOLD_OUT', 'UPCOMING', 'UPCOMING']);
    for (const activity of overview.activities) {
      assert.equal(activity.remainingStock + activity.lockedUnits + activity.paidUnits, activity.totalStock);
    }
    const demo = await service.login('demo@flashdrop.local', 'Demo@12345');
    assert.equal(demo.user.role, 'CUSTOMER');
    assert.equal(service.listOrders(demo.user.id).length, 0);
  } finally {
    await cleanup(db, dir);
  }
});

test('注册登录注销：规范化输入、拒绝重复邮箱与错误口令、注销后会话失效', async () => {
  const { db, dir, service } = await seeded();
  try {
    const registered = await service.register('  小   满  ', '  New.User@Example.COM ', 'SafePass@123');
    assert.equal(registered.user.email, 'new.user@example.com');
    assert.equal(registered.user.name, '小 满');
    assert.deepEqual(service.sessionUser(registered.token), registered.user);
    const stored = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(registered.user.id) as { password_hash: string };
    assert.notEqual(stored.password_hash, 'SafePass@123');
    assert.match(stored.password_hash, /^scrypt\$/);
    const session = db.prepare('SELECT token_hash FROM sessions WHERE user_id = ?').get(registered.user.id) as { token_hash: string };
    assert.notEqual(session.token_hash, registered.token);

    await assert.rejects(() => service.register('重复用户', 'NEW.USER@example.com', 'SafePass@123'), (error: unknown) => {
      assert.equal(error instanceof HttpError, true);
      assert.equal((error as HttpError).statusCode, 409);
      assert.equal((error as HttpError).code, 'EMAIL_EXISTS');
      return true;
    });
    await assert.rejects(() => service.login('new.user@example.com', 'WrongPass@123'), { statusCode: 401, code: 'INVALID_CREDENTIALS' } as never);
    const loggedIn = await service.login('NEW.USER@EXAMPLE.COM', 'SafePass@123');
    assert.equal(loggedIn.user.id, registered.user.id);
    service.logout(registered.token);
    assert.equal(service.sessionUser(registered.token), null);
    assert.equal(service.sessionUser(loggedIn.token)?.id, registered.user.id);
    const expired = await service.login('new.user@example.com', 'SafePass@123');
    assert.equal(service.sessionUser(expired.token, FIXED_NOW + 8 * 24 * 3600 * 1000), null);
  } finally {
    await cleanup(db, dir);
  }
});

test('下单：幂等重放、幂等冲突、一人一单、限购与售罄不改变库存', async () => {
  const { db, dir, service } = await seeded();
  try {
    const demo = (await service.login('demo@flashdrop.local', 'Demo@12345')).user;
    const before = service.getActivity(1, demo.id);
    assert.equal(before.phase, 'ACTIVE');
    assert.equal(before.remainingStock, 67);
    assert.equal(before.perUserLimit, 2);

    const created = service.createOrder(demo.id, 1, 2, 'intent-demo-1');
    assert.equal(created.replayed, false);
    assert.equal(created.order.status, 'PENDING_PAYMENT');
    assert.equal(created.order.quantity, 2);
    assert.equal(created.order.totalCents, 17_800);
    const replayed = service.createOrder(demo.id, 1, 2, 'intent-demo-1');
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.order.id, created.order.id);
    expectHttpError(() => service.createOrder(demo.id, 1, 1, 'intent-demo-1'), 409, 'IDEMPOTENCY_CONFLICT');
    expectHttpError(() => service.createOrder(demo.id, 2, 2, 'intent-demo-1'), 409, 'IDEMPOTENCY_CONFLICT');
    expectHttpError(() => service.createOrder(demo.id, 1, 1, 'intent-demo-2'), 409, 'ALREADY_PURCHASED');
    const after = service.getActivity(1, demo.id);
    assert.equal(after.remainingStock, 65);
    assert.equal(after.lockedUnits, 2);
    assert.equal(after.myOrder?.orderNo, created.order.orderNo);
    assert.equal(after.remainingStock + after.lockedUnits + after.paidUnits, after.totalStock);

    expectHttpError(() => service.createOrder(demo.id, 3, 1, 'too-early'), 409, 'ACTIVITY_NOT_STARTED');
    expectHttpError(() => service.createOrder(demo.id, 5, 1, 'sold-out-key'), 409, 'SOLD_OUT');
    expectHttpError(() => service.createOrder(demo.id, 2, 2, 'over-limit'), 409, 'LIMIT_EXCEEDED');
    expectHttpError(() => service.createOrder(demo.id, 999, 1, 'missing'), 404, 'NOT_FOUND');
  } finally {
    await cleanup(db, dir);
  }
});

test('支付与超时释放：本人幂等支付、越权 404、到期拒绝支付且库存只回补一次', async () => {
  const { db, dir, service, clock } = await seeded();
  try {
    const demo = (await service.login('demo@flashdrop.local', 'Demo@12345')).user;
    const other = (await service.login('buyer01@flashdrop.local', 'Buyer@12345')).user;
    const created = service.createOrder(demo.id, 1, 1, 'pay-intent');
    assert.equal(service.getActivity(1, demo.id).lockedUnits, 1);
    expectHttpError(() => service.payOrder(other.id, created.order.orderNo), 404, 'NOT_FOUND');
    const paid = service.payOrder(demo.id, created.order.orderNo);
    assert.equal(paid.replayed, false);
    assert.equal(paid.order.status, 'PAID');
    assert.equal(paid.order.paidAt, FIXED_NOW);
    const repeated = service.payOrder(demo.id, created.order.orderNo);
    assert.equal(repeated.replayed, true);
    assert.equal(repeated.order.paidAt, FIXED_NOW);
    assert.equal(service.getAdminOverview().metrics.gmvCents, 4_675_300 + 8_900);
    assert.equal(service.getAdminOverview().metrics.paidOrders, 138);
    assert.equal(service.getAdminOverview().metrics.sellThroughRatePercent, 34.5);

    const pending = service.createOrder(demo.id, 2, 1, 'expire-intent');
    assert.equal(service.getActivity(2).remainingStock, 45);
    clock.now += 900_000;
    expectHttpError(() => service.payOrder(demo.id, pending.order.orderNo), 409, 'ORDER_EXPIRED');
    const after = service.getActivity(2);
    assert.equal(after.remainingStock, 46);
    assert.equal(after.lockedUnits, 0);
    assert.equal(after.expiredOrders, 1);
    const order = service.listOrders(demo.id).find((item) => item.id === pending.order.id);
    assert.equal(order?.status, 'EXPIRED');
    assert.equal(order?.expiredAt, order?.expiresAt);
    assert.equal(service.expireDueOrders(clock.now), 0);
    expectHttpError(() => service.payOrder(demo.id, pending.order.orderNo), 409, 'ORDER_EXPIRED');
  } finally {
    await cleanup(db, dir);
  }
});

test('活动结束与过期扫描器：未支付订单由扫描释放，不重复回补', async () => {
  const { db, dir, service, clock } = await seeded();
  try {
    const demo = (await service.login('demo@flashdrop.local', 'Demo@12345')).user;
    const pending = service.createOrder(demo.id, 1, 1, 'sweep-intent');
    assert.equal(pending.order.status, 'PENDING_PAYMENT');
    clock.now += 899_999;
    assert.equal(service.expireDueOrders(clock.now), 0);
    assert.equal(service.getActivity(1).lockedUnits, 1);
    clock.now += 1;
    assert.equal(service.expireDueOrders(clock.now), 1);
    assert.equal(service.expireDueOrders(clock.now), 0);
    const after = service.getActivity(1);
    assert.equal(after.remainingStock, 67);
    assert.equal(after.lockedUnits, 0);
    const stored = db.prepare('SELECT status, paid_at, expired_at, expires_at FROM orders WHERE id = ?').get(pending.order.id) as {
      status: string; paid_at: number | null; expired_at: number; expires_at: number;
    };
    assert.equal(stored.status, 'EXPIRED');
    assert.equal(stored.paid_at, null);
    assert.equal(stored.expired_at, stored.expires_at);
    clock.now = FIXED_NOW + 20 * 3600 * 1000;
    expectHttpError(() => service.createOrder(demo.id, 1, 1, 'ended-intent'), 409, 'ACTIVITY_ENDED');
  } finally {
    await cleanup(db, dir);
  }
});

test('运营创建活动：校验字段、写审计日志、立即进入商城与运营总览', async () => {
  const { db, dir, service } = await seeded();
  try {
    const admin = (await service.login('admin@flashdrop.local', 'Admin@12345')).user;
    expectHttpError(
      () => service.createActivity(admin.id, {
        productId: 3, salePriceCents: 39_900, totalStock: 15, perUserLimit: 2,
        startsAt: FIXED_NOW + 600_000, endsAt: FIXED_NOW + 3_600_000,
      }, 'audit-request-1'),
      400,
      'VALIDATION_ERROR',
    );
    const created = service.createActivity(admin.id, {
      productId: 3, salePriceCents: 12_345, totalStock: 15, perUserLimit: 2,
      startsAt: FIXED_NOW + 600_000, endsAt: FIXED_NOW + 3_600_000,
    }, 'audit-request-1');
    assert.equal(created.product.id, 3);
    assert.equal(created.salePriceCents, 12_345);
    assert.equal(created.phase, 'UPCOMING');
    assert.equal(created.remainingStock, 15);
    assert.equal(service.listActivities().length, 6);
    const overview = service.getAdminOverview();
    assert.equal(overview.activities.length, 6);
    const audit = overviewAudit(db);
    assert.equal(audit.length, 1);
    assert.equal(audit[0]!.action, 'ACTIVITY_CREATED');
    assert.equal(audit[0]!.target_id, String(created.id));
    assert.equal(audit[0]!.request_id, 'audit-request-1');
    expectHttpError(
      () => service.createActivity(admin.id, {
        productId: 3, salePriceCents: 12_000, totalStock: 15, perUserLimit: 2,
        startsAt: FIXED_NOW + 600_000, endsAt: FIXED_NOW + 600_000,
      }, 'bad-time'),
      400,
      'VALIDATION_ERROR',
    );
    expectHttpError(
      () => service.createActivity(admin.id, {
        productId: 404, salePriceCents: 12_000, totalStock: 15, perUserLimit: 2,
        startsAt: FIXED_NOW, endsAt: FIXED_NOW + 3_600_000,
      }, 'bad-product'),
      404,
      'NOT_FOUND',
    );
  } finally {
    await cleanup(db, dir);
  }
});

function overviewAudit(db: AppDb): Array<{ action: string; target_id: string; request_id: string }> {
  return db.prepare('SELECT action, target_id, request_id FROM audit_logs ORDER BY id').all() as unknown as Array<{ action: string; target_id: string; request_id: string }>;
}
