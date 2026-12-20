import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const DIAGRAMS = [
  { name: 'flash-sale-production-flow', width: 1800, height: 1250, title: /流量分流与最终一致性架构/ },
  { name: 'flash-sale-reconciliation-model', width: 1800, height: 1250, title: /MySQL 库存表.*消息对账表模型/ },
  { name: 'flash-sale-sequence-entry', width: 1700, height: 1627, title: /时序图 ①.*入口限流与 Redis 原子预扣/ },
  { name: 'flash-sale-sequence-order', width: 1900, height: 2576, title: /时序图 ②.*MQ 异步入库.*抢购成功.*失败.*补偿/ },
  { name: 'flash-sale-sequence-single-node', width: 1900, height: 2185, title: /时序图 ③.*当前仓库已实现.*SQLite 落单/ },
];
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
const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-gpu'] });
try {
  const context = await browser.newContext({ viewport: { width: 1800, height: 1250 }, deviceScaleFactor: 2 });
  for (const diagram of DIAGRAMS) {
    const page = await context.newPage();
    await page.setViewportSize({ width: diagram.width, height: diagram.height });
    const svgPath = resolve(ROOT, `docs/assets/architecture/${diagram.name}.svg`);
    const pngPath = resolve(ROOT, `docs/assets/architecture/${diagram.name}.png`);
    assert.ok(existsSync(svgPath), `缺少源图：${svgPath}`);
    await page.goto(pathToFileURL(svgPath).href, { waitUntil: 'load' });
    const info = await page.evaluate(() => {
      const svg = document.documentElement;
      return { title: svg.querySelector('title')?.textContent ?? '', width: svg.viewBox.baseVal.width, height: svg.viewBox.baseVal.height };
    });
    assert.equal(info.width, diagram.width);
    assert.equal(info.height, diagram.height);
    assert.match(info.title, diagram.title);
    await page.screenshot({ path: pngPath, fullPage: false, animations: 'disabled' });
    const stat = statSync(pngPath);
    assert.ok(stat.size > 50_000, `${diagram.name} 导出文件异常偏小`);
    process.stdout.write(`DIAGRAM RENDER PASS — ${diagram.name}.png (${stat.size} bytes, ${info.width * 2}×${info.height * 2} @2x)\n`);
    await page.close();
  }
} finally {
  await browser.close();
}
