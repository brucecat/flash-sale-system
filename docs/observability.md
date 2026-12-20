# FLASHDROP 可观测性与运维手册

本文说明已实现的指标、日志、链路上下文、审计、告警、看板、采集配置与处置流程。目标是把交易结果、性能、资源与库存不变量放进同一套可查询信号中。

## 1. 信号总览

| 信号 | 入口/存储 | 说明 |
| --- | --- | --- |
| Prometheus 指标 | `GET /metrics` | 请求量/状态/延迟、限流、业务结果、过期释放、各活动库存、恒等式差异、Node 进程默认指标 |
| 结构化 JSON 日志 | stdout（Pino） | 每个请求一条 `http_request`，含 request id、trace id、路由模板、状态、耗时、用户 id；未预期错误带 `err` |
| 请求关联 | `X-Request-Id`、`X-Trace-Id`、`traceparent` | 响应回显 request id/trace id；合法 W3C `traceparent` trace id 跨请求透传 |
| 审计日志 | `audit_logs` 表 / 管理 API / 运营台 | 运营创建活动写入操作人、目标、元数据、请求 ID、时间 |
| 实时快照 | `GET /api/admin/observability` / 运营台“实时可观测” | 当前实例请求总数、分位延迟、状态族、业务结果、最近 50 条请求样本（面板展示 30 条内前 8）、完整性与审计 |
| 健康检查 | `/api/health`、`/api/ready` | 执行 `SELECT 1` 检测数据库连接 |
| 可视化 | 运营台内嵌面板、Grafana 预置看板（12 面板） | Prometheus 为长期指标源；运营台面板便于本地即时查看 |
| 告警 | `observability/prometheus/alerts.yml` → Alertmanager | 6 条规则，覆盖可用性、5xx、延迟、限流、库存不变量、逾期待清理 |

边界：这是单进程观测；没有 OpenTelemetry Collector/OTLP 导出，也不保证跨进程链路持久化。`X-Trace-Id` / traceparent 用于日志关联，不替代分布式追踪后端。Prometheus 指标由应用进程内 `prom-client` 注册表生成。

## 2. Prometheus 指标

所有自有指标以 `flashdrop_` 开头；默认 Node.js 指标（`process_cpu_*`、`nodejs_heap_*`、`nodejs_eventloop_lag_*` 等）由 `prom-client` 采集。`/metrics` 抓取请求本身**不计入** HTTP 指标，避免自激噪声。

### HTTP

| 指标 | 类型 | 标签 | 含义 |
| --- | --- | --- | --- |
| `flashdrop_http_requests_total` | Counter | `method`、`route`、`status_code` | 请求计数；`route` 用路由模板（如 `/api/activities/:id/orders`），避免高基数原始路径 |
| `flashdrop_http_request_duration_seconds` | Histogram | `method`、`route`、`status_code` | 服务端响应耗时；桶 2ms–10s |
| `flashdrop_http_requests_in_flight` | Gauge | 无 | 处理中请求数 |
| `flashdrop_rate_limited_total` | Counter | `scope` = `auth` \| `order` | 限流拒绝次数 |
| `flashdrop_app_info` | Gauge | `version`、`node_version` | 应用版本恒为 1 |

### 交易业务

| 指标 | 类型 | 标签/取值 | 含义 |
| --- | --- | --- | --- |
| `flashdrop_order_attempts_total` | Counter | `result`：`created`、`replayed`、`sold_out`、`already_purchased`、`limit_exceeded`、`idempotency_conflict`、`not_started`、`ended`、`not_found`、`validation_error`、`order_conflict` | 下单业务判定结果；结果集受控、基数低 |
| `flashdrop_payment_attempts_total` | Counter | `result`：`paid`、`replayed`、`expired`、`not_found` | 支付业务结果 |
| `flashdrop_orders_expired_total` | Counter | 无 | 实际由待支付转为 `EXPIRED` 的订单数 |
| `flashdrop_stock_released_units_total` | Counter | 无 | 超时释放的库存件数 |

### 库存不变量与活动

| 指标 | 类型 | 标签 | 含义 |
| --- | --- | --- | --- |
| `flashdrop_activity_stock_remaining` | Gauge | `activity_id` | 各活动当前可售库存（`/metrics` 抓取时从数据库刷新） |
| `flashdrop_inventory_invariant_violations` | Gauge | 无 | 不满足 `remaining_stock + 待支付锁定 + 已支付 = total_stock` 或库存越界 CHECK 的活动数；正常为 0 |
| `flashdrop_overdue_pending_orders` | Gauge | 无 | `status='PENDING_PAYMENT' AND expires_at <= now` 的订单数；正常应接近 0 |

示例 PromQL：

```promql
# HTTP QPS
sum(rate(flashdrop_http_requests_total{job="flashdrop"}[1m]))

# 5xx 比例
sum(rate(flashdrop_http_requests_total{job="flashdrop",status_code=~"5.."}[2m]))
/
clamp_min(sum(rate(flashdrop_http_requests_total{job="flashdrop"}[2m])), 0.001)

# P95 秒
histogram_quantile(0.95, sum by (le) (rate(flashdrop_http_request_duration_seconds_bucket{job="flashdrop"}[2m])))

# 下单结果速率
sum by (result) (rate(flashdrop_order_attempts_total{job="flashdrop"}[1m]))

# 库存恒等差异（必须为 0）
max(flashdrop_inventory_invariant_violations{job="flashdrop"})
```

`METRICS_TOKEN` 非空时，抓取需配置 `Authorization: Bearer <token>`（不要把 token 提交到仓库）。

## 3. 结构化日志与链路关联

每个请求完成时（含 4xx/5xx）输出一行 Pino JSON，典型字段：

```json
{
  "level": 30,
  "time": 1797760657000,
  "service": "flashdrop",
  "version": "1.0.0",
  "reqId": "req-health-0001",
  "event": "http_request",
  "requestId": "req-health-0001",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "method": "GET",
  "route": "/api/health",
  "statusCode": 200,
  "durationMs": 1.23,
  "userId": null,
  "msg": "request completed"
}
```

- `X-Request-Id`：调用方提供且匹配 `^[A-Za-z0-9._:-]{8,128}$` 时沿用，否则生成 UUID，并回响应头。
- `traceparent`：接受小写/大写十六进制标准格式 `version-traceid-parentid-flags`，拒绝全零 trace/parent id 与 `ff` 版本，否则生成新 32 位十六进制 trace id；响应 `X-Trace-Id`。
- 日志不记录请求体、响应体、邮箱、密码、Cookie 或 Session Token；Pino `redact` 对 `authorization`、`cookie`、`set-cookie`、`password`、`token` 等字段兜底脱敏。
- 其他事件：`unhandled_error`（含 `err` 栈，仅日志）、`order_sweep`（有释放时记录数量）、`order_sweep_error`、`startup`、`startup_failed`、`shutdown`。
- 同一请求可在日志中以 `requestId`/`traceId` 搜索；运营台“最近请求样本”显示方法、路由、状态码、耗时、trace 前缀和用户 id 供快速定位。

## 4. 运营审计与完整性快照

- `audit_logs` 在 `createActivity` 的同一 SQLite 事务内写入：`actor_user_id`、`action='ACTIVITY_CREATED'`、`target_type='FLASH_SALE'`、`target_id`、`metadata_json`（商品、价格、库存、限购、时间窗）、`request_id`、`created_at`。
- `GET /api/admin/audit-logs?limit=20` 只允许 ADMIN；运营台展示最近 4 条。
- `GET /api/admin/observability` 返回运营指标之外的内存快照与 `integrity`：
  - `inventoryViolations`：直接 SQL 检查每个活动库存恒等式与范围；
  - `overduePendingOrders`：当前时钟下逾期待支付订单数；
  - `totalRemainingStock`、`pendingOrders`：辅助对账。
- 内存请求样本/延迟样本上限固定（最近 50 条、最近 5000 个延迟），避免无界增长；重启后清空，长期数据以 Prometheus 为准。

## 5. 告警规则

规则文件：`observability/prometheus/alerts.yml`。阈值是本地参考基线，应按压测与业务容忍度重新评审。

| 告警 | PromQL 摘要 | for | 级别 | 含义与首要动作 |
| --- | --- | --- | --- | --- |
| `FlashdropTargetDown` | `up{job="flashdrop"} == 0` | 30s | critical | 抓取目标不可达；检查应用进程、`HOST:PORT`、容器到宿主网络与 `/metrics` 凭证 |
| `FlashdropHttp5xxRatioHigh` | 2m 5xx 比例 > 2% | 1m | critical | 查看运营台最近 5xx 与 `unhandled_error` 日志，用 requestId/traceId 关联 |
| `FlashdropP95LatencyHigh` | 2m P95 > 500ms | 2m | warning | 排查慢路由、SQLite 写锁、磁盘 IO、事件循环延迟与流量突增 |
| `FlashdropRateLimitSurge` | 1m 限流拒绝速率 > 50/s | 1m | warning | 检查异常重试/脚本刷接口，结合网关日志定位来源；不要随意关闭限流 |
| `FlashdropInventoryInvariantViolation` | `max(inventory_violations) > 0` | 0s | critical | 立即停止写入流量（维护窗口/关闭入口），备份数据库，核对订单与库存，禁止直接改数掩盖问题 |
| `FlashdropOverduePendingOrders` | `max(overdue_pending_orders) > 0` | 2m | warning | 检查后台扫描器是否运行、`SWEEP_INTERVAL_MS`、数据库锁等待与长事务 |

Alertmanager 路由配置在 `observability/alertmanager/alertmanager.yml`：默认 webhook 是 `http://host.docker.internal:5001/flashdrop-alerts` **占位接收端**，上线前替换为真实接收端；`FlashdropTargetDown` 时抑制同服务其他告警。`send_resolved: true`。

## 6. Grafana 看板

预置文件：`observability/grafana/dashboards/flashdrop-overview.json`（UID `flashdrop-observability`，12 面板，5s 刷新，数据源 UID `flashdrop-prometheus`）。

面板覆盖：

1. HTTP 请求速率；
2. 5xx 响应比例；
3. P95 请求延迟；
4. 库存恒等式差异（0 为健康，≥1 红色）；
5. HTTP 速率按状态码；
6. P95 / P99 延迟曲线；
7. 下单业务结果速率（created/replayed/sold_out 等）；
8. 支付业务结果速率；
9. 各活动当前可售库存；
10. 过期释放、限流拒绝、释放件数速率；
11. 进程常驻内存 RSS；
12. Node.js 事件循环延迟。

数据源与看板 provider 配置通过 `observability/grafana/provisioning/` 挂载自动加载。

## 7. 启动观测栈

应用保持本机运行：

```powershell
npm start
# 另一终端；仅本地演示，请替换 Grafana 口令与 Alertmanager 接收端
$env:GRAFANA_ADMIN_PASSWORD = '请替换为强口令'
docker compose -f docker-compose.observability.yml up -d
```

| 服务 | 地址 | 说明 |
| --- | --- | --- |
| 应用 | <http://127.0.0.1:3000> | 商城、运营台、`/metrics` |
| Prometheus | <http://127.0.0.1:9090> | 抓取 `host.docker.internal:3000`（compose 已加 host-gateway） |
| Alertmanager | <http://127.0.0.1:9093> | 告警路由与静默 |
| Grafana | <http://127.0.0.1:3001> | 默认用户名 `admin`，口令取 `GRAFANA_ADMIN_PASSWORD`（缺省 `admin`，仅本地） |

> 本次验收环境中本机 Docker Desktop 未运行：实际做的是用同一份 Prometheus 配置改为本机目标，下载官方校验通过的 Prometheus 2.55.1 二进制实抓应用并用 `promtool` 校验；`docker compose config` 通过，但**未实际启动 Grafana/Alertmanager 容器，也未做告警 webhook 投递或 Grafana 浏览器渲染验收**。详见 [verification.md](verification.md)。

## 8. 故障排查与告警处置

### 目标不可达 / 健康检查失败

1. `Invoke-RestMethod http://127.0.0.1:3000/api/health`；若失败检查进程是否退出、端口监听与数据库文件可写可读。
2. 直接访问 `http://127.0.0.1:3000/metrics`；启用 `METRICS_TOKEN` 时检查 Prometheus 抓取配置是否带 Bearer 头。
3. 容器抓取时确认 `host.docker.internal` 可解析、应用监听地址不是仅容器回环（应用默认 `127.0.0.1`，Docker Desktop 通过宿主网关访问；Linux 可用 `--network=host` 或调整监听/防火墙）。
4. 查看启动日志 `event=startup_failed` 或进程 stderr 的配置校验错误。

### 5xx 或延迟升高

1. 运营台观察“最近请求样本”与 P95；按路由定位。
2. 在日志中搜索 `event=unhandled_error`，复制 `requestId`/`traceId`；调用方可用 `X-Request-Id` 回传同一标识。
3. SQLite 单写者：检查是否有长事务、外部进程长时间锁库、磁盘空间/IO、WAL 文件增长。高并发压测本身会抬升排队延迟，先区分负载与回归。
4. 确认不是把共享远端或生产负载直接压到本地参考实例；压测请使用独立临时库。

### 库存恒等式差异或逾期待支付

1. **先止损**：停止入口流量，保留现场，不在同库继续写；不要只拷贝运行中的主 `.db` 文件（WAL 模式需完整文件或停服/在线备份）。
2. 核对 SQL：
   ```sql
   SELECT fs.id, fs.total_stock, fs.remaining_stock,
          COALESCE(SUM(CASE WHEN o.status='PENDING_PAYMENT' THEN o.quantity ELSE 0 END),0) AS locked,
          COALESCE(SUM(CASE WHEN o.status='PAID' THEN o.quantity ELSE 0 END),0) AS paid
   FROM flash_sales fs LEFT JOIN orders o ON o.flash_sale_id = fs.id
   GROUP BY fs.id
   HAVING fs.remaining_stock + locked + paid <> fs.total_stock;
   ```
3. 查 `audit_logs`、订单时间线与日志；修复必须走审计与备份，禁止直接改库存制造表面一致。
4. 逾期待支付先看扫描器是否被关闭（`SWEEP_INTERVAL_MS=0` 仅靠惰性清理会出现该指标 >0，这是预期解释）；否则检查事件循环阻塞、SQLite 锁等待。

### 限流骤增

检查登录/注册与下单限流配置、是否存在脚本重试或压测目标未隔离。限流按 IP（认证）或用户（下单）计数；日志不落 IP，需结合反向代理访问日志。调整阈值只适用于受控本地环境并需重启。

### 日志关联与敏感信息

- 日志中的 `requestId` 与响应头 `X-Request-Id` 一致；`traceId` 与 `X-Trace-Id` 一致。
- 禁止在业务代码或日志字段中写入密码、会话 token、完整 Cookie、请求体或真实凭证；测试已断言日志不包含注册口令与会话令牌。
