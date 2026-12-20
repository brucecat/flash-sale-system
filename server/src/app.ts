import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { AppConfig } from './config.js';
import { openDb, type AppDb } from './db.js';
import { HttpError } from './errors.js';
import { FixedWindowLimiter } from './limiter.js';
import { MetricsCollector } from './metrics.js';
import { getSessionToken, type RouteContext } from './http.js';
import { seedDemo } from './seed.js';
import { FlashSaleService } from './service.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerOpsRoutes } from './routes/ops.js';
import { registerShopRoutes } from './routes/shop.js';

export const APP_VERSION = '1.0.0';

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const ALLOWED_IMAGES = new Set(['coffee.svg', 'headphones.svg', 'lamp.svg', 'latte.svg', 'candle.svg']);

function parseTraceparent(header: string | string[] | undefined): string | null {
  if (typeof header !== 'string') return null;
  const match = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(header.trim().toLowerCase());
  if (!match) return null;
  const version = match[1]!;
  const traceId = match[2]!;
  const parentId = match[3]!;
  if (version === 'ff' || /^0+$/.test(traceId) || /^0+$/.test(parentId)) return null;
  return traceId;
}

function requestIdFor(header: string | string[] | undefined): string {
  if (typeof header === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(header.trim())) return header.trim();
  return randomUUID();
}

function errorPayload(code: string, message: string, details?: unknown): { error: Record<string, unknown> } {
  const error: Record<string, unknown> = { code, message };
  if (details !== undefined) error.details = details;
  return { error };
}

export interface BuildAppOptions {
  db?: AppDb;
  now?: () => number;
  loggerStream?: { write(chunk: string): unknown };
}

export async function buildApp(overrides: Partial<AppConfig> = {}, options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const baseConfig = (await import('./config.js')).loadConfig();
  const config: AppConfig = { ...baseConfig, ...overrides };
  const now = options.now ?? Date.now;
  const startedAt = Date.now();
  const db = options.db ?? openDb(config.dbPath);
  if (config.seedDemo) await seedDemo(db, now());

  const metrics = new MetricsCollector(APP_VERSION);
  const service = new FlashSaleService(db, {
    orderTtlMs: config.orderTtlSeconds * 1000,
    sessionTtlMs: config.sessionTtlMs,
    now,
    observer: metrics,
  });
  const ctx: RouteContext = {
    db,
    config,
    service,
    metrics,
    authLimiter: new FixedWindowLimiter(config.authRateMax, config.authRateWindowMs),
    orderLimiter: new FixedWindowLimiter(config.orderRateMax, config.orderRateWindowMs),
    now,
    version: APP_VERSION,
    startedAt,
  };

  const loggerOptions: FastifyServerOptions['logger'] =
    config.logLevel === 'silent'
      ? false
      : {
          level: config.logLevel,
          base: { service: 'flashdrop', version: APP_VERSION },
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              'res.headers["set-cookie"]',
              'password',
              '*.password',
              '*.token',
              'headers.authorization',
            ],
            censor: '[REDACTED]',
          },
          ...(options.loggerStream ? { stream: options.loggerStream as NodeJS.WritableStream } : {}),
        };

  const app = Fastify({
    logger: loggerOptions,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 32 * 1024,
    trustProxy: config.trustProxy,
    genReqId: (raw) => requestIdFor(raw.headers['x-request-id']),
  }) as unknown as FastifyInstance;

  app.decorateRequest('traceId', '');
  app.decorateRequest('authToken', null);
  app.decorateRequest('authUser', null);
  app.decorateRequest('metricsStart', 0n);
  app.decorateRequest('skipHttpMetrics', false);

  app.addHook('onRequest', async (request) => {
    request.metricsStart = process.hrtime.bigint();
    request.skipHttpMetrics = request.url.startsWith('/metrics');
    if (!request.skipHttpMetrics) metrics.httpStart();
    request.traceId = parseTraceparent(request.headers.traceparent) ?? randomBytes(16).toString('hex');

    const method = request.method;
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && request.url.startsWith('/api/')) {
      if (request.headers['x-requested-with'] !== 'flashdrop-web') {
        throw new HttpError(403, 'BAD_REQUEST_ORIGIN', '请求来源标识不正确');
      }
      const contentType = request.headers['content-type'];
      if (typeof contentType !== 'string' || !contentType.toLowerCase().startsWith('application/json')) {
        throw new HttpError(415, 'BAD_REQUEST', '不支持的媒体类型');
      }
    }
    if (request.url.startsWith('/api/')) {
      const token = getSessionToken(request);
      request.authToken = token;
      request.authUser = service.sessionUser(token, now());
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Server-Time', String(now()));
    reply.header('X-Request-Id', String(request.id));
    reply.header('X-Trace-Id', request.traceId);
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    const pathname = request.url.split('?')[0] ?? request.url;
    const cacheable = pathname === '/app.js' || pathname === '/styles.css' || pathname === '/favicon.svg' || pathname.startsWith('/images/');
    if (!cacheable) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.addHook('onResponse', async (request, reply) => {
    const durationMs = Number(process.hrtime.bigint() - request.metricsStart) / 1_000_000;
    const route = request.routeOptions?.url ?? 'unmatched';
    if (!request.skipHttpMetrics) {
      metrics.httpFinish({
        at: now(),
        requestId: String(request.id),
        traceId: request.traceId,
        method: request.method,
        route,
        statusCode: reply.statusCode,
        durationMs,
        userId: request.authUser?.id ?? null,
      });
    }
    request.log.info(
      {
        event: 'http_request',
        requestId: String(request.id),
        traceId: request.traceId,
        method: request.method,
        route,
        statusCode: reply.statusCode,
        durationMs: Math.round(durationMs * 100) / 100,
        userId: request.authUser?.id ?? null,
      },
      'request completed',
    );
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      return reply.code(error.statusCode).send(errorPayload(error.code, error.message, error.details));
    }
    const raw = error as Error & { code?: string; statusCode?: number };
    const code = raw.code ?? '';
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE' || raw.statusCode === 413) {
      return reply.code(413).send(errorPayload('PAYLOAD_TOO_LARGE', '请求体超过 32 KB 限制'));
    }
    if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || raw.statusCode === 415) {
      return reply.code(415).send(errorPayload('BAD_REQUEST', '不支持的媒体类型'));
    }
    if (code.startsWith('FST_ERR_CTP') || raw.statusCode === 400) {
      return reply.code(400).send(errorPayload('BAD_REQUEST', '请求体格式不正确'));
    }
    if (raw.statusCode === 404) {
      return reply.code(404).send(errorPayload('NOT_FOUND', '接口不存在'));
    }
    request.log.error({ event: 'unhandled_error', traceId: request.traceId, err: error }, 'unexpected server error');
    return reply.code(500).send(errorPayload('INTERNAL_ERROR', '服务开小差了，请稍后再试'));
  });

  app.setNotFoundHandler((_request, reply) => reply.code(404).send(errorPayload('NOT_FOUND', '接口不存在')));

  registerOpsRoutes(app, ctx);
  registerAuthRoutes(app, ctx);
  registerShopRoutes(app, ctx);
  registerAdminRoutes(app, ctx);

  const staticRoots = [
    { route: '/', file: 'index.html', type: 'text/html; charset=utf-8' },
    { route: '/index.html', file: 'index.html', type: 'text/html; charset=utf-8' },
    { route: '/app.js', file: 'app.js', type: 'text/javascript; charset=utf-8' },
    { route: '/styles.css', file: 'styles.css', type: 'text/css; charset=utf-8' },
    { route: '/favicon.svg', file: 'images/favicon.svg', type: 'image/svg+xml; charset=utf-8' },
  ];
  for (const asset of staticRoots) {
    app.get(asset.route, async (_request, reply) => {
      let content: Buffer;
      try {
        content = readFileSync(join(config.publicDir, asset.file));
      } catch {
        throw new HttpError(404, 'NOT_FOUND', '静态资源不存在');
      }
      return reply.type(asset.type).header('Cache-Control', 'public, max-age=300').send(content);
    });
  }

  app.get('/images/:file', async (request, reply) => {
    const params = request.params as { file?: string };
    const file = params.file ?? '';
    if (!ALLOWED_IMAGES.has(file)) throw new HttpError(404, 'NOT_FOUND', '图片不存在');
    let content: Buffer;
    try {
      content = readFileSync(join(config.publicDir, 'images', file));
    } catch {
      throw new HttpError(404, 'NOT_FOUND', '图片不存在');
    }
    return reply.type('image/svg+xml; charset=utf-8').header('Cache-Control', 'public, max-age=3600').send(content);
  });

  let sweepTimer: NodeJS.Timeout | null = null;
  if (config.sweepIntervalMs > 0) {
    sweepTimer = setInterval(() => {
      try {
        const expired = service.expireDueOrders();
        if (expired > 0) app.log.info({ event: 'order_sweep', expired }, 'expired unpaid orders released');
      } catch (error) {
        app.log.error({ event: 'order_sweep_error', err: error }, 'order sweep failed');
      }
    }, config.sweepIntervalMs);
    sweepTimer.unref();
  }

  metrics.refreshGauges(service);

  app.addHook('onClose', async () => {
    if (sweepTimer) clearInterval(sweepTimer);
    metrics.dispose();
    try {
      db.close();
    } catch {
      // 已关闭
    }
  });

  return app;
}
