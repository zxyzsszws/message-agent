import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.mjs';
import { createStore } from '../server/db.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 5000, interval = 20 } = {}) {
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

const bj = (str) => new Date(`${str}+08:00`).getTime();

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
    return { status: res.status, data, text, headers: res.headers };
  }
  get(path) { return this.raw('GET', path); }
  post(path, body = {}) { return this.raw('POST', path, body); }
  put(path, body = {}) { return this.raw('PUT', path, body); }
  del(path) { return this.raw('DELETE', path); }
}

let app;
let base;
const clients = {};

async function demoLogin(username) {
  const c = new Client(base);
  const res = await c.post('/api/auth/demo', { username });
  assert.equal(res.status, 200, `demo login failed for ${username}: ${JSON.stringify(res.data)}`);
  return c;
}

before(async () => {
  const silent = { log() {}, warn() {}, error() {} };
  app = createApp({ dbPath: ':memory:', agentDelayMs: 10, logger: silent });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;
  for (const [key, uname] of Object.entries({
    zw: 'zhangwei', lm: 'limin', cc: 'chenchen', hwb: 'huangbo', wj: 'wangjing',
    zy: 'zhaoqiang', xm: 'sunyue', ly: 'liyang', zhao: 'zhaomin', cq: 'chenqiang',
  })) {
    clients[key] = await demoLogin(uname);
  }
});

after(async () => {
  await app.waitForIdle();
  app.closeSse();
  await new Promise((resolve) => app.server.close(resolve));
  app.store.close();
});

test('数据集导入完整：20 用户、16 业务会话、10000 条消息与角色信息', async () => {
  const anon = new Client(base);
  const demos = await anon.get('/api/auth/demo-accounts');
  assert.equal(demos.status, 200);
  assert.equal(demos.data.accounts.length, 20);
  assert.equal(demos.data.accounts.filter((a) => a.status === 1).length, 19);
  assert.ok(demos.data.accounts.every((a) => !('password_hash' in a) && !('passwordHash' in a)));
  assert.equal(demos.data.demoPassword, '123456');
  assert.equal(demos.data.accounts.find((a) => a.username === 'wubin').status, 0);

  const health = await anon.get('/api/health');
  assert.equal(health.data.dataset.messageCount, 10000);
  assert.equal(health.data.dataset.conversationCount, 16);
  assert.equal(health.data.skills, 6);

  const users = (await clients.zw.get('/api/users')).data.users;
  const liMin = users.find((u) => u.username === 'limin');
  assert.equal(liMin.displayName, '李敏');
  assert.equal(liMin.department, '云网运营部');
  assert.equal(liMin.position, '运维主管');
  assert.equal(liMin.role, '运维人员');
  assert.equal(liMin.leaderId, 'U001');
});

test('认证安全：停用账号不可密码/一键登录、登出与错误密码拒绝、会话校验状态', async () => {
  const anon = new Client(base);
  assert.equal((await anon.post('/api/auth/login', { username: 'zhangwei', password: 'bad' })).status, 401);
  const badDemo = await anon.post('/api/auth/demo', { username: 'wubin' });
  assert.equal(badDemo.status, 403);
  assert.match(badDemo.data.error, /停用/);
  const badPw = await anon.post('/api/auth/login', { username: 'wubin', password: '123456' });
  assert.equal(badPw.status, 403);
  assert.match(badPw.data.error, /停用/);

  // 停用用户不能被发起私聊
  const directInactive = await clients.zw.post('/api/conversations/direct', { userId: 'U019' });
  assert.equal(directInactive.status, 403);
  assert.match(directInactive.data.error, /停用/);

  // 会话中途被停用也会立刻失效
  const tmp = await demoLogin('wangfang');
  app.store.db.prepare("UPDATE users SET status = 0 WHERE username = 'wangfang'").run();
  assert.equal((await tmp.get('/api/conversations')).status, 401);
  app.store.db.prepare("UPDATE users SET status = 1 WHERE username = 'wangfang'").run();

  const out = await clients.ly.post('/api/auth/logout');
  assert.equal(out.status, 200);
  assert.equal((await clients.ly.get('/api/conversations')).status, 401);
  clients.ly = await demoLogin('liyang');
});

test('权限边界：按会话成员限定范围，管理人员也不能看他人单聊', async () => {
  const zwConvs = (await clients.zw.get('/api/conversations')).data.conversations;
  const ccConvs = (await clients.cc.get('/api/conversations')).data.conversations;
  const zwGroups = zwConvs.filter((c) => c.type === 'group' && !c.isBot);
  const lmGroups = (await clients.lm.get('/api/conversations')).data.conversations.filter((c) => c.type === 'group' && !c.isBot);
  const ccGroups = ccConvs.filter((c) => c.type === 'group' && !c.isBot);
  assert.equal(zwGroups.length, 5, '张伟 U001 在 C001/C002/C003/C005/C006，不在传输维护协同群 C004');
  assert.ok(!zwGroups.some((g) => g.id === 'C004'));
  assert.equal((await clients.zw.get('/api/conversations/C004/messages')).status, 404, '张伟未加入 C004 也不能查看 C004');
  assert.equal(lmGroups.length, 6, '李敏 U002 在全部 6 个业务群');
  assert.equal(ccGroups.length, 4, '陈晨在群名单：仅 C001/C003/C004/C005');
  assert.ok(!ccConvs.some((c) => c.id === 'C006'));
  assert.ok(!ccConvs.some((c) => c.id === 'C007'), '陈晨不在 U001-U002 单聊 C007 中');

  assert.equal((await clients.cc.get('/api/conversations/C006/messages')).status, 404);
  assert.equal((await clients.cc.post('/api/conversations/C006/messages', { content: '越权' })).status, 404);

  // C016 是 赵敏 U017 ↔ 李敏 U002 单聊；赵敏领导陈强 U020 不在其中
  assert.equal((await clients.zhao.get('/api/conversations/C016/messages')).status, 200);
  assert.equal((await clients.cq.get('/api/conversations/C016/messages')).status, 404, '部门经理也不能读取下属与他人的单聊');
  assert.equal((await clients.cq.get('/api/messages/MA000001/context')).status, 200, '陈强在 C001 内可见群消息');
  // 找一条 C016 消息验证消息级上下文接口也拦截领导
  const directMsg = (await clients.zhao.get('/api/conversations/C016/messages?limit=5')).data.messages[0];
  assert.equal((await clients.cq.get(`/api/messages/${directMsg.id}/context`)).status, 404);

  // 显式请求越权会话时，智能体自动剔除，不返回其消息与标题细节
  const cross = await clients.cq.post('/api/agent/query', {
    query: '看看 C016 单聊里说了什么',
    conversationIds: ['C016', 'C006'],
    skill: 'free_qa',
  });
  assert.equal(cross.status, 200);
  assert.ok(cross.data.permission.deniedConversationIds.includes('C016'));
  assert.ok(!cross.data.citations.some((c) => c.conversationId === 'C016' || c.conversationId === 'C006'));
  const crossTrace = cross.data.trace.find((t) => t.type === 'permission');
  assert.ok(crossTrace && crossTrace.permission.deniedConversationIds.includes('C016'));

  // 群昵称「李主管」与真实姓名均能被 @ 检索识别
  const mentionByNick = await app.store.searchMessagesForUser('U002', { mentionedUserId: 'U002', conversationIds: ['C001'], limit: 10 });
  assert.ok(mentionByNick.totalMatched > 0);
});

test('退群成员（黄博 C001 11-25 18:00 / 刘洋 C004 11-19 16:00）：仅可见在群期间消息且禁言', async () => {
  const hwbConv = (await clients.hwb.get('/api/conversations')).data.conversations.find((c) => c.id === 'C001');
  assert.ok(hwbConv.isExMember);
  assert.equal(hwbConv.canPost, false);
  assert.ok(hwbConv.leftAt > 0);

  const page = (await clients.hwb.get('/api/conversations/C001/messages?limit=100')).data.messages;
  assert.equal(page.length, 100);
  assert.ok(page.every((m) => m.createdAt >= hwbConv.joinedAt && m.createdAt <= hwbConv.leftAt));
  assert.ok(page.every((m) => m.createdAt <= bj('2026-11-25T18:00:00')));

  // 指定退出后的时间范围检索：在群窗口外消息全部被过滤且给出过滤计数
  const search = await clients.hwb.get(
    `/api/search/messages?conversationIds=C001&startTime=${bj('2026-11-20T00:00:00')}&endTime=${bj('2026-11-30T23:59:59')}&limit=100`,
  );
  assert.equal(search.status, 200);
  assert.ok(search.data.membershipFilteredCount > 0, '应记录被退群时间窗过滤的消息数');
  assert.ok(search.data.messages.length > 0);
  assert.ok(search.data.messages.every((m) => m.createdAt <= hwbConv.leftAt));

  // 通过 around 定位退群后的消息编号也不返回其内容
  const afterExitMsg = app.store.db.prepare("SELECT id, seq, created_at FROM messages WHERE conversation_id = 'C001' AND created_at > ? ORDER BY seq ASC LIMIT 1").get(hwbConv.leftAt);
  const around = await clients.hwb.get(`/api/conversations/C001/messages?around=${afterExitMsg.id}&limit=20`);
  assert.ok(!around.data.messages.some((m) => m.createdAt > hwbConv.leftAt));
  assert.equal((await clients.hwb.get(`/api/messages/${afterExitMsg.id}/context`)).status, 404);

  // 退群后禁止发言与拉人
  assert.equal((await clients.hwb.post('/api/conversations/C001/messages', { content: '退群后发言' })).status, 403);
  assert.equal((await clients.hwb.post('/api/conversations/C001/members', { userId: 'U014' })).status, 403);

  // U007 刘洋退群 2026-11-19 16:00
  const liuyang = await demoLogin('liuyang');
  const liuPage = (await liuyang.get('/api/conversations/C004/messages?limit=100')).data.messages;
  assert.ok(liuPage.every((m) => m.createdAt <= bj('2026-11-19T16:00:00')));
  assert.equal((await liuyang.post('/api/conversations/C004/messages', { content: '测试' })).status, 403);
});

test('IM 基础：幂等发送、SSE 实时、未读、群主权限与 @AI 回复关联运行记录', async () => {
  // 赵敏 U017 与 陈强 U020 已有单聊 C015；用李阳 U014 与 王芳 U015 建一个新私聊
  const ly = clients.ly; // 已重新登录
  const meLy = (await ly.get('/api/auth/me')).data.user;
  assert.equal(meLy.id, 'U014');
  const meSy = (await clients.xm.get('/api/auth/me')).data.user; // 孙悦 U013

  const controller = new AbortController();
  const sseRes = await fetch(`${base}/api/events`, { headers: { Cookie: clients.xm.cookie }, signal: controller.signal });
  assert.equal(sseRes.status, 200);
  let sseText = '';
  const reader = sseRes.body.getReader();
  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseText += new TextDecoder().decode(value, { stream: true });
      }
    } catch { /* aborted */ }
  })();
  await waitFor(() => sseText.includes('event: presence'));

  const d = await ly.post('/api/conversations/direct', { userId: meSy.id });
  assert.ok(d.status === 201 || d.status === 200);
  const dcId = d.data.conversation.id;

  const m1 = await ly.post(`/api/conversations/${dcId}/messages`, { content: '你好孙悦，这条测试幂等', clientId: 'cid-test-1' });
  assert.equal(m1.status, 201);
  assert.equal(typeof m1.data.message.id, 'string');
  assert.equal(typeof m1.data.message.seq, 'number');
  const m1dup = await ly.post(`/api/conversations/${dcId}/messages`, { content: '你好孙悦，这条测试幂等', clientId: 'cid-test-1' });
  assert.equal(m1dup.status, 200);
  assert.equal(m1dup.data.duplicate, true);

  await waitFor(() => sseText.includes('cid-test-1') || sseText.includes('你好孙悦，这条测试幂等'));
  const syConvs = (await clients.xm.get('/api/conversations')).data.conversations;
  assert.ok(syConvs.find((c) => c.id === dcId).unread >= 1);
  await clients.xm.post(`/api/conversations/${dcId}/read`, {});
  const syAfter = (await clients.xm.get('/api/conversations')).data.conversations;
  assert.equal(syAfter.find((c) => c.id === dcId).unread, 0);

  // 新建群：普通成员不能拉人，群主可以
  const g = await ly.post('/api/conversations/group', { name: '项目联调临时群', memberIds: [meSy.id, 'U015'] });
  assert.equal(g.status, 201);
  const gId = g.data.conversation.id;
  assert.equal((await clients.xm.post(`/api/conversations/${gId}/members`, { userId: 'U016' })).status, 403);
  assert.equal((await ly.post(`/api/conversations/${gId}/members`, { userId: 'U016' })).status, 200);
  controller.abort();
  await pump;

  // 与 AI 助手私聊（无需 @）触发回复并携带 runId
  const botConv = (await ly.get('/api/conversations')).data.conversations.find((c) => c.isBot);
  assert.ok(botConv, '每个用户都有 AI 助手会话');
  const beforeCount = (await ly.get(`/api/conversations/${botConv.id}/messages?limit=100`)).data.messages.length;
  const sent = await ly.post(`/api/conversations/${botConv.id}/messages`, { content: '你能做什么？' });
  assert.equal(sent.status, 201);
  const reply = await waitFor(async () => {
    const msgs = (await ly.get(`/api/conversations/${botConv.id}/messages?limit=100`)).data.messages;
    return msgs.find((m) => m.senderIsBot && !msgs.slice(0, beforeCount).some((x) => x.id === m.id)) || null;
  });
  assert.ok(reply.runId, 'AI 回复气泡应关联 runId');
  assert.match(reply.content, /云网智能助手/);
  assert.equal((await ly.get(`/api/agent/runs/${reply.runId}`)).status, 200);
});

test('智能体运行记录与报告私有性：他人查看 run/report/export 一律 404', async () => {
  const r = await clients.cc.post('/api/agent/query', { query: '分析 YS-1108-01 在 11月8日 的处理进展' });
  assert.equal(r.status, 200);
  const { runId, reportId, trace, citations } = r.data;
  assert.ok(runId && reportId);
  assert.ok(Array.isArray(trace) && trace.length >= 5);
  assert.ok(trace.some((t) => t.type === 'intent'));
  assert.ok(trace.some((t) => t.type === 'permission'));
  assert.ok(trace.some((t) => t.type === 'resolve_original'));
  const toolSteps = trace.filter((t) => t.type === 'tool');
  assert.ok(toolSteps.length >= 2);
  assert.ok(toolSteps.every((t) => typeof t.durationMs === 'number' && t.args.userId === 'U006' && t.resultSummary));

  // 陈晨未加入 C006，引用里绝不能出现 C006 消息；时间线全部发生在 11月8日
  assert.ok(citations.length > 0);
  assert.ok(citations.every((c) => c.conversationId !== 'C006'));
  assert.ok(r.data.structured.timeline.length >= 8);
  assert.ok(r.data.structured.timeline.every((t) => t.timeLabel.includes('11月8日')));
  assert.ok(!r.data.structured.timeline.some((t) => t.text.includes('仓库可登录')), '物流园 C006 14:50 不应泄露给不在该群的陈晨');
  assert.match(r.data.structured.rootCause, /挖断/);

  assert.equal((await clients.cc.get(`/api/agent/runs/${runId}`)).status, 200);
  assert.equal((await clients.zw.get(`/api/agent/runs/${runId}`)).status, 404, '即使部门经理也不能看他人运行轨迹');
  assert.equal((await clients.cc.get(`/api/summaries/${reportId}`)).status, 200);
  assert.equal((await clients.zw.get(`/api/summaries/${reportId}`)).status, 404);
  assert.equal((await clients.zw.get(`/api/reports/${reportId}`)).status, 404);
  assert.equal((await clients.zw.get(`/api/summaries/${reportId}/export`)).status, 404);
  assert.equal((await clients.zw.del(`/api/summaries/${reportId}`)).status, 404);

  const md = await clients.cc.get(`/api/summaries/${reportId}/export`);
  assert.equal(md.status, 200);
  assert.match(md.headers.get('content-type'), /text\/markdown/);
  assert.match(md.headers.get('content-disposition'), /attachment/);
  assert.ok(md.text.includes(runId));

  const myRuns = (await clients.cc.get('/api/agent/runs')).data;
  assert.ok(myRuns.runs.some((x) => x.runId === runId));
  assert.ok(!myRuns.runs.some((x) => x.userId !== 'U006'));

  // 管理人员统计接口仅提供次数聚合，不含他人提问内容
  const mgrStats = await clients.zw.get('/api/agent/stats');
  assert.ok(mgrStats.data.stats.platformAggregate);
  assert.equal(typeof mgrStats.data.stats.platformAggregate.totalCalls, 'number');
  assert.ok(!('prompts' in mgrStats.data.stats.platformAggregate));
  assert.equal(clients.cc && (await clients.cc.get('/api/agent/stats')).data.stats.platformAggregate, undefined, '非管理人员不返回平台聚合看板');
});

test('事件进展场景：YS-1109 根因未确认、不承诺恢复时间；YS-1108-01 汇总稿转发时间不误用', async () => {
  const r = await clients.zw.post('/api/agent/query', { query: '分析 YS-1109 的最新状态和根因' });
  assert.equal(r.status, 200);
  assert.equal(r.data.skill, 'event_progress');
  const label = r.data.structured.statusBanner.label;
  assert.match(label, /未闭环|根因未确认/);
  assert.match(r.data.structured.rootCause, /原判断证据不足|根因未确认/);
  assert.match(r.data.markdown, /不能.{0,8}承诺恢复时间/);
  assert.ok(r.data.structured.timeline.some((t) => t.text.includes('低负载') || t.text.includes('证据不足')));
  // 11月30日 18:05/18:40 的根因未明与回访约束必须在时间线末尾（不能被旧汇总稿盖住）
  const lastText = r.data.structured.timeline.at(-1).text;
  assert.ok(/根因|承诺|回访/.test(lastText));

  // 指定 11月8日 时汇总稿（11月10日发出）里的 11月8日 里程碑仍然被找到，11月9/10日的不混入
  const nov8 = await clients.zw.post('/api/agent/query', { query: '分析 YS-1108-01 在 11月8日 的处理进展' });
  assert.ok(nov8.data.structured.timeline.length >= 10);
  assert.ok(nov8.data.structured.timeline.every((t) => t.createdAt >= bj('2026-11-08T00:00:00') && t.createdAt <= bj('2026-11-08T23:59:59')));
  assert.ok(nov8.data.structured.timeline.some((t) => t.text.includes('17站全在线') || t.text.includes('全部在线') || t.text.includes('17个站点') || t.text.includes('确认17站') || t.text.includes('17站')));
  assert.ok(nov8.data.citations.every((c) => !c.timeLabel.startsWith('2026-11-09') && !c.timeLabel.startsWith('2026-11-10')) || nov8.data.structured.timeline.every((t) => t.createdAt <= bj('2026-11-08T23:59:59')));
});

test('待办事项提取：相对时间按消息发送时间锚定、多人拆分、跨月进位与约束保留', async () => {
  // 李敏 U002 在全部 6 个业务群，可在一次查询中覆盖 11月30日 各群典型分工
  const r = await clients.lm.post('/api/agent/query', {
    query: '提取 11月30日 的待办事项',
    skill: 'todo_extraction',
    conversationIds: ['C001', 'C002', 'C003', 'C004', 'C005', 'C006'],
  });
  assert.equal(r.status, 200);

  // 对比：张伟未加入 C004，若显式传 C004 会被拒绝且无法提取 MA009846 赵强→周明 的 C004 消息
  const zwCross = await clients.zw.post('/api/agent/query', {
    query: '提取 11月30日 的待办事项',
    skill: 'todo_extraction',
    conversationIds: ['C001', 'C004'],
  });
  assert.ok(zwCross.data.permission.deniedConversationIds.includes('C004'));
  assert.ok(!zwCross.data.structured.todos.some((t) => t.sourceMessageIds.includes('MA009846')));
  assert.equal(r.data.skill, 'todo_extraction');
  const todos = r.data.structured.todos;
  const findByOwner = (oid) => todos.filter((t) => t.ownerId === oid);

  // MA009629 青湖简报：今天14点前 -> 11月30日 14:00
  const briefing = todos.find((t) => t.sourceMessageIds.includes('MA009629'));
  assert.ok(briefing, '应提取到青湖专线简报任务');
  assert.equal(briefing.ownerId, 'U002');
  assert.equal(briefing.dueTime, bj('2026-11-30T14:00:00'));
  assert.ok(briefing.constraints.some((c) => c.includes('影响范围') || c.includes('恢复时间')));

  // MA009846 新城审批：12月1日上午 -> 12月1日 12:00 口径
  const xm = todos.find((t) => t.sourceMessageIds.includes('MA009846'));
  assert.ok(xm);
  assert.equal(xm.ownerId, 'U010');
  assert.equal(xm.dueTime, bj('2026-12-01T12:00:00'));

  // MA009912 跨月「3日汇总」-> 12月3日，李敏运维章节 12月2日 12:00
  const wj3 = todos.find((t) => t.sourceMessageIds.includes('MA009912') && t.ownerId === 'U004');
  assert.ok(wj3, 'MA009912 应单独拆出王静 3日汇总');
  assert.equal(wj3.dueTime, bj('2026-12-03T23:59:59.999'));
  const lmChapter = todos.find((t) => t.sourceMessageIds.includes('MA009912') && t.ownerId === 'U002');
  assert.ok(lmChapter);
  assert.equal(lmChapter.dueTime, bj('2026-12-02T12:00:00'));

  // MA009945 多人分工拆分为李阳与王芳两条独立任务
  const lyTask = todos.find((t) => t.sourceMessageIds.includes('MA009945') && t.ownerId === 'U014');
  const wfTask = todos.find((t) => t.sourceMessageIds.includes('MA009945') && t.ownerId === 'U015');
  assert.ok(lyTask && wfTask, '李阳和王芳必须拆分成两条独立任务');
  assert.notEqual(lyTask.task, wfTask.task);
  assert.equal(lyTask.dueTime, bj('2026-12-02T23:59:59.999'));

  // 陈晨分时数据 MA009973 + MA009977 合并并双来源溯源
  const ccTasks = findByOwner('U006').filter((t) => t.task.includes('分时'));
  assert.equal(ccTasks.length, 1, '同一负责人同一交付物的临近重复提醒应合并为一条');
  assert.equal(ccTasks[0].dueTime, bj('2026-12-01T10:00:00'));
  assert.ok(ccTasks[0].sourceMessageIds.includes('MA009973'));
  assert.ok(ccTasks[0].sourceMessageIds.includes('MA009977'));

  // 赵敏回访约束：别承诺恢复时间
  const zm = todos.find((t) => t.sourceMessageIds.includes('MA009989'));
  assert.ok(zm);
  assert.equal(zm.ownerId, 'U017');
  assert.equal(zm.dueTime, bj('2026-12-01T11:00:00'));
  assert.ok(zm.constraints.some((c) => c.includes('承诺')));

  // 徐杰资源底稿约束：没核实的保留缺失标记
  const xj = todos.find((t) => t.sourceMessageIds.includes('MA009957'));
  assert.ok(xj);
  assert.equal(xj.ownerId, 'U012');
  assert.ok(xj.constraints.some((c) => c.includes('缺失标记') || c.includes('没核实')));

  // 与我相关筛选不会越权看别人不可见会话：陈晨提取“我的待办”只含自己 owner
  const mine = await clients.cc.post('/api/agent/query', { query: '提取我的待办事项', skill: 'todo_extraction' });
  assert.ok(mine.data.structured.todos.every((t) => t.ownerId === 'U006'));
});

test('追问机制：仅改格式复用证据不重取；改日期/范围重新检索', async () => {
  const baseRun = await clients.zw.post('/api/agent/query', { query: '分析 YS-1108-01 在 11月8日 的处理进展' });
  const runId = baseRun.data.runId;

  const short = await clients.zw.post('/api/agent/query', { query: '再简短一点', contextRunId: runId });
  assert.equal(short.status, 200);
  assert.equal(short.data.reusedEvidence, true);
  assert.equal(short.data.followUpType, 'format');
  assert.equal(short.data.trace.filter((t) => t.type === 'tool' && t.tool === 'search_messages').length, 0, '格式追问不得重新调用 search_messages');
  assert.ok(short.data.trace.some((t) => t.type === 'evidence_reuse'));
  assert.ok(short.data.markdown.length < baseRun.data.markdown.length);

  const table = await clients.zw.post('/api/agent/query', { query: '换成表格', contextRunId: runId });
  assert.equal(table.data.reusedEvidence, true);
  assert.ok(table.data.markdown.includes('| 时间 | 阶段 |'));

  const nov9 = await clients.zw.post('/api/agent/query', { query: '那11月9日呢', contextRunId: runId });
  assert.equal(nov9.data.reusedEvidence, false);
  assert.equal(nov9.data.followUpType, 'refetch');
  assert.ok(nov9.data.trace.filter((t) => t.type === 'tool' && t.tool === 'search_messages').length >= 1, '日期变化必须重新检索');
  assert.match(nov9.data.range.label, /11月9日/);
  assert.ok(nov9.data.structured.timeline.every((t) => t.createdAt >= bj('2026-11-09T00:00:00') && t.createdAt <= bj('2026-11-09T23:59:59')));

  // 他人不可通过 contextRunId 继承别人的历史分析
  const otherReuse = await clients.cc.post('/api/agent/query', { query: '再简短一点', contextRunId: runId });
  assert.equal(otherReuse.status, 404);
});

test('自定义快捷指令：默认 5 条、点填内容、重名冲突提示与属主隔离', async () => {
  const init = await clients.zw.get('/api/shortcuts');
  assert.equal(init.status, 200);
  assert.equal(init.data.shortcuts.length, 5);

  const c1 = await clients.zw.post('/api/shortcuts', { name: '晨会三问', prompt: '总结昨晚到现在的故障与待办', skillHint: 'group_summary' });
  assert.equal(c1.status, 201);
  const id = c1.data.shortcut.id;

  const dup = await clients.zw.post('/api/shortcuts', { name: '晨会三问', prompt: '另一条内容' });
  assert.equal(dup.status, 409);
  assert.match(dup.data.error, /指令名称已存在|重名/);

  const dupDefault = await clients.zw.post('/api/shortcuts', { name: '群聊重点总结', prompt: 'x' });
  assert.equal(dupDefault.status, 409);

  // 其他用户可以有同名快捷指令（隔离），但不能改/删我的
  const otherSame = await clients.lm.post('/api/shortcuts', { name: '晨会三问', prompt: '李敏自己的版本' });
  assert.equal(otherSame.status, 201);
  assert.equal((await clients.lm.put(`/api/shortcuts/${id}`, { name: '改名', prompt: 'x' })).status, 404);
  assert.equal((await clients.lm.del(`/api/shortcuts/${id}`)).status, 404);

  const renameConflict = await clients.zw.put(`/api/shortcuts/${id}`, { name: '我的待办清单', prompt: 'x' });
  assert.equal(renameConflict.status, 409);
  const updateOk = await clients.zw.put(`/api/shortcuts/${id}`, { name: '晨会四问', prompt: '更新后的正文' });
  assert.equal(updateOk.status, 200);
  assert.equal(updateOk.data.shortcut.prompt, '更新后的正文');
  assert.equal((await clients.zw.del(`/api/shortcuts/${id}`)).status, 200);
});

test('个人工作分析与群聊总结：角色视角与可见范围约束', async () => {
  const p = await clients.zw.post('/api/agent/query', { query: '分析李敏最近 7 天的工作内容', skill: 'personal_work' });
  assert.equal(p.status, 200);
  assert.equal(p.data.skill, 'personal_work');
  assert.match(p.data.structured.title, /李敏/);
  assert.ok(p.data.structured.metrics.some((m) => Number(m.value) >= 0));
  assert.match(p.data.structured.permissionScopeNote, /不包含其私密单聊/);
  assert.ok(p.data.citations.every((c) => c.conversationId !== 'C016' && c.conversationId !== 'C010'), '陈强未加入李敏与陈晨的单聊，分析李敏时不得带出这些单聊内容');

  const g = await clients.zw.post('/api/agent/query', { query: '总结网络运行监控群最近 7 天', skill: 'group_summary' });
  assert.equal(g.status, 200);
  assert.ok(g.data.structured.sections.length >= 2);
  assert.ok(g.data.markdown.includes('决策') || g.data.markdown.includes('关键结论'));
});

test('群内 @AI：机器人以系统身份落库回复、严格锁定当前群检索且不影响服务稳定性', async () => {
  const beforeHealth = await clients.cc.get('/api/health');
  assert.equal(beforeHealth.status, 200);

  const sent = await clients.cc.post('/api/conversations/C003/messages', { content: '@云网智能助手 总结本群最近的重点结论' });
  assert.equal(sent.status, 201, `群内 @AI 发言应成功：${JSON.stringify(sent.data)}`);

  await app.waitForIdle();
  await waitFor(async () => {
    const list = await clients.cc.get('/api/conversations/C003/messages?limit=50');
    return list.data.messages.some((m) => m.senderIsBot && m.replyToMessageId === sent.data.message.id);
  }, { timeout: 6000 });

  const list = await clients.cc.get('/api/conversations/C003/messages?limit=50');
  const botReply = list.data.messages.find((m) => m.senderIsBot && m.replyToMessageId === sent.data.message.id);
  assert.ok(botReply, '群内应出现机器人回复消息');
  assert.ok(botReply.runId, '机器人回复关联 runId');
  assert.ok(!botReply.content.includes('这次分析没有顺利完成'), `机器人应正常完成群内分析而非兜底失败文案：${botReply.content.slice(0, 80)}`);

  const runRes = await clients.cc.get(`/api/agent/runs/${encodeURIComponent(botReply.runId)}`);
  assert.equal(runRes.status, 200);
  const run = runRes.data.run;
  assert.ok(run.citations.every((c) => c.conversationId === 'C003'), `群内 @AI 引用不得跨群：${[...new Set(run.citations.map((c) => c.conversationId))]}`);
  for (const t of run.trace || []) {
    if (t.type === 'tool' && Array.isArray(t.args?.conversationIds)) {
      assert.ok(t.args.conversationIds.every((id) => id === 'C003'), `工具检索会话范围应锁定 C003，实际 ${t.args.conversationIds}`);
    }
  }

  // 其他在群成员（如张伟在 C003）也能看到该机器人的回复消息
  const zwList = await clients.zw.get('/api/conversations/C003/messages?limit=50');
  assert.ok(zwList.data.messages.some((m) => m.id === botReply.id), '同群其他在群成员可见机器人回复');

  assert.equal((await clients.cc.get('/api/health')).status, 200, '群内 @AI 处理后服务保持健康');
});

test('store 单元：服务端强制身份与时间窗 SQL 约束', () => {
  const store = createStore(':memory:');
  const hwb = store.getUserRowByUsername('huangbo');
  assert.equal(hwb.id, 'U011');
  // 即使传入“全员”conversationIds，底层 SQL 也只查授权会话
  const res = store.searchMessagesForUser('U011', {
    conversationIds: ['C001', 'C006', 'C007'],
    startTime: bj('2026-11-01T00:00:00'),
    endTime: bj('2026-11-30T23:59:59'),
    limit: 50,
  });
  assert.deepEqual(res.deniedConversationIds.sort(), ['C007'], '黄博在 C001 与 C006，仅 C007 是越权请求');
  assert.ok(res.messages.every((m) => (m.conversationId === 'C001' || m.conversationId === 'C006') && (m.conversationId !== 'C001' || m.createdAt <= bj('2026-11-25T18:00:00'))));
  // 群会话 title 为原始群名；单聊会话在 permission scope 中正确计数
  const scope = store.getPermissionScope('U011');
  assert.ok(scope.rules.length >= 4);
  store.close();
});
