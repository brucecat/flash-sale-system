import { randomBytes, randomUUID } from 'node:crypto';
import { allRows, getRow, runSql, txImmediate, type AppDb } from './db.js';
import { HttpError } from './errors.js';
import {
  createSessionToken,
  hashPassword,
  hashToken,
  isValidIdempotencyKey,
  normalizeEmail,
  validateName,
  validatePassword,
  verifyPassword,
} from './security.js';

const DUMMY_PASSWORD_HASH =
  'scrypt$16384$8$1$30cb948649a552645f8ac599c81ce04d$83401e3b31423544299ad56d8ed7fe402452bd8d2b7fa000f85cfb179d44523207f4322780cec370a26c8bb361cd1e0ed25cc69652ab05ff1b2870c0f1950808';

export type Role = 'CUSTOMER' | 'ADMIN';
export type Phase = 'UPCOMING' | 'ACTIVE' | 'SOLD_OUT' | 'ENDED';
export type OrderStatus = 'PENDING_PAYMENT' | 'PAID' | 'EXPIRED';

export interface UserView {
  id: number;
  email: string;
  name: string;
  role: Role;
}

export interface ProductView {
  id: number;
  name: string;
  subtitle: string;
  description: string;
  category: string;
  imageFile: string;
  originalPriceCents: number;
}

export interface OrderView {
  id: number;
  orderNo: string;
  userId: number;
  flashSaleId: number;
  productId: number;
  productName: string;
  productSubtitle: string;
  productImage: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  status: OrderStatus;
  createdAt: number;
  expiresAt: number;
  paidAt: number | null;
  expiredAt: number | null;
}

export interface ActivityView {
  id: number;
  productId: number;
  product: ProductView;
  salePriceCents: number;
  originalPriceCents: number;
  discountPercent: number;
  totalStock: number;
  remainingStock: number;
  lockedUnits: number;
  paidUnits: number;
  pendingOrders: number;
  paidOrders: number;
  expiredOrders: number;
  gmvCents: number;
  perUserLimit: number;
  startsAt: number;
  endsAt: number;
  createdAt: number;
  phase: Phase;
  claimedPercent: number;
  myOrder: OrderView | null;
}

export interface AdminOverview {
  metrics: {
    gmvCents: number;
    paidOrders: number;
    paidUnits: number;
    pendingOrders: number;
    lockedUnits: number;
    expiredOrders: number;
    totalStock: number;
    sellThroughRatePercent: number;
  };
  activities: ActivityView[];
  recentOrders: Array<OrderView & { buyerName: string }>;
  products: ProductView[];
}

export interface AuditLogView {
  id: number;
  actorUserId: number;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown>;
  requestId: string | null;
  createdAt: number;
}

export interface ServiceObserver {
  orderOutcome(result: string): void;
  paymentOutcome(result: string): void;
  orderExpired(units: number): void;
  activityCreated(): void;
}

const NOOP_OBSERVER: ServiceObserver = {
  orderOutcome: () => undefined,
  paymentOutcome: () => undefined,
  orderExpired: () => undefined,
  activityCreated: () => undefined,
};

export interface ServiceOptions {
  orderTtlMs: number;
  sessionTtlMs: number;
  now?: () => number;
  observer?: ServiceObserver;
}

interface UserRow {
  id: number;
  email: string;
  name: string;
  role: Role;
  password_hash?: string;
}

interface ProductRow {
  id: number;
  name: string;
  subtitle: string;
  description: string;
  category: string;
  image_file: string;
  original_price_cents: number;
}

interface OrderRow {
  id: number;
  order_no: string;
  user_id: number;
  flash_sale_id: number;
  product_id: number;
  product_name: string;
  product_subtitle: string;
  product_image: string;
  quantity: number;
  unit_price_cents: number;
  total_cents: number;
  status: OrderStatus;
  idempotency_key?: string;
  created_at: number;
  expires_at: number;
  paid_at: number | null;
  expired_at: number | null;
  buyer_name?: string;
}

interface SaleJoinRow {
  id: number;
  product_id: number;
  sale_price_cents: number;
  total_stock: number;
  remaining_stock: number;
  per_user_limit: number;
  starts_at: number;
  ends_at: number;
  created_at: number;
  p_name: string;
  p_subtitle: string;
  p_description: string;
  p_category: string;
  p_image_file: string;
  p_original_price_cents: number;
}

interface StatusAggRow {
  flash_sale_id: number;
  status: OrderStatus;
  order_count: number;
  units: number;
  gmv: number;
}

interface AuditRow {
  id: number;
  actor_user_id: number;
  actor_name: string;
  action: string;
  target_type: string;
  target_id: string;
  metadata_json: string;
  request_id: string | null;
  created_at: number;
}

const ORDER_SELECT = `
  SELECT o.id, o.order_no, o.user_id, o.flash_sale_id, o.product_id,
         p.name AS product_name, p.subtitle AS product_subtitle, p.image_file AS product_image,
         o.quantity, o.unit_price_cents, o.total_cents, o.status, o.idempotency_key,
         o.created_at, o.expires_at, o.paid_at, o.expired_at, u.name AS buyer_name
  FROM orders o
  JOIN products p ON p.id = o.product_id
  JOIN users u ON u.id = o.user_id
`;

export function derivePhase(now: number, startsAt: number, endsAt: number, remainingStock: number): Phase {
  if (now >= endsAt) return 'ENDED';
  if (remainingStock <= 0) return 'SOLD_OUT';
  if (now < startsAt) return 'UPCOMING';
  return 'ACTIVE';
}

function orderNoFor(now: number): string {
  const date = new Date(now);
  const ymd = `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`;
  return `FS-${ymd}-${randomBytes(5).toString('hex').toUpperCase()}`;
}

function parseNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return null;
  return value;
}

export class FlashSaleService {
  private readonly db: AppDb;
  private readonly orderTtlMs: number;
  private readonly sessionTtlMs: number;
  private readonly now: () => number;
  private readonly observer: ServiceObserver;

  constructor(db: AppDb, options: ServiceOptions) {
    this.db = db;
    this.orderTtlMs = options.orderTtlMs;
    this.sessionTtlMs = options.sessionTtlMs;
    this.now = options.now ?? Date.now;
    this.observer = options.observer ?? NOOP_OBSERVER;
  }

  private mapUser(row: UserRow): UserView {
    return { id: Number(row.id), email: row.email, name: row.name, role: row.role };
  }

  private mapProduct(row: ProductRow): ProductView {
    return {
      id: Number(row.id),
      name: row.name,
      subtitle: row.subtitle,
      description: row.description,
      category: row.category,
      imageFile: row.image_file,
      originalPriceCents: Number(row.original_price_cents),
    };
  }

  private mapOrder(row: OrderRow): OrderView {
    return {
      id: Number(row.id),
      orderNo: row.order_no,
      userId: Number(row.user_id),
      flashSaleId: Number(row.flash_sale_id),
      productId: Number(row.product_id),
      productName: row.product_name,
      productSubtitle: row.product_subtitle,
      productImage: row.product_image,
      quantity: Number(row.quantity),
      unitPriceCents: Number(row.unit_price_cents),
      totalCents: Number(row.total_cents),
      status: row.status,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      paidAt: row.paid_at === null ? null : Number(row.paid_at),
      expiredAt: row.expired_at === null ? null : Number(row.expired_at),
    };
  }

  private getOrderRowById(id: number): OrderRow | undefined {
    return getRow<OrderRow>(this.db, `${ORDER_SELECT} WHERE o.id = ?`, id);
  }

  private createSession(userId: number, now: number): string {
    const { token, tokenHash } = createSessionToken();
    runSql(
      this.db,
      'INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      tokenHash,
      userId,
      now,
      now + this.sessionTtlMs,
    );
    return token;
  }

  async register(nameInput: unknown, emailInput: unknown, passwordInput: unknown): Promise<{ user: UserView; token: string }> {
    const name = validateName(nameInput);
    if (!name) throw new HttpError(400, 'VALIDATION_ERROR', '昵称长度需为 2–24 个字符，且不能包含控制字符');
    const email = normalizeEmail(emailInput);
    if (!email) throw new HttpError(400, 'VALIDATION_ERROR', '请输入有效的邮箱地址');
    if (!validatePassword(passwordInput)) throw new HttpError(400, 'VALIDATION_ERROR', '密码长度需为 8–72 个字符');
    const duplicate = getRow<UserRow>(this.db, 'SELECT id FROM users WHERE email = ?', email);
    if (duplicate) throw new HttpError(409, 'EMAIL_EXISTS', '这个邮箱已经注册过了');
    const passwordHash = await hashPassword(passwordInput as string);
    const now = this.now();
    try {
      return txImmediate(this.db, () => {
        const again = getRow<UserRow>(this.db, 'SELECT id FROM users WHERE email = ?', email);
        if (again) throw new HttpError(409, 'EMAIL_EXISTS', '这个邮箱已经注册过了');
        const inserted = runSql(
          this.db,
          'INSERT INTO users(email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
          email,
          name,
          passwordHash,
          'CUSTOMER',
          now,
        );
        const token = this.createSession(inserted.lastInsertRowid, now);
        const row = getRow<UserRow>(this.db, 'SELECT id, email, name, role FROM users WHERE id = ?', inserted.lastInsertRowid)!;
        return { user: this.mapUser(row), token };
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (String((error as Error).message).includes('UNIQUE constraint failed: users.email')) {
        throw new HttpError(409, 'EMAIL_EXISTS', '这个邮箱已经注册过了');
      }
      throw error;
    }
  }

  async login(emailInput: unknown, passwordInput: unknown): Promise<{ user: UserView; token: string }> {
    const email = normalizeEmail(emailInput);
    const password = typeof passwordInput === 'string' ? passwordInput : '';
    const row = email
      ? getRow<UserRow>(this.db, 'SELECT id, email, name, role, password_hash FROM users WHERE email = ?', email)
      : undefined;
    const valid = await verifyPassword(password, row?.password_hash ?? DUMMY_PASSWORD_HASH);
    if (!row || !valid) throw new HttpError(401, 'INVALID_CREDENTIALS', '邮箱或密码不正确');
    const now = this.now();
    const token = txImmediate(this.db, () => this.createSession(Number(row.id), now));
    return { user: this.mapUser(row), token };
  }

  sessionUser(token: string | undefined | null, now: number = this.now()): UserView | null {
    if (!token) return null;
    const tokenHash = hashToken(token);
    const row = getRow<UserRow & { expires_at: number }>(
      this.db,
      `SELECT u.id, u.email, u.name, u.role, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
      tokenHash,
    );
    if (!row) return null;
    if (Number(row.expires_at) <= now) {
      runSql(this.db, 'DELETE FROM sessions WHERE token_hash = ?', tokenHash);
      return null;
    }
    return this.mapUser(row);
  }

  logout(token: string | undefined | null): void {
    if (!token) return;
    runSql(this.db, 'DELETE FROM sessions WHERE token_hash = ?', hashToken(token));
  }

  /**
   * 清理到期未支付订单并回补库存。条件更新确保每条订单最多释放一次。
   * @returns 本次实际转为 EXPIRED 的订单数量
   */
  expireDueOrders(now: number = this.now(), limit: number = 500): number {
    const due = allRows<{ id: number; flash_sale_id: number; quantity: number }>(
      this.db,
      `SELECT id, flash_sale_id, quantity FROM orders
       WHERE status = 'PENDING_PAYMENT' AND expires_at <= ?
       ORDER BY expires_at ASC, id ASC LIMIT ?`,
      now,
      limit,
    );
    if (due.length === 0) return 0;
    let expiredCount = 0;
    let releasedUnits = 0;
    txImmediate(this.db, () => {
      for (const order of due) {
        const changed = runSql(
          this.db,
          `UPDATE orders SET status = 'EXPIRED', expired_at = expires_at
           WHERE id = ? AND status = 'PENDING_PAYMENT' AND expires_at <= ?`,
          order.id,
          now,
        );
        if (changed.changes === 1) {
          runSql(
            this.db,
            `UPDATE flash_sales
             SET remaining_stock = MIN(total_stock, remaining_stock + ?)
             WHERE id = ?`,
            order.quantity,
            order.flash_sale_id,
          );
          expiredCount += 1;
          releasedUnits += Number(order.quantity);
        }
      }
    });
    if (releasedUnits > 0) this.observer.orderExpired(releasedUnits);
    return expiredCount;
  }

  private buildActivities(now: number, userId?: number | null): ActivityView[] {
    const sales = allRows<SaleJoinRow>(
      this.db,
      `SELECT fs.id, fs.product_id, fs.sale_price_cents, fs.total_stock, fs.remaining_stock,
              fs.per_user_limit, fs.starts_at, fs.ends_at, fs.created_at,
              p.name AS p_name, p.subtitle AS p_subtitle, p.description AS p_description,
              p.category AS p_category, p.image_file AS p_image_file,
              p.original_price_cents AS p_original_price_cents
       FROM flash_sales fs JOIN products p ON p.id = fs.product_id
       ORDER BY fs.id ASC`,
    );
    const aggregates = allRows<StatusAggRow>(
      this.db,
      `SELECT flash_sale_id, status, COUNT(*) AS order_count,
              COALESCE(SUM(quantity), 0) AS units, COALESCE(SUM(total_cents), 0) AS gmv
       FROM orders GROUP BY flash_sale_id, status`,
    );
    type Agg = { units: number; orders: number; gmv: number };
    const aggMap = new Map<string, Agg>();
    for (const row of aggregates) {
      aggMap.set(`${row.flash_sale_id}:${row.status}`, {
        units: Number(row.units),
        orders: Number(row.order_count),
        gmv: Number(row.gmv),
      });
    }
    const myOrders = new Map<number, OrderView>();
    if (userId) {
      const rows = allRows<OrderRow>(
        this.db,
        `${ORDER_SELECT} WHERE o.user_id = ? ORDER BY o.created_at DESC, o.id DESC`,
        userId,
      );
      for (const row of rows) myOrders.set(Number(row.flash_sale_id), this.mapOrder(row));
    }
    return sales.map((sale) => {
      const id = Number(sale.id);
      const paid = aggMap.get(`${id}:PAID`) ?? { units: 0, orders: 0, gmv: 0 };
      const pending = aggMap.get(`${id}:PENDING_PAYMENT`) ?? { units: 0, orders: 0, gmv: 0 };
      const expired = aggMap.get(`${id}:EXPIRED`) ?? { units: 0, orders: 0, gmv: 0 };
      const totalStock = Number(sale.total_stock);
      const remainingStock = Number(sale.remaining_stock);
      const salePriceCents = Number(sale.sale_price_cents);
      const originalPriceCents = Number(sale.p_original_price_cents);
      return {
        id,
        productId: Number(sale.product_id),
        product: {
          id: Number(sale.product_id),
          name: sale.p_name,
          subtitle: sale.p_subtitle,
          description: sale.p_description,
          category: sale.p_category,
          imageFile: sale.p_image_file,
          originalPriceCents,
        },
        salePriceCents,
        originalPriceCents,
        discountPercent: Math.round((1 - salePriceCents / originalPriceCents) * 100),
        totalStock,
        remainingStock,
        lockedUnits: pending.units,
        paidUnits: paid.units,
        pendingOrders: pending.orders,
        paidOrders: paid.orders,
        expiredOrders: expired.orders,
        gmvCents: paid.gmv,
        perUserLimit: Number(sale.per_user_limit),
        startsAt: Number(sale.starts_at),
        endsAt: Number(sale.ends_at),
        createdAt: Number(sale.created_at),
        phase: derivePhase(now, Number(sale.starts_at), Number(sale.ends_at), remainingStock),
        claimedPercent: totalStock > 0 ? Math.round(((totalStock - remainingStock) / totalStock) * 1000) / 10 : 0,
        myOrder: myOrders.get(id) ?? null,
      };
    });
  }

  listActivities(userId: number | null = null): ActivityView[] {
    const now = this.now();
    this.expireDueOrders(now);
    return this.buildActivities(now, userId);
  }

  getActivity(activityId: number, userId: number | null = null): ActivityView {
    const now = this.now();
    this.expireDueOrders(now);
    const activity = this.buildActivities(now, userId).find((item) => item.id === activityId);
    if (!activity) throw new HttpError(404, 'NOT_FOUND', '秒杀活动不存在');
    return activity;
  }

  private failOrder(result: string, status: number, code: string, message: string, details?: unknown): never {
    this.observer.orderOutcome(result);
    throw new HttpError(status, code, message, details);
  }

  createOrder(
    userId: number,
    flashSaleId: number,
    quantityInput: unknown = undefined,
    idempotencyInput?: unknown,
  ): { order: OrderView; replayed: boolean } {
    const quantity = quantityInput === undefined ? 1 : quantityInput;
    if (parseNumber(quantity) === null || (quantity as number) < 1) {
      this.failOrder('validation_error', 400, 'VALIDATION_ERROR', '购买数量必须是正整数');
    }
    const qty = quantity as number;
    let idempotencyKey: string;
    if (idempotencyInput === undefined || idempotencyInput === null || idempotencyInput === '') {
      idempotencyKey = `srv-${randomUUID()}`;
    } else if (isValidIdempotencyKey(idempotencyInput) && idempotencyInput.trim() !== '') {
      idempotencyKey = idempotencyInput;
    } else {
      this.failOrder('validation_error', 400, 'VALIDATION_ERROR', '幂等键必须为 1–128 个字符，且不能包含控制字符');
    }

    const now = this.now();
    this.expireDueOrders(now);
    try {
      const result = txImmediate(this.db, () => {
        const byKey = getRow<OrderRow>(
          this.db,
          `${ORDER_SELECT} WHERE o.user_id = ? AND o.idempotency_key = ?`,
          userId,
          idempotencyKey,
        );
        if (byKey) {
          if (Number(byKey.flash_sale_id) === flashSaleId && Number(byKey.quantity) === qty) {
            return { order: this.mapOrder(byKey), replayed: true };
          }
          return this.failOrder('idempotency_conflict', 409, 'IDEMPOTENCY_CONFLICT', '这个请求标识已用于其他抢购请求，请重新打开确认弹窗后再试');
        }
        const sale = getRow<SaleJoinRow>(
          this.db,
          `SELECT fs.id, fs.product_id, fs.sale_price_cents, fs.total_stock, fs.remaining_stock,
                  fs.per_user_limit, fs.starts_at, fs.ends_at, fs.created_at,
                  p.name AS p_name, p.subtitle AS p_subtitle, p.description AS p_description,
                  p.category AS p_category, p.image_file AS p_image_file,
                  p.original_price_cents AS p_original_price_cents
           FROM flash_sales fs JOIN products p ON p.id = fs.product_id WHERE fs.id = ?`,
          flashSaleId,
        );
        if (!sale) return this.failOrder('not_found', 404, 'NOT_FOUND', '秒杀活动不存在');
        if (now < Number(sale.starts_at)) {
          return this.failOrder('not_started', 409, 'ACTIVITY_NOT_STARTED', '活动还未开始，请稍后再来');
        }
        if (now >= Number(sale.ends_at)) {
          return this.failOrder('ended', 409, 'ACTIVITY_ENDED', '这场秒杀已经结束了');
        }
        const already = getRow<OrderRow>(
          this.db,
          `${ORDER_SELECT} WHERE o.user_id = ? AND o.flash_sale_id = ?`,
          userId,
          flashSaleId,
        );
        if (already) {
          return this.failOrder('already_purchased', 409, 'ALREADY_PURCHASED', '你已经拥有这件好物的订单机会了', {
            orderNo: already.order_no,
            status: already.status,
          });
        }
        if (qty > Number(sale.per_user_limit)) {
          return this.failOrder('limit_exceeded', 409, 'LIMIT_EXCEEDED', `这件好物每人限购 ${sale.per_user_limit} 件`, {
            perUserLimit: Number(sale.per_user_limit),
          });
        }
        const changed = runSql(
          this.db,
          `UPDATE flash_sales SET remaining_stock = remaining_stock - ?
           WHERE id = ? AND remaining_stock >= ?`,
          qty,
          flashSaleId,
          qty,
        );
        if (changed.changes !== 1) {
          return this.failOrder('sold_out', 409, 'SOLD_OUT', '这件好物已经被抢光了');
        }
        const expiresAt = now + this.orderTtlMs;
        const inserted = runSql(
          this.db,
          `INSERT INTO orders(order_no, user_id, flash_sale_id, product_id, quantity, unit_price_cents,
                              total_cents, status, idempotency_key, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT', ?, ?, ?)`,
          orderNoFor(now),
          userId,
          flashSaleId,
          Number(sale.product_id),
          qty,
          Number(sale.sale_price_cents),
          qty * Number(sale.sale_price_cents),
          idempotencyKey,
          now,
          expiresAt,
        );
        const order = this.getOrderRowById(inserted.lastInsertRowid)!;
        return { order: this.mapOrder(order), replayed: false };
      });
      this.observer.orderOutcome(result.replayed ? 'replayed' : 'created');
      return result;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      const message = String((error as Error).message);
      if (message.includes('UNIQUE constraint failed')) {
        const byKey = getRow<OrderRow>(
          this.db,
          `${ORDER_SELECT} WHERE o.user_id = ? AND o.idempotency_key = ?`,
          userId,
          idempotencyKey,
        );
        if (byKey) {
          if (Number(byKey.flash_sale_id) === flashSaleId && Number(byKey.quantity) === qty) {
            this.observer.orderOutcome('replayed');
            return { order: this.mapOrder(byKey), replayed: true };
          }
          this.failOrder('idempotency_conflict', 409, 'IDEMPOTENCY_CONFLICT', '这个请求标识已用于其他抢购请求，请重新打开确认弹窗后再试');
        }
        const already = getRow<OrderRow>(
          this.db,
          `${ORDER_SELECT} WHERE o.user_id = ? AND o.flash_sale_id = ?`,
          userId,
          flashSaleId,
        );
        if (already) {
          this.failOrder('already_purchased', 409, 'ALREADY_PURCHASED', '你已经拥有这件好物的订单机会了', {
            orderNo: already.order_no,
            status: already.status,
          });
        }
        this.failOrder('order_conflict', 409, 'ORDER_CONFLICT', '订单创建发生冲突，请使用同一请求标识重试');
      }
      throw error;
    }
  }

  payOrder(userId: number, orderNo: string): { order: OrderView; replayed: boolean } {
    const now = this.now();
    this.expireDueOrders(now);
    try {
      const result = txImmediate(this.db, () => {
        const row = getRow<OrderRow>(this.db, `${ORDER_SELECT} WHERE o.order_no = ? AND o.user_id = ?`, orderNo, userId);
        if (!row) {
          this.observer.paymentOutcome('not_found');
          throw new HttpError(404, 'NOT_FOUND', '订单不存在');
        }
        if (row.status === 'PAID') {
          this.observer.paymentOutcome('replayed');
          return { order: this.mapOrder(row), replayed: true };
        }
        if (row.status === 'EXPIRED' || now >= Number(row.expires_at)) {
          this.observer.paymentOutcome('expired');
          throw new HttpError(409, 'ORDER_EXPIRED', '订单已超过支付时限，库存已释放');
        }
        const changed = runSql(
          this.db,
          `UPDATE orders SET status = 'PAID', paid_at = ?
           WHERE id = ? AND status = 'PENDING_PAYMENT' AND expires_at > ?`,
          now,
          row.id,
          now,
        );
        if (changed.changes !== 1) {
          this.observer.paymentOutcome('expired');
          throw new HttpError(409, 'ORDER_EXPIRED', '订单已超过支付时限，库存已释放');
        }
        const updated = this.getOrderRowById(Number(row.id))!;
        this.observer.paymentOutcome('paid');
        return { order: this.mapOrder(updated), replayed: false };
      });
      return result;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw error;
    }
  }

  listOrders(userId: number): OrderView[] {
    const now = this.now();
    this.expireDueOrders(now);
    const rows = allRows<OrderRow>(
      this.db,
      `${ORDER_SELECT} WHERE o.user_id = ? ORDER BY o.created_at DESC, o.id DESC`,
      userId,
    );
    return rows.map((row) => this.mapOrder(row));
  }

  getAdminOverview(): AdminOverview {
    const now = this.now();
    this.expireDueOrders(now);
    const paid = getRow<{ orders: number; units: number; gmv: number }>(
      this.db,
      `SELECT COUNT(*) AS orders, COALESCE(SUM(quantity), 0) AS units, COALESCE(SUM(total_cents), 0) AS gmv
       FROM orders WHERE status = 'PAID'`,
    )!;
    const pending = getRow<{ orders: number; units: number }>(
      this.db,
      `SELECT COUNT(*) AS orders, COALESCE(SUM(quantity), 0) AS units FROM orders WHERE status = 'PENDING_PAYMENT'`,
    )!;
    const expired = getRow<{ orders: number }>(this.db, `SELECT COUNT(*) AS orders FROM orders WHERE status = 'EXPIRED'`)!;
    const stock = getRow<{ total: number }>(this.db, `SELECT COALESCE(SUM(total_stock), 0) AS total FROM flash_sales`)!;
    const totalStock = Number(stock.total);
    const paidOrders = Number(paid.orders);
    const paidUnits = Number(paid.units);
    const recentRows = allRows<OrderRow>(this.db, `${ORDER_SELECT} ORDER BY o.created_at DESC, o.id DESC LIMIT 8`);
    const products = allRows<ProductRow>(
      this.db,
      'SELECT id, name, subtitle, description, category, image_file, original_price_cents FROM products ORDER BY id',
    ).map((row) => this.mapProduct(row));
    return {
      metrics: {
        gmvCents: Number(paid.gmv),
        paidOrders,
        paidUnits,
        pendingOrders: Number(pending.orders),
        lockedUnits: Number(pending.units),
        expiredOrders: Number(expired.orders),
        totalStock,
        sellThroughRatePercent: totalStock > 0 ? Math.round((paidUnits / totalStock) * 1000) / 10 : 0,
      },
      activities: this.buildActivities(now),
      recentOrders: recentRows.map((row) => ({ ...this.mapOrder(row), buyerName: row.buyer_name ?? '买家' })),
      products,
    };
  }

  private assertAdmin(userId: number): UserRow {
    const user = getRow<UserRow>(this.db, 'SELECT id, email, name, role FROM users WHERE id = ?', userId);
    if (!user || user.role !== 'ADMIN') throw new HttpError(403, 'FORBIDDEN', '没有运营权限');
    return user;
  }

  createActivity(
    adminUserId: number,
    input: Record<string, unknown>,
    requestId: string | null = null,
  ): ActivityView {
    this.assertAdmin(adminUserId);
    const productId = parseNumber(input.productId);
    const salePriceCents = parseNumber(input.salePriceCents);
    const totalStock = parseNumber(input.totalStock);
    const perUserLimit = parseNumber(input.perUserLimit);
    const startsAt = parseNumber(input.startsAt);
    const endsAt = parseNumber(input.endsAt);
    if (productId === null || productId < 1) throw new HttpError(400, 'VALIDATION_ERROR', '请选择有效的活动商品');
    const product = getRow<ProductRow>(
      this.db,
      'SELECT id, name, subtitle, description, category, image_file, original_price_cents FROM products WHERE id = ?',
      productId,
    );
    if (!product) throw new HttpError(404, 'NOT_FOUND', '所选商品不存在');
    if (salePriceCents === null || salePriceCents <= 0) throw new HttpError(400, 'VALIDATION_ERROR', '秒杀价必须大于 0');
    if (salePriceCents >= Number(product.original_price_cents)) {
      throw new HttpError(400, 'VALIDATION_ERROR', '秒杀价必须低于商品原价');
    }
    if (totalStock === null || totalStock < 1 || totalStock > 100_000) {
      throw new HttpError(400, 'VALIDATION_ERROR', '秒杀库存需为 1–100000 的整数');
    }
    if (perUserLimit === null || perUserLimit < 1 || perUserLimit > 20) {
      throw new HttpError(400, 'VALIDATION_ERROR', '每人限购需为 1–20 的整数');
    }
    const now = this.now();
    if (startsAt === null || endsAt === null || startsAt < 0) {
      throw new HttpError(400, 'VALIDATION_ERROR', '活动时间格式不正确');
    }
    if (endsAt <= startsAt) throw new HttpError(400, 'VALIDATION_ERROR', '结束时间必须晚于开始时间');
    if (endsAt <= now) throw new HttpError(400, 'VALIDATION_ERROR', '结束时间必须晚于当前时间');

    const createdId = txImmediate(this.db, () => {
      const inserted = runSql(
        this.db,
        `INSERT INTO flash_sales(product_id, sale_price_cents, total_stock, remaining_stock, per_user_limit, starts_at, ends_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        productId,
        salePriceCents,
        totalStock,
        totalStock,
        perUserLimit,
        startsAt,
        endsAt,
        now,
      );
      runSql(
        this.db,
        `INSERT INTO audit_logs(actor_user_id, action, target_type, target_id, metadata_json, request_id, created_at)
         VALUES (?, 'ACTIVITY_CREATED', 'FLASH_SALE', ?, ?, ?, ?)`,
        adminUserId,
        String(inserted.lastInsertRowid),
        JSON.stringify({
          productId,
          productName: product.name,
          salePriceCents,
          totalStock,
          perUserLimit,
          startsAt,
          endsAt,
        }),
        requestId,
        now,
      );
      return inserted.lastInsertRowid;
    });
    this.observer.activityCreated();
    return this.buildActivities(now).find((item) => item.id === createdId)!;
  }

  listAuditLogs(limit: number = 20): AuditLogView[] {
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = allRows<AuditRow>(
      this.db,
      `SELECT a.id, a.actor_user_id, u.name AS actor_name, a.action, a.target_type, a.target_id,
              a.metadata_json, a.request_id, a.created_at
       FROM audit_logs a JOIN users u ON u.id = a.actor_user_id
       ORDER BY a.id DESC LIMIT ?`,
      safeLimit,
    );
    return rows.map((row) => {
      let metadata: Record<string, unknown> = {};
      try {
        metadata = JSON.parse(row.metadata_json) as Record<string, unknown>;
      } catch {
        metadata = {};
      }
      return {
        id: Number(row.id),
        actorUserId: Number(row.actor_user_id),
        actorName: row.actor_name,
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        metadata,
        requestId: row.request_id,
        createdAt: Number(row.created_at),
      };
    });
  }

  integritySnapshot(): {
    inventoryViolations: number;
    overduePendingOrders: number;
    totalRemainingStock: number;
    pendingOrders: number;
  } {
    const now = this.now();
    const violations = getRow<{ count: number }>(
      this.db,
      `SELECT COUNT(*) AS count FROM flash_sales fs
       WHERE fs.remaining_stock < 0 OR fs.remaining_stock > fs.total_stock
          OR fs.remaining_stock + COALESCE((
               SELECT SUM(o.quantity) FROM orders o
               WHERE o.flash_sale_id = fs.id AND o.status IN ('PENDING_PAYMENT', 'PAID')
             ), 0) <> fs.total_stock`,
    )!;
    const overdue = getRow<{ count: number }>(
      this.db,
      `SELECT COUNT(*) AS count FROM orders WHERE status = 'PENDING_PAYMENT' AND expires_at <= ?`,
      now,
    )!;
    const inventory = getRow<{ remaining: number; pending: number }>(
      this.db,
      `SELECT COALESCE((SELECT SUM(remaining_stock) FROM flash_sales), 0) AS remaining,
              COALESCE((SELECT COUNT(*) FROM orders WHERE status = 'PENDING_PAYMENT'), 0) AS pending`,
    )!;
    return {
      inventoryViolations: Number(violations.count),
      overduePendingOrders: Number(overdue.count),
      totalRemainingStock: Number(inventory.remaining),
      pendingOrders: Number(inventory.pending),
    };
  }

  listStockByActivity(): Array<{ activityId: number; remainingStock: number; totalStock: number }> {
    const rows = allRows<{ id: number; remaining_stock: number; total_stock: number }>(
      this.db,
      'SELECT id, remaining_stock, total_stock FROM flash_sales ORDER BY id',
    );
    return rows.map((row) => ({
      activityId: Number(row.id),
      remainingStock: Number(row.remaining_stock),
      totalStock: Number(row.total_stock),
    }));
  }
}
