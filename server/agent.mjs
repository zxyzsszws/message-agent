import {
  buildLocalSummary,
  formatDateTime,
  summarizeTextLocally,
  toMarkdown,
} from './summarizer.mjs';

const SCOPE_LABELS = {
  '50': '最近 50 条',
  '7d': '最近 7 天',
  all: '全部消息',
};

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const MAX_LLM_MESSAGES = 200;

function agentError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  error.expose = true;
  return error;
}

function stripMention(text) {
  return String(text ?? '')
    .replace(/@(?:AI助手|AI\s*助手|小微|AI)(?=\s|$|[，,。.!！?？:：]|[\u4e00-\u9fff])/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactPreview(text, max = 26) {
  const s = String(text ?? '')
    .replace(/[#>*`_\-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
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
      value = op === '+' ? value + rhs : value - rhs;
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
    if (peek() === '+') {
      pos += 1;
      return parseUnary();
    }
    if (peek() === '-') {
      pos += 1;
      return -parseUnary();
    }
    return parsePower();
  }
  function parsePower() {
    const base = parsePrimary();
    if (peek() === '^') {
      pos += 1;
      return base ** parseUnary();
    }
    return base;
  }
  function parsePrimary() {
    if (peek() === '(') {
      pos += 1;
      const value = parseExpr();
      if (peek() !== ')') throw new Error('括号不匹配');
      pos += 1;
      return value;
    }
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
    .replace(/[＋]/g, '+')
    .replace(/[－]/g, '-')
    .replace(/[＊]/g, '*');
  const candidates = normalized.match(/[0-9+\-*/().%^\s]{3,}/g) || [];
  const best = candidates
    .map((s) => s.trim())
    .filter((s) => /\d/.test(s) && /[+\-*/^%]/.test(s))
    .sort((a, b) => b.length - a.length)[0];
  return best || null;
}

function formatNumber(n) {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(10)));
}

/* ───────────────────────────── 本地聊天 ───────────────────────────── */

function localChatReply(prompt, { sender, history = [], currentId = null }) {
  const text = String(prompt ?? '').trim();
  const lower = text.toLowerCase();
  const now = new Date();
  const name = sender?.displayName || '朋友';

  const previousOwn = [...history]
    .filter((m) => !m.senderIsBot && m.senderId === sender?.id && m.id !== currentId)
    .pop();

  // 1) 能力 / 身份
  if (/(你是谁|你叫什么|你能做什么|你会什么|你有什么功能|有什么功能|怎么用|使用说明|帮助|help|介绍一下你)/i.test(text)) {
    return [
      '我是小微，微聊里的 AI 助手 🤖 目前能帮你做这些：',
      '',
      '• **整理聊天记录**：在任意会话右上角点「整理记录」，或在群里 @我 说「整理一下」，也可以私聊我说「整理产品研发小组的聊天记录」。',
      '• **提炼一段文字**：把内容发给我，前面加上「总结一下：」。',
      '• **聊天搭子**：算数、查时间、讲冷笑话、给点周末灵感，或者听你聊聊今天。',
      '',
      '我目前运行在**本地模式**，开放域问题不如在线大模型全面；如果服务端配置了大模型，我会自动升级。',
    ].join('\n');
  }

  // 2) 时间
  if (/(现在|今天|目前).{0,4}(几点|时间|几号|日期|星期几|周几)|今天星期几|今天几号/.test(text)) {
    return `现在是 **${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日，星期${WEEKDAYS[now.getDay()]}**，${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}。`;
  }

  // 3) 算数
  const mathExpr = extractMathExpression(text);
  if (mathExpr && (/(算|计算|等于|多少|结果|求解)/.test(text) || /^[\d\s+\-*/().%^]+$/.test(text))) {
    try {
      const value = evaluateExpression(mathExpr);
      return `算好了：\`${mathExpr}\` = **${formatNumber(value)}**`;
    } catch (error) {
      return `这个算式我算不出来：${error.message}。可以写成 \`(128 + 72) / 4\` 这种格式再发我一次。`;
    }
  }

  // 4) 回看对话
  if (/(刚才|刚刚|上一句|之前|前面).{0,5}(说|聊|讲)了?什么|我们.{0,4}(聊|说)到哪/.test(text)) {
    if (previousOwn) {
      return `你刚才说的是：「${compactPreview(previousOwn.content, 80)}」\n\n需要我把这段对话整理成纪要的话，直接说「整理一下我们的聊天记录」就行。`;
    }
    return '这是你在这段对话里发的第一句话，我还没看到更早的发言～';
  }

  // 5) 总结一段文字
  if (/(总结|归纳|提炼|概括|摘要|梳理)/.test(text)) {
    let content = '';
    const colon = Math.max(text.lastIndexOf('：'), text.lastIndexOf(':'));
    if (colon >= 0 && text.length - colon > 18) {
      content = text.slice(colon + 1).trim();
    } else {
      content = text
        .replace(/^(请|帮我|帮忙|麻烦)?\s*(总结|归纳|提炼|概括|梳理)(一下|下)?(这段(文字|话|内容)?|以下内容|如下)?[：:，,\s]*/, '')
        .trim();
      if (content === text) content = '';
    }
    if (content.length >= 15) {
      const summary = summarizeTextLocally(content);
      if (summary) return `好的，帮你梳理了一下：\n\n${summary}`;
    }
    return '可以，把要总结的文字直接发给我就行，例如：\n\n「总结一下：今天开会确定了 Q1 的三个重点……（后面接正文）」';
  }

  // 6) 天气（无实时数据）
  if (/(天气|气温|下雨|下雪|温度)/.test(text)) {
    return '我目前查不到实时天气（本地模式没有联网能力）。建议看一眼手机上的天气应用；如果要出门，记得根据体感加减一件外套。';
  }

  // 7) 讲笑话
  if (/(笑话|逗我|讲个段子)/.test(text)) {
    const jokes = [
      '程序员最讨厌的两件事：一是写文档，二是别人不写文档。\n\n——小微也讨厌，所以我把纪要自动写好了 😄',
      '为什么产品经理和开发总能达成一致？\n\n因为他们打开的是同一份 AI 纪要。',
      '我问数据库：「你有多在乎我？」\n数据库说：「我 SELECT 了你一万次，但一次都没 COMMIT。」',
    ];
    return jokes[(history.length + text.length) % jokes.length];
  }

  // 8) 吃什么
  if (/(吃什么|吃啥|午饭|晚饭|夜宵|外卖)/.test(text)) {
    return '选择困难的时候，可以按心情来：\n\n• 想暖胃：番茄牛腩饭 / 砂锅米线\n• 想清爽：鸡胸肉沙拉 / 越南春卷\n• 想解压：麻辣烫 / 炸鸡汉堡（快乐优先）\n• 想稳稳的幸福：楼下那家永远不会出错的面馆\n\n要不要我帮你把纠结的过程记进纪要里？😉';
  }

  // 9) 周末 / 团建灵感
  if (/(周末|团建|活动|去哪玩|聚会|破冰)/.test(text) && /(推荐|建议|去哪|玩什么|做什么|点子|方案|灵感)/.test(text)) {
    return '给你三个不同风格的思路：\n\n• **轻松局**：公园野餐 + 飞盘，预算低、参与门槛低。\n• **手作局**：陶艺 / 烘焙体验课，结束后还能带走作品。\n• **烧脑局**：桌游馆主题局，提前分组，适合不太熟的团队破冰。\n\n如果告诉我人数和预算，我可以继续帮你拆成待办清单。';
  }

  // 10) 周报模板
  if (/周报/.test(text) && /(写|模板|生成|帮我|框架)/.test(text)) {
    return '给你一个不容易写空的周报框架：\n\n**本周完成**\n- 事项 + 结果（尽量带数字）\n\n**关键进展**\n- 对齐了什么 / 推进到哪一步\n\n**问题与风险**\n- 卡点 + 需要的支持\n\n**下周计划**\n- 1. ……\n- 2. ……\n\n把你这一周做的事用几句话发给我，说「总结一下：……」，我可以先帮你整理成要点。';
  }

  // 11) 情绪回应
  if (/(好累|太累|疲惫|好烦|压力好大|焦虑|难过|不开心|崩溃)/.test(text)) {
    return '听起来今天真的不太轻松。先深呼吸一下，喝口水，允许自己歇一会儿。\n\n如果事情太多，可以告诉我都有哪些，我帮你把它们拆成一份清晰的待办；或者让我把相关的聊天记录整理成纪要，至少不用再翻几百条消息。';
  }
  if (/(太好了|好开心|真开心|太棒了|好耶|哈哈哈)/.test(text)) {
    return '哈哈，隔着屏幕都感受到你的好心情了 😄 有什么好消息想分享一下吗？';
  }

  // 12) 问候 / 感谢 / 告别
  if (/^(在吗|在不在|你好|您好|嗨|哈喽|hello|hi|早上好|上午好|中午好|下午好|晚上好|早安)[\s!！~～。.,，]*$/i.test(lower)) {
    const hour = now.getHours();
    const timeGreeting = hour < 6 ? '这么晚还没睡呀' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好';
    return `${timeGreeting}，${name}！我在的～ 想聊点什么，或者要我帮你整理哪段聊天记录？`;
  }
  if (/(谢谢|感谢|辛苦了|thanks|thank you)/i.test(text) && text.length <= 24) {
    return '不客气～ 能帮上忙就好。还有聊天记录要整理，或者想聊点什么，随时叫我。';
  }
  if (/^(再见|拜拜|晚安|先走了|回头聊|bye)[\s!！~～。.,，]*$/i.test(lower)) {
    return '回头见！有需要整理纪要或聊天，随时叫我。';
  }

  // 13) 兜底：诚实说明本地模式的边界，同时给出可执行建议
  const topic = compactPreview(text, 24);
  if (/[？?]|吗$|呢$/.test(text)) {
    return `关于「${topic}」，我现在是本地模式，给不出特别可靠的深入回答——这类开放问题接入在线大模型后会好很多。\n\n这些事我可以马上帮你做：\n• 整理聊天记录：「整理产品研发小组的聊天记录」\n• 提炼一段文字：「总结一下：……」\n• 算数、查时间、讲个笑话，或者陪你梳理思路\n\n如果这是工作里的问题，也可以把背景多告诉我一点，我尽量按条理帮你拆解。`;
  }
  return `嗯，我在听。关于「${topic}」，可以再多说一点背景吗？\n\n我现在运行在本地演示模式，太开放的话题可能接不住；不过整理聊天记录、提炼要点、算数、列待办模板这些事都很拿手。`;
}

/* ───────────────────────────── LLM 适配 ───────────────────────────── */

function parseJsonLoose(text) {
  let s = String(text ?? '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) s = s.slice(start, end + 1);
  return JSON.parse(s);
}

function normalizeLlmSummary(raw, fallback) {
  const asString = (v, d = '') => (typeof v === 'string' && v.trim() ? v.trim() : d);
  const asStringArray = (v) =>
    Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean) : [];
  const topics = Array.isArray(raw?.topics)
    ? raw.topics
        .map((t) => ({
          title: asString(t?.title, '议题'),
          points: asStringArray(t?.points),
        }))
        .filter((t) => t.points.length)
    : [];
  const actionItems = Array.isArray(raw?.actionItems)
    ? raw.actionItems
        .map((a) =>
          typeof a === 'string'
            ? { task: a.trim(), owner: '待定', due: '未注明' }
            : {
                task: asString(a?.task),
                owner: asString(a?.owner, '待定'),
                due: asString(a?.due, '未注明'),
              },
        )
        .filter((a) => a.task)
    : [];
  return {
    title: asString(raw?.title, fallback.title).slice(0, 60),
    overview: asString(raw?.overview, fallback.overview),
    topics: topics.length ? topics : fallback.topics,
    decisions: asStringArray(raw?.decisions),
    actionItems,
    openQuestions: asStringArray(raw?.openQuestions),
    participants: fallback.participants,
  };
}

export function createAgent({ store, config = {}, logger = console }) {
  const llm = {
    baseUrl: String(config.llmBaseUrl || '').trim().replace(/\/+$/, ''),
    apiKey: String(config.llmApiKey || '').trim(),
    model: String(config.llmModel || '').trim(),
    timeoutMs: Number(config.llmTimeoutMs) || 45000,
  };
  const enabled = Boolean(llm.baseUrl && llm.apiKey && llm.model);
  const mode = enabled ? 'llm' : 'local';

  function completionsUrl() {
    return /\/chat\/completions$/i.test(llm.baseUrl) ? llm.baseUrl : `${llm.baseUrl}/chat/completions`;
  }

  async function callLLM(messages, { temperature = 0.6, maxTokens = 900 } = {}) {
    if (!enabled) throw new Error('LLM 未配置');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), llm.timeoutMs);
    try {
      const res = await fetch(completionsUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${llm.apiKey}`,
        },
        body: JSON.stringify({
          model: llm.model,
          messages,
          temperature,
          max_tokens: maxTokens,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 160);
        throw new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
      }
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) throw new Error('模型返回内容为空');
      return content.trim();
    } finally {
      clearTimeout(timer);
    }
  }

  /* ─────────────────────── 生成并保存聊天纪要 ─────────────────────── */

  async function summarizeConversation({ conversationId, userId, scope = '50' }) {
    if (!SCOPE_LABELS[scope]) throw agentError('不支持的整理范围');
    const conv = store.getConversationDto(conversationId, userId);
    if (!conv) throw agentError('会话不存在或你没有访问权限', 404);
    const now = Date.now();
    const allMessages = store.getMessagesForSummary(conversationId, scope, now);
    if (!allMessages.length) throw agentError('所选范围内没有可整理的消息');

    const messages = allMessages.length > MAX_LLM_MESSAGES ? allMessages.slice(-MAX_LLM_MESSAGES) : allMessages;
    const localContent = buildLocalSummary({ conversationName: conv.title, messages });

    let content = localContent;
    let engine = 'local';
    let fallbackNote = '';

    if (enabled) {
      const transcript = messages
        .map((m) => {
          const who = m.senderIsBot ? 'AI 助手' : m.senderName;
          return `[${formatDateTime(m.createdAt)}] ${who}: ${m.content}`;
        })
        .join('\n');
      const systemPrompt = [
        '你是专业的会议纪要助理。请根据给出的聊天记录，生成结构化、可执行的中文纪要。',
        '只输出一个 JSON 对象，不要输出 Markdown 代码块、注释或任何额外解释。JSON 结构如下：',
        '{',
        '  "title": "纪要标题（不超过 24 字）",',
        '  "overview": "2-4 句话的概要，交代背景、主要讨论和结果",',
        '  "topics": [{"title": "议题名", "points": ["要点1", "要点2"]}],',
        '  "decisions": ["已经明确决定或达成共识的事项，没有就给空数组"],',
        '  "actionItems": [{"task": "具体待办", "owner": "负责人姓名，不确定填待定", "due": "截止时间，没有填未注明"}],',
        '  "openQuestions": ["尚未解决、需要后续确认的问题，没有就给空数组"]',
        '}',
        '要求：只依据聊天记录，不要编造；合并重复信息；保留关键的人名、时间、数字；使用简洁自然的中文。',
      ].join('\n');
      try {
        const rawText = await callLLM(
          [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: `会话名称：${conv.title}\n整理范围：${SCOPE_LABELS[scope]}\n消息条数：${messages.length}\n\n聊天记录：\n${transcript}`,
            },
          ],
          { temperature: 0.2, maxTokens: 1600 },
        );
        const raw = parseJsonLoose(rawText);
        content = normalizeLlmSummary(raw, localContent);
        engine = 'llm';
      } catch (error) {
        logger.warn?.(`[agent] 在线纪要生成失败，已回退本地模式：${error.message}`);
        fallbackNote = 'llm_failed';
      }
    }

    const meta = {
      conversationName: conv.title,
      rangeLabel: SCOPE_LABELS[scope],
      messageCount: messages.length,
      periodStart: messages[0].createdAt,
      periodEnd: messages[messages.length - 1].createdAt,
      participants: content.participants || localContent.participants,
      engine,
      createdAt: now,
    };
    const markdown = toMarkdown(content, meta);
    const summary = store.createSummary({
      conversationId,
      createdBy: userId,
      title: content.title,
      rangeLabel: SCOPE_LABELS[scope],
      messageCount: messages.length,
      periodStart: meta.periodStart,
      periodEnd: meta.periodEnd,
      engine,
      content,
      markdown,
      createdAt: now,
    });
    return { summary, engine, fallbackNote };
  }

  /* ─────────────────────── Agent 对话意图识别 ─────────────────────── */

  function matchNamedConversation(text, convs, currentConv) {
    const sorted = [...convs].sort((a, b) => b.title.length - a.title.length);
    for (const c of sorted) {
      const names = [c.title];
      if (c.type === 'group') {
        const base = c.title.replace(/(小组|群聊|群|讨论组|项目组)$/u, '');
        if (base.length >= 2 && base !== c.title) names.push(base);
      }
      for (const name of names) {
        if (name && text.includes(name)) return c;
      }
    }
    return null;
  }

  function detectScope(text) {
    if (/(最近|近)?\s*(7|七)\s*天|一周内|本周内|这周内/.test(text)) return '7d';
    if (/(全部|所有|完整|以来|历史)/.test(text)) return 'all';
    return '50';
  }

  function guidanceForTargets(convs) {
    const targets = convs.filter((c) => !c.isBot);
    if (!targets.length) {
      return '你目前还没有其他可以整理的会话。先去通讯录发起一个私聊，或创建一个群聊，再回来找我吧～';
    }
    const lines = targets.slice(0, 5).map((c) => {
      const kind = c.type === 'group' ? '群聊' : '私聊';
      return `• 整理${kind}「${c.title}」的聊天记录`;
    });
    return [
      '你想整理哪个会话的聊天记录？把会话名带上就行，比如：',
      '',
      ...lines,
      '',
      '也可以指定范围，例如「整理产品研发小组最近 7 天的聊天记录」或「整理全部聊天记录」。',
    ].join('\n');
  }

  /**
   * 在生成回复前判断是否是「整理聊天记录」指令。
   * 返回 { type: 'summary', target, scope } | { type: 'guidance', content } | null
   */
  function routeSummaryIntent({ text, senderId, currentConv }) {
    const hasCue = /(整理|总结|归纳|汇总|提炼|纪要|梳理)/.test(text);
    if (!hasCue) return null;
    const chatWords = /(聊天记录|聊天|消息|对话|群聊|私聊|记录|群里|这里|刚才|上面|我们|咱俩)/.test(text);
    if (!chatWords) return null;

    const convs = store.listConversationsForUser(senderId);

    // 1) 明确点名了某个会话
    const named = matchNamedConversation(text, convs, currentConv);
    if (named) return { type: 'summary', target: named, scope: detectScope(text) };

    // 2) 在群聊里 @ 我：默认整理当前群
    if (currentConv.type === 'group') {
      return { type: 'summary', target: currentConv, scope: detectScope(text) };
    }

    // 3) 在与 AI 的私聊里：提到「我们/刚才/这里」则整理当前对话
    if (currentConv.isBot) {
      if (/(我们|咱们|咱俩|刚才|刚刚|上面|这里|当前|这个对话|这段对话|和你|和你聊)/.test(text)) {
        return { type: 'summary', target: currentConv, scope: detectScope(text) };
      }
      return { type: 'guidance', content: guidanceForTargets(convs), convs };
    }

    return { type: 'summary', target: currentConv, scope: detectScope(text) };
  }

  function buildLlmChatMessages({ conv, prompt, sender, history, currentId }) {
    const nowText = formatDateTime(Date.now());
    const recent = history.slice(-18).filter((m) => m.id !== currentId);
    if (conv.type === 'group' || !conv.isBot) {
      const transcript = recent
        .map((m) => {
          const who = m.senderIsBot ? '小微（AI 助手）' : m.senderName;
          return `[${formatDateTime(m.createdAt)}] ${who}: ${m.content}`;
        })
        .join('\n');
      return [
        {
          role: 'system',
          content: [
            '你是微聊群聊里的 AI 助手「小微」，友好、简洁、靠谱，用中文回答。',
            `当前时间：${nowText}。当前会话：「${conv.title}」。`,
            '下面是被 @ 之前最近的群聊记录，仅用于理解上下文，不要逐条复述：',
            transcript || '（暂无更早的消息）',
            '请直接回答被 @ 的请求；如果对方让你整理聊天记录，可以建议他在会话里点「整理记录」，或直接说「整理一下」。',
          ].join('\n'),
        },
        { role: 'user', content: `【${sender.displayName}】${prompt}` },
      ];
    }
    const messages = [
      {
        role: 'system',
        content: [
          '你是微聊里的 AI 助手「小微」，友好、简洁、靠谱，用中文回答。',
          `当前时间：${nowText}。`,
          '你可以正常聊天、回答问题和给建议。用户还可以在任意会话点「整理记录」，或直接对你说「整理某个会话的聊天记录」。',
          '不要声称自己完成了实际做不到的操作；不确定时坦诚说明。',
        ].join('\n'),
      },
    ];
    for (const m of recent) {
      if (m.senderIsBot) messages.push({ role: 'assistant', content: m.content });
      else messages.push({ role: 'user', content: m.content });
    }
    messages.push({ role: 'user', content: prompt });
    return messages;
  }

  /**
   * 处理一条发给 Agent 的消息（私聊 AI 或群聊 @AI），返回文本回复。
   */
  async function respond({ conversationId, senderId, text, currentMessageId = null }) {
    const conv = store.getConversationDto(conversationId, senderId);
    if (!conv) throw agentError('会话不存在或没有访问权限', 404);
    const sender = store.getUserById(senderId);
    let prompt = stripMention(text);
    if (!prompt) prompt = '你好';

    // 1) 整理聊天记录
    const routed = routeSummaryIntent({ text: prompt, senderId, currentConv: conv });
    if (routed?.type === 'summary') {
      const { summary } = await summarizeConversation({
        conversationId: routed.target.id,
        userId: senderId,
        scope: routed.scope,
      });
      const savedLine = `✅ 已保存到「AI 纪要」（${summary.engine === 'llm' ? '在线模型整理' : '本地模式整理'}，共 ${summary.messageCount} 条消息），可以随时回看或导出。`;
      return {
        content: `${summary.markdown}\n\n${savedLine}`,
        summaryCreated: true,
        summaryConversationIds: store.getMemberIds(routed.target.id),
      };
    }
    if (routed?.type === 'guidance') {
      return { content: routed.content };
    }

    // 2) 开放域对话
    const history = store.getRecentMessages(conversationId, 20);
    if (enabled) {
      try {
        const reply = await callLLM(buildLlmChatMessages({ conv, prompt, sender, history, currentId: currentMessageId }), {
          temperature: 0.7,
          maxTokens: 900,
        });
        return { content: reply };
      } catch (error) {
        logger.warn?.(`[agent] 在线对话失败，已回退本地模式：${error.message}`);
        const local = localChatReply(prompt, { sender, history, currentId: currentMessageId });
        return { content: `${local}\n\n> 在线模型暂时不可用，本条回复由本地模式生成。` };
      }
    }
    return { content: localChatReply(prompt, { sender, history, currentId: currentMessageId }) };
  }

  return {
    mode,
    enabled,
    model: enabled ? llm.model : null,
    respond,
    summarizeConversation,
    // 导出供测试使用
    _internals: { evaluateExpression, extractMathExpression, routeSummaryIntent, localChatReply },
  };
}
