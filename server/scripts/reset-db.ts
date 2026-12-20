import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig, loadDotEnvFile } from '../src/config.js';
import { openDb } from '../src/db.js';
import { seedDemo } from '../src/seed.js';

async function main(): Promise<void> {
  loadDotEnvFile(resolve(process.cwd(), '.env'));
  const config = loadConfig();
  if (config.dbPath === ':memory:') throw new Error('DB_PATH=:memory: 没有可重置的持久化文件');
  for (const suffix of ['', '-wal', '-shm']) {
    const target = `${config.dbPath}${suffix}`;
    if (existsSync(target)) rmSync(target, { force: true });
  }
  const db = openDb(config.dbPath);
  try {
    const summary = await seedDemo(db);
    process.stdout.write(`已重置演示数据库：${config.dbPath}\n`);
    process.stdout.write(`种子写入：${summary.seeded ? '是' : '否'}；当前数据：${JSON.stringify({ users: summary.users, products: summary.products, flashSales: summary.flashSales, orders: summary.orders })}\n`);
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
