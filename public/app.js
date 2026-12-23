/* ============================================================
   微聊 WeTalk · 前端单页应用（零依赖，原生 ES Modules）
   ============================================================ */

/* ───────────────────────────── 基础工具 ───────────────────────────── */

const $ = (selector, root = document) => root.querySelector(selector);
const pad = (n) => String(n).padStart(2, '0');
const DAY_MS = 24 * 60 * 60 * 1000;

const icon = (name, cls = '') =>
  `<svg class="icon ${cls}" aria-hidden="true" focusable="false"><use href="#i-${name}"></use></svg>`;

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);

function uid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dayDiff(ts) {
  return Math.round((startOfDay(Date.now()) - startOfDay(ts)) / DAY_MS);
}

function formatSidebarTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const diff = dayDiff(ts);
  if (diff <= 0) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (diff === 1) return '昨天';
  if (diff < 7) return `星期${'日一二三四五六'[d.getDay()]}`;
  if (d.getFullYear() === new Date().getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

function formatMessageSep(ts) {
  const d = new Date(ts);
  const diff = dayDiff(ts);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (diff <= 0) return hm;
  if (diff === 1) return `昨天 ${hm}`;
  if (d.getFullYear() === new Date().getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

function formatFullTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatShortDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function formatNoteTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const diff = dayDiff(ts);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (diff <= 0) return `今天 ${hm}`;
  if (diff === 1) return `昨天 ${hm}`;
  if (d.getFullYear() === new Date().getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function initialOf(name) {
  const s = String(name ?? '').trim();
  if (!s) return '?';
  if (/^[\u4e00-\u9fff]/.test(s)) return s.slice(0, 1);
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length > 1) return parts.slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return s.slice(0, 2).toUpperCase();
}

function compareMessages(a, b) {
  return (a.createdAt - b.createdAt) || ((Number(a.id) || 0) - (Number(b.id) || 0));
}

/* ───────────────────────────── 应用状态 ───────────────────────────── */

function freshSummaryDraft() {
  return { conversationId: null, scope: '50', step: 'config', summary: null, error: '', origin: 'chat', confirmDelete: false };
}

const state = {
  booted: false,
  me: null,
  demoAccounts: [],
  demoPassword: '123456',
  mode: 'local',
  llmEnabled: false,
  model: null,

  authTab: 'demo',
  authBusy: null,

  view: 'chat', // chat | contacts | notes
  loadingConversations: false,
  conversations: [],
  activeConversationId: null,
  messages: [],
  messagesHasMore: false,
  messagesLoading: false,
  loadingOlder: false,
  messageRequestSeq: 0,
  unreadNew: 0,
  typing: new Set(),
  sendingConvId: null,
  drafts: {},

  users: [],
  onlineUsers: new Set(),
  summaries: [],
  searchQuery: '',
  userMenuOpen: false,

  modal: null, // { type: 'create-group' | 'group-info' | 'summary', ... }
  groupDraft: { name: '', selected: new Set() },
  groupError: '',
  groupBusy: false,
  summaryDraft: freshSummaryDraft(),

  sse: null,
  sseHadError: false,
};

/* ───────────────────────────── API 封装 ───────────────────────────── */

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, '网络连接失败，请确认服务正在运行');
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message = data?.error || `请求失败（${res.status}）`;
    if (res.status === 401 && state.me && !path.startsWith('/api/auth/login') && !path.startsWith('/api/auth/demo')) {
      handleSessionExpired();
    }
    throw new ApiError(res.status, message);
  }
  return data;
}

/* ───────────────────────────── 轻提示 ───────────────────────────── */

function showToast(message, type = 'info') {
  const root = $('#toastRoot');
  if (!root) return;
  while (root.children.length >= 3) root.firstElementChild?.remove();
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const ic = type === 'success' ? 'check-circle' : type === 'error' ? 'alert' : 'info';
  el.innerHTML = `${icon(ic, 'icon-sm')}<span>${esc(message)}</span>`;
  root.appendChild(el);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 230);
  }, 2800);
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ───────────────────────────── 头像 ───────────────────────────── */

function personAvatar(person, size = 'md') {
  const p = person || {};
  if (p.isBot) {
    return `<span class="avatar avatar-${size} avatar-bot" title="AI 助手">${icon('robot')}</span>`;
  }
  return `<span class="avatar avatar-${size}" style="background-color:${esc(p.avatarColor || '#8a9a92')}" title="${esc(p.displayName || '')}">${esc(initialOf(p.displayName || '?'))}</span>`;
}

function groupAvatar(conv, size = 'md') {
  const members = Array.isArray(conv?.members) ? conv.members : [];
  const count = Math.min(4, members.length);
  const layout = count <= 1 ? 'one' : count === 2 ? 'two' : '';
  const totalCells = count === 0 ? 1 : count >= 3 ? 4 : count;
  let cells = '';
  for (let i = 0; i < totalCells; i += 1) {
    const m = members[i];
    if (!m) {
      cells += '<span class="g-cell empty"></span>';
    } else if (m.isBot) {
      cells += `<span class="g-cell bot">${icon('robot', 'icon-xs')}</span>`;
    } else {
      cells += `<span class="g-cell" style="background-color:${esc(m.avatarColor || '#8a9a92')}">${esc(initialOf(m.displayName))}</span>`;
    }
  }
  return `<span class="avatar avatar-${size} avatar-group ${layout}" title="${esc(conv?.title || '群聊')}">${cells}</span>`;
}

function convAvatar(conv, size = 'md') {
  if (!conv) return personAvatar({ displayName: '?', avatarColor: '#8a9a92' }, size);
  if (conv.type === 'group') return groupAvatar(conv, size);
  const peer = (conv.members || []).find((m) => m.id !== state.me?.id) || (conv.members || [])[0];
  if (!peer) return personAvatar({ displayName: conv.title || '会话', avatarColor: '#8a9a92', isBot: conv.isBot }, size);
  return personAvatar(peer, size);
}

function engineBadgeHTML(engine, long = false) {
  const isLlm = engine === 'llm';
  return `<span class="engine-badge ${isLlm ? 'llm' : 'local'}">${icon('sparkles', 'icon-xs')}${isLlm ? (long ? '在线模型整理' : '在线模型') : (long ? '本地模式整理' : '本地模式')}</span>`;
}

/* ───────────────────────────── 文本渲染 ───────────────────────────── */

function plainPreview(text, max = 90) {
  const s = String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[\s?\]/g, '')
    .replace(/[#>*`_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function inlineMd(text) {
  let s = esc(text);
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w])_([^_\n]+)_(?=$|[^\w])/g, '$1<em>$2</em>');
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)] ?? '');
  return s;
}

/** 轻量 Markdown 渲染：标题、列表、任务列表、引用、加粗、行内代码、分隔线 */
function renderRichText(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let para = [];
  let list = null;
  let quote = [];

  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${para.map(inlineMd).join('<br>')}</p>`);
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      const items = list
        .map((it) => (it.task ? `<li class="task"><span>${inlineMd(it.text)}</span></li>` : `<li>${inlineMd(it.text)}</li>`))
        .join('');
      out.push(`<ul>${items}</ul>`);
      list = null;
    }
  };
  const flushQuote = () => {
    if (quote.length) {
      out.push(`<blockquote>${quote.map((q) => `<p>${inlineMd(q)}</p>`).join('')}</blockquote>`);
      quote = [];
    }
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    if (!line.trim()) {
      flushAll();
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      flushAll();
      const level = heading[1].length;
      out.push(`<h${level}>${inlineMd(heading[2])}</h${level}>`);
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)) {
      flushAll();
      out.push('<hr>');
      continue;
    }
    const q = line.match(/^\s*>\s?(.*)$/);
    if (q) {
      flushPara();
      flushList();
      quote.push(q[1]);
      continue;
    }
    flushQuote();
    const task = line.match(/^\s*[-*•]\s+\[( |x|X)\]\s+(.*)$/);
    if (task) {
      flushPara();
      if (!list) list = [];
      list.push({ task: true, text: task[2] });
      continue;
    }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    if (bullet) {
      flushPara();
      if (!list) list = [];
      list.push({ task: false, text: bullet[1] });
      continue;
    }
    const ordered = line.match(/^\s*\d+[.)、]\s+(.*)$/);
    if (ordered) {
      flushPara();
      if (!list) list = [];
      list.push({ task: false, text: ordered[1] });
      continue;
    }
    flushList();
    para.push(line);
  }
  flushAll();
  return out.join('');
}

/* ───────────────────────────── 会话辅助 ───────────────────────────── */

function sortedConversations() {
  const pinned = state.conversations.filter((c) => c.isBot).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const rest = state.conversations.filter((c) => !c.isBot).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return [...pinned, ...rest];
}

function getActiveConv() {
  return state.conversations.find((c) => c.id === state.activeConversationId) || null;
}

function getConv(convId) {
  return state.conversations.find((c) => c.id === convId) || null;
}

function unreadTotal() {
  return state.conversations.reduce((sum, c) => sum + (c.unread || 0), 0);
}

function badgeText(n) {
  return n > 99 ? '99+' : String(n);
}

function upsertConversation(conv) {
  const idx = state.conversations.findIndex((c) => c.id === conv.id);
  if (idx >= 0) state.conversations[idx] = { ...state.conversations[idx], ...conv };
  else state.conversations.push(conv);
}

function chatSubtitleHTML(conv) {
  if (conv.isBot) {
    return `<span class="mode-dot ${state.llmEnabled ? 'llm' : ''}" style="width:6px;height:6px;box-shadow:none"></span>${
      state.llmEnabled ? `在线模型${state.model ? ` · ${esc(state.model)}` : ''}` : '本地模式'
    } · 随时在线`;
  }
  if (conv.type === 'group') {
    const hasBot = (conv.members || []).some((m) => m.isBot);
    return `${icon('users', 'icon-xs')} 群聊 · ${conv.memberCount} 人${hasBot ? ' · 已接入 AI 助手' : ''}`;
  }
  const peer = (conv.members || []).find((m) => m.id !== state.me?.id);
  if (!peer) return '私聊';
  const online = state.onlineUsers.has(peer.id);
  return `<span class="sub-dot ${online ? 'online' : ''}"></span>${online ? '在线' : '离线'} · @${esc(peer.username)}`;
}

function composerHint(conv) {
  if (conv.isBot) return 'Enter 发送 · Shift+Enter 换行 · 也可以直接让我整理聊天记录';
  const hasBot = conv.type === 'group' && (conv.members || []).some((m) => m.isBot);
  if (hasBot) return '输入 @AI助手 可召唤小微 · Enter 发送';
  return 'Enter 发送 · Shift+Enter 换行';
}

function composerPlaceholder(conv) {
  if (conv.isBot) return '和小微聊聊，或让我整理聊天记录…';
  const hasBot = conv.type === 'group' && (conv.members || []).some((m) => m.isBot);
  if (hasBot) return '输入消息，@AI助手 可召唤小微…';
  return '输入消息…';
}

function suggestSummaryTarget() {
  const others = state.conversations.filter((c) => !c.isBot);
  if (!others.length) return null;
  const groups = others.filter((c) => c.type === 'group').sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const pool = groups.length ? groups : others.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return pool[0].title;
}

function quickPromptsHTML(conv) {
  if (!conv.isBot) return '';
  const target = suggestSummaryTarget();
  const prompts = [
    { icon: 'sparkles', text: target ? `整理「${target}」的聊天记录` : '整理一下我们的聊天记录' },
    { icon: 'robot', text: '你能做什么？' },
    { icon: 'zap', text: '帮我算一下 (128 + 72) ÷ 4' },
  ];
  return `<div class="quick-prompts" aria-label="快捷指令">${prompts
    .map(
      (p) =>
        `<button class="quick-chip" type="button" data-action="quick-prompt" data-text="${esc(p.text)}">${icon(p.icon)}<span>${esc(p.text)}</span></button>`,
    )
    .join('')}</div>`;
}

/* ───────────────────────────── 登录页 ───────────────────────────── */

function authHTML() {
  const tab = state.authTab;
  const demoCards = state.demoAccounts
    .map(
      (acc) => `<button class="demo-card" type="button" data-action="demo-login" data-username="${esc(acc.username)}">
        ${personAvatar(acc, 'md')}
        <span class="demo-meta"><strong>${esc(acc.displayName)}</strong><span>${esc(acc.tagline || '微聊成员')}</span></span>
        <span class="demo-enter">进入 ${icon('chevron-right', 'icon-xs')}</span>
      </button>`,
    )
    .join('');

  let tabBody = '';
  if (tab === 'demo') {
    tabBody = `<div class="demo-list">${demoCards || '<div class="sidebar-empty"><p>正在读取演示账号…</p></div>'}</div>
      <p class="auth-note">${icon('info', 'icon-sm')}<span>任选一个演示账号一键进入。想体验互发消息？用无痕窗口再进入另一个账号即可（演示账号密码统一为 ${esc(state.demoPassword)}）。</span></p>`;
  } else if (tab === 'login') {
    tabBody = `<form class="auth-form" id="loginForm" novalidate>
      <div class="field"><label for="loginUsername">账号</label><input id="loginUsername" name="username" autocomplete="username" placeholder="例如 linzhixia" /></div>
      <div class="field"><label for="loginPassword">密码</label><input id="loginPassword" name="password" type="password" autocomplete="current-password" placeholder="请输入密码" /></div>
      <div id="authFormError"></div>
      <button class="btn btn-primary btn-lg btn-block" type="submit">登录</button>
      <p class="field-hint" style="text-align:center;margin:2px 0 0">演示账号的密码统一为 ${esc(state.demoPassword)}</p>
    </form>`;
  } else {
    tabBody = `<form class="auth-form" id="registerForm" novalidate>
      <div class="field"><label for="regDisplayName">昵称</label><input id="regDisplayName" name="displayName" maxlength="20" autocomplete="nickname" placeholder="大家怎么称呼你？" /></div>
      <div class="field"><label for="regUsername">账号</label><input id="regUsername" name="username" maxlength="20" autocomplete="username" placeholder="3–20 位字母、数字或下划线" /></div>
      <div class="field"><label for="regPassword">密码</label><input id="regPassword" name="password" type="password" maxlength="72" autocomplete="new-password" placeholder="至少 6 位" /></div>
      <div id="authFormError"></div>
      <button class="btn btn-primary btn-lg btn-block" type="submit">注册并进入微聊</button>
      <p class="field-hint" style="text-align:center;margin:2px 0 0">注册后会自带一位 AI 助手，并自动加入同事通讯录</p>
    </form>`;
  }

  return `<div class="auth-page">
    <section class="auth-art">
      <div class="auth-brand"><span class="brand-mark">${icon('chat')}</span>微聊 <small>WeTalk</small></div>
      <div class="auth-hero">
        <span class="eyebrow"><span class="dot"></span>轻量社交 · AI 原生</span>
        <h1>把聊天，<br />变成<em>可执行的纪要。</em></h1>
        <p>一个开箱即用的即时通讯原型：私聊、群聊、AI 助手，还能把散落的聊天记录整理成结论、待办和待确认问题。</p>
        <div class="feature-grid">
          <div class="feature-item"><span class="feature-icon">${icon('chat', 'icon-sm')}</span>实时私聊与群聊</div>
          <div class="feature-item"><span class="feature-icon">${icon('robot', 'icon-sm')}</span>群内 @AI 助手</div>
          <div class="feature-item"><span class="feature-icon">${icon('sparkles', 'icon-sm')}</span>一键整理聊天记录</div>
          <div class="feature-item"><span class="feature-icon">${icon('file', 'icon-sm')}</span>纪要归档与 Markdown 导出</div>
        </div>
      </div>
      <div class="auth-preview" aria-hidden="true">
        <div class="preview-chat">
          <span class="preview-avatar">林</span>
          <div class="preview-msg"><small>林知夏 · 产品研发小组</small><p>截止时间确认一下：周四晚上封版，周五上午 10 点内部演示。</p></div>
        </div>
        <div class="preview-card">
          <div class="preview-card-top">${icon('sparkles')} AI 纪要 <small>刚刚生成</small></div>
          <ul>
            <li>结论：群头像自动生成，整理范围用户可选</li>
            <li>待办：陈一鸣 · 周四 18:00 前发出演示版</li>
            <li>待确认：在线大模型接口默认接哪家</li>
          </ul>
        </div>
      </div>
      <div class="auth-art-footer"><span>Prototype v1.0</span><span>·</span><span>Node.js + SQLite</span><span>·</span><span>数据保存在本机</span></div>
    </section>
    <section class="auth-panel">
      <div class="auth-card">
        <div class="auth-card-head">
          <h2>开始体验</h2>
          <p>选择一个演示账号一键进入，或登录 / 注册一个新账号。</p>
        </div>
        <div class="auth-tabs" role="tablist" aria-label="登录方式">
          <button class="auth-tab ${tab === 'demo' ? 'active' : ''}" type="button" role="tab" aria-selected="${tab === 'demo'}" data-action="auth-tab" data-tab="demo">一键体验</button>
          <button class="auth-tab ${tab === 'login' ? 'active' : ''}" type="button" role="tab" aria-selected="${tab === 'login'}" data-action="auth-tab" data-tab="login">登录</button>
          <button class="auth-tab ${tab === 'register' ? 'active' : ''}" type="button" role="tab" aria-selected="${tab === 'register'}" data-action="auth-tab" data-tab="register">注册</button>
        </div>
        ${tabBody}
        <p class="auth-footnote">微聊 WeTalk · 即时通讯与 AI 纪要原型</p>
      </div>
    </section>
  </div>`;
}

function renderAuth() {
  disconnectSse();
  $('#modalRoot').innerHTML = '';
  $('#root').innerHTML = authHTML();
  state.authBusy = null;
}

function setAuthError(message) {
  const slot = $('#authFormError');
  if (!slot) return;
  slot.innerHTML = message ? `<div class="form-error">${icon('alert', 'icon-sm')}<span>${esc(message)}</span></div>` : '';
}

async function loadDemoAccounts() {
  try {
    const data = await api('/api/auth/demo-accounts');
    state.demoAccounts = data.accounts || [];
    state.demoPassword = data.demoPassword || '123456';
  } catch {
    /* keep previous */
  }
}

async function handleDemoLogin(username) {
  if (state.authBusy) return;
  state.authBusy = `demo:${username}`;
  document.querySelectorAll('.demo-card').forEach((card) => {
    card.disabled = true;
    if (card.dataset.username === username) {
      const label = card.querySelector('.demo-enter');
      if (label) label.textContent = '进入中…';
    }
  });
  try {
    const data = await api('/api/auth/demo', { method: 'POST', body: { username } });
    state.authBusy = null;
    await enterApp(data);
  } catch (error) {
    state.authBusy = null;
    showToast(error.message || '进入失败，请重试', 'error');
    if (state.me) return;
    renderAuth();
  }
}

async function handleLogin(form) {
  if (state.authBusy) return;
  const username = form.querySelector('#loginUsername')?.value.trim() || '';
  const password = form.querySelector('#loginPassword')?.value || '';
  if (!username || !password) {
    setAuthError('请填写账号和密码');
    return;
  }
  const btn = form.querySelector('button[type="submit"]');
  const original = btn.innerHTML;
  state.authBusy = 'login';
  btn.disabled = true;
  btn.textContent = '登录中…';
  setAuthError('');
  try {
    const data = await api('/api/auth/login', { method: 'POST', body: { username, password } });
    state.authBusy = null;
    await enterApp(data);
  } catch (error) {
    state.authBusy = null;
    if (btn.isConnected) {
      btn.disabled = false;
      btn.innerHTML = original;
    }
    setAuthError(error.message || '登录失败，请稍后再试');
  }
}

async function handleRegister(form) {
  if (state.authBusy) return;
  const displayName = form.querySelector('#regDisplayName')?.value.trim() || '';
  const username = form.querySelector('#regUsername')?.value.trim() || '';
  const password = form.querySelector('#regPassword')?.value || '';
  if (!displayName) return setAuthError('给自己起个昵称吧');
  if (displayName.length > 20) return setAuthError('昵称不能超过 20 个字符');
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return setAuthError('账号需为 3–20 位字母、数字或下划线');
  if (password.length < 6) return setAuthError('密码至少需要 6 位');
  const btn = form.querySelector('button[type="submit"]');
  const original = btn.innerHTML;
  state.authBusy = 'register';
  btn.disabled = true;
  btn.textContent = '正在创建账号…';
  setAuthError('');
  try {
    const data = await api('/api/auth/register', { method: 'POST', body: { username, displayName, password } });
    state.authBusy = null;
    await enterApp(data);
  } catch (error) {
    state.authBusy = null;
    if (btn.isConnected) {
      btn.disabled = false;
      btn.innerHTML = original;
    }
    setAuthError(error.message || '注册失败，请稍后再试');
  }
}

/* ───────────────────────────── 登录后初始化 ───────────────────────── */

function resetUserState() {
  state.view = 'chat';
  state.loadingConversations = false;
  state.conversations = [];
  state.activeConversationId = null;
  state.messages = [];
  state.messagesHasMore = false;
  state.messagesLoading = false;
  state.loadingOlder = false;
  state.messageRequestSeq += 1;
  state.unreadNew = 0;
  state.typing = new Set();
  state.sendingConvId = null;
  state.drafts = {};
  state.users = [];
  state.onlineUsers = new Set();
  state.summaries = [];
  state.searchQuery = '';
  state.userMenuOpen = false;
  state.modal = null;
  state.groupDraft = { name: '', selected: new Set() };
  state.groupError = '';
  state.groupBusy = false;
  state.summaryDraft = freshSummaryDraft();
  readTimers.forEach((t) => clearTimeout(t));
  readTimers.clear();
}

async function enterApp(payload) {
  state.me = payload.user;
  state.mode = payload.mode || 'local';
  state.llmEnabled = Boolean(payload.llmEnabled);
  state.model = payload.model || null;
  state.authBusy = null;
  state.authTab = 'demo';
  resetUserState();
  state.loadingConversations = true;
  renderShell();
  connectSse();
  await Promise.allSettled([refreshConversations(), loadUsers(), refreshSummaries()]);
  state.loadingConversations = false;
  renderSidebarList();
  const botConv = state.conversations.find((c) => c.isBot);
  if (botConv && window.innerWidth > 860) {
    await openConversation(botConv.id, { focus: false });
  } else {
    state.view = 'chat';
    updateShellClasses();
    renderRail();
    renderMain();
  }
}

function handleSessionExpired() {
  if (!state.me) return;
  disconnectSse();
  closeModal();
  state.me = null;
  state.authTab = 'demo';
  state.authBusy = null;
  state.userMenuOpen = false;
  renderAuth();
  showToast('登录已过期，请重新进入', 'error');
}

async function handleLogout() {
  disconnectSse();
  closeModal();
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    /* ignore */
  }
  state.me = null;
  state.authTab = 'demo';
  state.authBusy = null;
  state.userMenuOpen = false;
  resetUserState();
  if (!state.demoAccounts.length) await loadDemoAccounts();
  renderAuth();
  showToast('已退出登录', 'success');
}

/* ───────────────────────────── 应用外壳 ───────────────────────────── */

function shellHTML() {
  return `<div class="app-shell" id="appShell">
    <nav class="rail" id="railRoot" aria-label="主导航"></nav>
    <aside class="sidebar" aria-label="会话列表">
      <div class="sidebar-head">
        <div class="search-box">${icon('search')}<input id="convSearch" type="search" placeholder="搜索会话" autocomplete="off" aria-label="搜索会话" /></div>
        <button class="sidebar-add" type="button" data-action="open-create-group" title="发起群聊" aria-label="发起群聊">${icon('plus')}</button>
      </div>
      <div class="conv-list" id="convListRoot"></div>
      <div class="sidebar-foot" id="sidebarFootRoot"></div>
    </aside>
    <main class="main" id="mainRoot"></main>
  </div>`;
}

function renderShell() {
  $('#root').innerHTML = shellHTML();
  updateShellClasses();
  renderRail();
  renderSidebarFooter();
  renderSidebarList();
  renderMain();
}

function updateShellClasses() {
  const shell = $('#appShell');
  if (!shell) return;
  const chatOpen = state.view === 'chat' && Boolean(state.activeConversationId);
  shell.classList.toggle('mobile-chat', chatOpen);
  shell.classList.toggle('mobile-page', state.view === 'contacts' || state.view === 'notes');
}

function renderRail() {
  const root = $('#railRoot');
  if (!root || !state.me) return;
  const total = unreadTotal();
  const notesCount = state.summaries.length;
  const popover = state.userMenuOpen
    ? `<div class="user-popover" role="menu">
        <div class="popover-head">${personAvatar(state.me, 'md')}<div><strong>${esc(state.me.displayName)}</strong><span>@${esc(state.me.username)}</span></div></div>
        <div class="popover-mode"><span class="mode-dot ${state.llmEnabled ? 'llm' : ''}"></span><span>AI 助手：${state.llmEnabled ? `在线模型${state.model ? ` · ${esc(state.model)}` : ''}` : '本地模式'}</span></div>
        <p class="popover-note">${state.llmEnabled ? '聊天与纪要由在线大模型生成，调用失败时会自动回退到本地模式。' : '无需 API Key 即可使用。在服务端 .env 配置 LLM_API_KEY 后，会自动升级为在线模型。'}</p>
        <button class="popover-logout" type="button" role="menuitem" data-action="logout">${icon('logout', 'icon-sm')} 切换账号 / 退出登录</button>
      </div>`
    : '';
  root.innerHTML = `<button class="rail-logo" type="button" data-action="go-chats" title="微聊 WeTalk" aria-label="微聊首页">${icon('chat')}</button>
    <div class="rail-nav">
      <button class="rail-item ${state.view === 'chat' ? 'active' : ''}" type="button" data-action="go-chats" title="消息">
        ${icon('chat')}<span>消息</span>${total > 0 ? `<span class="rail-badge">${badgeText(total)}</span>` : ''}
      </button>
      <button class="rail-item ${state.view === 'contacts' ? 'active' : ''}" type="button" data-action="go-contacts" title="通讯录">
        ${icon('users')}<span>通讯录</span>
      </button>
      <button class="rail-item ${state.view === 'notes' ? 'active' : ''}" type="button" data-action="go-notes" title="AI 纪要">
        ${icon('sparkles')}<span>纪要</span>${notesCount > 0 ? `<span class="rail-badge notes">${badgeText(notesCount)}</span>` : ''}
      </button>
    </div>
    <div class="rail-bottom">
      <button class="rail-user" type="button" data-action="toggle-user-menu" title="我的账号" aria-haspopup="menu" aria-expanded="${state.userMenuOpen}">${personAvatar(state.me, 'md')}</button>
      ${popover}
    </div>`;
}

function renderSidebarFooter() {
  const root = $('#sidebarFootRoot');
  if (!root) return;
  root.innerHTML = `<span class="mode-dot ${state.llmEnabled ? 'llm' : ''}"></span><span>${
    state.llmEnabled ? `在线模型${state.model ? ` ${esc(state.model)}` : ''} · 数据保存在本机` : '本地模式 · 数据保存在本机 SQLite'
  }</span>`;
}

function previewTextFor(conv) {
  if (!conv.lastMessage) {
    return conv.isBot ? '和小微聊聊，或让我整理聊天记录…' : '还没有消息，发一句打个招呼吧';
  }
  const last = conv.lastMessage;
  let text = plainPreview(last.content, 100) || '（空消息）';
  if (conv.type === 'group') {
    text = last.senderId === state.me?.id ? `我: ${text}` : `${last.senderName}: ${text}`;
  }
  return text;
}

function convItemHTML(conv) {
  const active = state.view === 'chat' && state.activeConversationId === conv.id;
  const typing = state.typing.has(conv.id);
  const preview = typing ? 'AI 正在思考…' : previewTextFor(conv);
  const time = formatSidebarTime(conv.lastActivityAt);
  return `<button class="conv-item ${active ? 'active' : ''}" type="button" data-action="open-conversation" data-id="${conv.id}">
    ${convAvatar(conv, 'md')}
    <span class="conv-main">
      <span class="conv-top">
        <span class="conv-title">${conv.isBot ? icon('sparkles', 'pin-ai') : ''}<span class="conv-title-text">${esc(conv.title)}</span></span>
        <span class="conv-time">${esc(time)}</span>
      </span>
      <span class="conv-bottom">
        <span class="conv-preview ${typing ? 'typing' : ''}">${esc(preview)}</span>
        ${conv.unread > 0 ? `<span class="unread-badge">${badgeText(conv.unread)}</span>` : ''}
      </span>
    </span>
  </button>`;
}

function renderSidebarList() {
  const root = $('#convListRoot');
  if (!root || !state.me) return;

  if (state.loadingConversations && !state.conversations.length) {
    root.innerHTML = `<div class="sidebar-empty"><span class="empty-mini-icon">${icon('chat')}</span><strong>正在加载会话…</strong><p>马上就好</p></div>`;
    return;
  }

  const all = sortedConversations();
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = q
    ? all.filter((c) => {
        const hay = `${c.title} ${c.lastMessage?.content || ''} ${c.lastMessage?.senderName || ''}`.toLowerCase();
        return hay.includes(q);
      })
    : all;

  if (!all.length) {
    root.innerHTML = `<div class="sidebar-empty">
      <span class="empty-mini-icon">${icon('chat')}</span>
      <strong>还没有会话</strong>
      <p>去通讯录找同事聊聊，或者发起一个群聊，把 AI 助手也拉进来。</p>
      <button class="btn btn-soft btn-sm" type="button" data-action="go-contacts">${icon('users', 'icon-sm')} 去通讯录看看</button>
    </div>`;
    return;
  }
  if (!filtered.length) {
    root.innerHTML = `<div class="sidebar-empty">
      <span class="empty-mini-icon">${icon('search')}</span>
      <strong>没有找到相关会话</strong>
      <p>换个关键词试试，或者点击右上角的 + 发起一个新群聊。</p>
    </div>`;
    return;
  }

  const pinned = filtered.filter((c) => c.isBot);
  const rest = filtered.filter((c) => !c.isBot);
  let html = pinned.map(convItemHTML).join('');
  if (pinned.length && rest.length) html += '<div class="conv-divider"></div>';
  html += rest.map(convItemHTML).join('');
  root.innerHTML = html;
}

/* ───────────────────────────── 页面渲染 ───────────────────────────── */

function renderMain() {
  const root = $('#mainRoot');
  if (!root || !state.me) return;
  updateShellClasses();
  if (state.view === 'contacts') {
    root.innerHTML = contactsHTML();
    return;
  }
  if (state.view === 'notes') {
    root.innerHTML = notesHTML();
    return;
  }
  const conv = getActiveConv();
  if (!conv) {
    root.innerHTML = chatMainEmptyHTML();
    return;
  }
  renderChatView(conv);
}

function chatMainEmptyHTML() {
  return `<div class="main-empty">
    <div class="main-empty-art">${icon('chat')}</div>
    <h2>选择一个会话，开始聊天</h2>
    <p>私聊、群聊都可以。在群里 @AI助手，或直接打开 AI 助手，还能把聊天记录一键整理成可执行的纪要。</p>
    <div class="main-empty-actions">
      <button class="btn btn-primary" type="button" data-action="open-bot-chat">${icon('robot', 'icon-sm')} 打开 AI 助手</button>
      <button class="btn btn-ghost" type="button" data-action="open-create-group">${icon('users', 'icon-sm')} 发起群聊</button>
    </div>
  </div>`;
}

function contactsHTML() {
  const bot = state.users.find((u) => u.isBot);
  const humans = state.users.filter((u) => !u.isBot);
  const onlineCount = humans.filter((u) => state.onlineUsers.has(u.id)).length;
  const rows = humans
    .map((u) => {
      const online = state.onlineUsers.has(u.id) || u.id === state.me.id;
      const isMe = u.id === state.me.id;
      return `<div class="contact-row">
        <span class="avatar-wrap">${personAvatar(u, 'md')}<span class="presence-dot ${online ? 'online' : ''}" title="${online ? '在线' : '离线'}"></span></span>
        <div class="contact-meta">
          <strong>${esc(u.displayName)}${isMe ? ' <span style="font-weight:500;color:var(--text-3);font-size:12px">（我）</span>' : ''}</strong>
          <span>@${esc(u.username)} · ${esc(u.tagline || '微聊成员')}</span>
        </div>
        ${isMe ? '' : `<button class="btn btn-ghost btn-sm" type="button" data-action="start-direct" data-id="${u.id}">${icon('chat', 'icon-sm')} 发消息</button>`}
      </div>`;
    })
    .join('');

  return `<section class="page-view contacts-view">
    <header class="page-head">
      <div><h2>通讯录</h2><p>找到同事，开始一段私聊；或者拉上 AI 助手一起群聊。</p></div>
      <button class="btn btn-primary" type="button" data-action="open-create-group">${icon('plus', 'icon-sm')} 发起群聊</button>
    </header>
    <div class="page-scroll">
      ${bot ? `<div class="contact-section-title">AI 助手</div>
      <div class="bot-card">
        ${personAvatar(bot, 'lg')}
        <div class="bot-card-info">
          <h3>${esc(bot.displayName)} 小微 ${engineBadgeHTML(state.llmEnabled ? 'llm' : 'local')}</h3>
          <p>${esc(bot.tagline || '你的聊天助理')}。试试让它「整理产品研发小组的聊天记录」，或直接聊两句。</p>
        </div>
        <button class="btn btn-primary btn-sm" type="button" data-action="start-direct" data-id="${bot.id}">${icon('chat', 'icon-sm')} 发消息</button>
      </div>` : ''}
      <div class="contact-section-title">同事与好友 <span>${humans.length} 位 · ${onlineCount} 人在线</span></div>
      <div class="contact-list">${rows || '<div class="sidebar-empty"><p>还没有其他成员</p></div>'}</div>
    </div>
  </section>`;
}

function sourceConvForSummary(summary) {
  const conv = getConv(summary.conversationId);
  if (conv) return conv;
  return {
    title: summary.sourceName,
    type: summary.sourceType || 'group',
    members: [],
    isBot: false,
  };
}

function noteCardHTML(summary) {
  const c = summary.content || {};
  const stats = [];
  if (c.decisions?.length) stats.push(`<span class="stat-chip green">${icon('check-circle', 'icon-xs')} 结论 ${c.decisions.length}</span>`);
  if (c.actionItems?.length) stats.push(`<span class="stat-chip">${icon('list', 'icon-xs')} 待办 ${c.actionItems.length}</span>`);
  if (c.openQuestions?.length) stats.push(`<span class="stat-chip amber">${icon('alert', 'icon-xs')} 待确认 ${c.openQuestions.length}</span>`);
  if (!stats.length) stats.push(`<span class="stat-chip">${icon('file', 'icon-xs')} 聊天记录</span>`);
  return `<article class="note-card" role="button" tabindex="0" data-action="open-summary-detail" data-id="${summary.id}">
    <div class="note-top">
      ${convAvatar(sourceConvForSummary(summary), 'sm')}
      <div class="note-source">
        <strong>${esc(summary.sourceName)}</strong>
        <span>${esc(summary.rangeLabel)} · ${summary.messageCount} 条 · ${esc(formatNoteTime(summary.createdAt))}</span>
      </div>
    </div>
    <h3 class="note-title">${esc(summary.title)}</h3>
    <p class="note-overview">${esc(c.overview || '')}</p>
    <div class="note-stats">${stats.join('')}</div>
    <div class="note-foot">
      <span class="note-foot-meta">${icon('sparkles', 'icon-xs')} ${summary.engine === 'llm' ? '在线模型整理' : '本地模式整理'}</span>
      <span class="note-open">查看纪要 ${icon('chevron-right', 'icon-xs')}</span>
    </div>
  </article>`;
}

function notesEmptyHTML() {
  return `<div class="empty-state">
    <div class="empty-icon">${icon('sparkles')}</div>
    <h3>还没有 AI 纪要</h3>
    <p>在任意会话右上角点击「整理记录」，或者对小微说「整理产品研发小组的聊天记录」。它会自动提炼核心议题、已确定事项、待办和待确认问题。</p>
    <div class="empty-examples">
      <div class="empty-example">${icon('chat', 'icon-sm')}<span><strong>方式一</strong> · 在群聊或私聊顶部点击「整理记录」</span></div>
      <div class="empty-example">${icon('robot', 'icon-sm')}<span><strong>方式二</strong> · 在群里 @AI助手 说「整理一下」</span></div>
      <div class="empty-example">${icon('sparkles', 'icon-sm')}<span><strong>方式三</strong> · 对 AI 助手说「整理产品研发小组的聊天记录」</span></div>
    </div>
    <div class="empty-actions">
      <button class="btn btn-primary" type="button" data-action="open-bot-chat">${icon('robot', 'icon-sm')} 打开 AI 助手</button>
      <button class="btn btn-ghost" type="button" data-action="open-create-group">${icon('users', 'icon-sm')} 发起群聊</button>
    </div>
  </div>`;
}

function notesHTML() {
  const list = state.summaries;
  return `<section class="page-view notes-view">
    <header class="page-head">
      <div><h2>AI 纪要</h2><p>由小微整理的聊天记录，随时回看、导出或继续追问。</p></div>
    </header>
    <div class="page-scroll">
      ${
        list.length
          ? `<div class="notes-toolbar">${icon('file', 'icon-sm')} 共 ${list.length} 份纪要 · 按生成时间倒序</div><div class="notes-grid">${list.map(noteCardHTML).join('')}</div>`
          : notesEmptyHTML()
      }
    </div>
  </section>`;
}

/* ───────────────────────────── 聊天视图 ───────────────────────────── */

function chatViewHTML(conv) {
  const sub = chatSubtitleHTML(conv);
  return `<section class="chat-view">
    <header class="chat-head">
      <button class="icon-btn mobile-back" type="button" data-action="mobile-back" title="返回会话列表" aria-label="返回会话列表">${icon('chevron-left')}</button>
      <div class="chat-head-info">
        <div class="chat-head-title" id="chatTitle"><span class="title-text">${esc(conv.title)}</span>${conv.isBot ? '<span class="ai-tag">AI</span>' : ''}</div>
        <div class="chat-head-sub" id="chatSubtitle">${sub}</div>
      </div>
      <div class="chat-head-actions">
        <button class="btn btn-soft btn-sm organize-btn" type="button" data-action="open-summary" title="让 AI 整理这段聊天">${icon('sparkles', 'icon-sm')}<span>整理记录</span></button>
        ${conv.type === 'group' ? `<button class="icon-btn" type="button" data-action="open-group-info" title="群聊信息" aria-label="群聊信息">${icon('users')}</button>` : ''}
      </div>
    </header>
    <div class="messages-wrap">
      <div class="messages" id="messagesRoot" aria-live="polite"></div>
      <div id="newMsgSlot"></div>
    </div>
    <div class="composer-area">
      ${quickPromptsHTML(conv)}
      <div class="composer-card" id="composerCard">
        <div class="composer-toolbar">
          <button class="composer-tool" type="button" data-action="toggle-emoji" title="表情" aria-label="插入表情">${icon('smile')}</button>
          <span class="composer-hint">${esc(composerHint(conv))}</span>
        </div>
        <div class="composer-row">
          <textarea id="composerInput" rows="1" maxlength="4000" placeholder="${esc(composerPlaceholder(conv))}" aria-label="输入消息"></textarea>
          <button class="send-btn" id="sendBtn" type="button" data-action="send-message" title="发送（Enter）" aria-label="发送" disabled>${icon('send')}</button>
        </div>
        <div class="emoji-pop" id="emojiPop" hidden>
          ${['😀', '😄', '😁', '🥹', '😊', '😉', '😎', '🤔', '😅', '😂', '🥳', '😴', '👍', '👏', '🙏', '💪', '🎉', '❤️', '🔥', '✨', '✅', '🚀', '☕', '🍜']
            .map((e) => `<button type="button" data-action="emoji-pick" data-emoji="${e}" aria-label="表情 ${e}">${e}</button>`)
            .join('')}
        </div>
      </div>
    </div>
  </section>`;
}

function renderChatView(conv) {
  const root = $('#mainRoot');
  if (!root) return;
  root.innerHTML = chatViewHTML(conv);
  const box = $('#messagesRoot');
  if (box) box.addEventListener('scroll', onMessagesScroll, { passive: true });
  renderMessages({ scrollToBottom: true, smooth: false });
  restoreComposer(conv.id);
}

function restoreComposer(convId) {
  const input = $('#composerInput');
  if (!input) return;
  input.value = state.drafts[convId] || '';
  autoResizeComposer(input);
  updateSendButton();
}

function autoResizeComposer(input) {
  if (!input) return;
  input.style.height = 'auto';
  const next = Math.min(Math.max(input.scrollHeight, 26), 140);
  input.style.height = `${next}px`;
  input.style.overflowY = input.scrollHeight > 140 ? 'auto' : 'hidden';
}

function updateSendButton() {
  const input = $('#composerInput');
  const btn = $('#sendBtn');
  if (!input || !btn) return;
  const conv = getActiveConv();
  const sending = Boolean(conv && state.sendingConvId === conv.id);
  btn.disabled = sending || !input.value.trim();
  btn.classList.toggle('sending', sending);
}

function focusComposer() {
  if (window.innerWidth <= 860) return;
  const input = $('#composerInput');
  if (input) input.focus({ preventScroll: true });
}

function scrollMessagesToBottom(smooth = false) {
  const box = $('#messagesRoot');
  if (!box) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const top = box.scrollHeight;
  if (smooth && !reduce && typeof box.scrollTo === 'function') box.scrollTo({ top, behavior: 'smooth' });
  else box.scrollTop = top;
}

function skeletonHTML() {
  const widths = ['58%', '42%', '66%', '48%', '62%'];
  return [0, 1, 2, 3, 4]
    .map(
      (i) => `<div class="msg-skeleton ${i % 2 ? 'me' : ''}">
        <div class="sk sk-avatar"></div>
        <div class="sk-lines"><div class="sk sk-bubble" style="width:${widths[i]}"></div></div>
      </div>`,
    )
    .join('');
}

function typingHTML() {
  return `<div class="msg-row bot" id="typingIndicator">
    ${personAvatar({ isBot: true }, 'md')}
    <div class="msg-body">
      <div class="msg-sender"><span>小微</span><span class="ai-mini">AI</span></div>
      <div class="typing-bubble"><span class="typing-dots"><i></i><i></i><i></i></span><span>小微正在思考…</span></div>
    </div>
  </div>`;
}

function messageRowHTML(msg, conv, highlightId) {
  const me = state.me;
  const isMe = msg.senderId === me.id;
  const isBot = Boolean(msg.senderIsBot) && !isMe;
  const sender =
    (conv.members || []).find((m) => m.id === msg.senderId) || {
      id: msg.senderId,
      displayName: msg.senderName || '成员',
      avatarColor: msg.senderColor || '#8a9a92',
      isBot,
    };
  const avatar = isMe ? personAvatar(me, 'md') : personAvatar(sender, 'md');
  const classes = ['msg-row'];
  if (isMe) classes.push('me');
  else if (isBot) classes.push('bot');
  if (msg.pending) classes.push('pending');
  if (highlightId != null && String(msg.id) === String(highlightId)) classes.push('fresh');

  let senderLabel = '';
  if (!isMe) {
    if (conv.isBot || isBot) {
      senderLabel = `<div class="msg-sender"><span>${esc(isBot ? '小微' : msg.senderName)}</span>${isBot ? '<span class="ai-mini">AI</span>' : ''}</div>`;
    } else if (conv.type === 'group') {
      senderLabel = `<div class="msg-sender"><span>${esc(msg.senderName)}</span></div>`;
    }
  }

  const bubble = isBot
    ? `<div class="bubble rich" title="${esc(formatFullTime(msg.createdAt))}">${renderRichText(msg.content)}</div>`
    : `<div class="bubble plain" title="${esc(formatFullTime(msg.createdAt))}">${esc(msg.content)}</div>`;

  const actions = isBot
    ? `<div class="msg-actions"><button class="copy-btn" type="button" data-action="copy-message" data-id="${msg.id}">${icon('copy', 'icon-xs')}复制</button></div>`
    : '';

  return `<div class="${classes.join(' ')}" data-message-id="${esc(String(msg.id))}">
    ${avatar}
    <div class="msg-body">${senderLabel}${bubble}${actions}</div>
  </div>`;
}

function buildMessagesHTML(conv, highlightId = null) {
  if (state.messagesLoading) return skeletonHTML();
  let html = '';
  if (!state.messages.length) {
    const hint =
      conv.type === 'group'
        ? conv.isBot || (conv.members || []).some((m) => m.isBot)
          ? '发条消息开始群聊吧。@AI助手 可以让小微回复，或帮你整理聊天记录。'
          : '发条消息，开始群聊吧。'
        : conv.isBot
          ? '和小微打个招呼，或者让它帮你整理聊天记录。'
          : '还没有消息，发一句打个招呼吧。';
    return `<div class="chat-empty">${convAvatar(conv, 'lg')}<h3>${conv.isBot ? '和小微聊聊吧' : `和「${esc(conv.title)}」打个招呼`}</h3><p>${esc(hint)}</p></div>`;
  }
  if (state.messagesHasMore) {
    html += `<div class="load-more-wrap"><button class="load-more" type="button" data-action="load-older" ${state.loadingOlder ? 'disabled' : ''}>${state.loadingOlder ? '正在加载…' : '加载更早的消息'}</button></div>`;
  }
  let prevTime = 0;
  for (const msg of state.messages) {
    if (!prevTime || msg.createdAt - prevTime > 5 * 60 * 1000) {
      html += `<div class="date-sep"><span>${esc(formatMessageSep(msg.createdAt))}</span></div>`;
    }
    html += messageRowHTML(msg, conv, highlightId);
    prevTime = msg.createdAt;
  }
  return html;
}

function renderMessages({ scrollToBottom = false, smooth = false, preserveScroll = false, highlightId = null } = {}) {
  const box = $('#messagesRoot');
  const conv = getActiveConv();
  if (!box || !conv) return;
  const prevHeight = box.scrollHeight;
  const prevTop = box.scrollTop;

  box.innerHTML = buildMessagesHTML(conv, highlightId);
  if (state.typing.has(conv.id) && !state.messagesLoading) box.insertAdjacentHTML('beforeend', typingHTML());

  if (scrollToBottom) {
    scrollMessagesToBottom(smooth);
  } else if (preserveScroll) {
    box.scrollTop = Math.max(0, box.scrollHeight - prevHeight + prevTop);
  }
  renderNewMsgSlot();
}

function renderNewMsgSlot() {
  const slot = $('#newMsgSlot');
  if (!slot) return;
  slot.innerHTML =
    state.unreadNew > 0
      ? `<button class="new-msg-pill" type="button" data-action="scroll-bottom">${icon('arrow-down', 'icon-sm')} ${state.unreadNew} 条新消息</button>`
      : '';
}

function onMessagesScroll() {
  const box = $('#messagesRoot');
  if (!box) return;
  if (box.scrollHeight - box.scrollTop - box.clientHeight < 70 && state.unreadNew > 0) {
    state.unreadNew = 0;
    renderNewMsgSlot();
  }
}

function syncTypingIndicator() {
  const box = $('#messagesRoot');
  const conv = getActiveConv();
  if (!box || !conv || state.messagesLoading) return;
  const existing = $('#typingIndicator');
  const shouldShow = state.typing.has(conv.id);
  if (!shouldShow) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 110;
  box.insertAdjacentHTML('beforeend', typingHTML());
  if (nearBottom) scrollMessagesToBottom(true);
}

/* ───────────────────────────── 消息加载 ───────────────────────────── */

async function openConversation(convId, { focus = true } = {}) {
  const conv = getConv(convId);
  if (!conv) return;
  state.view = 'chat';
  state.activeConversationId = convId;
  state.userMenuOpen = false;
  state.unreadNew = 0;
  state.messages = [];
  state.messagesHasMore = false;
  state.messagesLoading = true;
  state.loadingOlder = false;
  conv.unread = 0;
  const seq = ++state.messageRequestSeq;
  updateShellClasses();
  renderRail();
  renderSidebarList();
  renderMain();
  const root = $('#mainRoot');
  if (root) root.scrollTop = 0;
  markConversationRead(convId);

  try {
    const data = await api(`/api/conversations/${convId}/messages?limit=50`);
    if (seq !== state.messageRequestSeq || state.activeConversationId !== convId) return;
    // 合并加载期间通过 SSE 到达的消息，避免丢失
    state.messages = mergeMessageLists(data.messages || [], state.messages);
    state.messagesHasMore = Boolean(data.hasMore);
    state.messagesLoading = false;
    if (data.conversation) {
      const local = getConv(convId);
      if (local) Object.assign(local, { members: data.conversation.members, memberCount: data.conversation.memberCount, title: data.conversation.title, ownerId: data.conversation.ownerId });
    }
    renderMessages({ scrollToBottom: true, smooth: false });
    restoreComposer(convId);
    updateChatHeader();
    const lastId = state.messages[state.messages.length - 1]?.id;
    if (lastId) markConversationRead(convId, lastId);
    if (focus) focusComposer();
  } catch (error) {
    if (seq !== state.messageRequestSeq || state.activeConversationId !== convId) return;
    state.messagesLoading = false;
    if (error.status === 404) {
      showToast('会话不存在，或你已经不在其中', 'error');
      state.activeConversationId = null;
      state.messages = [];
      state.messageRequestSeq += 1;
      await refreshConversations();
      updateShellClasses();
      renderRail();
      renderSidebarList();
      renderMain();
    } else {
      showToast(error.message || '加载消息失败', 'error');
      renderMessages({ preserveScroll: true });
    }
  }
}

async function loadOlderMessages() {
  if (state.loadingOlder || state.messagesLoading || !state.messagesHasMore) return;
  const conv = getActiveConv();
  const oldest = state.messages[0];
  if (!conv || !oldest) return;
  const convId = conv.id;
  const seq = state.messageRequestSeq;
  state.loadingOlder = true;
  renderMessages({ preserveScroll: true });
  try {
    const data = await api(`/api/conversations/${convId}/messages?limit=50&before=${oldest.id}`);
    if (seq !== state.messageRequestSeq || state.activeConversationId !== convId) return;
    state.loadingOlder = false;
    const existing = new Set(state.messages.map((m) => m.id));
    const older = (data.messages || []).filter((m) => !existing.has(m.id));
    state.messages = [...older, ...state.messages].sort(compareMessages);
    state.messagesHasMore = Boolean(data.hasMore);
    renderMessages({ preserveScroll: true });
  } catch (error) {
    if (seq !== state.messageRequestSeq) return;
    state.loadingOlder = false;
    renderMessages({ preserveScroll: true });
    if (error.status !== 401) showToast(error.message || '加载更早消息失败', 'error');
  }
}

async function syncActiveMessagesFromServer() {
  const conv = getActiveConv();
  if (!conv || state.view !== 'chat' || state.messagesLoading) return;
  const convId = conv.id;
  if (state.activeConversationId !== convId) return;
  const seq = state.messageRequestSeq;
  try {
    const data = await api(`/api/conversations/${convId}/messages?limit=50`);
    if (seq !== state.messageRequestSeq || state.activeConversationId !== convId || state.view !== 'chat') return;
    const beforeIds = new Set(state.messages.map((m) => m.id));
    const merged = mergeMessageLists(state.messages, data.messages || []);
    const missing = merged.filter((m) => !beforeIds.has(m.id) && !String(m.id).startsWith('local-'));
    state.messages = merged;
    if (!missing.length) return;
    const box = $('#messagesRoot');
    const nearBottom = box ? box.scrollHeight - box.scrollTop - box.clientHeight < 140 : true;
    const own = missing.every((m) => m.senderId === state.me.id);
    const stick = nearBottom || own;
    if (missing.some((m) => m.senderIsBot)) state.typing.delete(convId);
    if (stick) state.unreadNew = 0;
    else state.unreadNew += missing.filter((m) => m.senderId !== state.me.id).length;
    renderMessages({ scrollToBottom: stick, smooth: !own, preserveScroll: !stick, highlightId: missing[missing.length - 1].id });
    syncTypingIndicator();
    const last = state.messages[state.messages.length - 1];
    if (last?.id) markConversationRead(convId, last.id);
    renderSidebarList();
  } catch {
    /* ignore */
  }
}

/* ───────────────────────────── 已读与刷新 ───────────────────────────── */

const readTimers = new Map();

function markConversationRead(convId, messageId = null) {
  if (!state.me) return;
  const existing = readTimers.get(convId);
  if (existing) clearTimeout(existing);
  readTimers.set(
    convId,
    setTimeout(async () => {
      readTimers.delete(convId);
      if (!state.me) return;
      try {
        await api(`/api/conversations/${convId}/read`, { method: 'POST', body: messageId ? { messageId } : {} });
      } catch {
        /* ignore */
      }
    }, 110),
  );
}

let convRefreshTimer = null;
let convRefreshRunning = false;
let convRefreshQueued = false;

function scheduleRefreshConversations() {
  clearTimeout(convRefreshTimer);
  convRefreshTimer = setTimeout(() => {
    refreshConversations();
  }, 110);
}

async function refreshConversations() {
  if (!state.me) return;
  if (convRefreshRunning) {
    convRefreshQueued = true;
    return;
  }
  convRefreshRunning = true;
  try {
    const data = await api('/api/conversations');
    if (!state.me) return;
    mergeConversations(data.conversations || []);
  } catch (error) {
    if (error.status !== 401) console.error('[conversations] 刷新失败', error);
  } finally {
    convRefreshRunning = false;
    if (state.loadingConversations) {
      state.loadingConversations = false;
      renderSidebarList();
    }
    if (convRefreshQueued) {
      convRefreshQueued = false;
      scheduleRefreshConversations();
    }
  }
}

function mergeConversations(list) {
  state.conversations = list;
  state.loadingConversations = false;
  const active = getActiveConv();
  if (state.activeConversationId && !active) {
    state.activeConversationId = null;
    state.messages = [];
    state.messagesLoading = false;
    state.messageRequestSeq += 1;
    updateShellClasses();
    if (state.view === 'chat') renderMain();
  } else if (active && state.view === 'chat') {
    active.unread = 0;
    updateChatHeader();
    const lastId = active.lastMessage?.id || 0;
    const localLast = state.messages[state.messages.length - 1]?.id || 0;
    if (!state.messagesLoading && lastId > localLast) {
      void syncActiveMessagesFromServer();
    }
  }
  renderRail();
  renderSidebarList();
  if (state.view === 'notes') renderMain();
}

function updateChatSubtitle() {
  const conv = getActiveConv();
  const el = $('#chatSubtitle');
  if (conv && el) el.innerHTML = chatSubtitleHTML(conv);
}

function updateChatHeader() {
  const conv = getActiveConv();
  if (!conv) return;
  const titleEl = $('#chatTitle');
  if (titleEl) {
    titleEl.innerHTML = `<span class="title-text">${esc(conv.title)}</span>${conv.isBot ? '<span class="ai-tag">AI</span>' : ''}`;
  }
  updateChatSubtitle();
  const actions = $('.chat-head-actions');
  if (actions) {
    const hasInfo = Boolean(actions.querySelector('[data-action="open-group-info"]'));
    if (conv.type === 'group' && !hasInfo) {
      actions.insertAdjacentHTML('beforeend', `<button class="icon-btn" type="button" data-action="open-group-info" title="群聊信息" aria-label="群聊信息">${icon('users')}</button>`);
    }
  }
}

let summariesRefreshTimer = null;
let summariesRefreshRunning = false;
let summariesRefreshQueued = false;

function scheduleRefreshSummaries() {
  clearTimeout(summariesRefreshTimer);
  summariesRefreshTimer = setTimeout(() => {
    refreshSummaries();
  }, 100);
}

async function refreshSummaries() {
  if (!state.me) return;
  if (summariesRefreshRunning) {
    summariesRefreshQueued = true;
    return;
  }
  summariesRefreshRunning = true;
  try {
    const data = await api('/api/summaries');
    if (!state.me) return;
    state.summaries = data.summaries || [];
    renderRail();
    if (state.view === 'notes') renderMain();
  } catch (error) {
    if (error.status !== 401) console.error('[summaries] 刷新失败', error);
  } finally {
    summariesRefreshRunning = false;
    if (summariesRefreshQueued) {
      summariesRefreshQueued = false;
      scheduleRefreshSummaries();
    }
  }
}

async function loadUsers({ silent = false } = {}) {
  try {
    const data = await api('/api/users');
    if (!state.me) return;
    state.users = data.users || [];
    state.onlineUsers = new Set(data.online || []);
    if (!silent) {
      if (state.view === 'contacts') renderMain();
      else if (state.view === 'chat') updateChatSubtitle();
    }
  } catch (error) {
    if (!silent && error.status !== 401) console.error('[users] 加载失败', error);
  }
}

/* ───────────────────────────── 发送消息 ───────────────────────────── */

/** 合并消息列表：同一 clientId 的本地乐观消息会被服务端消息替换，避免重复 */
function mergeMessageLists(...lists) {
  const byId = new Map();
  const optimisticByClient = new Map();
  const serverClientKeys = new Set();
  for (const list of lists) {
    for (const m of list || []) {
      const optimistic = String(m.id).startsWith('local-');
      const clientKey = m.clientId ? `${m.senderId}:${m.clientId}` : null;
      if (optimistic) {
        if (byId.has(m.id)) continue;
        if (clientKey && serverClientKeys.has(clientKey)) continue;
        byId.set(m.id, m);
        if (clientKey) optimisticByClient.set(clientKey, m.id);
      } else {
        if (byId.has(m.id)) continue;
        if (clientKey && optimisticByClient.has(clientKey)) {
          byId.delete(optimisticByClient.get(clientKey));
          optimisticByClient.delete(clientKey);
        }
        if (clientKey) serverClientKeys.add(clientKey);
        byId.set(m.id, m);
      }
    }
  }
  return [...byId.values()].sort(compareMessages);
}

function upsertActiveMessage(message) {
  const idx = state.messages.findIndex(
    (m) => m.id === message.id || (message.clientId && m.clientId === message.clientId && m.senderId === message.senderId),
  );
  if (idx >= 0) state.messages[idx] = message;
  else state.messages.push(message);
  state.messages = mergeMessageLists(state.messages);
}

async function sendMessageText(text, { fromQuick = false } = {}) {
  const conv = getActiveConv();
  if (!conv || state.view !== 'chat') return;
  const input = $('#composerInput');
  const fromInput = text === undefined || text === null;
  const content = String(fromInput ? input?.value ?? '' : text).replace(/\r\n/g, '\n').trim();
  if (!content) {
    input?.focus();
    return;
  }
  if (content.length > 4000) {
    showToast('消息内容不能超过 4000 个字符', 'error');
    return;
  }
  if (state.sendingConvId === conv.id) return;

  const emojiPanel = document.getElementById('emojiPop');
  if (emojiPanel) emojiPanel.hidden = true;
  state.sendingConvId = conv.id;
  const clientId = uid();
  const optimisticId = `local-${uid()}`;
  const optimistic = {
    id: optimisticId,
    conversationId: conv.id,
    senderId: state.me.id,
    content,
    clientId,
    createdAt: Date.now(),
    senderName: state.me.displayName,
    senderIsBot: false,
    senderColor: state.me.avatarColor,
    pending: true,
  };
  if (fromInput && input) {
    input.value = '';
    state.drafts[conv.id] = '';
    autoResizeComposer(input);
  }
  state.messages.push(optimistic);
  state.unreadNew = 0;
  updateSendButton();
  renderMessages({ scrollToBottom: true, smooth: false, highlightId: optimisticId });

  try {
    const data = await api(`/api/conversations/${conv.id}/messages`, { method: 'POST', body: { content, clientId } });
    const serverMsg = data.message;
    const local = getConv(conv.id);
    if (local) {
      local.lastMessage = {
        id: serverMsg.id,
        content: serverMsg.content,
        senderId: serverMsg.senderId,
        senderName: serverMsg.senderName,
        senderIsBot: serverMsg.senderIsBot,
        createdAt: serverMsg.createdAt,
      };
      local.lastActivityAt = serverMsg.createdAt;
    }
    if (state.view === 'chat' && state.activeConversationId === conv.id) {
      upsertActiveMessage(serverMsg);
      renderMessages({ scrollToBottom: true, smooth: false, highlightId: serverMsg.id });
      syncTypingIndicator();
      const last = state.messages[state.messages.length - 1];
      if (last?.id) markConversationRead(conv.id, last.id);
    }
    renderSidebarList();
    renderRail();
  } catch (error) {
    // 如果服务端其实已经保存（比如响应丢失但 SSE 已到），就不当成失败
    const sent = state.messages.find(
      (m) => m.clientId === clientId && m.senderId === state.me.id && !String(m.id).startsWith('local-'),
    );
    if (!sent) {
      state.messages = state.messages.filter((m) => m.id !== optimisticId);
      if (state.view === 'chat' && state.activeConversationId === conv.id) {
        if (!state.drafts[conv.id]) {
          state.drafts[conv.id] = content;
          if (input) {
            input.value = content;
            autoResizeComposer(input);
          }
        }
        renderMessages({ preserveScroll: false, scrollToBottom: true, smooth: false });
      }
      if (error.status !== 401) showToast(error.message || '发送失败，请重试', 'error');
    } else if (state.view === 'chat' && state.activeConversationId === conv.id) {
      renderMessages({ scrollToBottom: true, smooth: false });
    }
  } finally {
    if (state.sendingConvId === conv.id) state.sendingConvId = null;
    updateSendButton();
  }
}

async function copyMessage(id) {
  const msg = state.messages.find((m) => String(m.id) === String(id));
  if (!msg) return;
  const ok = await copyText(msg.content);
  showToast(ok ? '内容已复制' : '复制失败，请手动选择文字复制', ok ? 'success' : 'error');
}

function insertEmoji(emoji) {
  const input = $('#composerInput');
  const conv = getActiveConv();
  if (!input || !conv) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  input.value = input.value.slice(0, start) + emoji + input.value.slice(end);
  const pos = start + emoji.length;
  input.focus({ preventScroll: true });
  try {
    input.setSelectionRange(pos, pos);
  } catch {
    /* ignore */
  }
  state.drafts[conv.id] = input.value;
  autoResizeComposer(input);
  updateSendButton();
}

/* ───────────────────────────── SSE 实时事件 ───────────────────────────── */

function disconnectSse() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
}

function connectSse() {
  disconnectSse();
  if (!state.me || typeof EventSource === 'undefined') return;
  const es = new EventSource('/api/events');
  state.sse = es;
  let openedOnce = false;

  es.onopen = () => {
    if (openedOnce) {
      refreshConversations();
      refreshSummaries();
      loadUsers({ silent: true });
      if (state.activeConversationId) syncActiveMessagesFromServer();
    }
    openedOnce = true;
    state.sseHadError = false;
  };
  es.onerror = () => {
    state.sseHadError = true;
  };
  es.addEventListener('presence', (event) => {
    try {
      const data = JSON.parse(event.data);
      state.onlineUsers = new Set(data.online || []);
      if (state.view === 'contacts') renderMain();
      else if (state.view === 'chat') updateChatSubtitle();
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('message:new', (event) => {
    try {
      handleIncomingMessage(JSON.parse(event.data));
    } catch (error) {
      console.error('[sse] message:new 处理失败', error);
    }
  });
  es.addEventListener('conversations:changed', () => {
    scheduleRefreshConversations();
  });
  es.addEventListener('summaries:changed', () => {
    scheduleRefreshSummaries();
  });
  es.addEventListener('agent:typing', (event) => {
    try {
      handleTyping(JSON.parse(event.data));
    } catch {
      /* ignore */
    }
  });
}

function handleIncomingMessage(data) {
  const conversationId = Number(data?.conversationId);
  const message = data?.message;
  if (!conversationId || !message || !state.me) return;
  const conv = getConv(conversationId);
  if (!conv) {
    scheduleRefreshConversations();
    return;
  }
  const fromMe = message.senderId === state.me.id;
  const isActiveVisible = state.view === 'chat' && state.activeConversationId === conversationId;

  // 更新本地会话预览
  conv.lastMessage = {
    id: message.id,
    content: message.content,
    senderId: message.senderId,
    senderName: message.senderName,
    senderIsBot: Boolean(message.senderIsBot),
    createdAt: message.createdAt,
  };
  conv.lastActivityAt = message.createdAt;
  if (message.senderIsBot) state.typing.delete(conversationId);

  if (isActiveVisible) {
    const existed = state.messages.some(
      (m) =>
        m.id === message.id ||
        (message.clientId && m.clientId === message.clientId && m.senderId === message.senderId),
    );
    upsertActiveMessage(message);
    conv.unread = 0;
    if (!existed) {
      if (state.messagesLoading) {
        // 首次加载还没结束：合并逻辑会在加载完成后处理，这里只需标记已读（加载完成后统一处理）
      } else {
        const box = $('#messagesRoot');
        const nearBottom = box ? box.scrollHeight - box.scrollTop - box.clientHeight < 140 : true;
        const stick = fromMe || nearBottom;
        if (stick) state.unreadNew = 0;
        else state.unreadNew += 1;
        renderMessages({
          scrollToBottom: stick,
          smooth: !fromMe,
          preserveScroll: !stick,
          highlightId: message.id,
        });
        syncTypingIndicator();
        if (!fromMe) markConversationRead(conversationId, message.id);
      }
    }
  } else if (!fromMe) {
    conv.unread = (conv.unread || 0) + 1;
  }
  renderSidebarList();
  renderRail();
}

function handleTyping(data) {
  const conversationId = Number(data?.conversationId);
  if (!conversationId) return;
  const wasTyping = state.typing.has(conversationId);
  if (data.typing) state.typing.add(conversationId);
  else state.typing.delete(conversationId);
  if (wasTyping !== state.typing.has(conversationId)) {
    if (state.view === 'chat' && state.activeConversationId === conversationId) syncTypingIndicator();
    renderSidebarList();
  }
}

/* ───────────────────────────── 发起私聊 / 群聊 ───────────────────────────── */

async function startDirectChat(userId) {
  try {
    const data = await api('/api/conversations/direct', { method: 'POST', body: { userId } });
    const conv = data.conversation;
    if (state.activeConversationId === conv.id && state.view === 'chat') {
      updateChatHeader();
      renderSidebarList();
      return;
    }
    upsertConversation({ ...conv, unread: 0 });
    closeModal();
    renderRail();
    renderSidebarList();
    await openConversation(conv.id, { focus: true });
    if (data.created) scheduleRefreshConversations();
  } catch (error) {
    if (error.status !== 401) showToast(error.message || '无法打开会话', 'error');
  }
}

async function openBotChat() {
  const existing = state.conversations.find((c) => c.isBot);
  if (existing) {
    if (state.view === 'chat' && state.activeConversationId === existing.id) return;
    await openConversation(existing.id, { focus: true });
    return;
  }
  let bot = state.users.find((u) => u.isBot);
  if (!bot) {
    await loadUsers({ silent: true });
    bot = state.users.find((u) => u.isBot);
  }
  if (bot) await startDirectChat(bot.id);
  else showToast('AI 助手暂时不可用', 'error');
}

/* ───────────────────────────── 弹窗基础 ───────────────────────────── */

function closeModal() {
  state.modal = null;
  state.groupError = '';
  state.groupBusy = false;
  state.summaryDraft = freshSummaryDraft();
  const root = $('#modalRoot');
  if (root) root.innerHTML = '';
}

function renderModal() {
  const root = $('#modalRoot');
  if (!root) return;
  if (!state.modal) {
    root.innerHTML = '';
    return;
  }
  if (state.modal.type === 'create-group') root.innerHTML = createGroupModalHTML();
  else if (state.modal.type === 'group-info') root.innerHTML = groupInfoModalHTML();
  else if (state.modal.type === 'summary') root.innerHTML = summaryModalHTML();
  else root.innerHTML = '';
}

function modalShell(inner, { size = '', closeLabel = '关闭' } = {}) {
  return `<div class="modal-backdrop" data-action="modal-backdrop">
    <div class="modal ${size}" role="dialog" aria-modal="true">
      ${inner}
    </div>
  </div>`;
}

/* ───────────────────────────── 发起群聊弹窗 ───────────────────────────── */

function openCreateGroupModal() {
  const bot = state.users.find((u) => u.isBot);
  state.groupDraft = { name: '', selected: new Set(bot ? [bot.id] : []) };
  state.groupError = '';
  state.groupBusy = false;
  state.modal = { type: 'create-group' };
  renderModal();
  requestAnimationFrame(() => $('#groupNameInput')?.focus());
  // 顺便刷新通讯录，保证新注册的用户也能立刻被拉进群
  loadUsers({ silent: true }).then(() => {
    if (state.modal?.type !== 'create-group') return;
    const active = document.activeElement;
    if (active && active.id === 'groupNameInput') return;
    renderModal();
  });
}

function createGroupModalHTML() {
  const draft = state.groupDraft;
  const candidates = state.users.filter((u) => u.id !== state.me.id);
  const rows = candidates
    .map((u) => {
      const selected = draft.selected.has(u.id);
      return `<button class="pick-row ${selected ? 'selected' : ''}" type="button" data-action="group-pick" data-id="${u.id}" aria-pressed="${selected}">
        <span class="pick-check">${icon('check')}</span>
        ${personAvatar(u, 'sm')}
        <span class="pick-meta">
          <strong>${esc(u.displayName)}${u.id === state.me.id ? '（我）' : ''}</strong>
          <span>${u.isBot ? '拉进群后 @AI助手 可触发回复与整理纪要' : esc(u.tagline || `@${u.username}`)}</span>
        </span>
        ${u.isBot ? '<span class="pick-tag">推荐</span>' : ''}
      </button>`;
    })
    .join('');

  return modalShell(
    `<div class="modal-head">
      <div><h3>发起群聊</h3><p>起个名字并选择成员。把 AI 助手拉进群后，在群里 @AI助手 就能让它回复或整理记录。</p></div>
      <button class="icon-btn modal-close" type="button" data-action="close-modal" aria-label="${'关闭'}">${icon('close')}</button>
    </div>
    <div class="modal-body">
      <div class="form-label-row"><span>群聊名称</span><small id="groupNameCount">${draft.name.length}/30</small></div>
      <input id="groupNameInput" class="group-name-input" type="text" maxlength="30" placeholder="例如：产品研发小组" value="${esc(draft.name)}" autocomplete="off" />
      <div class="form-label-row"><span>选择成员</span><small>已选 ${draft.selected.size} 人，加上你共 ${draft.selected.size + 1} 人</small></div>
      <div class="pick-list">${rows || '<div class="sidebar-empty"><p>还没有可以邀请的成员</p></div>'}</div>
      <div id="groupErrorSlot">${state.groupError ? `<div class="form-error modal-error">${icon('alert', 'icon-sm')}<span>${esc(state.groupError)}</span></div>` : ''}</div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" type="button" data-action="close-modal">取消</button>
      <button class="btn btn-primary" type="button" data-action="create-group-submit" ${state.groupBusy ? 'disabled' : ''}>${state.groupBusy ? '创建中…' : `${icon('users', 'icon-sm')} 创建群聊（${draft.selected.size + 1} 人）`}</button>
    </div>`,
  );
}

async function submitCreateGroup() {
  if (state.groupBusy || state.modal?.type !== 'create-group') return;
  const name = state.groupDraft.name.trim();
  const memberIds = [...state.groupDraft.selected];
  if (!name) {
    state.groupError = '给群聊起个名字吧';
    renderModal();
    requestAnimationFrame(() => $('#groupNameInput')?.focus());
    return;
  }
  if (name.length > 30) {
    state.groupError = '群名称不能超过 30 个字符';
    renderModal();
    return;
  }
  if (!memberIds.length) {
    state.groupError = '请至少选择一位成员（可以拉上 AI 助手）';
    renderModal();
    return;
  }
  state.groupBusy = true;
  state.groupError = '';
  renderModal();
  try {
    const data = await api('/api/conversations/group', { method: 'POST', body: { name, memberIds } });
    const conv = data.conversation;
    state.groupBusy = false;
    upsertConversation({ ...conv, unread: 0 });
    closeModal();
    renderRail();
    renderSidebarList();
    showToast(`群聊「${name}」已创建`, 'success');
    await openConversation(conv.id, { focus: true });
    scheduleRefreshConversations();
  } catch (error) {
    state.groupBusy = false;
    state.groupError = error.message || '创建失败，请稍后再试';
    renderModal();
  }
}

/* ───────────────────────────── 群聊信息弹窗 ───────────────────────────── */

function openGroupInfoModal() {
  const conv = getActiveConv();
  if (!conv || conv.type !== 'group') return;
  state.modal = { type: 'group-info', groupId: conv.id, busy: false };
  renderModal();
  loadUsers({ silent: true }).then(() => {
    if (state.modal?.type === 'group-info' && !state.modal.busy) renderModal();
  });
}

function groupInfoModalHTML() {
  const conv = getConv(state.modal?.groupId);
  if (!conv) return '';
  const busy = Boolean(state.modal.busy);
  const memberIds = new Set((conv.members || []).map((m) => m.id));
  const owner = (conv.members || []).find((m) => m.id === conv.ownerId);
  const candidates = state.users.filter((u) => !memberIds.has(u.id));

  const membersHTML = (conv.members || [])
    .map((m) => {
      const tags = [];
      if (m.id === conv.ownerId) tags.push('<span class="role-tag owner">群主</span>');
      if (m.isBot) tags.push('<span class="role-tag ai">AI 助手</span>');
      if (m.id === state.me.id) tags.push('<span class="role-tag">我</span>');
      return `<div class="member-row">
        ${personAvatar(m, 'sm')}
        <div class="member-meta"><strong>${esc(m.displayName)}</strong><span>${m.isBot ? '可以聊天，也能整理聊天记录' : `@${esc(m.username)} · ${esc(m.tagline || '微聊成员')}`}</span></div>
        ${tags.join('')}
      </div>`;
    })
    .join('');

  const candidatesHTML = candidates.length
    ? candidates
        .map(
          (u) => `<div class="member-row">
            ${personAvatar(u, 'sm')}
            <div class="member-meta"><strong>${esc(u.displayName)}</strong><span>${u.isBot ? '拉进群后 @AI助手 可召唤' : esc(u.tagline || `@${u.username}`)}</span></div>
            <button class="btn btn-soft btn-sm" type="button" data-action="add-member" data-id="${u.id}" ${busy ? 'disabled' : ''}>${icon('plus', 'icon-xs')} 添加</button>
          </div>`,
        )
        .join('')
    : '<div class="summary-empty-note">所有同事都已经在群里啦。</div>';

  return modalShell(
    `<div class="modal-head">
      <div><h3>群聊信息</h3><p>${esc(conv.title)}</p></div>
      <button class="icon-btn modal-close" type="button" data-action="close-modal" aria-label="关闭">${icon('close')}</button>
    </div>
    <div class="modal-body">
      <div class="group-hero">
        ${groupAvatar(conv, 'xl')}
        <h4>${esc(conv.title)}</h4>
        <p>${conv.memberCount} 位成员${owner ? ` · 群主 ${esc(owner.displayName)}` : ''}</p>
      </div>
      <div class="modal-section-title"><span>群成员</span><span>${conv.memberCount} 人</span></div>
      <div class="member-list">${membersHTML}</div>
      <div class="modal-section-title"><span>添加成员</span><span>${candidates.length} 人可添加</span></div>
      <div class="member-list">${candidatesHTML}</div>
    </div>
    <div class="modal-foot"><button class="btn btn-primary" type="button" data-action="close-modal">完成</button></div>`,
    { size: 'modal-md' },
  );
}

async function addMemberToGroup(userId) {
  if (!state.modal || state.modal.type !== 'group-info' || state.modal.busy) return;
  const groupId = state.modal.groupId;
  const target = state.users.find((u) => u.id === userId);
  state.modal.busy = true;
  renderModal();
  try {
    const data = await api(`/api/conversations/${groupId}/members`, { method: 'POST', body: { userId } });
    const local = getConv(groupId);
    if (local) Object.assign(local, data.conversation);
    if (state.modal?.type === 'group-info' && state.modal.groupId === groupId) state.modal.busy = false;
    if (data.added) {
      showToast(`已将 ${target?.displayName || '成员'} 加入群聊`, 'success');
      updateChatHeader();
      renderSidebarList();
      renderRail();
      scheduleRefreshConversations();
    }
    renderModal();
  } catch (error) {
    if (state.modal?.type === 'group-info') state.modal.busy = false;
    renderModal();
    if (error.status !== 401) showToast(error.message || '添加成员失败', 'error');
  }
}

/* ───────────────────────────── 整理记录 / 纪要弹窗 ───────────────────────────── */

function openSummaryModal() {
  const conv = getActiveConv();
  if (!conv) return;
  state.summaryDraft = { ...freshSummaryDraft(), conversationId: conv.id, origin: 'chat' };
  state.modal = { type: 'summary' };
  renderModal();
}

async function openSummaryDetail(summaryId) {
  let summary = state.summaries.find((s) => s.id === summaryId);
  if (!summary) {
    try {
      const data = await api(`/api/summaries/${summaryId}`);
      summary = data.summary;
    } catch (error) {
      showToast(error.message || '纪要不存在或已被删除', 'error');
      return;
    }
  }
  state.summaryDraft = {
    ...freshSummaryDraft(),
    conversationId: summary.conversationId,
    step: 'result',
    summary,
    origin: 'notes',
  };
  state.modal = { type: 'summary' };
  renderModal();
}

function scopeOptionsHTML(selected) {
  const options = [
    { key: '50', title: '最近 50 条', desc: '从最近的消息里提炼，适合日常同步' },
    { key: '7d', title: '最近 7 天', desc: '汇总一周内的讨论，适合周会前回顾' },
    { key: 'all', title: '全部消息', desc: '覆盖全部历史消息，适合项目复盘' },
  ];
  return options
    .map(
      (o) => `<button class="scope-option ${selected === o.key ? 'selected' : ''}" type="button" data-action="summary-scope" data-scope="${o.key}" role="radio" aria-checked="${selected === o.key}">
        <span class="scope-radio"></span>
        <strong>${o.title}</strong>
        <span class="desc">${o.desc}</span>
      </button>`,
    )
    .join('');
}

function summaryModalHTML() {
  const draft = state.summaryDraft;
  if (!draft) return '';
  const conv = getConv(draft.conversationId) || (draft.summary ? sourceConvForSummary(draft.summary) : null);
  const convTitle = conv?.title || draft.summary?.sourceName || '会话';
  const closeBtn = `<button class="icon-btn modal-close" type="button" data-action="close-modal" aria-label="关闭">${icon('close')}</button>`;

  if (draft.step === 'config') {
    const kind = conv?.type === 'group' ? `群聊 · ${conv.memberCount} 位成员` : conv?.isBot ? '与 AI 助手的对话' : '私聊';
    return modalShell(
      `<div class="modal-head">
        <div><h3>整理聊天记录</h3><p>小微会阅读聊天记录，提炼核心议题、已确定事项、待办和待确认问题。</p></div>
        ${closeBtn}
      </div>
      <div class="modal-body">
        <div class="summary-source-card">
          ${convAvatar(conv, 'md')}
          <div><strong>${esc(convTitle)}</strong><span>${esc(kind)} · 由小微整理为结构化纪要</span></div>
        </div>
        <div class="form-label-row"><span>整理范围</span><small>可随时重新整理其他范围</small></div>
        <div class="scope-options" role="radiogroup" aria-label="整理范围">${scopeOptionsHTML(draft.scope)}</div>
        <div class="summary-tip">${icon('info')}<span>整理结果会自动保存到「AI 纪要」，可以随时回看、导出 Markdown，也可以在 AI 助手里继续追问。${state.llmEnabled ? '' : '当前使用本地模式，无需 API Key。'}</span></div>
        <div id="summaryErrorSlot">${draft.error ? `<div class="form-error modal-error">${icon('alert', 'icon-sm')}<span>${esc(draft.error)}</span></div>` : ''}</div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-ghost" type="button" data-action="close-modal">取消</button>
        <button class="btn btn-primary" type="button" data-action="summary-generate">${icon('sparkles', 'icon-sm')} 开始整理</button>
      </div>`,
      { size: 'modal-md' },
    );
  }

  if (draft.step === 'loading') {
    return modalShell(
      `<div class="modal-head">
        <div><h3>整理聊天记录</h3><p>正在处理「${esc(convTitle)}」的聊天记录…</p></div>
        ${closeBtn}
      </div>
      <div class="modal-body">
        <div class="summary-loading">
          <div class="ai-orb">${icon('sparkles')}</div>
          <h4>小微正在阅读聊天记录…</h4>
          <p>正在提炼议题、结论、待办和待确认问题，马上就好。</p>
          <div class="loading-steps">
            <span class="loading-step">${icon('check', 'icon-xs')} 读取消息</span>
            <span class="loading-step">${icon('check', 'icon-xs')} 提炼要点</span>
            <span class="loading-step">${icon('sparkles', 'icon-xs')} 生成纪要</span>
          </div>
        </div>
      </div>
      <div class="modal-foot"><button class="btn btn-primary" type="button" disabled>${icon('sparkles', 'icon-sm')} 正在整理…</button></div>`,
      { size: 'modal-md' },
    );
  }

  const summary = draft.summary;
  if (!summary) return '';
  return modalShell(
    `<div class="modal-head">
      <div><h3>AI 纪要</h3><p>已自动保存，可导出 Markdown 或继续整理其他范围。</p></div>
      ${closeBtn}
    </div>
    <div class="modal-body">${summaryResultHTML(summary)}</div>
    <div class="modal-foot split">
      <div class="foot-group">
        <button class="btn btn-ghost btn-sm" type="button" data-action="summary-reset">${icon('edit', 'icon-sm')} 重新整理</button>
        <button class="btn ${draft.confirmDelete ? 'btn-danger' : 'btn-danger-soft'} btn-sm" type="button" data-action="summary-delete">${icon('trash', 'icon-sm')} ${draft.confirmDelete ? '再次点击确认删除' : '删除'}</button>
      </div>
      <div class="foot-group">
        <a class="btn btn-ghost btn-sm" href="/api/summaries/${summary.id}/export" download>${icon('download', 'icon-sm')} 导出 Markdown</a>
        <button class="btn btn-primary btn-sm" type="button" data-action="close-modal">完成</button>
      </div>
    </div>`,
    { size: 'modal-lg' },
  );
}

function summaryResultHTML(summary) {
  const c = summary.content || {};
  const topics = Array.isArray(c.topics) ? c.topics : [];
  const decisions = Array.isArray(c.decisions) ? c.decisions : [];
  const actions = Array.isArray(c.actionItems) ? c.actionItems : [];
  const questions = Array.isArray(c.openQuestions) ? c.openQuestions : [];
  const participants = Array.isArray(c.participants) ? c.participants : [];
  const sourceIcon = summary.sourceType === 'group' ? 'users' : 'chat';
  const timeRange = summary.periodStart && summary.periodEnd ? `${formatShortDate(summary.periodStart)} ~ ${formatShortDate(summary.periodEnd)}` : '';

  const topicsHTML = topics.length
    ? topics
        .map(
          (t, i) => `<div class="topic-card">
            <h5><span class="topic-index">${i + 1}</span>${esc(t.title || '议题')}</h5>
            <ul>${(t.points || []).map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
          </div>`,
        )
        .join('')
    : '<div class="summary-empty-note">这段聊天比较零散，暂时没有提炼出成块的议题。</div>';

  const decisionsHTML = decisions.length
    ? decisions.map((d) => `<div class="decision-item">${icon('check-circle')}<span>${esc(d)}</span></div>`).join('')
    : '<div class="summary-empty-note">这段聊天里还没有识别到明确的决定或共识。</div>';

  const actionsHTML = actions.length
    ? actions
        .map((a) => {
          const owner = a.owner || '待定';
          const due = a.due || '未注明';
          const dueMuted = due === '未注明' || due === '待定';
          return `<div class="action-item">
            <span class="action-box"></span>
            <div class="action-main">
              <div class="action-task">${esc(a.task)}</div>
              <div class="action-meta">
                <span class="meta-pill owner">${icon('users', 'icon-xs')} 负责人：${esc(owner)}</span>
                <span class="meta-pill ${dueMuted ? 'muted' : 'due'}">${icon('clock', 'icon-xs')} 截止：${esc(due)}</span>
              </div>
            </div>
          </div>`;
        })
        .join('')
    : '<div class="summary-empty-note">没有识别到明确的待办事项。</div>';

  const questionsHTML = questions.length
    ? questions.map((q) => `<div class="question-item">${icon('alert')}<span>${esc(q)}</span></div>`).join('')
    : '<div class="summary-empty-note">没有遗留的待确认问题，讨论很完整。</div>';

  return `<div class="summary-result">
    <div class="summary-meta-row">
      <span class="summary-chip green">${icon(sourceIcon, 'icon-xs')} ${esc(summary.sourceName)}</span>
      ${engineBadgeHTML(summary.engine, true)}
      <span class="summary-chip">${icon('list', 'icon-xs')} ${esc(summary.rangeLabel)} · ${summary.messageCount} 条</span>
      <span style="margin-left:auto">${esc(formatFullTime(summary.createdAt))} 生成</span>
    </div>
    <h2 class="summary-title">${esc(summary.title)}</h2>
    <div class="summary-overview">${esc(c.overview || '暂无概要')}</div>
    <div class="summary-meta-line">
      ${participants.length ? `<span>参与人：${esc(participants.join('、'))}</span>` : ''}
      ${timeRange ? `<span>讨论时间：${esc(timeRange)}</span>` : ''}
    </div>

    <section class="summary-section">
      <div class="summary-section-head"><span class="sec-icon violet">${icon('list')}</span><h4>核心议题</h4><span class="sec-count">${topics.length}</span></div>
      ${topicsHTML}
    </section>

    <section class="summary-section">
      <div class="summary-section-head"><span class="sec-icon green">${icon('check-circle')}</span><h4>已确定事项</h4><span class="sec-count">${decisions.length}</span></div>
      <div class="decision-list">${decisionsHTML}</div>
    </section>

    <section class="summary-section">
      <div class="summary-section-head"><span class="sec-icon blue">${icon('target')}</span><h4>待办事项</h4><span class="sec-count">${actions.length}</span></div>
      <div class="action-list">${actionsHTML}</div>
    </section>

    <section class="summary-section">
      <div class="summary-section-head"><span class="sec-icon amber">${icon('alert')}</span><h4>待确认问题</h4><span class="sec-count">${questions.length}</span></div>
      <div class="question-list">${questionsHTML}</div>
    </section>
  </div>`;
}

async function generateSummaryFromModal() {
  const draft = state.summaryDraft;
  if (!draft || draft.step === 'loading') return;
  const convId = draft.conversationId;
  const scope = draft.scope;
  const conv = getConv(convId);
  if (!conv) {
    draft.error = '会话不存在，无法整理';
    renderModal();
    return;
  }
  draft.step = 'loading';
  draft.error = '';
  draft.confirmDelete = false;
  renderModal();
  const startedAt = Date.now();
  try {
    const [data] = await Promise.all([
      api(`/api/conversations/${convId}/summaries`, { method: 'POST', body: { scope } }),
      sleep(680),
    ]);
    if (state.modal?.type !== 'summary' || state.summaryDraft !== draft) return;
    draft.summary = data.summary;
    draft.step = 'result';
    const idx = state.summaries.findIndex((s) => s.id === data.summary.id);
    if (idx >= 0) state.summaries[idx] = data.summary;
    else state.summaries.unshift(data.summary);
    renderModal();
    renderRail();
    if (state.view === 'notes') renderMain();
    // 等至少 680ms，避免加载动画一闪而过（让用户感知到「正在整理」）
    void startedAt;
  } catch (error) {
    if (state.modal?.type !== 'summary' || state.summaryDraft !== draft) return;
    draft.step = 'config';
    draft.error = error.message || '整理失败，请稍后再试';
    renderModal();
  }
}

async function deleteSummaryFromModal() {
  const draft = state.summaryDraft;
  const summary = draft?.summary;
  if (!summary || state.modal?.type !== 'summary') return;
  if (!draft.confirmDelete) {
    draft.confirmDelete = true;
    renderModal();
    return;
  }
  try {
    await api(`/api/summaries/${summary.id}`, { method: 'DELETE' });
    state.summaries = state.summaries.filter((s) => s.id !== summary.id);
    closeModal();
    renderRail();
    renderSidebarList();
    if (state.view === 'notes') renderMain();
    showToast('纪要已删除', 'success');
  } catch (error) {
    if (error.status !== 401) showToast(error.message || '删除失败，请稍后再试', 'error');
    draft.confirmDelete = false;
    renderModal();
  }
}

/* ───────────────────────────── 事件处理 ───────────────────────────── */

function handleDocumentClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  // 点击表情面板外部时收起
  const pop = document.getElementById('emojiPop');
  if (pop && !pop.hidden && !target.closest('#emojiPop') && !target.closest('[data-action="toggle-emoji"]')) {
    pop.hidden = true;
  }
  // 点击账号菜单外部时收起
  if (state.me && state.userMenuOpen && !target.closest('.rail-bottom')) {
    state.userMenuOpen = false;
    renderRail();
  }

  const actionEl = target.closest('[data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;

  if (action === 'modal-backdrop') {
    if (event.target === actionEl) closeModal();
    return;
  }

  switch (action) {
    case 'auth-tab': {
      if (state.authBusy) return;
      state.authTab = actionEl.dataset.tab || 'demo';
      if (state.authTab !== 'demo' && !state.demoAccounts.length) void loadDemoAccounts();
      renderAuth();
      break;
    }
    case 'demo-login':
      void handleDemoLogin(actionEl.dataset.username);
      break;
    case 'retry-boot':
      void boot();
      break;
    case 'go-chats': {
      state.userMenuOpen = false;
      if (state.view === 'chat' && state.activeConversationId) {
        updateShellClasses();
        renderRail();
        break;
      }
      if (state.activeConversationId) {
        void openConversation(state.activeConversationId, { focus: false });
      } else {
        state.view = 'chat';
        state.messages = [];
        state.messagesLoading = false;
        state.messagesHasMore = false;
        state.messageRequestSeq += 1;
        updateShellClasses();
        renderRail();
        renderSidebarList();
        renderMain();
      }
      break;
    }
    case 'go-contacts':
      state.userMenuOpen = false;
      state.view = 'contacts';
      updateShellClasses();
      renderRail();
      renderSidebarList();
      renderMain();
      void loadUsers();
      break;
    case 'go-notes':
      state.userMenuOpen = false;
      state.view = 'notes';
      updateShellClasses();
      renderRail();
      renderSidebarList();
      renderMain();
      void refreshSummaries();
      break;
    case 'toggle-user-menu':
      state.userMenuOpen = !state.userMenuOpen;
      renderRail();
      break;
    case 'logout':
      void handleLogout();
      break;
    case 'open-conversation': {
      const id = Number(actionEl.dataset.id);
      if (!id) return;
      if (state.view === 'chat' && state.activeConversationId === id) break;
      void openConversation(id, { focus: true });
      break;
    }
    case 'mobile-back':
      state.activeConversationId = null;
      state.messages = [];
      state.messagesLoading = false;
      state.messagesHasMore = false;
      state.messageRequestSeq += 1;
      state.unreadNew = 0;
      state.view = 'chat';
      updateShellClasses();
      renderRail();
      renderSidebarList();
      renderMain();
      break;
    case 'quick-prompt':
      void sendMessageText(actionEl.dataset.text || '', { fromQuick: true });
      break;
    case 'toggle-emoji': {
      const panel = document.getElementById('emojiPop');
      if (panel) panel.hidden = !panel.hidden;
      break;
    }
    case 'emoji-pick':
      insertEmoji(actionEl.dataset.emoji || '');
      break;
    case 'send-message':
      void sendMessageText();
      break;
    case 'copy-message':
      void copyMessage(actionEl.dataset.id);
      break;
    case 'load-older':
      void loadOlderMessages();
      break;
    case 'scroll-bottom':
      state.unreadNew = 0;
      renderNewMsgSlot();
      scrollMessagesToBottom(true);
      break;
    case 'open-summary':
      openSummaryModal();
      break;
    case 'open-summary-detail':
      void openSummaryDetail(Number(actionEl.dataset.id));
      break;
    case 'open-group-info':
      openGroupInfoModal();
      break;
    case 'open-create-group':
      openCreateGroupModal();
      break;
    case 'start-direct':
      void startDirectChat(Number(actionEl.dataset.id));
      break;
    case 'open-bot-chat':
      void openBotChat();
      break;
    case 'close-modal':
      closeModal();
      break;
    case 'group-pick': {
      const id = Number(actionEl.dataset.id);
      if (!id) return;
      if (state.groupDraft.selected.has(id)) state.groupDraft.selected.delete(id);
      else state.groupDraft.selected.add(id);
      state.groupError = '';
      renderModal();
      break;
    }
    case 'create-group-submit':
      void submitCreateGroup();
      break;
    case 'add-member':
      void addMemberToGroup(Number(actionEl.dataset.id));
      break;
    case 'summary-scope':
      if (state.summaryDraft) {
        state.summaryDraft.scope = actionEl.dataset.scope || '50';
        state.summaryDraft.error = '';
        renderModal();
      }
      break;
    case 'summary-generate':
      void generateSummaryFromModal();
      break;
    case 'summary-reset': {
      const draft = state.summaryDraft;
      if (!draft) return;
      if (!getConv(draft.conversationId)) {
        showToast('原会话已不可用，请从会话里重新发起整理', 'error');
        return;
      }
      draft.step = 'config';
      draft.scope = '50';
      draft.summary = null;
      draft.error = '';
      draft.confirmDelete = false;
      renderModal();
      break;
    }
    case 'summary-delete':
      void deleteSummaryFromModal();
      break;
    default:
      break;
  }
}

function handleDocumentInput(event) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.id === 'convSearch') {
    state.searchQuery = target.value || '';
    renderSidebarList();
    return;
  }
  if (target.id === 'composerInput') {
    const conv = getActiveConv();
    if (conv) state.drafts[conv.id] = target.value;
    autoResizeComposer(target);
    updateSendButton();
    return;
  }
  if (target.id === 'groupNameInput') {
    state.groupDraft.name = target.value;
    if (state.groupError) {
      state.groupError = '';
      const slot = $('#groupErrorSlot');
      if (slot) slot.innerHTML = '';
    }
    const count = $('#groupNameCount');
    if (count) count.textContent = `${target.value.length}/30`;
  }
}

function handleDocumentKeydown(event) {
  if (event.key === 'Escape') {
    const pop = document.getElementById('emojiPop');
    if (pop && !pop.hidden) {
      pop.hidden = true;
      return;
    }
    if (state.modal) {
      closeModal();
      return;
    }
    if (state.userMenuOpen) {
      state.userMenuOpen = false;
      renderRail();
      return;
    }
  }
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.id === 'composerInput' && event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (state.sendingConvId !== state.activeConversationId) void sendMessageText();
    return;
  }
  if ((event.key === 'Enter' || event.key === ' ') && target.matches('.note-card[data-action]')) {
    event.preventDefault();
    target.click();
  }
}

function handleDocumentSubmit(event) {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  if (form.id === 'loginForm') void handleLogin(form);
  else if (form.id === 'registerForm') void handleRegister(form);
}

/* ───────────────────────────── 启动 ───────────────────────────── */

function renderBootError(message) {
  $('#root').innerHTML = `<div style="height:100%;display:flex;align-items:center;justify-content:center;padding:24px;background:#f5f7f6">
    <div class="auth-card" style="max-width:420px;text-align:center">
      <div class="empty-icon" style="margin:0 auto 14px">${icon('alert')}</div>
      <h2 style="margin:0 0 8px;font-size:20px">页面加载遇到了一点问题</h2>
      <p style="margin:0 0 18px;color:var(--text-2);font-size:13.5px;line-height:1.7">${esc(message || '无法连接到服务，请确认终端里的服务仍在运行。')}</p>
      <button class="btn btn-primary" type="button" data-action="retry-boot">${icon('refresh', 'icon-sm')} 重新加载</button>
    </div>
  </div>`;
}

async function boot() {
  try {
    const [meData] = await Promise.all([api('/api/auth/me'), loadDemoAccounts()]);
    state.mode = meData.mode || 'local';
    state.llmEnabled = Boolean(meData.llmEnabled);
    state.model = meData.model || null;
    state.booted = true;
    if (meData.user) {
      await enterApp(meData);
    } else {
      state.me = null;
      renderAuth();
    }
  } catch (error) {
    if (error?.status === 401) {
      state.me = null;
      renderAuth();
      return;
    }
    renderBootError(error?.message);
  }
}

document.addEventListener('click', handleDocumentClick);
document.addEventListener('input', handleDocumentInput);
document.addEventListener('keydown', handleDocumentKeydown);
document.addEventListener('submit', handleDocumentSubmit);

boot();
