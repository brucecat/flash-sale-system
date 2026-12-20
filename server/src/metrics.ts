import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import type { FlashSaleService, ServiceObserver } from './service.js';

export interface HttpSample {
  at: number;
  requestId: string;
  traceId: string;
  method: string;
  route: string;
  statusCode: number;
  durationMs: number;
  userId: number | null;
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index]!;
}

function round(value: number, digits: number = 2): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

export class MetricsCollector implements ServiceObserver {
  readonly registry: Registry;
  private readonly httpRequests: Counter<'method' | 'route' | 'status_code'>;
  private readonly httpDuration: Histogram<'method' | 'route' | 'status_code'>;
  private readonly httpInFlight: Gauge;
  private readonly rateLimited: Counter<'scope'>;
  private readonly ordersCreated: Counter<'result'>;
  private readonly paymentOutcomes: Counter<'result'>;
  private readonly ordersExpired: Counter;
  private readonly stockReleasedUnits: Counter;
  private readonly activityStock: Gauge<'activity_id'>;
  private readonly inventoryViolations: Gauge;
  private readonly overduePendingOrders: Gauge;
  private readonly appInfo: Gauge<'version' | 'node_version'>;

  private inFlight = 0;
  private totalRequests = 0;
  private readonly statusFamilies: Record<string, number> = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, other: 0 };
  private readonly statusCodes: Record<string, number> = {};
  private readonly recentRequests: HttpSample[] = [];
  private readonly latencySamples: number[] = [];
  private readonly orderOutcomes: Record<string, number> = {};
  private readonly paymentResults: Record<string, number> = {};
  private rateLimitedTotal = 0;
  private expiredOrders = 0;
  private releasedUnits = 0;
  private createdActivities = 0;

  constructor(version: string) {
    this.registry = new Registry();
    collectDefaultMetrics({ register: this.registry });
    this.httpRequests = new Counter({
      name: 'flashdrop_http_requests_total',
      help: 'HTTP 请求总数（按方法、路由模板、状态码）',
      labelNames: ['method', 'route', 'status_code'],
      registers: [this.registry],
    });
    this.httpDuration = new Histogram({
      name: 'flashdrop_http_request_duration_seconds',
      help: 'HTTP 请求耗时秒数（按方法、路由模板、状态码）',
      labelNames: ['method', 'route', 'status_code'],
      buckets: [0.002, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });
    this.httpInFlight = new Gauge({
      name: 'flashdrop_http_requests_in_flight',
      help: '当前正在处理的 HTTP 请求数',
      registers: [this.registry],
    });
    this.rateLimited = new Counter({
      name: 'flashdrop_rate_limited_total',
      help: '被限流拒绝的请求数（按 auth/order）',
      labelNames: ['scope'],
      registers: [this.registry],
    });
    this.ordersCreated = new Counter({
      name: 'flashdrop_order_attempts_total',
      help: '下单业务结果计数（created/replayed/sold_out 等）',
      labelNames: ['result'],
      registers: [this.registry],
    });
    this.paymentOutcomes = new Counter({
      name: 'flashdrop_payment_attempts_total',
      help: '支付业务结果计数（paid/replayed/expired/not_found）',
      labelNames: ['result'],
      registers: [this.registry],
    });
    this.ordersExpired = new Counter({
      name: 'flashdrop_orders_expired_total',
      help: '到期转为 EXPIRED 的订单数',
      registers: [this.registry],
    });
    this.stockReleasedUnits = new Counter({
      name: 'flashdrop_stock_released_units_total',
      help: '超时订单累计释放的库存件数',
      registers: [this.registry],
    });
    this.activityStock = new Gauge({
      name: 'flashdrop_activity_stock_remaining',
      help: '各秒杀活动当前可售库存件数',
      labelNames: ['activity_id'],
      registers: [this.registry],
    });
    this.inventoryViolations = new Gauge({
      name: 'flashdrop_inventory_invariant_violations',
      help: '违反 可售 + 锁定 + 已支付 = 总库存 的活动数',
      registers: [this.registry],
    });
    this.overduePendingOrders = new Gauge({
      name: 'flashdrop_overdue_pending_orders',
      help: '已到支付截止时间但尚未转为 EXPIRED 的订单数',
      registers: [this.registry],
    });
    this.appInfo = new Gauge({
      name: 'flashdrop_app_info',
      help: '应用版本与运行环境信息',
      labelNames: ['version', 'node_version'],
      registers: [this.registry],
    });
    this.appInfo.set({ version, node_version: process.version }, 1);
  }

  dispose(): void {
    this.registry.clear();
  }

  httpStart(): void {
    this.inFlight += 1;
    this.httpInFlight.set(this.inFlight);
  }

  httpFinish(sample: HttpSample): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.httpInFlight.set(this.inFlight);
    const statusCode = String(sample.statusCode);
    const labels = { method: sample.method, route: sample.route, status_code: statusCode };
    this.httpRequests.inc(labels);
    this.httpDuration.observe(labels, sample.durationMs / 1000);
    this.totalRequests += 1;
    const family = `${Math.floor(sample.statusCode / 100)}xx`;
    this.statusFamilies[family] = (this.statusFamilies[family] ?? 0) + 1;
    this.statusCodes[statusCode] = (this.statusCodes[statusCode] ?? 0) + 1;
    this.recentRequests.push(sample);
    if (this.recentRequests.length > 50) this.recentRequests.shift();
    this.latencySamples.push(sample.durationMs);
    if (this.latencySamples.length > 5000) this.latencySamples.shift();
  }

  rateLimit(scope: 'auth' | 'order'): void {
    this.rateLimited.inc({ scope });
    this.rateLimitedTotal += 1;
  }

  orderOutcome(result: string): void {
    this.ordersCreated.inc({ result });
    this.orderOutcomes[result] = (this.orderOutcomes[result] ?? 0) + 1;
  }

  paymentOutcome(result: string): void {
    this.paymentOutcomes.inc({ result });
    this.paymentResults[result] = (this.paymentResults[result] ?? 0) + 1;
  }

  orderExpired(units: number): void {
    this.expiredOrders += 1;
    this.releasedUnits += units;
    this.ordersExpired.inc();
    this.stockReleasedUnits.inc(units);
  }

  activityCreated(): void {
    this.createdActivities += 1;
  }

  refreshGauges(service: FlashSaleService): ReturnType<FlashSaleService['integritySnapshot']> {
    const stock = service.listStockByActivity();
    this.activityStock.reset();
    for (const row of stock) this.activityStock.set({ activity_id: String(row.activityId) }, row.remainingStock);
    const integrity = service.integritySnapshot();
    this.inventoryViolations.set(integrity.inventoryViolations);
    this.overduePendingOrders.set(integrity.overduePendingOrders);
    return integrity;
  }

  snapshot(service: FlashSaleService): {
    totals: { requests: number; inFlight: number; rateLimited: number };
    statusFamilies: Record<string, number>;
    statusCodes: Record<string, number>;
    latencyMs: { p50: number; p95: number; p99: number; sampleCount: number };
    orderOutcomes: Record<string, number>;
    paymentOutcomes: Record<string, number>;
    expiredOrders: number;
    releasedUnits: number;
    createdActivities: number;
    recentRequests: HttpSample[];
    integrity: ReturnType<FlashSaleService['integritySnapshot']>;
  } {
    const sorted = [...this.latencySamples].sort((a, b) => a - b);
    const integrity = this.refreshGauges(service);
    return {
      totals: { requests: this.totalRequests, inFlight: this.inFlight, rateLimited: this.rateLimitedTotal },
      statusFamilies: { ...this.statusFamilies },
      statusCodes: { ...this.statusCodes },
      latencyMs: {
        p50: round(percentile(sorted, 0.5)),
        p95: round(percentile(sorted, 0.95)),
        p99: round(percentile(sorted, 0.99)),
        sampleCount: sorted.length,
      },
      orderOutcomes: { ...this.orderOutcomes },
      paymentOutcomes: { ...this.paymentResults },
      expiredOrders: this.expiredOrders,
      releasedUnits: this.releasedUnits,
      createdActivities: this.createdActivities,
      recentRequests: this.recentRequests.slice(-30).reverse(),
      integrity,
    };
  }
}
