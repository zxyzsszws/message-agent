import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.mjs';
import { createStore } from '../server/db.mjs';
import { createAgent } from '../server/agent.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 3000, interval = 15 } = {}) {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeout) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw lastError || new Error('waitFor timed out');
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookie = '';
  }
  async raw(method, path, body) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cookie) headers.Cookie = this.cookie;
    const res = await fetch(this.base + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const c of setCookies) {
      const first = c.split(';')[0];
      if (first.startsWith('wetalk_sid=')) this.cookie = first;
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { status: res.status, data, text, headers: res.headers };
  }
  get(path) {
    return this.raw('GET', path);
  }
  post(path, body = {}) {
    return this.raw('POST', path, body);
  }
  del(path) {
    return this.raw('DELETE', path);
  }
}

let app;
let base;
let lin;
let chen;
let su;
let users;
let bot;

async function demoLogin(username) {
  const client = new Client(base);
  const res = await client.post('/api/auth/demo', { username });
  assert.equal(res.status, 200, `demo login failed for ${username}`);
  return client;
}

async function getMessages(client, convId) {
  const res = await client.get(`/api/conversations/${convId}/messages?limit=100`);
  assert.equal(res.status, 200);
  return res.data.messages;
}

async function sendAndWaitBot(client, convId, content) {
  const before = await getMessages(client, convId);
  const lastId = before.at(-1)?.id || 0;
  const sent = await client.post(`/api/conversations/${convId}/messages`, { content });
  assert.equal(sent.status, 201, `send failed: ${JSON.stringify(sent.data)}`);
  const botReply = await waitFor(async () => {
    const msgs = await getMessages(client, convId);
    return msgs.find((m) => m.id > lastId && m.senderIsBot) || null;
  });
  return { sent: sent.data.message, reply: botReply };
}

before(async () => {
  const silent = { log() {}, warn() {}, error() {} };
  app = createApp({ dbPath: ':memory:', agentDelayMs: 0, logger: silent });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address();
  base = `http://127.0.0.1:${address.port}`;
  lin = await demoLogin('linzhixia');
  chen = await demoLogin('chenyiming');
  su = await demoLogin('suxiaoman');
  const list = await lin.get('/api/users');
  users = list.data.users;
  bot = users.find((u) => u.isBot);
});

after(async () => {
  await app.waitForIdle();
  app.closeSse();
  await new Promise((resolve) => app.server.close(resolve));
  app.store.close();
});

test('demo accounts, login and registration', async () => {
  const anon = new Client(base);
  const demos = await anon.get('/api/auth/demo-accounts');
  assert.equal(demos.status, 200);
  assert.equal(demos.data.accounts.length, 5);
  assert.ok(demos.data.accounts.every((a) => a.isDemo && !('password_hash' in a) && !('passwordHash' in a)));

  const me = await lin.get('/api/auth/me');
  assert.equal(me.data.user.username, 'linzhixia');
  assert.equal(me.data.mode, 'local');
  assert.equal(me.data.llmEnabled, false);

  const wrong = await anon.post('/api/auth/login', { username: 'linzhixia', password: 'bad-password' });
  assert.equal(wrong.status, 401);

  const good = await anon.post('/api/auth/login', { username: 'linzhixia', password: '123456' });
  assert.equal(good.status, 200);
  assert.equal(good.data.user.displayName, '林知夏');

  const reg = new Client(base);
  const created = await reg.post('/api/auth/register', {
    username: 'tester_1',
    displayName: '测试同学',
    password: 'secret123',
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.user.displayName, '测试同学');
  const dup = await new Client(base).post('/api/auth/register', {
    username: 'tester_1',
    displayName: '另一个人',
    password: 'secret123',
  });
  assert.equal(dup.status, 409);

  const convs = await reg.get('/api/conversations');
  assert.equal(convs.status, 200);
  const botConv = convs.data.conversations.find((c) => c.isBot);
  assert.ok(botConv, 'new user should get an AI conversation');
  assert.match(botConv.lastMessage.content, /小微/);

  const logout = await reg.post('/api/auth/logout');
  assert.equal(logout.status, 200);
  const afterLogout = await reg.get('/api/conversations');
  assert.equal(afterLogout.status, 401);
});

test('seeded conversations include private chat, group chat and AI assistant', async () => {
  const res = await lin.get('/api/conversations');
  const convs = res.data.conversations;
  const group = convs.find((c) => c.type === 'group' && c.title === '产品研发小组');
  assert.ok(group);
  assert.equal(group.members.length, 5);
  assert.equal(group.members.filter((m) => m.isBot).length, 1);
  assert.ok(convs.some((c) => c.isBot && c.title === 'AI 助手'));
  assert.ok(convs.some((c) => c.type === 'direct' && c.title === '陈一鸣'));
  assert.ok(convs.some((c) => c.type === 'direct' && c.title === '苏小满'));
  assert.equal(users.filter((u) => !u.isBot).length, 5);
});

test('private chat, group creation, real-time SSE and bot mention', async () => {
  const a = new Client(base);
  const b = new Client(base);
  assert.equal((await a.post('/api/auth/register', { username: 'alice_1', displayName: '爱丽丝', password: 'secret123' })).status, 201);
  assert.equal((await b.post('/api/auth/register', { username: 'bob_1', displayName: '鲍勃', password: 'secret123' })).status, 201);
  const meA = (await a.get('/api/auth/me')).data.user;
  const meB = (await b.get('/api/auth/me')).data.user;

  // 私聊：创建一次，第二次复用同一个会话
  const direct1 = await a.post('/api/conversations/direct', { userId: meB.id });
  assert.equal(direct1.status, 201);
  assert.equal(direct1.data.created, true);
  const direct2 = await a.post('/api/conversations/direct', { userId: meB.id });
  assert.equal(direct2.status, 200);
  assert.equal(direct2.data.created, false);
  assert.equal(direct2.data.conversation.id, direct1.data.conversation.id);
  const directId = direct1.data.conversation.id;

  // 不能和自己私聊
  const self = await a.post('/api/conversations/direct', { userId: meA.id });
  assert.equal(self.status, 400);

  // 幂等发送
  const first = await a.post(`/api/conversations/${directId}/messages`, { content: '你好 Bob', clientId: 'cid-1' });
  assert.equal(first.status, 201);
  const second = await a.post(`/api/conversations/${directId}/messages`, { content: '你好 Bob', clientId: 'cid-1' });
  assert.equal(second.status, 200);
  assert.equal(second.data.duplicate, true);
  assert.equal(second.data.message.id, first.data.message.id);

  // 接收方可以看到消息并带有未读数
  const bMsgs = await getMessages(b, directId);
  assert.equal(bMsgs.filter((m) => m.content === '你好 Bob').length, 1);
  const bConvs = (await b.get('/api/conversations')).data.conversations;
  const bDirect = bConvs.find((c) => c.id === directId);
  assert.equal(bDirect.unread, 1);
  assert.equal(bDirect.title, '爱丽丝');
  const read = await b.post(`/api/conversations/${directId}/read`, {});
  assert.equal(read.status, 200);
  const bConvsAfter = (await b.get('/api/conversations')).data.conversations;
  assert.equal(bConvsAfter.find((c) => c.id === directId).unread, 0);

  // 非成员不能读写会话
  const outsider = await su.get(`/api/conversations/${directId}/messages`);
  assert.equal(outsider.status, 404);
  const outsiderPost = await su.post(`/api/conversations/${directId}/messages`, { content: '偷看' });
  assert.equal(outsiderPost.status, 404);

  // 建群（包含 AI 助手）
  const group = await a.post('/api/conversations/group', {
    name: '测试小分队',
    memberIds: [meB.id, bot.id],
  });
  assert.equal(group.status, 201);
  const groupId = group.data.conversation.id;
  assert.equal(group.data.conversation.members.length, 3);

  // 建立 SSE 连接并确认能实时收到新消息
  const controller = new AbortController();
  const sseRes = await fetch(`${base}/api/events`, {
    headers: { Cookie: b.cookie },
    signal: controller.signal,
  });
  assert.equal(sseRes.status, 200);
  let sseBuffer = '';
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
      }
    } catch {
      /* aborted */
    }
  })();
  await waitFor(() => sseBuffer.includes('event: presence'));

  // 普通群消息不触发 AI
  const plain = await a.post(`/api/conversations/${groupId}/messages`, { content: '大家下午好' });
  assert.equal(plain.status, 201);
  await waitFor(() => sseBuffer.includes('大家下午好'));
  assert.ok(sseBuffer.includes('event: message:new'));
  await sleep(80);
  let groupMsgs = await getMessages(b, groupId);
  assert.equal(groupMsgs.length, 1);

  // @AI助手 触发回复
  const { reply } = await sendAndWaitBot(a, groupId, '@AI助手 你能做什么？');
  assert.match(reply.content, /小微/);
  groupMsgs = await getMessages(b, groupId);
  assert.ok(groupMsgs.some((m) => m.senderIsBot && m.id === reply.id));
  await waitFor(() => sseBuffer.includes('agent:typing') && sseBuffer.includes('"typing":false'));
  controller.abort();
  await pump;

  // 群聊中 @AI助手 整理当前群聊
  const summaryCountBefore = (await b.get('/api/summaries')).data.summaries.length;
  const { reply: summaryReply } = await sendAndWaitBot(a, groupId, '@AI助手 整理一下聊天记录');
  assert.match(summaryReply.content, /聊天纪要/);
  assert.match(summaryReply.content, /已保存到「AI 纪要」/);
  const bSummaries = (await b.get('/api/summaries')).data.summaries;
  assert.equal(bSummaries.length, summaryCountBefore + 1);
  assert.equal(bSummaries[0].conversationId, groupId);

  // 重复添加成员不会报错
  const addAgain = await a.post(`/api/conversations/${groupId}/members`, { userId: meB.id });
  assert.equal(addAgain.status, 200);
  assert.equal(addAgain.data.added, false);
});

test('AI assistant local chat and chat-record organization intent', async () => {
  const convs = (await lin.get('/api/conversations')).data.conversations;
  const botConv = convs.find((c) => c.isBot);

  const math = await sendAndWaitBot(lin, botConv.id, '帮我算一下 (128 + 72) ÷ 4');
  assert.match(math.reply.content, /50/);

  const caps = await sendAndWaitBot(lin, botConv.id, '你能做什么？');
  assert.match(caps.reply.content, /小微/);
  assert.match(caps.reply.content, /整理聊天记录/);

  // 没带会话名时给出引导，而不是乱整理
  const beforeCount = (await lin.get('/api/summaries')).data.summaries.length;
  const guide = await sendAndWaitBot(lin, botConv.id, '帮我整理一下聊天记录');
  assert.match(guide.reply.content, /你想整理哪个会话/);
  assert.match(guide.reply.content, /产品研发小组/);
  assert.equal((await lin.get('/api/summaries')).data.summaries.length, beforeCount);

  // 点名整理「产品研发小组」最近 7 天
  const res = await sendAndWaitBot(lin, botConv.id, '整理产品研发小组最近 7 天的聊天记录');
  assert.match(res.reply.content, /产品研发小组 · 聊天纪要/);
  assert.match(res.reply.content, /已保存到「AI 纪要」/);
  const summaries = (await lin.get('/api/summaries')).data.summaries;
  const latest = summaries[0];
  assert.equal(latest.sourceName, '产品研发小组');
  assert.equal(latest.rangeLabel, '最近 7 天');
  assert.equal(latest.engine, 'local');
  assert.ok(latest.messageCount >= 21);
  assert.ok(latest.content.topics.length >= 2);
  assert.ok(latest.content.decisions.some((d) => d.includes('头像') && d.includes('整理范围')));
  assert.ok(latest.content.actionItems.some((a) => a.owner === '陈一鸣' && a.due.includes('周四')));
  assert.ok(latest.content.actionItems.some((a) => a.owner === '周予安' && a.due.includes('周五')));
  assert.ok(latest.content.openQuestions.some((q) => q.includes('大模型') && q.includes('哪家')));
  assert.ok(!latest.content.openQuestions.some((q) => q.includes('头像')));
  assert.ok(!latest.content.decisions.some((d) => d.includes('密码统一')));

  // 整理「我们刚才的聊天」→ 当前 AI 会话
  const own = await sendAndWaitBot(lin, botConv.id, '整理一下我们刚才的聊天记录');
  assert.match(own.reply.content, /AI 助手 · 聊天纪要/);
  const ownSummary = (await lin.get('/api/summaries')).data.summaries[0];
  assert.equal(ownSummary.conversationId, botConv.id);

  // 文字总结
  const text = await sendAndWaitBot(
    lin,
    botConv.id,
    '总结一下：今天开会确定了 Q1 的三个重点，陈一鸣负责在周五前完成接口联调并给出测试报告，苏小满需要在周四前更新设计稿。',
  );
  assert.match(text.reply.content, /内容要点/);
  assert.match(text.reply.content, /接口联调/);
});

test('summary generation, export, permissions and deletion', async () => {
  const convs = (await lin.get('/api/conversations')).data.conversations;
  const group = convs.find((c) => c.title === '产品研发小组');
  const res = await lin.post(`/api/conversations/${group.id}/summaries`, { scope: '50' });
  assert.equal(res.status, 201);
  const summary = res.data.summary;
  assert.equal(summary.engine, 'local');
  assert.equal(summary.messageCount, 21);
  assert.equal(summary.sourceName, '产品研发小组');
  assert.ok(summary.content.participants.includes('林知夏'));
  assert.ok(summary.markdown.includes('# 产品研发小组 · 聊天纪要'));
  assert.ok(summary.markdown.includes('## 待办事项'));

  // 导出
  const md = await lin.get(`/api/summaries/${summary.id}/export`);
  assert.equal(md.status, 200);
  assert.match(md.headers.get('content-type'), /text\/markdown/);
  assert.match(md.headers.get('content-disposition'), /attachment/);
  assert.ok(md.text.includes('## 已确定事项'));

  // 同群成员可见
  const chenView = await chen.get(`/api/summaries/${summary.id}`);
  assert.equal(chenView.status, 200);
  // 非群成员不可见
  const wang = await demoLogin('wangkexin');
  assert.equal((await wang.get(`/api/summaries/${summary.id}`)).status, 404);
  assert.equal((await wang.get(`/api/conversations/${group.id}/messages`)).status, 404);
  assert.ok(!(await wang.get('/api/summaries')).data.summaries.some((s) => s.id === summary.id));
  // 非创建者不能删除
  assert.equal((await chen.del(`/api/summaries/${summary.id}`)).status, 404);
  // 创建者可以删除
  assert.equal((await lin.del(`/api/summaries/${summary.id}`)).status, 200);
  assert.equal((await lin.get(`/api/summaries/${summary.id}`)).status, 404);

  // 空会话或非法范围
  const bad = await lin.post(`/api/conversations/${group.id}/summaries`, { scope: 'nonsense' });
  assert.equal(bad.status, 201, 'invalid scope falls back to default 50');

  // 参数校验与空会话
  const badGroup = await lin.post('/api/conversations/group', { name: '', memberIds: [] });
  assert.equal(badGroup.status, 400);
  const emptyGroup = await lin.post('/api/conversations/group', { name: '还没开始聊的群', memberIds: [bot.id] });
  assert.equal(emptyGroup.status, 201);
  const emptySummary = await lin.post(`/api/conversations/${emptyGroup.data.conversation.id}/summaries`, { scope: '50' });
  assert.equal(emptySummary.status, 400);
  assert.match(emptySummary.data.error, /没有可整理/);
});

test('local summarizer unit behaviour', async () => {
  const store = createStore(':memory:');
  const agent = createAgent({ store, config: {} });
  const { evaluateExpression, extractMathExpression } = agent._internals;
  assert.equal(evaluateExpression(extractMathExpression('算一下 (128 + 72) ÷ 4')), 50);
  assert.equal(evaluateExpression('2+3*4'), 14);
  assert.equal(evaluateExpression('2^3^2'), 512);
  assert.throws(() => evaluateExpression('1/0'));

  // 直接会话也能整理
  const linRow = store.getCredentialRow('linzhixia');
  const convs = store.listConversationsForUser(linRow.id);
  const suConv = convs.find((c) => c.title === '苏小满');
  const { summary } = await agent.summarizeConversation({ conversationId: suConv.id, userId: linRow.id, scope: 'all' });
  assert.ok(summary.content.decisions.some((d) => d.includes('就按这个来')));
  assert.ok(!summary.content.openQuestions.length, 'question answered by 「可以，就按这个来」 should be resolved');

  // 7 天范围过滤
  const old = store.createMessage(suConv.id, linRow.id, '很久以前的消息', null, Date.now() - 30 * 24 * 60 * 60 * 1000);
  assert.ok(old.message.id);
  const { summary: week } = await agent.summarizeConversation({ conversationId: suConv.id, userId: linRow.id, scope: '7d' });
  assert.ok(!week.markdown.includes('很久以前的消息'));
  store.close();
});
