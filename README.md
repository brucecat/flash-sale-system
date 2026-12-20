# 闪物 FLASHDROP · 电商商品秒杀系统

一套可本地完整运行、可验证交易不变量、可隔离压测、自带可观测体系的电商秒杀系统。依据 `E-commerce_kill` 的方案设计/功能使用文档实现，并补齐其明确列为未实现的可观测与压测能力。

**图文文档**：[产品功能使用文档（23 张真实操作截图）](docs/产品功能使用文档.md) · [API 参考](docs/API.md) · [可观测性与运维手册](docs/observability.md) · [验收记录](docs/verification.md)

![FLASHDROP 商城首页](docs/assets/screenshots/01-home-hero.png)

## 亮点

- **交易正确性优先**：SQLite WAL + `BEGIN IMMEDIATE` 事务、条件扣减库存、唯一约束、状态条件更新；不超卖、一人一单、幂等重放、超时释放均由服务端与数据库兜底。
- **完整业务闭环**：浏览活动、注册登录、确认抢购、模拟支付、订单/回执、运营指标、新建秒杀活动。
- **原生中文 SPA**：暖纸色 × 深墨绿 × 信号橙视觉体系，本地 SVG 商品图，无内联脚本/样式/事件，严格 CSP，桌面与 390px 移动端可用。
- **可观测性**：Prometheus 指标、结构化脱敏 JSON 日志、请求 ID 与 W3C Trace Context、运营审计、实时观测面板、Grafana 看板、Alertmanager 告警配置。
- **可复现验证**：27 项自动化测试、隔离真实 HTTP 压测、Playwright-core 真实 Chrome 端到端验收、Prometheus 实际抓取记录，证据全部在 `docs/evidence/`。
- **完整图文使用文档**：系统架构图、23 张真实 Chrome 操作截图、逐步产品功能说明、口径与异常提示，见 [docs/产品功能使用文档.md](docs/产品功能使用文档.md)。

> 边界先行：这是文档选定的**单机参考实现**，不是可直接承接大促流量的分布式集群。未部署 Redis Lua 预扣、MQ 削峰、MySQL 多活与真实支付。共享远端中间件凭证未写入仓库，也不作为运行前提。

## 实测结果

| 验证项 | 结果 | 证据 |
| --- | --- | --- |
| `npm test` | 27 / 27 通过（单元 6、核心服务 6、接口与安全 6、并发与竞争 5、观测与审计 4） | [docs/verification.md](docs/verification.md) |
| `npm run test:stress` | 500 并发请求抢 100 件：100 成功订单、400 `SOLD_OUT`、0 非预期；幂等重放 1+23；冲突场景 1+19 | [stress-report.json](docs/evidence/stress-report.json) |
| `npm run test:e2e` | 真实 Chrome 159 桌面与移动端 11 / 11 检查，14 张截图，0 控制台错误 / 页面错误 / 失败请求 | [e2e-report.json](docs/evidence/e2e-report.json) |
| Prometheus 实抓 | `up=1`，6 条告警规则已加载，库存 gauge 66、支付成功计数 1 与真实交易一致 | [prometheus-live-check.json](docs/evidence/prometheus-live-check.json) |
| 配置校验 | `promtool check rules` / `promtool check config` 通过；`docker compose config` 通过；Grafana 看板 12 个面板 JSON 有效 | [docs/verification.md](docs/verification.md) |

> 压测数字是单机一次观测，不是 SLA。详细环境、延迟与边界见验收文档。

## 快速开始

环境要求：Node.js ≥ 24（项目 `devDependencies` 锁定 `node@24.22.3` 并使用 Node 内置 `node:sqlite`）；真实浏览器验收需要本机 Chrome/Edge。

```powershell
npm install
npm run build
npm start
```

打开 <http://127.0.0.1:3000>。

| 角色 | 邮箱 | 密码 | 说明 |
| --- | --- | --- | --- |
| 演示买家 | `demo@flashdrop.local` | `Demo@12345` | 初始无订单，可直接体验完整抢购支付 |
| 运营管理员 | `admin@flashdrop.local` | `Admin@12345` | 可进入运营台、查看观测面板与新建活动 |

初始种子：62 个用户、5 件商品、5 场活动（2 进行中、2 即将开场、1 已抢光）、总库存 400 件、137 笔已支付订单、GMV ¥46,753.00、库存去化率 34.3%。

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/health
Invoke-WebRequest http://127.0.0.1:3000/metrics | Select-Object -ExpandProperty Content
```

常用命令：

```powershell
npm run dev          # tsx watch 开发模式
npm run typecheck    # tsc --noEmit
npm run build        # 编译服务端到 dist/
npm start            # 启动构建后的服务
npm test             # 隔离临时库的自动化测试
npm run test:stress  # 隔离 HTTP 压测，写 docs/evidence/stress-report.json
npm run test:e2e     # 真实 Chrome E2E，需服务已启动且使用干净隔离库
npm run capture:manual       # 隔离库操作生成产品使用说明截图（配合 BASE_URL / CAPTURE_MODE）
npm run render:architecture  # 从 SVG 导出高清系统架构图 PNG
npm run generate:sequence-diagrams  # 生成三张端到端秒杀时序图 SVG
npm run render:flash-sale-diagrams  # 导出高并发分流/对账模型/三张时序图 PNG
npm run db:reset     # 破坏性：停服后重建演示库
```

> E2E 会真实写入目标库，请用独立端口和临时数据库；默认演示库不受压测影响。

## 架构

![FLASHDROP 系统架构图](docs/assets/architecture/system-architecture.png)

> 架构图源文件：[SVG](docs/assets/architecture/system-architecture.svg) · [PNG](docs/assets/architecture/system-architecture.png)。图中展示客户端与验收端 → Fastify 接入层 → 核心领域层 → SQLite 数据一致性层的主链路，以及日志、Prometheus 指标、审计快照、Grafana 看板与 Alertmanager 告警闭环；文字版说明与使用场景见[产品功能使用文档第 1 节](docs/产品功能使用文档.md#1-产品定位与系统架构)。

核心模块：

| 路径 | 职责 |
| --- | --- |
| `server/src/config.ts` | `.env` 加载、环境变量解析与范围校验 |
| `server/src/db.ts` | `node:sqlite` 打开、WAL、外键、迁移、`BEGIN IMMEDIATE` 事务辅助 |
| `server/src/seed.ts` | 异步 scrypt 哈希种子数据，确保演示口径可复现 |
| `server/src/service.ts` | 认证会话、活动视图、幂等下单、支付、过期释放、运营聚合、创建活动、审计、完整性快照 |
| `server/src/security.ts` / `limiter.ts` | scrypt、会话令牌 SHA-256、输入校验、固定窗口限流 |
| `server/src/metrics.ts` | Prometheus 指标与内存观测快照 |
| `server/src/app.ts` / `routes/*` | Fastify 装配、钩子、安全头、统一错误、静态资源与接口 |
| `public/*` | 不依赖框架的中文响应式 SPA 与本地 SVG 商品图 |
| `server/scripts/stress.ts` | 隔离临时库 + 随机端口 + keep-alive 客户端压测 |
| `scripts/e2e.mjs` | 真实 Chrome/Edge 操作与截图验收 |
| `scripts/capture-manual.mjs` | 主流程 21 张 + 短 TTL 过期态 2 张产品使用说明截图 |
| `scripts/render-architecture.mjs` | 将架构 SVG 用真实 Chrome 导出为 2× 高清 PNG |
| `scripts/generate-sequence-diagrams.mjs` | 生成三张端到端秒杀时序图（入口预扣 / 异步落单与补偿 / 当前单机实现）SVG |
| `scripts/render-high-concurrency-diagrams.mjs` | 导出高并发分流、MySQL 对账模型与三张时序图 PNG |
| `docs/产品功能使用文档.md` | 图文产品功能使用说明（23 张操作截图、口径、提示、边界） |
| `observability/*` | Prometheus、Alertmanager、Grafana 配置与看板 |

## 业务口径

| 指标 | 口径 |
| --- | --- |
| 金额/时间 | 金额为整数“分”，时间为 Unix 毫秒；不使用浮点金额 |
| 可售库存 `remainingStock` | `flash_sales.remaining_stock` |
| 待支付锁定 `lockedUnits` | `PENDING_PAYMENT` 订单 `quantity` 之和 |
| 已支付 `paidUnits` | `PAID` 订单 `quantity` 之和 |
| 库存恒等式 | `remainingStock + lockedUnits + paidUnits = totalStock` |
| GMV / 累计成交额 | 仅 `PAID` 订单的 `totalCents` 之和；待支付/已过期不计入 |
| 库存去化率 | `paidUnits ÷ totalStock × 100` 保留一位小数，仅已支付 |
| 前台“已抢 x%” | `(totalStock − remainingStock) ÷ totalStock`，包含待支付锁定件数 |
| 活动阶段 | 由当前时间与库存推导：`ENDED` → `SOLD_OUT` → `UPCOMING` → `ACTIVE` |

其他规则：

- 同一用户同一活动最多一张订单（含已过期），过期后本人也不可复购该活动。
- 同一用户同一 `Idempotency-Key` + 同活动 + 同数量：`200` 重放原订单；参数不同：`409 IDEMPOTENCY_CONFLICT`。
- 未携带幂等键时服务端生成 `srv-<uuid>`，仍受一人一单唯一约束。
- 待支付订单到期后通过后台扫描器、读接口惰性清理、支付入口检查共享同一带状态条件释放逻辑，库存只回补一次。
- 支付是本地模拟支付，不调用真实渠道、不产生真实扣款。

## 秒杀功能实现详解（重点）

> **先划清边界，再谈高并发**：当前仓库**已经实际运行并验收**的是“Fastify + SQLite WAL 单机强一致参考实现”；下面从“分流 → Redis → 消息队列 → MySQL 库存表 → MySQL 消息对账表 → 补偿对账”展开的是**生产演进目标架构与实现蓝图（设计，尚未在本仓库部署/压测）**。两者共用同一套业务口径：不超卖、一人一单、幂等、支付与过期互斥、库存只释放一次、库存恒等式可对账。不能把本节设计当成当前可用的 Redis / MQ / MySQL 运行时能力。**从用户点击抢购到成功/失败的完整时序图见第 11 小节。**

| 能力 | 当前仓库实际状态 | 生产演进目标（本节设计） |
| --- | --- | --- |
| 入口 | Fastify 单进程 + 静态资源；每用户/IP 进程内固定窗口限流 | CDN 静态化 + WAF/API 网关 + 等待室令牌 + 无状态入口多副本 |
| 资格裁决 | SQLite `BEGIN IMMEDIATE` + 条件扣减 | Redis Cluster Lua 原子预扣 + Stream 预占事件 |
| 削峰 | 单机写事务串行，压测 500 并发抢 100 件 | Redis Stream + MQ（Kafka/RocketMQ 等）削峰与背压 |
| 最终真相 | SQLite `orders` / `flash_sales` + 唯一/CHECK 约束 | MySQL `flash_sale_stock` / `flash_sale_order` / `flash_sale_message_reconcile` |
| 超时/对账 | 定时扫描 + 惰性清理 + 条件更新，指标检查恒等差异 | 延迟消息 + 关单扫描 + 幂等回补 + Reconciler 自动重投/补偿/死信 |
| 可观测 | Prometheus `/metrics`、JSON 日志、Trace、审计、运营台 | 在现有基础上增加漏斗指标、MQ Lag、Stream pending、对账差异、DLQ 告警 |

### 1. 高并发秒杀全链路与分流架构

![高并发秒杀流量分流与最终一致性架构](docs/assets/architecture/flash-sale-production-flow.png)

> 图源：[flash-sale-production-flow.svg](docs/assets/architecture/flash-sale-production-flow.svg) · 由 `scripts/render-high-concurrency-diagrams.mjs` 从 SVG 导出 2× 高清 PNG。

一次秒杀请求按编号走完五个阶段：

1. **入口分流**：静态资源与活动快照走 CDN；WAF/API 网关做鉴权、IP/用户/活动级限流、等待室排队或签名令牌校验。超限/非法/重复点击直接在网关返回 `429` 或排队状态，不进入核心。
2. **秒杀入口服务**：无状态多副本，不查询也不更新 MySQL 来裁决库存；只校验活动版本/令牌，调用 Redis Lua 完成资格裁决。只有预占成功的请求才把预占事件写入 Redis Stream，响应只是“已预占/处理中”，不提前宣称下单成功。
3. **Redis 资格裁决层**：库存、用户限购、幂等键、预占事件在同一个 Lua 脚本里原子完成，失败请求只做少量内存判断；Redis 是**资格预扣层，不是订单/资金真相**。
4. **可靠投递与 MQ**：Relay 消费组从 Redis Stream 读预占事件，先在 MySQL 消息对账表落 `INIT`，再向 MQ 发布消息；Broker ACK 后记录 `PUBLISHED` 并 XACK Stream。投递失败、进程崩溃可重投，允许重复投递，但由 `messageId` 做消费幂等。
5. **订单消费者 + MySQL 最终真相**：消费者在单个 MySQL 事务内锁定对账台账、条件预占 `flash_sale_stock`、写入 `flash_sale_order`、推进对账状态为 `ORDER_CREATED`，提交后才 ACK MQ。成功订单数永远不超过总库存；超时/失败通过关单与对账补偿收敛。

**为什么要这样分层？** 以文档中的示例流量 30 万请求 / 3 秒（平均约 10 万 QPS）、总库存 1 万件为例：若每个请求都开一个数据库事务，先被打满的是数据库连接与热点行锁，而不是成交能力被用尽。目标链路把大量失败请求消化在网关与 Redis，只让“至多约库存量级”的资格进入 MQ 和 MySQL；超出的请求得到明确的 `SOLD_OUT`、`USER_LIMITED`、`IDEM_CONFLICT`、`429` 或“处理中”。这是容量设计示例，不是对当前单机实现的 QPS 承诺。

### 2. 流量分流：先拒绝，再排队，最后才抢库存

| 顺序 | 位置 | 处理内容 | 失败/降级 | 目标观测 |
| --- | --- | --- | --- | --- |
| 1 | CDN / 静态活动页 | 商品图、活动快照、静态文案、只读倒计时；页面不参与库存裁决，允许秒级旧值 | CDN 故障可回源只读快照；下单仍以入口为准 | CDN 命中率、回源 QPS |
| 2 | WAF / API 网关 | 登录态校验、IP + 用户 + 活动级限流、恶意请求/脚本刷接口拦截、等待室排队或签名短时令牌 | 超限返回 `429 Retry-After`；排队返回排队位置；非法令牌直接拒绝 | 入口 QPS、429 比例、放行率、排队长度 |
| 3 | 秒杀入口服务 | 校验令牌、活动版本/窗口、调用 Redis Lua；成功才 XADD Event；不直连 MySQL | Redis 故障：快速失败/暂停预扣，不裸退到 MySQL；MQ 堆积：背压暂停入口 | 入口 QPS、Redis eval 延迟、返回码分布 |
| 4 | Redis Lua | 幂等判断、用户限购、库存判断、扣减、写预占事件一个原子操作 | 返回 `SOLD_OUT` / `USER_LIMITED` / `IDEM_CONFLICT` / `NOT_STARTED` / `PAUSED` | `OK/REPLAY/...` 计数、热点 key 延迟 |
| 5 | Redis Stream → MQ | Relay 把预占事件可靠投递到 MQ，按 `saleId` 分区，削峰填谷 | 失败重试/重投；Lag 或未决预占超过阈值时停止新预占 | Stream pending、MQ Lag、重试次数 |
| 6 | 消费者 + MySQL | 幂等落单、条件更新库存、唯一约束兜底、对账表推进 | 可重试错误回 MQ；业务死信/库存失败进入补偿释放；不丢不重复 | 消费成功率、DLQ、库存差、对账差 |

**入口的“读”与“写”必须分开**：活动页、价格、库存进度展示走 CDN/只读缓存，数据允许短暂滞后；真正写请求才进入网关与 Redis Lua，因此秒杀开抢瞬间的几十万次刷新不会全部打到交易核心。等待室令牌必须带签名、短有效期、绑定活动/用户，并限制使用次数，不能由前端自行声明“我有资格”。

**当前仓库已实现的部分**：静态资源显式路由与缓存、进程内固定窗口限流（登录/注册按 IP、下单按用户）、`X-Requested-With` 来源校验、写请求大小/媒体类型限制、会话与角色校验、统一 429 响应头。CDN/WAF、等待室令牌、网关级分布式限流与 Redis/MQ 背压属于上表目标方案，尚未在当前单机进程中实现。

### 3. Redis 原子预扣：只裁决资格，不生产订单真相

#### 3.1 Key 设计

同一活动的所有 key 使用同一个 hash tag `{saleId}`，保证在 Redis Cluster 中落到同一个 slot，Lua 才能原子操作；不同活动分散到不同 slot，避免 100 个活动争抢同一个热 key。

| Key | 类型 | 内容/作用 | 生命周期 |
| --- | --- | --- | --- |
| `fs:{saleId}:meta` | Hash | `status`（PREHEAT/ACTIVE/PAUSED/ENDED）、`startsAt`、`endsAt`、`priceCents`、`perUserLimit`、`totalStock`、`version` | 活动前预热，活动结束 + 订单 TTL 后清理 |
| `fs:{saleId}:stock` | String | 当前可由 Redis 预占的剩余库存数 | 预热写入；每次预扣 `DECRBY qty` |
| `fs:{saleId}:bought` | Hash | `userId → 已占资格件数`（一人一单/限购判断） | 活动期 + 审计留存；超时释放不回退购买资格（与“过期也不可复购”口径一致） |
| `fs:{saleId}:idem` | Hash | `userId:idemKey → reservationId|qty` | 活动期 + 缓冲；同键重放/参数冲突判断 |
| `fs:{saleId}:reservations` | Stream | 预占成功事件（Relay 可靠读取/重放） | 按消费者组确认 + 裁剪策略保留 |
| `fs:{saleId}:released` | Set | 已成功回补的 `reservationId` 集合（释放幂等标记） | 活动结束 + 订单 TTL + 缓冲后清理 |
| `fs:{saleId}:release-events` | Stream | 幂等释放成功事件，供对账/审计消费 | 按消费者组确认 + 裁剪策略保留 |

> 如果业务要求“支付超时后允许再次购买”，应把资格拆成 `held`（预占中，可回退）与 `claimed`（已成单，永久占用）两套 Hash，补偿时只回退 `held`；本仓库文档口径是“同一用户同一活动仅一张订单，过期也不可复购”，因此上面用 `bought` 记录已占购买资格，超时只回补其他买家可用的库存。

#### 3.2 Lua 原子预扣脚本

调用方式：入口服务先本地生成 `reservationId`，然后对 5 个 key 执行 `EVALSHA`。**价格、限购、时间窗、版本都来自服务端预热的 `meta`，绝不接受客户端传入价格/库存。**

```lua
-- KEYS[1] fs:{saleId}:meta
-- KEYS[2] fs:{saleId}:stock
-- KEYS[3] fs:{saleId}:bought
-- KEYS[4] fs:{saleId}:idem
-- KEYS[5] fs:{saleId}:reservations
-- ARGV[1] userId, ARGV[2] idemKey, ARGV[3] qty, ARGV[4] reservationId,
-- ARGV[5] nowMs, ARGV[6] expireAtMs, ARGV[7] requestHash

local meta = redis.call('HMGET', KEYS[1], 'status', 'startsAt', 'endsAt', 'perUserLimit', 'priceCents', 'version')
local status, startsAt, endsAt = meta[1], tonumber(meta[2]), tonumber(meta[3])
local limit, price, version = tonumber(meta[4]), tonumber(meta[5]), meta[6]
if not status or not startsAt then return {'NOT_READY'} end
if status ~= 'ACTIVE' then return {'PAUSED_OR_ENDED', status} end

local now, qty = tonumber(ARGV[5]), tonumber(ARGV[3])
if now < startsAt then return {'NOT_STARTED'} end
if now >= endsAt then return {'ENDED'} end
if qty <= 0 or qty > limit then return {'LIMITED'} end

local userId, idemKey, reservationId = ARGV[1], ARGV[2], ARGV[4]
local idemField = userId .. ':' .. idemKey
local prev = redis.call('HGET', KEYS[4], idemField)
if prev then
  local sep = string.find(prev, '|', 1, true)
  if not sep then return {'IDEM_CORRUPT'} end
  local prevId = string.sub(prev, 1, sep - 1)
  local prevQty = tonumber(string.sub(prev, sep + 1))
  if prevQty ~= qty then return {'IDEM_CONFLICT'} end
  return {'REPLAY', prevId}
end

local bought = tonumber(redis.call('HGET', KEYS[3], userId) or '0')
if bought + qty > limit then return {'USER_LIMITED', tostring(bought), tostring(limit)} end

local stock = tonumber(redis.call('GET', KEYS[2]) or '-1')
if stock < qty then return {'SOLD_OUT'} end

-- 下面四步在同一个 Lua 调用中原子完成，不存在中间态被其他请求看到
redis.call('DECRBY', KEYS[2], qty)
redis.call('HINCRBY', KEYS[3], userId, qty)
redis.call('HSET', KEYS[4], idemField, reservationId .. '|' .. qty)
local saleId = string.match(KEYS[1], '{(.-)}')
local event = cjson.encode({
  messageId = reservationId, eventType = 'RESERVED', saleId = saleId,
  userId = userId, idemKey = idemKey, qty = qty,
  unitPriceCents = price, activityVersion = version, reservedAt = now,
  requestHash = ARGV[7]
})
redis.call('XADD', KEYS[5], '*', 'event', event)

local expireAt = tonumber(ARGV[6])
if expireAt and expireAt > 0 then
  redis.call('PEXPIREAT', KEYS[3], expireAt)
  redis.call('PEXPIREAT', KEYS[4], expireAt)
end
return {'OK', reservationId, tostring(stock - qty)}
```

返回结果与入口处理：

| Lua 返回 | 含义 | 入口返回/动作 |
| --- | --- | --- |
| `OK` | 预占成功，资格与预占事件已原子落 Redis | 返回 `202 Accepted {reservationId, status:'PROCESSING'}`；前端轮询/订阅订单状态 |
| `REPLAY` | 同用户同幂等键同数量重复提交 | 返回原 `reservationId`，不重复扣减；查询原状态或等待原事件消费 |
| `IDEM_CONFLICT` | 同键不同数量/参数 | `409 IDEMPOTENCY_CONFLICT`，要求重新打开确认弹窗 |
| `USER_LIMITED` | 超过每人限购 | `409 LIMIT_EXCEEDED` |
| `SOLD_OUT` | Redis 可预占库存不足 | `409 SOLD_OUT` |
| `NOT_STARTED` / `ENDED` / `PAUSED_OR_ENDED` / `NOT_READY` | 时间窗不符、状态暂停/结束、未预热 | 查活动只读快照返回对应提示；未预热/暂停时入口快速失败/降级只读 |

关键点：

- **同键重放优先于售罄**：响应丢失后的重试应拿回原 `reservationId`，而不是得到 `SOLD_OUT`。
- **库存不足时不写任何状态**：`SOLD_OUT`/`LIMITED` 分支不扣库存、不写幂等、不写 Stream。
- **活动版本防旧快照**：`meta.version` 随价格/库存/限购调整递增；入口令牌和事件携带版本，消费端可拒绝过期版本或进入人工对账。
- **预热与暂停**：活动前由运维脚本校验 MySQL 库存恒等式后写入 `meta/stock` 并递增版本；暂停开关把 `meta.status` 改为 `PAUSED`，入口不再预扣，恢复前先对账。
- **热 key 提醒**：`{saleId}` 解决的是“同活动 key 同 slot”，并不会把单个热 key 拆到多节点；超热 SKU 先靠网关限流/等待室控制入口，再评估资格桶拆分及碎片库存对账，不能直接靠加 Redis 分片解决。

#### 3.3 Redis 侧幂等回补脚本

支付超时/关单/消费失败补偿时，由 MySQL 事务状态驱动调用 Redis 释放。释放脚本必须检查 `released` 标记并限制不超过 `totalStock`，**不能使用无条件 `INCRBY`**：

```lua
-- KEYS[1] fs:{saleId}:meta, KEYS[2] fs:{saleId}:stock
-- KEYS[3] fs:{saleId}:released, KEYS[4] fs:{saleId}:release-events
-- ARGV[1] reservationId, ARGV[2] qty
if redis.call('SISMEMBER', KEYS[3], ARGV[1]) == 1 then
  return {'ALREADY_RELEASED'}
end
local total = tonumber(redis.call('HGET', KEYS[1], 'totalStock'))
local stock = tonumber(redis.call('GET', KEYS[2]) or '0')
local qty = tonumber(ARGV[2])
if stock + qty > total then return {'OVERFLOW_REJECTED'} end
redis.call('INCRBY', KEYS[2], qty)
redis.call('SADD', KEYS[3], ARGV[1])
redis.call('XADD', KEYS[4], '*', 'event', 'RELEASED:' .. ARGV[1] .. ':' .. ARGV[2])
return {'RELEASED', tostring(stock + qty)}
```

> 该脚本不回退 `bought` 资格（保持同一用户同活动不可复购口径）；若业务允许失败/过期后再抢，需按 3.1 的 `held/claimed` 拆分方案另做资格回退。

### 4. 从 Redis 到消息队列：可靠投递与幂等消费

**常见误区**：把“Redis 扣减成功 → 发一条 MQ”直接写成两步。进程若在 Redis 成功与 MQ 发布之间崩溃，就会产生“库存已扣、订单事件丢失”的孤儿预占；若 MQ 超时但实际已接收，又可能重复投递。正确做法是把**预占与事件日志放在同一个原子操作**里，并允许重复投递，由消费端幂等收敛。

```text
入口服务 ──EVALSHA（预扣 + XADD）──▶ Redis reservations Stream
                                         │
                              Relay 消费组（至少一次）
                                         │
                  ① MySQL 对账表 INSERT ... state=INIT（唯一 message_id）
                  ② 发布 MQ：topic=flashdrop.reserve.v1，key=saleId
                  ③ Broker ACK → state=PUBLISHED → XACK Stream
                                         │
                                  MQ（可重投 / 重试主题 / DLQ）
                                         │
                              订单消费者（按 messageId 幂等）
```

MQ 消息体建议携带完整可复原上下文（不含任何密钥）：

```json
{
  "messageId": "rsv_01J9Z8K7V5T3M2Q1A0B9C8D7E6",
  "eventType": "RESERVED",
  "saleId": 1001,
  "userId": 90001,
  "idemKey": "intent-7f54b2",
  "quantity": 2,
  "unitPriceCents": 8900,
  "requestHash": "sha256(saleId|userId|idemKey|quantity)",
  "activityVersion": 7,
  "reservedAt": 1800000000000,
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

- **Topic 与分区**：`flashdrop.reserve.v1` 以 `saleId` 为分区键，同活动消息进入同一分区，减少跨分区无序更新同一库存行；消费者按活动做并发隔离，避免一个热点活动打满全部消费线程。
- **At-least-once + 幂等**：MQ 只承诺至少一次；重复消息到达消费者时，先按 `messageId` 在对账表定位，`ORDER_CREATED`/`PAID`/`EXPIRED`/`RELEASED` 等已处理状态直接确认 ACK，不重复扣库存/插入订单。
- **先落台账再发布**：Relay 在 `INIT` 后发布；若发布结果不确定，留在 `INIT` 由 Reconciler 在超时后按相同 `messageId` 重发，消费者唯一键保证不重复落单。
- **提交后 ACK**：消费者必须等 MySQL 事务 `COMMIT` 成功后再 ACK MQ；如果在提交后、ACK 前崩溃，MQ 重投时读到对账表 `ORDER_CREATED` 并幂等返回。
- **重试/DLQ**：临时故障（连接失败、锁超时）指数退避重试；超过重试上限或业务不可恢复错误进入 `DEAD_LETTER`，保留 `last_error`、`retry_count`、原始 payload 摘要，人工/工具按同一 `messageId` 重放。
- **背压**：入口定时读取 MQ Lag、消费失败率、Stream pending 与未决预占数；任一超阈值就暂停新预扣或只放行到等待室，避免“预占成功但长期无法落单”耗尽用户信任与库存展示。

### 5. MySQL 库存表、订单表与消息对账表

![MySQL 库存表、订单表与消息对账表模型](docs/assets/architecture/flash-sale-reconciliation-model.png)

> 图源：[flash-sale-reconciliation-model.svg](docs/assets/architecture/flash-sale-reconciliation-model.svg)。以下 DDL 是生产演进目标设计（MySQL 8.x / InnoDB 语义），当前仓库实际使用 SQLite WAL 的等价约束见 `server/src/db.ts`。

#### 5.1 `flash_sale_stock` · MySQL 库存表

库存表每个活动一行，**不要用“先 SELECT 再 UPDATE”**。`available_stock` 用生成列避免可售库存与总/锁定/已售字段漂移；`locked_stock` 表示已预占但尚未支付的数量，`sold_stock` 表示已支付数量：

```sql
CREATE TABLE flash_sale_stock (
  flash_sale_id  BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  total_stock    INT UNSIGNED NOT NULL,
  locked_stock   INT UNSIGNED NOT NULL DEFAULT 0,
  sold_stock     INT UNSIGNED NOT NULL DEFAULT 0,
  available_stock INT GENERATED ALWAYS AS (total_stock - locked_stock - sold_stock) STORED,
  version        BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at     DATETIME(3) NOT NULL,
  CONSTRAINT chk_stock_not_oversold CHECK (locked_stock + sold_stock <= total_stock)
) ENGINE=InnoDB;
```

消费者预占库存的**条件更新**（由 InnoDB 行锁保证同活动串行，影响 0 行即库存不足，不允许负库存）：

```sql
UPDATE flash_sale_stock
SET locked_stock = locked_stock + :qty,
    version = version + 1,
    updated_at = :now
WHERE flash_sale_id = :saleId
  AND total_stock - locked_stock - sold_stock >= :qty;
-- affected_rows 必须等于 1；否则 ROLLBACK，不插入订单，并触发预占补偿
```

库存恒等式与三种状态迁移：

- 恒等式：`available_stock = total_stock - locked_stock - sold_stock`；`locked_stock` 与 `sold_stock` 均不可为负。
- **下单预占**：`locked_stock += qty`（可售减少，锁定增加，未成交不计 GMV）。
- **支付成功**：`locked_stock -= qty` 且 `sold_stock += qty`（锁定转为已支付，计入 GMV 与去化率）。
- **超时/关单**：`locked_stock -= qty`（锁定释放回可售；已过期订单不计 GMV）。

#### 5.2 `flash_sale_order` · MySQL 订单表

```sql
CREATE TABLE flash_sale_order (
  order_id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_no         VARCHAR(40) NOT NULL,
  flash_sale_id    BIGINT UNSIGNED NOT NULL,
  user_id          BIGINT UNSIGNED NOT NULL,
  product_id       BIGINT UNSIGNED NOT NULL,
  quantity         INT UNSIGNED NOT NULL,
  unit_price_cents INT UNSIGNED NOT NULL,
  total_cents      INT UNSIGNED NOT NULL,
  status           VARCHAR(24) NOT NULL,
  idem_key         VARCHAR(128) NOT NULL,
  created_at       DATETIME(3) NOT NULL,
  expires_at       DATETIME(3) NOT NULL,
  paid_at          DATETIME(3) NULL,
  expired_at       DATETIME(3) NULL,
  UNIQUE KEY uk_order_no (order_no),
  UNIQUE KEY uk_sale_user (flash_sale_id, user_id),
  UNIQUE KEY uk_user_idem (user_id, idem_key),
  KEY idx_user_created (user_id, created_at),
  KEY idx_sale_status (flash_sale_id, status),
  KEY idx_status_expires (status, expires_at),
  CONSTRAINT chk_order_amount CHECK (total_cents = quantity * unit_price_cents),
  CONSTRAINT chk_order_status CHECK (status IN ('PENDING_PAYMENT', 'PAID', 'EXPIRED')),
  CONSTRAINT chk_order_time CHECK (
    (status = 'PENDING_PAYMENT' AND paid_at IS NULL AND expired_at IS NULL) OR
    (status = 'PAID' AND paid_at IS NOT NULL AND expired_at IS NULL) OR
    (status = 'EXPIRED' AND expired_at IS NOT NULL AND paid_at IS NULL)
  )
) ENGINE=InnoDB;
```

三大唯一约束是最终防线：`uk_sale_user` 保证一人一单（含已过期）；`uk_user_idem` 保证同一用户同一幂等键不重复落单；`uk_order_no` 保证外部订单号唯一。**数据库唯一冲突必须使整个消费事务回滚，不能靠先查重再插入。**

#### 5.3 `flash_sale_message_reconcile` · MySQL 消息对账表

消息对账表同时承担 **消息生命周期台账、Outbox 标记、对账/补偿依据**：每个 Redis 预占对应一行，从 Relay 落 `INIT` 开始，一直追踪到订单创建、支付或释放。

```sql
CREATE TABLE flash_sale_message_reconcile (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  message_id     VARCHAR(64) NOT NULL,              -- = reservationId
  flash_sale_id  BIGINT UNSIGNED NOT NULL,
  user_id        BIGINT UNSIGNED NOT NULL,
  idem_key       VARCHAR(128) NOT NULL,
  request_hash   CHAR(64) NOT NULL,                 -- sha256(saleId|userId|idemKey|qty)
  quantity       INT UNSIGNED NOT NULL,
  state          VARCHAR(24) NOT NULL,              -- 状态机见下表
  mq_topic       VARCHAR(64) NULL,
  mq_partition   INT NULL,
  mq_offset      VARCHAR(64) NULL,
  order_no       VARCHAR(40) NULL,
  retry_count    INT UNSIGNED NOT NULL DEFAULT 0,
  next_retry_at  DATETIME(3) NULL,
  last_error     VARCHAR(512) NULL,
  created_at     DATETIME(3) NOT NULL,
  updated_at     DATETIME(3) NOT NULL,
  UNIQUE KEY uk_message_id (message_id),
  UNIQUE KEY uk_user_idem (user_id, idem_key),
  UNIQUE KEY uk_sale_user (flash_sale_id, user_id),
  KEY idx_state_updated (state, updated_at),
  KEY idx_sale_state (flash_sale_id, state)
) ENGINE=InnoDB;
```

为什么需要 `uk_user_idem` / `uk_sale_user` 两层？`message_id` 防同一预占事件重复消费；`user_id + idem_key` 防同一业务请求因入口生成不同 reservationId 而重复；`flash_sale_id + user_id` 对应“一人一单”的最终口径，即使 Redis 数据丢失/补偿异常也不能在 MySQL 产生第二张订单。

状态机与含义：

| state | 写入方 / 时机 | 是否终态 | 资金/库存语义 | 对账动作 |
| --- | --- | --- | --- | --- |
| `INIT` | Relay 准备发布 MQ 前 | 否 | 尚无订单/库存变化 | 超时重发同一 `message_id` |
| `PUBLISHED` | MQ Broker ACK 后 | 否 | 尚无订单/库存变化 | 超时用同一 `message_id` 重发，消费端幂等 |
| `CONSUMED` | 消费者锁定台账、开始事务 | 否 | 事务内即将预占库存 | 长时间停留：检查事务/回滚并重试 |
| `ORDER_CREATED` | MySQL 事务内：已 `locked_stock += qty` 且插入 `PENDING_PAYMENT` 订单 | 否 | 订单待支付、库存锁定 | 超时进入关单；不得回退到未消费 |
| `PAID` | 支付成功事务内：订单 `PAID`，库存 `locked→sold` | 是 | 计入 GMV / 去化率 | 不再关单、不再释放 |
| `EXPIRED` | 关单事务内：订单 `EXPIRED`，库存 `locked -= qty` | 否（待释放 Redis） | 订单不可支付；MySQL 库存已回补 | 重试 Redis 幂等 release，成功置 `RELEASED` |
| `RELEASED` | Redis 回补成功标记后，或补偿确认无预占 | 是 | MySQL/Redis 库存均已回补，不重复释放 | 审计归档；禁止回到 `PAID`/`ORDER_CREATED` |
| `DEAD_LETTER` | 超过最大重试/不可恢复业务错误 | 人工/补偿态 | 尚未确定是否落单，禁止直接宣称成功 | 告警 + 人工重放/补偿；成功释放后转 `RELEASED` 或补单 |

> 如果对账表按“支付成功”“超时关单”分别由不同消费者更新，两者的 `WHERE state = 'ORDER_CREATED'` 条件更新必须互斥：只有先成功的一方能推进到 `PAID` 或 `EXPIRED`，另一方影响 0 行后重新读取终态并幂等返回。

### 6. 订单消费者、支付与关单的事务边界

#### 6.1 消费者落单（幂等 + 库存最终防线）

```text
接收 MQ 消息(messageId, saleId, userId, qty, ...)
  │
  ├─ 校验 requestHash / activityVersion / 消息字段（不合法 → 重试无意义 → DEAD_LETTER）
  ▼
BEGIN
  ┌─ INSERT INTO flash_sale_message_reconcile(message_id, ..., state='CONSUMED')
  │    ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)
  ├─ SELECT id, message_id, state, order_no FROM flash_sale_message_reconcile
  │    WHERE id = LAST_INSERT_ID() FOR UPDATE
  │    └─ 若返回行的 message_id <> 当前 messageId：说明命中用户/活动唯一键的旧预占，
  │       不得继续扣库存或插单；记录冲突并走重复预占补偿/对账
  ├─ state ∈ (ORDER_CREATED, PAID, EXPIRED, RELEASED) → COMMIT → 幂等 ACK
  ├─ state = 'DEAD_LETTER' → ROLLBACK；不自动落单，转人工/补偿工具按 messageId 重放
  ├─ UPDATE flash_sale_message_reconcile SET state='CONSUMED', updated_at=:now
  │      WHERE id=:reconcileId AND state IN ('INIT','PUBLISHED')
  ├─ UPDATE flash_sale_stock SET locked_stock = locked_stock + :qty
  │    WHERE flash_sale_id = :saleId AND total_stock - locked_stock - sold_stock >= :qty
  │    └─ affected_rows = 0 → ROLLBACK → 标记补偿/DEAD_LETTER → 释放 Redis 预占 → 不 ACK 为成功
  ├─ INSERT INTO flash_sale_order(order_no, flash_sale_id, user_id, product_id,
  │      quantity, unit_price_cents, total_cents, status='PENDING_PAYMENT',
  │      idem_key, created_at, expires_at)
  │    └─ 任何唯一/CHECK 冲突 → ROLLBACK（整条消息稍后按 message_id 幂等重试/定位）
  ├─ UPDATE flash_sale_message_reconcile
  │      SET state='ORDER_CREATED', order_no=:orderNo, updated_at=:now
  │      WHERE id=:reconcileId AND message_id=:messageId AND state='CONSUMED'
COMMIT
  │
  └─ COMMIT 成功后才 ACK MQ；随后可唤醒延迟关单/通知查询
```

注意：`INSERT ... ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)` 只用于 Relay 未提前落表时的兜底建行或安全拿到已有行主键，**不会推进业务状态**；它可能命中的是 `uk_message_id`、`uk_user_idem` 或 `uk_sale_user` 中任意唯一键，因此随后必须按 `LAST_INSERT_ID()` 锁定实际行并校验 `message_id` 是否等于当前消息，不能想当然按 `message_id` 查到行。正常路径 Relay 已落 `INIT/PUBLISHED`，消费者锁到的行应推进为 `CONSUMED` 再在事务中推进 `ORDER_CREATED`；无论哪种写法，都要靠 `SELECT ... FOR UPDATE` 拿行锁并按状态判断，不能把“插入没报错”当成幂等完成的唯一依据。

**回滚后补偿**：库存不足、唯一冲突或不可恢复字段错误导致回滚时，不能留下 Redis 已扣但数据库无订单的永久差异；把对账行标记 `DEAD_LETTER`/补偿任务（记录 `last_error`），由补偿器按同一 `messageId` 校验并调用幂等 release Lua（若确认该预占不应成单）。如果只是临时死锁/锁等待超时，让 MQ 重试即可，不要过早回补。

#### 6.2 支付成功：只允许 `PENDING_PAYMENT → PAID`

```sql
BEGIN;
UPDATE flash_sale_order
SET status = 'PAID', paid_at = :now
WHERE order_no = :orderNo
  AND user_id = :userId
  AND status = 'PENDING_PAYMENT'
  AND expires_at > :now;
-- affected_rows = 1：
UPDATE flash_sale_stock
SET locked_stock = locked_stock - :qty,
    sold_stock = sold_stock + :qty,
    version = version + 1,
    updated_at = :now
WHERE flash_sale_id = :saleId AND locked_stock >= :qty;
UPDATE flash_sale_message_reconcile
SET state = 'PAID', updated_at = :now
WHERE message_id = :messageId AND state = 'ORDER_CREATED';
COMMIT;
```

- `affected_rows = 0` 时回滚并读取订单：已 `PAID` 返回原回执（幂等）；`EXPIRED` 或 `expires_at <= now` 返回 `ORDER_EXPIRED`，不可继续支付。
- 支付成功与过期关单都要求 `status = 'PENDING_PAYMENT'`，InnoDB 行锁与条件更新保证二者只有一个先成功，库存只会从锁定转已支付**或**从锁定回补可售，不会同时发生。
- 模拟支付虽不接真实渠道，但事务边界已按真实系统预留：生产接入渠道时回调必须幂等、可乱序，关单前先查渠道或确认未支付。

#### 6.3 超时关单：延迟消息 + 定时扫描双触发

```sql
BEGIN;
UPDATE flash_sale_order
SET status = 'EXPIRED', expired_at = expires_at
WHERE order_no = :orderNo AND status = 'PENDING_PAYMENT' AND expires_at <= :now;
-- 只有 affected_rows = 1 才继续：
UPDATE flash_sale_stock
SET locked_stock = locked_stock - :qty, version = version + 1, updated_at = :now
WHERE flash_sale_id = :saleId AND locked_stock >= :qty;
UPDATE flash_sale_message_reconcile
SET state = 'EXPIRED', updated_at = :now
WHERE message_id = :messageId AND state = 'ORDER_CREATED';
INSERT INTO flash_sale_release_log(order_no, flash_sale_id, quantity, reason, released_at)
VALUES (:orderNo, :saleId, :qty, 'PAYMENT_TIMEOUT', :now);
COMMIT;
-- 提交后调用 Redis release Lua（失败进入重试队列）；成功后对账表置 RELEASED
```

`flash_sale_release_log` 以 `order_no` 为主键可额外做一次释放审计（MySQL 侧 `EXPIRED` 条件更新本身已使重复关单影响 0 行）。Redis 侧 `fs:{saleId}:released` Set 保证同一 `reservationId` 重复回补无效果；Redis 不可用时先记录“Redis 释放待补偿”，由 Reconciler 持续重试，不能让已关单订单重新变为可支付。

### 7. 对账、重投与故障补偿

#### 7.1 Reconciler 周期任务

| 任务 | 扫描条件 | 动作 | 目标 |
| --- | --- | --- | --- |
| 台账滞留重投 | `state IN ('INIT','PUBLISHED')` 且 `updated_at < now - 30s` | 用同一 `messageId` 重新发布 MQ；`retry_count++`，指数退避 `next_retry_at` | 发布/进程崩溃不丢预占 |
| 已消费未成单 | `state = 'CONSUMED'` 超过 60s | 查订单/库存是否实际未提交；重新入队或补偿释放 | 防止卡在事务中 |
| 订单已建未推进 | `state = 'ORDER_CREATED'` 超时未支付 | 投递延迟关单/触发扫描，按 6.3 条件更新 | 支付超时释放不遗漏 |
| 过期未回补 Redis | `state = 'EXPIRED'` 且 Redis 未收到回补 | 重试幂等 release Lua；成功后推进 `RELEASED` | MySQL/Redis 库存最终一致 |
| Redis 预占无台账 | Redis Stream pending 或 `fs:*:reservations` 中有、MySQL 对账表无对应 `messageId` | 按 Stream 事件内容补建台账并投 MQ；无法解析则隔离并告警 | 覆盖 Relay 在落表前崩溃 |
| 长期差异/死信 | `reconcile_gap > 0`、`stock_gap > 0`、`DEAD_LETTER` 非空 | 自动暂停该活动新预扣，告警并人工复核；可重放/补偿 | 阻止差异扩大，保证可解释 |

#### 7.2 对账 SQL 与指标口径（目标设计）

```sql
-- 1) MySQL 库存恒等式/越界检查：正常必须 0 行
SELECT fs.flash_sale_id, fs.total_stock, fs.locked_stock, fs.sold_stock, fs.available_stock
FROM flash_sale_stock fs
WHERE fs.locked_stock + fs.sold_stock > fs.total_stock
   OR fs.available_stock <> fs.total_stock - fs.locked_stock - fs.sold_stock
   OR fs.available_stock < 0;

-- 2) 台账滞留分布：按状态聚合，卡在非终态超阈值触发重投/补偿
SELECT state, COUNT(*) AS cnt, MIN(updated_at) AS oldest
FROM flash_sale_message_reconcile
WHERE state IN ('INIT', 'PUBLISHED', 'CONSUMED', 'ORDER_CREATED', 'EXPIRED')
GROUP BY state;

-- 3) 每个活动对账：预占、已落单、支付、过期、释放数量应能相互解释
SELECT m.flash_sale_id,
       SUM(m.state = 'ORDER_CREATED') AS order_created_msgs,
       SUM(m.state = 'PAID') AS paid_msgs,
       SUM(m.state = 'EXPIRED') AS expired_msgs,
       SUM(m.state = 'RELEASED') AS released_msgs,
       SUM(m.state = 'DEAD_LETTER') AS dead_msgs
FROM flash_sale_message_reconcile m
GROUP BY m.flash_sale_id;
```

目标监控指标（当前单机应用尚未全部导出，属于生产演进验收指标）：

- `flashdrop_entry_requests_total{result}`、`flashdrop_rate_limited_total{scope}`、`flashdrop_redis_eval_seconds`、`flashdrop_redis_outcome_total{result}`：入口漏斗与 Redis 延迟/结果。
- `flashdrop_stream_pending`、`flashdrop_mq_consumer_lag`、`flashdrop_mq_publish_fail_total`、`flashdrop_mq_retry_total`、`flashdrop_dlq_size`：投递与积压。
- `flashdrop_order_created_total`、`flashdrop_payment_total`、`flashdrop_expired_total`、`flashdrop_stock_gap`、`flashdrop_reconcile_gap`：业务结果与最终一致性。
- 告警：`stock_gap > 0`、`reconcile_gap > 0`、`dlq_size > 0`、MQ Lag 超阈值、Redis 不可用、对账任务超过 30 分钟未追平；触发后优先暂停活动预扣/写入口，保留现场与台账，绝不直接改库存掩盖差异。

### 8. 故障与降级场景矩阵

| 故障 | 系统行为 | 恢复与对账原则 |
| --- | --- | --- |
| 网关/WAF 过载 | 排队、快速 `429` 或静态只读降级；不进入 Redis 预扣 | 放量按压测曲线逐步恢复，保护核心交易 |
| Redis 不可用/主从切换 | 入口快速失败/排队/只读，**不直连 MySQL 接流量** | 恢复后校验 Redis 预占、Stream 与 MySQL 台账；必要时暂停重建 |
| Redis 漏预占/丢最近事件 | MySQL 仍由唯一与条件扣减约束兜底，绝不超卖；对应用户可能看到处理中/售罄 | 对账重放事件/补偿释放；不因 Redis 丢失就宣称订单成功 |
| MQ 堆积/延迟 | 入口背压暂停新预占或让用户排队；已预占事件最终可消费 | 扩容消费者/重试，检查 Lag 与订单落库；禁止预占无界增长 |
| MQ 重复投递/乱序 | 消费者按 `message_id` 唯一 + 台账状态条件更新忽略重复；乱序旧事件不覆盖终态 | 同 `saleId` 分区有序；重复消费幂等 ACK |
| 消费者提交后 ACK 前崩溃 | 对账表已 `ORDER_CREATED`；MQ 重投时幂等返回原订单 | 无需人工确认，按 `message_id` 自动恢复 |
| 支付成功但响应丢失 | 订单已是 `PAID`；重复支付/回调幂等返回回执 | 查询订单为准；不回补库存，不允许再关单 |
| 支付回调乱序/晚到 | 已 `EXPIRED` 的订单条件更新失败；渠道回执与关单状态进入对账 | 关单前查渠道；异常进入人工复核/退款流程，不盲目改状态 |
| 关单成功但 Redis 回补失败 | MySQL 已释放锁定并记 `EXPIRED`，Redis 标记待回补 | Reconciler 重试幂等 release Lua；失败不丢但持续告警 |
| 对账差异/死信 | 自动暂停该活动新预扣并告警 | 停现场、备份、按台账重放/补偿；差异清零且人工确认后恢复 |
| 时钟漂移 | 入口/消费者统一 NTP 对时；活动窗口与令牌用服务端时间 | Redis `nowMs` 由入口服务传入或受控时间；关键边界留缓冲，异常单调时钟/校验 |

### 9. 容量、压测与上线门禁（目标设计）

1. **先压测再承诺**：分别压测网关限流/等待室、Redis Lua 单分片、Relay/Stream、MQ 生产与消费、MySQL 库存行锁/事务与对账 SQL，再压端到端混合负载；目标至少验证预估峰值的 1.5–2 倍，并做持续运行、恢复与故障注入。
2. **必须验证的不变量**：成功订单数 ≤ 总库存；DB `locked_stock` / `sold_stock` / `available_stock` 永不为负且恒等式成立；同用户同活动订单 ≤ 1；幂等重试不新增；支付与关单互斥；超时只释放一次；Redis/MQ/MySQL 差异为 0，或每笔差异都有可追踪补偿单并最终清零。
3. **禁止上线情形**：无法解释对账差异、Redis 故障时没有降级/暂停策略、MQ 丢消息/重复消息无兜底、只压测成功路径、未验证死信/关单/补偿恢复。任何“已预占”都不能直接对用户宣称“下单成功/已支付”。
4. **当前仓库已验证的基线**：单机 SQLite WAL 版已完成 27 项自动化测试、500 并发抢 100 件压测（100 成功 / 400 `SOLD_OUT` / 0 异常）、真实 Chrome E2E 与 Prometheus 实抓；这些证据证明当前参考实现的不变量与观测有效，**不替代** Redis/MQ/MySQL 生产架构的容量与故障验收。

### 10. 当前代码对位与推荐落地顺序

当前已实现的核心代码与设计映射：

| 目标设计概念 | 当前单机实际实现 | 文件/证据 |
| --- | --- | --- |
| 入口限流/安全 | Fastify 钩子：来源头、Cookie 会话、角色/归属校验、固定窗口限流、CSP/安全头 | `server/src/app.ts`、`server/src/http.ts`、`server/src/limiter.ts` |
| 资格裁决/幂等/限购 | `createOrder` 在 `BEGIN IMMEDIATE` 事务中查幂等 → 时间窗 → 一人一单 → 限购 → 条件扣库存 → 插单 | `server/src/service.ts` |
| 库存表与最终约束 | SQLite `flash_sales.remaining_stock` + `CHECK`、`orders` 唯一键/状态 CHECK、外键、索引 | `server/src/db.ts` |
| 超时释放与支付互斥 | 条件更新 `PENDING_PAYMENT` + 扫描器/惰性清理/支付入口共享逻辑 | `server/src/service.ts`、`server/src/app.ts` |
| 对账/指标 | `integritySnapshot` 检查单机库存恒等式，Prometheus Gauge 暴露差异；运营台实时观测面板 | `server/src/metrics.ts`、`public/app.js` |
| 压测/证据 | 500 并发真实 HTTP + 幂等/冲突场景；E2E 真实 Chrome；Prometheus 实抓 | `server/scripts/stress.ts`、`scripts/e2e.mjs`、`docs/evidence/` |
| Redis / MQ / MySQL 生产化 | **尚未部署实现**；本 README 第 1–9 节是落地蓝图，不应当作为已具备的运行时能力 | — |

**推荐实现顺序（灰度演进，不做一次性大爆炸重构）**：

1. **先把 MySQL 作为旁路最终库**：部署 MySQL 8 库存/订单/对账表，影子消费者按 MySQL 事务落单，与当前 SQLite 路径双写对比/人工对账，验证约束与事务边界。
2. **引入 Redis 预扣 + Stream**：在网关后增加无状态入口，先只灰度部分活动走 Redis Lua；保留停机开关，异常时回退只读/排队而不是压 DB。
3. **接入 Relay 与 MQ**：先小流量验证 `INIT → PUBLISHED → ORDER_CREATED`、重复投递与进程崩溃恢复；开启 Reconciler 与 DLQ。
4. **接入支付与超时关单**：模拟/沙箱支付回调幂等、延迟消息 + 扫描、Redis/MySQL 双回补对账，完成故障注入。
5. **按压测门禁灰度扩量**：做完单组件与端到端 1.5–2 倍峰值压测、Redis/MQ/DB 故障演练与对账清零后再扩活动；在此之前 README 不宣称生产大促容量或 SLA。

### 11. 端到端时序图：从用户点击抢购到成功 / 失败

下面三张时序图按“同步入口 → 异步入库/补偿 → 当前实际单机实现”拆分。**图①、②是生产演进目标设计，当前未部署 Redis/MQ/MySQL；图③对应当前仓库真实可运行代码。** 读图时先看请求在哪个环节被限流/幂等拦截，再看结果何时才是真正的“抢购成功”。

#### 11.1 图①：点击抢购 → 网关限流 → Redis Lua 原子预扣

![时序图①：点击抢购到入口限流与 Redis 原子预扣](docs/assets/architecture/flash-sale-sequence-entry.png)

> 图源：[flash-sale-sequence-entry.svg](docs/assets/architecture/flash-sale-sequence-entry.svg)

链路重点：

1. **点击即生成幂等键并禁用按钮**：同一个确认窗口内网络失败重试继续带同一 `Idempotency-Key`；成功后的新购买意图才换键。客户端只提交 `quantity` 与请求头，价格、限购、时间窗以服务端预热数据为准。
2. **网关先分流/限流**：鉴权、IP/用户/活动级限流、可选等待室签名令牌。被限流/排队/非法令牌在网关直接 `429`、排队状态或 `403`，**不消耗 Redis、MQ、MySQL 资源**，请求链路立即结束。
3. **入口服务调用 Redis Lua**（`EVALSHA reserve.lua`）：一次脚本内依次做 `userId:idemKey` 幂等查重 → 每人限购 `bought` 校验 → `stock` 库存判断；成功才执行 `DECRBY stock + HINCRBY bought + HSET idem + XADD reservations`。
4. **同步失败分支**：`SOLD_OUT / USER_LIMITED / IDEM_CONFLICT / NOT_STARTED / PAUSED` 不扣库存、不写幂等、不写 Stream；入口按返回码映射为 `409` 业务错误或排队/降级提示，经网关返回浏览器。同键同参数命中 `REPLAY` 返回原 `reservationId`，不重复扣减；**幂等重放优先于“已购买/已售罄”判断**。
5. **预占成功只返回 `202 Accepted {reservationId, status:"PROCESSING"}`**：表示资格已预占、`RESERVED` 事件已进入 Redis Stream；**UX 显示“处理中/排队落单”，不能提前显示“抢购成功”**。浏览器继续按 `reservationId` 或幂等键轮询/查询订单。
6. Redis 不可用、MQ 堆积超阈值：入口快速失败/暂停预扣/只读排队，**不裸退到 MySQL 直连流量**；背压与资格未决数量必须观测。

#### 11.2 图②：Redis Stream → Relay → MQ → MySQL 落单成功 / 失败 / 补偿

![时序图②：MQ 异步入库到成功失败与补偿](docs/assets/architecture/flash-sale-sequence-order.png)

> 图源：[flash-sale-sequence-order.svg](docs/assets/architecture/flash-sale-sequence-order.svg)

链路重点：

1. **Relay 读 Stream 并先落 MySQL 消息对账表**：`XREADGROUP relay-group` 读取 `RESERVED` 事件；先 `INSERT flash_sale_message_reconcile(... state='INIT')`，再利用 `UNIQUE(message_id)` / 条件更新推进 `PUBLISHED`、记录 topic/partition/offset，最后 XACK Redis Stream。`INIT`/`PUBLISHED` 滞留超期由 Reconciler 使用**同一 `messageId`** 重投。
2. **MQ 至少一次投递**：发布 `flashdrop.reserve.v1`，以 `saleId` 分区；Broker ACK 后才把台账置 `PUBLISHED`。ACK 丢失允许重发；消费者按 `messageId` 幂等消化重复/延迟/乱序消息。
3. **消费者单个 MySQL 事务（成功路径）**：
   - 校验消息字段并分流：已是 `ORDER_CREATED/PAID/EXPIRED/RELEASED` 直接 ACK；`DEAD_LETTER` 不自动落单。
   - `BEGIN` → `INSERT reconcile(state='CONSUMED') ... ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)` → 按 `LAST_INSERT_ID()` 锁实际台账行，确认返回的 `message_id` 等于当前消息。
   - 条件预占库存：`UPDATE flash_sale_stock SET locked_stock=locked_stock+qty ... WHERE flash_sale_id=? AND total_stock-locked_stock-sold_stock >= qty`；`affected_rows=0` 进入库存不足失败分支。
   - 插入 `flash_sale_order`（`status='PENDING_PAYMENT'`，`UNIQUE(flash_sale_id,user_id)`、`UNIQUE(user_id,idem_key)`、`CHECK` 兜底），推进对账 `ORDER_CREATED`，`COMMIT` 成功后才 ACK MQ。
4. **成功结果**：浏览器查询读到正式订单，返回 `201/200 {orderNo, status:"PENDING_PAYMENT", expiresAt}`，提示“好物已为你锁定”并进入支付倒计时。**抢购成功=已创建待支付订单，不是已支付**；后续模拟支付 `PENDING_PAYMENT→PAID`，或到期 `EXPIRED` 并只回补一次库存。
5. **失败/竞争分支**：库存条件更新 0 行、唯一/CHECK 冲突或不可恢复字段错误导致 `ROLLBACK`，不留下半成品库存或订单。瞬时故障由 MQ 重试；不可恢复错误落 `DEAD_LETTER`（`last_error`、`retry_count`、告警、人工/工具重放），补偿器调用 `release.lua` 幂等回补 Redis 库存（`SISMEMBER released` 防重复，`INCRBY` 后不超过 `totalStock`）。
6. **幂等贯穿全链路**：浏览器同 `Idempotency-Key` 重试 → Redis `REPLAY` 原资格；MQ 重复投递 → MySQL 台账状态直接 ACK/唯一键防重复订单；提交后 ACK 前崩溃 → 重投读到 `ORDER_CREATED` 幂等返回原订单。

#### 11.3 图③：当前仓库实际运行链路（Fastify + SQLite WAL）

![时序图③：当前实际实现从点击抢购到 SQLite 落单](docs/assets/architecture/flash-sale-sequence-single-node.png)

> 图源：[flash-sale-sequence-single-node.svg](docs/assets/architecture/flash-sale-sequence-single-node.svg)。对应代码：`public/app.js`、`server/src/app.ts`、`server/src/routes/shop.ts`、`server/src/service.ts`、`server/src/db.ts`、`server/src/metrics.ts`。

当前已实跑代码的真实顺序：

1. 浏览器 `POST /api/activities/:id/orders`，带 Cookie、`X-Requested-With: flashdrop-web`、`Content-Type: application/json`、`Idempotency-Key`；点击后禁用按钮。
2. Fastify `onRequest` 生成请求/trace 标识，校验来源头/媒体类型/请求体上限、解析会话；再 `requireUser`，执行**每用户固定窗口限流**（默认 30 次/10 秒，先计数再业务）。未登录 `401`、非法来源 `403`、媒体类型错误 `415`、超限 `429` 均在业务/SQLite 之前结束。
3. 路由解析参数与幂等键，调用 `FlashSaleService.createOrder`；Service 先 `expireDueOrders(now)` 清理到期未支付订单（条件 `UPDATE→EXPIRED` 并回补一次库存），再进入 `BEGIN IMMEDIATE` 写事务。
4. 事务内顺序：**① 按 `(user_id, idempotency_key)` 幂等查重**（同活动同数量重放原单 `200 replayed:true`；不同参数 `IDEMPOTENCY_CONFLICT`）→ ② 校验活动存在/时间窗/该用户已有订单/每人限购 → ③ **条件扣减库存** `UPDATE flash_sales SET remaining_stock=remaining_stock-? WHERE id=? AND remaining_stock>=?`（0 行→`SOLD_OUT`）→ ④ `INSERT orders(... PENDING_PAYMENT, expires_at)`（`UNIQUE(flash_sale_id,user_id)`、`UNIQUE(user_id,idempotency_key)`、`CHECK` 金额/库存/状态时间）→ ⑤ `COMMIT`。
5. 任一步业务失败或约束冲突 `ROLLBACK`，路由统一返回受控错误 JSON：`SOLD_OUT / ALREADY_PURCHASED / LIMIT_EXCEEDED / IDEMPOTENCY_CONFLICT / ORDER_CONFLICT` 等，不暴露堆栈。
6. 成功提交后返回 `201`（重放 `200`）+ `X-Request-Id/X-Trace-Id/X-Server-Time/RateLimit-*`，前端显示“好物已为你锁定”待支付面板；同时写指标与脱敏请求日志。后续模拟支付与超时释放见[产品功能使用文档第 6 节](docs/产品功能使用文档.md#6-支付我的订单与超时释放)。

> 当前仓库**没有** Redis、MQ 或 MySQL 运行时：图①/②是生产演进目标设计，图③是已实现并验证的单机版本。两者共享“限流先于业务、幂等先于库存、数据库最终约束、支付/过期互斥、库存只释放一次”的核心口径。

#### 11.4 用户看到的状态与最终结果对照

| 阶段/HTTP 结果 | 服务端事实 | 是否抢购成功 | 用户下一步 |
| --- | --- | --- | --- |
| 网关 `429 RATE_LIMITED` / 排队中 / `403` 非法令牌 | 网关/限流拒绝，未触达 Redis/MQ/MySQL | 否 | 按 `Retry-After` 等待；不要无界点击 |
| Redis `SOLD_OUT` / `USER_LIMITED` / `IDEM_CONFLICT` / `NOT_STARTED` → 网关 `409` | 资格裁决失败；不扣库存、不写 Stream | 否 | 查看售罄/限购/活动时间提示；幂等冲突需重新打开确认弹窗 |
| Redis `REPLAY` 或 MySQL 重复消息 | 同幂等键/同 `messageId` 已处理；重放原 `reservationId` 或订单 | 按原结果 | 不要换新键重试；查询原请求状态 |
| `202 Accepted {reservationId, status:"PROCESSING"}` | Redis 资格已预占，事件已入 Stream，**订单尚未创建** | 尚未确定 | 按幂等键/`reservationId` 轮询；等待 `ORDER_CREATED` 或失败补偿 |
| `201/200 {orderNo, status:"PENDING_PAYMENT"}` | MySQL 订单已创建、库存已锁定；或当前单机 SQLite 同义状态 | **是（抢购成功，待支付）** | 在 `expiresAt` 前完成模拟支付；超时自动 `EXPIRED` 释放库存 |
| `PAID` 支付成功 | 订单已支付，`locked_stock→sold_stock`，GMV/去化率只按 `PAID` 统计 | 已成交 | 查看回执/我的订单 |
| 异步库存不足/约束失败/死信并补偿完成 | 消费事务 `ROLLBACK`，台账 `DEAD_LETTER`，Redis 幂等回补；无订单 | 否（最终失败） | 查看最终失败提示；若原请求已落单则重试拿回原订单，不重复扣 |
| `EXPIRED` 超时 | 订单超时未支付，库存只释放一次；同账号同活动不可再买 | 抢购成功但未成交 | 查看过期详情；库存可供其他用户 |

> 时序图源：[flash-sale-sequence-entry.svg](docs/assets/architecture/flash-sale-sequence-entry.svg)、[flash-sale-sequence-order.svg](docs/assets/architecture/flash-sale-sequence-order.svg)、[flash-sale-sequence-single-node.svg](docs/assets/architecture/flash-sale-sequence-single-node.svg)；由 `npm run generate:sequence-diagrams` 生成 SVG、`npm run render:flash-sale-diagrams` 导出 2× PNG。

## 配置

复制 `.env.example` 为 `.env` 后修改，重启生效；`.env` 已被 `.gitignore` 忽略。完整变量表与含义见 [docs/API.md](docs/API.md#配置变量) 或 `.env.example`。

关键默认值：`HOST=127.0.0.1`、`PORT=3000`、`DB_PATH=./data/flash-sale.db`、`ORDER_TTL_SECONDS=900`、`SWEEP_INTERVAL_MS=1000`、`ORDER_RATE_MAX=30/10s`、`AUTH_RATE_MAX=20/min`、`COOKIE_SECURE=false`、`METRICS_TOKEN` 可选。

## 压测

```powershell
npm run test:stress
# 自定义：默认 all（flash + idempotency + conflict）
$env:STRESS_SCENARIO = 'flash'
$env:STRESS_USERS = '1000'
$env:STRESS_STOCK = '150'
$env:STRESS_CONCURRENCY = '64'
npm run test:stress
```

- `STRESS_USERS` 2–5000，默认 500；`STRESS_STOCK` 1..USERS，默认 100；`STRESS_CONCURRENCY` 1–1024，默认 64。
- 每次场景使用独立临时 SQLite、随机端口与 30s 请求超时；不污染默认演示库。
- 输出 JSON 报告到 `docs/evidence/stress-report.json`，任一不变量断言失败退出非零。
- 默认 `all` 覆盖：并发抢购、幂等重放、同用户不同键冲突；同时抓取 `/metrics` 验证恒等差异为 0。

## 可观测体系与截图

```powershell
# 可选观测栈（本机 Docker 未运行时跳过，仅应用与 /metrics 也可单独使用）
$env:GRAFANA_ADMIN_PASSWORD = '请替换为本地强口令'
docker compose -f docker-compose.observability.yml up -d
```

- 应用：<http://127.0.0.1:3000>，运营台内嵌“实时可观测”面板。
- Prometheus：<http://127.0.0.1:9090>。
- Grafana：<http://127.0.0.1:3001>，预置数据源与 `FLASHDROP · 秒杀交易与可观测性` 看板（12 面板）。
- Alertmanager：<http://127.0.0.1:9093>，`observability/alertmanager/alertmanager.yml` 中 webhook 为本地占位，请替换为真实告警接收端。

指标定义、日志字段、告警阈值、排查手册见 [docs/observability.md](docs/observability.md)。

| 运营台 + 实时可观测 | 移动端首页 |
| --- | --- |
| ![运营台](docs/assets/screenshots/08-admin.png) | ![移动端首页](docs/assets/screenshots/12-mobile-home.png) |

更多截图在 `docs/assets/screenshots/`，由 `npm run test:e2e` 在隔离临时库真实操作后生成。

## 产品功能使用文档

完整图文说明书：[docs/产品功能使用文档.md](docs/产品功能使用文档.md)，包含系统架构图、页面入口与角色、商城浏览、注册登录、确认抢购、待支付/支付/过期订单、运营台口径、实时可观测、新建活动同步、移动端、常见提示与复现方式。

| 确认抢购：数量步进与应付金额 | 运营台：实时可观测与审计 |
| --- | --- |
| ![确认抢购弹窗](docs/assets/manual/05-buy-confirm-quantity2.png) | ![创建活动后的实时可观测与审计](docs/assets/manual/16-observability-audit.png) |
| **支付成功回执** | **移动端登录底部面板** |
| ![模拟支付成功回执](docs/assets/manual/08-payment-success.png) | ![移动端登录弹窗](docs/assets/manual/20-mobile-auth.png) |

23 张截图均在独立临时数据库与随机端口上由真实 Chrome 操作生成，操作覆盖注册、演示买家登录、2 件抢购、稍后支付、订单页支付、买家越权访问运营台、切换管理员、查看可观测面板、新建 ¥123.45 限量 15 件活动并同步首页、桌面与移动端布局，以及短 TTL 场景的过期订单列表与详情；捕获步骤与零错误结果见 [manual-capture-main.json](docs/evidence/manual-capture-main.json) 与 [manual-capture-expired.json](docs/evidence/manual-capture-expired.json)。

## 测试与验收

```powershell
npm run typecheck
npm run build
npm test
npm run test:stress
# 终端 A（隔离库）
$env:PORT = '3100'; $env:DB_PATH = '.tmp/e2e.db'; $env:LOG_LEVEL = 'warn'; npm start
# 终端 B（干净种子库）
$env:BASE_URL = 'http://127.0.0.1:3100'; npm run test:e2e
```

真实勘验结果与边界见 [docs/verification.md](docs/verification.md)；接口与 curl 示例见 [docs/API.md](docs/API.md)。

## 安全说明

- scrypt（N=16384, r=8, p=1）每用户随机盐哈希密码；会话令牌 32 字节随机，数据库仅存 SHA-256；Cookie `HttpOnly; SameSite=Lax; Path=/`，HTTPS 时可设 `COOKIE_SECURE=true`。
- 所有写 API 要求 `X-Requested-With: flashdrop-web` 与 `application/json`（≤ 32 KB）；无 CORS 放行。
- 响应带严格 CSP、`nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、`Permissions-Policy`。
- 前端动态文本全部经 `esc()` 转义；无内联脚本、样式与事件处理器。
- 日志不记录请求体、Cookie、密码、会话 token；统一错误不向客户端泄露堆栈。
- 演示账号和一键登录仅为本地演示；上线前必须移除/替换，并启用 HTTPS、`COOKIE_SECURE=true`、真实代理信任配置与外部告警接收端。
- 仓库不含任何真实外部环境凭证；根目录共享环境文档中的地址/账号未提交、未作为运行依赖。

## 明确边界

**已实现并验证**：文档 F1–F11 业务能力、SQLite 一致性与并发不变量、隔离压测三场景、Prometheus 指标/日志/Trace/审计/运营观测面板、Prometheus 与 Grafana 配置、真实 Chrome 桌面/移动端 E2E。

**未实现或未验证**：Redis Lua 预扣、MQ 异步落库、MySQL 多活、CDN/WAF/等待室、真实支付/回调/退款/对账、活动编辑下架、商品后台、自动备份、TLS 终止、跨浏览器矩阵、长时间稳定性与大促容量承诺。完整生产化演进保持为设计目标，不把规划写成已支持。

## 文档索引

- [docs/API.md](docs/API.md)：接口契约、错误码、curl 示例、配置变量
- [docs/产品功能使用文档.md](docs/产品功能使用文档.md)：图文产品功能使用说明、架构图解释、23 张操作截图与复现方式
- [docs/observability.md](docs/observability.md)：指标/日志/追踪/审计/告警/看板与排障手册
- [docs/verification.md](docs/verification.md)：实测命令、结果、环境与未验证边界
- [docs/assets/architecture/system-architecture.svg](docs/assets/architecture/system-architecture.svg) · [system-architecture.png](docs/assets/architecture/system-architecture.png)：系统架构图矢量源与高清导出
- [flash-sale-production-flow.svg](docs/assets/architecture/flash-sale-production-flow.svg) · [flash-sale-reconciliation-model.svg](docs/assets/architecture/flash-sale-reconciliation-model.svg)：高并发秒杀分流架构图与 MySQL 库存/对账模型图源文件（对应 PNG 同名）
- 端到端时序图：[flash-sale-sequence-entry.svg](docs/assets/architecture/flash-sale-sequence-entry.svg) · [flash-sale-sequence-order.svg](docs/assets/architecture/flash-sale-sequence-order.svg) · [flash-sale-sequence-single-node.svg](docs/assets/architecture/flash-sale-sequence-single-node.svg)（对应 PNG 同名）
- [docs/superpowers/specs/2026-12-20-flashdrop-design.md](docs/superpowers/specs/2026-12-20-flashdrop-design.md)：本次设计取舍
- [docs/superpowers/plans/2026-12-20-flashdrop-implementation.md](docs/superpowers/plans/2026-12-20-flashdrop-implementation.md)：实施计划
- [stress-report.json](docs/evidence/stress-report.json) · [e2e-report.json](docs/evidence/e2e-report.json) · [prometheus-live-check.json](docs/evidence/prometheus-live-check.json)
- [manual-capture-main.json](docs/evidence/manual-capture-main.json) · [manual-capture-expired.json](docs/evidence/manual-capture-expired.json)：使用说明截图捕获记录
