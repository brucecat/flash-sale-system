import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { FixedWindowLimiter } from '../src/limiter.js';
import {
  createSessionToken,
  hashPassword,
  hashToken,
  normalizeEmail,
  validateName,
  validatePassword,
  verifyPassword,
} from '../src/security.js';
import { startupLogFields } from '../src/startup.js';

test('配置加载与范围校验使用文档默认值', () => {
  const cfg = loadConfig({}, process.cwd());
  assert.equal(cfg.host, '127.0.0.1');
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.orderTtlSeconds, 900);
  assert.equal(cfg.sweepIntervalMs, 1000);
  assert.equal(cfg.orderRateMax, 30);
  assert.equal(cfg.authRateMax, 20);
  assert.equal(cfg.seedDemo, true);
  assert.throws(() => loadConfig({ ORDER_TTL_SECONDS: '0' }, process.cwd()), /ORDER_TTL_SECONDS/);
  assert.throws(() => loadConfig({ PORT: 'abc' }, process.cwd()), /PORT/);
  assert.throws(() => loadConfig({ SWEEP_INTERVAL_MS: '60001' }, process.cwd()), /SWEEP_INTERVAL_MS/);
});

test('scrypt 密码使用随机盐且可校验', async () => {
  const a = await hashPassword('Demo@12345');
  const b = await hashPassword('Demo@12345');
  assert.match(a, /^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('Demo@12345', a), true);
  assert.equal(await verifyPassword('wrong-password', a), false);
  assert.equal(await verifyPassword('Demo@12345', 'not-a-hash'), false);
});

test('会话令牌随机且数据库只保存 SHA-256', () => {
  const a = createSessionToken();
  const b = createSessionToken();
  assert.notEqual(a.token, b.token);
  assert.equal(a.tokenHash, hashToken(a.token));
  assert.notEqual(a.token, a.tokenHash);
  assert.equal(a.token.length >= 40, true);
});

test('昵称、邮箱与密码校验符合约定', () => {
  assert.equal(normalizeEmail('  Demo@FlashDrop.Local '), 'demo@flashdrop.local');
  assert.equal(validateName('  小   满  '), '小 满');
  assert.equal(validateName('a'), null);
  assert.equal(validateName('控制\u0007字符'), null);
  assert.equal(validatePassword('12345678'), true);
  assert.equal(validatePassword('1234567'), false);
  assert.equal(validatePassword('x'.repeat(73)), false);
});

test('固定窗口限流计数、拒绝与窗口重置', () => {
  const limiter = new FixedWindowLimiter(2, 10000);
  const first = limiter.hit('u:1', 1000);
  assert.deepEqual([first.allowed, first.remaining, first.resetAt], [true, 1, 10000]);
  const second = limiter.hit('u:1', 1500);
  assert.deepEqual([second.allowed, second.remaining], [true, 0]);
  const third = limiter.hit('u:1', 2000);
  assert.deepEqual([third.allowed, third.remaining, third.retryAfterSeconds], [false, 0, 8]);
  assert.equal(limiter.hit('u:2', 2000).allowed, true);
  assert.equal(limiter.hit('u:1', 10000).allowed, true);
  const off = new FixedWindowLimiter(0, 10000);
  assert.equal(off.hit('any', 1).allowed, true);
});

test('启动日志不包含演示账号密码，并随 SEED_DEMO 决定是否提示演示入口', () => {
  const seeded = loadConfig({}, process.cwd());
  const enabled = JSON.stringify(startupLogFields(seeded, 3000));
  assert.equal(enabled.includes('Demo@12345'), false);
  assert.equal(enabled.includes('Admin@12345'), false);
  assert.equal(enabled.includes('密码'), false);
  assert.equal(enabled.includes('demo@flashdrop.local'), true);
  assert.equal(enabled.includes('admin@flashdrop.local'), true);
  const disabled = JSON.stringify(startupLogFields({ ...seeded, seedDemo: false }, 3000));
  assert.equal(disabled.includes('demo@flashdrop.local'), false);
  assert.equal(disabled.includes('admin@flashdrop.local'), false);
  assert.equal(disabled.includes('Demo@12345'), false);
});
