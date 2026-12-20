import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright-core';

const MODE = (process.env.CAPTURE_MODE || 'main').toLowerCase();
const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3200').replace(/\/$/, '');
const ROOT = process.cwd();
const MANUAL_DIR = resolve(ROOT, 'docs/assets/manual');
const REPORT_PATH = resolve(ROOT, `docs/evidence/manual-capture-${MODE}.json`);
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const executablePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
assert.ok(executablePath, '找不到 Chrome/Edge，请设置 CHROME_PATH');
assert.ok(['main', 'expired'].includes(MODE), 'CAPTURE_MODE 仅支持 main 或 expired');
mkdirSync(MANUAL_DIR, { recursive: true });
mkdirSync(resolve(ROOT, 'docs/evidence'), { recursive: true });

const steps = [];
const screenshots = [];
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const observed = { orderNo: null, expiredOrderNo: null, activityId: null, registeredEmail: null };
let browser;
let page;
let browserVersion = '';
let passed = false;
let fatalError = null;

async function waitToastsGone() {
  await page.waitForFunction(() => document.querySelectorAll('.toast').length === 0, undefined, { timeout: 5500 }).catch(() => {});
}

async function step(name, fn) {
  const startedAt = Date.now();
  try {
    await fn();
    steps.push({ name, passed: true, durationMs: Date.now() - startedAt });
    process.stdout.write(`PASS  ${name}\n`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    steps.push({ name, passed: false, durationMs: Date.now() - startedAt, error: message });
    process.stdout.write(`FAIL  ${name} — ${message}\n`);
    throw error;
  }
}

async function shot(name, options = {}) {
  const path = resolve(MANUAL_DIR, name);
  await page.screenshot({ path, animations: 'disabled', ...options });
  screenshots.push({ name, path: `docs/assets/manual/${name}` });
}

async function elementShot(selector, name, options = {}) {
  const locator = page.locator(selector).first();
  await locator.waitFor({ timeout: 12000 });
  const path = resolve(MANUAL_DIR, name);
  if (options.hideStickyHeader) {
    await page.evaluate(() => {
      const header = document.querySelector('.site-header');
      if (header) header.style.visibility = 'hidden';
    });
  }
  try {
    await locator.screenshot({ path, animations: 'disabled' });
  } finally {
    if (options.hideStickyHeader) {
      await page.evaluate(() => {
        const header = document.querySelector('.site-header');
        if (header) header.style.visibility = '';
      });
    }
  }
  screenshots.push({ name, path: `docs/assets/manual/${name}` });
}

async function waitForImages() {
  await page.waitForFunction(
    () => Array.from(document.images).filter((img) => img.offsetParent !== null).every((img) => img.complete && img.naturalWidth > 0),
    undefined,
    { timeout: 10000 },
  );
}

async function assertNoOverflow(label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `${label} 横向溢出：${metrics.scrollWidth} > ${metrics.clientWidth}`);
  assert.ok(metrics.bodyScrollWidth <= metrics.clientWidth + 1, `${label} body 横向溢出：${metrics.bodyScrollWidth} > ${metrics.clientWidth}`);
}

async function loginDemo(role) {
  await page.locator('[data-testid="open-auth"]').click();
  await page.locator('[data-testid="auth-modal"]').waitFor();
  await page.locator(role === 'admin' ? '[data-testid="demo-admin"]' : '[data-testid="demo-buyer"]').click();
  await page.locator('[data-testid="auth-modal"]').waitFor({ state: 'detached', timeout: 10000 });
  await page.locator('[data-testid="current-user"]').waitFor();
}

async function captureMain() {
  await step('桌面首页与活动区块', async () => {
    await page.goto(`${BASE_URL}/#/`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="home-page"]').waitFor({ timeout: 15000 });
    await waitForImages();
    assert.match(await page.locator('[data-testid="hero"]').innerText(), /晨雾咖啡挂耳礼盒/);
    await assertNoOverflow('桌面首页');
    await shot('01-home-hero.png');
    await shot('02-home-full.png', { fullPage: true, scale: 'css' });
  });

  await step('登录弹窗、注册成功与退出', async () => {
    await page.locator('[data-testid="open-auth"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor();
    assert.equal(await page.locator('#auth-form').getAttribute('data-mode'), 'login');
    await shot('03-auth-login.png');
    await page.locator('[data-action="switch-auth"][data-mode="register"]').click();
    await page.locator('#auth-form[data-mode="register"]').waitFor();
    await page.locator('#auth-name').fill('星野');
    observed.registeredEmail = 'xingye@example.com';
    await page.locator('#auth-email').fill(observed.registeredEmail);
    await page.locator('#auth-password').fill('SafePass@123');
    await shot('04-auth-register-filled.png');
    await page.locator('[data-testid="auth-submit"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor({ state: 'detached', timeout: 10000 });
    assert.match(await page.locator('[data-testid="current-user"]').innerText(), /星野/);
    await page.locator('[data-testid="logout"]').click();
    await page.locator('[data-testid="open-auth"]').waitFor({ timeout: 10000 });
  });

  await step('演示买家一键登录', async () => {
    await loginDemo('buyer');
    assert.match(await page.locator('[data-testid="current-user"]').innerText(), /小满/);
  });

  await step('确认抢购：步进数量 2 件并锁定订单', async () => {
    await page.locator('[data-testid="hero"] [data-testid="buy-button"]').click();
    await page.locator('[data-testid="buy-modal"]').waitFor();
    await page.locator('[data-action="qty-inc"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="buy-qty"]')?.textContent === '2');
    assert.match(await page.locator('[data-testid="buy-total"]').innerText(), /¥178\.00/);
    await waitToastsGone();
    await shot('05-buy-confirm-quantity2.png');
    await page.locator('[data-testid="confirm-buy"]').click();
    await page.locator('[data-testid="order-modal"]').waitFor({ timeout: 10000 });
    observed.orderNo = (await page.locator('[data-testid="pending-order-no"]').innerText()).trim();
    assert.match(observed.orderNo, /^FS-\d{8}-[0-9A-F]{10}$/);
    await waitToastsGone();
    await shot('06-order-pending.png');
  });

  await step('稍后支付：待支付订单出现在我的订单', async () => {
    await page.locator('[data-testid="order-modal"] button', { hasText: '稍后支付' }).click();
    await page.locator('[data-testid="order-modal"]').waitFor({ state: 'detached' });
    await page.locator('a[data-nav="orders"]').click();
    await page.locator('[data-testid="orders-page"]').waitFor();
    const card = page.locator('[data-testid="order-card"]', { hasText: observed.orderNo });
    await card.waitFor();
    assert.match(await card.innerText(), /待支付/);
    assert.match(await card.innerText(), /¥178\.00/);
    await waitToastsGone();
    await shot('07-orders-pending.png');
  });

  await step('从订单页继续支付并获得回执', async () => {
    await page.locator(`[data-testid="pay-order-${observed.orderNo}"]`).click();
    await page.locator('[data-testid="receipt-modal"]').waitFor({ timeout: 10000 });
    const receipt = await page.locator('[data-testid="receipt-modal"]').innerText();
    assert.match(receipt, /支付成功/);
    assert.ok(receipt.includes(observed.orderNo));
    assert.match(receipt, /¥178\.00/);
    await waitToastsGone();
    await shot('08-payment-success.png');
    await page.locator('[data-testid="receipt-modal"] a[href="#/orders"]').click();
    await page.locator('[data-testid="receipt-modal"]').waitFor({ state: 'detached', timeout: 5000 });
    await page.locator('[data-testid="orders-page"]').waitFor();
    const paidCard = page.locator('[data-testid="order-card"]', { hasText: observed.orderNo });
    await paidCard.waitFor();
    assert.match(await paidCard.innerText(), /已支付/);
    await waitToastsGone();
    await shot('09-orders-paid.png');
  });

  await step('买家访问运营台被服务端权限门槛拦截', async () => {
    await page.goto(`${BASE_URL}/#/admin`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="admin-forbidden"]').waitFor({ timeout: 10000 });
    assert.match(await page.locator('[data-testid="admin-forbidden"]').innerText(), /没有运营权限/);
    await waitToastsGone();
    await shot('10-admin-forbidden.png');
    await page.locator('[data-testid="switch-account"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor({ timeout: 10000 });
    await page.locator('[data-testid="demo-admin"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor({ state: 'detached', timeout: 10000 });
  });

  await step('运营台：成交口径与实时可观测面板', async () => {
    await page.locator('a[data-nav="admin"]').click();
    await page.locator('[data-testid="admin-page"]').waitFor({ timeout: 15000 });
    assert.match(await page.locator('[data-testid="metric-gmv"]').innerText(), /¥46,931\.00/);
    assert.match(await page.locator('[data-testid="metric-paid"]').innerText(), /138/);
    assert.match(await page.locator('[data-testid="metric-sellthrough"]').innerText(), /34\.8%/);
    const panel = page.locator('[data-testid="observability-panel"]');
    await panel.waitFor();
    assert.match(await panel.innerText(), /实时可观测/);
    assert.equal((await page.locator('[data-testid="obs-invariant"]').innerText()).trim(), '0');
    await assertNoOverflow('运营台桌面页');
    await waitToastsGone();
    await shot('11-admin-overview.png');
    await shot('12-admin-full.png', { fullPage: true, scale: 'css' });
    await elementShot('[data-testid="observability-panel"]', '13-observability-panel.png');
  });

  await step('运营管理员新建秒杀活动并写入审计', async () => {
    await page.locator('[data-testid="create-activity"]').click();
    await page.locator('[data-testid="create-activity-modal"]').waitFor();
    await page.locator('#create-product').selectOption('3');
    await page.locator('#create-price').fill('123.45');
    await page.locator('#create-stock').fill('15');
    await page.locator('#create-limit').fill('2');
    await shot('14-create-activity-form.png');
    await page.locator('[data-testid="create-submit"]').click();
    await page.locator('[data-testid="create-activity-modal"]').waitFor({ state: 'detached', timeout: 10000 });
    const newRow = page.locator('[data-testid="admin-activity-row"]', { hasText: '¥123.45' });
    await newRow.waitFor({ timeout: 10000 });
    const rowText = await newRow.innerText();
    assert.match(rowText, /栖木包豪斯阅读台灯/);
    assert.match(rowText, /0 \/ 15 件/);
    observed.activityId = await newRow.getAttribute('data-activity-id');
    await waitToastsGone();
    await shot('15-admin-after-create.png');
    assert.match(await page.locator('[data-testid="observability-panel"]').innerText(), /创建秒杀活动/);
    await elementShot('[data-testid="observability-panel"]', '16-observability-audit.png');
  });

  await step('新活动实时同步到商城即将开场', async () => {
    await page.locator('a[data-nav="home"]').click();
    await page.locator('[data-testid="home-page"]').waitFor({ timeout: 15000 });
    const newCard = page.locator('[data-testid="sale-card"]', { hasText: '¥123.45' });
    await newCard.waitFor({ timeout: 10000 });
    assert.match(await newCard.innerText(), /限量 15 件/);
    await elementShot('[data-testid="upcoming-section"]', '17-home-new-activity.png', { hideStickyHeader: true });
  });

  await step('移动端 390×844 首页与全页无横向溢出', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="home-page"]').waitFor({ timeout: 15000 });
    await waitForImages();
    await assertNoOverflow('移动端首页');
    await waitToastsGone();
    await shot('18-mobile-home.png');
    await shot('19-mobile-full.png', { fullPage: true, scale: 'css' });
  });

  await step('移动端登录底部面板与运营台', async () => {
    await page.locator('[data-testid="logout"]').click();
    await page.locator('[data-testid="open-auth"]').waitFor({ timeout: 10000 });
    await page.locator('[data-testid="open-auth"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor();
    const box = await page.locator('[data-testid="auth-modal"]').boundingBox();
    assert.ok(box && box.width <= 390.5, '移动端弹窗应不超过视口宽度');
    await waitToastsGone();
    await shot('20-mobile-auth.png');
    await page.locator('[data-testid="demo-admin"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor({ state: 'detached', timeout: 10000 });
    await page.locator('[data-testid="current-user"]').waitFor();
    await page.locator('a[data-nav="admin"]').click();
    await page.locator('[data-testid="admin-page"]').waitFor({ timeout: 15000 });
    await page.locator('[data-testid="observability-panel"]').waitFor();
    await assertNoOverflow('移动端运营台');
    await waitToastsGone();
    await shot('21-mobile-admin.png');
  });
}

async function captureExpired() {
  await step('过期演示前置：登录并锁定 1 件咖啡订单', async () => {
    await page.goto(`${BASE_URL}/#/`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="home-page"]').waitFor({ timeout: 15000 });
    await loginDemo('buyer');
    await page.locator('[data-testid="hero"] [data-testid="buy-button"]').click();
    await page.locator('[data-testid="buy-modal"]').waitFor();
    await page.locator('[data-testid="confirm-buy"]').click();
    await page.locator('[data-testid="order-modal"]').waitFor({ timeout: 10000 });
    observed.expiredOrderNo = (await page.locator('[data-testid="pending-order-no"]').innerText()).trim();
    await page.locator('[data-testid="order-modal"] button', { hasText: '稍后支付' }).click();
    await page.locator('[data-testid="order-modal"]').waitFor({ state: 'detached' });
  });

  await step('等待短 TTL 到期：订单列表自动变为已过期', async () => {
    await page.locator('a[data-nav="orders"]').click();
    await page.locator('[data-testid="orders-page"]').waitFor();
    await page.waitForFunction(
      (orderNo) => {
        const card = document.querySelector(`[data-testid="order-card"][data-order-no="${orderNo}"]`);
        return Boolean(card && card.textContent && card.textContent.includes('已过期'));
      },
      observed.expiredOrderNo,
      { timeout: 15000 },
    );
    const card = page.locator('[data-testid="order-card"]', { hasText: observed.expiredOrderNo });
    assert.match(await card.innerText(), /已过期/);
    await waitToastsGone();
    await shot('22-order-expired-list.png');
  });

  await step('过期订单详情：库存已释放且不可支付', async () => {
    await page.locator('[data-testid="order-card"] [data-action="open-order-detail"]').click();
    await page.locator('[data-testid="receipt-modal"]').waitFor();
    const text = await page.locator('[data-testid="receipt-modal"]').innerText();
    assert.match(text, /这张订单已经过期/);
    assert.match(text, /库存已释放/);
    assert.equal(await page.locator('[data-testid="pay-button"]').count(), 0);
    await shot('23-order-expired-modal.png');
  });
}

try {
  browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-gpu', '--no-first-run'] });
  browserVersion = await browser.version();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  page = await context.newPage();
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('requestfailed', (request) => {
    const failure = request.failure();
    failedRequests.push(`${request.method()} ${request.url()} — ${failure ? failure.errorText : 'failed'}`);
  });
  await page.waitForTimeout(150);
  if (MODE === 'main') await captureMain();
  else await captureExpired();
  await page.waitForTimeout(200);
  assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);
  assert.deepEqual(pageErrors, [], `页面错误：${pageErrors.join(' | ')}`);
  assert.deepEqual(failedRequests, [], `失败请求：${failedRequests.join(' | ')}`);
  passed = true;
} catch (error) {
  fatalError = error instanceof Error ? `${error.stack || error.message}` : String(error);
  process.stderr.write(`${fatalError}\n`);
  if (page) {
    try { await shot(`failure-${MODE}.png`); } catch { /* ignore */ }
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  const report = {
    schemaVersion: 1,
    mode: MODE,
    generatedAt: new Date().toISOString(),
    command: MODE === 'main' ? 'CAPTURE_MODE=main npm run capture:manual' : 'CAPTURE_MODE=expired npm run capture:manual',
    baseUrl: BASE_URL,
    passed,
    environment: { browser: browserVersion || 'unavailable', node: process.version, platform: process.platform, desktop: '1440x1000', mobile: '390x844' },
    checks: steps.length,
    checksPassed: steps.filter((item) => item.passed).length,
    steps,
    observed,
    screenshots,
    consoleErrors,
    pageErrors,
    failedRequests,
    error: fatalError,
  };
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  process.stdout.write(`${passed ? 'MANUAL CAPTURE PASS' : 'MANUAL CAPTURE FAIL'} — ${steps.filter((item) => item.passed).length}/${steps.length} checks, ${screenshots.length} screenshots. 报告：${REPORT_PATH}\n`);
  if (!passed) process.exitCode = 1;
}
