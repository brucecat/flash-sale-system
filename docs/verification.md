# FLASHDROP 验收记录

验收日期：2026-12-20（Asia/Shanghai）
验收对象：本仓库当前 `main` 工作树；所有数字来自本轮实际执行生成的原始证据，不是从设计文档抄录。

## 1. 环境

| 项目 | 实测值 |
| --- | --- |
| 操作系统 | Windows 11（`win32 10.0.26200`，x64） |
| CPU / 内存 | 12th Gen Intel Core i7-1260P，16 逻辑处理器 / 15.7 GiB |
| Node.js | `v24.22.3`（项目 `devDependencies` 的本地 Node；系统默认 Node 20 缺少 `node:sqlite`） |
| npm | `10.8.2` |
| 数据库 | Node 内置 `node:sqlite`，SQLite WAL、外键、`busy_timeout=5000` |
| 浏览器 | Google Chrome `159.0.8154.60`，Playwright-core 无头模式 |
| Prometheus | `2.55.1` Windows amd64 官方发布包，SHA-256 `c1a3b8c0c305d7d4d9aaf836425653945a4aad4839bab32114bfe4ad97ff84ba` |
| 端口 | 应用默认 `127.0.0.1:3000`；E2E 隔离端口 `3100`；Prometheus 实抓 `127.0.0.1:9090` |

## 2. 静态检查与自动化测试

```powershell
npm run typecheck
# > tsc -p tsconfig.json --noEmit  → 退出码 0，无输出

npm run build
# > tsc -p tsconfig.json           → 退出码 0，生成 dist/

npm test
# ℹ tests 27
# ℹ pass 27
# ℹ fail 0
```

| 测试文件 | 用例数 | 覆盖内容 |
| --- | ---: | --- |
| `server/test/unit.test.ts` | 6 | 配置默认值与范围校验；scrypt 随机盐与校验；会话令牌 SHA-256；昵称/邮箱/密码校验；固定窗口限流计数、拒绝与重置；启动日志不含演示口令并按 `SEED_DEMO` 决定是否提示演示入口 |
| `server/test/service.test.ts` | 6 | 种子精确口径（62 用户、5 活动、137 单、400 库存、GMV ¥46,753.00、去化率 34.3%）；注册登录注销；幂等重放/冲突/一人一单/限购/售罄；支付与到期释放、越权 404、库存只回补一次；活动结束与过期扫描；创建活动校验、审计与运营总览 |
| `server/test/api.test.ts` | 6 | 健康检查、请求 ID、trace 透传、安全响应头；静态首页/图片白名单/路径穿越；来源头/内容类型/Cookie 属性/重复邮箱/错误 JSON；角色与订单归属权限；认证与下单限流头/Retry-After；413/415/400/401 错误映射 |
| `server/test/concurrency.test.ts` | 5 | 真实 HTTP 300 个不同用户并发抢 60 件 → 60 单/240 售罄/0 异常；25 次同键并发 → 1 创建 + 24 重放；20 个不同键同用户并发 → 1 成功 + 19 已购买；15 支付 + 5 读取到期竞争 → 全部过期/拒绝且只释放一次、其他用户可买；后台扫描器无 API 请求自动释放 |
| `server/test/observability.test.ts` | 4 | `/metrics` HTTP 与业务指标、库存 gauge、恒等式差异 0、抓取不自计；结构化日志 request/trace/耗时关联且不含密码/令牌/邮箱/Cookie；运营观测接口与审计日志 ADMIN 保护；`METRICS_TOKEN` Bearer 保护 |

关键测试断言已实际跑通：

- 并发抢购最终 `可售 0 + 锁定 60 + 已支付 0 = 总库存 60`，60 张订单号与用户均唯一。
- 到期竞争后 `可售 3 + 锁定 0 + 已支付 0 = 总库存 3`，`paid_at` 为空，`expired_at = expires_at`，15 个支付请求全部 `409 ORDER_EXPIRED`，5 个读取均见 `EXPIRED`。
- 后台扫描器测试在零 API 请求下，25ms 扫描间隔内将到期订单自动置 `EXPIRED` 并回补库存。

## 3. 隔离压测

命令：`npm run test:stress`
报告：[stress-report.json](evidence/stress-report.json)（生成时间 `2026-12-20T10:16:22.777Z`）

输入：`STRESS_SCENARIO=all`（默认）、`STRESS_USERS=500`、`STRESS_STOCK=100`、`STRESS_CONCURRENCY=64`。每次场景独立临时 SQLite 与随机端口，真实 HTTP keep-alive 连接池最多 64 条连接；客户端排队计入延迟，单次观测不代表 SLA。

| 场景 | 结果 | 耗时 / 吞吐 | 延迟（ms） | 库存恒等式 |
| --- | --- | --- | --- | --- |
| 并发抢购：500 用户抢 100 件 | **100 成功 `201` / 400 `409 SOLD_OUT` / 0 非预期**；100 行订单，用户与订单号各 100 唯一 | 620.18 ms / 806.2 req/s | P50 365.94 · P90 595.61 · P95 596.44 · P99 599.45 · max 600.18 | 可售 0 + 锁定 100 + 已支付 0 = 100 ✔ |
| 幂等重放：同一用户 24 并发同键 | **1 创建 / 23 重放 / 0 非预期**，同一订单 ID | 44.44 ms / 540.1 req/s | P50 40.95 · P95 41.81 · P99 42.30 | 可售 9 + 锁定 1 = 10，订单 1 行 ✔ |
| 同用户冲突：20 并发不同键 | **1 成功 / 19 `ALREADY_PURCHASED` / 0 非预期** | 40.21 ms / 497.4 req/s | P50 37.12 · P95 37.48 · P99 37.49 | 可售 9 + 锁定 1 = 10，订单 1 行 ✔ |

三个场景 `passed=true`；压测结束时抓取 `/metrics`，`flashdrop_inventory_invariant_violations 0`，各活动库存 gauge 与数据库一致。

## 4. 真实浏览器端到端验收与截图

准备：隔离临时库 `.tmp/e2e.db` + 独立端口 `3100`，构建后使用 `npm start` 启动；执行 `BASE_URL=http://127.0.0.1:3100 npm run test:e2e`。
报告：[e2e-report.json](evidence/e2e-report.json)

结果：**11 / 11 检查通过，14 张截图，`consoleErrors=[]`、`pageErrors=[]`、`failedRequests=[]`**。

| 步骤 | 验证要点 |
| --- | --- |
| 1. 桌面首页 | 标题、主视觉、至少 5 张活动卡片、所有可见图片加载、无横向溢出；截图 01、02 |
| 2. 登录弹窗 | 演示买家一键登录、当前用户“小满”、会话保持；截图 03 |
| 3. 确认抢购 | ¥89.00 应付、提交生成订单 `FS-20261220-0D2545906C`、待支付倒计时显示；截图 04、05 |
| 4. 模拟支付 | 成功回执含订单号、¥89.00、已支付；截图 06 |
| 5. 我的订单 | 已支付状态、刷新页面后会话与订单仍在、无溢出；截图 07 |
| 6. 权限切换 | 退出买家、管理员一键登录、导航出现运营台 |
| 7. 运营台与观测 | GMV ¥46,842.00（+¥89）、138 已支付、去化率 34.5%、实时可观测面板可见、库存恒等差异 0、指标链接 `/metrics`；截图 08 |
| 8. 新建活动 | 选择栖木台灯、¥123.45、库存 15、限购 2，创建成功；新增行且观测面板出现审计记录；截图 09、10 |
| 9. 同步商城 | 首页“即将开场”出现 ¥123.45 / 限量 15 件 / 尚未开抢卡片；截图 11 |
| 10. 移动端 390×844 | 首页无横向溢出、主视觉宽度适配、图片加载；截图 12、13 |
| 11. 移动端弹窗 | 底部登录面板宽度 ≤ 390、无横向溢出、Escape 可关闭；截图 14 |

截图均为真实 Chrome 在隔离临时库上操作后生成，代表验收当时状态；默认演示库未写入 E2E 订单/活动。部分截图已人工目视检查：首页桌面全页、运营台、确认抢购弹窗、移动端首页布局与层级正常。

### 4.1 产品功能使用文档操作截图

为 [产品功能使用文档](产品功能使用文档.md) 在独立临时库上重新操作并捕获 23 张截图：

```powershell
# 主流程：端口 3200 + .tmp/manual.db（全新隔离库）
$env:BASE_URL='http://127.0.0.1:3200'; $env:CAPTURE_MODE='main'; npm run capture:manual
# 过期态：端口 3201 + .tmp/manual-expire.db，ORDER_TTL_SECONDS=2 / SWEEP_INTERVAL_MS=200
$env:BASE_URL='http://127.0.0.1:3201'; $env:CAPTURE_MODE='expired'; npm run capture:manual
```

- 主流程 **12 / 12 检查通过，21 张截图**；过期场景 **3 / 3 检查通过，2 张截图**；两份报告 `consoleErrors=[]`、`pageErrors=[]`、`failedRequests=[]`。
- 实际操作包括：注册 `星野 / xingye@example.com` 并退出、演示买家一键登录、确认抢购步进为 2 件（应付 ¥178.00）、稍后支付并在订单页完成支付（订单 `FS-20261220-7CB632A290`）、买家访问运营台被拒并切换管理员、核对 GMV ¥46,931.00 / 138 单 / 去化率 34.8%、新建 ¥123.45 限量 15 件活动（ID 6）后去化率按总库存 415 重新计算为 33.5%、审计记录出现、首页即将开场同步、移动端 390×844 首页/登录/运营台无横向溢出，以及短 TTL 订单 `FS-20261220-09BF41E121` 自动过期且支付入口关闭。
- 捕获过程发现并修复 3 个前端交互缺陷：切换账号后登录弹窗被路由事件关闭的竞态；过期订单列表刷新后详情仍读到旧待支付缓存；在订单页支付后点击“查看我的订单”因 hash 未变化导致回执不关闭。修复后两轮捕获（含 E2E 回归）通过。
- 报告：[manual-capture-main.json](evidence/manual-capture-main.json) · [manual-capture-expired.json](evidence/manual-capture-expired.json)；图片目录：[assets/manual/](assets/manual/)。

## 5. 可观测与告警配置验证

### 5.1 `promtool` 与配置语法

```text
$ promtool check rules observability/prometheus/alerts.yml
Checking observability/prometheus/alerts.yml
  SUCCESS: 6 rules found

$ promtool check config observability/prometheus/prometheus.yml
Checking observability/prometheus/prometheus.yml
  SUCCESS: 1 rule files found
 SUCCESS: observability/prometheus/prometheus.yml is valid prometheus config file syntax
Checking observability\prometheus\alerts.yml
  SUCCESS: 6 rules found

$ docker compose -f docker-compose.observability.yml config --quiet
→ 退出码 0（compose config OK）

$ node -e "const d=require('./observability/grafana/dashboards/flashdrop-overview.json'); ..."
dashboard flashdrop-observability panels 12
```

### 5.2 Prometheus 实际抓取

由于本机 Docker Desktop 未运行，未启动 compose 容器；将同一份配置中的抓取目标改为 `127.0.0.1:3000` 与本地告警目标后，**直接运行官方校验过的 Prometheus 2.55.1 二进制**，对由 `npm start` 启动的应用实例实抓。

- 启动应用（隔离 `.tmp/prom.db`），执行真实登录、读取活动、下单 1 件咖啡并支付（¥89）；等待 Prometheus 5s 抓取周期。
- 通过 Prometheus HTTP API 查询，原始结果保存于 [prometheus-live-check.json](evidence/prometheus-live-check.json)，`passed=true`：

| 查询/检查 | 实测结果 |
| --- | --- |
| `up{job="flashdrop"}` | `1`，目标 `health="up"`，`lastError=""` |
| `/api/v1/rules` | 2 个规则组，6 条规则全部加载且无错误 |
| `flashdrop_inventory_invariant_violations` | `0` |
| `flashdrop_activity_stock_remaining{activity_id="1"}` | `66`（由种子 67 件扣减 1 件，与真实下单一致） |
| `flashdrop_payment_attempts_total{result="paid"}` | `1` |
| 交易后核验 | 订单 `201`、支付 `200`、支付后订单状态 `PAID` |

### 5.3 本轮未验证

- **Docker 观测栈未启动**：Prometheus/Grafana/Alertmanager 容器、Grafana 实际渲染 12 个面板、Alertmanager 路由与 webhook 实际投递均未做运行态验收；Grafana 看板仅验证 JSON 解析与结构，Prometheus 规则仅做 promtool 校验与二进制实抓加载。
- 告警触发后的通知到达（webhook 为占位地址）未验证；阈值未基于生产流量调优。
- 仅实测 Windows 11、Chrome 159；其他操作系统、Firefox/Safari/Edge 与真实移动设备未做矩阵验证；未做无障碍认证。
- 未做长时间稳定性、内存泄漏、故障注入、跨进程并发、多个服务实例共享数据库或分布式缓存/MQ/MySQL 验证。
- 支付为本地模拟，没有真实支付渠道、回调乱序、退款、对账或资损验证。
- 生产化演进（Redis Lua 预扣、MQ 可靠投递、MySQL 最终一致性、对账补偿、多可用区）未实现、未部署、未压测；本项目不提供大促 QPS/SLA 承诺。

## 6. 独立审查与修复

提交前由独立审查者只读复核当前工作树，未发现 Critical 或影响超卖、一人一单、幂等、到期释放、越权的阻断问题。已处理：

- **启动日志不含演示口令**：移除 `startup` 日志中的明文演示账号密码，改为仅在 `SEED_DEMO=true` 时提示演示邮箱与文档指引；新增单元测试断言启动日志字段不含任何演示口令，并验证 `SEED_DEMO=false` 时不再提示演示账号。
- **幂等重试按真实订单状态展示**：前端提交成功后若拿到 `PAID`/`EXPIRED` 的重放订单，直接显示回执/过期面板，而不是误显示待支付。
- **去除误导字段**：删除运营总览中与去化率重复但命名易误解的 `paidOrdersOnTotalStockRatePercent`，仅保留口径清晰的 `sellThroughRatePercent`。

保留说明：前端“演示账号一键登录”属于本地演示快捷入口，按 README 安全边界仅用于本地体验；非种子环境需移除该入口，不构成服务端鉴权绕过（仍走真实登录接口与角色校验）。

## 7. 证据索引

- [stress-report.json](evidence/stress-report.json)：压测环境、输入、各场景结果、延迟分位、恒等式断言、指标片段
- [e2e-report.json](evidence/e2e-report.json)：E2E 步骤、观察订单/活动、截图清单、错误列表
- [prometheus-live-check.json](evidence/prometheus-live-check.json)：Prometheus 版本、目标健康、规则清单、查询值与断言
- [assets/screenshots/](assets/screenshots/)：14 张真实 Chrome 截图
- [API.md](API.md) · [observability.md](observability.md) · [README](../README.md)
