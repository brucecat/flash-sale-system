# FLASHDROP API 参考

基础地址：`http://127.0.0.1:3000`
数据格式：JSON；金额为整数分，时间为 Unix 毫秒（服务端响应头 `X-Server-Time` 为 Unix 毫秒字符串）。

## 通用约定

- 需要登录的接口通过 Cookie `fs_session` 识别会话；令牌仅存于服务端哈希表，Cookie 为 `HttpOnly; SameSite=Lax; Path=/`，HTTPS 部署时设置 `COOKIE_SECURE=true` 追加 `Secure`。
- **所有写请求**（`POST` 等）要求：
  - `X-Requested-With: flashdrop-web`
  - `Content-Type: application/json`（即使无业务字段也提交 `{}`）
  - 请求体 ≤ 32 KB
- 不返回 CORS 放行头；跨站表单无法携带自定义来源头。
- 成功响应返回资源 JSON；错误统一为：

```json
{
  "error": {
    "code": "SOLD_OUT",
    "message": "这件好物已经被抢光了",
    "details": { "optional": "仅部分错误提供" }
  }
}
```

- 响应头包含：`X-Server-Time`、`X-Request-Id`（响应调用方合法 `X-Request-Id` 或自动生成 UUID）、`X-Trace-Id`、`Content-Security-Policy`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、`Permissions-Policy`。
- API 响应 `Cache-Control: no-store`；静态图片/JS/CSS 短缓存。
- 写接口支持 W3C `traceparent` 请求头，合法时沿用其 trace id。

### 错误码

| HTTP | code | 场景 |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | 业务字段不合法（昵称、邮箱、密码、数量、活动字段、时间窗、limit 等） |
| 400 | `BAD_REQUEST` | JSON 格式错误或空 JSON 请求体 |
| 401 | `AUTH_REQUIRED` | 未登录、会话过期或指标令牌不对 |
| 401 | `INVALID_CREDENTIALS` | 邮箱或密码错误 |
| 403 | `BAD_REQUEST_ORIGIN` | 写请求缺少/错误 `X-Requested-With` |
| 403 | `FORBIDDEN` | 非管理员访问运营接口 |
| 404 | `NOT_FOUND` | 活动/商品/订单不存在，或订单不属于当前用户（防止枚举） |
| 409 | `EMAIL_EXISTS` | 注册邮箱已存在 |
| 409 | `ACTIVITY_NOT_STARTED` | 当前时间早于 `startsAt` |
| 409 | `ACTIVITY_ENDED` | 当前时间 ≥ `endsAt` |
| 409 | `SOLD_OUT` | 可售库存不足 |
| 409 | `ALREADY_PURCHASED` | 当前用户在本场已有订单（含待支付/已支付/已过期）；`details` 含 `orderNo`、`status` |
| 409 | `LIMIT_EXCEEDED` | 购买数量超过活动 `perUserLimit`；`details.perUserLimit` |
| 409 | `IDEMPOTENCY_CONFLICT` | 同一幂等键被复用于不同活动或数量 |
| 409 | `ORDER_EXPIRED` | 订单已到支付截止时间，库存已释放 |
| 409 | `ORDER_CONFLICT` | 数据库唯一冲突且无法归类，可用同一幂等键重试 |
| 413 | `PAYLOAD_TOO_LARGE` | 请求体超过 32 KB |
| 415 | `BAD_REQUEST` | 不支持的媒体类型（写接口非 JSON） |
| 429 | `RATE_LIMITED` | 触发限流；响应带 `Retry-After` 与 `details.retryAfterSeconds` |
| 500 | `INTERNAL_ERROR` | 未预期错误；客户端不获得堆栈 |
| 503 | 健康检查降级 | `/api/health` 数据库检查失败，`db: "error"` |

## 认证与会话

| 方法与路径 | 权限 | 限流 | 作用 |
| --- | --- | --- | --- |
| `POST /api/auth/register` | 公开 | IP 固定窗口 | 注册并自动登录 |
| `POST /api/auth/login` | 公开 | IP 固定窗口（与注册共用） | 登录 |
| `POST /api/auth/logout` | 可选 | 无 | 删除当前会话并清 Cookie |
| `GET /api/auth/me` | 可选 | 无 | 当前用户或 `null` |

### `POST /api/auth/register`

请求体：

```json
{ "name": "小满", "email": "user@example.com", "password": "SafePass@123" }
```

校验：昵称去首尾空白并合并连续空白后 2–24 个字符、不含控制字符；邮箱去空格转小写、有效格式且 ≤254 字符；密码 8–72 字符。

响应 `201` 并 `Set-Cookie`：

```json
{ "user": { "id": 63, "email": "user@example.com", "name": "小满", "role": "CUSTOMER" } }
```

### `POST /api/auth/login`

```json
{ "email": "demo@flashdrop.local", "password": "Demo@12345" }
```

响应 `200`：`{ "user": {...} }` 并设置 `fs_session`。

### `POST /api/auth/logout`

请求体 `{}`。响应 `200`：

```json
{ "ok": true }
```

响应 `Set-Cookie: fs_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`。

### `GET /api/auth/me`

```json
{ "user": { "id": 61, "email": "demo@flashdrop.local", "name": "小满", "role": "CUSTOMER" } }
```

未登录：`{ "user": null }`。

### 示例：注册、下单、支付

```bash
BASE=http://127.0.0.1:3000
curl -s -c cookie.txt -X POST "$BASE/api/auth/login" \
  -H "Content-Type: application/json" -H "X-Requested-With: flashdrop-web" \
  -d '{"email":"demo@flashdrop.local","password":"Demo@12345"}'

curl -s -b cookie.txt -X POST "$BASE/api/activities/1/orders" \
  -H "Content-Type: application/json" -H "X-Requested-With: flashdrop-web" \
  -H "Idempotency-Key: demo-intent-001" -d '{"quantity":1}'

# 使用上一步返回的 orderNo
curl -s -b cookie.txt -X POST "$BASE/api/orders/FS-YYYYMMDD-XXXXXXXXXX/pay" \
  -H "Content-Type: application/json" -H "X-Requested-With: flashdrop-web" -d '{}'
```

## 商城与订单

| 方法与路径 | 权限 | 限流 | 作用 |
| --- | --- | --- | --- |
| `GET /api/activities` | 可选 | 无 | 活动列表（实时阶段/库存/当前用户订单摘要） |
| `GET /api/activities/:id` | 可选 | 无 | 单个活动详情 |
| `POST /api/activities/:id/orders` | 登录 | 每用户固定窗口（默认 30 次/10s） | 抢购并锁定库存，支持幂等键与数量 |
| `GET /api/orders` | 登录 | 无 | 当前用户订单列表（按下单时间倒序） |
| `POST /api/orders/:orderNo/pay` | 登录、仅本人 | 无 | 模拟支付，幂等 |

### 活动视图字段

`GET /api/activities` 响应：

```json
{
  "activities": [
    {
      "id": 1,
      "productId": 1,
      "product": {
        "id": 1, "name": "晨雾咖啡挂耳礼盒", "subtitle": "晨雾拼配 · 10 包入",
        "description": "...", "category": "精品咖啡", "imageFile": "coffee.svg",
        "originalPriceCents": 12800
      },
      "salePriceCents": 8900,
      "originalPriceCents": 12800,
      "discountPercent": 30,
      "totalStock": 120,
      "remainingStock": 67,
      "lockedUnits": 0,
      "paidUnits": 53,
      "pendingOrders": 0,
      "paidOrders": 53,
      "expiredOrders": 0,
      "gmvCents": 471700,
      "perUserLimit": 2,
      "startsAt": 1800000000000,
      "endsAt": 1800000000000,
      "createdAt": 1800000000000,
      "phase": "ACTIVE",
      "claimedPercent": 44.2,
      "myOrder": null
    }
  ],
  "serverTime": 1800000000000
}
```

- `phase`: `UPCOMING | ACTIVE | SOLD_OUT | ENDED`，由当前时间与 `remainingStock` 推导。
- `claimedPercent`: `(totalStock - remainingStock) / totalStock × 100` 保留一位小数，包含待支付锁定。
- `myOrder`: 当前登录用户在该活动的订单摘要（`OrderView`）或 `null`；未登录恒为 `null`。
- `GET /api/activities/:id` 返回 `{ "activity": ActivityView }`；不存在 `404 NOT_FOUND`。

### `POST /api/activities/:id/orders`

请求头：`Idempotency-Key` 可选，1–128 字符、不含控制字符；缺省由服务端生成 `srv-<uuid>`。

请求体：`{ "quantity": 1 }`，`quantity` 缺省为 1，正整数。

业务处理顺序（单个 `BEGIN IMMEDIATE` 事务内）：

1. 同用户同幂等键已有订单：活动和数量相同返回原订单重放 `200`、`replayed: true`；参数不同 `409 IDEMPOTENCY_CONFLICT`。
2. 活动存在性（`404 NOT_FOUND`）。
3. 时间窗口（`ACTIVITY_NOT_STARTED` / `ACTIVITY_ENDED`）。
4. 同用户同活动已有订单（`ALREADY_PURCHASED`，附 `details.orderNo/status`）。
5. `quantity > perUserLimit`（`LIMIT_EXCEEDED`）。
6. 条件扣减：`UPDATE flash_sales SET remaining_stock = remaining_stock - ? WHERE id = ? AND remaining_stock >= ?`；影响 0 行回滚并返回 `SOLD_OUT`。
7. 插入 `PENDING_PAYMENT` 订单，`expiresAt = createdAt + ORDER_TTL_SECONDS×1000`，订单号 `FS-YYYYMMDD-<10位十六进制>`。
8. 提交；真实写冲突映射为受控业务错误，事务回滚不留半成品。

响应：首次创建 `201`，重放 `200`：

```json
{
  "order": {
    "id": 138, "orderNo": "FS-20261220-1A2B3C4D5E", "userId": 61,
    "flashSaleId": 1, "productId": 1, "productName": "晨雾咖啡挂耳礼盒",
    "productSubtitle": "晨雾拼配 · 10 包入", "productImage": "coffee.svg",
    "quantity": 1, "unitPriceCents": 8900, "totalCents": 8900,
    "status": "PENDING_PAYMENT",
    "createdAt": 1800000000000, "expiresAt": 1800000900000,
    "paidAt": null, "expiredAt": null
  },
  "replayed": false
}
```

响应包含 `RateLimit-Limit`、`RateLimit-Remaining`、`RateLimit-Reset`；超限 `429` 另带 `Retry-After`。

### `GET /api/orders`

```json
{ "orders": [ { "orderNo": "...", "status": "PENDING_PAYMENT", "totalCents": 8900, "...": "OrderView 字段" } ] }
```

过期订单在查询前会惰性清理，因此到期未支付订单返回 `EXPIRED`。

### `POST /api/orders/:orderNo/pay`

请求体 `{}`。仅订单所属用户可支付；不存在或非本人统一 `404 NOT_FOUND`。

- `PENDING_PAYMENT` 且 `now < expiresAt`：条件更新 `status='PAID', paid_at=now WHERE id=? AND status='PENDING_PAYMENT' AND expires_at > ?`，返回 `200 { order, replayed: false }`。
- 已 `PAID`：幂等返回原回执 `200 { order, replayed: true }`。
- 已 `EXPIRED` 或 `now ≥ expiresAt`：确保释放库存后返回 `409 ORDER_EXPIRED`。
- 支付与过期互斥：同一订单只会成为 `PAID` 或 `EXPIRED` 之一；支付成功不释放库存。

## 运营接口（ADMIN）

| 方法与路径 | 权限 | 作用 |
| --- | --- | --- |
| `GET /api/admin/overview` | ADMIN | 运营指标、活动表现、最近 8 笔订单、商品列表 |
| `POST /api/admin/activities` | ADMIN | 新建秒杀活动并写审计日志 |
| `GET /api/admin/observability` | ADMIN | 实时观测快照、审计日志、进程信息 |
| `GET /api/admin/audit-logs?limit=20` | ADMIN | 运营审计记录，`limit` 1–100 |

### `GET /api/admin/overview`

```json
{
  "metrics": {
    "gmvCents": 4675300,
    "paidOrders": 137,
    "paidUnits": 137,
    "pendingOrders": 0,
    "lockedUnits": 0,
    "expiredOrders": 0,
    "totalStock": 400,
    "sellThroughRatePercent": 34.3
  },
  "activities": [ { "phase": "ACTIVE", "gmvCents": 471700, "...": "ActivityView" } ],
  "recentOrders": [ { "buyerName": "演示买家01", "orderNo": "FS-DEMO-000137", "...": "OrderView" } ],
  "products": [ { "id": 1, "name": "晨雾咖啡挂耳礼盒", "...": "ProductView" } ]
}
```

口径：GMV 与去化率只统计 `PAID`；待支付订单及锁定件数单独展示；查询前触发惰性过期清理。

### `POST /api/admin/activities`

```json
{
  "productId": 3,
  "salePriceCents": 12345,
  "totalStock": 15,
  "perUserLimit": 2,
  "startsAt": 1800000600000,
  "endsAt": 1800003600000
}
```

字段规则：商品必须存在（否则 `404 NOT_FOUND`）；`salePriceCents` 为正整数且低于商品原价；`totalStock` 1–100000；`perUserLimit` 1–20；`startsAt/endsAt` 为合法毫秒时间戳，`endsAt > startsAt` 且 `endsAt > 当前时间`，`startsAt` 可早于当前时间（立即进入可抢阶段）。所有校验失败返回 `400 VALIDATION_ERROR` 并说明字段。

响应 `201`：`{ "activity": ActivityView }`。同一事务写入 `audit_logs`（`action=ACTIVITY_CREATED`、`target_type=FLASH_SALE`、`target_id`、元数据 JSON、`request_id`）。

### `GET /api/admin/observability`

返回结构：

```json
{
  "capturedAt": 1800000000000,
  "serverTime": 1800000000000,
  "uptimeSeconds": 12.34,
  "version": "1.0.0",
  "process": { "pid": 1234, "nodeVersion": "v24.22.3", "rssBytes": 0, "heapUsedBytes": 0, "heapTotalBytes": 0 },
  "snapshot": {
    "totals": { "requests": 28, "inFlight": 0, "rateLimited": 0 },
    "statusFamilies": { "2xx": 28, "3xx": 0, "4xx": 0, "5xx": 0, "other": 0 },
    "statusCodes": { "200": 28 },
    "latencyMs": { "p50": 1.8, "p95": 41.4, "p99": 41.4, "sampleCount": 28 },
    "orderOutcomes": { "created": 1 },
    "paymentOutcomes": { "paid": 1 },
    "expiredOrders": 0,
    "releasedUnits": 0,
    "createdActivities": 0,
    "recentRequests": [
      { "at": 1800000000000, "requestId": "...", "traceId": "...", "method": "GET", "route": "/api/activities", "statusCode": 200, "durationMs": 0.8, "userId": 61 }
    ],
    "integrity": { "inventoryViolations": 0, "overduePendingOrders": 0, "totalRemainingStock": 262, "pendingOrders": 0 }
  },
  "auditLogs": [ { "id": 1, "actorName": "运营官", "action": "ACTIVITY_CREATED", "targetId": "6", "metadata": {}, "requestId": "...", "createdAt": 1800000000000 } ],
  "metricsEndpoint": "/metrics"
}
```

### `GET /api/admin/audit-logs`

```json
{ "logs": [ { "id": 1, "actorUserId": 62, "actorName": "运营官", "action": "ACTIVITY_CREATED", "targetType": "FLASH_SALE", "targetId": "6", "metadata": { "productId": 3, "salePriceCents": 12345, "totalStock": 15, "perUserLimit": 2 }, "requestId": "audit-api-req-0001", "createdAt": 1800000000000 } ] }
```

## 运维接口

| 方法与路径 | 权限 | 作用 |
| --- | --- | --- |
| `GET /api/health` | 公开 | 执行 `SELECT 1`，返回 `status/db/time/uptimeSeconds/version`；数据库异常返回 `503` |
| `GET /api/ready` | 公开 | 就绪探针，返回 `{ready, time}`；数据库异常 `503` |
| `GET /metrics` | 公开或 Bearer | Prometheus 文本格式指标；设置 `METRICS_TOKEN` 后要求 `Authorization: Bearer <token>`，否则 `401` |

`GET /api/health` 示例：

```json
{ "status": "ok", "db": "ok", "time": 1800000000000, "uptimeSeconds": 2, "version": "1.0.0" }
```

## 静态资源

| 路径 | 说明 |
| --- | --- |
| `GET /`、`/index.html` | 单页应用外壳 |
| `GET /app.js`、`/styles.css`、`/favicon.svg` | 本地静态资源 |
| `GET /images/:file` | 仅允许白名单 `coffee.svg`、`headphones.svg`、`lamp.svg`、`latte.svg`、`candle.svg`，其他/路径穿越返回 `404` |

## 配置变量

复制 `.env.example` 为 `.env`，启动时自动读取（已有进程环境变量优先）。配置错误会导致启动失败并指出变量名。

| 变量 | 默认值 | 范围/说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址；仅本地演示不要暴露公网 |
| `PORT` | `3000` | 1–65535 |
| `LOG_LEVEL` | `info` | `fatal/error/warn/info/debug/trace/silent` |
| `TRUST_PROXY` | `false` | 仅可信反向代理后设为 `true` |
| `DB_PATH` | `./data/flash-sale.db` | SQLite 文件路径，或 `:memory:`（测试用） |
| `SEED_DEMO` | `true` | 空库时是否写入演示种子 |
| `ORDER_TTL_SECONDS` | `900` | 1–86400，待支付订单时限 |
| `SWEEP_INTERVAL_MS` | `1000` | 0–60000，后台过期扫描间隔；`0` 关闭定时器但读/支付/下单仍惰性清理 |
| `ORDER_RATE_MAX` | `30` | 0–100000，每用户下单限流上限；`0` 关闭（不建议） |
| `ORDER_RATE_WINDOW_MS` | `10000` | 1–3600000 |
| `AUTH_RATE_MAX` | `20` | 0–100000，每 IP 登录/注册共用上限 |
| `AUTH_RATE_WINDOW_MS` | `60000` | 1–3600000 |
| `COOKIE_SECURE` | `false` | HTTPS 部署设为 `true` |
| `PUBLIC_DIR` | 自动查找 `public/` | 可选静态资源目录 |
| `METRICS_TOKEN` | 空 | 非空时 `/metrics` 要求 Bearer 凭证 |

单机内存限流重启清零、多副本不共享；生产环境需网关/共享限流替代或补充。
