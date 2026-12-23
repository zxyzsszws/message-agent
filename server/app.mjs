import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore, verifyPassword, DEMO_PASSWORD } from './db.mjs';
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
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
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

function toInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeUsername(value) {
  return String(value ?? '').trim().toLowerCase();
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
  return String(name || '纪要').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 60) || '纪要';
}

export function createApp(options = {}) {
  const config = {
    publicDir: path.join(ROOT_DIR, 'public'),
    agentDelayMs: 600,
    ...options,
  };
  const logger = config.logger || console;
  const store = options.store || createStore(config.dbPath || path.join(ROOT_DIR, 'data', 'wetalk.db'));
  const agent =
    options.agent ||
    createAgent({
      store,
      config: {
        llmBaseUrl: config.llmBaseUrl,
        llmApiKey: config.llmApiKey,
        llmModel: config.llmModel,
        llmTimeoutMs: config.llmTimeoutMs,
      },
      logger,
    });
  const publicDir = path.resolve(config.publicDir);

  /* ───────────────────────────── SSE hub ───────────────────────────── */

  const sseClients = new Map(); // userId -> Set<{ id, res }>
  let sseSeq = 0;

  function onlineIds() {
    return [...sseClients.entries()].filter(([, set]) => set.size > 0).map(([id]) => Number(id));
  }

  function sendSse(userId, event, data) {
    const set = sseClients.get(Number(userId));
    if (!set) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of set) {
      try {
        client.res.write(payload);
      } catch {
        /* connection is closing */
      }
    }
  }

  function broadcast(userIds, event, data) {
    for (const uid of new Set(userIds.map(Number))) sendSse(uid, event, data);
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
    if (!sseClients.has(user.id)) sseClients.set(user.id, new Set());
    sseClients.get(user.id).add(client);

    broadcastAll('presence', { online: onlineIds() });

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        /* ignore */
      }
    }, 25000);
    heartbeat.unref?.();

    const cleanup = () => {
      clearInterval(heartbeat);
      const set = sseClients.get(user.id);
      if (set) {
        set.delete(client);
        if (!set.size) sseClients.delete(user.id);
      }
      broadcastAll('presence', { online: onlineIds() });
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
  }

  /* ─────────────────────────── agent trigger ──────────────────────── */

  const pendingAgentTasks = new Set();

  function scheduleAgentReply(conversation, sender, message) {
    const bot = store.getBotUser();
    if (!bot || sender.id === bot.id) return;
    const memberIds = store.getMemberIds(conversation.id);
    if (!memberIds.includes(bot.id)) return;
    const isDirectBot = conversation.type === 'direct' && memberIds.length === 2;
    const mentioned = /(?<![A-Za-z0-9])@(?:AI助手|AI\s*助手|小微|AI)(?![A-Za-z])/i.test(message.content);
    if (!isDirectBot && !mentioned) return;

    const delay = Math.max(0, Number(config.agentDelayMs ?? 600));
    const task = new Promise((resolve) => {
      const timer = setTimeout(async () => {
        broadcast(memberIds, 'agent:typing', { conversationId: conversation.id, typing: true });
        try {
          const result = await agent.respond({
            conversationId: conversation.id,
            senderId: sender.id,
            text: message.content,
            currentMessageId: message.id,
          });
          if (result?.content) {
            const inserted = store.createMessage(conversation.id, bot.id, result.content, null, Date.now());
            broadcast(memberIds, 'message:new', { conversationId: conversation.id, message: inserted.message });
            broadcast(memberIds, 'conversations:changed', { conversationId: conversation.id });
            if (result.summaryCreated) {
              const notify = new Set(memberIds);
              for (const uid of result.summaryConversationIds || []) notify.add(Number(uid));
              broadcast([...notify], 'summaries:changed', { conversationId: conversation.id });
            }
          }
        } catch (error) {
          logger.error?.('[agent] 回复失败：', error?.message || error);
          const failText = '抱歉，我刚才走神了，没能完成这次处理。可以再发一次试试～';
          const inserted = store.createMessage(conversation.id, bot.id, failText, null, Date.now());
          broadcast(memberIds, 'message:new', { conversationId: conversation.id, message: inserted.message });
          broadcast(memberIds, 'conversations:changed', { conversationId: conversation.id });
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
    while (pendingAgentTasks.size) {
      await Promise.allSettled([...pendingAgentTasks]);
    }
  }

  /* ───────────────────────────── helpers ──────────────────────────── */

  function authUser(req) {
    const cookies = parseCookies(req);
    const token = cookies[COOKIE_NAME];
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

  function publicUser(user) {
    const { id, username, displayName, avatarColor, tagline, isBot, isDemo } = user;
    return { id, username, displayName, avatarColor, tagline, isBot, isDemo };
  }

  function loginResponse(user) {
    return {
      user: publicUser(user),
      mode: agent.mode,
      llmEnabled: agent.enabled,
      model: agent.model,
    };
  }

  /* ────────────────────────────── routes ──────────────────────────── */

  const routes = [];
  const route = (method, regex, handler) => routes.push({ method, regex, handler });

  // ── Auth ──
  route('GET', /^\/api\/health$/, async () => ({
    status: 200,
    body: { ok: true, mode: agent.mode, llmEnabled: agent.enabled },
  }));

  route('GET', /^\/api\/auth\/demo-accounts$/, async () => ({
    status: 200,
    body: { accounts: store.listDemoUsers(), demoPassword: DEMO_PASSWORD },
  }));

  route('GET', /^\/api\/auth\/me$/, async ({ req }) => {
    const user = authUser(req);
    return {
      status: 200,
      body: user ? loginResponse(user) : { user: null, mode: agent.mode, llmEnabled: agent.enabled, model: agent.model },
    };
  });

  route('POST', /^\/api\/auth\/demo$/, async ({ req, res }) => {
    const body = await readJson(req);
    const username = normalizeUsername(body.username);
    const row = store.getCredentialRow(username);
    if (!row || !row.is_demo) throw new HttpError(404, '演示账号不存在');
    const token = store.createSession(row.id);
    const user = store.getUserById(row.id);
    return { status: 200, headers: { 'Set-Cookie': sessionCookie(token) }, body: loginResponse(user) };
  });

  route('POST', /^\/api\/auth\/login$/, async ({ req }) => {
    const body = await readJson(req);
    const username = normalizeUsername(body.username);
    const password = String(body.password ?? '');
    const row = store.getCredentialRow(username);
    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new HttpError(401, '账号或密码不正确');
    }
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
      user = store.createUser(data);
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

  // ── Users ──
  route('GET', /^\/api\/users$/, async ({ req }) => {
    requireUser(req);
    return { status: 200, body: { users: store.listUsers(), online: onlineIds() } };
  });

  // ── Conversations ──
  route('GET', /^\/api\/conversations$/, async ({ req }) => {
    const user = requireUser(req);
    return { status: 200, body: { conversations: store.listConversationsForUser(user.id) } };
  });

  route('POST', /^\/api\/conversations\/direct$/, async ({ req }) => {
    const user = requireUser(req);
    const body = await readJson(req);
    const peerId = toInt(body.userId);
    if (!peerId) throw new HttpError(400, '请选择聊天对象');
    if (peerId === user.id) throw new HttpError(400, '不能和自己发起私聊');
    const peer = store.getUserById(peerId);
    if (!peer) throw new HttpError(404, '用户不存在');
    if (peer.isBot) {
      const conv = store.ensureBotConversation(user.id, Date.now());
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
    const rawIds = Array.isArray(body.memberIds) ? body.memberIds : [];
    const memberIds = [...new Set(rawIds.map(toInt).filter(Boolean))].filter((id) => id !== user.id);
    if (memberIds.length < 1) throw new HttpError(400, '请至少选择一位成员');
    for (const id of memberIds) {
      if (!store.getUserById(id)) throw new HttpError(400, '所选成员中包含不存在的用户');
    }
    const { id } = store.createGroup(user.id, name, memberIds);
    const allIds = [user.id, ...memberIds];
    broadcast(allIds, 'conversations:changed', { conversationId: id });
    return { status: 201, body: { conversation: store.getConversationDto(id, user.id) } };
  });

  route('POST', /^\/api\/conversations\/(\d+)\/members$/, async ({ req, params }) => {
    const user = requireUser(req);
    const convId = Number(params[0]);
    const conv = requireMember(convId, user);
    if (conv.type !== 'group') throw new HttpError(400, '只有群聊可以添加成员');
    const body = await readJson(req);
    const userId = toInt(body.userId);
    if (!userId) throw new HttpError(400, '请选择要添加的成员');
    const target = store.getUserById(userId);
    if (!target) throw new HttpError(404, '用户不存在');
    const added = store.addMember(convId, userId);
    if (added) broadcast(store.getMemberIds(convId), 'conversations:changed', { conversationId: convId });
    return { status: 200, body: { conversation: store.getConversationDto(convId, user.id), added } };
  });

  route('GET', /^\/api\/conversations\/(\d+)\/messages$/, async ({ req, params, url }) => {
    const user = requireUser(req);
    const convId = Number(params[0]);
    requireMember(convId, user);
    const beforeId = toInt(url.searchParams.get('before'));
    const limit = toInt(url.searchParams.get('limit')) || 50;
    const page = store.listMessages(convId, { beforeId, limit });
    return { status: 200, body: { ...page, conversation: store.getConversationDto(convId, user.id) } };
  });

  route('POST', /^\/api\/conversations\/(\d+)\/messages$/, async ({ req, params }) => {
    const user = requireUser(req);
    const convId = Number(params[0]);
    const conv = requireMember(convId, user);
    const body = await readJson(req);
    let content = String(body.content ?? '').replace(/\r\n/g, '\n').trim();
    if (!content) throw new HttpError(400, '消息内容不能为空');
    if (content.length > 4000) throw new HttpError(400, '消息内容不能超过 4000 个字符');
    const clientId =
      typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim().slice(0, 80) : null;

    const { message, duplicate } = store.createMessage(convId, user.id, content, clientId);
    if (!duplicate) {
      const memberIds = store.getMemberIds(convId);
      broadcast(memberIds, 'message:new', { conversationId: convId, message });
      broadcast(memberIds, 'conversations:changed', { conversationId: convId });
      scheduleAgentReply(conv, user, message);
    }
    return { status: duplicate ? 200 : 201, body: { message, duplicate } };
  });

  route('POST', /^\/api\/conversations\/(\d+)\/read$/, async ({ req, params }) => {
    const user = requireUser(req);
    const convId = Number(params[0]);
    requireMember(convId, user);
    const body = await readJson(req);
    const target = store.markRead(convId, user.id, toInt(body.messageId));
    sendSse(user.id, 'conversations:changed', { conversationId: convId });
    return { status: 200, body: { ok: true, lastReadMessageId: target } };
  });

  // ── Summaries ──
  route('POST', /^\/api\/conversations\/(\d+)\/summaries$/, async ({ req, params }) => {
    const user = requireUser(req);
    const convId = Number(params[0]);
    requireMember(convId, user);
    const body = await readJson(req);
    const scope = ['50', '7d', 'all'].includes(body.scope) ? body.scope : '50';
    const { summary } = await agent.summarizeConversation({ conversationId: convId, userId: user.id, scope });
    broadcast(store.getMemberIds(convId), 'summaries:changed', { summaryId: summary.id, conversationId: convId });
    return { status: 201, body: { summary } };
  });

  route('GET', /^\/api\/summaries$/, async ({ req }) => {
    const user = requireUser(req);
    return { status: 200, body: { summaries: store.listSummariesForUser(user.id) } };
  });

  route('GET', /^\/api\/summaries\/(\d+)$/, async ({ req, params }) => {
    const user = requireUser(req);
    const summary = store.getSummaryDto(Number(params[0]), user.id);
    if (!summary) throw new HttpError(404, '纪要不存在或你没有访问权限');
    return { status: 200, body: { summary } };
  });

  route('DELETE', /^\/api\/summaries\/(\d+)$/, async ({ req, params }) => {
    const user = requireUser(req);
    const id = Number(params[0]);
    const ok = store.deleteSummary(id, user.id);
    if (!ok) throw new HttpError(404, '纪要不存在或无权删除');
    sendSse(user.id, 'summaries:changed', { summaryId: id });
    return { status: 200, body: { ok: true } };
  });

  route('GET', /^\/api\/summaries\/(\d+)\/export$/, async ({ req, params }) => {
    const user = requireUser(req);
    const summary = store.getSummaryDto(Number(params[0]), user.id);
    if (!summary) throw new HttpError(404, '纪要不存在或你没有访问权限');
    const fileName = `${sanitizeFileName(`${summary.sourceName}-${summary.title}`)}.md`;
    const body = `\uFEFF${summary.markdown}`;
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="summary-${summary.id}.md"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    };
    return { raw: true, status: 200, headers, body };
  });

  /* ─────────────────────────── static files ──────────────────────── */

  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '不支持的请求方法');
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, '无效的路径');
    }
    if (pathname === '/') pathname = '/index.html';
    if (pathname.includes('\0')) throw new HttpError(400, '无效的路径');
    const relative = path.posix.normalize(pathname).replace(/^([/\\])+/, '');
    const filePath = path.resolve(publicDir, relative);
    if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
      throw new HttpError(403, '禁止访问');
    }
    let stat;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      throw new HttpError(404, '页面不存在');
    }
    if (!stat.isFile()) throw new HttpError(404, '页面不存在');
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'no-cache',
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    await new Promise((resolve, reject) => {
      const stream = fs.createReadStream(filePath);
      stream.on('error', reject);
      stream.on('end', resolve);
      stream.pipe(res);
    });
  }

  /* ────────────────────────── request router ──────────────────────── */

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
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
        return;
      }
      const message = error?.expose ? error.message : '服务器开小差了，请稍后再试';
      sendJson(res, status, { error: message });
    });
  });

  function closeSse() {
    for (const set of sseClients.values()) {
      for (const client of set) {
        try {
          client.res.end();
        } catch {
          /* ignore */
        }
      }
    }
    sseClients.clear();
  }

  return { server, store, agent, config, broadcast, waitForIdle, closeSse, publicDir };
}
