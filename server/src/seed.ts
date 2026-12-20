import { getRow, runSql, txImmediate, type AppDb } from './db.js';
import { hashPassword } from './security.js';

export interface SeedSummary {
  seeded: boolean;
  users: number;
  products: number;
  flashSales: number;
  orders: number;
}

interface SeedUser {
  email: string;
  name: string;
  password: string;
  role: 'CUSTOMER' | 'ADMIN';
}

const PRODUCTS = [
  {
    name: '晨雾咖啡挂耳礼盒',
    subtitle: '晨雾拼配 · 10 包入',
    description: '中浅烘拼配，柑橘与焦糖尾韵。独立氮气锁鲜，在家也能从容冲一杯好咖啡。',
    category: '精品咖啡',
    imageFile: 'coffee.svg',
    originalPriceCents: 12_800,
  },
  {
    name: 'AURA X 头戴式降噪耳机',
    subtitle: '40 小时续航 · 空间音频',
    description: '混合主动降噪与柔软蛋白皮耳罩，通勤、专注与深夜聆听都恰到好处。',
    category: '数码好物',
    imageFile: 'headphones.svg',
    originalPriceCents: 129_900,
  },
  {
    name: '栖木包豪斯阅读台灯',
    subtitle: '胡桃木底座 · 暖光护眼',
    description: '几何金属灯臂搭配胡桃木底座，无频闪暖光，为书桌留一盏安静的灯。',
    category: '家居美学',
    imageFile: 'lamp.svg',
    originalPriceCents: 39_900,
  },
  {
    name: '午后厚乳拿铁茶点礼盒',
    subtitle: '冷萃厚乳 · 手工曲奇',
    description: '冷萃咖啡液、厚乳与海盐黄油曲奇的下午茶组合，轻松复刻咖啡馆时刻。',
    category: '风味茶点',
    imageFile: 'latte.svg',
    originalPriceCents: 10_800,
  },
  {
    name: '旷野雪松琥珀香氛蜡烛',
    subtitle: '天然大豆蜡 · 180g',
    description: '雪松、琥珀与一丝苔藓，点燃后像走进雨后森林里的一间木屋。',
    category: '香氛个护',
    imageFile: 'candle.svg',
    originalPriceCents: 22_900,
  },
] as const;

const BUYER_COUNT = 60;
const BUYER_PASSWORD = 'Buyer@12345';

function buildUsers(): SeedUser[] {
  const users: SeedUser[] = [];
  for (let index = 1; index <= BUYER_COUNT; index += 1) {
    const padded = String(index).padStart(2, '0');
    users.push({
      email: `buyer${padded}@flashdrop.local`,
      name: `演示买家${padded}`,
      password: BUYER_PASSWORD,
      role: 'CUSTOMER',
    });
  }
  users.push({ email: 'demo@flashdrop.local', name: '小满', password: 'Demo@12345', role: 'CUSTOMER' });
  users.push({ email: 'admin@flashdrop.local', name: '运营官', password: 'Admin@12345', role: 'ADMIN' });
  return users;
}

export function countSeed(db: AppDb): Omit<SeedSummary, 'seeded'> {
  const counts = getRow<{ users: number; products: number; flashSales: number; orders: number }>(
    db,
    `SELECT (SELECT COUNT(*) FROM users) AS users,
            (SELECT COUNT(*) FROM products) AS products,
            (SELECT COUNT(*) FROM flash_sales) AS flashSales,
            (SELECT COUNT(*) FROM orders) AS orders`,
  );
  return {
    users: Number(counts?.users ?? 0),
    products: Number(counts?.products ?? 0),
    flashSales: Number(counts?.flashSales ?? 0),
    orders: Number(counts?.orders ?? 0),
  };
}

/**
 * 写入与文档一致的演示数据：62 用户、5 商品、5 活动、137 笔已支付订单，
 * GMV 4,675,300 分，总库存 400 件。订单全部落在已开抢/已抢光活动且时间窗合法。
 */
export async function seedDemo(db: AppDb, now: number = Date.now()): Promise<SeedSummary> {
  const existing = countSeed(db);
  if (existing.users > 0) return { seeded: false, ...existing };

  const users = buildUsers();
  const passwordHashes = await Promise.all(users.map((user) => hashPassword(user.password)));

  type SeedSale = {
    productId: number;
    salePriceCents: number;
    totalStock: number;
    perUserLimit: number;
    startsAt: number;
    endsAt: number;
    paidOrders: number;
  };

  txImmediate(db, () => {
    const productIds = PRODUCTS.map((product) =>
      runSql(
        db,
        `INSERT INTO products(name, subtitle, description, category, image_file, original_price_cents)
         VALUES (?, ?, ?, ?, ?, ?)`,
        product.name,
        product.subtitle,
        product.description,
        product.category,
        product.imageFile,
        product.originalPriceCents,
      ).lastInsertRowid,
    );

    const sales: SeedSale[] = [
      // 53 * 8900 = 471,700 分
      { productId: productIds[0]!, salePriceCents: 8_900, totalStock: 120, perUserLimit: 2, startsAt: now - 3_600_000, endsAt: now + 6 * 3_600_000, paidOrders: 53 },
      // 54 * 69900 = 3,774,600 分
      { productId: productIds[1]!, salePriceCents: 69_900, totalStock: 100, perUserLimit: 1, startsAt: now - 2_400_000, endsAt: now + 4.5 * 3_600_000, paidOrders: 54 },
      // 即将开场，尚无订单
      { productId: productIds[2]!, salePriceCents: 19_900, totalStock: 60, perUserLimit: 2, startsAt: now + 2 * 3_600_000, endsAt: now + 6 * 3_600_000, paidOrders: 0 },
      // 即将开场，尚无订单
      { productId: productIds[3]!, salePriceCents: 6_900, totalStock: 90, perUserLimit: 3, startsAt: now + 3 * 3_600_000, endsAt: now + 8 * 3_600_000, paidOrders: 0 },
      // 30 * 14300 = 429,000 分；总库存 30 已抢光
      { productId: productIds[4]!, salePriceCents: 14_300, totalStock: 30, perUserLimit: 1, startsAt: now - 3_600_000, endsAt: now + 5 * 3_600_000, paidOrders: 30 },
    ];

    const saleIds = sales.map((sale) =>
      runSql(
        db,
        `INSERT INTO flash_sales(product_id, sale_price_cents, total_stock, remaining_stock, per_user_limit, starts_at, ends_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        sale.productId,
        sale.salePriceCents,
        sale.totalStock,
        sale.totalStock - sale.paidOrders,
        sale.perUserLimit,
        sale.startsAt,
        sale.endsAt,
        now - 7_200_000,
      ).lastInsertRowid,
    );

    const userIds = users.map((user, index) =>
      runSql(
        db,
        'INSERT INTO users(email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
        user.email,
        user.name,
        passwordHashes[index]!,
        user.role,
        now - 7_200_000,
      ).lastInsertRowid,
    );

    let sequence = 0;
    for (let saleIndex = 0; saleIndex < sales.length; saleIndex += 1) {
      const sale = sales[saleIndex]!;
      const saleId = saleIds[saleIndex]!;
      for (let buyer = 0; buyer < sale.paidOrders; buyer += 1) {
        sequence += 1;
        const createdAt = now - 600_000 + sequence * 3_000;
        const paidAt = createdAt + 10_000;
        const expiresAt = createdAt + 900_000;
        runSql(
          db,
          `INSERT INTO orders(order_no, user_id, flash_sale_id, product_id, quantity, unit_price_cents, total_cents,
                              status, idempotency_key, created_at, expires_at, paid_at, expired_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, 'PAID', ?, ?, ?, ?, NULL)`,
          `FS-DEMO-${String(sequence).padStart(6, '0')}`,
          userIds[buyer]!,
          saleId,
          sale.productId,
          sale.salePriceCents,
          sale.salePriceCents,
          `seed-${String(sequence).padStart(4, '0')}`,
          createdAt,
          expiresAt,
          paidAt,
        );
      }
    }
  });

  return { seeded: true, ...countSeed(db) };
}
