import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface AppConfig {
  host: string;
  port: number;
  logLevel: string;
  trustProxy: boolean;
  dbPath: string;
  seedDemo: boolean;
  orderTtlSeconds: number;
  sweepIntervalMs: number;
  orderRateMax: number;
  orderRateWindowMs: number;
  authRateMax: number;
  authRateWindowMs: number;
  cookieSecure: boolean;
  publicDir: string;
  sessionTtlMs: number;
  metricsToken: string | null;
}

const LOG_LEVELS = new Set(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

function readInt(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^-?\d+$/.test(raw.trim())) throw new Error(`${name} 必须是整数`);
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} 必须在 ${min}–${max} 之间`);
  }
  return value;
}

function readBool(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (['true', '1', 'yes'].includes(normalized)) return true;
  if (['false', '0', 'no'].includes(normalized)) return false;
  throw new Error(`${name} 必须是 true 或 false`);
}

function resolvePublicDir(cwd: string, env: NodeJS.ProcessEnv): string {
  if (env.PUBLIC_DIR && env.PUBLIC_DIR.trim() !== '') return resolve(cwd, env.PUBLIC_DIR.trim());
  const candidates = [
    resolve(cwd, 'public'),
    resolve(import.meta.dirname, '../../public'),
    resolve(import.meta.dirname, '../../../public'),
  ];
  return candidates.find((dir) => existsSync(resolve(dir, 'index.html'))) ?? candidates[0]!;
}

/** 从指定 .env 文件载入键值；不覆盖已有环境变量。返回写入的键列表。 */
export function loadDotEnvFile(filePath: string, env: NodeJS.ProcessEnv = process.env): string[] {
  if (!existsSync(filePath)) return [];
  const loaded: string[] = [];
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    const key = match[1]!;
    let value = match[2]!.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined) {
      env[key] = value;
      loaded.push(key);
    }
  }
  return loaded;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): AppConfig {
  const host = (env.HOST?.trim() || '127.0.0.1').trim();
  const port = readInt(env, 'PORT', 3000, 1, 65535);
  const logLevel = (env.LOG_LEVEL?.trim() || 'info').toLowerCase();
  if (!LOG_LEVELS.has(logLevel)) throw new Error('LOG_LEVEL 非法');
  const rawDbPath = env.DB_PATH?.trim() || './data/flash-sale.db';
  const dbPath = rawDbPath === ':memory:' ? rawDbPath : resolve(cwd, rawDbPath);
  return {
    host,
    port,
    logLevel,
    trustProxy: readBool(env, 'TRUST_PROXY', false),
    dbPath,
    seedDemo: readBool(env, 'SEED_DEMO', true),
    orderTtlSeconds: readInt(env, 'ORDER_TTL_SECONDS', 900, 1, 86400),
    sweepIntervalMs: readInt(env, 'SWEEP_INTERVAL_MS', 1000, 0, 60000),
    orderRateMax: readInt(env, 'ORDER_RATE_MAX', 30, 0, 100000),
    orderRateWindowMs: readInt(env, 'ORDER_RATE_WINDOW_MS', 10000, 1, 3600000),
    authRateMax: readInt(env, 'AUTH_RATE_MAX', 20, 0, 100000),
    authRateWindowMs: readInt(env, 'AUTH_RATE_WINDOW_MS', 60000, 1, 3600000),
    cookieSecure: readBool(env, 'COOKIE_SECURE', false),
    publicDir: resolvePublicDir(cwd, env),
    sessionTtlMs: 7 * 24 * 60 * 60 * 1000,
    metricsToken: env.METRICS_TOKEN?.trim() || null,
  };
}
