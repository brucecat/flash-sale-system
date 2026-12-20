import type { FastifyInstance } from 'fastify';
import { requireAdmin, readJsonObject, type RouteContext } from '../http.js';
import { HttpError } from '../errors.js';

export function registerAdminRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.get('/api/admin/overview', async (request) => {
    requireAdmin(request);
    return ctx.service.getAdminOverview();
  });

  app.post('/api/admin/activities', async (request, reply) => {
    const admin = requireAdmin(request);
    const body = readJsonObject(request);
    const activity = ctx.service.createActivity(admin.id, body, request.id);
    return reply.code(201).send({ activity });
  });

  app.get('/api/admin/observability', async (request) => {
    requireAdmin(request);
    const memory = process.memoryUsage();
    const snapshot = ctx.metrics.snapshot(ctx.service);
    return {
      capturedAt: ctx.now(),
      serverTime: ctx.now(),
      uptimeSeconds: Math.round((Date.now() - ctx.startedAt) / 10) / 100,
      version: ctx.version,
      process: {
        pid: process.pid,
        nodeVersion: process.version,
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
      },
      snapshot,
      auditLogs: ctx.service.listAuditLogs(20),
      metricsEndpoint: '/metrics',
    };
  });

  app.get('/api/admin/audit-logs', async (request) => {
    requireAdmin(request);
    const query = request.query as { limit?: string };
    let limit = 20;
    if (query.limit !== undefined) {
      if (!/^\d+$/.test(query.limit) || Number(query.limit) < 1 || Number(query.limit) > 100) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'limit 需为 1–100 的整数');
      }
      limit = Number(query.limit);
    }
    return { logs: ctx.service.listAuditLogs(limit) };
  });
}
