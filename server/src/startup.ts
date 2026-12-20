import type { AppConfig } from './config.js';

/**
 * 构造启动日志字段：绝不输出口令。演示账号邮箱仅在显式启用演示种子时提示，
 * 实际凭据保持在工作区外的操作说明或本地环境配置中。
 */
export function startupLogFields(config: AppConfig, port: number = config.port): Record<string, unknown> {
  const baseUrl = `http://${config.host}:${port}`;
  const fields: Record<string, unknown> = {
    event: 'startup',
    url: baseUrl,
    dbPath: config.dbPath,
    seedDemo: config.seedDemo,
    metrics: `${baseUrl}/metrics`,
  };
  if (config.seedDemo) {
    fields.demoBuyerEmail = 'demo@flashdrop.local';
    fields.demoAdminEmail = 'admin@flashdrop.local';
    fields.demoCredentialsHint = '仅本地演示；凭据请查阅 README 快速开始。';
  }
  return fields;
}
