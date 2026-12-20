import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright-core';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const ROOT = process.cwd();
const SCREENSHOT_DIR = resolve(ROOT, 'docs/assets/screenshots');
const REPORT_PATH = resolve(ROOT, 'docs/evidence/e2e-report.json');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

function findBrowser() {
  const found = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('找不到 Chrome/Edge，请设置 CHROME_PATH 后重试');
  return found;
}

mkdirSync(SCREENSHOT_DIR, { recursive: true });
mkdirSync(resolve(ROOT, 'docs/evidence'), { recursive: true });

const steps = [];
const screenshotFiles = [];
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const observed = { orderNo: null, activityId: null, productId: 3 };
let browser;
let context;
let page;
let passed = false;
let fatalError = null;
let browserVersion = '';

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
  const path = resolve(SCREENSHOT_DIR, name);
  await page.screenshot({ path, animations: 'disabled', ...options });
  screenshotFiles.push({ name, path: `docs/assets/screenshots/${name}` });
}

async function assertNoOverflow(label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `${label} 横向溢出：scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth}`);
  assert.ok(metrics.bodyScrollWidth <= metrics.clientWidth + 1, `${label} body 横向溢出：${metrics.bodyScrollWidth} > ${metrics.clientWidth}`);
}

async function waitForImages() {
  await page.waitForFunction(() => Array.from(document.images).filter((img) => img.offsetParent !== null).every((img) => img.complete && img.naturalWidth > 0), undefined, { timeout: 10000 });
}

async function main() {
  const executablePath = findBrowser();
  browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-gpu', '--no-first-run'] });
  browserVersion = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('requestfailed', (request) => {
    const failure = request.failure();
    failedRequests.push(`${request.method()} ${request.url()} — ${failure ? failure.errorText : 'failed'}`);
  });

  await step('桌面首页：标题、活动卡片、图片与无横向溢出', async () => {
    await page.goto(`${BASE_URL}/#/`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="home-page"]').waitFor({ timeout: 15000 });
    assert.match(await page.title(), /闪物 FLASHDROP/);
    await page.locator('[data-testid="hero"]').waitFor();
    assert.ok((await page.locator('[data-testid="sale-card"]').count()) >= 5, '初始应有至少 5 张活动卡片');
    const sectionText = await page.locator('[data-testid="live-section"]').innerText();
    assert.match(sectionText, /正在抢购/);
    assert.match(sectionText, /晨雾咖啡挂耳礼盒/);
    await waitForImages();
    await assertNoOverflow('桌面首页');
    await shot('01-home-hero.png');
    await shot('02-home-full.png', { fullPage: true });
  });

  await step('登录弹窗：演示买家一键登录并保持会话', async () => {
    await page.locator('[data-testid="open-auth"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor();
    assert.equal(await page.locator('#auth-form').getAttribute('data-mode'), 'login');
    await shot('03-auth-modal.png');
    await page.locator('[data-testid="demo-buyer"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor({ state: 'detached', timeout: 10000 });
    await page.locator('[data-testid="current-user"]').waitFor();
    assert.match(await page.locator('[data-testid="current-user"]').innerText(), /小满/);
  });

  await step('确认抢购弹窗：提交订单并显示待支付倒计时', async () => {
    await page.locator('[data-testid="hero"] [data-testid="buy-button"]').click();
    await page.locator('[data-testid="buy-modal"]').waitFor();
    assert.match(await page.locator('[data-testid="buy-modal"]').innerText(), /确认你的心动/);
    assert.match(await page.locator('[data-testid="confirm-buy"]').innerText(), /¥89\.00/);
    await shot('04-purchase-confirm.png');
    await page.locator('[data-testid="confirm-buy"]').click();
    await page.locator('[data-testid="order-modal"]').waitFor({ timeout: 10000 });
    observed.orderNo = (await page.locator('[data-testid="pending-order-no"]').innerText()).trim();
    assert.match(observed.orderNo, /^FS-\d{8}-[0-9A-F]{10}$/);
    assert.match(await page.locator('[data-testid="pay-countdown"]').innerText(), /^\d{2}:\d{2}$/);
    await shot('05-order-pending.png');
  });

  await step('模拟支付：成功回执包含订单号与实付金额', async () => {
    await page.locator('[data-testid="pay-button"]').click();
    await page.locator('[data-testid="receipt-modal"]').waitFor({ timeout: 10000 });
    const receipt = await page.locator('[data-testid="receipt-modal"]').innerText();
    assert.match(receipt, /支付成功/);
    assert.ok(receipt.includes(observed.orderNo), '回执应包含订单号');
    assert.match(receipt, /¥89\.00/);
    assert.match(receipt, /已支付/);
    await shot('06-payment-success.png');
  });

  await step('我的订单：已支付状态、刷新保持订单与会话', async () => {
    await page.locator('[data-testid="receipt-modal"] a[href="#/orders"]').click();
    await page.locator('[data-testid="orders-page"]').waitFor();
    await page.locator('[data-testid="order-card"]').waitFor();
    assert.equal(await page.locator('[data-testid="order-card"]').count(), 1);
    assert.match(await page.locator('[data-testid="order-card"]').innerText(), /已支付/);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="orders-page"]').waitFor();
    await page.locator('[data-testid="order-card"]').waitFor();
    assert.match(await page.locator('[data-testid="current-user"]').innerText(), /小满/);
    assert.ok((await page.locator('[data-testid="order-card"]').innerText()).includes(observed.orderNo));
    await assertNoOverflow('我的订单桌面页');
    await shot('07-orders.png');
  });

  await step('权限切换：退出买家并以运营管理员登录', async () => {
    await page.locator('[data-testid="logout"]').click();
    await page.locator('[data-testid="open-auth"]').waitFor({ timeout: 10000 });
    await page.locator('[data-testid="open-auth"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor();
    await page.locator('[data-testid="demo-admin"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor({ state: 'detached', timeout: 10000 });
    await page.locator('[data-testid="current-user"]').waitFor();
    assert.match(await page.locator('[data-testid="current-user"]').innerText(), /运营官/);
    assert.equal(await page.locator('[data-nav="admin"]').isVisible(), true);
  });

  await step('运营台：GMV 口径、实时可观测面板与库存恒等差异为零', async () => {
    await page.locator('a[data-nav="admin"]').click();
    await page.locator('[data-testid="admin-page"]').waitFor({ timeout: 15000 });
    await page.locator('[data-testid="metric-gmv"]').waitFor();
    assert.match(await page.locator('[data-testid="metric-gmv"]').innerText(), /¥46,842\.00/);
    assert.match(await page.locator('[data-testid="metric-paid"]').innerText(), /138/);
    assert.match(await page.locator('[data-testid="metric-sellthrough"]').innerText(), /34\.5%/);
    await page.locator('[data-testid="observability-panel"]').waitFor();
    assert.match(await page.locator('[data-testid="observability-panel"]').innerText(), /实时可观测/);
    assert.equal((await page.locator('[data-testid="obs-invariant"]').innerText()).trim(), '0');
    assert.equal(await page.locator('[data-testid="metrics-link"]').getAttribute('href'), '/metrics');
    assert.equal(await page.locator('[data-testid="admin-activity-row"]').count(), 5);
    await assertNoOverflow('运营台桌面页');
    await shot('08-admin.png', { fullPage: true });
  });

  await step('新建秒杀活动：校验输入并写审计日志', async () => {
    await page.locator('[data-testid="create-activity"]').click();
    await page.locator('[data-testid="create-activity-modal"]').waitFor();
    await page.locator('#create-product').selectOption('3');
    await page.locator('#create-price').fill('123.45');
    await page.locator('#create-stock').fill('15');
    await page.locator('#create-limit').fill('2');
    assert.equal(await page.locator('#create-price').inputValue(), '123.45');
    await shot('09-admin-create.png');
    await page.locator('[data-testid="create-submit"]').click();
    await page.locator('[data-testid="create-activity-modal"]').waitFor({ state: 'detached', timeout: 10000 });
    const newRow = page.locator('[data-testid="admin-activity-row"]', { hasText: '¥123.45' });
    await newRow.waitFor({ timeout: 10000 });
    const rowText = await newRow.innerText();
    assert.match(rowText, /栖木包豪斯阅读台灯/);
    assert.match(rowText, /0 \/ 15 件/);
    assert.match(rowText, /即将开始/);
    observed.activityId = await newRow.getAttribute('data-activity-id');
    assert.equal(await page.locator('[data-testid="admin-activity-row"]').count(), 6);
    await page.locator('[data-testid="observability-panel"]').waitFor();
    assert.match(await page.locator('[data-testid="observability-panel"]').innerText(), /创建秒杀活动/);
    await shot('10-admin-after-create.png', { fullPage: true });
  });

  await step('新活动同步商城：首页即将开场出现 ¥123.45 限量 15 件', async () => {
    await page.locator('a[data-nav="home"]').click();
    await page.locator('[data-testid="home-page"]').waitFor({ timeout: 15000 });
    const newCard = page.locator('[data-testid="sale-card"]', { hasText: '¥123.45' });
    await newCard.waitFor({ timeout: 10000 });
    const cardText = await newCard.innerText();
    assert.match(cardText, /栖木包豪斯阅读台灯/);
    assert.match(cardText, /限量 15 件/);
    assert.match(cardText, /尚未开抢/);
    await shot('11-home-after-create.png', { fullPage: true });
  });

  await step('移动端 390×844：响应式布局、图片与无横向溢出', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="home-page"]').waitFor({ timeout: 15000 });
    await waitForImages();
    await assertNoOverflow('移动端首页 390px');
    const heroBox = await page.locator('[data-testid="hero"]').boundingBox();
    assert.ok(heroBox && heroBox.width <= 362, '移动端主视觉应适应 390px 视口');
    await shot('12-mobile-home.png');
    await shot('13-mobile-full.png', { fullPage: true });
  });

  await step('移动端登录弹窗：底部面板不溢出且可键盘关闭', async () => {
    await page.locator('[data-testid="logout"]').click();
    await page.locator('[data-testid="open-auth"]').waitFor({ timeout: 10000 });
    await page.locator('[data-testid="open-auth"]').click();
    await page.locator('[data-testid="auth-modal"]').waitFor();
    const modalBox = await page.locator('[data-testid="auth-modal"]').boundingBox();
    assert.ok(modalBox && modalBox.width <= 390.5, `移动端弹窗宽度应≤390，实际 ${modalBox?.width}`);
    await assertNoOverflow('移动端登录弹窗');
    await shot('14-mobile-auth.png');
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="auth-modal"]').waitFor({ state: 'detached' });
    await page.locator('[data-testid="open-auth"]').waitFor();
  });

  await page.waitForTimeout(250);
  assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);
  assert.deepEqual(pageErrors, [], `页面错误：${pageErrors.join(' | ')}`);
  assert.deepEqual(failedRequests, [], `失败请求：${failedRequests.join(' | ')}`);
  passed = true;
}

try {
  await main();
} catch (error) {
  fatalError = error instanceof Error ? `${error.stack || error.message}` : String(error);
  process.stderr.write(`${fatalError}\n`);
  if (page) {
    try { await shot('failure.png'); } catch { /* 忽略失败截图错误 */ }
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    command: 'npm run test:e2e',
    baseUrl: BASE_URL,
    passed,
    environment: {
      browser: browserVersion || 'unavailable',
      node: process.version,
      platform: process.platform,
      viewportDesktop: '1440x1000',
      viewportMobile: '390x844',
    },
    checks: steps.length,
    checksPassed: steps.filter((item) => item.passed).length,
    steps,
    observed,
    screenshots: screenshotFiles,
    consoleErrors,
    pageErrors,
    failedRequests,
    error: fatalError,
  };
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  process.stdout.write(`${passed ? 'E2E PASS' : 'E2E FAIL'} — ${steps.filter((item) => item.passed).length}/${steps.length} checks, ${screenshotFiles.length} screenshots. 报告：${REPORT_PATH}\n`);
  if (!passed) process.exitCode = 1;
}
