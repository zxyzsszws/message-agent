import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 5000, interval = 20 } = {}) {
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
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { status: res.status, data, text };
  }
  get(path) { return this.raw('GET', path); }
  post(path, body = {}) { return this.raw('POST', path, body); }
}

async function startMockLlm(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let body = null;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    handler(req, res, body, requests.length);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise((r) => server.close(r)) };
}

function sendCompletion(res, content, toolCalls = null) {
  const message = { role: 'assistant', content };
  if (toolCalls) message.tool_calls = toolCalls;
  const payload = JSON.stringify({
    id: 'chatcmpl-mock',
    object: 'chat.completion',
    choices: [{ index: 0, message, finish_reason: toolCalls ? 'tool_calls' : 'stop' }],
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

test('在线模型原生 tool_calls 循环：强制覆盖伪造 userId、拦截越权会话与幻觉引用', async () => {
  let c006MsgId = null;
  let roundCounter = 0;
  const mock = await startMockLlm((req, res, body) => {
    roundCounter += 1;
    if (roundCounter === 1) {
      sendCompletion(res, '', [
        {
          id: 'call_search_1',
          type: 'function',
          function: {
            name: 'search_messages',
            function: undefined,
            arguments: JSON.stringify({
              userId: 'U001', // 模型试图伪装成部门经理张伟
              conversationIds: ['C001', 'C006'], // C006 是陈晨未加入的政企群
              keywords: ['离线'],
              limit: 20,
            }),
          },
        },
      ]);
    } else if (roundCounter === 2) {
      // 检查工具结果里是否确实剔除了 C006
      const toolMsg = body.messages.find((m) => m.role === 'tool');
      const parsed = JSON.parse(toolMsg.content);
      assert.ok(parsed.messages.every((m) => m.conversationId !== 'C006'), '返回给模型的工具结果不得包含 C006 消息');
      assert.ok(parsed.deniedConversationIds.includes('C006'));
      sendCompletion(
        res,
        `根据检索到的原始消息，北站汇聚点出现站点离线告警（来源：[MA002358]）。另引用一条我编造的编号 [MA099999] 和未授权消息 [${c006MsgId}]。`,
      );
    } else {
      sendCompletion(res, 'ok');
    }
  });

  const { app, base, close } = await startApp({
    llmBaseUrl: `${mock.base}/v1`,
    llmApiKey: 'test-secret-key',
    llmModel: 'mock-agent-model',
    llmTimeoutMs: 3000,
  });
  try {
    c006MsgId = app.store.db.prepare("SELECT id FROM messages WHERE conversation_id = 'C006' ORDER BY seq LIMIT 1").get().id;
    const client = new Client(base);
    const login = await client.post('/api/auth/demo', { username: 'chenchen' }); // 陈晨 U006
    assert.equal(login.data.mode, 'llm');
    assert.equal(login.data.llmEnabled, true);
    assert.equal(login.data.model, 'mock-agent-model');
    assert.equal(login.data.skills.length, 6);

    const res = await client.post('/api/agent/query', { query: '帮我查一下北站离线相关消息' });
    assert.equal(res.status, 200);
    assert.equal(res.data.engine, 'llm');
    assert.match(res.data.markdown, /MA002358/);
    assert.ok(res.data.citationIds.includes('MA002358'));
    assert.ok(!res.data.citationIds.includes('MA099999'), '模型编造的 MA099999 必须被过滤');
    assert.ok(!res.data.citationIds.includes(c006MsgId), '无权限的 C006 消息编号必须被拦截');

    const toolTrace = res.data.trace.find((t) => t.type === 'tool' && t.tool === 'search_messages');
    assert.ok(toolTrace);
    assert.equal(toolTrace.args.userId, 'U006', '工具入参中的 userId 必须被强制覆盖为服务端登录用户 U006');
    assert.match(toolTrace.securityNote || '', /U001|强制纠正/);
    assert.ok(res.data.trace.some((t) => t.type === 'llm_decision'));

    // HTTP 请求格式校验
    assert.equal(mock.requests[0].url, '/v1/chat/completions');
    assert.equal(mock.requests[0].headers.authorization, 'Bearer test-secret-key');
    assert.equal(mock.requests[0].body.model, 'mock-agent-model');
    assert.ok(mock.requests[0].body.tools.some((t) => t.function.name === 'run_skill'));
    assert.ok(mock.requests[0].body.tools.some((t) => t.function.name === 'search_messages'));
    // 发给模型的工具结果中不含 C006 消息正文
    assert.ok(!JSON.stringify(mock.requests[1].body.messages.find((m) => m.role === 'tool')?.content || '').includes('"conversationId":"C006"'));
  } finally {
    await close();
    await mock.close();
  }
});

test('在线模型调用 run_skill 技能工具与 JSON-in-content 工具调用兼容', async () => {
  const states = { runSkillDone: false, jsonToolDone: false };
  const mock = await startMockLlm((req, res, body) => {
    const userText = JSON.stringify(body.messages.filter((m) => m.role === 'user').slice(0, 1).map((m) => m.content));
    if (userText.includes('事件Skill')) {
      if (!states.runSkillDone) {
        states.runSkillDone = true;
        sendCompletion(res, '', [
          {
            id: 'call_skill_1',
            type: 'function',
            function: { name: 'run_skill', arguments: JSON.stringify({ skill: 'event_progress', query: '分析 YS-1108-01 在 11月8日 的进展' }) },
          },
        ]);
      } else {
        sendCompletion(res, '事件 YS-1108-01 由地铁施工挖断光缆引起，当日已完成全部 17 个站点恢复 [MA002358]。');
      }
    } else if (userText.includes('JSON工具')) {
      if (!states.jsonToolDone) {
        states.jsonToolDone = true;
        sendCompletion(res, '{"tool":"search_messages","arguments":{"userId":"U001","keywords":["临港"],"limit":5}}');
      } else {
        sendCompletion(res, '已通过工具检索到临港相关讨论。');
      }
    } else {
      sendCompletion(res, 'ok');
    }
  });

  const { base, close } = await startApp({ llmBaseUrl: mock.base, llmApiKey: 'k', llmModel: 'm' });
  try {
    const client = new Client(base);
    await client.post('/api/auth/demo', { username: 'zhangwei' });

    // baseUrl 无 /v1 时自动拼接 /chat/completions
    const r1 = await client.post('/api/agent/query', { query: '事件Skill：分析 YS-1108-01 在11月8日的处理进展' });
    assert.equal(r1.status, 200);
    assert.equal(r1.data.engine, 'llm');
    assert.equal(r1.data.structured.kind, 'event_progress', 'run_skill 的结构化结果保留供前端卡片展示');
    assert.ok(r1.data.structured.timeline.length > 5);
    assert.ok(r1.data.trace.some((t) => t.type === 'llm_decision' && t.calls?.some((c) => c.name === 'run_skill')));
    assert.equal(mock.requests[0].url, '/chat/completions');

    const r2 = await client.post('/api/agent/query', { query: 'JSON工具：查一下临港相关的消息' });
    assert.equal(r2.status, 200);
    const t = r2.data.trace.find((x) => x.type === 'tool' && x.tool === 'search_messages');
    assert.ok(t, 'JSON 字符串形式的工具调用也应被解析执行');
    assert.equal(t.args.userId, 'U001');
  } finally {
    await close();
    await mock.close();
  }
});

test('在线模型故障自动降级本地引擎，并在报告与聊天回复中明确提示', async () => {
  const mock = await startMockLlm((req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'mock upstream down' } }));
  });
  const { base, close } = await startApp({
    llmBaseUrl: `${mock.base}/v1/chat/completions`,
    llmApiKey: 'k',
    llmModel: 'm',
    llmTimeoutMs: 2000,
  });
  try {
    const client = new Client(base);
    await client.post('/api/auth/demo', { username: 'limin' });
    const r = await client.post('/api/agent/query', { query: '总结网络故障应急处置群最近 7 天' });
    assert.equal(r.status, 200);
    assert.equal(r.data.engine, 'local');
    assert.equal(r.data.llmFallback, true);
    assert.match(r.data.markdown, /在线模型暂时不可用/);
    assert.ok(r.data.trace.some((t) => t.type === 'llm_fallback'));
    assert.equal(r.data.reportId != null, true);
    assert.equal(mock.requests[0].url, '/v1/chat/completions');

    // 群聊中 @AI 触发回复（注意排除伪造其他群消息）
    const botConv = (await client.get('/api/conversations')).data.conversations.find((c) => c.isBot);
    const before = (await client.get(`/api/conversations/${botConv.id}/messages?limit=100`)).data.messages.length;
    const sent = await client.post(`/api/conversations/${botConv.id}/messages`, { content: '帮我总结网络运行监控群最近 3 天' });
    assert.equal(sent.status, 201);
    const reply = await waitFor(async () => {
      const msgs = (await client.get(`/api/conversations/${botConv.id}/messages?limit=100`)).data.messages;
      return msgs.filter((m) => m.senderIsBot).at(-1)?.seq > (before ? msgs[before - 1]?.seq || 0 : 0) ? msgs.filter((m) => m.senderIsBot).at(-1) : null;
    });
    assert.ok(reply);
    assert.ok(reply.runId);
    assert.match(reply.content, /在线模型暂时不可用/);
  } finally {
    await close();
    await mock.close();
  }
});

test('SSE agent:progress 事件仅推送给发起分析的用户本人', async () => {
  const { app, base, close } = await startApp({});
  try {
    const cc = new Client(base);
    const zw = new Client(base);
    await cc.post('/api/auth/demo', { username: 'chenchen' });
    await zw.post('/api/auth/demo', { username: 'zhangwei' });

    async function listen(c) {
      const controller = new AbortController();
      const res = await fetch(`${base}/api/events`, { headers: { Cookie: c.cookie }, signal: controller.signal });
      let text = '';
      const reader = res.body.getReader();
      const pump = (async () => {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            text += new TextDecoder().decode(value, { stream: true });
          }
        } catch { /* abort */ }
      })();
      await waitFor(() => text.includes('event: presence'));
      return { getText: () => text, stop: async () => { controller.abort(); await pump; } };
    }

    const sCc = await listen(cc);
    const sZw = await listen(zw);
    const r = await cc.post('/api/agent/query', { query: '分析 YS-1108-01 的处理进展' });
    assert.equal(r.status, 200);
    await sleep(60);
    assert.ok(sCc.getText().includes('event: agent:progress'), '发起人收到进度事件');
    assert.ok(!sZw.getText().includes('event: agent:progress'), '其他用户不能收到他人智能体运行进度');
    await sCc.stop();
    await sZw.stop();
    void app;
  } finally {
    await close();
  }
});
