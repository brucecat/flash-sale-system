(() => {
  'use strict';

  const state = {
    user: null,
    activities: [],
    orders: [],
    admin: null,
    observability: null,
    route: 'home',
    clockOffset: 0,
    buy: null,
    currentOrder: null,
    createDraft: null,
    pendingBuyId: null,
    openAuthAfterRoute: false,
    polling: false,
    countdownRefreshScheduled: false,
    lastExpiryRefreshAt: 0,
    lastModalFocus: null,
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => {
      switch (char) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        case "'": return '&#39;';
        default: return char;
      }
    });
  }

  function serverNow() {
    return Date.now() + state.clockOffset;
  }

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function money(cents) {
    const value = Number(cents || 0) / 100;
    return `¥${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function formatDateTime(ms) {
    const date = new Date(Number(ms));
    if (Number.isNaN(date.getTime())) return '—';
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function formatDateTimeSeconds(ms) {
    const date = new Date(Number(ms));
    if (Number.isNaN(date.getTime())) return '—';
    return `${formatDateTime(ms)}:${pad(date.getSeconds())}`;
  }

  function formatClock(ms) {
    const date = new Date(Number(ms));
    if (Number.isNaN(date.getTime())) return '—';
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function formatDuration(remainingMs) {
    const total = Math.max(0, Math.ceil(remainingMs / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
    return `${pad(minutes)}:${pad(seconds)}`;
  }

  function toLocalInput(ms) {
    const date = new Date(ms);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function newIdempotencyKey() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function apiError(message, status, code, details) {
    const error = new Error(message);
    error.status = status;
    error.code = code;
    error.details = details;
    return error;
  }

  async function api(path, options = {}) {
    const method = options.method || 'GET';
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    const request = { method, credentials: 'same-origin', headers };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
      headers['X-Requested-With'] = 'flashdrop-web';
      request.body = JSON.stringify(options.body === undefined ? {} : options.body);
    }
    let response;
    try {
      response = await fetch(path, request);
    } catch {
      throw apiError('网络连接异常，请确认服务已启动后再试。', 0, 'NETWORK_ERROR');
    }
    const serverTime = Number(response.headers.get('X-Server-Time'));
    if (Number.isFinite(serverTime) && serverTime > 0) state.clockOffset = serverTime - Date.now();
    let data = null;
    const text = await response.text();
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (!response.ok) {
      const error = data && data.error ? data.error : {};
      throw apiError(error.message || `请求失败（${response.status}）`, response.status, error.code || 'UNKNOWN', error.details);
    }
    return data;
  }

  function toast(message, type = 'success') {
    const region = $('#toast-region');
    if (!region) return;
    const node = document.createElement('div');
    node.className = `toast${type === 'error' ? ' is-error' : ''}`;
    node.setAttribute('role', 'status');
    const icon = document.createElement('span');
    icon.className = 'toast-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = type === 'error' ? '!' : '✓';
    const text = document.createElement('span');
    text.textContent = message;
    node.append(icon, text);
    region.append(node);
    window.setTimeout(() => node.remove(), 3400);
  }

  function phaseInfo(activity) {
    switch (activity.phase) {
      case 'ACTIVE': return { label: '正在抢购', pill: 'pill-live', prefix: '距结束', deadline: activity.endsAt };
      case 'UPCOMING': return { label: '即将开始', pill: 'pill-upcoming', prefix: '距开抢', deadline: activity.startsAt };
      case 'SOLD_OUT': return { label: '已抢光', pill: 'pill-soldout', prefix: '', deadline: 0 };
      default: return { label: '已结束', pill: 'pill-ended', prefix: '', deadline: 0 };
    }
  }

  function orderStatusLabel(status) {
    if (status === 'PAID') return '已支付';
    if (status === 'EXPIRED') return '已过期';
    return '待支付';
  }

  function orderStatusClass(status) {
    if (status === 'PAID') return 'status-paid';
    if (status === 'EXPIRED') return 'status-expired';
    return 'status-pending';
  }

  function statusBadge(status) {
    return `<span class="status-badge ${orderStatusClass(status)}">${orderStatusLabel(status)}</span>`;
  }

  function progressPercent(part, total) {
    if (!total) return 0;
    return Math.max(0, Math.min(100, Math.round((part / total) * 1000) / 10));
  }

  function countdownMarkup(until, testId = '') {
    const testAttribute = testId ? ` data-testid="${esc(testId)}"` : '';
    return `<span class="countdown" data-countdown-until="${Number(until)}"${testAttribute}>${formatDuration(Number(until) - serverNow())}</span>`;
  }

  function skeletonMarkup() {
    return `
      <div class="skeleton-page">
        <div class="skeleton skeleton-hero"></div>
        <div class="skeleton-cards">
          <div class="skeleton skeleton-card"></div>
          <div class="skeleton skeleton-card"></div>
          <div class="skeleton skeleton-card"></div>
        </div>
      </div>`;
  }

  function errorPanel(title, message) {
    return `
      <div class="gate-panel" data-testid="error-panel">
        <div class="empty-icon" aria-hidden="true">!</div>
        <h2>${esc(title)}</h2>
        <p>${esc(message)}</p>
        <div class="gate-actions">
          <button type="button" class="btn btn-primary" data-action="retry">重新加载</button>
        </div>
      </div>`;
  }

  function actionFor(activity, context = 'card') {
    const hero = context === 'hero';
    const baseClass = hero ? 'btn btn-primary btn-lg' : 'btn btn-primary btn-sm';
    const mutedClass = hero ? 'btn btn-outline-light btn-lg' : 'btn btn-soft btn-sm';
    const id = Number(activity.id);
    if (activity.phase === 'ACTIVE') {
      if (activity.myOrder) {
        const label = activity.myOrder.status === 'PENDING_PAYMENT' ? '去支付' : '查看我的订单';
        return `<button type="button" class="${hero && activity.myOrder.status !== 'PENDING_PAYMENT' ? 'btn btn-outline-light btn-lg' : baseClass}" data-action="buy" data-id="${id}" data-testid="buy-button">${label}</button>`;
      }
      return `<button type="button" class="${baseClass}" data-action="buy" data-id="${id}" data-testid="buy-button">立即抢购</button>`;
    }
    if (activity.phase === 'SOLD_OUT') {
      if (activity.myOrder) {
        return `<button type="button" class="${mutedClass}" data-action="buy" data-id="${id}" data-testid="buy-button">查看我的订单</button>`;
      }
      return `<button type="button" class="${mutedClass}" disabled>本场已抢光</button>`;
    }
    if (activity.phase === 'UPCOMING') {
      return `<button type="button" class="${mutedClass}" disabled>尚未开抢</button>`;
    }
    return `<button type="button" class="${mutedClass}" disabled>本场已结束</button>`;
  }

  function renderHero(activity) {
    const info = phaseInfo(activity);
    const taken = activity.totalStock - activity.remainingStock;
    const save = activity.originalPriceCents - activity.salePriceCents;
    let countdownNote = '';
    if (activity.phase === 'ACTIVE' || activity.phase === 'UPCOMING') {
      countdownNote = `<div class="hero-countdown-note"><span>${info.prefix}</span>${countdownMarkup(info.deadline)}</div>`;
    } else if (activity.phase === 'SOLD_OUT') {
      countdownNote = '<div class="hero-countdown-note">本场库存已抢光，等待其他订单释放</div>';
    } else {
      countdownNote = '<div class="hero-countdown-note">本场秒杀已结束</div>';
    }
    const stockLabel = activity.phase === 'SOLD_OUT'
      ? '已抢 100%'
      : activity.phase === 'UPCOMING'
        ? '限量发售，等待开场'
        : `已抢 ${activity.claimedPercent}%`;
    return `
      <section class="hero" data-testid="hero" data-activity-id="${activity.id}">
        <div class="hero-copy">
          <div class="hero-kicker"><span class="pulse-dot" aria-hidden="true"></span>${esc(info.label)} · ${esc(activity.product.category)} · 限量 ${activity.totalStock} 件</div>
          <h1>${esc(activity.product.name)}</h1>
          <p class="hero-subtitle">${esc(activity.product.subtitle)}</p>
          <p class="hero-desc">${esc(activity.product.description)}</p>
          <div class="hero-price-row">
            <span class="hero-price">${money(activity.salePriceCents)}</span>
            <span class="hero-original">日常价 ${money(activity.originalPriceCents)}</span>
            <span class="hero-save">立省 ${money(save)}</span>
          </div>
          <div class="hero-stock">
            <div class="hero-stock-head"><span>${esc(stockLabel)}</span><strong>仅剩 ${activity.remainingStock} 件</strong></div>
            <progress class="meter" value="${taken}" max="${activity.totalStock}" aria-label="已抢库存比例">${activity.claimedPercent}%</progress>
          </div>
          <div class="hero-actions">
            ${actionFor(activity, 'hero')}
            ${countdownNote}
          </div>
        </div>
        <div class="hero-art">
          <div class="hero-ring">
            <div class="hero-image-wrap">
              <img src="/images/${encodeURIComponent(activity.product.imageFile)}" alt="${esc(activity.product.name)}" data-testid="hero-image">
            </div>
            <div class="hero-tag"><small>限时立省</small><strong>${money(save)}</strong></div>
            <div class="hero-mini-card">
              <span class="hero-mini-icon" aria-hidden="true">✦</span>
              <div><strong>每人限购 ${activity.perUserLimit} 件</strong><span>剩余 ${activity.remainingStock} / ${activity.totalStock} 件</span></div>
            </div>
          </div>
        </div>
      </section>`;
  }

  function renderServiceStrip() {
    return `
      <div class="service-strip" aria-label="服务保障">
        <div class="service-item"><span class="service-icon" aria-hidden="true">01</span><div><strong>正品保障</strong><span>品牌好物 · 限时限量发售</span></div></div>
        <div class="service-item"><span class="service-icon" aria-hidden="true">02</span><div><strong>库存透明</strong><span>实时进度 · 不超卖、不重复下单</span></div></div>
        <div class="service-item"><span class="service-icon" aria-hidden="true">03</span><div><strong>安心支付</strong><span>15 分钟锁单 · 到期自动释放库存</span></div></div>
      </div>`;
  }

  function renderCard(activity) {
    const info = phaseInfo(activity);
    const soldOut = activity.phase === 'SOLD_OUT';
    const taken = activity.totalStock - activity.remainingStock;
    const isUpcoming = activity.phase === 'UPCOMING';
    let hint = '';
    if (activity.phase === 'ACTIVE') {
      hint = `<span class="card-hint"><span>${info.prefix}</span>${countdownMarkup(info.deadline)}</span>`;
    } else if (isUpcoming) {
      hint = `<span class="card-hint">${esc(formatDateTime(activity.startsAt))} 开抢</span>`;
    } else if (soldOut && activity.myOrder) {
      hint = `<span class="card-hint">你已有本场订单</span>`;
    } else if (soldOut) {
      hint = '<span class="card-hint">等待超时订单释放库存</span>';
    } else {
      hint = '<span class="card-hint">本场已结束</span>';
    }
    const badge = isUpcoming
      ? '<span class="pill pill-upcoming card-badge">即将开场</span>'
      : `<span class="pill ${info.pill} card-badge">${esc(info.label)}</span>`;
    let stockCopy = '';
    if (isUpcoming) {
      stockCopy = `<div class="stock-label"><span>限量 ${activity.totalStock} 件</span><span>尚未开抢</span></div><progress class="meter gold" value="0" max="${activity.totalStock}" aria-label="尚未开抢"></progress>`;
    } else if (soldOut) {
      stockCopy = `<div class="stock-label"><span>已抢 100%</span><span>剩余 0 件</span></div><progress class="meter" value="${activity.totalStock}" max="${activity.totalStock}" aria-label="已抢光"></progress>`;
    } else {
      stockCopy = `<div class="stock-label"><span>已抢 ${activity.claimedPercent}%</span><span>仅剩 ${activity.remainingStock} 件</span></div><progress class="meter" value="${taken}" max="${activity.totalStock}" aria-label="已抢库存比例"></progress>`;
    }
    return `
      <article class="sale-card${soldOut ? ' is-soldout' : ''}" data-testid="sale-card" data-activity-id="${activity.id}">
        <div class="card-media">
          <img src="/images/${encodeURIComponent(activity.product.imageFile)}" alt="${esc(activity.product.name)}" loading="lazy">
          ${badge}
          <span class="pill card-badge-right">-${activity.discountPercent}%</span>
        </div>
        <div class="card-body">
          <div class="card-meta"><span>${esc(activity.product.category)}</span><span class="discount">每人限购 ${activity.perUserLimit} 件</span></div>
          <h3>${esc(activity.product.name)}</h3>
          <p class="card-sub">${esc(activity.product.subtitle)}</p>
          <div class="price-row"><strong>${money(activity.salePriceCents)}</strong><del>${money(activity.originalPriceCents)}</del></div>
          <div class="stock-block">${stockCopy}</div>
          <div class="card-footer">${hint}${actionFor(activity, 'card')}</div>
        </div>
      </article>`;
  }

  function renderBrandStatement() {
    return `
      <section class="brand-statement">
        <div>
          <span class="eyebrow">Why FLASHDROP</span>
          <h2>好的日常，不必等很久。<br>但值得被认真对待。</h2>
          <p>闪物把每一次限时发售都当作一次郑重的约定：库存公开透明、下单一人一单、支付倒计时清晰可见。我们只卖限量好物，也把规则写在明处。</p>
        </div>
        <div class="principle-list">
          <div class="principle"><strong>1</strong><span>一人一单，公平抢购<small>同一账号每场活动仅一张订单</small></span></div>
          <div class="principle"><strong>2</strong><span>条件扣减，超卖为零<small>数据库事务与唯一约束共同兜底</small></span></div>
          <div class="principle"><strong>3</strong><span>超时释放，库存流动<small>支付时限到期后自动回补库存</small></span></div>
        </div>
      </section>`;
  }

  function renderHome() {
    const activities = state.activities;
    if (!activities.length) {
      return `<div data-testid="home-page">${errorPanel('商城暂时没有上架活动', '稍后刷新看看，或由运营管理员新建一场秒杀活动。')}</div>`;
    }
    const preferred = activities.find((item) => item.phase === 'ACTIVE')
      || activities.find((item) => item.phase === 'SOLD_OUT')
      || activities.find((item) => item.phase === 'UPCOMING')
      || activities[0];
    const live = activities.filter((item) => item.phase === 'ACTIVE' || item.phase === 'SOLD_OUT');
    const upcoming = activities.filter((item) => item.phase === 'UPCOMING');
    const liveSection = `
      <section class="section" data-testid="live-section">
        <div class="section-head">
          <div><span class="eyebrow">Live now</span><h2>正在抢购</h2><p>实时库存与支付倒计时，每一件都算数。</p></div>
          <span class="section-count">${live.length} 场在售</span>
        </div>
        ${live.length
          ? `<div class="sale-grid">${live.map((item) => renderCard(item)).join('')}</div>`
          : '<div class="empty-panel"><div class="empty-icon" aria-hidden="true">时</div><h3>此刻没有在售场次</h3><p>下一场好物正在准备中，先看看即将开场的限量发售。</p></div>'}
      </section>`;
    const upcomingSection = `
      <section class="section" data-testid="upcoming-section">
        <div class="section-head">
          <div><span class="eyebrow">Coming soon</span><h2>即将开场</h2><p>提前记下开抢时间，别让心动擦肩而过。</p></div>
          <span class="section-count">${upcoming.length} 场预告</span>
        </div>
        ${upcoming.length
          ? `<div class="sale-grid upcoming-grid">${upcoming.map((item) => renderCard(item)).join('')}</div>`
          : '<div class="empty-panel"><div class="empty-icon" aria-hidden="true">新</div><h3>暂时没有预告场次</h3><p>运营台新建的秒杀活动会即时同步到这里。</p></div>'}
      </section>`;
    return `<div data-testid="home-page">${renderHero(preferred)}${renderServiceStrip()}${liveSection}${upcomingSection}${renderBrandStatement()}</div>`;
  }

  async function loadHome(silent = false) {
    if (!silent && state.route === 'home') {
      const root = $('#app');
      if (root) root.innerHTML = skeletonMarkup();
    }
    try {
      const data = await api('/api/activities');
      if (state.route !== 'home') return;
      state.activities = data.activities || [];
      const root = $('#app');
      if (root) root.innerHTML = renderHome();
    } catch (error) {
      if (state.route !== 'home') return;
      const root = $('#app');
      if (root) root.innerHTML = `<div data-testid="home-page">${errorPanel('商城暂时没有打开', error.message)}</div>`;
    }
  }

  function renderNav() {
    $$('[data-nav]').forEach((link) => {
      link.classList.toggle('is-active', link.dataset.nav === state.route);
    });
    const adminLink = $('[data-nav="admin"]');
    if (adminLink) adminLink.hidden = !(state.user && state.user.role === 'ADMIN');
    const authArea = $('#auth-area');
    if (!authArea) return;
    if (state.user) {
      const first = Array.from(state.user.name || '客')[0] || '客';
      authArea.innerHTML = `
        <div class="user-chip" data-testid="current-user">
          <span class="user-avatar" aria-hidden="true">${esc(first)}</span>
          <div class="user-meta"><span>${esc(state.user.name)}</span>${state.user.role === 'ADMIN' ? '<span class="role-tag">运营</span>' : ''}</div>
        </div>
        <button type="button" class="icon-button" data-action="logout" aria-label="退出登录" title="退出登录" data-testid="logout">↪</button>`;
    } else {
      authArea.innerHTML = '<button type="button" class="btn btn-dark btn-sm" data-action="open-auth" data-mode="login" data-testid="open-auth">登录 / 注册</button>';
    }
  }

  /* ---------- Modal lifecycle ---------- */
  function modalKeyHandler(event) {
    const modal = $('.modal');
    if (!modal) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', modal)
      .filter((node) => node.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function showModal(content, options = {}) {
    if (!state.lastModalFocus && document.activeElement instanceof HTMLElement) {
      state.lastModalFocus = document.activeElement;
    }
    const root = $('#modal-root');
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-backdrop">
        <section class="modal${options.wide ? ' modal-wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title" data-testid="${esc(options.testid || 'modal')}">
          <button type="button" class="modal-close" data-action="close-modal" aria-label="关闭窗口">×</button>
          ${content}
        </section>
      </div>`;
    document.body.classList.add('modal-open');
    document.removeEventListener('keydown', modalKeyHandler);
    document.addEventListener('keydown', modalKeyHandler);
    const backdrop = $('#modal-backdrop');
    if (backdrop) {
      backdrop.addEventListener('mousedown', (event) => {
        if (event.target === backdrop) closeModal();
      });
    }
    window.requestAnimationFrame(() => {
      const target = (options.initialFocus && $(options.initialFocus)) || $('.modal [autofocus]') || $('.modal button:not([disabled]), .modal input:not([disabled])');
      if (target) target.focus();
    });
  }

  function closeModal() {
    const root = $('#modal-root');
    if (!root || !root.firstElementChild) return;
    root.innerHTML = '';
    document.body.classList.remove('modal-open');
    document.removeEventListener('keydown', modalKeyHandler);
    const previous = state.lastModalFocus;
    state.lastModalFocus = null;
    if (previous instanceof HTMLElement && document.contains(previous)) {
      window.requestAnimationFrame(() => previous.focus());
    }
  }

  function isModalOpen() {
    return Boolean($('#modal-root') && $('#modal-root').firstElementChild);
  }

  /* ---------- Auth ---------- */
  function setButtonBusy(button, busy, busyText, idleText) {
    if (!button) return;
    button.disabled = busy;
    button.textContent = busy ? busyText : idleText;
  }

  function openAuthModal(mode = 'login') {
    const currentMode = mode === 'register' ? 'register' : 'login';
    const isRegister = currentMode === 'register';
    showModal(`
      <p class="modal-kicker">FLASHDROP MEMBER</p>
      <h2 id="modal-title">${isRegister ? '成为闪物会员。' : '欢迎回来。'}</h2>
      <p class="modal-lead">${isRegister ? '创建账户，把心动好物稳稳锁定。' : '登录后继续抢购、支付并查看你的订单。'}</p>
      <div class="auth-tabs" role="tablist" aria-label="登录或注册">
        <button type="button" role="tab" aria-selected="${!isRegister}" class="auth-tab${!isRegister ? ' is-active' : ''}" data-action="switch-auth" data-mode="login">登录</button>
        <button type="button" role="tab" aria-selected="${isRegister}" class="auth-tab${isRegister ? ' is-active' : ''}" data-action="switch-auth" data-mode="register">注册</button>
      </div>
      <form id="auth-form" class="form-stack" novalidate data-mode="${currentMode}" data-testid="auth-form">
        ${isRegister ? `
          <div class="field">
            <label for="auth-name">昵称</label>
            <input id="auth-name" name="name" type="text" minlength="2" maxlength="24" autocomplete="nickname" placeholder="2–24 个字符，例如：小满" required>
          </div>` : ''}
        <div class="field">
          <label for="auth-email">邮箱</label>
          <input id="auth-email" name="email" type="email" autocomplete="email" placeholder="name@example.com" required>
        </div>
        <div class="field">
          <label for="auth-password">密码</label>
          <input id="auth-password" name="password" type="password" minlength="8" maxlength="72" autocomplete="${isRegister ? 'new-password' : 'current-password'}" placeholder="8–72 个字符" required>
        </div>
        <p id="auth-error" class="form-error" role="alert" hidden></p>
        <button class="btn btn-primary btn-block btn-lg" type="submit" data-testid="auth-submit">${isRegister ? '创建账户并登录' : '登录'}</button>
      </form>
      <div class="demo-box">
        <p>本地演示账号 · 一键登录（仅演示环境）</p>
        <div class="demo-actions">
          <button type="button" class="btn btn-ghost" data-action="demo-login" data-role="demo" data-testid="demo-buyer">演示买家 · 一键登录</button>
          <button type="button" class="btn btn-ghost" data-action="demo-login" data-role="admin" data-testid="demo-admin">运营管理员 · 一键登录</button>
        </div>
      </div>
    `, { testid: 'auth-modal', initialFocus: isRegister ? '#auth-name' : '#auth-email' });
    const form = $('#auth-form');
    if (form) {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submitAuthForm(form, currentMode);
      });
    }
  }

  function showAuthError(message) {
    const error = $('#auth-error');
    if (!error) { toast(message, 'error'); return; }
    error.textContent = message;
    error.hidden = false;
  }

  async function afterAuthSuccess() {
    const pendingBuy = state.pendingBuyId;
    state.pendingBuyId = null;
    await loadRoute(true);
    if (pendingBuy) await openBuyModal(pendingBuy);
  }

  async function submitAuthForm(form, mode) {
    const error = $('#auth-error', form);
    const button = $('button[type="submit"]', form);
    if (error) error.hidden = true;
    const formData = new FormData(form);
    const payload = { email: String(formData.get('email') || '').trim(), password: String(formData.get('password') || '') };
    if (mode === 'register') payload.name = String(formData.get('name') || '');
    const idleText = mode === 'register' ? '创建账户并登录' : '登录';
    setButtonBusy(button, true, mode === 'register' ? '正在创建账户…' : '正在登录…', idleText);
    try {
      const data = await api(`/api/auth/${mode === 'register' ? 'register' : 'login'}`, { method: 'POST', body: payload });
      state.user = data.user;
      renderNav();
      closeModal();
      toast(mode === 'register' ? '账户创建成功，欢迎加入闪物' : `欢迎回来，${data.user.name}`);
      await afterAuthSuccess();
    } catch (requestError) {
      showAuthError(requestError.message);
      setButtonBusy(button, false, '', idleText);
    }
  }

  async function handleDemoLogin(role, button) {
    const isAdmin = role === 'admin';
    const email = isAdmin ? 'admin@flashdrop.local' : 'demo@flashdrop.local';
    const password = isAdmin ? 'Admin@12345' : 'Demo@12345';
    const idleText = isAdmin ? '运营管理员 · 一键登录' : '演示买家 · 一键登录';
    const error = $('#auth-error');
    if (error) error.hidden = true;
    setButtonBusy(button, true, '正在登录…', idleText);
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { email, password } });
      state.user = data.user;
      renderNav();
      closeModal();
      toast(`已登录：${data.user.name}`);
      await afterAuthSuccess();
    } catch (requestError) {
      showAuthError(requestError.message);
      setButtonBusy(button, false, '', idleText);
    }
  }

  async function handleLogout(options = {}) {
    const navigate = options.navigate !== false;
    try {
      await api('/api/auth/logout', { method: 'POST', body: {} });
    } catch (error) {
      toast(error.message, 'error');
      return false;
    }
    state.user = null;
    state.pendingBuyId = null;
    state.orders = [];
    state.admin = null;
    state.observability = null;
    closeModal();
    renderNav();
    toast('已安全退出');
    if (navigate) {
      if (state.route !== 'home') {
        window.location.hash = '#/';
      } else {
        await loadHome(true);
      }
    }
    return true;
  }

  /* ---------- Orders ---------- */
  function gateMarkup(options) {
    return `
      <div class="gate-panel" data-testid="${esc(options.testid || 'gate-panel')}">
        <div class="empty-icon" aria-hidden="true">${esc(options.symbol || '锁')}</div>
        <h2>${esc(options.title)}</h2>
        <p>${esc(options.message)}</p>
        <div class="gate-actions">
          ${options.actions || ''}
        </div>
      </div>`;
  }

  function renderOrdersGate() {
    const root = $('#app');
    if (!root) return;
    root.innerHTML = gateMarkup({
      title: '登录后查看你的心动订单',
      message: '订单、支付倒计时与电子回执都会保存在你的账号下，刷新页面也不会丢失。',
      symbol: '单',
      testid: 'orders-gate',
      actions: '<button type="button" class="btn btn-primary btn-lg" data-action="open-auth" data-mode="login" data-testid="orders-login">登录 / 注册</button>',
    });
  }

  function renderOrders() {
    const root = $('#app');
    if (!root) return;
    if (!state.user) { renderOrdersGate(); return; }
    const orders = state.orders;
    const pending = orders.filter((order) => order.status === 'PENDING_PAYMENT').length;
    const head = `
      <div class="page-head">
        <div>
          <span class="eyebrow">My orders</span>
          <h1>我的订单</h1>
          <p>${pending > 0 ? `有 ${pending} 张订单正在等待支付，请在倒计时结束前完成。` : '待支付订单到期后会自动释放库存，已支付订单可随时查看回执。'}</p>
        </div>
        <span class="section-count">共 ${orders.length} 张订单</span>
      </div>`;
    if (!orders.length) {
      root.innerHTML = `<div data-testid="orders-page">${head}${gateMarkup({
        title: '还没有心动的订单。',
        message: '看看今天正在抢购的限量好物，遇到喜欢的就把它锁定下来。',
        symbol: '愿',
        testid: 'orders-empty',
        actions: '<a class="btn btn-primary btn-lg" href="#/">去逛逛商城</a>',
      })}</div>`;
      return;
    }
    const cards = orders.map((order) => {
      let action = '';
      let note = '';
      if (order.status === 'PENDING_PAYMENT') {
        action = `<button type="button" class="btn btn-primary btn-sm" data-action="pay-order" data-order-no="${esc(order.orderNo)}" data-testid="pay-order-${esc(order.orderNo)}">去支付 ${money(order.totalCents)}</button>`;
        note = `<p class="order-note">请在 ${countdownMarkup(order.expiresAt)} 内完成支付，到期后库存会自动释放。</p>`;
      } else if (order.status === 'PAID') {
        action = `<button type="button" class="btn btn-ghost btn-sm" data-action="open-order-detail" data-order-no="${esc(order.orderNo)}">查看订单详情</button>`;
        note = '<p class="order-note">已完成模拟支付，感谢你的心动。</p>';
      } else {
        action = `<button type="button" class="btn btn-ghost btn-sm" data-action="open-order-detail" data-order-no="${esc(order.orderNo)}">查看订单</button>`;
        note = '<p class="order-note">支付超时，库存已释放；同一账号在本场活动不可再次购买。</p>';
      }
      return `
        <article class="order-card" data-testid="order-card" data-order-no="${esc(order.orderNo)}">
          <div class="order-thumb"><img src="/images/${encodeURIComponent(order.productImage)}" alt="${esc(order.productName)}"></div>
          <div class="order-main">
            <div class="order-topline"><h3>${esc(order.productName)}</h3>${statusBadge(order.status)}</div>
            <div class="order-meta">
              <span>订单号 <strong>${esc(order.orderNo)}</strong></span>
              <span>${esc(order.productSubtitle)}</span>
            </div>
            <div class="order-meta">
              <span>下单时间 ${esc(formatDateTimeSeconds(order.createdAt))}</span>
              <span>数量 ${order.quantity} 件</span>
            </div>
            ${note}
          </div>
          <div class="order-side">
            <div class="order-amount"><small>${order.status === 'PAID' ? '实付' : '应付'}</small>${money(order.totalCents)}</div>
            ${action}
          </div>
        </article>`;
    }).join('');
    root.innerHTML = `<div data-testid="orders-page">${head}<div class="orders-list">${cards}</div></div>`;
  }

  async function loadOrders(silent = false) {
    if (!state.user) {
      if (state.route === 'orders') renderOrdersGate();
      return;
    }
    if (!silent && state.route === 'orders') {
      const root = $('#app');
      if (root) root.innerHTML = skeletonMarkup();
    }
    try {
      const data = await api('/api/orders');
      state.orders = data.orders || [];
      if (state.route === 'orders') renderOrders();
    } catch (error) {
      if (state.route === 'orders') {
        if (error.status === 401) {
          state.user = null;
          renderNav();
          renderOrdersGate();
        } else {
          const root = $('#app');
          if (root) root.innerHTML = errorPanel('订单暂时没有加载出来', error.message);
        }
      }
    }
  }

  function findOrder(orderNo) {
    const listed = state.orders.find((order) => order.orderNo === orderNo);
    if (listed) return listed;
    return state.currentOrder && state.currentOrder.orderNo === orderNo ? state.currentOrder : null;
  }

  function renderPaidReceipt(order, replayed) {
    return `
      <p class="modal-kicker">PAYMENT RECEIPT</p>
      <div class="receipt-icon is-success" aria-hidden="true">✓</div>
      <h2 id="modal-title">${replayed ? '这张订单已支付。' : '支付成功。'}</h2>
      <p class="modal-lead">${replayed ? '无需重复付款，我们已为你保留原回执。' : '好物已经稳稳属于你，感谢这次心动。'}</p>
      <div class="product-summary">
        <img src="/images/${encodeURIComponent(order.productImage)}" alt="${esc(order.productName)}">
        <div><strong>${esc(order.productName)}</strong><span>${esc(order.productSubtitle)}</span></div>
      </div>
      <div class="receipt-rows">
        <div class="receipt-row"><span>订单号</span><strong data-testid="receipt-order-no">${esc(order.orderNo)}</strong></div>
        <div class="receipt-row"><span>数量</span><strong>${order.quantity} 件</strong></div>
        <div class="receipt-row"><span>实付金额</span><strong>${money(order.totalCents)}</strong></div>
        <div class="receipt-row"><span>支付时间</span><strong>${esc(formatDateTimeSeconds(order.paidAt || order.createdAt))}</strong></div>
        <div class="receipt-row"><span>订单状态</span><strong>已支付</strong></div>
      </div>
      <p class="receipt-note">这是本地模拟支付，不会调用真实支付渠道，也不会产生真实扣款。订单状态已由服务端确认。</p>
      <div class="modal-actions">
        <a class="btn btn-primary btn-lg" href="#/orders" data-action="go-orders">查看我的订单</a>
        <button type="button" class="btn btn-ghost" data-action="close-modal">继续逛逛</button>
      </div>`;
  }

  function renderExpiredReceipt(order) {
    return `
      <p class="modal-kicker">ORDER EXPIRED</p>
      <div class="receipt-icon is-expired" aria-hidden="true">⌛</div>
      <h2 id="modal-title">这张订单已经过期。</h2>
      <p class="modal-lead">支付截止时间已到，库存已经释放给其他买家。同一账号在本场活动不能再次下单。</p>
      <div class="product-summary">
        <img src="/images/${encodeURIComponent(order.productImage)}" alt="${esc(order.productName)}">
        <div><strong>${esc(order.productName)}</strong><span>${esc(order.productSubtitle)}</span></div>
      </div>
      <div class="receipt-rows">
        <div class="receipt-row"><span>订单号</span><strong>${esc(order.orderNo)}</strong></div>
        <div class="receipt-row"><span>数量</span><strong>${order.quantity} 件</strong></div>
        <div class="receipt-row"><span>订单金额</span><strong>${money(order.totalCents)}</strong></div>
        <div class="receipt-row"><span>订单状态</span><strong>已过期 · 库存已释放</strong></div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-primary btn-lg" data-action="close-modal">知道了</button>
        <a class="btn btn-ghost" href="#/orders">返回我的订单</a>
      </div>`;
  }

  function showPaidModal(order, replayed = false) {
    state.currentOrder = order;
    showModal(renderPaidReceipt(order, replayed), { testid: 'receipt-modal', initialFocus: 'a[href="#/orders"]' });
  }

  function showExpiredModal(order) {
    state.currentOrder = order;
    showModal(renderExpiredReceipt(order), { testid: 'receipt-modal', initialFocus: '.modal-actions button' });
  }

  function renderPendingOrderModal(order, options = {}) {
    return `
      <p class="modal-kicker">RESERVED FOR YOU</p>
      <div class="receipt-icon is-lock" aria-hidden="true">✦</div>
      <h2 id="modal-title">${options.restored ? '已恢复你刚才锁定的订单。' : '好物已为你锁定。'}</h2>
      <p class="modal-lead">库存已经为你保留，请在倒计时结束前完成模拟支付；超时未支付会自动释放库存。</p>
      <div class="product-summary">
        <img src="/images/${encodeURIComponent(order.productImage)}" alt="${esc(order.productName)}">
        <div><strong>${esc(order.productName)}</strong><span>${esc(order.productSubtitle)}</span></div>
      </div>
      <div class="receipt-rows">
        <div class="receipt-row"><span>订单号</span><strong data-testid="pending-order-no">${esc(order.orderNo)}</strong></div>
        <div class="receipt-row"><span>购买数量</span><strong>${order.quantity} 件</strong></div>
        <div class="receipt-row"><span>应付金额</span><strong>${money(order.totalCents)}</strong></div>
      </div>
      <div class="receipt-countdown"><span>剩余支付时间</span>${countdownMarkup(order.expiresAt, 'pay-countdown')}</div>
      <p id="pay-error" class="form-error" role="alert" hidden></p>
      <div class="modal-actions">
        <button type="button" class="btn btn-primary btn-lg" data-action="pay-order" data-order-no="${esc(order.orderNo)}" data-testid="pay-button">模拟支付 ${money(order.totalCents)}</button>
        <button type="button" class="btn btn-ghost" data-action="close-modal">稍后支付，先去逛逛</button>
      </div>`;
  }

  function showPendingOrderModal(order, options = {}) {
    state.currentOrder = order;
    showModal(renderPendingOrderModal(order, options), { testid: 'order-modal', initialFocus: '[data-testid="pay-button"]' });
  }

  function openOrderDetail(orderNo) {
    const order = findOrder(orderNo);
    if (!order) { toast('订单不存在，请刷新后重试', 'error'); return; }
    if (order.status === 'PENDING_PAYMENT') showPendingOrderModal(order);
    else if (order.status === 'PAID') showPaidModal(order, false);
    else showExpiredModal(order);
  }

  async function payOrderFlow(orderNo, button) {
    const errorBox = $('#pay-error');
    if (errorBox) errorBox.hidden = true;
    const original = button ? button.textContent : '';
    if (button) { button.disabled = true; button.textContent = '支付处理中…'; }
    try {
      const data = await api(`/api/orders/${encodeURIComponent(orderNo)}/pay`, { method: 'POST', body: {} });
      const updated = data.order;
      state.orders = state.orders.map((item) => (item.orderNo === updated.orderNo ? updated : item));
      toast(data.replayed ? '订单此前已支付，无需重复付款' : '支付成功');
      showPaidModal(updated, Boolean(data.replayed));
      await Promise.all([loadOrders(true), loadHome(true)]);
    } catch (error) {
      if (error.code === 'ORDER_EXPIRED') {
        const existing = findOrder(orderNo);
        const expired = { ...(existing || state.currentOrder || {}), orderNo, status: 'EXPIRED' };
        state.orders = state.orders.map((item) => (item.orderNo === orderNo ? { ...item, status: 'EXPIRED' } : item));
        toast(error.message, 'error');
        showExpiredModal(expired);
        await Promise.all([loadOrders(true), loadHome(true)]);
      } else {
        if (errorBox) {
          errorBox.textContent = error.message;
          errorBox.hidden = false;
        } else {
          toast(error.message, 'error');
        }
        if (button) { button.disabled = false; button.textContent = original; }
      }
    }
  }

  /* ---------- Buy flow ---------- */
  async function openBuyModal(activityId) {
    let activity = state.activities.find((item) => Number(item.id) === Number(activityId));
    if (!activity) {
      try {
        const data = await api(`/api/activities/${Number(activityId)}`);
        activity = data.activity;
      } catch (error) {
        toast(error.message, 'error');
        return;
      }
    }
    if (activity.myOrder) {
      showPendingOrExisting(activity.myOrder);
      return;
    }
    if (!state.user) {
      state.pendingBuyId = Number(activityId);
      openAuthModal('login');
      return;
    }
    if (activity.phase === 'UPCOMING') { toast('活动还未开始，请稍后再来', 'error'); return; }
    if (activity.phase === 'ENDED') { toast('这场秒杀已经结束了', 'error'); return; }
    if (activity.phase === 'SOLD_OUT' || activity.remainingStock <= 0) { toast('这件好物已经被抢光了', 'error'); return; }
    state.buy = { activity, quantity: 1, maxQuantity: Math.max(1, Math.min(activity.perUserLimit, activity.remainingStock, 20)), key: newIdempotencyKey(), busy: false };
    showBuyConfirmModal();
  }

  function showPendingOrExisting(order) {
    if (order.status === 'PENDING_PAYMENT') { showPendingOrderModal(order); return; }
    if (order.status === 'PAID') { showPaidModal(order, false); return; }
    showExpiredModal(order);
  }

  function renderBuyForm(activity) {
    const buy = state.buy;
    const multiple = activity.perUserLimit > 1;
    return `
      <form id="buy-form" class="form-stack" novalidate data-testid="buy-form">
        <div class="product-summary">
          <img src="/images/${encodeURIComponent(activity.product.imageFile)}" alt="${esc(activity.product.name)}">
          <div><strong>${esc(activity.product.name)}</strong><span>${esc(activity.product.subtitle)}</span></div>
        </div>
        <div class="summary-lines">
          <div class="summary-line"><span>秒杀价</span><strong>${money(activity.salePriceCents)}</strong></div>
          <div class="summary-line"><span>购买数量${multiple ? `（最多 ${buy.maxQuantity} 件）` : ''}</span>${multiple
            ? `<span class="qty-control" data-testid="qty-control"><button type="button" data-action="qty-dec" aria-label="减少数量"${buy.quantity <= 1 ? ' disabled' : ''}>−</button><span id="buy-qty" data-testid="buy-qty">${buy.quantity}</span><button type="button" data-action="qty-inc" aria-label="增加数量"${buy.quantity >= buy.maxQuantity ? ' disabled' : ''}>+</button></span>`
            : '<strong>1 件</strong>'}</div>
          <div class="summary-line total"><span>应付金额</span><strong id="buy-total" data-testid="buy-total">${money(activity.salePriceCents * buy.quantity)}</strong></div>
        </div>
        <p id="buy-error" class="form-error" role="alert" hidden></p>
        <button type="submit" id="buy-submit" class="btn btn-primary btn-block btn-lg" data-testid="confirm-buy">确认抢购 · ${money(activity.salePriceCents * buy.quantity)}</button>
        <p class="field-hint">提交后库存会为你暂时锁定，请在支付倒计时内完成支付。同一账号每场活动限一张订单。</p>
      </form>`;
  }

  function showBuyConfirmModal() {
    if (!state.buy) return;
    const activity = state.buy.activity;
    showModal(`
      <p class="modal-kicker">CONFIRM YOUR DROP</p>
      <h2 id="modal-title">确认你的心动。</h2>
      <p class="modal-lead">${activity.remainingStock > 0 ? `本场仅剩 ${activity.remainingStock} 件，每人限购 ${activity.perUserLimit} 件。` : '本场库存刚刚发生变化。'}</p>
      ${renderBuyForm(activity)}
    `, { testid: 'buy-modal', initialFocus: multipleFocus(activity) });
    const form = $('#buy-form');
    if (form) {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submitBuyOrder();
      });
    }
  }

  function multipleFocus(activity) {
    return activity.perUserLimit > 1 ? '[data-action="qty-inc"]' : '[data-testid="confirm-buy"]';
  }

  function updateBuyQuantityUi() {
    if (!state.buy) return;
    const { activity, quantity } = state.buy;
    const total = activity.salePriceCents * quantity;
    const qty = $('#buy-qty');
    const totalEl = $('#buy-total');
    const submit = $('#buy-submit');
    if (qty) qty.textContent = String(quantity);
    if (totalEl) totalEl.textContent = money(total);
    if (submit && !state.buy.busy) submit.textContent = `确认抢购 · ${money(total)}`;
    const dec = $('[data-action="qty-dec"]');
    const inc = $('[data-action="qty-inc"]');
    if (dec) dec.disabled = quantity <= 1;
    if (inc) inc.disabled = quantity >= state.buy.maxQuantity;
  }

  async function submitBuyOrder() {
    if (!state.buy || state.buy.busy) return;
    const buy = state.buy;
    const error = $('#buy-error');
    const button = $('#buy-submit');
    if (error) error.hidden = true;
    buy.busy = true;
    if (button) { button.disabled = true; button.textContent = '正在为你锁定…'; }
    try {
      const data = await api(`/api/activities/${Number(buy.activity.id)}/orders`, {
        method: 'POST',
        headers: { 'Idempotency-Key': buy.key },
        body: { quantity: buy.quantity },
      });
      buy.busy = false;
      toast(data.replayed ? '已恢复你刚才锁定的订单' : '好物已为你锁定');
      state.currentOrder = data.order;
      await loadHome(true);
      if (data.order.status === 'PENDING_PAYMENT') {
        showPendingOrderModal(data.order, { restored: Boolean(data.replayed) });
      } else {
        showPendingOrExisting(data.order);
      }
    } catch (requestError) {
      buy.busy = false;
      if (button) { button.disabled = false; button.textContent = `确认抢购 · ${money(buy.activity.salePriceCents * buy.quantity)}`; }
      if (error) {
        error.textContent = requestError.code === 'NETWORK_ERROR'
          ? '网络连接异常，本次确认窗口仍保留同一请求标识；稍后再次点击不会重复扣库存。'
          : requestError.message;
        error.hidden = false;
      }
      if (requestError.code === 'ALREADY_PURCHASED' && requestError.details && requestError.details.orderNo) {
        toast('你已拥有本场订单，可前往“我的订单”查看', 'error');
        await loadOrders(true);
      } else if (requestError.code !== 'NETWORK_ERROR') {
        await loadHome(true);
      }
    }
  }

  /* ---------- Admin & observability ---------- */
  function renderAdminGate() {
    const root = $('#app');
    if (!root) return;
    root.innerHTML = gateMarkup({
      title: '运营台仅对管理员开放',
      message: '登录运营管理员账号即可查看成交指标、库存去化、实时链路与新建秒杀活动。',
      symbol: '营',
      testid: 'admin-gate',
      actions: '<button type="button" class="btn btn-primary btn-lg" data-action="open-auth" data-mode="login" data-testid="admin-login">管理员登录</button>',
    });
  }

  function renderAdminForbidden() {
    const root = $('#app');
    if (!root) return;
    root.innerHTML = gateMarkup({
      title: '这个账号没有运营权限',
      message: '当前登录的是买家账号。请退出并切换为运营管理员账号，服务端会再次校验角色。',
      symbol: '权',
      testid: 'admin-forbidden',
      actions: '<button type="button" class="btn btn-primary btn-lg" data-action="switch-account" data-testid="switch-account">退出并切换账号</button>',
    });
  }

  function adminStatusLabel(status) {
    if (status === 'PENDING_PAYMENT') return '待支付';
    if (status === 'PAID') return '已支付';
    return '已过期';
  }

  function phasePill(phase) {
    const map = {
      ACTIVE: ['正在抢购', 'pill-live'],
      UPCOMING: ['即将开始', 'pill-upcoming'],
      SOLD_OUT: ['已抢光', 'pill-soldout'],
      ENDED: ['已结束', 'pill-ended'],
    };
    const [label, pill] = map[phase] || ['未知', 'pill-ended'];
    return `<span class="pill ${pill}">${label}</span>`;
  }

  function httpStatusClass(code) {
    if (code >= 500) return 'server';
    if (code >= 400) return 'client';
    if (code >= 300) return 'redirect';
    return 'ok';
  }

  function outcomeLabel(result) {
    const labels = {
      created: '下单成功', replayed: '幂等重放', sold_out: '售罄', already_purchased: '重复购买',
      limit_exceeded: '超限购', idempotency_conflict: '幂等冲突', not_started: '未开始', ended: '已结束',
      not_found: '不存在', validation_error: '参数拒绝', order_conflict: '订单冲突',
      paid: '支付成功', expired: '到期拒付',
    };
    return labels[result] || result;
  }

  function renderObservability(obs) {
    if (!obs) {
      return '<section class="obs-panel" data-testid="observability-panel"><p>正在加载可观测快照…</p></section>';
    }
    const snap = obs.snapshot;
    const recentRows = snap.recentRequests.slice(0, 8).map((sample) => `
      <tr>
        <td>${esc(formatClock(sample.at))}</td>
        <td class="obs-code">${esc(sample.method)}</td>
        <td class="route-cell" title="${esc(sample.route)}">${esc(sample.route)}</td>
        <td><span class="obs-status ${httpStatusClass(sample.statusCode)}">${sample.statusCode}</span></td>
        <td>${Number(sample.durationMs).toFixed(1)} ms</td>
        <td class="obs-code" title="${esc(sample.traceId)}">${esc(String(sample.traceId).slice(0, 8))}…</td>
      </tr>`).join('');
    const auditItems = obs.auditLogs.slice(0, 4).map((log) => {
      const meta = log.metadata || {};
      const detail = [meta.productName, meta.salePriceCents ? money(meta.salePriceCents) : null, meta.totalStock ? `库存 ${meta.totalStock}` : null].filter(Boolean).join(' · ');
      return `<li class="obs-audit-item"><strong>${log.action === 'ACTIVITY_CREATED' ? '创建秒杀活动' : esc(log.action)} · #${esc(log.targetId)}</strong><span>${esc(detail || '—')}</span><span>${esc(log.actorName)} · ${esc(formatDateTime(log.createdAt))} · 请求 ${esc(String(log.requestId || '—').slice(0, 12))}</span></li>`;
    }).join('');
    const orderChips = Object.entries(snap.orderOutcomes).map(([key, count]) => `<span class="outcome-chip">下单 · ${esc(outcomeLabel(key))}<strong>${count}</strong></span>`).join('');
    const payChips = Object.entries(snap.paymentOutcomes).map(([key, count]) => `<span class="outcome-chip">支付 · ${esc(outcomeLabel(key))}<strong>${count}</strong></span>`).join('');
    const fiveXx = snap.statusFamilies['5xx'] || 0;
    const violation = snap.integrity.inventoryViolations;
    return `
      <section class="obs-panel" data-testid="observability-panel">
        <div class="obs-head">
          <div>
            <span class="eyebrow">Live telemetry</span>
            <h2>实时可观测</h2>
            <p>进程内请求快照、业务结果与库存恒等式 · 采样自当前服务实例</p>
          </div>
          <div class="obs-links">
            <a class="obs-pill" href="/metrics" target="_blank" rel="noopener" data-testid="metrics-link">Prometheus /metrics</a>
            <span class="obs-pill">uptime ${Math.round(obs.uptimeSeconds)}s</span>
          </div>
        </div>
        <div class="obs-kpis">
          <div class="obs-kpi"><span>请求总数</span><strong data-testid="obs-requests">${snap.totals.requests}</strong></div>
          <div class="obs-kpi"><span>P95 延迟</span><strong>${Number(snap.latencyMs.p95).toFixed(1)} ms</strong></div>
          <div class="obs-kpi"><span>5xx 响应</span><strong>${fiveXx}</strong></div>
          <div class="obs-kpi"><span>限流拒绝</span><strong>${snap.totals.rateLimited}</strong></div>
          <div class="obs-kpi${violation === 0 ? ' is-healthy' : ''}"><span>库存恒等差异</span><strong data-testid="obs-invariant">${violation}</strong></div>
          <div class="obs-kpi"><span>过期释放件数</span><strong>${snap.releasedUnits}</strong></div>
        </div>
        <div class="obs-body">
          <div class="obs-box">
            <h3>最近请求样本</h3>
            <div class="obs-table-wrap">
              <table class="obs-table" aria-label="最近请求样本">
                <thead><tr><th>时间</th><th>方法</th><th>路由</th><th>状态</th><th>耗时</th><th>Trace</th></tr></thead>
                <tbody>${recentRows || '<tr><td colspan="6">暂无请求样本</td></tr>'}</tbody>
              </table>
            </div>
          </div>
          <div class="obs-box">
            <h3>最近运营审计</h3>
            ${auditItems ? `<ul class="obs-audit-list">${auditItems}</ul>` : '<p class="field-hint">暂无运营变更记录</p>'}
          </div>
        </div>
        <div class="obs-outcomes">
          ${orderChips || '<span class="outcome-chip">暂无下单结果</span>'}
          ${payChips || '<span class="outcome-chip">暂无支付结果</span>'}
        </div>
        <div class="obs-invariant">库存恒等式差异 <strong>${violation}</strong> 个活动 · 逾期待清理 <strong>${snap.integrity.overduePendingOrders}</strong> 单 · 当前可售库存合计 <strong>${snap.integrity.totalRemainingStock}</strong> 件</div>
      </section>`;
  }

  function renderAdmin() {
    const root = $('#app');
    if (!root) return;
    if (!state.user) { renderAdminGate(); return; }
    if (state.user.role !== 'ADMIN') { renderAdminForbidden(); return; }
    if (!state.admin) {
      root.innerHTML = errorPanel('运营数据暂时没有加载出来', '请稍后重试。');
      return;
    }
    const { metrics, activities, recentOrders, products } = state.admin;
    const activityRows = activities.map((activity) => {
      const rate = progressPercent(activity.paidUnits, activity.totalStock);
      return `
        <tr data-testid="admin-activity-row" data-activity-id="${activity.id}">
          <td><div class="activity-cell"><span class="activity-thumb"><img src="/images/${encodeURIComponent(activity.product.imageFile)}" alt="${esc(activity.product.name)}"></span><div><strong>${esc(activity.product.name)}</strong><span>${esc(activity.product.category)} · ${money(activity.salePriceCents)}</span></div></div></td>
          <td>${phasePill(activity.phase)}</td>
          <td><div class="stock-cell"><div class="stock-top"><span><strong>${activity.paidUnits}</strong> / ${activity.totalStock} 件</span><span>${rate}%</span></div><progress class="meter green" value="${activity.paidUnits}" max="${activity.totalStock}" aria-label="已支付库存占比"></progress><div class="stock-sub">可售 ${activity.remainingStock} · 锁定 ${activity.lockedUnits} · 待支付 ${activity.pendingOrders} 单</div></div></td>
          <td class="nowrap"><strong>${money(activity.gmvCents)}</strong></td>
          <td class="nowrap">${activity.pendingOrders} 单</td>
          <td><div class="time-text">${esc(formatDateTime(activity.startsAt))}<br>至 ${esc(formatDateTime(activity.endsAt))}</div></td>
        </tr>`;
    }).join('');
    const recentRows = recentOrders.map((order) => `
      <tr>
        <td><strong>${esc(order.productName)}</strong><span class="order-ref">${esc(order.orderNo)}</span></td>
        <td>${esc(order.buyerName)}</td>
        <td>${statusBadge(order.status)}</td>
        <td class="nowrap"><strong>${money(order.totalCents)}</strong></td>
        <td><span class="time-text">${esc(formatDateTime(order.createdAt))}</span></td>
      </tr>`).join('');
    root.innerHTML = `
      <div data-testid="admin-page">
        <div class="page-head">
          <div>
            <span class="eyebrow">Operations center</span>
            <h1>运营台</h1>
            <p>看清真实成交与库存去化。GMV 和去化率只统计已支付订单，待支付仅展示锁定量。</p>
          </div>
          <div class="admin-head-actions">
            <button type="button" class="btn btn-primary btn-lg" data-action="create-activity" data-testid="create-activity">＋ 新建秒杀活动</button>
          </div>
        </div>
        <div class="metric-grid">
          <div class="metric-card accent" data-testid="metric-gmv">
            <div class="metric-label"><span>累计成交额 · GMV</span><span class="metric-symbol" aria-hidden="true">¥</span></div>
            <div class="metric-value">${money(metrics.gmvCents)}</div>
            <p class="metric-note">仅汇总已支付订单，待支付与已过期不计入</p>
          </div>
          <div class="metric-card" data-testid="metric-paid">
            <div class="metric-label"><span>已支付订单</span><span class="metric-symbol" aria-hidden="true">✓</span></div>
            <div class="metric-value">${metrics.paidOrders}</div>
            <p class="metric-note">共售出 ${metrics.paidUnits} 件 · 已过期 ${metrics.expiredOrders} 单</p>
          </div>
          <div class="metric-card" data-testid="metric-pending">
            <div class="metric-label"><span>待支付订单</span><span class="metric-symbol" aria-hidden="true">◷</span></div>
            <div class="metric-value">${metrics.pendingOrders}</div>
            <p class="metric-note">锁定 ${metrics.lockedUnits} 件库存，到期自动释放</p>
          </div>
          <div class="metric-card" data-testid="metric-sellthrough">
            <div class="metric-label"><span>库存去化率</span><span class="metric-symbol" aria-hidden="true">%</span></div>
            <div class="metric-value">${metrics.sellThroughRatePercent}%</div>
            <p class="metric-note">已支付 ${metrics.paidUnits} 件 ÷ 总库存 ${metrics.totalStock} 件</p>
          </div>
        </div>
        ${renderObservability(state.observability)}
        <section class="section" data-testid="activities-table">
          <div class="table-card">
            <div class="table-card-head">
              <div><h2>活动表现</h2><p>去化率按已支付件数 ÷ 总库存计算，待支付只展示锁定库存</p></div>
              <span class="section-count">${activities.length} 场活动</span>
            </div>
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>活动商品</th><th>阶段</th><th>已支付 / 总库存</th><th>成交额</th><th>待支付</th><th>时间窗口</th></tr></thead>
                <tbody>${activityRows || '<tr><td colspan="6">暂无活动</td></tr>'}</tbody>
              </table>
            </div>
          </div>
        </section>
        <section class="section" data-testid="recent-orders">
          <div class="table-card">
            <div class="table-card-head">
              <div><h2>最近订单</h2><p>按下单时间倒序展示，包含待支付、已支付与已过期订单</p></div>
            </div>
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>商品与订单号</th><th>买家</th><th>状态</th><th>金额</th><th>下单时间</th></tr></thead>
                <tbody>${recentRows || '<tr><td colspan="5">暂无订单</td></tr>'}</tbody>
              </table>
            </div>
          </div>
        </section>
      </div>`;
  }

  async function loadAdmin(silent = false) {
    if (!state.user) { if (state.route === 'admin') renderAdminGate(); return; }
    if (state.user.role !== 'ADMIN') { if (state.route === 'admin') renderAdminForbidden(); return; }
    if (!silent && state.route === 'admin') {
      const root = $('#app');
      if (root) root.innerHTML = skeletonMarkup();
    }
    try {
      const [overview, observability] = await Promise.all([
        api('/api/admin/overview'),
        api('/api/admin/observability'),
      ]);
      state.admin = overview;
      state.observability = observability;
      if (state.route === 'admin') renderAdmin();
    } catch (error) {
      if (state.route !== 'admin') return;
      if (error.status === 401) { state.user = null; renderNav(); renderAdminGate(); return; }
      if (error.status === 403) { renderAdminForbidden(); return; }
      const root = $('#app');
      if (root) root.innerHTML = errorPanel('运营数据暂时没有加载出来', error.message);
    }
  }

  function showCreateError(message) {
    const error = $('#create-error');
    if (!error) { toast(message, 'error'); return; }
    error.textContent = message;
    error.hidden = false;
  }

  function parseYuanToCents(value) {
    const text = String(value || '').trim();
    const match = /^(0|[1-9]\d{0,7})(?:\.(\d{1,2}))?$/.exec(text);
    if (!match) return null;
    const cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
    return Number.isSafeInteger(cents) ? cents : null;
  }

  function renderCreateActivityModal() {
    const draft = state.createDraft;
    const products = (state.admin && state.admin.products) || [];
    const options = products.map((product) => `<option value="${product.id}"${Number(product.id) === Number(draft.productId) ? ' selected' : ''}>${esc(product.name)}（原价 ${money(product.originalPriceCents)}）</option>`).join('');
    showModal(`
      <p class="modal-kicker">NEW FLASH SALE</p>
      <h2 id="modal-title">新建秒杀活动。</h2>
      <p class="modal-lead">选择已有商品，设置限量库存与时间窗口。创建后将即时出现在商城与运营台。</p>
      <form id="create-form" class="form-stack" novalidate data-testid="create-form">
        <div class="field">
          <label for="create-product">活动商品</label>
          <select id="create-product" name="productId" required>${options}</select>
        </div>
        <div class="field">
          <label for="create-price">秒杀价（元）</label>
          <input id="create-price" name="salePrice" type="text" inputmode="decimal" autocomplete="off" value="${esc(draft.salePrice)}" placeholder="例如 123.45" required>
          <span class="field-hint">必须大于 0 且低于商品原价，最多两位小数</span>
        </div>
        <div class="form-two">
          <div class="field">
            <label for="create-stock">秒杀库存（件）</label>
            <input id="create-stock" name="totalStock" type="number" min="1" max="100000" step="1" value="${esc(draft.totalStock)}" required>
          </div>
          <div class="field">
            <label for="create-limit">每人限购（件）</label>
            <input id="create-limit" name="perUserLimit" type="number" min="1" max="20" step="1" value="${esc(draft.perUserLimit)}" required>
          </div>
        </div>
        <div class="form-two">
          <div class="field">
            <label for="create-start">开始时间</label>
            <input id="create-start" name="startsAt" type="datetime-local" value="${esc(draft.startsAt)}" required>
          </div>
          <div class="field">
            <label for="create-end">结束时间</label>
            <input id="create-end" name="endsAt" type="datetime-local" value="${esc(draft.endsAt)}" required>
          </div>
        </div>
        <p id="create-error" class="form-error" role="alert" hidden></p>
        <div class="modal-actions">
          <button type="submit" class="btn btn-primary btn-block btn-lg" data-testid="create-submit">创建秒杀活动</button>
          <button type="button" class="btn btn-ghost" data-action="close-modal">取消</button>
        </div>
      </form>
    `, { testid: 'create-activity-modal', wide: true, initialFocus: '#create-price' });
    const form = $('#create-form');
    const productSelect = $('#create-product');
    if (form) {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submitCreateActivity(form);
      });
    }
    if (productSelect) {
      productSelect.addEventListener('change', () => {
        const product = products.find((item) => Number(item.id) === Number(productSelect.value));
        const priceInput = $('#create-price');
        if (product && priceInput) {
          priceInput.value = (product.originalPriceCents / 200).toFixed(2);
        }
      });
    }
  }

  function openCreateActivityModal() {
    if (!state.admin || !state.admin.products || !state.admin.products.length) {
      toast('商品列表尚未加载，请稍后重试', 'error');
      return;
    }
    const products = state.admin.products;
    const first = products[0];
    const step = 5 * 60_000;
    const start = Math.ceil((serverNow() + 10 * 60_000) / step) * step;
    const end = start + 8 * 3_600_000;
    state.createDraft = {
      productId: String(first.id),
      salePrice: (first.originalPriceCents / 200).toFixed(2),
      totalStock: '50',
      perUserLimit: '1',
      startsAt: toLocalInput(start),
      endsAt: toLocalInput(end),
    };
    renderCreateActivityModal();
  }

  async function submitCreateActivity(form) {
    const formData = new FormData(form);
    const draft = {
      productId: String(formData.get('productId') || ''),
      salePrice: String(formData.get('salePrice') || '').trim(),
      totalStock: String(formData.get('totalStock') || '').trim(),
      perUserLimit: String(formData.get('perUserLimit') || '').trim(),
      startsAt: String(formData.get('startsAt') || ''),
      endsAt: String(formData.get('endsAt') || ''),
    };
    state.createDraft = draft;
    const error = $('#create-error');
    if (error) error.hidden = true;
    const products = state.admin.products || [];
    const product = products.find((item) => Number(item.id) === Number(draft.productId));
    if (!product) { showCreateError('请选择有效的活动商品'); return; }
    const salePriceCents = parseYuanToCents(draft.salePrice);
    if (salePriceCents === null || salePriceCents <= 0) { showCreateError('请输入大于 0 且最多两位小数的秒杀价'); return; }
    if (salePriceCents >= product.originalPriceCents) { showCreateError('秒杀价必须低于商品原价'); return; }
    if (!/^\d+$/.test(draft.totalStock) || Number(draft.totalStock) < 1 || Number(draft.totalStock) > 100000) {
      showCreateError('秒杀库存需为 1–100000 的整数'); return;
    }
    if (!/^\d+$/.test(draft.perUserLimit) || Number(draft.perUserLimit) < 1 || Number(draft.perUserLimit) > 20) {
      showCreateError('每人限购需为 1–20 的整数'); return;
    }
    const startsAt = draft.startsAt ? new Date(draft.startsAt).getTime() : NaN;
    const endsAt = draft.endsAt ? new Date(draft.endsAt).getTime() : NaN;
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) { showCreateError('请填写完整的开始与结束时间'); return; }
    if (endsAt <= startsAt) { showCreateError('结束时间必须晚于开始时间'); return; }
    if (endsAt <= serverNow()) { showCreateError('结束时间必须晚于当前时间'); return; }
    const button = $('button[type="submit"]', form);
    const idleText = '创建秒杀活动';
    setButtonBusy(button, true, '正在创建活动…', idleText);
    try {
      await api('/api/admin/activities', {
        method: 'POST',
        body: {
          productId: Number(draft.productId),
          salePriceCents,
          totalStock: Number(draft.totalStock),
          perUserLimit: Number(draft.perUserLimit),
          startsAt,
          endsAt,
        },
      });
      closeModal();
      toast('秒杀活动已创建，并同步到商城与运营台');
      await loadAdmin(true);
    } catch (requestError) {
      showCreateError(requestError.message);
      setButtonBusy(button, false, '', idleText);
    }
  }

  /* ---------- Routing, timers, events ---------- */
  function currentRouteFromHash() {
    const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0];
    if (raw === 'orders') return 'orders';
    if (raw === 'admin') return 'admin';
    return 'home';
  }

  async function loadRoute(silent = false) {
    if (state.route === 'orders') {
      if (!state.user) renderOrdersGate(); else await loadOrders(silent);
    } else if (state.route === 'admin') {
      if (!state.user) renderAdminGate(); else await loadAdmin(silent);
    } else {
      await loadHome(silent);
    }
  }

  async function refreshCurrent(silent = true) {
    if (state.route === 'orders') {
      if (state.user) await loadOrders(silent);
    } else if (state.route === 'admin') {
      if (state.user && state.user.role === 'ADMIN') await loadAdmin(silent);
    } else {
      await loadHome(silent);
    }
  }

  async function onRouteChange() {
    state.route = currentRouteFromHash();
    closeModal();
    renderNav();
    window.scrollTo({ top: 0, behavior: 'auto' });
    await loadRoute(false);
    if (state.openAuthAfterRoute) {
      state.openAuthAfterRoute = false;
      openAuthModal('login');
    }
  }

  function updateCountdowns() {
    const now = serverNow();
    let hasExpired = false;
    $$('[data-countdown-until]').forEach((node) => {
      const until = Number(node.dataset.countdownUntil);
      const remaining = until - now;
      node.textContent = formatDuration(remaining);
      if (remaining <= 0) hasExpired = true;
    });
    if (hasExpired && !state.countdownRefreshScheduled && Date.now() - state.lastExpiryRefreshAt > 2500) {
      state.countdownRefreshScheduled = true;
      state.lastExpiryRefreshAt = Date.now();
      window.setTimeout(async () => {
        state.countdownRefreshScheduled = false;
        try { await refreshCurrent(true); } catch { /* polling 会继续 */ }
      }, 450);
    }
  }

  function startTimers() {
    window.setInterval(updateCountdowns, 250);
    window.setInterval(async () => {
      if (document.hidden || state.polling || isModalOpen()) return;
      state.polling = true;
      try {
        await refreshCurrent(true);
      } catch {
        // 静默轮询失败不打断用户操作，下一次继续尝试。
      } finally {
        state.polling = false;
      }
    }, 5000);
  }

  document.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!target) return;
    const action = target.dataset.action;
    switch (action) {
      case 'open-auth':
        openAuthModal(target.dataset.mode || 'login');
        break;
      case 'switch-auth':
        openAuthModal(target.dataset.mode || 'login');
        break;
      case 'demo-login':
        await handleDemoLogin(target.dataset.role || 'demo', target);
        break;
      case 'logout':
        target.disabled = true;
        if (!(await handleLogout())) target.disabled = false;
        break;
      case 'switch-account': {
        target.disabled = true;
        const done = await handleLogout({ navigate: false });
        if (!done) {
          target.disabled = false;
        } else if (state.route === 'home') {
          openAuthModal('login');
        } else {
          state.openAuthAfterRoute = true;
          window.location.hash = '#/';
        }
        break;
      }
      case 'close-modal':
        closeModal();
        break;
      case 'buy':
        await openBuyModal(Number(target.dataset.id));
        break;
      case 'qty-dec':
        if (state.buy && state.buy.quantity > 1) {
          state.buy.quantity -= 1;
          updateBuyQuantityUi();
        }
        break;
      case 'qty-inc':
        if (state.buy && state.buy.quantity < state.buy.maxQuantity) {
          state.buy.quantity += 1;
          updateBuyQuantityUi();
        }
        break;
      case 'pay-order':
        await payOrderFlow(String(target.dataset.orderNo || ''), target);
        break;
      case 'open-order-detail':
        openOrderDetail(String(target.dataset.orderNo || ''));
        break;
      case 'go-orders':
        if (state.route === 'orders') {
          closeModal();
          await loadOrders(true);
        }
        break;
      case 'create-activity':
        openCreateActivityModal();
        break;
      case 'retry':
        await loadRoute(false);
        break;
      case 'refresh-home':
        await loadHome(true);
        break;
      default:
        break;
    }
  });

  async function init() {
    window.addEventListener('hashchange', () => { void onRouteChange(); });
    state.route = currentRouteFromHash();
    try {
      const me = await api('/api/auth/me');
      state.user = me.user || null;
    } catch {
      state.user = null;
    }
    renderNav();
    startTimers();
    await loadRoute(false);
  }

  void init();
})();
