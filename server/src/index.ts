import { resolve } from 'node:path';
import { buildApp } from './app.js';
import { loadConfig, loadDotEnvFile } from './config.js';
import { startupLogFields } from './startup.js';

async function main(): Promise<void> {
  loadDotEnvFile(resolve(process.cwd(), '.env'));
  const config = loadConfig();
  const app = await buildApp(config);
  try {
    await app.listen({ host: config.host, port: config.port });
    app.log.info(startupLogFields(config), '闪物 FLASHDROP · 电商商品秒杀系统已启动');
  } catch (error) {
    app.log.error({ event: 'startup_failed', err: error }, '服务启动失败');
    process.exitCode = 1;
    await app.close();
    return;
  }

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    app.log.info({ event: 'shutdown', signal }, '正在关闭服务');
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
