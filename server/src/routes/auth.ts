import type { FastifyInstance } from 'fastify';
import {
  applyRateLimitHeaders,
  clearSessionCookie,
  readJsonObject,
  sendRateLimited,
  serializeSessionCookie,
  type RouteContext,
} from '../http.js';

export function registerAuthRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.post('/api/auth/register', async (request, reply) => {
    const limited = ctx.authLimiter.hit(`ip:${request.ip}`, ctx.now());
    applyRateLimitHeaders(reply, limited, ctx.now());
    if (!limited.allowed) return sendRateLimited(reply, limited, 'auth', ctx.metrics);
    const body = readJsonObject(request);
    const result = await ctx.service.register(body.name, body.email, body.password);
    reply.header('Set-Cookie', serializeSessionCookie(result.token, ctx.config));
    return reply.code(201).send({ user: result.user });
  });

  app.post('/api/auth/login', async (request, reply) => {
    const limited = ctx.authLimiter.hit(`ip:${request.ip}`, ctx.now());
    applyRateLimitHeaders(reply, limited, ctx.now());
    if (!limited.allowed) return sendRateLimited(reply, limited, 'auth', ctx.metrics);
    const body = readJsonObject(request);
    const result = await ctx.service.login(body.email, body.password);
    reply.header('Set-Cookie', serializeSessionCookie(result.token, ctx.config));
    return reply.code(200).send({ user: result.user });
  });

  app.post('/api/auth/logout', async (request, reply) => {
    ctx.service.logout(request.authToken);
    reply.header('Set-Cookie', clearSessionCookie(ctx.config));
    return reply.code(200).send({ ok: true });
  });

  app.get('/api/auth/me', async (request) => ({ user: request.authUser }));
}
