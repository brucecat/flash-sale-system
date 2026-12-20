import type { FastifyReply, FastifyRequest } from 'fastify';
import type { LimitResult } from './limiter.js';
import type { AppConfig } from './config.js';
import type { FlashSaleService, UserView } from './service.js';
import type { MetricsCollector } from './metrics.js';
import type { AppDb } from './db.js';
import type { FixedWindowLimiter } from './limiter.js';
import { HttpError } from './errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    traceId: string;
    authToken: string | null;
    authUser: UserView | null;
    metricsStart: bigint;
    skipHttpMetrics: boolean;
  }
}

export interface RouteContext {
  db: AppDb;
  config: AppConfig;
  service: FlashSaleService;
  metrics: MetricsCollector;
  authLimiter: FixedWindowLimiter;
  orderLimiter: FixedWindowLimiter;
  now: () => number;
  version: string;
  startedAt: number;
}

export const SESSION_COOKIE = 'fs_session';

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const segment of header.split(';')) {
    const index = segment.indexOf('=');
    if (index < 0) continue;
    const key = segment.slice(0, index).trim();
    const value = segment.slice(index + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(value);
    } catch {
      cookies[key] = value;
    }
  }
  return cookies;
}

export function getSessionToken(request: FastifyRequest): string | null {
  return parseCookies(request.headers.cookie)[SESSION_COOKIE] ?? null;
}

export function serializeSessionCookie(token: string, config: AppConfig): string {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(config.sessionTtlMs / 1000)}`,
  ];
  if (config.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(config: AppConfig): string {
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (config.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

export function requireUser(request: FastifyRequest): UserView {
  if (!request.authUser) throw new HttpError(401, 'AUTH_REQUIRED', '请先登录后再继续');
  return request.authUser;
}

export function requireAdmin(request: FastifyRequest): UserView {
  const user = requireUser(request);
  if (user.role !== 'ADMIN') throw new HttpError(403, 'FORBIDDEN', '这个账号没有运营权限');
  return user;
}

export function applyRateLimitHeaders(reply: FastifyReply, result: LimitResult, now: number = Date.now()): void {
  reply.header('RateLimit-Limit', String(result.limit));
  reply.header('RateLimit-Remaining', String(result.remaining));
  reply.header('RateLimit-Reset', String(Math.max(1, Math.ceil((result.resetAt - now) / 1000))));
}

export function sendRateLimited(reply: FastifyReply, result: LimitResult, scope: 'auth' | 'order', metrics: MetricsCollector): never {
  metrics.rateLimit(scope);
  reply.header('Retry-After', String(result.retryAfterSeconds));
  throw new HttpError(429, 'RATE_LIMITED', '操作太频繁了，请稍等片刻再试', {
    retryAfterSeconds: result.retryAfterSeconds,
  });
}

export function parsePositiveInt(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return null;
  return parsed;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readJsonObject(request: FastifyRequest, allowEmpty: boolean = false): Record<string, unknown> {
  const body: unknown = request.body;
  if (body === undefined || body === null) {
    if (allowEmpty) return {};
    throw new HttpError(400, 'VALIDATION_ERROR', '请提交 JSON 请求体');
  }
  if (!isPlainObject(body)) throw new HttpError(400, 'VALIDATION_ERROR', '请求体格式不正确');
  return body;
}
