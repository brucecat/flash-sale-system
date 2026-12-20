import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../errors.js';
import type { RouteContext } from '../http.js';

function secureTokenEquals(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function registerOpsRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.get('/api/health', async (_request, reply) => {
    const time = ctx.now();
    try {
      ctx.db.prepare('SELECT 1 AS ok').get();
      return reply.code(200).send({
        status: 'ok',
        db: 'ok',
        time,
        uptimeSeconds: Math.max(0, Math.round((Date.now() - ctx.startedAt) / 1000)),
        version: ctx.version,
      });
    } catch {
      return reply.code(503).send({
        status: 'degraded',
        db: 'error',
        time,
        uptimeSeconds: Math.max(0, Math.round((Date.now() - ctx.startedAt) / 1000)),
        version: ctx.version,
      });
    }
  });

  app.get('/api/ready', async (_request, reply) => {
    try {
      ctx.db.prepare('SELECT 1 AS ok').get();
      return reply.code(200).send({ ready: true, time: ctx.now() });
    } catch {
      return reply.code(503).send({ ready: false, time: ctx.now() });
    }
  });

  app.get('/metrics', async (request, reply) => {
    if (ctx.config.metricsToken) {
      const authorization = request.headers.authorization ?? '';
      if (!secureTokenEquals(authorization, `Bearer ${ctx.config.metricsToken}`)) {
        throw new HttpError(401, 'AUTH_REQUIRED', '指标接口凭证不正确');
      }
    }
    ctx.metrics.refreshGauges(ctx.service);
    const body = await ctx.metrics.registry.metrics();
    return reply.header('Content-Type', ctx.metrics.registry.contentType).code(200).send(body);
  });
}
