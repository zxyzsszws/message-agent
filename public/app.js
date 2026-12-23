/* 云网智助 · 前端单页应用入口（零依赖，原生 ES Modules） */
import { esc, icon, fmtDT, avatarHtml, roleBadge, toast, api, renderMarkdown, bumpSessionEpoch } from './js/utils.js';
import { state, skillById, defaultPromptForSkill, convById } from './js/state.js';
import { renderWorkspaceHtml, progressStepsHtml, rangeToExplicit } from './js/workspace.js';
import { renderChatHtml, convListItemsHtml, messagesInnerHtml } from './js/chat.js';
import { renderNotesHtml, renderContactsHtml, reportCardsHtml } from './js/pages.js';
import { renderModalHtml } from './js/modals.js';
import { traceContentHtml } from './js/trace.js';

const $ = (sel, root = document) => root.querySelector(sel);
let modalStack = [];
let es = null;
let convRefreshTimer = null;
let reportRefreshTimer = null;
let runTokenSeq = 0;
const replyPending = new Set();

function rootEl() { return document.getElementById('root'); }

/* ───────────────────────────── 登录页 ───────────────────────────── */

function authHtml() {
  const roles = ['全部', '管理人员', '运维人员', '一线员工'];
  const filtered = state.demoAccounts.filter((a) => state.loginRoleFilter === '全部' || a.role === state.loginRoleFilter);
  const errHtml = state.loginError ? `<div class="error-banner">${icon('alert', 'icon icon-sm')} <span>${esc(state.loginError)}</span></div>` : '';

  const demoPane = `
    <div class="role-filter-bar">
      <span class="small muted" style="font-weight:600">按角色筛选：</span>
      ${roles.map((r) => `<button type="button" class="filter-pill ${state.loginRoleFilter === r ? 'active' : ''}" data-action="login-role-filter" data-val="${r}">${r}${r !== '全部' ? `<span class="count">${state.demoAccounts.filter((a) => a.role === r).length}</span>` : `<span class="count">${state.demoAccounts.length}</span>`}</button>`).join('')}
    </div>
    ${errHtml}
    <div class="demo-grid">
      ${filtered.map((a) => {
        const inactive = a.status !== 1;
        return `
          <button type="button" class="demo-card ${inactive ? 'inactive' : ''}" data-action="demo-login" data-username="${esc(a.username)}" ${state.loggingIn ? 'disabled' : ''}>
            ${avatarHtml(a.displayName, a.avatarColor)}
            <div class="grow" style="min-width:0;padding-right:34px">
              <div class="demo-card-name">${esc(a.displayName)}</div>
              <div class="demo-card-meta">${esc(a.position)}</div>
              <div class="demo-card-meta">${esc(a.department)} · ${esc(a.username)}</div>
            </div>
            <span class="demo-badge-role">${inactive ? '<span class="badge badge-red">停用</span>' : `<span class="badge ${a.role === '管理人员' ? 'badge-purple' : a.role === '运维人员' ? 'badge-blue' : 'badge-teal'}" style="font-size:10px">${esc(a.role)}</span>`}</span>
          </button>`;
      }).join('')}
    </div>
    <div class="demo-password-note">
      <strong>点击任意卡片即可一键登录演示</strong>（角色权限即时生效）。<br>
      推荐对比体验：<strong>张伟</strong>（管理人员，5 个群）、<strong>李敏</strong>（运维人员，覆盖全部 6 个业务群）、<strong>陈晨</strong>（运维人员，不在 C006 政企群）、<strong>黄博</strong>（已退出 C001 群，仅可见退群前记录）。<br>
      灰色虚线卡片为<strong>停用账号吴斌（wubin）</strong>，可点击验证「停用不可登录」拦截规则。
    </div>
  `;

  const pwdPane = `
    <div class="pwd-box">
      ${errHtml}
      <div class="field">
        <label class="field-label" for="loginUsername">登录账号</label>
        <input type="text" class="input" id="loginUsername" autocomplete="username" placeholder="例如 zhangwei / limin / chenchen" value="limin">
      </div>
      <div class="field">
        <label class="field-label" for="loginPassword">登录密码</label>
        <input type="password" class="input" id="loginPassword" autocomplete="current-password" value="123456" placeholder="统一初始密码 123456">
      </div>
      <button type="button" class="btn btn-primary btn-lg btn-block" data-action="password-login-submit" ${state.loggingIn ? 'disabled' : ''}>
        ${state.loggingIn ? '<span class="spinner"></span> 登录中…' : '登录云网智助平台'}
      </button>
      <div class="small muted" style="margin-top:12px;line-height:1.8">
        常用账号：<code>zhangwei</code>（张伟·管理人员）、<code>limin</code>（李敏·运维人员）、<code>chenchen</code>（陈晨·监控工程师）、<code>huangbo</code>（黄博·已退群演示）。<br>
        密码统一为 <code>123456</code>。停用账号 <code>wubin</code> 登录将被服务端拒绝（HTTP 403）。
      </div>
    </div>
  `;

  return `
    <div class="auth-page">
      <div class="auth-hero">
        <div class="hero-brand">
          <div class="brand-logo">云</div>
          <div>
            <div class="brand-name">云网智助 · CloudOps Insight</div>
            <div class="brand-sub">企业即时通讯消息分析与协同办公平台</div>
          </div>
        </div>
        <div class="hero-kicker">${icon('shield', 'icon icon-sm')} 电信行业云网运维 × 大模型智能体</div>
        <h1 class="hero-title">让每一条工作消息<br>都成为可追溯的决策依据</h1>
        <p class="hero-desc">面向单聊、群聊全场景聊天数据，依据登录身份与入退群时间窗严格限定检索范围；智能体自主判断意图，按需调用 Skill 与 Tool，完成总结、复盘、事件还原、简报与待办提取。</p>
        <div class="hero-features">
          <div class="hero-feat"><div class="hero-feat-head">${icon('shield', 'icon icon-sm')} 角色与权限隔离</div><p>群成员身份 + 入退群时间窗双重过滤，单聊仅双方可见，停用账号即刻封禁。</p></div>
          <div class="hero-feat"><div class="hero-feat-head">${icon('sparkles', 'icon icon-sm')} 6 大分析技能</div><p>群聊信息总结、个人工作分析、事件进展分析、工作简报生成、待办事项提取与自由问答。</p></div>
          <div class="hero-feat"><div class="hero-feat-head">${icon('cpu', 'icon icon-sm')} 过程与引用可溯源</div><p>5 个原子 Tool 全程记录入参与耗时，强制注入 userId，汇总稿里程碑回溯原消息发送时间。</p></div>
          <div class="hero-feat"><div class="hero-feat-head">${icon('zap', 'icon icon-sm')} 追问与快捷指令</div><p>改格式智能复用上一轮证据，改日期重新调用工具检索；个人快捷指令支持防重名。</p></div>
        </div>
        <div class="hero-stats">
          <div><div class="hero-stat-num">20</div><div class="hero-stat-label">岗位角色</div></div>
          <div><div class="hero-stat-num">6</div><div class="hero-stat-label">核心业务群</div></div>
          <div><div class="hero-stat-num">10,000</div><div class="hero-stat-label">真实业务消息</div></div>
          <div><div class="hero-stat-num">6+5</div><div class="hero-stat-label">Skill + 原子 Tool</div></div>
        </div>
        <div class="hero-rules">
          <div class="hero-rules-title">${icon('lock' in {} ? 'lock' : 'shield', 'icon icon-sm')} 数据与隐私保护底线</div>
          · 单聊内容仅会话双方可见，直属领导或部门经理也无法越权查看。<br>
          · 退群成员只能查看退群前的历史消息，退群后的新消息实时不可见。<br>
          · 分析报告、运行轨迹与提问历史严格仅发起人本人可见。
        </div>
      </div>

      <div class="auth-panel">
        <div class="auth-panel-head">
          <h2 class="auth-panel-title">登录平台</h2>
          <p class="auth-panel-sub">选择一个企业岗位角色，体验基于身份权限的消息智能分析</p>
          <div class="row wrap" style="justify-content:space-between">
            <div class="auth-tabs">
              <button type="button" class="auth-tab ${state.authTab === 'demo' ? 'active' : ''}" data-action="auth-tab" data-val="demo">演示角色一键登录</button>
              <button type="button" class="auth-tab ${state.authTab === 'password' ? 'active' : ''}" data-action="auth-tab" data-val="password">账号密码登录</button>
            </div>
            <button type="button" class="btn btn-xs btn-ghost" data-action="open-register">外部协作注册</button>
          </div>
        </div>
        <div class="auth-body">${state.authTab === 'demo' ? demoPane : pwdPane}</div>
      </div>
    </div>
  `;
}

function renderAuth() {
  rootEl().innerHTML = authHtml();
}

/* ───────────────────────────── 主框架 ───────────────────────────── */

function totalUnread() {
  return state.conversations.reduce((sum, c) => sum + (c.unread || 0), 0);
}

function shellHtml() {
  const items = [
    { key: 'workspace', label: '智能分析', icon: 'grid' },
    { key: 'chat', label: '消息', icon: 'chat', badge: totalUnread() },
    { key: 'notes', label: '报告', icon: 'file', badge: state.reports.length },
    { key: 'contacts', label: '通讯录', icon: 'users' },
  ];
  let mainHtml = '';
  if (state.view === 'workspace') mainHtml = renderWorkspaceHtml();
  else if (state.view === 'chat') mainHtml = renderChatHtml();
  else if (state.view === 'notes') mainHtml = renderNotesHtml();
  else mainHtml = renderContactsHtml();

  return `
    <div class="app-shell">
      <nav class="nav-rail">
        <div class="rail-logo" title="云网智助">云</div>
        <div class="rail-items">
          ${items.map((it) => `
            <button type="button" class="rail-btn ${state.view === it.key ? 'active' : ''}" data-action="switch-view" data-view="${it.key}">
              ${icon(it.icon, 'icon')}<span>${it.label}</span>
              ${it.badge ? `<span class="rail-unread" style="${it.key === 'notes' ? 'background:#3b82f6' : ''}">${it.badge > 99 ? '99+' : it.badge}</span>` : ''}
            </button>`).join('')}
        </div>
        <div class="rail-bottom">
          ${avatarHtml(state.me.displayName, state.me.avatarColor)}
          <div style="text-align:center">
            <div class="rail-user-name">${esc(state.me.displayName)}</div>
            <div class="rail-role">${esc(state.me.role)}</div>
          </div>
          <button type="button" class="rail-btn" style="padding:7px 10px" data-action="logout" title="退出登录">${icon('logout', 'icon')}<span>退出</span></button>
        </div>
      </nav>
      <div class="main-area">${mainHtml}</div>
    </div>
  `;
}

function renderShell({ keepScroll = false } = {}) {
  if (!state.me) return renderAuth();
  const leftScroll = keepScroll ? $('.ws-left')?.scrollTop : null;
  const centerScroll = keepScroll ? $('#wsCenterScroll')?.scrollTop : null;
  rootEl().innerHTML = shellHtml();
  if (keepScroll) {
    if (leftScroll != null && $('.ws-left')) $('.ws-left').scrollTop = leftScroll;
    if (centerScroll != null && $('#wsCenterScroll')) $('#wsCenterScroll').scrollTop = centerScroll;
  }
  renderModalRoot();
  syncReplyBar();
}

function renderModalRoot() {
  const root = document.getElementById('modalRoot');
  if (root) root.innerHTML = state.modal ? renderModalHtml() : '';
}

function openModal(type, data = null, tab = 'trace') {
  state.modal = type;
  state.modalData = data;
  state.modalTab = tab;
  renderModalRoot();
}

function closeModal({ popOnly = false } = {}) {
  if (modalStack.length) {
    const prev = modalStack.pop();
    state.modal = prev.modal;
    state.modalData = prev.data;
    state.modalTab = prev.tab || 'trace';
  } else {
    state.modal = null;
    state.modalData = null;
  }
  renderModalRoot();
}

/* ─────────────────────────── 初始化与数据拉取 ───────────────────── */

async function refreshConversations() {
  const res = await api('GET', '/api/conversations');
  state.conversations = res.conversations || [];
}

async function refreshRunsAndStats() {
  const res = await api('GET', '/api/agent/runs');
  state.runs = res.runs || [];
  state.stats = res.stats || null;
}

async function refreshReports() {
  const res = await api('GET', '/api/summaries');
  state.reports = res.summaries || [];
}

async function enterApp(loginData) {
  bumpSessionEpoch();
  if (es) { try { es.close(); } catch { /* ignore */ } es = null; }
  state.me = loginData.user;
  state.mode = loginData.mode || 'local';
  state.llmEnabled = Boolean(loginData.llmEnabled);
  state.model = loginData.model || null;
  state.skillsMeta = loginData.skills || [];
  state.toolsMeta = loginData.tools || [];
  state.view = 'workspace';
  state.loginError = '';
  state.loggingIn = false;
  state.modal = null;
  state.modalData = null;
  modalStack = [];
  state.queryForm = { skill: 'auto', conversationIds: [], rangePreset: 'default', startDate: '', endDate: '', prompt: '' };
  state.currentRun = null;
  state.traceSource = null;
  state.showTraceDrawer = false;
  state.running = false;
  state.progressSteps = [];
  state.runs = [];
  state.stats = null;
  state.reports = [];
  state.shortcuts = [];
  state.activeConvId = null;
  state.messages = [];
  state.hasMore = false;
  state.hasMoreNewer = false;
  state.replyCache = new Map();
  state.expandedDrafts = new Set();
  state.typingConvs = new Set();
  state.chatInput = '';
  state.replyToMessageId = null;
  state.permScope = null;
  state.conversations = [];

  renderShell();
  connectSse();

  const results = await Promise.allSettled([
    api('GET', '/api/users'),
    api('GET', '/api/permissions'),
    refreshConversations(),
    api('GET', '/api/shortcuts'),
    refreshRunsAndStats(),
    refreshReports(),
  ]);
  if (results[0].status === 'fulfilled') {
    state.users = results[0].value.users || [];
    state.online = results[0].value.online || [];
  }
  if (results[1].status === 'fulfilled') state.permScope = results[1].value.scope;
  if (results[3].status === 'fulfilled') state.shortcuts = results[3].value.shortcuts || [];
  if (!state.skillsMeta.length || !state.permScope) {
    try {
      const cap = await api('GET', '/api/capabilities');
      state.skillsMeta = cap.skills || state.skillsMeta;
      state.toolsMeta = cap.tools || state.toolsMeta;
      state.permScope = state.permScope || (await api('GET', '/api/permissions')).scope;
    } catch { /* ignore */ }
  }
  renderShell();
}

async function init() {
  try {
    const [meRes, demoRes] = await Promise.all([api('GET', '/api/auth/me'), api('GET', '/api/auth/demo-accounts')]);
    state.demoAccounts = (demoRes.accounts || []).filter((a) => !a.isBot);
    state.skillsMeta = meRes.skills || [];
    state.toolsMeta = meRes.tools || [];
    state.mode = meRes.mode || 'local';
    state.llmEnabled = Boolean(meRes.llmEnabled);
    state.model = meRes.model || null;
    if (meRes.user) await enterApp(meRes);
    else renderAuth();
  } catch (err) {
    rootEl().innerHTML = `<div style="padding:60px;text-align:center;font-family:sans-serif"><h2>云网智助加载失败</h2><p>${esc(err.message)}</p></div>`;
  }
}

/* ───────────────────────────── SSE 实时 ─────────────────────────── */

function connectSse() {
  if (!state.me) return;
  if (es) { try { es.close(); } catch { /* ignore */ } }
  es = new EventSource('/api/events');

  es.addEventListener('message:new', (ev) => {
    let data;
    try { data = JSON.parse(ev.data); } catch { return; }
    const convId = String(data.conversationId);
    const msg = data.message;
    if (!msg) return;
    const conv = convById(convId);
    const isOpen = state.view === 'chat' && String(state.activeConvId) === convId;
    if (conv) {
      conv.lastMessage = { id: msg.id, seq: msg.seq, content: msg.content, senderId: msg.senderId, senderName: msg.senderName, senderIsBot: msg.senderIsBot, createdAt: msg.createdAt };
      conv.lastActivityAt = msg.createdAt;
      const existingIdx = state.conversations.findIndex((c) => String(c.id) === convId);
      if (existingIdx > 0) {
        const [item] = state.conversations.splice(existingIdx, 1);
        state.conversations.unshift(item);
      }
      if (isOpen && msg.senderId !== state.me.id) {
        api('POST', `/api/conversations/${encodeURIComponent(convId)}/read`, { messageId: msg.id }).catch(() => {});
        conv.unread = 0;
      } else if (!isOpen && msg.senderId !== state.me.id) {
        conv.unread = (conv.unread || 0) + 1;
      }
    }
    if (isOpen && !state.hasMoreNewer) {
      if (!state.messages.some((m) => m.id === msg.id)) {
        state.messages.push(msg);
        refreshMessageListDom({ scrollBottom: msg.senderId === state.me.id || isNearBottom() });
        hydrateReplyCache();
      }
    } else {
      scheduleConvRefresh();
    }
    refreshConvListDom();
    refreshRailBadges();
  });

  es.addEventListener('conversations:changed', () => scheduleConvRefresh());
  es.addEventListener('summaries:changed', () => {
    clearTimeout(reportRefreshTimer);
    reportRefreshTimer = setTimeout(async () => {
      if (!state.me) return;
      try {
        await refreshReports();
        if (state.view === 'notes') {
          const box = $('#reportCardsContainer');
          if (box) box.innerHTML = reportCardsHtml();
        }
      } catch { /* ignore */ }
    }, 350);
  });

  es.addEventListener('agent:typing', (ev) => {
    try {
      const data = JSON.parse(ev.data);
      const cid = String(data.conversationId);
      if (data.typing) state.typingConvs.add(cid);
      else state.typingConvs.delete(cid);
      syncTypingBar();
    } catch { /* ignore */ }
  });

  es.addEventListener('agent:progress', (ev) => {
    try {
      const data = JSON.parse(ev.data);
      if (!state.running) return;
      if (data.stage === 'done' && !state.progressSteps.some((s) => s.stage === 'done')) {
        state.progressSteps.push(data);
      } else if (!state.progressSteps.some((s) => s.message === data.message)) {
        state.progressSteps.push(data);
      }
      const box = $('#progressStepsBox');
      if (box) box.innerHTML = progressStepsHtml();
    } catch { /* ignore */ }
  });

  es.addEventListener('presence', (ev) => {
    try {
      const data = JSON.parse(ev.data);
      state.online = data.online || [];
    } catch { /* ignore */ }
  });
}

function scheduleConvRefresh() {
  clearTimeout(convRefreshTimer);
  convRefreshTimer = setTimeout(async () => {
    if (!state.me) return;
    try {
      const prevActive = state.activeConvId;
      await refreshConversations();
      if (prevActive) {
        const conv = convById(prevActive);
        if (conv && state.view === 'chat' && !state.messagesLoading) {
          const maxSeq = state.messages.reduce((m, x) => Math.max(m, Number(x.seq || 0)), 0);
          conv.unread = state.messages.some((m) => Number(m.seq) > 0) ? Math.max(0, conv.unread - state.messages.filter((m) => m.senderId !== state.me.id).length) : conv.unread;
          void maxSeq;
        }
      }
      refreshConvListDom();
      refreshRailBadges();
    } catch { /* ignore */ }
  }, 280);
}

function refreshConvListDom() {
  const box = $('#convListItems');
  if (box) box.innerHTML = convListItemsHtml();
}

function refreshRailBadges() {
  const chatBtn = $('.rail-btn[data-view="chat"]');
  if (chatBtn) {
    let badge = $('.rail-unread', chatBtn);
    const count = totalUnread();
    if (count > 0) {
      if (!badge) {
        chatBtn.insertAdjacentHTML('beforeend', '<span class="rail-unread"></span>');
        badge = $('.rail-unread', chatBtn);
      }
      badge.textContent = count > 99 ? '99+' : String(count);
    } else if (badge) badge.remove();
  }
  const notesBtn = $('.rail-btn[data-view="notes"]');
  if (notesBtn) {
    const badge = $('.rail-unread', notesBtn);
    if (badge && state.reports.length) badge.textContent = state.reports.length > 99 ? '99+' : String(state.reports.length);
    else if (!badge && state.reports.length) notesBtn.insertAdjacentHTML('beforeend', `<span class="rail-unread" style="background:#3b82f6">${state.reports.length}</span>`);
  }
}

function syncTypingBar() {
  const active = state.activeConvId ? convById(state.activeConvId) : null;
  const existing = $('#chatMain .typing-bar');
  const shouldShow = Boolean(active && state.typingConvs.has(active.id) && state.view === 'chat');
  if (shouldShow && !existing) {
    $('.composer')?.insertAdjacentHTML('beforebegin', `<div class="typing-bar"><span class="spinner spinner-dark" style="width:12px;height:12px"></span><span>${icon('robot', 'icon icon-sm')} 云网智能助手正在分析与整理…</span></div>`);
  } else if (!shouldShow && existing) existing.remove();
}

/* ─────────────────────────── 聊天视图逻辑 ───────────────────────── */

function isNearBottom() {
  const el = $('#messagesScroll');
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 180;
}

function refreshMessageListDom({ scrollBottom = false, keepPosition = null } = {}) {
  const inner = $('#messageListInner');
  const conv = convById(state.activeConvId);
  if (!inner || !conv) return;
  const prevTop = $('#messagesScroll')?.scrollTop || 0;
  const prevHeight = $('#messagesScroll')?.scrollHeight || 0;
  let html = messagesInnerHtml(conv);
  if (state.hasMoreNewer) html += '<div class="load-more-bar"><button type="button" class="btn btn-sm btn-primary" data-action="load-newer">加载更新的可见消息 ↓</button></div>';
  inner.innerHTML = html;
  const scroller = $('#messagesScroll');
  if (scroller) {
    if (scrollBottom) scroller.scrollTop = scroller.scrollHeight;
    else if (keepPosition) scroller.scrollTop = keepPosition.top + (scroller.scrollHeight - keepPosition.height);
    else if (!state.hasMoreNewer) scroller.scrollTop = prevTop + (scroller.scrollHeight - prevHeight);
    if (prevTop === 0 && !keepPosition && !state.hasMore) scroller.scrollTop = scroller.scrollHeight;
  }
}

function syncReplyBar() {
  const old = $('#replyIndicator');
  if (old) old.remove();
  if (!state.replyToMessageId || state.view !== 'chat') return;
  const parent = state.replyCache.get(state.replyToMessageId) || state.messages.find((m) => m.id === state.replyToMessageId);
  const bar = document.createElement('div');
  bar.id = 'replyIndicator';
  bar.style.cssText = 'padding:6px 16px;background:#eff6ff;border-top:1px solid #bfdbfe;font-size:12px;color:#1e40af;display:flex;align-items:center;justify-content:space-between;gap:8px';
  bar.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">正在回复 <strong>${esc(parent?.senderName || '')}</strong>：${esc(String(parent?.content || state.replyToMessageId).slice(0, 60))} <span class="mono muted">(${esc(state.replyToMessageId)})</span></span><button type="button" class="btn btn-xs btn-ghost" data-action="cancel-reply">取消回复</button>`;
  $('.composer-row')?.before(bar);
}

async function hydrateReplyCache() {
  const ids = [...new Set(state.messages.map((m) => m.replyToMessageId).filter(Boolean))].filter((id) => !state.replyCache.has(id) && !replyPending.has(id)).slice(0, 16);
  if (!ids.length) return;
  await Promise.all(ids.map(async (id) => {
    replyPending.add(id);
    try {
      const ctx = await api('GET', `/api/messages/${encodeURIComponent(id)}/context`);
      if (ctx?.message) state.replyCache.set(id, ctx.message);
    } catch {
      state.replyCache.set(id, null);
    } finally {
      replyPending.delete(id);
    }
  }));
  document.querySelectorAll('.quote-box[data-reply-id]').forEach((box) => {
    const id = box.getAttribute('data-reply-id');
    const cached = state.replyCache.get(id) || state.messages.find((m) => m.id === id);
    if (cached) box.innerHTML = `<strong>${esc(cached.senderName)}</strong>：${esc(String(cached.content).replace(/\s+/g, ' ').slice(0, 70))}${String(cached.content).length > 70 ? '…' : ''}`;
  });
}

async function openConversation(convId, { around = null } = {}) {
  const cid = String(convId);
  state.view = 'chat';
  state.activeConvId = cid;
  state.replyToMessageId = null;
  state.chatInput = '';
  state.messagesLoading = true;
  try {
    const q = `limit=50${around ? `&around=${encodeURIComponent(around)}` : ''}`;
    const page = await api('GET', `/api/conversations/${encodeURIComponent(cid)}/messages?${q}`);
    if (String(state.activeConvId) !== cid) return;
    state.messages = page.messages || [];
    state.hasMore = Boolean(page.hasMore);
    state.hasMoreNewer = Boolean(page.hasMoreNewer);
    state.focusMessageId = around || null;
    state.messagesLoading = false;
    renderShell();

    requestAnimationFrame(() => {
      const scroller = $('#messagesScroll');
      if (!scroller) return;
      if (around) {
        const target = document.getElementById(`msg-${CSS.escape(String(around))}`);
        if (target) {
          target.scrollIntoView({ block: 'center' });
          const bubble = $('.msg-bubble', target);
          if (bubble) {
            bubble.classList.remove('highlight-flash');
            void bubble.offsetWidth;
            bubble.classList.add('highlight-flash');
          }
        } else if (page.focusMissing) {
          toast('该消息不在你当前可见的入群/退群时间窗内', 'error');
          scroller.scrollTop = scroller.scrollHeight;
        }
      } else {
        scroller.scrollTop = scroller.scrollHeight;
      }
    });

    if (state.messages.length && !around) {
      const last = state.messages[state.messages.length - 1];
      const conv = convById(cid);
      if (conv) conv.unread = 0;
      refreshConvListDom();
      refreshRailBadges();
      api('POST', `/api/conversations/${encodeURIComponent(cid)}/read`, { messageId: last.id }).catch(() => {});
    }
    hydrateReplyCache();
  } catch (err) {
    state.messagesLoading = false;
    toast(err.message, 'error');
    renderShell();
  }
}

async function loadOlderMessages() {
  if (!state.activeConvId || !state.messages.length || !state.hasMore) return;
  const first = state.messages[0];
  const scroller = $('#messagesScroll');
  const keep = { top: scroller?.scrollTop || 0, height: scroller?.scrollHeight || 0 };
  try {
    const page = await api('GET', `/api/conversations/${encodeURIComponent(state.activeConvId)}/messages?limit=50&before=${encodeURIComponent(first.seq || first.id)}`);
    const existing = new Set(state.messages.map((m) => m.id));
    state.messages = [...(page.messages || []).filter((m) => !existing.has(m.id)), ...state.messages];
    state.hasMore = Boolean(page.hasMore);
    refreshMessageListDom({ keepPosition: keep });
    hydrateReplyCache();
  } catch (err) { toast(err.message, 'error'); }
}

async function loadNewerMessages() {
  if (!state.activeConvId || !state.messages.length || !state.hasMoreNewer) return;
  const last = state.messages[state.messages.length - 1];
  try {
    const page = await api('GET', `/api/conversations/${encodeURIComponent(state.activeConvId)}/messages?limit=50&around=${encodeURIComponent(last.id)}`);
    const existing = new Set(state.messages.map((m) => m.id));
    state.messages = [...state.messages, ...(page.messages || []).filter((m) => !existing.has(m.id))].sort((a, b) => Number(a.seq) - Number(b.seq));
    state.hasMoreNewer = Boolean(page.hasMoreNewer);
    refreshMessageListDom({});
    hydrateReplyCache();
  } catch (err) { toast(err.message, 'error'); }
}

async function sendChatMessage() {
  const conv = state.activeConvId ? convById(state.activeConvId) : null;
  if (!conv || !conv.canPost) { toast('当前会话不可发送消息', 'error'); return; }
  const input = $('#chatComposerInput');
  const content = String(input?.value ?? state.chatInput ?? '').trim();
  if (!content) return;
  const replyToMessageId = state.replyToMessageId || undefined;
  const btn = $('.composer-row .btn-primary');
  if (btn) btn.disabled = true;
  try {
    const res = await api('POST', `/api/conversations/${encodeURIComponent(conv.id)}/messages`, {
      content,
      clientId: `web-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      replyToMessageId,
    });
    state.chatInput = '';
    state.replyToMessageId = null;
    if (input) input.value = '';
    syncReplyBar();
    if (res.message && !state.messages.some((m) => m.id === res.message.id)) state.messages.push(res.message);
    state.hasMoreNewer = false;
    if (conv.lastMessage == null || Number(res.message?.seq) >= Number(conv.lastMessage.seq)) {
      conv.lastMessage = res.message;
      conv.lastActivityAt = res.message.createdAt;
    }
    refreshMessageListDom({ scrollBottom: true });
    refreshConvListDom();
    hydrateReplyCache();
    input?.focus();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ─────────────────────────── 智能分析运行 ───────────────────────── */

async function runQuery(options = {}) {
  if (state.running) { toast('已有分析正在进行，请稍候…'); return; }
  const qPromptEl = $('#qPrompt');
  if (qPromptEl) state.queryForm.prompt = qPromptEl.value;

  const isFollowUp = Boolean(options.followUp || options.isFollowUp);
  let prompt = String(options.prompt ?? '').trim();
  const body = { saveReport: true };

  if (isFollowUp) {
    if (!prompt) prompt = $('#followUpInput')?.value?.trim() || '';
    if (!prompt) { toast('请输入追问内容', 'error'); return; }
    const ctxRunId = options.contextRunId || state.currentRun?.runId;
    if (!ctxRunId) { toast('请先完成一次分析再进行追问', 'error'); return; }
    body.query = prompt;
    body.followUp = true;
    body.contextRunId = ctxRunId;
    body.skill = 'auto';
  } else {
    if (!prompt) prompt = $('#qPrompt')?.value?.trim() || state.queryForm.prompt || defaultPromptForSkill(options.skill || state.queryForm.skill);
    if (!prompt.trim()) { toast('请输入分析问题或指令', 'error'); return; }
    const skill = options.skill ?? state.queryForm.skill;
    const convIds = options.conversationIds ?? state.queryForm.conversationIds;
    body.query = prompt;
    if (skill && skill !== 'auto') body.skill = skill;
    if (convIds && convIds.length) body.conversationIds = convIds.map(String);
    if (options.startTime !== undefined || options.endTime !== undefined) {
      if (options.startTime !== undefined) body.startTime = options.startTime;
      if (options.endTime !== undefined) body.endTime = options.endTime;
    } else if (!options.skipRange) {
      const explicit = rangeToExplicit({ ...state.queryForm, rangePreset: options.rangePreset ?? state.queryForm.rangePreset });
      if (explicit.startTime != null) body.startTime = explicit.startTime;
      if (explicit.endTime != null) body.endTime = explicit.endTime;
    }
    if (options.preferredConversationId) body.preferredConversationId = options.preferredConversationId;
  }

  if (options.preferredConversationId && !body.preferredConversationId) body.preferredConversationId = options.preferredConversationId;
  if (options.conversationId && !body.conversationIds) body.conversationIds = [String(options.conversationId)];

  const token = ++runTokenSeq;
  state.running = true;
  state.progressSteps = [{ stage: 'start', message: isFollowUp ? '正在处理追问请求…' : '已提交分析请求，正在建立权限上下文…' }];
  if (state.view !== 'workspace') state.view = 'workspace';
  if (options.setFormPrompt !== false && !isFollowUp) state.queryForm.prompt = prompt;
  renderShell({ keepScroll: true });

  try {
    const res = await api('POST', '/api/agent/query', body);
    if (token !== runTokenSeq) return;
    state.currentRun = {
      ...res,
      llmAnswer: res.llmAnswer || (res.engine === 'llm' ? String(res.markdown || '').split('\n\n---\n\n')[0] : null),
    };
    state.traceSource = null;
    state.resultView = 'structured';
    state.running = false;
    state.queryForm.skill = state.queryForm.skill || 'auto';
    if (res.llmFallback) toast('在线模型暂时不可用，已自动切换本地智能分析引擎完成本次分析', 'info', 4200);
    else if (res.reusedEvidence) toast('格式/筛选追问：已复用上一轮授权证据重新生成，未重新拉取消息', 'success');
    renderShell({ keepScroll: false });
    refreshRunsAndStats().then(() => { if (state.view === 'workspace') refreshRailBadges(); }).catch(() => {});
  } catch (err) {
    if (token !== runTokenSeq) return;
    state.running = false;
    renderShell({ keepScroll: true });
    toast(err.message || '分析失败，请稍后重试', 'error', 4500);
  }
}

async function loadRunById(runId) {
  try {
    const res = await api('GET', `/api/agent/runs/${encodeURIComponent(runId)}`);
    const r = res.run || res;
    state.view = 'workspace';
    state.currentRun = {
      ...r,
      llmAnswer: r.engine === 'llm' ? String(r.markdown || '').split('\n\n---\n\n')[0] : null,
    };
    state.resultView = 'structured';
    state.traceSource = null;
    renderShell();
    $('#wsCenterScroll')?.scrollTo({ top: 0 });
  } catch (err) {
    toast(err.status === 404 ? '该分析记录不存在，或仅发起人本人可查看' : err.message, 'error');
  }
}

/* ───────────────────── 溯源、引用、Trace 弹窗 ───────────────────── */

async function openCitation(mid, { pushModal = true } = {}) {
  if (!mid) return;
  if (pushModal && state.modal && state.modal !== 'citation') {
    modalStack.push({ modal: state.modal, data: state.modalData, tab: state.modalTab });
  } else if (!pushModal) {
    modalStack = [];
  }
  openModal('citation', null);
  try {
    const ctx = await api('GET', `/api/messages/${encodeURIComponent(mid)}/context`);
    if (state.modal === 'citation') {
      state.modalData = ctx;
      renderModalRoot();
    }
  } catch (err) {
    toast(err.status === 404 ? '该消息不存在，或不在你的会话成员与入退群时间窗权限范围内' : err.message, 'error', 4200);
    closeModal();
  }
}

async function openTraceRun(runId, { pushModal = true } = {}) {
  if (!runId) return;
  try {
    const res = await api('GET', `/api/agent/runs/${encodeURIComponent(runId)}`);
    const r = res.run || res;
    if (pushModal && state.modal && state.modal !== 'trace') {
      modalStack.push({ modal: state.modal, data: state.modalData, tab: state.modalTab });
    }
    openModal('trace', { runId: r.runId, trace: r.trace, citations: r.citations, permission: r.permission }, 'trace');
  } catch (err) {
    toast(err.status === 404 ? '该分析过程不存在，或仅发起人本人可查看' : err.message, 'error', 3800);
  }
}

async function gotoChatMessage(convId, mid) {
  modalStack = [];
  state.modal = null;
  state.modalData = null;
  renderModalRoot();
  await openConversation(convId, { around: mid });
}

/* ───────────────────────────── 快捷指令 ─────────────────────────── */

function findShortcut(id) {
  return state.shortcuts.find((s) => Number(s.id) === Number(id)) || null;
}

async function saveShortcutFromModal() {
  const name = $('#scName')?.value?.trim() || '';
  const prompt = $('#scPrompt')?.value?.trim() || '';
  const skillHint = $('#scSkillHint')?.value || '';
  const errorBox = $('#shortcutError');
  const showErr = (msg) => {
    if (errorBox) errorBox.innerHTML = `<div class="error-banner">${icon('alert', 'icon icon-sm')} ${esc(msg)}</div>`;
  };
  if (!name) { showErr('请填写指令名称'); return; }
  if (!prompt) { showErr('请填写指令正文'); return; }
  try {
    const id = state.modalData?.id;
    const res = id
      ? await api('PUT', `/api/shortcuts/${Number(id)}`, { name, prompt, skillHint })
      : await api('POST', '/api/shortcuts', { name, prompt, skillHint });
    if (res.shortcuts) state.shortcuts = res.shortcuts;
    state.modal = null;
    state.modalData = null;
    modalStack = [];
    renderModalRoot();
    renderShell({ keepScroll: true });
    toast(id ? '快捷指令已更新' : '快捷指令已保存', 'success');
  } catch (err) {
    showErr(err.message);
    if (state.modalData) state.modalData = { ...state.modalData, name, prompt, skillHint, error: err.message };
  }
}

/* ─────────────────────── 全局事件委托分发 ─────────────────────── */

async function handleAction(action, el, ev) {
  switch (action) {
    /* Auth */
    case 'auth-tab':
      state.authTab = el.dataset.val || 'demo';
      state.loginError = '';
      renderAuth();
      break;
    case 'login-role-filter':
      state.loginRoleFilter = el.dataset.val || '全部';
      renderAuth();
      break;
    case 'demo-login': {
      const username = el.dataset.username;
      state.loggingIn = true;
      state.loginError = '';
      try {
        const res = await api('POST', '/api/auth/demo', { username });
        await enterApp(res);
        toast(`欢迎，${res.user.displayName}（${res.user.role}）`, 'success');
      } catch (err) {
        state.loggingIn = false;
        state.loginError = err.message;
        renderAuth();
        toast(err.message, 'error', 4200);
      }
      break;
    }
    case 'password-login-submit': {
      const username = $('#loginUsername')?.value?.trim() || '';
      const password = $('#loginPassword')?.value || '';
      if (!username || !password) { state.loginError = '请输入账号和密码'; renderAuth(); return; }
      state.loggingIn = true;
      state.loginError = '';
      try {
        const res = await api('POST', '/api/auth/login', { username, password });
        await enterApp(res);
        toast(`欢迎，${res.user.displayName}（${res.user.role}）`, 'success');
      } catch (err) {
        state.loggingIn = false;
        state.loginError = err.message;
        renderAuth();
        toast(err.message, 'error', 4200);
      }
      break;
    }
    case 'logout':
      bumpSessionEpoch();
      handleSessionEnd(false);
      api('POST', '/api/auth/logout').catch(() => {});
      toast('已退出登录');
      break;
    case 'open-register':
      openModal('register', {});
      break;
    case 'register-submit': {
      const body = {
        username: $('#regUsername')?.value?.trim() || '',
        displayName: $('#regName')?.value?.trim() || '',
        password: $('#regPassword')?.value || '',
      };
      try {
        const res = await api('POST', '/api/auth/register', body);
        modalStack = [];
        state.modal = null;
        await enterApp(res);
        toast('注册成功！你当前为外部协作一线员工，可点击右上角「我的检索权限」查看可见范围。', 'success', 5000);
      } catch (err) {
        state.modalData = { ...body, error: err.message };
        renderModalRoot();
      }
      break;
    }

    /* 导航与弹窗 */
    case 'switch-view': {
      const v = el.dataset.view || 'workspace';
      state.view = v;
      if (v === 'notes') refreshReports().then(() => { if (state.view === 'notes') renderShell(); }).catch(() => {});
      if (v === 'workspace') refreshRunsAndStats().then(() => { if (state.view === 'workspace') renderShell({ keepScroll: true }); }).catch(() => {});
      renderShell();
      break;
    }
    case 'close-modal': closeModal(); break;
    case 'backdrop-close':
      if (ev.target === el || ev.target.classList.contains('modal-backdrop')) {
        modalStack = [];
        state.modal = null;
        state.modalData = null;
        renderModalRoot();
      }
      break;
    case 'open-permissions':
      openModal('permissions');
      break;
    case 'open-citation':
      ev.stopPropagation();
      await openCitation(el.dataset.mid, { pushModal: true });
      break;
    case 'goto-chat-msg':
      await gotoChatMessage(el.dataset.conv, el.dataset.mid);
      break;
    case 'open-run-trace':
      await openTraceRun(el.dataset.run, { pushModal: true });
      break;
    case 'open-report-trace':
      await openTraceRun(el.dataset.run, { pushModal: true });
      break;
    case 'modal-trace-tab':
      state.modalTab = el.dataset.tab || 'trace';
      renderModalRoot();
      break;

    /* 工作台 */
    case 'select-skill-card': {
      const sid = el.dataset.skill;
      state.queryForm.skill = state.queryForm.skill === sid ? 'auto' : sid;
      if (state.queryForm.skill !== 'auto') {
        const p = defaultPromptForSkill(state.queryForm.skill);
        state.queryForm.prompt = p;
      }
      renderShell({ keepScroll: true });
      break;
    }
    case 'reset-auto-skill':
      state.queryForm.skill = 'auto';
      renderShell({ keepScroll: true });
      break;
    case 'q-conv-groups':
      state.queryForm.conversationIds = (state.permScope?.groupIds || []).slice();
      renderShell({ keepScroll: true });
      break;
    case 'q-conv-clear':
      state.queryForm.conversationIds = [];
      renderShell({ keepScroll: true });
      break;
    case 'q-range':
      state.queryForm.rangePreset = el.dataset.val || 'default';
      renderShell({ keepScroll: true });
      break;
    case 'run-query':
      await runQuery({ prompt: $('#qPrompt')?.value?.trim() || state.queryForm.prompt });
      break;
    case 'fill-example': {
      const text = el.dataset.text || '';
      state.queryForm.prompt = text;
      state.queryForm.skill = 'auto';
      renderShell({ keepScroll: true });
      const qp = $('#qPrompt');
      if (qp) { qp.focus(); qp.setSelectionRange(qp.value.length, qp.value.length); }
      toast('推荐问法已填入输入框，可直接点击「开始智能分析」', 'success', 2200);
      break;
    }
    case 'run-example':
      state.queryForm.skill = 'auto';
      state.queryForm.rangePreset = 'default';
      state.queryForm.conversationIds = [];
      await runQuery({ prompt: el.dataset.text || '', skill: 'auto', skipRange: true });
      break;
    case 'demo-run': {
      const skill = el.dataset.skill || 'auto';
      state.queryForm.skill = skill;
      state.queryForm.rangePreset = 'default';
      state.queryForm.conversationIds = [];
      await runQuery({ prompt: el.dataset.prompt || '', skill, skipRange: true });
      break;
    }
    case 'result-view':
      state.resultView = el.dataset.view || 'structured';
      renderShell({ keepScroll: true });
      break;
    case 'toggle-trace-drawer':
      state.showTraceDrawer = !state.showTraceDrawer;
      state.traceSource = null;
      renderShell({ keepScroll: true });
      break;
    case 'trace-tab':
      state.traceDrawerTab = el.dataset.tab || 'trace';
      renderShell({ keepScroll: true });
      break;
    case 'open-current-trace-cites':
      if (state.currentRun) openModal('trace', state.currentRun, 'citations');
      break;
    case 'copy-result':
      if (state.currentRun?.markdown) {
        try {
          await navigator.clipboard.writeText(state.currentRun.markdown);
          toast('Markdown 正文已复制到剪贴板', 'success');
        } catch { toast('浏览器未授权剪贴板，可切换到 Markdown 视图手动复制', 'error'); }
      }
      break;
    case 'quick-followup':
      await runQuery({ prompt: el.dataset.text || '', followUp: true });
      break;
    case 'send-followup':
      await runQuery({ prompt: $('#followUpInput')?.value || '', followUp: true });
      break;
    case 'load-run':
      await loadRunById(el.dataset.runId);
      break;
    case 'shortcut-fill': {
      const s = findShortcut(el.dataset.id);
      if (!s) break;
      state.queryForm.prompt = s.prompt;
      if (s.skillHint) state.queryForm.skill = s.skillHint;
      const qp = $('#qPrompt');
      if (qp) {
        qp.value = s.prompt;
        qp.focus();
      }
      if (s.skillHint) renderShell({ keepScroll: true });
      toast(`已带入快捷指令「${s.name}」，可修改后点击开始智能分析`, 'success', 2400);
      break;
    }
    case 'shortcut-run': {
      const s = findShortcut(el.dataset.id);
      if (!s) break;
      await runQuery({ prompt: s.prompt, skill: s.skillHint || 'auto' });
      break;
    }
    case 'shortcut-new':
      openModal('shortcut', { name: '', prompt: '', skillHint: '' });
      break;
    case 'shortcut-edit': {
      const s = findShortcut(el.dataset.id);
      if (s) openModal('shortcut', { id: s.id, name: s.name, prompt: s.prompt, skillHint: s.skillHint });
      break;
    }
    case 'shortcut-save':
      await saveShortcutFromModal();
      break;
    case 'shortcut-del': {
      const s = findShortcut(el.dataset.id);
      if (s) openModal('confirmDeleteShortcut', s);
      break;
    }
    case 'confirm-delete-shortcut-submit':
      try {
        const res = await api('DELETE', `/api/shortcuts/${Number(el.dataset.id)}`);
        if (res.shortcuts) state.shortcuts = res.shortcuts;
        state.modal = null;
        state.modalData = null;
        modalStack = [];
        renderModalRoot();
        renderShell({ keepScroll: true });
        toast('快捷指令已删除', 'success');
      } catch (err) { toast(err.message, 'error'); }
      break;

    /* 聊天 */
    case 'select-conv':
      await openConversation(el.dataset.id);
      break;
    case 'chat-back':
      state.activeConvId = null;
      renderShell();
      break;
    case 'chat-filter':
      state.chatFilter = el.dataset.val || 'all';
      renderShell();
      break;
    case 'load-older':
      await loadOlderMessages();
      break;
    case 'load-newer':
      await loadNewerMessages();
      break;
    case 'send-chat':
      await sendChatMessage();
      break;
    case 'toggle-draft': {
      const mid = el.dataset.mid;
      if (state.expandedDrafts.has(mid)) state.expandedDrafts.delete(mid);
      else state.expandedDrafts.add(mid);
      const conv = convById(state.activeConvId);
      if (conv) refreshMessageListDom({});
      break;
    }
    case 'reply-to-msg': {
      const mid = el.dataset.mid;
      state.replyToMessageId = mid;
      syncReplyBar();
      $('#chatComposerInput')?.focus();
      break;
    }
    case 'cancel-reply':
      state.replyToMessageId = null;
      syncReplyBar();
      break;
    case 'bot-quick': {
      const text = el.dataset.text || '';
      const input = $('#chatComposerInput');
      if (input) { input.value = text; state.chatInput = text; input.focus(); }
      await sendChatMessage();
      break;
    }
    case 'insert-mention':
    case 'insert-mention-me': {
      const input = $('#chatComposerInput');
      if (!input) break;
      const token = action === 'insert-mention-me' ? `@${state.me.displayName} ` : `@${el.dataset.name || '云网智能助手'} `;
      const start = input.selectionStart ?? input.value.length;
      const next = input.value.slice(0, start) + token + input.value.slice(start);
      input.value = next;
      state.chatInput = next;
      input.focus();
      input.setSelectionRange(start + token.length, start + token.length);
      break;
    }
    case 'open-bot-chat': {
      try {
        modalStack = [];
        state.modal = null;
        renderModalRoot();
        const bot = state.users.find((u) => u.isBot);
        if (bot) {
          const res = await api('POST', '/api/conversations/direct', { userId: bot.id });
          await refreshConversations();
          await openConversation(res.conversation.id);
        } else {
          const c = state.conversations.find((x) => x.isBot);
          if (c) await openConversation(c.id);
        }
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'contact-chat': {
      const userId = el.dataset.id;
      if (!userId || userId === state.me?.id) break;
      try {
        const res = await api('POST', '/api/conversations/direct', { userId });
        modalStack = [];
        state.modal = null;
        renderModalRoot();
        await refreshConversations();
        await openConversation(res.conversation.id);
      } catch (err) { toast(err.message, 'error', 3600); }
      break;
    }
    case 'open-new-direct':
      openModal('newDirect');
      break;
    case 'open-new-group':
      openModal('newGroup');
      break;
    case 'create-group-submit': {
      const name = $('#newGroupName')?.value?.trim() || '';
      const memberIds = [...document.querySelectorAll('input[name="newGroupMember"]:checked')].map((i) => i.value);
      if (!name) { toast('请填写群名称', 'error'); return; }
      if (!memberIds.length) { toast('请至少选择一位群成员', 'error'); return; }
      try {
        const res = await api('POST', '/api/conversations/group', { name, memberIds });
        modalStack = [];
        state.modal = null;
        renderModalRoot();
        await refreshConversations();
        await openConversation(res.conversation.id);
        toast(`群聊「${name}」已创建`, 'success');
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'open-group-info': {
      const conv = convById(el.dataset.id);
      if (conv) openModal('groupInfo', conv);
      break;
    }
    case 'add-group-member': {
      const uidVal = $('#addMemberSelect')?.value;
      if (!uidVal) { toast('请选择要添加的成员', 'error'); return; }
      try {
        const res = await api('POST', `/api/conversations/${encodeURIComponent(el.dataset.id)}/members`, { userId: uidVal });
        await refreshConversations();
        const conv = convById(el.dataset.id) || res.conversation;
        state.modalData = conv;
        renderModalRoot();
        toast('成员已添加（其入群前的历史消息对该成员不可见）', 'success');
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'analyze-current-conv': {
      const conv = convById(el.dataset.id);
      if (!conv) break;
      state.queryForm.conversationIds = [String(conv.id)];
      state.queryForm.skill = conv.type === 'group' ? 'group_summary' : 'free_qa';
      state.queryForm.rangePreset = '7d';
      const prompt = conv.isBot
        ? '帮我总结最近 7 天我在各业务群关注的关键进展与待办'
        : conv.type === 'group'
          ? `总结「${conv.title}」最近 7 天的关键讨论、结论和待办`
          : `分析我与${conv.title}最近 7 天单聊中的关键事项和待办`;
      state.queryForm.prompt = prompt;
      await runQuery({ prompt, skill: state.queryForm.skill, conversationIds: [String(conv.id)], rangePreset: '7d' });
      break;
    }
    case 'analyze-ex-group': {
      const conv = convById(el.dataset.id);
      if (!conv) break;
      state.queryForm.conversationIds = [String(conv.id)];
      state.queryForm.skill = 'group_summary';
      state.queryForm.rangePreset = 'custom';
      const sd = new Date((conv.joinedAt ?? 0) + 8 * 3600e3).toISOString().slice(0, 10);
      const ed = new Date((conv.leftAt ?? conv.joinedAt ?? 0) + 8 * 3600e3).toISOString().slice(0, 10);
      state.queryForm.startDate = sd;
      state.queryForm.endDate = ed;
      const prompt = `总结我在「${conv.title}」退群前（在群期间）的关键工作记录`;
      state.queryForm.prompt = prompt;
      await runQuery({ prompt, skill: 'group_summary', conversationIds: [String(conv.id)], startTime: conv.joinedAt, endTime: conv.leftAt || Date.now() });
      break;
    }
    case 'run-code': {
      ev.stopPropagation();
      state.view = 'workspace';
      state.queryForm.skill = 'event_progress';
      state.queryForm.conversationIds = [];
      state.queryForm.rangePreset = 'default';
      await runQuery({ prompt: `分析 ${el.dataset.code} 的最新进展、时间线与根因`, skill: 'event_progress', skipRange: true });
      break;
    }

    /* 报告与通讯录 */
    case 'refresh-reports':
      try { await refreshReports(); renderShell({ keepScroll: true }); toast('报告列表已刷新', 'success'); }
      catch (err) { toast(err.message, 'error'); }
      break;
    case 'notes-filter':
      state.notesFilter = el.dataset.val || 'all';
      renderShell({ keepScroll: true });
      break;
    case 'open-report': {
      const id = Number(el.dataset.id);
      const local = state.reports.find((r) => Number(r.id) === id);
      openModal('report', local || null);
      try {
        const res = await api('GET', `/api/summaries/${id}`);
        if (state.modal === 'report') {
          state.modalData = res.summary || res.report || local;
          renderModalRoot();
        }
      } catch (err) {
        if (!local) { toast(err.message, 'error'); closeModal(); }
      }
      break;
    }
    case 'delete-report': {
      const id = Number(el.dataset.id);
      const r = state.reports.find((x) => Number(x.id) === id);
      openModal('confirmDeleteReport', { id, title: r?.title || `报告 #${id}` });
      break;
    }
    case 'confirm-delete-report-submit':
      try {
        await api('DELETE', `/api/summaries/${Number(el.dataset.id)}`);
        modalStack = [];
        state.modal = null;
        state.modalData = null;
        renderModalRoot();
        await refreshReports();
        if (state.currentRun?.reportId && Number(state.currentRun.reportId) === Number(el.dataset.id)) {
          state.currentRun = { ...state.currentRun, reportId: null };
        }
        renderShell({ keepScroll: true });
        toast('报告已删除', 'success');
      } catch (err) { toast(err.message, 'error'); }
      break;
    case 'contacts-dept':
      state.contactsDept = el.dataset.val || 'all';
      renderShell({ keepScroll: true });
      break;
    case 'analyze-person': {
      const name = el.dataset.name || '';
      state.view = 'workspace';
      state.queryForm.skill = 'personal_work';
      state.queryForm.conversationIds = [];
      state.queryForm.rangePreset = 'default';
      await runQuery({ prompt: `分析${name}最近 7 天的工作内容、重点产出与待办`, skill: 'personal_work', skipRange: true });
      break;
    }

    default:
      break;
  }
}

/* ─────────────────────────── 输入事件委托 ───────────────────────── */

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  if (el.tagName === 'A') return;
  if (el.disabled) return;
  const action = el.dataset.action;
  ev.preventDefault();
  handleAction(action, el, ev).catch((err) => {
    console.error('[action error]', action, err);
    toast(err?.message || '操作未完成', 'error');
  });
});

document.addEventListener('change', (ev) => {
  const el = ev.target;
  const changeType = el.dataset?.change;
  if (changeType === 'q-skill') {
    state.queryForm.skill = el.value || 'auto';
    if (state.queryForm.skill !== 'auto' && !$('#qPrompt')?.value?.trim()) {
      state.queryForm.prompt = defaultPromptForSkill(state.queryForm.skill);
    }
    renderShell({ keepScroll: true });
    return;
  }
  if (changeType === 'q-date') {
    if (el.dataset.kind === 'start') state.queryForm.startDate = el.value;
    else state.queryForm.endDate = el.value;
    return;
  }
  if (el.matches?.('input[name="qConv"]')) {
    const val = String(el.value);
    const set = new Set(state.queryForm.conversationIds.map(String));
    if (el.checked) set.add(val);
    else set.delete(val);
    state.queryForm.conversationIds = [...set];
    const label = el.closest('.field')?.querySelector('.field + div span, .row span.small.muted');
    if (label) label.textContent = state.queryForm.conversationIds.length ? `已选 ${state.queryForm.conversationIds.length} 个会话` : '未指定则默认检索全部授权会话';
  }
});

document.addEventListener('input', (ev) => {
  const el = ev.target;
  const kind = el.dataset?.input;
  if (kind === 'chat-search') {
    state.chatSearch = el.value;
    refreshConvListDom();
    return;
  }
  if (kind === 'notes-search') {
    state.notesSearch = el.value;
    const box = $('#reportCardsContainer');
    if (box) box.innerHTML = reportCardsHtml();
    return;
  }
  if (kind === 'contacts-search') {
    state.contactsSearch = el.value;
    const pos = el.selectionStart;
    renderShell({ keepScroll: true });
    const next = $('[data-input="contacts-search"]');
    if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch { /* ignore */ } }
    return;
  }
  if (el.id === 'qPrompt') state.queryForm.prompt = el.value;
  if (el.id === 'chatComposerInput') state.chatInput = el.value;
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && state.modal) {
    modalStack = [];
    state.modal = null;
    state.modalData = null;
    renderModalRoot();
    return;
  }
  if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
    if (ev.target?.id === 'chatComposerInput') {
      ev.preventDefault();
      sendChatMessage();
    } else if (ev.target?.id === 'loginPassword') {
      ev.preventDefault();
      $('[data-action="password-login-submit"]')?.click();
    } else if (ev.target?.id === 'followUpInput') {
      ev.preventDefault();
      $('[data-action="send-followup"]')?.click();
    }
  }
});

function handleSessionEnd(notify = true) {
  bumpSessionEpoch();
  runTokenSeq += 1;
  if (es) { try { es.close(); } catch { /* ignore */ } es = null; }
  state.me = null;
  state.modal = null;
  state.modalData = null;
  state.authTab = 'demo';
  state.loginError = '';
  modalStack = [];
  state.currentRun = null;
  state.running = false;
  renderModalRoot();
  renderAuth();
  if (notify) toast('登录状态已失效，请重新登录', 'error');
}

window.addEventListener('auth-expired', () => {
  if (state.me) handleSessionEnd(true);
});

init();
