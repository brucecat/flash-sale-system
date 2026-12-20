import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT = resolve(process.cwd(), 'docs/assets/architecture');
const COLORS = {
  ink: '#153a30',
  green: '#176a54',
  red: '#ac3d32',
  gold: '#a76712',
  blue: '#2a6d88',
  purple: '#654888',
  slate: '#4e625b',
};
const TONES = {
  ink: { fill: '#fffaf1', stroke: '#d6cbb8', text: '#153a30', sub: '#456158' },
  green: { fill: '#e5f2ec', stroke: '#9ecbb9', text: '#155844', sub: '#376959' },
  red: { fill: '#fae7e2', stroke: '#e2b2a7', text: '#8d3228', sub: '#7e493f' },
  gold: { fill: '#fff3da', stroke: '#e4c17d', text: '#6a4511', sub: '#775c2e' },
  blue: { fill: '#e6f1f6', stroke: '#a8c9d7', text: '#21546a', sub: '#406675' },
  purple: { fill: '#efe8f7', stroke: '#c9b8de', text: '#523c70', sub: '#665078' },
  slate: { fill: '#eef2ef', stroke: '#c3d1ca', text: '#314f46', sub: '#50675f' },
};
const FONT = `font-family="'Microsoft YaHei','PingFang SC','Noto Sans SC',Arial,sans-serif"`;
const MONO = `font-family="Consolas,'Cascadia Mono','Courier New',monospace"`;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const arr = (value) => (Array.isArray(value) ? value : value ? [value] : []);

const msg = (from, to, kind, label, sub = '', tone = 'ink', extra = {}) => ({ type: 'msg', from, to, kind, label: arr(label), sub: arr(sub), tone, ...extra });
const req = (from, to, label, sub = '', tone = 'ink') => msg(from, to, 'request', label, sub, tone);
const res = (from, to, label, sub = '', tone = 'ink') => msg(from, to, 'response', label, sub, tone);
const action = (who, title, sub = '', tone = 'ink', width = 360) => ({ type: 'action', who, title, sub: arr(sub), tone, width });
const note = (lines, tone = 'ink', options = {}) => ({ type: 'note', lines: arr(lines), tone, ...options });
const phase = (title, sub = '') => ({ type: 'phase', title, sub });
const outcome = (tone, title, lines) => ({ type: 'outcome', tone, title, lines: arr(lines) });

const diagrams = [
  {
    name: 'flash-sale-sequence-entry',
    width: 1700,
    title: '时序图 ①：点击抢购 → 入口限流与 Redis 原子预扣',
    subtitle: '生产演进目标方案（设计，未部署）· 同步阶段：请求如何被限流、幂等、快捷拒绝，或变为“已预占/处理中”',
    badge: '目标设计稿 · 同步入口阶段',
    participants: [
      { id: 'browser', x: 145, label: '用户浏览器', sub: '确认弹窗 · 幂等键 · 轮询', tone: 'gold' },
      { id: 'gateway', x: 615, label: 'WAF + API 网关', sub: '鉴权 · 限流 · 等待室令牌', tone: 'blue' },
      { id: 'entry', x: 1085, label: '秒杀入口服务', sub: '无状态多副本 · 不直连 MySQL', tone: 'ink' },
      { id: 'redis', x: 1555, label: 'Redis Cluster', sub: '{saleId} 同 slot · Stream', tone: 'red' },
    ],
    items: [
      phase('阶段 A｜用户点击，请求进入分流闸门（同步）'),
      req('browser', 'gateway', 'POST /api/activities/:id/orders', [
        'Cookie 会话 + X-Requested-With + JSON + Idempotency-Key',
        '点击即禁用按钮；网络失败重试复用同一幂等键',
      ], 'gold'),
      action('browser', '生成一次确认窗口的幂等键', 'crypto.randomUUID()；只有成功后的新购买意图才换新键', 'gold', 360),
      action('gateway', 'WAF / 网关：鉴权 + 多级限流 + 等待室令牌', [
        'IP / 用户 / 活动维度固定或滑动窗口；限流超限快速拒绝',
        '可选排队：签名、短时、绑定活动/用户的等待室令牌',
      ], 'blue', 430),
      res('gateway', 'browser', '429 RATE_LIMITED / 排队中 / 403 非法令牌', '返回 Retry-After 或队列状态；不触达 Redis、MQ、MySQL，失败链路结束', 'red'),
      phase('阶段 B｜入口服务调用 Redis Lua：一次原子完成资格裁决'),
      req('gateway', 'entry', '放行写请求', '携带可信 userId、活动/快照版本、令牌校验结果；价格/限购不由客户端决定', 'blue'),
      req('entry', 'redis', 'EVALSHA reserve.lua（KEYS: meta, stock, bought, idem, reservations）', [
        'ARGV: userId, idemKey, qty, reservationId, nowMs, expireAtMs, requestHash',
      ], 'red'),
      action('redis', 'Lua 在 Redis 单线程内原子执行', [
        '① 幂等查重（userId:idemKey） → 同参数 REPLAY / 不同参数 IDEM_CONFLICT',
        '② 每人限购检查 → ③ 可售库存判断 → 不满足直接返回，不扣不减',
        '④ 满足则 DECRBY stock + HINCRBY bought + HSET idem + XADD reservations',
      ], 'red', 500),
      res('redis', 'entry', [
        'SOLD_OUT / USER_LIMITED / IDEM_CONFLICT / NOT_STARTED / PAUSED / REPLAY',
      ], '失败分支：不扣库存、不写幂等、不写 Stream；REPLAY 返回原 reservationId，不重复扣减', 'red'),
      res('entry', 'gateway', '409 业务失败 / 200 REPLAY 原 reservationId', '失败仅返回受控错误码；重放优先于“已购买/售罄”判断，不产生新订单', 'red'),
      res('gateway', 'browser', '409 { code, message } / 200 REPLAY', '网页显示明确提示：已售罄、超限购、幂等冲突或继续查询原请求；失败链路结束', 'red'),
      phase('阶段 C｜预占成功：资格与事件已落 Redis，但还不是正式订单'),
      res('redis', 'entry', 'OK { reservationId, stockAfter }', '同一 Lua 已原子写入：stock −qty、bought +qty、idem → reservationId|qty、XADD RESERVED 事件', 'green'),
      res('entry', 'gateway', '202 Accepted { reservationId, status: "PROCESSING" }', '只承诺“已预占/处理中”，不提前宣称下单成功；写失败/重试交给 Stream + MQ', 'green'),
      res('gateway', 'browser', '202 Accepted { reservationId, status: "PROCESSING" }', '前端提示“正在为你锁定…”→ 继续轮询订单；Redis 预占成功不等于 MySQL 订单已创建', 'green'),
      note([
        '客户端后续：按 reservationId / 幂等键查询处理结果；成功拿到订单号进入待支付倒计时，最终失败显示 SOLD_OUT/FAILED。',
        '下一阶段见图②：Redis Stream → Relay → MySQL 对账表 → MQ → 订单消费者 → MySQL 库存/订单最终真相。',
      ], 'gold'),
    ],
    footer: [
      { title: '限流先闸', lines: ['网关/WAF 先拒绝超限、排队和非法令牌', '被拒请求不消耗 Redis/MQ/MySQL 资源'] },
      { title: '幂等前置', lines: ['浏览器稳定复用 Idempotency-Key', 'Redis Lua 以 userId:idemKey 原子去重'] },
      { title: 'Redis 只做资格裁决', lines: ['DECRBY/HINCRBY/HSET/XADD 一个 Lua 原子完成', '资格预扣 ≠ 订单成功；异步落库见图②'] },
    ],
    disclaimer: '说明：本图为生产演进目标设计，不表示当前仓库已部署 Redis / MQ / MySQL；当前已实现的 SQLite 单机时序见图③。',
  },
  {
    name: 'flash-sale-sequence-order',
    width: 1900,
    title: '时序图 ②：MQ 异步入库 → 抢购成功 / 失败 / 补偿',
    subtitle: '生产演进目标方案（设计，未部署）· 异步阶段：至少一次投递 + 幂等消费 + MySQL 最终防线 + 对账补偿',
    badge: '目标设计稿 · 异步落单阶段',
    participants: [
      { id: 'redis', x: 130, label: 'Redis Cluster', sub: 'reservations / released', tone: 'red' },
      { id: 'relay', x: 458, label: 'Relay 消费组', sub: '读 Stream · 落台账 · 重投', tone: 'purple' },
      { id: 'mysql', x: 786, label: 'MySQL InnoDB', sub: '对账表 · 库存表 · 订单表', tone: 'green' },
      { id: 'mq', x: 1114, label: '消息队列 MQ', sub: 'at-least-once · 重试 · DLQ', tone: 'blue' },
      { id: 'consumer', x: 1442, label: '订单消费者', sub: '按 messageId 幂等 · 单事务', tone: 'ink' },
      { id: 'ops', x: 1770, label: 'Reconciler / 补偿', sub: '对账 · 重投 · 释放', tone: 'gold' },
    ],
    items: [
      phase('阶段 D｜Redis Stream → Relay → MySQL 对账台账 → MQ（削峰与可靠投递）'),
      req('relay', 'redis', ['XREADGROUP relay-group', 'STREAMS fs:{saleId}:reservations >'], '读取 RESERVED 预占事件；pending 可重读，Relay 崩溃可恢复', 'red'),
      res('redis', 'relay', ['RESERVED event { messageId, saleId, userId, idemKey,', 'qty, price, version, requestHash }'], 'messageId = reservationId；事件仅在 Lua 预占成功时原子写入', 'red'),
      req('relay', 'mysql', 'INSERT flash_sale_message_reconcile ... state = "INIT"', 'UNIQUE(message_id) 幂等；ON DUP KEY UPDATE id=LAST_INSERT_ID(id)，只拿行不推进状态', 'green'),
      res('mysql', 'relay', '台账行已存在 / 新建成功', '超时滞留 INIT 由 Reconciler 用同一 messageId 重发', 'green'),
      req('relay', 'mq', 'PUBLISH topic=flashdrop.reserve.v1  key=saleId', '消息体包含 messageId + requestHash + 商品价格快照；同活动分区有序', 'blue'),
      res('mq', 'relay', 'Broker ACK', '若 ACK 丢失：允许重发，消费者按 messageId 幂等处理', 'blue'),
      req('relay', 'mysql', 'UPDATE reconcile SET state="PUBLISHED", mq_topic=?, partition=?, offset=?', '记录发布轨迹；随后才推进 Stream 消费位点', 'green'),
      req('relay', 'redis', 'XACK stream entry', 'Relay 在 XACK 前崩溃：Stream pending 重新投递；投递语义为至少一次', 'red'),
      phase('阶段 E｜MQ 消费 → MySQL 最终真相（成功路径：幂等事务 + 条件库存 + 唯一订单）'),
      req('mq', 'consumer', 'DELIVER RESERVED 消息（可能重复、延迟、乱序）', '消费者只处理已获资格的消息；单实例故障由 MQ 重投', 'blue'),
      action('consumer', '消息校验 + 幂等分流', [
        '校验 messageId / requestHash / 活动版本 / 必填字段',
        '已 ORDER_CREATED / PAID / EXPIRED / RELEASED → 直接 ACK',
        'DEAD_LETTER → 转人工/补偿；不可恢复字段错误 → 告警并记录台账',
      ], 'ink', 660),
      req('consumer', 'mysql', ['BEGIN; INSERT reconcile(... state="CONSUMED")', 'ON DUP KEY UPDATE id=LAST_INSERT_ID(id);'], [
        'SELECT ... WHERE id=LAST_INSERT_ID() FOR UPDATE；',
        '校验返回的 message_id 等于当前消息',
      ], 'green'),
      res('mysql', 'consumer', 'reconcile row { id, message_id, state, order_no, retry_count }', '已终态幂等返回；若命中其他 message_id 的唯一键 → 冲突补偿，不重复扣/插单', 'green'),
      req('consumer', 'mysql', 'UPDATE flash_sale_stock SET locked_stock=locked_stock+qty, version=version+1', 'WHERE flash_sale_id=? AND total_stock - locked_stock - sold_stock >= qty', 'green'),
      res('mysql', 'consumer', 'affected_rows = 1（行锁获取成功）', '可售足够；若 affected_rows = 0 → 库存不足/超卖防护，走失败分支', 'green'),
      req('consumer', 'mysql', 'INSERT flash_sale_order(... status="PENDING_PAYMENT", idem_key, expires_at)', 'UNIQUE(sale_id,user_id) 一人一单 · UNIQUE(user_id,idem_key) 幂等 · CHECK 金额/状态时间', 'green'),
      req('consumer', 'mysql', ['UPDATE reconcile SET state="ORDER_CREATED", order_no=?', 'WHERE id=? AND message_id=? AND state="CONSUMED"'], '订单 + 库存预占 + 对账状态在同一事务原子提交', 'green'),
      req('consumer', 'mysql', 'COMMIT', '只有提交成功才视为正式落单；任意异常走 ROLLBACK', 'green'),
      res('mysql', 'consumer', 'COMMIT OK', '提交成功；此时订单才可被查询为 PENDING_PAYMENT', 'green'),
      req('consumer', 'mq', 'ACK message（COMMIT 之后）', '提交后、ACK 前进程崩溃 → MQ 重投 → 读到 ORDER_CREATED 后幂等 ACK，不重复落单', 'blue'),
      phase('阶段 F｜成功、失败、重复与补偿分支'),
      outcome('green', '成功（抢购成功 = 已锁定待支付订单）', [
        '客户端按 reservationId / 幂等键轮询：读到 ORDER_CREATED → 返回 201/200 { orderNo, status: "PENDING_PAYMENT", expiresAt }。',
        '前端切换“好物已为你锁定”，显示 ¥应付金额与支付倒计时；此时尚未 PAID，进入模拟支付/超时关单流程。',
      ]),
      res('mysql', 'consumer', '失败分支：affected_rows = 0 / UNIQUE 或 CHECK 冲突 / 字段不可恢复', '例如库存不足、user+idem 冲突、sale+user 已存在、金额校验失败', 'red'),
      req('consumer', 'mysql', 'ROLLBACK（回滚整个事务）', '不留下半成品库存变动、订单或对账 ORDER_CREATED', 'red'),
      action('consumer', '异常分类与重试', [
        '瞬时故障（锁等待/连接断开）→ NACK/重试主题，指数退避；超过上限 → DEAD_LETTER',
        '业务/不可恢复错误 → 对账表 DEAD_LETTER + last_error + retry_count',
        '告警并进入补偿；不静默丢弃，人工/工具按 messageId 重放',
      ], 'red', 680),
      req('ops', 'redis', '补偿任务调用 release.lua（按 reservationId 幂等）', [
        'SISMEMBER released → 已释放返回 ALREADY_RELEASED；',
        '否则校验 totalStock：INCRBY stock + SADD released + XADD release-events',
      ], 'gold'),
      action('ops', 'Reconciler：对账、重投、回补、暂停', [
        'INIT/PUBLISHED 滞留 >30s → 同 messageId 重投',
        'EXPIRED 未回补 → 重试 release.lua；成功后推进 RELEASED',
        'reconcile_gap / stock_gap > 0 → 告警并暂停活动预扣',
      ], 'gold', 630),
      note([
        '最终失败返回：若最终无法落单且补偿释放完成，客户端查询得到 409 SOLD_OUT / FAILED；若原请求已落单，重试返回原订单而不是重复扣减。',
        '重复/重放：MQ 重复投递 → MySQL 对账表幂等 ACK；客户端同 Idempotency-Key 重试 → Redis REPLAY / MySQL 唯一约束保证只生成一张订单。',
      ], 'red'),
    ],
    footer: [
      { title: '消息队列语义', lines: ['Relay 先落 MySQL 台账 INIT 再发布 MQ', '至少一次投递；重复由 messageId + 唯一键消化'] },
      { title: 'MySQL 最终防线', lines: ['库存条件 UPDATE + 唯一订单 + 对账状态同事务', '提交后才 ACK；失败回滚并由重试/死信补偿'] },
      { title: '结果口径', lines: ['202 处理中 ≠ 抢购成功', '正式成功 = 订单 PENDING_PAYMENT；失败可追踪、可补偿'] },
    ],
    disclaimer: '说明：本图为生产演进目标设计；当前仓库实际运行的是 SQLite 单机实现，其时序见图③，二者数据口径一致但运行时组件不同。',
  },
  {
    name: 'flash-sale-sequence-single-node',
    width: 1900,
    title: '时序图 ③：当前仓库已实现 · 点击抢购到 SQLite 落单',
    subtitle: '实际运行版本（Fastify + SQLite WAL 单机强一致）· 无 Redis / MQ / MySQL；限流、幂等、条件扣减与回滚均在此链路',
    badge: '当前已实现 · 真实代码路径',
    participants: [
      { id: 'browser', x: 137, label: '用户浏览器', sub: 'SPA 确认弹窗 · 幂等键', tone: 'gold' },
      { id: 'fastify', x: 544, label: 'Fastify 入口/路由', sub: '钩子 · Cookie 会话 · 限流 · 统一错误', tone: 'blue' },
      { id: 'service', x: 951, label: 'FlashSaleService', sub: '领域校验 · 事务编排 · 状态机', tone: 'ink' },
      { id: 'sqlite', x: 1358, label: 'SQLite WAL', sub: 'BEGIN IMMEDIATE · 约束 · 条件 UPDATE', tone: 'green' },
      { id: 'observe', x: 1765, label: '指标 / 结构化日志', sub: 'MetricsCollector · Pino', tone: 'purple' },
    ],
    items: [
      phase('阶段 1｜浏览器点击抢购：一次 HTTP 写请求'),
      req('browser', 'fastify', 'POST /api/activities/:id/orders', [
        'Headers: Cookie fs_session · X-Requested-With: flashdrop-web · Content-Type: application/json · Idempotency-Key',
        'Body: { quantity }；打开确认弹窗时生成幂等键，点击期间禁用按钮，网络失败重试复用同一键',
      ], 'gold'),
      action('fastify', 'onRequest 安全钩子', [
        '生成/透传 X-Request-Id、TraceId；校验请求来源头 + content-type + ≤32KB 请求体',
        '解析 Cookie → service.sessionUser(token) 查询用户会话（数据库只存 token SHA-256）',
      ], 'blue', 440),
      res('fastify', 'browser', '401 AUTH_REQUIRED / 403 BAD_REQUEST_ORIGIN / 415 BAD_REQUEST', '未登录、来源非法或媒体类型错误：在业务处理前结束（统一错误 JSON + 安全头）', 'red'),
      action('fastify', 'requireUser + 固定窗口限流 + 路由参数解析', [
        '限流键 user:<userId>；默认每 10 秒 30 次；429 RATE_LIMITED + Retry-After + RateLimit-* 响应头',
        '限流在参数/业务处理之前计数；售罄和重复请求同样计入窗口',
      ], 'blue', 450),
      res('fastify', 'browser', '429 RATE_LIMITED（已超过固定窗口）', '不进入 Service / SQLite 事务，不扣任何库存；429 日志与指标记录', 'red'),
      phase('阶段 2｜领域服务：清理过期 → BEGIN IMMEDIATE → 幂等/业务校验 → 条件扣减 → 插单'),
      req('fastify', 'service', 'createOrder(userId, activityId, quantity, idempotencyKey)', '路由校验 ID/参数；缺省幂等键生成 srv-<uuid>；显式幂等键长度 1–128 且无控制字符', 'ink'),
      req('service', 'sqlite', 'expireDueOrders(now)：清理到期未支付订单（事务外先执行）', 'SELECT 到期 PENDING_PAYMENT；逐单条件 UPDATE→EXPIRED，成功才 MIN(total_stock, remaining+qty) 回补库存', 'green'),
      res('sqlite', 'service', '到期清理数量（通常 0；每单最多释放一次）', '后台 Sweeper 通常每 1000ms 执行同一逻辑；读/支付/下单也会惰性清理', 'green'),
      action('service', 'BEGIN IMMEDIATE → 事务开始（SQLite 单写者串行）', [
        '后续任何业务异常 / 唯一冲突 / 未预测错误都统一 ROLLBACK，不留下库存或订单半成品',
      ], 'ink', 390),
      req('service', 'sqlite', '① SELECT orders WHERE user_id=? AND idempotency_key=?', '幂等查重优先于“已购买/已售罄”；这是网络重试恢复原订单的关键顺序', 'green'),
      res('sqlite', 'service', '已有同键订单？同活动+同数量 → REPLAY；不同 → IDEMPOTENCY_CONFLICT', '重放直接返回原订单 200，不再扣库存；无订单则继续新下单判断', 'green'),
      req('service', 'sqlite', 'SELECT flash_sales JOIN products WHERE id=?；查该用户本活动已有订单', '校验活动存在 → now ∈ [startsAt, endsAt) → 已有订单则 ALREADY_PURCHASED → quantity ≤ perUserLimit', 'green'),
      res('sqlite', 'service', '活动快照 + 时间窗/已有订单/限购校验结果', '任一不满足：相应 404/409 业务错误并回滚，库存不变', 'green'),
      req('service', 'sqlite', 'UPDATE flash_sales SET remaining_stock=remaining_stock-? WHERE id=? AND remaining_stock>=?', '条件更新一步完成判断+扣减；禁止先 SELECT 库存再 UPDATE；affected_rows=0 → SOLD_OUT', 'green'),
      res('sqlite', 'service', 'changes = 1（扣减成功）/ changes = 0（库存不足）', '库存不足回滚并返回 409 SOLD_OUT；CHECK 约束保证 remaining_stock ∈ [0,total_stock]', 'green'),
      req('service', 'sqlite', 'INSERT INTO orders(order_no, ..., status="PENDING_PAYMENT", idempotency_key, expires_at)', '订单号随机唯一；expires_at=created_at+ORDER_TTL；UNIQUE(flash_sale_id,user_id) + UNIQUE(user_id,idempotency_key) 兜底', 'green'),
      req('service', 'sqlite', 'COMMIT', '库存扣减与订单插入同一事务提交；任何 CHECK/UNIQUE 失败使事务整体回滚', 'green'),
      res('sqlite', 'service', '提交成功：order（PENDING_PAYMENT）/ 失败已回滚', '唯一约束冲突按已知键映射为幂等重放/已购买/ORDER_CONFLICT，不泄露内部异常', 'green'),
      outcome('red', '当前单机失败分支（事务回滚 / 受控错误）', [
        '幂等冲突、活动未开始/结束、已购买、超过限购、SOLD_OUT、唯一/CHECK 冲突 → ROLLBACK，不留半成品库存/订单。',
        '路由/错误处理返回 409 受控 JSON（如 SOLD_OUT / ALREADY_PURCHASED / LIMIT_EXCEEDED / IDEMPOTENCY_CONFLICT），不向客户端泄露堆栈。',
      ]),
      res('service', 'fastify', '201 { order, replayed:false } / 200 { order, replayed:true } / 409 业务错误', '返回值来自事务提交后的订单；replayed=true 只重放原订单，不重复扣减', 'ink'),
      req('fastify', 'observe', '记录 HTTP/业务指标 + 结构化 JSON 日志', '请求耗时、状态码、路由、requestId、traceId、userId；不记录请求体/口令/Cookie/会话 token', 'purple'),
      res('fastify', 'browser', '201/200/409 JSON + X-Request-Id / X-Trace-Id / X-Server-Time / RateLimit 头', [
        '成功：前端进入“好物已为你锁定”待支付面板（并非已支付）；显示订单号、应付金额与支付倒计时',
        '失败：前端显示业务错误并恢复按钮；网络失败保留同一幂等键可安全重试',
      ], 'green'),
      note([
        '后续阶段（本图未展开）：支付 POST /api/orders/:orderNo/pay → 条件 PENDING_PAYMENT→PAID；超时由 Sweeper/惰性清理 → EXPIRED 且库存仅回补一次。',
        '当前版本没有 Redis/MQ/MySQL。若演进到图①/②的目标架构，本图 Service→SQLite 的资格预扣与最终事务迁移到 Redis Lua + MQ + MySQL 三表，幂等/限流/状态机口径保持一致。',
      ], 'gold'),
    ],
    footer: [
      { title: '限流', lines: ['FixedWindowLimiter 在业务前计数', '默认每用户 30 次 / 10 秒；进程内重启清零'] },
      { title: '幂等 + 一人一单', lines: ['Idempotency-Key 事务内先查，唯一键兜底', '同键同参数重放 200；一人一单 409 附原单'] },
      { title: '数据库最终防线', lines: ['BEGIN IMMEDIATE + 条件 UPDATE + CHECK/UNIQUE', '失败整事务回滚；库存恒等式可验证'] },
    ],
    disclaimer: '说明：本图对应当前仓库实际实现（server/src/app.ts、routes/shop.ts、service.ts、db.ts、metrics.ts）；时序图①/②为未部署的生产演进设计。',
  },
];

function layoutDiagram(diagram) {
  let top = 250;
  const rows = [];
  for (const item of diagram.items) {
    if (item.type === 'phase') {
      rows.push({ ...item, y: top + 4, h: 38 });
      top += 54;
    } else if (item.type === 'msg') {
      const labelCount = item.label.length;
      const subCount = item.sub.length;
      const arrowY = top + labelCount * 18 + 4;
      const bottom = Math.max(arrowY + 10, subCount ? arrowY + 18 + (subCount - 1) * 19 + 8 : 0);
      rows.push({ ...item, top, arrowY, bottom });
      top = bottom + 15;
    } else if (item.type === 'action') {
      const boxH = 44 + item.sub.length * 19;
      rows.push({ ...item, y: top + 4, h: boxH });
      top += boxH + 20;
    } else if (item.type === 'note') {
      const boxH = item.lines.length * 20 + 24;
      rows.push({ ...item, y: top + 4, h: boxH });
      top += boxH + 20;
    } else if (item.type === 'outcome') {
      const boxH = 46 + item.lines.length * 21;
      rows.push({ ...item, y: top + 4, h: boxH });
      top += boxH + 20;
    } else {
      throw new Error(`Unknown item type ${item.type}`);
    }
  }
  return { rows, contentBottom: top };
}

function colorFor(tone) {
  return COLORS[tone] || COLORS.ink;
}
function themeFor(tone) {
  return TONES[tone] || TONES.ink;
}

function renderDiagram(diagram) {
  const { width } = diagram;
  const participants = new Map(diagram.participants.map((p) => [p.id, p]));
  const { rows, contentBottom } = layoutDiagram(diagram);
  const footerTop = contentBottom + 6;
  const footerLineCount = Math.max(...diagram.footer.map((f) => f.lines.length), 1);
  const footerBandH = 78 + footerLineCount * 20;
  const totalHeight = footerTop + footerBandH + 52;
  const lifelineBottom = footerTop - 12;

  const defsMarkers = Object.entries(COLORS)
    .map(
      ([tone, color]) =>
        `<marker id="seq-arr-${tone}" viewBox="0 0 12 12" refX="9.8" refY="6" markerWidth="8.5" markerHeight="8.5" orient="auto-start-reverse"><path d="M1 1.5 L10.4 6 L1 10.5 Z" fill="${color}"/></marker>`,
    )
    .join('');

  const body = [];
  // background + header
  body.push(`<rect width="${width}" height="${totalHeight}" fill="url(#seqBg)"/>`);
  body.push(`<circle cx="${width - 40}" cy="20" r="245" fill="#f0b657" opacity=".14"/>`);
  body.push(`<circle cx="15" cy="${totalHeight - 35}" r="270" fill="#cfe1d4" opacity=".28"/>`);
  body.push(`<circle cx="${width - 30}" cy="${totalHeight - 30}" r="170" fill="#ec6a3b" opacity=".07"/>`);
  body.push(`<rect x="50" y="36" width="62" height="62" rx="17" fill="#153a30"/>`);
  body.push(`<text x="81" y="79" text-anchor="middle" font-family="'Songti SC','STSong',Georgia,serif" font-size="33" font-weight="700" fill="#f0b657">闪</text>`);
  body.push(`<text x="132" y="71" font-family="'Songti SC','STSong','Noto Serif SC',Georgia,serif" font-size="29" font-weight="700" fill="#153a30">${esc(diagram.title)}</text>`);
  body.push(`<text x="132" y="99" ${FONT} font-size="13.3" fill="#456158">${esc(diagram.subtitle)}</text>`);
  const badgeW = Math.max(250, diagram.badge.length * 12.4 + 42);
  const badgeX = width - 50 - badgeW;
  body.push(`<rect x="${badgeX}" y="51" width="${badgeW}" height="39" rx="19.5" fill="#f2e6d3" stroke="#d8c7ac"/>`);
  body.push(`<circle cx="${badgeX + 20}" cy="70.5" r="5" fill="#ec6a3b"/>`);
  body.push(`<text x="${badgeX + badgeW / 2 + 8}" y="75" text-anchor="middle" ${FONT} font-size="12" font-weight="700" fill="#456158">${esc(diagram.badge)}</text>`);

  // lifelines
  for (const p of diagram.participants) {
    body.push(`<line x1="${p.x}" y1="216" x2="${p.x}" y2="${lifelineBottom}" stroke="#8fa299" stroke-width="1.25" stroke-dasharray="5 7" opacity=".55"/>`);
  }

  // header cards
  for (const p of diagram.participants) {
    const color = colorFor(p.tone);
    const boxW = Math.min(208, width - 60);
    const x = p.x - boxW / 2;
    body.push(`<rect x="${x}" y="146" width="${boxW}" height="67" rx="16" fill="#fffaf1" stroke="#d6cbb8" stroke-width="1.3" filter="url(#seqShadow)"/>`);
    body.push(`<rect x="${x + 12}" y="146" width="${boxW - 24}" height="5" rx="2.5" fill="${color}"/>`);
    body.push(`<circle cx="${x + 22}" cy="181" r="5" fill="${color}"/>`);
    body.push(`<text x="${p.x + 10}" y="180" text-anchor="middle" ${FONT} font-size="15.2" font-weight="700" fill="#153a30">${esc(p.label)}</text>`);
    body.push(`<text x="${p.x}" y="200" text-anchor="middle" ${FONT} font-size="11.3" fill="#60756d">${esc(p.sub)}</text>`);
  }

  let stepNo = 0;
  for (const row of rows) {
    if (row.type === 'phase') {
      body.push(`<rect x="64" y="${row.y}" width="${width - 128}" height="${row.h}" rx="10" fill="#153a30" opacity=".055"/>`);
      body.push(`<rect x="64" y="${row.y}" width="5" height="${row.h}" rx="2.5" fill="#ec8c45"/>`);
      body.push(`<text x="86" y="${row.y + 25}" ${FONT} font-size="14" font-weight="700" fill="#153a30">${esc(row.title)}</text>`);
      if (row.sub) body.push(`<text x="86" y="${row.y + 25}" ${FONT} font-size="12" fill="#60756d">${esc(row.sub)}</text>`);
    } else if (row.type === 'msg') {
      stepNo += 1;
      const from = participants.get(row.from);
      const to = participants.get(row.to);
      if (!from || !to) throw new Error(`Unknown participant ${row.from}/${row.to}`);
      const color = colorFor(row.tone);
      const x1 = from.x;
      const x2 = to.x;
      const y = row.arrowY;
      const dash = row.kind === 'response' ? ' stroke-dasharray="7 5"' : '';
      body.push(`<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${color}" stroke-width="2.25"${dash} marker-end="url(#seq-arr-${row.tone})"/>`);
      body.push(`<circle cx="${x1}" cy="${y}" r="3.6" fill="${color}"/>`);
      const mid = (x1 + x2) / 2;
      const lines = row.label.map((line, index) => (index === 0 ? `${stepNo}. ${line}` : line));
      for (let i = 0; i < lines.length; i += 1) {
        const ty = row.top + 13 + i * 18;
        body.push(`<text x="${mid}" y="${ty}" text-anchor="middle" ${FONT} font-size="13.1" font-weight="700" fill="${color}" stroke="#fbf5e9" stroke-width="5" stroke-linejoin="round" paint-order="stroke">${esc(lines[i])}</text>`);
      }
      for (let i = 0; i < row.sub.length; i += 1) {
        const ty = y + 19 + i * 19;
        body.push(`<text x="${mid}" y="${ty}" text-anchor="middle" ${FONT} font-size="11.7" fill="#4a635a" stroke="#fbf5e9" stroke-width="5" stroke-linejoin="round" paint-order="stroke">${esc(row.sub[i])}</text>`);
      }
    } else if (row.type === 'action') {
      const p = participants.get(row.who);
      if (!p) throw new Error(`Unknown action participant ${row.who}`);
      const theme = themeFor(row.tone);
      const color = colorFor(row.tone);
      const w = row.width;
      const x = Math.max(42, Math.min(width - 42 - w, p.x - w / 2));
      body.push(`<rect x="${x}" y="${row.y}" width="${w}" height="${row.h}" rx="16" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.3" filter="url(#seqItemShadow)"/>`);
      body.push(`<rect x="${x}" y="${row.y}" width="5" height="${row.h}" rx="2.5" fill="${color}"/>`);
      body.push(`<text x="${x + 18}" y="${row.y + 25}" ${FONT} font-size="13.4" font-weight="700" fill="${theme.text}">${esc(row.title)}</text>`);
      for (let i = 0; i < row.sub.length; i += 1) {
        body.push(`<text x="${x + 18}" y="${row.y + 47 + i * 19}" ${FONT} font-size="12" fill="${theme.sub}">${esc(row.sub[i])}</text>`);
      }
    } else if (row.type === 'note') {
      const theme = themeFor(row.tone);
      const color = colorFor(row.tone);
      const x = row.x ?? 84;
      const w = row.w ?? width - 168;
      body.push(`<rect x="${x}" y="${row.y}" width="${w}" height="${row.h}" rx="15" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.25" filter="url(#seqItemShadow)"/>`);
      body.push(`<rect x="${x}" y="${row.y}" width="5" height="${row.h}" rx="2.5" fill="${color}"/>`);
      for (let i = 0; i < row.lines.length; i += 1) {
        body.push(`<text x="${x + 20}" y="${row.y + 27 + i * 20}" ${FONT} font-size="12.4" font-weight="${i === 0 ? 600 : 400}" fill="${theme.text}">${esc(row.lines[i])}</text>`);
      }
    } else if (row.type === 'outcome') {
      const theme = themeFor(row.tone);
      const color = colorFor(row.tone);
      const x = 88;
      const w = width - 176;
      body.push(`<rect x="${x}" y="${row.y}" width="${w}" height="${row.h}" rx="17" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.5" filter="url(#seqItemShadow)"/>`);
      body.push(`<rect x="${x}" y="${row.y}" width="7" height="${row.h}" rx="3.5" fill="${color}"/>`);
      body.push(`<text x="${x + 24}" y="${row.y + 29}" ${FONT} font-size="14.2" font-weight="700" fill="${theme.text}">${esc(row.title)}</text>`);
      for (let i = 0; i < row.lines.length; i += 1) {
        body.push(`<text x="${x + 24}" y="${row.y + 52 + i * 21}" ${FONT} font-size="12.3" fill="${theme.sub}">${esc(row.lines[i])}</text>`);
      }
    }
  }

  // footer band
  body.push(`<rect x="40" y="${footerTop}" width="${width - 80}" height="${footerBandH}" rx="24" fill="url(#seqDark)" filter="url(#seqShadow)"/>`);
  const pad = 30;
  const gap = 18;
  const cardW = (width - 80 - pad * 2 - gap * (diagram.footer.length - 1)) / diagram.footer.length;
  diagram.footer.forEach((card, index) => {
    const x = 40 + pad + index * (cardW + gap);
    body.push(`<rect x="${x}" y="${footerTop + 18}" width="${cardW}" height="${footerBandH - 36}" rx="14" fill="#ffffff" fill-opacity=".06" stroke="#fff6e6" stroke-opacity=".13"/>`);
    body.push(`<text x="${x + 18}" y="${footerTop + 45}" ${FONT} font-size="13.8" font-weight="700" fill="#ffe1a7">${esc(card.title)}</text>`);
    card.lines.forEach((line, lineIndex) => {
      body.push(`<text x="${x + 18}" y="${footerTop + 69 + lineIndex * 19}" ${FONT} font-size="11.8" fill="rgba(248,239,223,.84)">${esc(line)}</text>`);
    });
  });
  body.push(`<text x="${width / 2}" y="${totalHeight - 18}" text-anchor="middle" ${FONT} font-size="12.1" fill="#71847d">${esc(diagram.disclaimer)}</text>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalHeight}" viewBox="0 0 ${width} ${totalHeight}" role="img" aria-labelledby="${diagram.name}-title ${diagram.name}-desc">
  <title id="${diagram.name}-title">${esc(diagram.title)}</title>
  <desc id="${diagram.name}-desc">${esc(diagram.subtitle)}。${esc(diagram.disclaimer)}</desc>
  <defs>
    <linearGradient id="seqBg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fbf5e9"/><stop offset=".55" stop-color="#f6efe2"/><stop offset="1" stop-color="#efe3d1"/></linearGradient>
    <linearGradient id="seqDark" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#12372e"/><stop offset=".55" stop-color="#1b493c"/><stop offset="1" stop-color="#143a30"/></linearGradient>
    <filter id="seqShadow" x="-8%" y="-10%" width="116%" height="130%"><feDropShadow dx="0" dy="10" stdDeviation="14" flood-color="#233426" flood-opacity=".11"/></filter>
    <filter id="seqItemShadow" x="-8%" y="-10%" width="116%" height="128%"><feDropShadow dx="0" dy="3" stdDeviation="4.5" flood-color="#233426" flood-opacity=".07"/></filter>
    ${defsMarkers}
  </defs>
  ${body.join('\n  ')}
</svg>
`;
}

mkdirSync(OUT, { recursive: true });
for (const diagram of diagrams) {
  const svg = renderDiagram(diagram);
  const target = resolve(OUT, `${diagram.name}.svg`);
  writeFileSync(target, svg, 'utf8');
  const match = /height="(\d+)"/.exec(svg);
  const height = Number(match[1]);
  console.log(`generated ${diagram.name}.svg (${diagram.width}×${height})`);
}
