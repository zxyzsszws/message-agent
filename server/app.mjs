import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore, verifyPassword, DEMO_PASSWORD, BOT_USERNAME } from './db.mjs';
import { createAgent } from './agent.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

const COOKIE_NAME = 'wetalk_sid';
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;
const MAX_BODY_BYTES = 256 * 1024;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(value); } catch { out[key] = value; }
  }
  return out;
}

function sessionCookie(token, maxAge = SESSION_MAX_AGE) {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, '请求内容过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not object');
    return data;
  } catch {
    throw new HttpError(400, '请求数据格式不正确');
  }
}

function normalizeUsername(value) {
  return String(value ?? '').trim().toLowerCase();
}

function toPositiveInt(value, fallback = null) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function validateRegistration({ username, displayName, password }) {
  const uname = normalizeUsername(username);
  const name = String(displayName ?? '').trim();
  const pw = String(password ?? '');
  if (!/^[a-z0-9_]{3,20}$/.test(uname)) throw new HttpError(400, '账号需为 3–20 位字母、数字或下划线');
  if (name.length < 1 || name.length > 20) throw new HttpError(400, '昵称长度需为 1–20 个字符');
  if (pw.length < 6 || pw.length > 72) throw new HttpError(400, '密码长度需为 6–72 位');
  return { username: uname, displayName: name, password: pw };
}

function sanitizeFileName(name) {
  return String(name || '分析报告').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 80) || '分析报告';
}

function parseTimeParam(value) {
  if (value == null || value === '') return undefined;
  if (typeof value === 'number') return value;
  const s = String(value).trim();
  if (/^\d{10,13}$/.test(s)) return Number(s);
  const t = Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + (s.length <= 16 ? ':00+08:00' : ''));
  return Number.isFinite(t) ? t : undefined;
}

export function createApp(options = {}) {
  const config = {
    publicDir: path.join(ROOT_DIR, 'public'),
    agentDelayMs: 600,
    ...(options.config || {}),
    ...Object.fromEntries(Object.entries(options).filter(([k]) => k !== 'config' && k !== 'store' && k !== 'agent' && k !== 'logger')),
  };
  const logger = options.logger || config.logger || console;
  const store = options.store || createStore(config.dbPath || path.join(ROOT_DIR, 'data', 'cloudops.db'));
  const agent = options.agent || createAgent({
    store,
    config: {
      llmBaseUrl: config.llmBaseUrl,
      llmApiKey: config.llmApiKey,
      llmModel: config.llmModel,
      llmTimeoutMs: config.llmTimeoutMs,
    },
    logger,
    onEvent: (userId, event, payload) => sendSse(userId, event, payload),
  });
  const publicDir = path.resolve(config.publicDir);

  /* ───────────────────────────── SSE hub ───────────────────────────── */

  const sseClients = new Map(); // userId(string) -> Set<{ id, res }>
  let sseSeq = 0;

  function onlineIds() {
    return [...sseClients.entries()].filter(([, set]) => set.size > 0).map(([id]) => String(id));
  }

  function sendSse(userId, event, data) {
    const set = sseClients.get(String(userId));
    if (!set) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of set) {
      try { client.res.write(payload); } catch { /* closing */ }
    }
  }

  function broadcast(userIds, event, data) {
    for (const uid of new Set((userIds || []).map(String))) sendSse(uid, event, data);
  }

  function broadcastAll(event, data) {
    for (const uid of sseClients.keys()) sendSse(uid, event, data);
  }

  function handleSse(req, res, user) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    const client = { id: ++sseSeq, res };
    if (!sseClients.has(String(user.id))) sseClients.set(String(user.id), new Set());
    sseClients.get(String(user.id)).add(client);

    broadcastAll('presence', { online: onlineIds() });

    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* ignore */ }
    }, 25000);
    heartbeat.unref?.();

    const cleanup = () => {
      clearInterval(heartbeat);
      const set = sseClients.get(String(user.id));
      if (set) {
        set.delete(client);
        if (!set.size) sseClients.delete(String(user.id));
      }
      broadcastAll('presence', { online: onlineIds() });
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
  }

  /* ─────────────────────────── agent trigger ─────────────────────── */

  const pendingAgentTasks = new Set();

  function scheduleAgentReply(conversation, sender, message) {
    const bot = store.getBotUser();
    if (!bot || sender.id === bot.id) return;
    const isDirectBot = Boolean(conversation.isBot || (conversation.type === 'direct' && message && store.getUserById(conversation.peerId)?.isBot));
    const memberIds = store.getMemberIds(conversation.id);
    const mentioned =
      message.atUserIds?.includes(bot.id) ||
      /(?<![A-Za-z0-9])@(?:云网智能助手|智能助手|AI助手|AI\s*助手|小云|小微|AI)(?![A-Za-z])/i.test(message.content);
    if (!isDirectBot && !mentioned) return;

    const delay = Math.max(0, Number(config.agentDelayMs ?? 600));
    const task = new Promise((resolve) => {
      const timer = setTimeout(async () => {
        broadcast(memberIds, 'agent:typing', { conversationId: conversation.id, typing: true });
        try {
          let replyPayload = null;
          try {
            const result = await agent.respond({
              conversationId: conversation.id,
              senderId: sender.id,
              text: message.content,
              currentMessageId: message.id,
            });
            if (result?.content) {
              replyPayload = { content: result.content, runId: result.runId || null, reportId: result.reportId || null };
            }
          } catch (error) {
            logger.error?.('[agent] 回复失败：', error?.message || error);
            replyPayload = {
              content: '抱歉，这次分析没有顺利完成，请换个说法或稍后再试。你也可以到「智能分析」工作台选择技能运行。',
              runId: null,
              reportId: null,
            };
          }

          if (replyPayload) {
            try {
              // 机器人是系统助手身份，不一定在业务群 conversation_members 中；其发言经 skipPermissionCheck 落库，
              // 仅对当前群在群成员广播，且检索范围已由 agent.respond 锁定在当前会话与提问者权限内。
              const inserted = store.createMessage(conversation.id, bot.id, replyPayload.content, null, Date.now(), {
                runId: replyPayload.runId,
                replyToMessageId: message.id,
                skipPermissionCheck: true,
              });
              broadcast(memberIds, 'message:new', { conversationId: conversation.id, message: inserted.message });
              broadcast(memberIds, 'conversations:changed', { conversationId: conversation.id });
              if (replyPayload.reportId) sendSse(sender.id, 'summaries:changed', { reportId: replyPayload.reportId, runId: replyPayload.runId });
            } catch (writeErr) {
              logger.error?.('[agent] 回复消息落库失败：', writeErr?.message || writeErr);
            }
          }
        } catch (outerErr) {
          logger.error?.('[agent] 异步回复任务异常：', outerErr?.message || outerErr);
        } finally {
          broadcast(memberIds, 'agent:typing', { conversationId: conversation.id, typing: false });
          resolve();
        }
      }, delay);
      timer.unref?.();
    });
    pendingAgentTasks.add(task);
    task.finally(() => pendingAgentTasks.delete(task));
  }

  async function waitForIdle() {
    while (pendingAgentTasks.size) await Promise.allSettled([...pendingAgentTasks]);
  }

  /* ───────────────────────────── helpers ─────────────────────────── */

  function authUser(req) {
    const token = parseCookies(req)[COOKIE_NAME];
    return token ? store.getSessionUser(token) : null;
  }

  function requireUser(req) {
    const user = authUser(req);
    if (!user) throw new HttpError(401, '请先登录');
    return user;
  }

  function requireMember(conversationId, user) {
    const conv = store.getConversationDto(conversationId, user.id);
    if (!conv) throw new HttpError(404, '会话不存在或你没有访问权限');
    return conv;
  }

  function loginResponse(user) {
    return {
      user,
      mode: agent.mode,
      llmEnabled: agent.enabled,
      model: agent.model,
      skills: agent.skills,
      tools: agent.tools,
    };
  }

  function extractMentionUserIds(content, conv) {
    const ids = new Set();
    const regex = /@([\u4e00-\u9fffA-Za-z0-9]{1,12})/g;
    let m;
    while ((m = regex.exec(content))) {
      const token = m[1];
      for (const mem of conv.members || []) {
        if (mem.nickname === token || mem.displayName === token || mem.username === token) ids.add(mem.id);
      }
    }
    return [...ids];
  }

  /* ────────────────────────────── routes ─────────────────────────── */

  const routes = [];
  const route = (method, regex, handler) => routes.push({ method, regex, handler });

  route('GET', /^\/api\/health$/, async () => ({
    status: 200,
    body: { ok: true, mode: agent.mode, llmEnabled: agent.enabled, dataset: store.seedInfo, skills: agent.skills.length },
  }));

  // ── Auth ──
  route('GET', /^\/api\/auth\/demo-accounts$/, async () => ({
    status: 200,
    body: { accounts: store.listDemoUsers({ includeInactive: true }), demoPassword: DEMO_PASSWORD },
  }));

  route('GET', /^\/api\/auth\/me$/, async ({ req }) => {
    const user = authUser(req);
    return {
      status: 200,
      body: user
        ? loginResponse(user)
        : { user: null, mode: agent.mode, llmEnabled: agent.enabled, model: agent.model, skills: agent.skills, tools: agent.tools },
    };
  });

  route('POST', /^\/api\/auth\/demo$/, async ({ req }) => {
    const body = await readJson(req);
    const username = normalizeUsername(body.username);
    const row = store.getCredentialRow(username);
    if (!row || !row.is_demo || row.is_bot) throw new HttpError(404, '演示账号不存在');
    if (Number(row.status) !== 1) throw new HttpError(403, `账号「${row.display_name}」已停用，根据权限规则停用账号不可登录`);
    const token = store.createSession(row.id);
    return {
      status: 200,
      headers: { 'Set-Cookie': sessionCookie(token) },
      body: loginResponse(store.getUserById(row.id)),
    };
  });

  route('POST', /^\/api\/auth\/login$/, async ({ req }) => {
    const body = await readJson(req);
    const username = normalizeUsername(body.username);
    const password = String(body.password ?? '');
    const row = store.getCredentialRow(username);
    if (!row || row.is_bot || !verifyPassword(password, row.password_hash)) {
      throw new HttpError(401, '账号或密码不正确');
    }
    if (Number(row.status) !== 1) throw new HttpError(403, '该账号已停用，请联系管理员开通后再登录');
    const token = store.createSession(row.id);
    return {
      status: 200,
      headers: { 'Set-Cookie': sessionCookie(token) },
      body: loginResponse(store.getUserById(row.id)),
    };
  });

  route('POST', /^\/api\/auth\/register$/, async ({ req }) => {
    const body = await readJson(req);
    const data = validateRegistration(body);
    if (store.getCredentialRow(data.username)) throw new HttpError(409, '该账号已被使用，换一个试试');
    let user;
    try {
      user = store.createUser({ ...data, role: '一线员工', department: '外部协作（新注册）', position: '普通用户', isDemo: false });
    } catch (error) {
      if (/UNIQUE/i.test(String(error?.message))) throw new HttpError(409, '该账号已被使用，换一个试试');
      throw error;
    }
    store.ensureBotConversation(user.id);
    const token = store.createSession(user.id);
    return {
      status: 201,
      headers: { 'Set-Cookie': sessionCookie(token) },
      body: loginResponse(user),
    };
  });

  route('POST', /^\/api\/auth\/logout$/, async ({ req }) => {
    const cookies = parseCookies(req);
    if (cookies[COOKIE_NAME]) store.deleteSession(cookies[COOKIE_NAME]);
    return { status: 200, headers: { 'Set-Cookie': sessionCookie('', 0) }, body: { ok: true } };
  });

  // ── Users / Permissions / Capabilities ──
  route('GET', /^\/api\/users$/, async ({ req, url }) => {
    requireUser(req);
    const includeBot = url.searchParams.get('includeBot') !== '0';
    return { status: 200, body: { users: store.listUsers({ includeBot }), online: onlineIds() } };
  });

  route('GET', /^\/api\/permissions$/, async ({ req }) => {
    const user = requireUser(req);
    return { status: 200, body: { scope: store.getPermissionScope(user.id) } };
  });

  const capabilitiesHandler = async ({ req }) => {
    requireUser(req);
    return { status: 200, body: { skills: agent.skills, tools: agent.tools, mode: agent.mode, llmEnabled: agent.enabled, model: agent.model } };
  };
  route('GET', /^\/api\/capabilities$/, capabilitiesHandler);
  route('GET', /^\/api\/skills$/, capabilitiesHandler);
  route('GET', /^\/api\/agent\/skills$/, capabilitiesHandler);

  // ── Conversations ──
  route('GET', /^\/api\/conversations$/, async ({ req }) => {
    const user = requireUser(req);
    return { status: 200, body: { conversations: store.listConversationsForUser(user.id) } };
  });

  route('POST', /^\/api\/conversations\/direct$/, async ({ req }) => {
    const user = requireUser(req);
    const body = await readJson(req);
    const peerId = body.userId != null ? String(body.userId) : '';
    if (!peerId) throw new HttpError(400, '请选择聊天对象');
    if (peerId === user.id) throw new HttpError(400, '不能和自己发起私聊');
    const peer = store.getUserById(peerId);
    if (!peer) throw new HttpError(404, '用户不存在');
    if (!peer.isBot && peer.status !== 1) throw new HttpError(403, `对方（${peer.displayName}）账号已停用，无法发起会话`);
    if (peer.isBot) {
      const conv = store.ensureBotConversation(user.id);
      return { status: 200, body: { conversation: conv, created: false } };
    }
    const { id, created } = store.ensureDirect(user.id, peerId);
    if (created) broadcast([user.id, peerId], 'conversations:changed', { conversationId: id });
    return { status: created ? 201 : 200, body: { conversation: store.getConversationDto(id, user.id), created } };
  });

  route('POST', /^\/api\/conversations\/group$/, async ({ req }) => {
    const user = requireUser(req);
    const body = await readJson(req);
    const name = String(body.name ?? '').trim();
    if (name.length < 1 || name.length > 30) throw new HttpError(400, '群名称长度需为 1–30 个字符');
    const rawIds = Array.isArray(body.memberIds) ? body.memberIds.map(String) : [];
    const memberIds = [...new Set(rawIds)].filter((id) => id !== user.id);
    if (memberIds.length < 1) throw new HttpError(400, '请至少选择一位成员');
    for (const id of memberIds) {
      const u = store.getUserById(id);
      if (!u) throw new HttpError(400, '所选成员中包含不存在的用户');
      if (u.status !== 1 && !u.isBot) throw new HttpError(400, `所选成员「${u.displayName}」账号已停用`);
    }
    const { id } = store.createGroup(user.id, name, memberIds);
    broadcast(store.getMemberIds(id), 'conversations:changed', { conversationId: id });
    return { status: 201, body: { conversation: store.getConversationDto(id, user.id) } };
  });

  route('POST', /^\/api\/conversations\/([^/]+)\/members$/, async ({ req, params }) => {
    const user = requireUser(req);
    const convId = params[0];
    const conv = requireMember(convId, user);
    if (conv.type !== 'group') throw new HttpError(400, '只有群聊可以添加成员');
    if (!conv.membershipActive) throw new HttpError(403, '你已退出该群，不能添加成员');
    const body = await readJson(req);
    const targetId = body.userId != null ? String(body.userId) : '';
    if (!targetId) throw new HttpError(400, '请选择要添加的成员');
    const target = store.getUserById(targetId);
    if (!target) throw new HttpError(404, '用户不存在');
    const added = store.addMember(convId, targetId, user.id);
    if (added) broadcast(store.getMemberIds(convId), 'conversations:changed', { conversationId: convId });
    return { status: 200, body: { conversation: store.getConversationDto(convId, user.id), added } };
  });

  route('GET', /^\/api\/conversations\/([^/]+)\/messages$/, async ({ req, params, url }) => {
    const user = requireUser(req);
    const convId = params[0];
    requireMember(convId, user);
    const before = url.searchParams.get('before');
    const around = url.searchParams.get('around');
    const limit = toPositiveInt(url.searchParams.get('limit'), 50);
    const page = store.listMessages(convId, { viewerId: user.id, before, around, limit });
    return { status: 200, body: { ...page, conversation: store.getConversationDto(convId, user.id) } };
  });

  route('POST', /^\/api\/conversations\/([^/]+)\/messages$/, async ({ req, params }) => {
    const user = requireUser(req);
    const convId = params[0];
    const conv = requireMember(convId, user);
    const check = store.canPostToConversation(convId, user.id);
    if (!check.ok) throw new HttpError(check.status, check.reason);
    const body = await readJson(req);
    let content = String(body.content ?? '').replace(/\r\n/g, '\n').trim();
    if (!content) throw new HttpError(400, '消息内容不能为空');
    if (content.length > 4000) throw new HttpError(400, '消息内容不能超过 4000 个字符');
    const clientId = typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim().slice(0, 80) : null;
    const mentionedIds = new Set(extractMentionUserIds(content, conv));
    if (Array.isArray(body.atUserIds)) for (const id of body.atUserIds) mentionedIds.add(String(id));
    const mentionTokens = content.match(/@(?:云网智能助手|智能助手|AI助手|AI\s*助手|小云|小微|AI)(?![A-Za-z])/gi);
    if (mentionTokens) mentionedIds.add(store.getBotUser().id);

    const replyTo = body.replyToMessageId ? String(body.replyToMessageId) : null;
    if (replyTo) {
      const parent = store.getMessageContextForUser(user.id, replyTo);
      if (!parent) throw new HttpError(400, '被回复的消息不在你的可见范围内');
    }

    const { message, duplicate } = store.createMessage(convId, user.id, content, clientId, Date.now(), {
      atUserIds: [...mentionedIds],
      replyToMessageId: replyTo,
    });
    if (!duplicate) {
      const memberIds = store.getMemberIds(convId);
      broadcast(memberIds, 'message:new', { conversationId: convId, message });
      broadcast(memberIds, 'conversations:changed', { conversationId: convId });
      scheduleAgentReply(conv, user, message);
    }
    return { status: duplicate ? 200 : 201, body: { message, duplicate } };
  });

  route('POST', /^\/api\/conversations\/([^/]+)\/read$/, async ({ req, params }) => {
    const user = requireUser(req);
    const convId = params[0];
    requireMember(convId, user);
    const body = await readJson(req);
    const target = store.markRead(convId, user.id, body.messageId ?? null);
    sendSse(user.id, 'conversations:changed', { conversationId: convId });
    return { status: 200, body: { ok: true, lastReadMessageId: target } };
  });

  // ── Message context & search ──
  route('GET', /^\/api\/messages\/([^/]+)\/context$/, async ({ req, params, url }) => {
    const user = requireUser(req);
    const ctx = store.getMessageContextForUser(user.id, params[0], {
      before: toPositiveInt(url.searchParams.get('before'), 5),
      after: toPositiveInt(url.searchParams.get('after'), 5),
    });
    if (!ctx) throw new HttpError(404, '消息不存在，或不在你的会话成员/入退群时间窗权限范围内');
    return { status: 200, body: ctx };
  });

  const searchHandler = async ({ req, url, body }) => {
    const user = requireUser(req);
    const src = body || Object.fromEntries(url.searchParams.entries());
    let convIds;
    if (Array.isArray(src.conversationIds)) convIds = src.conversationIds.map(String);
    else if (typeof src.conversationIds === 'string' && src.conversationIds.trim()) convIds = src.conversationIds.split(',').map((s) => s.trim()).filter(Boolean);
    const keywords = Array.isArray(src.keywords)
      ? src.keywords.map(String)
      : src.keywords ? String(src.keywords).split(/[,，\s]+/).filter(Boolean) : [];
    const res = store.searchMessagesForUser(user.id, {
      conversationIds: convIds,
      startTime: parseTimeParam(src.startTime),
      endTime: parseTimeParam(src.endTime),
      senderId: src.senderId ? String(src.senderId) : undefined,
      mentionedUserId: src.mentionedUserId ? String(src.mentionedUserId) : undefined,
      keywords,
      keywordMode: src.keywordMode === 'all' ? 'all' : 'any',
      excludeProcessDrafts: src.excludeProcessDrafts === true || src.excludeProcessDrafts === 'true',
      limit: toPositiveInt(src.limit, 100),
      order: src.order === 'desc' ? 'desc' : 'asc',
    });
    return { status: 200, body: res };
  };
  route('GET', /^\/api\/search\/messages$/, async (ctx) => searchHandler({ ...ctx, body: null }));
  route('POST', /^\/api\/search\/messages$/, async (ctx) => searchHandler({ ...ctx, body: await readJson(ctx.req) }));

  // ── Agent Skills / Runs / Query / Stats ──
  route('POST', /^\/api\/agent\/query$/, async ({ req }) => {
    const user = requireUser(req);
    const body = await readJson(req);
    const query = String(body.query ?? body.text ?? '').trim();
    if (!query) throw new HttpError(400, '请输入分析问题或指令');
    if (query.length > 2000) throw new HttpError(400, '问题长度不能超过 2000 字符');
    // 身份强制使用服务端会话 user.id，忽略 body.userId
    const result = await agent.runAnalysis({
      userId: user.id,
      text: query,
      conversationIds: Array.isArray(body.conversationIds) ? body.conversationIds.map(String) : undefined,
      startTime: body.startTime ?? body.range?.startTime,
      endTime: body.endTime ?? body.range?.endTime,
      range: body.range && typeof body.range === 'object' ? body.range : undefined,
      skill: body.skill && body.skill !== 'auto' ? String(body.skill) : null,
      contextRunId: body.contextRunId ? String(body.contextRunId) : null,
      followUp: Boolean(body.followUp),
      forceNew: Boolean(body.forceNew),
      preferredConversationId: body.preferredConversationId ? String(body.preferredConversationId) : null,
      saveReport: body.saveReport !== false,
    });
    if (result.reportId) sendSse(user.id, 'summaries:changed', { reportId: result.reportId, runId: result.runId });
    return { status: 200, body: result };
  });

  route('GET', /^\/api\/agent\/runs$/, async ({ req, url }) => {
    const user = requireUser(req);
    const runs = store.listAgentRuns(user.id, {
      skill: url.searchParams.get('skill') || null,
      limit: toPositiveInt(url.searchParams.get('limit'), 30),
    });
    const stats = store.getAgentStats(user.id, user.role);
    return { status: 200, body: { runs, stats } };
  });

  route('GET', /^\/api\/agent\/runs\/([^/]+)$/, async ({ req, params }) => {
    const user = requireUser(req);
    const run = store.getAgentRun(params[0], user.id);
    if (!run) throw new HttpError(404, '分析记录不存在，或仅发起人本人可查看');
    return { status: 200, body: { run, ...run } };
  });

  route('GET', /^\/api\/agent\/stats$/, async ({ req }) => {
    const user = requireUser(req);
    return { status: 200, body: { stats: store.getAgentStats(user.id, user.role), dataset: store.seedInfo } };
  });

  // ── Shortcuts ──
  route('GET', /^\/api\/shortcuts$/, async ({ req }) => {
    const user = requireUser(req);
    return { status: 200, body: { shortcuts: store.listShortcuts(user.id) } };
  });

  route('POST', /^\/api\/shortcuts$/, async ({ req }) => {
    const user = requireUser(req);
    const body = await readJson(req);
    const shortcut = store.createShortcut(user.id, body);
    return { status: 201, body: { shortcut, shortcuts: store.listShortcuts(user.id) } };
  });

  route('PUT', /^\/api\/shortcuts\/(\d+)$/, async ({ req, params }) => {
    const user = requireUser(req);
    const body = await readJson(req);
    const shortcut = store.updateShortcut(user.id, Number(params[0]), body);
    if (!shortcut) throw new HttpError(404, '快捷指令不存在或无权编辑');
    return { status: 200, body: { shortcut, shortcuts: store.listShortcuts(user.id) } };
  });

  route('DELETE', /^\/api\/shortcuts\/(\d+)$/, async ({ req, params }) => {
    const user = requireUser(req);
    const ok = store.deleteShortcut(user.id, Number(params[0]));
    if (!ok) throw new HttpError(404, '快捷指令不存在或无权删除');
    return { status: 200, body: { ok: true, shortcuts: store.listShortcuts(user.id) } };
  });

  // ── Summaries & Reports (creator-only) ──
  route('POST', /^\/api\/conversations\/([^/]+)\/summaries$/, async ({ req, params }) => {
    const user = requireUser(req);
    const convId = params[0];
    requireMember(convId, user);
    const body = await readJson(req);
    const scope = ['50', '7d', 'all'].includes(body.scope) ? body.scope : '50';
    const { summary, runId } = await agent.summarizeConversation({ conversationId: convId, userId: user.id, scope });
    sendSse(user.id, 'summaries:changed', { summaryId: summary.id, reportId: summary.id, conversationId: convId, runId });
    return { status: 201, body: { summary, runId } };
  });

  const listSummaries = async ({ req, url }) => {
    const user = requireUser(req);
    return {
      status: 200,
      body: { summaries: store.listSummariesForUser(user.id, { reportType: url.searchParams.get('reportType') || url.searchParams.get('type') || null }) },
    };
  };
  route('GET', /^\/api\/summaries$/, listSummaries);
  route('GET', /^\/api\/reports$/, listSummaries);

  const getSummary = async ({ req, params }) => {
    const user = requireUser(req);
    const summary = store.getSummaryDto(Number(params[0]), user.id);
    if (!summary) throw new HttpError(404, '报告不存在或仅创建者本人可查看');
    return { status: 200, body: { summary, report: summary } };
  };
  route('GET', /^\/api\/summaries\/(\d+)$/, getSummary);
  route('GET', /^\/api\/reports\/(\d+)$/, getSummary);

  const delSummary = async ({ req, params }) => {
    const user = requireUser(req);
    const id = Number(params[0]);
    const ok = store.deleteSummary(id, user.id);
    if (!ok) throw new HttpError(404, '报告不存在或无权删除');
    sendSse(user.id, 'summaries:changed', { summaryId: id, reportId: id });
    return { status: 200, body: { ok: true } };
  };
  route('DELETE', /^\/api\/summaries\/(\d+)$/, delSummary);
  route('DELETE', /^\/api\/reports\/(\d+)$/, delSummary);

  const exportSummary = async ({ req, params }) => {
    const user = requireUser(req);
    const summary = store.getSummaryDto(Number(params[0]), user.id);
    if (!summary) throw new HttpError(404, '报告不存在或仅创建者本人可查看');
    const fileName = `${sanitizeFileName(summary.title)}.md`;
    const traceAppendix = summary.runId ? `\n\n---\n\n## 附：分析记录与溯源信息\n\n- 分析记录编号：\`${summary.runId}\`\n- 业务类型：${summary.reportType}\n- 生成引擎：${summary.engine === 'llm' ? '在线大模型' : '本地分析引擎'}\n` : '';
    const body = `\uFEFF${summary.markdown}${traceAppendix}`;
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="report-${summary.id}.md"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    };
    return { raw: true, status: 200, headers, body };
  };
  route('GET', /^\/api\/summaries\/(\d+)\/export$/, exportSummary);
  route('GET', /^\/api\/reports\/(\d+)\/export$/, exportSummary);

  void BOT_USERNAME;

  /* ─────────────────────────── static files ──────────────────────── */

  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '不支持的请求方法');
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, '无效的路径'); }
    if (pathname === '/') pathname = '/index.html';
    if (pathname.includes('\0')) throw new HttpError(400, '无效的路径');
    const relative = path.posix.normalize(pathname).replace(/^([/\\])+/, '');
    const filePath = path.resolve(publicDir, relative);
    if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) throw new HttpError(403, '禁止访问');
    let stat;
    try { stat = await fs.promises.stat(filePath); } catch { throw new HttpError(404, '页面不存在'); }
    if (!stat.isFile()) throw new HttpError(404, '页面不存在');
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    await new Promise((resolve, reject) => {
      const stream = fs.createReadStream(filePath);
      stream.on('error', reject);
      stream.on('end', resolve);
      stream.pipe(res);
    });
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    if (pathname === '/api/events' && req.method === 'GET') {
      const user = authUser(req);
      if (!user) throw new HttpError(401, '请先登录');
      handleSse(req, res, user);
      return;
    }

    if (pathname.startsWith('/api/')) {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const match = pathname.match(r.regex);
        if (!match) continue;
        const result = await r.handler({ req, res, url, params: match.slice(1) });
        if (result.raw) {
          res.writeHead(result.status || 200, result.headers || {});
          res.end(req.method === 'HEAD' ? undefined : result.body);
        } else {
          sendJson(res, result.status || 200, result.body, result.headers || {});
        }
        return;
      }
      throw new HttpError(404, '接口不存在');
    }

    await serveStatic(req, res, url);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      const status = Number(error?.status) || 500;
      if (status >= 500) logger.error?.('[server] 未处理的错误：', error);
      if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
      const message = error?.expose ? error.message : '服务器开小差了，请稍后再试';
      sendJson(res, status, { error: message });
    });
  });

  function closeSse() {
    for (const set of sseClients.values()) {
      for (const client of set) { try { client.res.end(); } catch { /* ignore */ } }
    }
    sseClients.clear();
  }

  return { server, store, agent, config, broadcast, sendSse, waitForIdle, closeSse, publicDir };
}
