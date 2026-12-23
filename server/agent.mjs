import crypto from 'node:crypto';
import {
  buildDirectory,
  parseTimeRange,
  formatDateTime,
  formatDateTimeFull,
  renderStructuredMarkdown,
  extractCodes,
} from './analysis.mjs';
import { summarizeTextLocally } from './summarizer.mjs';
import { createToolExecutor, TOOL_DEFINITIONS, SKILL_TOOLS } from './tools.mjs';
import { SKILL_REGISTRY, SKILL_EXECUTORS, getSkillMeta } from './skills.mjs';
import { buildLocalSummary, toMarkdown } from './summarizer.mjs';

const SCOPE_LABELS = { '50': '最近 50 条', '7d': '最近 7 天', all: '全部消息' };

function agentError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  error.expose = true;
  return error;
}

function stripMention(text) {
  return String(text ?? '')
    .replace(/@(?:云网智能助手|智能助手|AI助手|AI\s*助手|小云|小微|AI)(?=\s|$|[，,。.!！?？:：]|[\u4e00-\u9fff])/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ───────────────────────────── 数学计算 ───────────────────────────── */

function evaluateExpression(expr) {
  const clean = expr.replace(/\s+/g, '');
  if (!clean || clean.length > 80) throw new Error('表达式为空或过长');
  const tokens = clean.match(/\d+(?:\.\d+)?|[+\-*/^()%]/g) || [];
  if (tokens.join('') !== clean) throw new Error('表达式包含不支持的内容');
  let pos = 0;
  const peek = () => tokens[pos];
  function parseExpr() {
    let value = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = tokens[pos++];
      const rhs = parseTerm();
      value = op === '+' ? value + rhs : op === '-' ? value - rhs : value;
    }
    return value;
  }
  function parseTerm() {
    let value = parseUnary();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = tokens[pos++];
      const rhs = parseUnary();
      if ((op === '/' || op === '%') && rhs === 0) throw new Error('不能除以 0');
      value = op === '*' ? value * rhs : op === '/' ? value / rhs : value % rhs;
    }
    return value;
  }
  function parseUnary() {
    if (peek() === '+') { pos += 1; return parseUnary(); }
    if (peek() === '-') { pos += 1; return -parseUnary(); }
    return parsePower();
  }
  function parsePower() {
    const base = parsePrimary();
    if (peek() === '^') { pos += 1; return base ** parseUnary(); }
    return base;
  }
  function parsePrimary() {
    if (peek() === '(') { pos += 1; const value = parseExpr(); if (peek() !== ')') throw new Error('括号不匹配'); pos += 1; return value; }
    const token = tokens[pos++];
    if (token && /^\d/.test(token)) return Number(token);
    throw new Error('表达式格式不正确');
  }
  const result = parseExpr();
  if (pos !== tokens.length) throw new Error('表达式格式不正确');
  if (!Number.isFinite(result)) throw new Error('结果不是有效数字');
  return result;
}

function extractMathExpression(text) {
  const normalized = String(text ?? '')
    .replace(/[×✕✖]/g, '*')
    .replace(/[÷／]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[％]/g, '%')
    .replace(/[＋]/g, '+');
  const candidates = normalized.match(/[0-9+\-*/().%^\s]{3,}/g) || [];
  const best = candidates
    .map((s) => s.trim())
    .filter((s) => /\d/.test(s) && /[+\-*/^%]/.test(s))
    .sort((a, b) => b.length - a.length)[0];
  return best || null;
}

function parseJsonLoose(text) {
  let s = String(text ?? '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) s = s.slice(start, end + 1);
  return JSON.parse(s);
}

function extractJsonToolCalls(content) {
  const s = String(content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (!s.startsWith('{') && !s.startsWith('[')) return [];
  let parsed;
  try {
    parsed = JSON.parse(s);
  } catch {
    return [];
  }
  const arr = Array.isArray(parsed) ? parsed : [parsed];
  const calls = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const fnName = item.tool || item.name || (item.function && item.function.name) || null;
    let args = item.arguments ?? item.args ?? item.parameters ?? (item.function && typeof item.function.arguments === 'string' ? safeParse(item.function.arguments) : item.function?.arguments);
    if (fnName && typeof fnName === 'string') {
      calls.push({ id: `call_${crypto.randomBytes(4).toString('hex')}`, name: fnName, arguments: args && typeof args === 'object' ? args : {} });
    } else if (item.skill && !item.overview) {
      const { skill, ...rest } = item;
      calls.push({ id: `call_${crypto.randomBytes(4).toString('hex')}`, name: 'run_skill', arguments: { skill, ...(rest.query ? {} : {}), ...(rest.arguments && typeof rest.arguments === 'object' ? rest.arguments : rest) } });
    }
  }
  return calls;
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return {}; }
}

/* ───────────────────────── 意图识别与追问分类 ───────────────────────── */

export function detectSkill(text, explicitSkill = null) {
  const validIds = new Set(SKILL_REGISTRY.map((s) => s.id));
  if (explicitSkill && validIds.has(explicitSkill)) {
    return { skill: explicitSkill, label: getSkillMeta(explicitSkill).label, confidence: 1, source: 'explicit', reason: `用户在界面明确选择了「${getSkillMeta(explicitSkill).name}」技能` };
  }
  const t = String(text || '').trim();
  const codes = extractCodes(t);

  if (/(?:我的|我名下|我们|部门|群里|相关)?(?:待办|任务清单|任务分工)|谁负责|谁来做|指派给|提取.{0,6}(?:任务|待办)|todo/i.test(t) && !/简报|日报|周报/.test(t)) {
    return { skill: 'todo_extraction', label: getSkillMeta('todo_extraction').label, confidence: 0.94, source: 'router', reason: '识别到「待办/任务/负责人/指派」等任务抽取意图，选择待办事项提取技能（支持按人拆分、相对截止时间换算与完成回执核对）' };
  }
  if (/(?:工作)?(?:简报|日报|周报)|汇报材料|工作汇报/.test(t)) {
    return { skill: 'work_briefing', label: getSkillMeta('work_briefing').label, confidence: 0.93, source: 'router', reason: '识别到简报/日报/周报生成诉求，选择工作简报生成技能' };
  }
  if (codes.length && !/总结.{0,4}群|群.{0,3}总结/.test(t)) {
    return { skill: 'event_progress', label: getSkillMeta('event_progress').label, confidence: 0.97, source: 'router', reason: `检测到业务/事件编号 ${codes.join('、')}，选择事件进展分析技能，回溯汇总稿背后的原始消息时间线` };
  }
  if (/(个人工作|工作分析|我的工作|工作内容|工作复盘|复盘|工作产出|工作重点|工作重心|最近.{0,4}(?:忙|做|干)什么|负责的事项|处理哪些|我.{0,12}(?:的工作|工作任务|负责什么))/.test(t) || /分析.{0,4}[\u4e00-\u9fa5]{2,3}(?:最近|本周|这周|上周).{0,8}(?:工作|事项|忙|进展)/.test(t)) {
    return { skill: 'personal_work', label: getSkillMeta('personal_work').label, confidence: 0.9, source: 'router', reason: '识别到个人或指定人员工作复盘/产出分析意图，选择个人工作分析技能' };
  }
  if (/(?:事件|故障|投诉|丢包|中断|离线).{0,6}(?:进展|时间线|根因|闭环|恢复|处理过程)|根因.{0,4}(?:查明|定位|是什么)/.test(t)) {
    return { skill: 'event_progress', label: getSkillMeta('event_progress').label, confidence: 0.86, source: 'router', reason: '识别到事件进展、根因或闭环状态分析意图，选择事件进展分析技能' };
  }
  if (/(群聊信息总结|总结.{0,12}群|群.{0,6}总结|整理.{0,10}(?:聊天记录|群聊|记录)|核心议题|群里的关键|汇总.{0,6}群)/.test(t)) {
    return { skill: 'group_summary', label: getSkillMeta('group_summary').label, confidence: 0.88, source: 'router', reason: '识别到群聊记录总结/议题梳理意图，选择群聊信息总结技能' };
  }
  return { skill: 'free_qa', label: getSkillMeta('free_qa').label, confidence: 0.78, source: 'router', reason: '未命中特定结构化模板特征，选择自由问答技能：按需检索授权消息并以带引用的方式作答' };
}

export function classifyFollowUp(text, prevRun) {
  if (!prevRun) return { isFollowUp: false, type: 'new', format: 'detail' };
  const t = String(text || '').trim();
  if (t.length > 40) return { isFollowUp: false, type: 'new', format: 'detail' };

  // 显式过滤型追问（复用已授权证据，不重新拉取）
  if (/^(只看|仅看|只保留|筛出)(?:未闭环|逾期|未完成|进行中|待办|高风险)/.test(t) || /^(再|请)?只看逾期/.test(t)) {
    return { isFollowUp: true, type: 'format', format: prevRun.format || 'detail', filter: /逾期/.test(t) ? 'overdue' : 'open', reason: '仅调整结果筛选条件（如只看未闭环/逾期），不涉及新时间范围或新检索对象，复用上一轮证据并重新过滤' };
  }
  if (/(再|请|麻烦)?\s*(短一点|简短一点|精简一点|简洁一点|简单点|精简|概括成几句|压缩一下|详细一点|展开讲讲|展开说一下|换成表格|用表格|改成表格|表格形式|整理成表格|列表形式)/.test(t) && !/(月|日|号|昨天|今天|明天|上周|本周|YS-|RW-|XM-)/i.test(t)) {
    let format = 'detail';
    if (/短|精简|简洁|概括|压缩/.test(t)) format = 'concise';
    else if (/表格/.test(t)) format = 'table';
    else if (/详细|展开|列表/.test(t)) format = /列表/.test(t) && !/详细|展开/.test(t) ? 'table' : 'detail';
    return { isFollowUp: true, type: 'format', format, reason: `追问仅要求改变表达详略或排版（${format === 'concise' ? '精简版' : format === 'table' ? '表格版' : '完整详细版'}），不改变时间与检索范围，直接复用上一轮已授权证据并重新核验权限，无需重新拉取消息` };
  }
  // 范围/日期/对象变化的追问：必须重新取消息
  if (prevRun && (/^(那|那如果|再|换成|改到|改查|还有|也看看|只要)/.test(t) || /(昨天|今天|前天|明天|上周|本周|\d{1,2}月\d{0,2}|\d{1,2}日|YS-|RW-|XM-|的待办|的呢)/.test(t))) {
    return { isFollowUp: true, type: 'refetch', format: 'detail', reason: '追问改变了时间范围、业务对象或检索条件，必须重新调用 Tool 检索对应时间窗的消息，不能复用旧结果' };
  }
  return { isFollowUp: false, type: 'new', format: 'detail' };
}

function mergeFollowUpQuery(text, prevRun) {
  const t = text.trim();
  // 继承上一轮业务编号/对象/会话范围
  const prevPrompt = prevRun.prompt || '';
  const prevCodes = extractCodes(prevPrompt + ' ' + (prevRun.rewrittenQuery || ''));
  const newCodes = extractCodes(t);
  const codesPrefix = !newCodes.length && prevCodes.length ? prevCodes.join(' ') : '';
  const prevSkill = prevRun.skill;
  const nextSkillDecision = detectSkill(t, null);
  const skill = nextSkillDecision.source === 'router' && nextSkillDecision.skill !== 'free_qa' ? nextSkillDecision.skill : prevSkill;

  // 会话范围继承
  const convIds = Array.isArray(prevRun.permission?.requestedConversationIds) && prevRun.permission.requestedConversationIds.length
    ? prevRun.permission.requestedConversationIds
    : undefined;

  const rewritten = [codesPrefix, t].filter(Boolean).join(' ');
  return { rewrittenQuery: rewritten, skill, conversationIds: convIds };
}

const RUN_SKILL_TOOL = {
  type: 'function',
  function: {
    name: 'run_skill',
    description: '调用平台内置的业务分析 Skill（内部已封装权限校验、消息检索与结构化分析）。适合群总结、个人工作、事件进展、简报、待办类请求。用户身份由服务端强制注入。',
    parameters: {
      type: 'object',
      required: ['skill', 'query'],
      properties: {
        skill: { type: 'string', enum: SKILL_REGISTRY.map((s) => s.id), description: '要调用的 Skill 标识' },
        query: { type: 'string', description: '补全上下文后的完整独立查询' },
        conversationIds: { type: 'array', items: { type: 'string' }, description: '可选：限定会话编号' },
        startTime: { type: ['number', 'string'], description: '可选：开始时间' },
        endTime: { type: ['number', 'string'], description: '可选：结束时间' },
      },
    },
  },
};

export function createAgent({ store, config = {}, logger = console, onEvent = null }) {
  const llm = {
    baseUrl: String(config.llmBaseUrl || '').trim().replace(/\/+$/, ''),
    apiKey: String(config.llmApiKey || '').trim(),
    model: String(config.llmModel || '').trim(),
    timeoutMs: Number(config.llmTimeoutMs) || 45000,
  };
  const enabled = Boolean(llm.baseUrl && llm.apiKey && llm.model);
  const mode = enabled ? 'llm' : 'local';
  const agentSkills = SKILL_REGISTRY.map((s) => ({
    id: s.id,
    name: s.name,
    label: s.label,
    shortName: s.shortName,
    icon: s.icon,
    color: s.color,
    description: s.description,
    recommendedFor: s.recommendedFor,
    defaultRangeHint: s.defaultRangeHint,
    examples: s.examples,
    tools: SKILL_TOOLS[s.id],
  }));

  function completionsUrl() {
    return /\/chat\/completions$/i.test(llm.baseUrl) ? llm.baseUrl : `${llm.baseUrl}/chat/completions`;
  }

  async function callLlmRaw(messages, tools = undefined, { temperature = 0.2, maxTokens = 1800 } = {}) {
    if (!enabled) throw new Error('LLM 未配置');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), llm.timeoutMs);
    try {
      const body = { model: llm.model, messages, temperature, max_tokens: maxTokens };
      if (tools?.length) {
        body.tools = tools;
        body.tool_choice = 'auto';
      }
      const res = await fetch(completionsUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llm.apiKey}` },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 200);
        throw new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
      }
      const data = await res.json();
      const message = data?.choices?.[0]?.message;
      if (!message) throw new Error('模型返回缺少 message');
      return message;
    } finally {
      clearTimeout(timer);
    }
  }

  /* ───────────────────── 本地 Skill 流水线执行 ───────────────────── */

  async function runLocalSkillPipeline({ user, userId, skill, rewrittenQuery, range, conversationIds, toolRunner, directory, addTrace, context, prevRun, filterType = null, format = 'detail' }) {
    const meta = getSkillMeta(skill);
    const exec = SKILL_EXECUTORS[skill] || SKILL_EXECUTORS.free_qa;
    const started = performance.now();
    const structured = await exec({
      user,
      userId,
      text: rewrittenQuery,
      range,
      conversationIds,
      toolRunner,
      store,
      directory,
      referenceTime: context.referenceTime,
      titles: toolRunner.titles,
      permissionScope: context.permissionScope,
      preferredConversationId: context.preferredConversationId,
      prevRun,
      addTrace,
    });
    structured.format = format;

    if (filterType) {
      if (Array.isArray(structured.todos)) {
        structured.todos = structured.todos.filter((t) => (filterType === 'overdue' ? t.statusType === 'overdue' : t.statusType !== 'done'));
        structured.totalTodos = structured.todos.length;
      }
      if (Array.isArray(structured.timeline) && !structured.todos?.length) {
        structured.timeline = structured.timeline.filter((t) => t.stage === '风险/待闭环' || /未|待|风险/.test(t.text));
      }
      structured.overview = `${structured.overview || ''}\n\n（已按追问筛选：${filterType === 'overdue' ? '仅保留已逾期事项' : '仅保留未闭环/未完成事项'}）`.trim();
    }

    const skillDurationMs = Math.round(performance.now() - started);
    const metaInfo = {
      title: structured.title || `${meta.label}结果`,
      skillLabel: meta.label,
      rangeLabel: structured.rangeLabel || range.label,
      conversationScopeLabel: structured.conversationScopeLabel || context.conversationScopeLabel || '全部授权会话',
      referenceLabel: formatDateTime(context.referenceTime),
      userName: user.displayName,
      role: user.role,
      department: user.department,
      queriedConversationCount: context.queriedConversationCount,
    };
    const markdown = renderStructuredMarkdown(structured, metaInfo, format);
    return { structured, markdown, metaInfo, skillDurationMs, format, filterType };
  }

  /* ───────────────────── LLM 工具调用编排循环 ───────────────────── */

  async function runLlmLoop({ user, userId, text, rewrittenQuery, skill, range, conversationIds, toolRunner, directory, addTrace, context, runLocalOnce }) {
    const convOptions = context.permissionScope.accessibleConversations.map((c) => `${c.id}(${c.title})`).join('、');
    const systemPrompt = [
      `你是企业即时通讯平台上的「云网智能助手」，服务于电信云网运维与日常办公协同场景。`,
      `当前登录用户（由服务端身份确认）：姓名=${user.displayName}，工号=${user.id}，部门=${user.department}，岗位=${user.position}，角色=${user.role}。`,
      `聊天数据时间基准（不是现实系统时钟）：${formatDateTimeFull(context.referenceTime)}，所有“今天/昨天/最近”均以该数据基准换算。`,
      `安全红线：`,
      `1. 你只能调用工具获取消息，工具会自动按服务端登录用户 ${userId} 强制限定权限与入退群时间窗；不要试图传入其他 userId 越权。`,
      `2. 单聊仅双方可见；退群后消息不可见；最终回答不得声称查到了权限外消息。`,
      `3. 引用消息时必须使用工具真实返回的消息编号，格式为 [MAxxxxxx]，严禁编造编号；时间节点以原消息 send_time 为准，不要用汇总稿的发布时间替代。`,
      `4. 对未查明根因的事件不得承诺恢复时间。`,
      `可用会话（仅你可见）：${convOptions || '暂无业务会话'}`,
      `可用 Skill：${SKILL_REGISTRY.map((s) => `${s.id}(${s.name})`).join('、')}。`,
      `工作方式：优先调用 run_skill 完成综合业务分析（也可按需组合调用 search_messages 等原子工具），拿到结果后用精炼、专业的中文给出最终回答并标注 [消息编号] 引用。`,
    ].join('\n');

    const userContent = `用户原始问题：${text}\n改写后的独立问题：${rewrittenQuery}\n解析时间范围：${range.label}（startTime=${range.startTime ?? '不限'}，endTime=${range.endTime ?? '不限'}）\n预选会话范围：${conversationIds?.join(',') || '全部可检索授权会话'}`;

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ];

    const tools = [...TOOL_DEFINITIONS, RUN_SKILL_TOOL];
    let skillBundle = null;
    let llmFinalText = '';
    const collectedIds = new Set();
    const maxRounds = 4;

    for (let round = 0; round < maxRounds; round += 1) {
      const msg = await callLlmRaw(messages, tools, { temperature: 0.2, maxTokens: 2000 });
      const nativeCalls = Array.isArray(msg.tool_calls)
        ? msg.tool_calls.map((tc) => ({ id: tc.id || `call_${crypto.randomBytes(4).toString('hex')}`, name: tc.function?.name, arguments: safeParse(tc.function?.arguments || '{}') }))
        : [];
      const jsonCalls = nativeCalls.length ? [] : extractJsonToolCalls(msg.content);

      if (!nativeCalls.length && !jsonCalls.length) {
        if (typeof msg.content === 'string' && msg.content.trim()) llmFinalText = msg.content.trim();
        break;
      }

      const calls = nativeCalls.length ? nativeCalls : jsonCalls;
      addTrace({
        type: 'llm_decision',
        title: `在线大模型第 ${round + 1} 轮自主选择调用：${calls.map((c) => c.name).join('、')}`,
        detail: '模型根据问题意图与可用工具描述自主决定下一步工具/技能调用；所有参数中的 userId 均由服务端强制覆盖。',
        calls: calls.map((c) => ({ name: c.name, arguments: c.arguments })),
      });

      if (nativeCalls.length) {
        messages.push({ role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls });
      } else {
        messages.push({ role: 'assistant', content: msg.content || '' });
      }

      for (const call of calls) {
        let toolPayload = {};
        if (call.name === 'run_skill') {
          const subSkill = SKILL_REGISTRY.some((s) => s.id === call.arguments.skill) ? call.arguments.skill : skill;
          const subQuery = String(call.arguments.query || rewrittenQuery);
          const subConvIds = Array.isArray(call.arguments.conversationIds) && call.arguments.conversationIds.length
            ? call.arguments.conversationIds
            : conversationIds;
          const subRange = parseTimeRange(subQuery, context.referenceTime, { startTime: call.arguments.startTime, endTime: call.arguments.endTime }, subSkill);
          // 若模型在子参数里传了明确时间窗，直接用 parseTimeRange 已处理；若 model 传了但 explicit 判断为自定义，保留之
          toolRunner.titles;
          const bundle = await runLocalSkillPipeline({
            user, userId, skill: subSkill, rewrittenQuery: subQuery, range: subRange, conversationIds: subConvIds,
            toolRunner, directory, addTrace, context, prevRun: null,
          });
          skillBundle = bundle;
          for (const id of collectStructuredIds(bundle.structured)) collectedIds.add(id);
          toolPayload = {
            skill: subSkill,
            skillLabel: getSkillMeta(subSkill).label,
            overview: bundle.structured.overview,
            statusBanner: bundle.structured.statusBanner,
            rootCause: bundle.structured.rootCause,
            structuredResult: bundle.structured,
            markdownDraft: bundle.markdown.slice(0, 10000),
          };
        } else if (TOOL_DEFINITIONS.some((t) => t.function.name === call.name)) {
          const r = await toolRunner.runTool(call.name, call.arguments || {}, { purpose: `在线模型自主调用 ${call.name}` });
          const msgs = r.data?.messages || r.data?.nearby || [];
          for (const m of msgs) if (m?.id) collectedIds.add(m.id);
          toolPayload = r.data;
          if (toolPayload?.messages && toolPayload.messages.length > 40) {
            toolPayload = { ...toolPayload, messages: toolPayload.messages.slice(0, 40), note: '为控制上下文长度仅展示前 40 条，完整统计见 totalMatched' };
          }
        } else {
          toolPayload = { error: `未知工具 ${call.name}` };
        }

        const payloadStr = JSON.stringify(toolPayload);
        if (nativeCalls.length) {
          messages.push({ role: 'tool', tool_call_id: call.id, content: payloadStr.slice(0, 24000) });
        } else {
          messages.push({ role: 'user', content: `[工具 ${call.name} 返回结果]\n${payloadStr.slice(0, 24000)}` });
        }
      }
    }

    // 校验最终回答中的引用编号：必须真实存在且通过当前用户权限校验，且在本次工具证据中出现过
    if (!llmFinalText && skillBundle) llmFinalText = skillBundle.structured.overview || skillBundle.structured.statusBanner?.text || '已完成分析。';
    if (!llmFinalText) throw new Error('模型未返回有效结论');

    const citedInText = [...new Set(llmFinalText.match(/MA\d{6}|UM[A-Z0-9]+/g) || [])];
    const collectedArr = [...collectedIds];
    if (!collectedArr.length) {
      for (const id of skillBundle?.structured?.todos?.flatMap((t) => t.sourceMessageIds || []) || []) collectedIds.add(id);
    }
    const allowedEvidenceIds = new Set([...collectedIds, ...(skillBundle?.structured?.todos?.flatMap((t) => t.sourceMessageIds || []) || [])]);
    const validCitedIds = store.getMessagesByIdsForUser(userId, citedInText).map((m) => m.id).filter((id) => allowedEvidenceIds.size === 0 || allowedEvidenceIds.has(id));
    const removedCitations = citedInText.filter((id) => !validCitedIds.includes(id));
    if (removedCitations.length) {
      addTrace({
        type: 'citation_filter',
        title: '引用来源合规过滤',
        detail: `模型回答中引用的 ${removedCitations.length} 个编号未在本次工具返回的证据池中找到（可能存在幻觉或越权风险），已拦截且不纳入引用列表：${removedCitations.join('、')}`,
        removedIds: removedCitations,
      });
    }

    // 如果模型漏标引用但工具证据里有相关消息，补上真实溯源脚注
    let finalMarkdown = llmFinalText;
    if (!validCitedIds.length && allowedEvidenceIds.size) {
      const fallbackIds = [...allowedEvidenceIds].filter((id) => store.getMessageDto(id, userId)).slice(0, 5);
      if (fallbackIds.length) finalMarkdown += `\n\n参考消息：${fallbackIds.map((id) => `[${id}]`).join(' ')}`;
    }

    const structured = skillBundle?.structured || {
      kind: 'free_qa',
      title: '智能问答结果',
      overview: '',
      directAnswer: llmFinalText,
    };
    if (skillBundle) {
      // 保留结构化卡片供界面展示，正文 Markdown 采用模型综合回答 + 结构化附表
      finalMarkdown = `${finalMarkdown}\n\n---\n\n${skillBundle.markdown.split('\n').slice(2).join('\n')}`;
    }

    return {
      engine: 'llm',
      markdown: finalMarkdown,
      structured,
      llmAnswer: llmFinalText,
      skillOverride: skillBundle ? context.lastSkillOverride || null : null,
      evidenceIds: [...new Set([...allowedEvidenceIds, ...validCitedIds])],
      priorityCitationIds: [...validCitedIds, ...[...allowedEvidenceIds].filter((id) => !validCitedIds.includes(id))],
    };
  }

  function collectStructuredIds(structured) {
    const ids = new Set();
    for (const t of structured?.todos || []) for (const id of t.sourceMessageIds || []) ids.add(id);
    for (const t of structured?.timeline || []) {
      if (t.messageId) ids.add(t.messageId);
      if (t.fromDraftId) ids.add(t.fromDraftId);
    }
    for (const s of structured?.sections || []) for (const it of s.items || []) for (const id of it?.messageIds || []) ids.add(id);
    for (const r of structured?.risks || []) if (r.messageId) ids.add(r.messageId);
    for (const d of structured?.decisions || []) if (d.messageId) ids.add(d.messageId);
    for (const s of structured?.caveatList || []) void s;
    return [...ids];
  }

  function buildCitations(userId, orderedIds, titles) {
    const unique = [...new Set((orderedIds || []).filter(Boolean))];
    const valid = store.getMessagesByIdsForUser(userId, unique);
    const byId = new Map(valid.map((m) => [m.id, m]));
    const ordered = unique.map((id) => byId.get(id)).filter(Boolean);
    return ordered.slice(0, 80).map((m) => ({
      id: m.id,
      messageId: m.id,
      conversationId: m.conversationId,
      conversationTitle: m.conversationTitle || titles.get(m.conversationId) || '',
      senderId: m.senderId,
      senderName: m.senderName,
      createdAt: m.createdAt,
      timeLabel: formatDateTime(m.createdAt),
      content: m.content.length > 140 ? `${m.content.slice(0, 140)}…` : m.content,
    }));
  }

  /* ───────────────────── 统一分析入口 runAnalysis ───────────────────── */

  async function runAnalysis(options = {}) {
    const startedPerf = performance.now();
    const now = Date.now();
    const userId = String(options.userId);
    const user = store.getUserById(userId);
    if (!user || user.status !== 1) throw agentError('当前账号不可用或已停用', 403);

    const text = String(options.text || options.query || '').trim();
    if (!text) throw agentError('请输入要分析的问题或指令');

    const referenceTime = store.getReferenceTime(userId);
    const permissionScope = store.getPermissionScope(userId);
    const accessibleIds = new Set(permissionScope.conversationIds);

    // 会话范围解析：区分「显式指定」与「全部」；群聊内 @AI 强制限定当前群，防止向其他群成员泄露跨群内容
    let requestedConversationIds = null;
    let deniedRequestedIds = [];
    if (Array.isArray(options.conversationIds) && options.conversationIds.length) {
      requestedConversationIds = [...new Set(options.conversationIds.map(String))];
      deniedRequestedIds = requestedConversationIds.filter((id) => !accessibleIds.has(id));
      requestedConversationIds = requestedConversationIds.filter((id) => accessibleIds.has(id));
    } else if (options.inGroupChat && options.currentConversationId) {
      requestedConversationIds = [String(options.currentConversationId)];
    }

    // 查找上一轮运行（用于追问判别）
    let prevRun = null;
    if (options.contextRunId) {
      prevRun = store.getAgentRun(String(options.contextRunId), userId);
      if (!prevRun) throw agentError('指定的历史分析记录不存在或不属于你', 404);
    } else if (options.followUp) {
      prevRun = store.getLastAgentRun(userId, { conversationId: options.currentConversationId ?? undefined }) || store.getLastAgentRun(userId);
    }

    const follow = options.forceNew ? { isFollowUp: false, type: 'new', format: 'detail' } : classifyFollowUp(text, prevRun);
    const usersAll = store.listUsers({ includeBot: false });
    const memberNickRows = store.db.prepare('SELECT user_id, display_name FROM conversation_members WHERE display_name IS NOT NULL GROUP BY user_id, display_name').all();
    const directory = buildDirectory(usersAll, memberNickRows);

    const trace = [];
    let traceSeq = 0;
    const addTrace = (item) => {
      trace.push({ seq: ++traceSeq, elapsedMs: Math.round(performance.now() - startedPerf), time: formatDateTimeFull(Date.now()), ...item });
    };

    const runId = `RUN_${now.toString(36).toUpperCase()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const emitProgress = (stage, message, extra = {}) => {
      const payload = { runId, stage, message, skill: contextSkillRef.skill, skillLabel: getSkillMeta(contextSkillRef.skill).label, elapsedMs: Math.round(performance.now() - startedPerf), ...extra };
      if (typeof options.onProgress === 'function') {
        try { options.onProgress(payload); } catch { /* ignore */ }
      }
      if (onEvent) {
        try { onEvent(userId, 'agent:progress', payload); } catch { /* ignore */ }
      }
    };
    const contextSkillRef = { skill: options.skill && SKILL_REGISTRY.some((s) => s.id === options.skill) ? options.skill : prevRun?.skill || 'free_qa' };

    emitProgress('intent', '正在理解问题意图并选择技能…');
    const decision = options.skill && options.skill !== 'auto'
      ? detectSkill(text, options.skill)
      : follow.type === 'refetch' && prevRun
        ? { skill: mergeFollowUpQuery(text, prevRun).skill, label: getSkillMeta(mergeFollowUpQuery(text, prevRun).skill).label, confidence: 0.9, source: 'follow_up_context', reason: `沿用上一条分析的「${getSkillMeta(prevRun.skill).label}」技能与业务范围，但时间/对象条件已变化，重新检索消息` }
        : follow.type === 'format'
          ? { skill: prevRun.skill, label: prevRun.skillLabel, confidence: 1, source: 'follow_up_reuse', reason: '追问仅涉及表达形式或结果筛选，沿用上一轮技能与分析结构' }
          : detectSkill(text, null);

    const skill = decision.skill;
    contextSkillRef.skill = skill;
    const skillMeta = getSkillMeta(skill);

    let rewrittenQuery = text;
    let conversationIds = requestedConversationIds;
    let format = 'detail';
    let filterType = null;
    let reusedEvidence = false;
    let inheritedConvIds = null;

    if (follow.type === 'refetch' && prevRun) {
      const merged = mergeFollowUpQuery(text, prevRun);
      rewrittenQuery = merged.rewrittenQuery;
      if (!conversationIds && merged.conversationIds && !options.conversationIds) conversationIds = merged.conversationIds;
      inheritedConvIds = conversationIds || null;
    }
    if (follow.type === 'format') {
      format = follow.format || 'detail';
      filterType = follow.filter || null;
    }

    const rangeExplicit = options.range && typeof options.range === 'object' ? options.range : { startTime: options.startTime, endTime: options.endTime };
    let range = parseTimeRange(rewrittenQuery, referenceTime, rangeExplicit, skill);
    // 对「格式复用」追问保持上一轮时间范围标签不变
    if (follow.type === 'format' && prevRun?.range) {
      range = {
        startTime: prevRun.range.startTime ?? null,
        endTime: prevRun.range.endTime ?? null,
        label: prevRun.range.label || range.label,
        explicit: true,
        referenceTime,
        referenceLabel: formatDateTimeFull(referenceTime),
      };
    }

    const titles = new Map(permissionScope.accessibleConversations.map((c) => [c.id, c.title]));
    addTrace({
      type: 'intent',
      title: `意图识别：${skillMeta.name}`,
      detail: decision.reason,
      skill,
      skillLabel: skillMeta.label,
      confidence: decision.confidence,
      decisionSource: decision.source,
      followUpType: follow.type,
    });
    addTrace({
      type: 'rewrite',
      title: follow.type === 'format' ? '追问判别：复用上下文（无需重新取数）' : follow.type === 'refetch' ? '追问判别：范围/时间已变，改写并重新检索' : '问题理解与检索条件解析',
      detail: follow.reason || `将原始问题解析为技能「${skillMeta.label}」的执行输入，提取时间范围「${range.label}」，数据时间锚点 ${formatDateTimeFull(referenceTime)}。`,
      originalQuery: text,
      rewrittenQuery,
      range: { label: range.label, startTime: range.startTime, endTime: range.endTime, referenceTime },
      reusedEvidence: follow.type === 'format',
      inheritConversationIds: inheritedConvIds || conversationIds,
      recommendedTools: SKILL_TOOLS[skill],
    });

    const effectiveRequestedIds = conversationIds && conversationIds.length ? conversationIds : permissionScope.conversationIds;
    const convScopeLabel = options.inGroupChat
      ? `当前群聊「${titles.get(options.currentConversationId) || options.currentConversationId}」（群聊内回复仅检索当前群以防跨群泄露）`
      : conversationIds && conversationIds.length
        ? conversationIds.map((id) => titles.get(id) || id).join('、')
        : '全部可检索业务会话（仅限本人授权）';

    const permissionInfo = {
      userId,
      userName: user.displayName,
      role: user.role,
      department: user.department,
      allowedConversationIds: permissionScope.conversationIds,
      allowedGroupIds: permissionScope.groupIds,
      allowedDirectIds: permissionScope.directIds,
      requestedConversationIds: conversationIds || null,
      effectiveConversationCount: effectiveRequestedIds.length,
      deniedConversationIds: deniedRequestedIds,
      deniedConversationCount: deniedRequestedIds.length,
      exGroupIds: permissionScope.accessibleConversations.filter((c) => !c.membershipActive).map((c) => c.id),
      rules: permissionScope.rules,
      dataReferenceTime: referenceTime,
      dataReferenceLabel: formatDateTimeFull(referenceTime),
    };
    addTrace({
      type: 'permission',
      title: '服务端权限边界校验通过',
      detail: `身份取自服务端登录会话：${user.displayName}（${userId}，${user.department}·${user.role}）。可检索群聊 ${permissionScope.groupCount} 个（含已退群历史群 ${permissionScope.exGroupCount} 个，仅可见在群期间消息）、单聊 ${permissionScope.directCount} 个。本次有效检索会话 ${effectiveRequestedIds.length} 个${deniedRequestedIds.length ? `，其中 ${deniedRequestedIds.length} 个无权会话（${deniedRequestedIds.join('、')}）已被自动剔除` : ''}。${options.inGroupChat ? '当前处于群聊内 @AI 场景，检索范围强制锁定为当前群聊，避免将其他群消息泄露给群成员。' : ''}`,
      permission: permissionInfo,
    });

    const context = {
      referenceTime,
      permissionScope,
      preferredConversationId: options.preferredConversationId || null,
      conversationScopeLabel: convScopeLabel,
      queriedConversationCount: effectiveRequestedIds.length,
    };

    let pipelineResult = null;
    let engine = 'local';
    let llmFallback = false;
    let llmErrorMessage = null;
    const toolRunner = createToolExecutor({
      store,
      userId,
      directory,
      addTrace,
      emitProgress,
    });

    try {
      if (follow.type === 'format' && prevRun) {
        emitProgress('synthesis', '正在重新核验上一轮证据的当前权限并调整输出…');
        // 关键：复用证据前用当前权限重新过滤一遍（防止退群后旧缓存泄露）
        const reVerified = store.getMessagesByIdsForUser(userId, prevRun.evidenceIds || []);
        const verifiedIds = new Set(reVerified.map((m) => m.id));
        const removedCount = Math.max(0, (prevRun.evidenceIds || []).length - verifiedIds.size);
        const reusedStructured = structuredFromPrevRun(prevRun.structured, verifiedIds);
        reusedEvidence = true;
        addTrace({
          type: 'evidence_reuse',
          title: '复用上一轮证据（已按当前权限二次校验）',
          detail: `从上一轮运行 ${prevRun.runId} 继承 ${prevRun.evidenceIds?.length || 0} 条证据索引，经 getMessagesByIdsForUser 重新校验当前会话权限后保留 ${verifiedIds.size} 条（${removedCount ? `剔除 ${removedCount} 条当前已不可见消息，` : ''}权限状态一致），未调用新的 search_messages 拉取全量记录。`,
          previousRunId: prevRun.runId,
          evidenceBefore: prevRun.evidenceIds?.length || 0,
          evidenceAfter: verifiedIds.size,
          removedByPermission: removedCount,
          searchToolSkipped: true,
        });
        if (filterType) {
          if (Array.isArray(reusedStructured.todos)) {
            reusedStructured.todos = reusedStructured.todos.filter((t) => (filterType === 'overdue' ? t.statusType === 'overdue' : t.statusType !== 'done'));
            reusedStructured.totalTodos = reusedStructured.todos.length;
          }
          reusedStructured.overview = `${reusedStructured.overview || ''}\n\n（追问筛选：${filterType === 'overdue' ? '仅保留已逾期事项' : '仅保留未闭环/未完成事项'}）`;
        }
        reusedStructured.format = format;
        const metaInfo = {
          title: `${reusedStructured.title || skillMeta.label}${format === 'concise' ? '（精简版）' : format === 'table' ? '（表格版）' : '（更新版）'}`,
          skillLabel: skillMeta.label,
          rangeLabel: range.label,
          conversationScopeLabel: convScopeLabel,
          referenceLabel: formatDateTime(referenceTime),
          userName: user.displayName,
          role: user.role,
          department: user.department,
          queriedConversationCount: effectiveRequestedIds.length,
        };
        pipelineResult = {
          structured: reusedStructured,
          markdown: renderStructuredMarkdown(reusedStructured, metaInfo, format),
          metaInfo,
          skillDurationMs: Math.round(performance.now() - startedPerf),
          format,
          filterType,
        };
      } else {
        // 纯算数 / 能力咨询在自由问答下走轻量规则，避免大题小做
        if (skill === 'free_qa' && /^(?:你能做什么|你是谁|你叫什么|有什么功能|帮助|help)[？?！!。\s]*$/i.test(text)) {
          const content = buildCapabilityReply(user, agentSkills, permissionScope);
          const structured = { kind: 'free_qa', title: '云网智能助手能力说明', overview: content, directAnswer: content };
          pipelineResult = {
            structured,
            markdown: content,
            metaInfo: {},
            skillDurationMs: 0,
            format: 'detail',
            skipAutoReport: true,
          };
        } else if (skill === 'free_qa' && extractMathExpression(text) && !codesOrKeywordsPresent(text)) {
          const expr = extractMathExpression(text);
          try {
            const val = evaluateExpression(expr);
            const ans = `计算结果：\`${expr}\` = **${Number.isInteger(val) ? val : Number(val.toFixed(8))}**`;
            pipelineResult = {
              structured: { kind: 'free_qa', title: '计算结果', overview: ans, directAnswer: ans },
              markdown: ans,
              metaInfo: {},
              skillDurationMs: 0,
              format: 'detail',
              skipAutoReport: true,
            };
          } catch {
            pipelineResult = null;
          }
        }

        if (!pipelineResult) {
          const doLocal = async () => {
            emitProgress('tool', `开始执行「${skillMeta.label}」工具编排与消息检索…`);
            return runLocalSkillPipeline({
              user, userId, skill, rewrittenQuery, range, conversationIds, toolRunner, directory, addTrace, context, prevRun,
            });
          };

          if (enabled) {
            try {
              emitProgress('tool', `正在请求在线大模型（${llm.model}）进行任务规划与工具选择…`);
              addTrace({
                type: 'llm_start',
                title: '启用在线大模型自主决策',
                detail: `调用模型 ${llm.model}，向其提供 6 个 Skill 与 5 个原子 Tool 描述，由模型自主选择调用路径（服务端强制 userId 权限约束）。`,
              });
              pipelineResult = await runLlmLoop({
                user, userId, text, rewrittenQuery, skill, range, conversationIds, toolRunner, directory, addTrace, context, runLocalOnce: doLocal,
              });
              engine = 'llm';
            } catch (err) {
              llmFallback = true;
              llmErrorMessage = err?.message || String(err);
              logger.warn?.(`[agent] 在线模型调用失败，回退本地技能引擎：${llmErrorMessage}`);
              addTrace({
                type: 'llm_fallback',
                title: '在线模型异常，自动降级本地分析引擎',
                detail: `在线模型调用失败（${llmErrorMessage}），为保证业务连续性，已无缝切换至内置本地技能引擎完成检索与分析。`,
              });
              emitProgress('tool', '在线模型暂时不可用，已切换本地智能分析引擎继续处理…');
              pipelineResult = await doLocal();
              engine = 'local';
            }
          } else {
            pipelineResult = await doLocal();
          }
        }
      }
    } catch (err) {
      addTrace({ type: 'error', title: '分析过程发生异常', detail: err?.message || String(err) });
      throw err;
    }

    emitProgress('synthesis', '正在汇总分析结论并校验消息引用…');
    let markdown = pipelineResult.markdown;
    if (llmFallback) markdown = `> 在线模型暂时不可用，本次结果已自动切换至本地智能分析引擎生成。\n\n${markdown}`;

    // 汇总并权限校验引用编号
    let orderedCitationIds = pipelineResult.priorityCitationIds?.length
      ? [...pipelineResult.priorityCitationIds, ...collectStructuredIds(pipelineResult.structured)]
      : collectStructuredIds(pipelineResult.structured);
    if (!orderedCitationIds.length && pipelineResult.evidenceIds?.length) orderedCitationIds = pipelineResult.evidenceIds.slice(0, 30);
    const citations = buildCitations(userId, orderedCitationIds, titles);
    const citationIds = citations.map((c) => c.id);
    const evidenceIds = [...new Set([
      ...verifiedEvidenceIds(store, userId, pipelineResult.evidenceIds || []),
      ...toolRunner.getCollectedEvidence().map((m) => m.id),
      ...citationIds,
    ])];

    addTrace({
      type: 'synthesis',
      title: '结构化结论生成与引用溯源核验',
      detail: `完成「${skillMeta.name}」语义归纳与交叉验证，最终引用 ${citations.length} 条已通过权限复核的原始消息（全部支持点击查看原消息上下文）。所有工具调用与决策步骤均已记录，运行记录仅发起人本人可见。`,
      evidenceCount: evidenceIds.length,
      citationCount: citations.length,
      engine: llmFallback ? 'local（llm_fallback）' : engine,
    });

    const durationMs = Math.max(1, Math.round(performance.now() - startedPerf));
    const structured = pipelineResult.structured || {};
    if (structured.permissionScopeNote) {
      addTrace({ type: 'scope_note', title: '个人工作分析的数据边界说明', detail: structured.permissionScopeNote });
    }

    // 自动保存报告（纯算数/能力问答不自动保存）
    let report = null;
    const shouldSaveReport = options.saveReport !== false && !pipelineResult.skipAutoReport;
    const runRecord = {
      runId,
      userId,
      conversationId: options.conversationId ? String(options.conversationId) : (conversationIds?.length === 1 ? conversationIds[0] : null),
      parentRunId: prevRun?.runId || null,
      prompt: text,
      rewrittenQuery,
      skill,
      skillLabel: skillMeta.label,
      engine,
      status: 'success',
      range: { label: structured.rangeLabel || range.label, startTime: range.startTime, endTime: range.endTime },
      permission: permissionInfo,
      trace,
      citations,
      evidenceIds,
      markdown,
      structured,
      durationMs,
      createdAt: now,
    };
    store.saveAgentRun(runRecord);

    if (shouldSaveReport) {
      report = store.createSummary({
        conversationId: runRecord.conversationId,
        reportType: skill,
        createdBy: userId,
        title: structured.title || `${skillMeta.label}报告`,
        sourceName: convScopeLabel.slice(0, 80),
        rangeLabel: structured.rangeLabel || range.label,
        messageCount: evidenceIds.length,
        periodStart: range.startTime ?? null,
        periodEnd: range.endTime ?? null,
        engine,
        content: { ...structured, reportTypeLabel: skillMeta.name },
        markdown,
        citations,
        trace,
        runId,
        createdAt: now,
      });
      store.linkAgentRunReport(runId, report.id);
    }

    emitProgress('done', '分析完成，已生成可溯源结果', { reportId: report?.id || null, citationCount: citations.length });

    return {
      runId,
      skill,
      skillLabel: skillMeta.label,
      engine,
      llmFallback,
      llmError: llmErrorMessage,
      llmAnswer: pipelineResult.llmAnswer || null,
      reusedEvidence,
      followUpType: follow.type,
      format: pipelineResult.format || format,
      content: markdown,
      markdown,
      structured,
      citations,
      citationIds,
      evidenceIds,
      trace,
      permission: permissionInfo,
      range: runRecord.range,
      rewrittenQuery,
      reportId: report?.id || null,
      report,
      durationMs,
      referenceTime,
      createdAt: now,
    };
  }

  function structuredFromPrevRun(prev, verifiedIds) {
    const s = JSON.parse(JSON.stringify(prev || {}));
    const ok = (id) => verifiedIds.has(id);
    if (s.todos) {
      s.todos = s.todos
        .map((t) => ({ ...t, sourceMessageIds: (t.sourceMessageIds || []).filter(ok) }))
        .filter((t) => t.sourceMessageIds.length > 0);
    }
    if (s.timeline) s.timeline = s.timeline.filter((t) => (t.messageId ? ok(t.messageId) : false) || !t.messageId);
    if (s.sections) {
      s.sections = s.sections.map((sec) => ({
        ...sec,
        items: (sec.items || []).map((it) => typeof it === 'string' ? it : { ...it, messageIds: (it.messageIds || []).filter(ok) }),
      }));
    }
    if (s.risks) s.risks = s.risks.filter((r) => (r.messageId ? ok(r.messageId) : true));
    if (s.decisions) s.decisions = s.decisions.filter((d) => ok(d.messageId));
    return s;
  }

  function verifiedEvidenceIds(storeRef, uid, ids) {
    return storeRef.getMessagesByIdsForUser(uid, ids).map((m) => m.id);
  }

  function codesOrKeywordsPresent(text) {
    return extractCodes(text).length > 0 || /(临港|北站|工单|故障|进展|待办|总结|简报)/.test(text);
  }

  function buildCapabilityReply(user, skills, scope) {
    return [
      `你好 ${user.displayName}，我是**云网智能助手（小云）**，面向电信云网运维与日常办公协同的消息分析与问答助手。`,
      '',
      `你当前身份：${user.department} · ${user.position}（**${user.role}**）。按权限规则，我可检索你加入的 **${scope.groupCount} 个群聊**（含退群前历史）和 **${scope.directCount} 个单聊**，数据基准时间为 **${formatDateTime(scope.referenceTime)}**。`,
      '',
      '### 我能调用的 6 项技能',
      ...skills.map((s) => `- ${s.icon} **${s.name}**：${s.description}`),
      '',
      '### 你可以这样问我',
      '- 「分析 YS-1108-01 在 11月8日 的处理进展」',
      '- 「提取我的待办事项，标出截止时间和约束」',
      '- 「分析 YS-1109 的根因和最新状态」',
      '- 得到结果后还可以追问「再简短一点」（复用证据不重新拉取）或「那 11月9日 呢」（重新检索新日期）。',
      '',
      '所有结论都会标注原消息编号，并可展开「决策与工具调用过程」，追溯我用了哪些 Skill、调了哪些工具、权限过滤了多少条数据。',
    ].join('\n');
  }

  /* ───────────────────── 兼容总结接口与聊天内 @AI ───────────────────── */

  async function summarizeConversation({ conversationId, userId, scope = '50' }) {
    const safeScope = SCOPE_LABELS[scope] ? scope : '50';
    const conv = store.getConversationDto(conversationId, userId);
    if (!conv) throw agentError('会话不存在或你没有访问权限', 404);
    const ref = store.getReferenceTime(userId);
    const explicit = safeScope === '7d' ? { startTime: ref - 7 * 86400000, endTime: ref } : {};
    const text = `${conv.title} ${scope === '7d' ? '最近7天' : scope === 'all' ? '全部' : '最近50条'} 聊天记录总结`;
    const result = await runAnalysis({
      userId,
      text: safeScope === '50' ? `${conv.title} 最近的消息总结` : text,
      skill: 'group_summary',
      conversationIds: [conversationId],
      conversationId,
      startTime: safeScope === '50' ? ref - 7 * 86400000 : explicit.startTime,
      endTime: ref,
      saveReport: true,
    });

    const s = result.structured || {};
    const content = {
      ...s,
      title: `${conv.title} · 聊天纪要`,
      overview: s.overview || '',
      topics: (s.sections || []).slice(0, 5).map((sec) => ({ title: sec.title, points: (sec.items || []).slice(0, 3).map((it) => typeof it === 'string' ? it : it.text) })),
      decisions: (s.decisions || []).map((d) => d.text || String(d)),
      actionItems: (s.todos || []).map((t) => ({ task: t.task, owner: t.owner, due: t.dueText || '未注明' })),
      openQuestions: (s.risks || []).map((r) => (typeof r === 'string' ? r : r.text)).slice(0, 5),
      participants: (s.participants || []).map((p) => (typeof p === 'string' ? p : p.name)),
    };
    if (!content.overview || content.messageCount === 0) {
      if (!s.todos?.length && !s.sections?.length) throw agentError('所选范围内没有可整理的消息', 400);
    }
    const localMeta = {
      conversationName: conv.title,
      rangeLabel: SCOPE_LABELS[safeScope],
      messageCount: result.evidenceIds.length,
      periodStart: result.range.startTime || undefined,
      periodEnd: result.range.endTime || undefined,
      participants: content.participants,
      engine: result.engine,
      createdAt: Date.now(),
    };
    const summaryMarkdown = toMarkdown(content, localMeta) + `\n\n> 运行编号：${result.runId}（可查看完整决策与工具调用过程）`;

    let summary = result.reportId ? store.getSummaryDto(result.reportId, userId) : null;
    if (summary) {
      // 更新摘要内容与 Markdown 以兼容纪要字段结构
      store.db.prepare('UPDATE summaries SET title = ?, content_json = ?, markdown = ?, message_count = ? WHERE id = ? AND created_by = ?').run(
        content.title,
        JSON.stringify(content),
        summaryMarkdown,
        result.evidenceIds.length,
        summary.id,
        userId,
      );
      summary = store.getSummaryDto(summary.id, userId);
    }
    void conversationId;
    return { summary, engine: result.engine, fallbackNote: result.llmFallback ? 'llm_failed' : '', runId: result.runId };
  }

  async function respond({ conversationId, senderId, text, currentMessageId = null }) {
    void currentMessageId;
    const conv = store.getConversationDto(conversationId, senderId);
    if (!conv) throw agentError('会话不存在或没有访问权限', 404);
    const prompt = stripMention(text) || '你能做什么？';
    const isGroup = conv.type === 'group' && !conv.isBot;

    const result = await runAnalysis({
      userId: senderId,
      text: prompt,
      conversationIds: isGroup ? [conversationId] : undefined,
      conversationId: conversationId,
      preferredConversationId: isGroup ? conversationId : null,
      inGroupChat: isGroup,
      currentConversationId: isGroup ? conversationId : null,
      followUp: true,
      fromChat: true,
      saveReport: true,
    });

    const footer = result.reportId
      ? `\n\n---\n✅ 已生成可溯源分析（技能：${result.skillLabel}，引擎：${result.engine === 'llm' ? '在线大模型' : '本地分析引擎'}，引用 ${result.citations.length} 条原消息）。点击本条气泡下方「决策与工具调用」可查看完整推理与工具调用过程。`
      : `\n\n---\n点击本条气泡下方「决策与工具调用」可查看本次处理过程。`;
    return {
      content: `${result.markdown}${footer}`,
      runId: result.runId,
      reportId: result.reportId,
      summaryCreated: Boolean(result.reportId),
      summaryConversationIds: isGroup ? [senderId] : [],
    };
  }

  // 兼容导出旧版数学/文本摘要内部函数供测试
  function localChatReply(prompt, { sender } = {}) {
    return buildCapabilityReply(sender || { displayName: '朋友', department: '', position: '', role: '' }, agentSkills, store.getPermissionScope(sender?.id || 'U001'));
  }

  return {
    mode,
    enabled,
    model: enabled ? llm.model : null,
    skills: agentSkills,
    tools: TOOL_DEFINITIONS.map((t) => t.function),
    respond,
    runAnalysis,
    summarizeConversation,
    _internals: {
      evaluateExpression,
      extractMathExpression,
      detectSkill,
      classifyFollowUp,
      parseJsonLoose,
      localChatReply,
      summarizeTextLocally,
      buildLocalSummary,
    },
  };
}
