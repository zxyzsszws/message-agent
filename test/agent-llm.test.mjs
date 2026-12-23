import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 3000, interval = 15 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await fn();
    if (result) return result;
    await sleep(interval);
  }
  throw new Error('waitFor timed out');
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
    for (const c of res.headers.getSetCookie?.() || []) {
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
    return { status: res.status, data, text };
  }
  get(path) {
    return this.raw('GET', path);
  }
  post(path, body = {}) {
    return this.raw('POST', path, body);
  }
}

/** 启动一个模拟 OpenAI 兼容接口的服务 */
async function startMockLlm(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let body = null;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      body = null;
    }
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    handler(req, res, body, requests.length);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, requests, close: () => new Promise((resolve) => server.close(resolve)) };
}

function sendCompletion(res, content) {
  const payload = JSON.stringify({
    id: 'chatcmpl-mock',
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  });
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

async function startApp(extraConfig) {
  const silent = { log() {}, warn() {}, error() {} };
  const app = createApp({ dbPath: ':memory:', agentDelayMs: 0, logger: silent, ...extraConfig });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const close = async () => {
    await app.waitForIdle();
    app.closeSse();
    await new Promise((resolve) => app.server.close(resolve));
    app.store.close();
  };
  return { app, base, close };
}

async function sendAndWaitBot(client, convId, content) {
  const before = (await client.get(`/api/conversations/${convId}/messages?limit=100`)).data.messages;
  const lastId = before.at(-1)?.id || 0;
  const sent = await client.post(`/api/conversations/${convId}/messages`, { content });
  assert.equal(sent.status, 201);
  return waitFor(async () => {
    const msgs = (await client.get(`/api/conversations/${convId}/messages?limit=100`)).data.messages;
    return msgs.find((m) => m.id > lastId && m.senderIsBot) || null;
  });
}

test('在线模型模式：聊天与纪要都走 OpenAI 兼容接口', async () => {
  const mockSummary = {
    title: '微聊 1.0 演示排期纪要',
    overview: '团队对齐了微聊 1.0 的原型范围，并确定了演示前的关键排期。',
    topics: [{ title: '范围与排期', points: ['先交付私聊、群聊与 AI 助手', '周四封版，周五上午演示'] }],
    decisions: ['群头像采用自动生成', '整理范围做成用户可选'],
    actionItems: [{ task: '发出可演示版本', owner: '陈一鸣', due: '周四 18:00' }],
    openQuestions: ['在线大模型默认接哪家'],
  };
  const mock = await startMockLlm((req, res, body) => {
    const system = body?.messages?.[0]?.content || '';
    if (system.includes('专业的会议纪要助理')) {
      sendCompletion(res, '```json\n' + JSON.stringify(mockSummary) + '\n```');
    } else {
      sendCompletion(res, '这是来自模拟大模型的回复：你好，很高兴见到你！');
    }
  });
  const { app, base, close } = await startApp({
    llmBaseUrl: `${mock.base}/v1`,
    llmApiKey: 'test-secret-key',
    llmModel: 'mock-model',
    llmTimeoutMs: 3000,
  });
  try {
    const client = new Client(base);
    const login = await client.post('/api/auth/demo', { username: 'linzhixia' });
    assert.equal(login.data.mode, 'llm');
    assert.equal(login.data.llmEnabled, true);
    assert.equal(login.data.model, 'mock-model');

    const convs = (await client.get('/api/conversations')).data.conversations;
    const botConv = convs.find((c) => c.isBot);
    const group = convs.find((c) => c.title === '产品研发小组');

    // 1) 开放域聊天走模拟 LLM
    const reply = await sendAndWaitBot(client, botConv.id, '你好呀');
    assert.match(reply.content, /这是来自模拟大模型的回复/);
    const chatReq = mock.requests.find((r) => !r.body.messages[0].content.includes('专业的会议纪要助理'));
    assert.equal(chatReq.url, '/v1/chat/completions');
    assert.equal(chatReq.headers.authorization, 'Bearer test-secret-key');
    assert.equal(chatReq.body.model, 'mock-model');
    assert.ok(chatReq.body.messages.some((m) => m.role === 'user' && m.content.includes('你好呀')));

    // 2) 整理记录走模拟 LLM，并正确落库
    const res = await client.post(`/api/conversations/${group.id}/summaries`, { scope: '50' });
    assert.equal(res.status, 201);
    const summary = res.data.summary;
    assert.equal(summary.engine, 'llm');
    assert.equal(summary.title, '微聊 1.0 演示排期纪要');
    assert.equal(summary.content.decisions[0], '群头像采用自动生成');
    assert.equal(summary.content.actionItems[0].owner, '陈一鸣');
    assert.equal(summary.content.openQuestions[0], '在线大模型默认接哪家');
    assert.ok(summary.content.participants.includes('林知夏'));
    assert.match(summary.markdown, /^# 微聊 1\.0 演示排期纪要/);
    assert.match(summary.markdown, /在线大模型/);

    const summaryReq = mock.requests.find((r) => r.body.messages[0].content.includes('专业的会议纪要助理'));
    assert.equal(summaryReq.body.messages[0].role, 'system');
    assert.match(summaryReq.body.messages[1].content, /产品研发小组/);
    assert.match(summaryReq.body.messages[1].content, /陈一鸣: 没问题，我周四 18:00 前把可演示版本发到群里/);

    // 3) 即使开启了在线模型，「整理产品研发小组的聊天记录」这类工具意图仍由本地路由完成
    const summaryBefore = (await client.get('/api/summaries')).data.summaries.length;
    const routed = await sendAndWaitBot(client, botConv.id, '整理产品研发小组的聊天记录');
    assert.match(routed.content, /微聊 1\.0 演示排期纪要/);
    assert.match(routed.content, /已保存到「AI 纪要」/);
    assert.equal((await client.get('/api/summaries')).data.summaries.length, summaryBefore + 1);
  } finally {
    await close();
    await mock.close();
  }
});

test('在线模型失败时自动回退到本地模式', async () => {
  const mock = await startMockLlm((req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'mock upstream error' } }));
  });
  const { base, close } = await startApp({
    llmBaseUrl: mock.base, // 没有 /v1 后缀时应自动补全 /chat/completions
    llmApiKey: 'test-key',
    llmModel: 'mock-model',
    llmTimeoutMs: 2000,
  });
  try {
    const client = new Client(base);
    const login = await client.post('/api/auth/demo', { username: 'linzhixia' });
    assert.equal(login.data.llmEnabled, true);
    const convs = (await client.get('/api/conversations')).data.conversations;
    const botConv = convs.find((c) => c.isBot);
    const group = convs.find((c) => c.title === '产品研发小组');

    const reply = await sendAndWaitBot(client, botConv.id, '你能做什么？');
    // 回退后的本地回复 + 提示
    assert.match(reply.content, /我是小微/);
    assert.match(reply.content, /在线模型暂时不可用/);
    assert.equal(mock.requests[0].url, '/chat/completions');

    const res = await client.post(`/api/conversations/${group.id}/summaries`, { scope: '50' });
    assert.equal(res.status, 201);
    assert.equal(res.data.summary.engine, 'local');
    assert.equal(res.data.summary.title, '产品研发小组 · 聊天纪要');
    assert.ok(res.data.summary.content.actionItems.length >= 5);
    assert.ok(res.data.summary.content.openQuestions.length >= 1);
  } finally {
    await close();
    await mock.close();
  }
});

test('在线模型返回无法解析的纪要 JSON 时回退本地引擎', async () => {
  const mock = await startMockLlm((req, res, body) => {
    if ((body?.messages?.[0]?.content || '').includes('专业的会议纪要助理')) {
      sendCompletion(res, '抱歉，我今天不想输出 JSON。');
    } else {
      sendCompletion(res, '在线回复');
    }
  });
  const { base, close } = await startApp({
    llmBaseUrl: `${mock.base}/v1/chat/completions`, // 已带完整路径时不再重复拼接
    llmApiKey: 'k',
    llmModel: 'm',
  });
  try {
    const client = new Client(base);
    await client.post('/api/auth/demo', { username: 'linzhixia' });
    const group = (await client.get('/api/conversations')).data.conversations.find((c) => c.title === '产品研发小组');
    const res = await client.post(`/api/conversations/${group.id}/summaries`, { scope: '7d' });
    assert.equal(res.status, 201);
    assert.equal(res.data.summary.engine, 'local');
    assert.equal(res.data.summary.rangeLabel, '最近 7 天');
    assert.equal(res.data.summary.title, '产品研发小组 · 聊天纪要');
    assert.equal(mock.requests[0].url, '/v1/chat/completions');
  } finally {
    await close();
    await mock.close();
  }
});
