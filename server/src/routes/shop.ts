import type { FastifyInstance } from 'fastify';
import { HttpError } from '../errors.js';
import {
  applyRateLimitHeaders,
  parsePositiveInt,
  readJsonObject,
  requireUser,
  sendRateLimited,
  type RouteContext,
} from '../http.js';

export function registerShopRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.get('/api/activities', async (request) => ({
    activities: ctx.service.listActivities(request.authUser?.id ?? null),
    serverTime: ctx.now(),
  }));

  app.get('/api/activities/:id', async (request) => {
    const params = request.params as { id?: string };
    const activityId = parsePositiveInt(params.id);
    if (activityId === null) throw new HttpError(400, 'VALIDATION_ERROR', '活动编号不正确');
    return { activity: ctx.service.getActivity(activityId, request.authUser?.id ?? null) };
  });

  app.post('/api/activities/:id/orders', async (request, reply) => {
    const user = requireUser(request);
    const limited = ctx.orderLimiter.hit(`user:${user.id}`, ctx.now());
    applyRateLimitHeaders(reply, limited, ctx.now());
    if (!limited.allowed) return sendRateLimited(reply, limited, 'order', ctx.metrics);
    const params = request.params as { id?: string };
    const activityId = parsePositiveInt(params.id);
    if (activityId === null) throw new HttpError(400, 'VALIDATION_ERROR', '活动编号不正确');
    const body = readJsonObject(request, true);
    const headerKey = request.headers['idempotency-key'];
    const idempotencyKey: unknown = headerKey === undefined ? undefined : headerKey;
    const result = ctx.service.createOrder(user.id, activityId, body.quantity, idempotencyKey);
    return reply.code(result.replayed ? 200 : 201).send({ order: result.order, replayed: result.replayed });
  });

  app.get('/api/orders', async (request) => {
    const user = requireUser(request);
    return { orders: ctx.service.listOrders(user.id) };
  });

  app.post('/api/orders/:orderNo/pay', async (request) => {
    const user = requireUser(request);
    const params = request.params as { orderNo?: string };
    if (!params.orderNo) throw new HttpError(400, 'VALIDATION_ERROR', '订单号不正确');
    const result = ctx.service.payOrder(user.id, params.orderNo);
    return { order: result.order, replayed: result.replayed };
  });
}
