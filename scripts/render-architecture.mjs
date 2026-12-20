import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const SVG_PATH = resolve(ROOT, 'docs/assets/architecture/system-architecture.svg');
const PNG_PATH = resolve(ROOT, 'docs/assets/architecture/system-architecture.png');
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
assert.ok(existsSync(SVG_PATH), `缺少架构图源文件：${SVG_PATH}`);

const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-gpu'] });
try {
  const context = await browser.newContext({ viewport: { width: 1680, height: 1210 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.goto(pathToFileURL(SVG_PATH).href, { waitUntil: 'load' });
  const size = await page.evaluate(() => {
    const svg = document.documentElement;
    return { title: svg.querySelector('title')?.textContent ?? '', width: svg.viewBox.baseVal.width, height: svg.viewBox.baseVal.height };
  });
  assert.equal(size.width, 1680);
  assert.equal(size.height, 1210);
  assert.match(size.title, /闪物 FLASHDROP/);
  await page.screenshot({ path: PNG_PATH, fullPage: false, animations: 'disabled' });
  const info = statSync(PNG_PATH);
  assert.ok(info.size > 50_000, 'PNG 导出结果异常偏小');
  process.stdout.write(`ARCHITECTURE RENDER PASS — ${PNG_PATH} (${info.size} bytes, ${size.width * 2}×${size.height * 2} @2x)\n`);
} finally {
  await browser.close();
}
