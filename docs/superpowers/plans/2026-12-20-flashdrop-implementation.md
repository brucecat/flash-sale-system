# FLASHDROP 秒杀系统 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 交付可本地运行的秒杀交易系统、隔离压测工具、可观测体系、浏览器验收与 GitHub 仓库。

**Architecture:** 模块化 Fastify 单体，Node 24 内置 SQLite WAL，原生 SPA；Prometheus 指标与运营观测 API 覆盖核心链路。

**Tech Stack:** TypeScript、Fastify 5、`node:sqlite`、`node:test`、prom-client、Playwright-core、Prometheus/Grafana 配置。

**Spec:** `docs/superpowers/specs/2026-12-20-flashdrop-design.md`

## Global Constraints

- 金额使用整数分；时间使用 Unix 毫秒；不使用浮点金额。
- 所有 SQL 使用参数绑定；不提交任何真实环境凭证或 `.env`。
- 默认监听 `127.0.0.1:3000`，数据库 `data/flash-sale.db`，支付时限 900 秒。
- 写接口要求 `X-Requested-With: flashdrop-web`；API 使用 `{error:{code,message,details?}}`。
- 不夸大边界：单机参考版，不含分布式 Redis/MQ/MySQL 部署。

## Review Focus

- 并发请求下库存恒等式与订单唯一性不被破坏。
- 重试同幂等键重放；同键不同参数冲突；无键请求仍受一人一单约束。
- 过期与支付竞争只允许一种结果，库存只回补一次。
- 会话、角色、订单归属与来源头不被绕过，响应不泄露堆栈或密钥。
- 前端所有动态文本转义且符合严格 CSP；移动端不横向溢出。

---

### Task 1: 工程与应用基础

**Files:** `package.json`, `tsconfig.json`, `.env.example`, `.gitignore`, `server/src/config.ts`, `server/src/errors.ts`, `server/src/security.ts`, `server/src/limiter.ts`

**Interfaces:** `loadConfig(env)` → `AppConfig`；`HttpError(status, code, message, details?)`；`hashPassword`, `verifyPassword`, `createSessionToken`, `hashToken`；`FixedWindowLimiter.hit(key, now)`。

- [x] 写配置、限流、密码与会话测试，确认因模块缺失失败。
- [x] 实现配置解析与范围校验、错误类型、scrypt 哈希、定时安全比较、带响应头的固定窗口限流。
- [x] 运行测试通过。

### Task 2: 数据库、种子与交易服务

**Files:** `server/src/db.ts`, `server/src/seed.ts`, `server/src/service.ts`, `server/scripts/reset-db.ts`

**Interfaces:** `openDb(path)` 执行迁移；`seedDemo(db)`；`FlashSaleService` 提供 `register/login/sessionUser/logout/listActivities/getActivity/createOrder/payOrder/listOrders/getAdminOverview/createActivity/sweepExpired/expireOrder`。

- [x] 写种子口径、注册登录、下单幂等、一人一单、限购、支付、过期释放、运营聚合、创建活动测试并确认失败。
- [x] 实现迁移（唯一/检查/外键/索引）、异步并行生成种子密码、交易事务与条件更新、惰性清理、审计。
- [x] 运行核心测试通过并核对种子 137 单 / 4,675,300 分 / 400 件。

### Task 3: Fastify 接口、安全与可观测性

**Files:** `server/src/metrics.ts`, `server/src/routes/*.ts`, `server/src/app.ts`, `server/src/index.ts`, `server/test/api.test.ts`, `server/test/concurrency.test.ts`, `server/test/observability.test.ts`

**Interfaces:** `buildApp(configOverrides?, deps?)` → Fastify 实例；`GET /api/health`、`GET /metrics`、`/api/admin/observability` 与文档 API。

- [x] 写接口/安全测试：来源头、CSP、Cookie、越权、限流、错误格式、路径白名单、脱敏日志；确认失败。
- [x] 实现请求钩子、路由、统一错误、安全头、静态资源、请求指标、trace/request id、日志与观测快照。
- [x] 写并发测试：300 用户抢 60 件；25 次同键并发；20 个不同键并发；15 支付 + 5 读取到期竞争；后台扫描器无请求自动释放；全部通过。
- [x] 写可观测测试：`/metrics` 业务计数、库存 gauge、恒等式差异为 0、审计记录与角色保护；通过。

### Task 4: 压测工具

**Files:** `server/scripts/stress.ts`

**Interfaces:** `npm run test:stress`，环境变量 `STRESS_USERS`、`STRESS_STOCK`、`STRESS_SCENARIO`，输出 `docs/evidence/stress-report.json`，失败退出非零。

- [x] 实现隔离临时库、随机端口、keep-alive HTTP 客户端、延迟分位与场景断言。
- [x] 覆盖 flash（默认 500 抢 100）、idempotency（同键重放）、conflict（不同键同用户）与混合校验。
- [x] 实跑并核对报告与库存恒等式。

### Task 5: 原生 SPA

**Files:** `public/index.html`, `public/styles.css`, `public/app.js`, `public/images/*.svg`

**Interfaces:** hash 路由 `#/`、`#/orders`、`#/admin`；调用任务 3 API；DOM 带稳定 `data-testid`。

- [x] 实现品牌化响应式商城、登录注册、抢购/支付弹窗、订单页、运营台（含观测面板）、新建活动。
- [x] 实现服务端时钟校准、倒计时、5 秒轮询、失败重试保留幂等键、键盘可达与焦点管理。
- [x] 浏览器实测关键交互与 390px 布局。

### Task 6: 可观测配置与运维文档

**Files:** `observability/**`, `docs/observability.md`, `scripts/e2e.mjs`, `README.md`, `docs/API.md`, `docs/verification.md`

- [x] 编写 Prometheus 抓取/告警规则、Alertmanager、Grafana 数据源/看板、可选 compose。
- [x] 实际运行 Prometheus 抓取本地应用并用 `promtool` 校验规则；保存证据。
- [x] 实现并运行 Playwright-core 真实 Chrome E2E，保存截图与报告并目视检查。
- [x] 补齐 README、API、可观测运维、验证记录与边界。

### Task 7: 终审、提交与 GitHub 发布

- [x] 重新运行 typecheck、build、test、stress、e2e；核对产物晚于最终改动。
- [x] 检查暂存文件与密钥；提交 main；`gh repo create brucecat/flash-sale-system --public --source . --remote origin --push` 或等价命令。
- [x] 核对远端提交、工作区干净与仓库 URL。
