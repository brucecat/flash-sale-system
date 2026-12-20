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
- [docs/superpowers/specs/2026-12-20-flashdrop-design.md](docs/superpowers/specs/2026-12-20-flashdrop-design.md)：本次设计取舍
- [docs/superpowers/plans/2026-12-20-flashdrop-implementation.md](docs/superpowers/plans/2026-12-20-flashdrop-implementation.md)：实施计划
- [stress-report.json](docs/evidence/stress-report.json) · [e2e-report.json](docs/evidence/e2e-report.json) · [prometheus-live-check.json](docs/evidence/prometheus-live-check.json)
- [manual-capture-main.json](docs/evidence/manual-capture-main.json) · [manual-capture-expired.json](docs/evidence/manual-capture-expired.json)：使用说明截图捕获记录
