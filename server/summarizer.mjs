/**
 * 本地纪要引擎：不依赖任何大模型，用规则从聊天记录中抽取
 * 议题、结论、待办与待确认问题。它也是在线模型不可用时的兜底方案。
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const SEGMENT_GAP_MS = 6 * 60 * 60 * 1000;
const MAX_TOPICS = 5;

const DECISION_RE =
  /(?:就这么定|这么定|决定|已确定|确定(?:用|按|采用|为|由|下来)|统一(?:为|用|按|成|采用|使用)|结论(?:是|为|：)|最终(?:确定|决定|方案)|达成一致|同意|那就|先用|就用|先做|先按|采用|就按|按这个来|下版再做|先不|优先)/;

const ACTION_RE =
  /(?:负责|跟进|我(?:来|这边|今晚|今天|明天|周[一二三四五六日天]?|先|也|把|准备(?!了)|会|要(?!不)|去|再)|记得|提醒|落实|搞定|准备(?!了))/;

const DUE_RE =
  /((?:下周|本周|这周|周|星期)[一二三四五六日天]|今天|今晚|明天|后天)(?:\s*(?:上午|下午|晚上|中午|傍晚))?(?:\s*\d{1,2}(?:\s*[:：]\s*\d{2}|点(?:半)?))?(?:\s*(?:之前|下班前|上班前|前))?/;

const QUESTION_WORD_RE =
  /(还是|怎么|怎样|哪|是否|有没有|多少|什么|为什么|能不能|要不要|谁|何时|多久|吗|呢|如何|可不可以|够不够)/;

const STOP_GRAMS = new Set([
  '我们', '你们', '他们', '大家', '这个', '那个', '这些', '那些', '什么', '怎么', '怎样',
  '为什么', '哪家', '哪个', '哪些', '哪里', '是否', '有没有', '多少', '几个', '一下', '一个',
  '两个', '三个', '可以', '还是', '或者', '然后', '另外', '还有', '已经', '现在', '时候',
  '如果', '因为', '所以', '但是', '不过', '而且', '就是', '不是', '没有', '还没', '没定',
  '默认', '最近', '记录', '整理', '聊天', '消息', '历史', '起来', '出来', '一点', '一些',
  '这样', '那样', '这么', '那么', '自己', '觉得', '建议', '问题', '大家有', '有建', '议吗',
  '的吗', '了吗', '是不', '可以放', '放到', '下一', '一版', '下版', '先自', '自动', '生成',
  '家好', '好那', '那这', '这个好', '要有', '不要', '只做', '简单', '摘要',
]);

const TOPIC_RULES = [
  { label: '技术方案', re: /后端|前端|Node\.?js|SQLite|SSE|数据库|架构|REST|实时消息|消息收发|会话列表|联调/ },
  { label: '界面与体验', re: /设计稿|高保真|主色|布局|侧边栏|三栏|空状态|加载状态|界面|交互|白屏|卡片|入口/ },
  { label: '原型范围', re: /原型范围|这版|先做|功能|范围对齐|目标|演示私聊|需求/ },
  { label: '规则确认', re: /就这么定|同意|可选|下版再做|下一版|自己选|上传|统一/ },
  { label: '聊天记录整理', re: /纪要|整理结果|整理记录|整理范围|聊天记录|导出|摘要/ },
  { label: 'AI 助手', re: /AI\s*助手|@AI|大模型|小微|触发回复|本地模式/ },
  { label: '演示准备', re: /演示脚本|种子数据|演示账号|演示环境|内部演示|彩排|演示时|讲解|验收|演示/ },
  { label: '排期与截止', re: /截止|封版|下班前|周四|周五|周[一二三四五六日天].{0,4}(?:前|封版|演示|彩排)/ },
];

const pad = (n) => String(n).padStart(2, '0');

export function formatDateTime(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDateShort(ms) {
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function truncate(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function stripAck(text) {
  return String(text ?? '')
    .replace(/^@(?:AI助手|小微|AI)\s*/i, '')
    .replace(/^(?:收到|好的|好|明白|没问题|可以|嗯|行)[，,。.！!\s]*/, '')
    .trim();
}

function cleanTask(text) {
  let s = String(text ?? '').replace(/^@(?:AI助手|小微|AI)\s*/i, '').trim();
  for (let i = 0; i < 5; i += 1) {
    const prev = s;
    s = stripAck(s);
    s = s.replace(/^(?:那|然后|另外|对了|提醒一下|这边)[，,。\s]*/, '').trim();
    if (s === prev) break;
  }
  return s.replace(/\s+/g, ' ').trim();
}

function cleanPoint(text) {
  let s = String(text ?? '').trim();
  for (let i = 0; i < 3; i += 1) {
    const prev = s;
    s = stripAck(s);
    s = s.replace(/^(?:那|然后|另外|对了)[，,。\s]*/, '').trim();
    if (s === prev) break;
  }
  return s;
}

function tokenize(text) {
  const tokens = new Set();
  const runs = String(text ?? '').match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of runs) {
    if (run.length === 1) continue;
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2));
  }
  for (const m of String(text ?? '').match(/\d+(?:\.\d+)?|[a-zA-Z]{2,}/g) || []) {
    tokens.add(m.toLowerCase());
  }
  return tokens;
}

function informativeTokens(text) {
  return [...tokenize(text)].filter((t) => !STOP_GRAMS.has(t));
}

function endsWithQuestion(text) {
  return /[？?]\s*$/.test(String(text ?? '').trim());
}

export function extractDue(text) {
  const m = String(text ?? '').match(DUE_RE);
  return m ? m[0].replace(/\s+/g, ' ').trim() : '未注明';
}

function extractOwner(text, senderName, memberNames) {
  const content = String(text ?? '');
  if (/(大家|各位|全员)/.test(content) && !/我(?:来|负责|这边|把|会|先)/.test(content)) return '全员';
  for (const name of memberNames) {
    if (!name || name === senderName) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`${escaped}(?:负责|来|跟进|准备|完成|确认|整理|做)`).test(content)) return name;
  }
  return senderName || '待定';
}

function segmentsOf(messages) {
  const segments = [];
  let current = [];
  let lastTime = null;
  for (const msg of messages) {
    if (lastTime != null && msg.createdAt - lastTime > SEGMENT_GAP_MS && current.length) {
      segments.push(current);
      current = [];
    }
    current.push(msg);
    lastTime = msg.createdAt;
  }
  if (current.length) segments.push(current);
  return segments;
}

function topicTitleFor(segment) {
  // 很短的收尾段落（提醒、待定事项）单独给一个更贴切的标题
  if (segment.length <= 4 && /(提醒|辛苦|收尾|后面再定|待定|先这样|没定)/.test(segment.map((m) => m.content).join(' '))) {
    return '收尾与待定事项';
  }
  const scores = TOPIC_RULES.map((rule) => ({ label: rule.label, count: 0 }));
  for (const msg of segment) {
    if (msg.senderIsBot) continue;
    TOPIC_RULES.forEach((rule, idx) => {
      if (rule.re.test(msg.content)) scores[idx].count += 1;
    });
  }
  const picked = scores
    .map((s, idx) => ({ ...s, idx }))
    .filter((s) => s.count > 0)
    .sort((a, b) => b.count - a.count || a.idx - b.idx)
    .slice(0, 2)
    .map((s) => s.label);
  if (picked.length) return picked.join(' · ');
  const first = segment.find((m) => !m.senderIsBot && m.content.length >= 8) || segment[0];
  return first ? `${truncate(cleanPoint(first.content), 16)}` : '讨论要点';
}

function extractQuestions(messages) {
  const questions = [];
  messages.forEach((msg, index) => {
    if (msg.senderIsBot) return;
    const re = /([^？?。！!\n]+[？?])/g;
    let match;
    while ((match = re.exec(msg.content))) {
      let q = match[1].trim();
      const colon = Math.max(q.lastIndexOf('：'), q.lastIndexOf(':'));
      if (colon >= 0 && colon < q.length - 2) {
        const prefix = q.slice(0, colon);
        const rest = q.slice(colon + 1).trim();
        if (rest.length >= 5 && /问题|没定|确认|问|如下|几点/.test(prefix)) q = rest;
      }
      q = q.replace(/^(?:另外|还有|然后|对了|以及)[，,\s]*/, '').trim();
      if (q.length < 6 || q.length > 140) continue;
      if (!QUESTION_WORD_RE.test(q)) continue;
      const tokens = informativeTokens(q);
      if (!tokens.length) continue;
      questions.push({ text: q, index, tokens, content: msg.content });
    }
  });
  return questions;
}

function questionResolved(question, messages) {
  for (let j = question.index + 1; j < messages.length; j += 1) {
    const later = messages[j];
    if (later.senderIsBot) continue;
    const content = later.content.trim();
    // 明显的附和式回答，例如「可以，就按这个来。」
    if (j - question.index <= 3 && /^(?:可以|好|行|同意|没问题|就按|按这个|就这么|准了)/.test(content)) {
      return true;
    }
    // 「后面再定 / 还没定」这类延期表态不算解决
    if (/(?:再定|还没定|待定|后面再|晚点再|以后再|回头再|之后再)/.test(content)) continue;
    if (endsWithQuestion(content)) continue;
    const tokens = informativeTokens(content);
    if (!tokens.length) continue;
    const laterSet = new Set(tokens);
    if (question.tokens.some((t) => laterSet.has(t))) return true;
  }
  return false;
}

function scorePoint(msg, used) {
  const content = msg.content;
  let score = 0;
  const len = content.length;
  if (len >= 12 && len <= 95) score += 1;
  if (/(要|需要|建议|目标|最好|不要|避免|补|确认|准备|支持|希望|注意|重点|必须|可以|加了|统一)/.test(content)) score += 2;
  if (len < 8) score -= 2;
  if (endsWithQuestion(content)) score -= 1.5;
  if (/^(大家好|收到|好的|谢谢|辛苦|哈哈|赞|牛)/.test(content) && len < 16) score -= 3;
  if (used) score -= 3.5;
  for (const rule of TOPIC_RULES) {
    if (rule.re.test(content)) {
      score += 0.3;
      break;
    }
  }
  return score + Math.min(len, 80) / 200;
}

export function buildLocalSummary({ conversationName, messages }) {
  const usable = messages.filter((m) => m.content && m.content.trim());
  const empty = {
    title: `${conversationName} · 聊天纪要`,
    overview: '所选范围内没有可整理的消息。',
    topics: [],
    decisions: [],
    actionItems: [],
    openQuestions: [],
    participants: [],
  };
  if (!usable.length) return empty;

  const segments = segmentsOf(usable);
  const humanNames = [];
  for (const m of usable) {
    if (!m.senderIsBot && m.senderName && !humanNames.includes(m.senderName)) humanNames.push(m.senderName);
  }
  const memberNames = humanNames;

  // 1) 已确定事项
  const decisions = [];
  const decisionIndices = new Set();
  usable.forEach((msg, idx) => {
    if (msg.senderIsBot) return;
    const raw = msg.content.trim();
    if (endsWithQuestion(raw) || /[？?].*[？?]/.test(raw)) return;
    if (!DECISION_RE.test(raw)) return;
    const text = truncate(stripAck(raw), 130);
    if (text.length < 6) return;
    if (decisions.some((d) => d === text || d.includes(text) || text.includes(d))) return;
    decisions.push(text);
    decisionIndices.add(idx);
  });
  decisions.splice(5);

  // 2) 待确认问题（被后续消息解决的问题会被过滤）
  const questionCandidates = extractQuestions(usable);
  const openQuestionItems = [];
  const questionIndices = new Set();
  for (const q of questionCandidates) {
    if (openQuestionItems.some((x) => x.text === q.text)) continue;
    if (questionResolved(q, usable)) continue;
    const text = truncate(stripAck(q.text), 130);
    openQuestionItems.push({ text, index: q.index });
    questionIndices.add(q.index);
    if (openQuestionItems.length >= 4) break;
  }

  // 3) 待办事项
  const actionCandidates = [];
  usable.forEach((msg, idx) => {
    if (msg.senderIsBot) return;
    const raw = msg.content.trim();
    if (endsWithQuestion(raw)) return;
    if (/\?/.test(raw) && raw.indexOf('?') < raw.length - 1) return;
    if (!ACTION_RE.test(raw)) return;
    const task = truncate(cleanTask(raw), 110);
    if (task.length < 5) return;
    const due = extractDue(raw);
    const owner = extractOwner(raw, msg.senderName, memberNames);
    let score = 0;
    if (due !== '未注明') score += 4;
    if (/(负责|记得|提醒)/.test(raw)) score += 2;
    if (/(先把|我也|我来|我负责|我这边|准备)/.test(raw)) score += 1;
    score += Math.min(raw.length, 80) / 100;
    actionCandidates.push({ task, owner, due, index: idx, score });
  });
  actionCandidates.sort((a, b) => b.score - a.score || a.index - b.index);
  const pickedActions = [];
  for (const item of actionCandidates) {
    if (pickedActions.some((p) => p.task === item.task)) continue;
    pickedActions.push(item);
    if (pickedActions.length >= 7) break;
  }
  pickedActions.sort((a, b) => a.index - b.index);
  const actionItems = pickedActions.map(({ task, owner, due, index }) => ({ task, owner, due, index }));
  const actionIndices = new Set(actionItems.map((a) => a.index));

  // 4) 议题与要点
  const usedTexts = new Set();
  const topics = [];
  const segs = segments.slice(0, MAX_TOPICS);
  for (const segment of segs) {
    const indices = [];
    segment.forEach((msg) => {
      const idx = usable.indexOf(msg);
      if (idx >= 0 && !msg.senderIsBot) indices.push(idx);
    });
    if (!indices.length) continue;
    const title = topicTitleFor(segment);
    const wanted = Math.min(3, Math.max(1, Math.ceil(indices.length / 2)));
    const ranked = indices
      .map((idx) => ({
        idx,
        score: scorePoint(usable[idx], decisionIndices.has(idx) || actionIndices.has(idx) || questionIndices.has(idx)),
      }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx);
    const chosen = [];
    for (const item of ranked) {
      if (chosen.length >= wanted) break;
      const text = truncate(cleanPoint(usable[item.idx].content), 96);
      if (text.length < 4) continue;
      if ([...usedTexts].some((u) => u === text || u.includes(text) || text.includes(u))) continue;
      chosen.push({ idx: item.idx, text });
      usedTexts.add(text);
    }
    chosen.sort((a, b) => a.idx - b.idx);
    if (chosen.length) topics.push({ title, points: chosen.map((c) => c.text) });
  }

  // 5) 概要
  const periodStart = usable[0].createdAt;
  const periodEnd = usable[usable.length - 1].createdAt;
  const topicText = topics.length ? topics.map((t) => `「${t.title}」`).join('、') : '若干事项';
  let overview =
    `本次「${conversationName}」的聊天发生在 ${formatDateShort(periodStart)} 至 ${formatDateShort(periodEnd)}，` +
    `共有 ${humanNames.length} 位成员参与、${usable.length} 条消息。讨论主要围绕${topicText}展开`;
  if (decisions.length || actionItems.length || openQuestionItems.length) {
    const bits = [];
    if (decisions.length) bits.push(`${decisions.length} 项结论`);
    if (actionItems.length) bits.push(`${actionItems.length} 项待办`);
    if (openQuestionItems.length) bits.push(`${openQuestionItems.length} 个待确认问题`);
    overview += `，共整理出 ${bits.join('、')}。`;
  } else {
    overview += '。';
  }

  return {
    title: `${conversationName} · 聊天纪要`,
    overview,
    topics,
    decisions,
    actionItems: actionItems.map(({ task, owner, due }) => ({ task, owner, due })),
    openQuestions: openQuestionItems.map((q) => q.text),
    participants: humanNames,
  };
}

/** 用于 Agent 对话里的“总结这段文字”能力 */
export function summarizeTextLocally(text) {
  const cleaned = String(text ?? '').trim();
  const sentences = cleaned
    .split(/[\n。！？!?；;]+/)
    .map((s) => s.replace(/^[\s\-*•\d.、)）]+/, '').trim())
    .filter((s) => s.length >= 5);
  if (!sentences.length) return null;

  const scored = sentences.map((s, idx) => {
    let score = 0;
    if (idx < 2) score += 2;
    if (/(决定|结论|重点|目标|需要|负责|截止|必须|关键|结果|核心|务必|统一|完成)/.test(s)) score += 2;
    if (/\d/.test(s)) score += 1;
    if (s.length >= 10 && s.length <= 55) score += 1;
    return { s, idx, score };
  });
  const top = [...scored]
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, 3)
    .sort((a, b) => a.idx - b.idx)
    .map((x) => x.s);

  const todoSentences = sentences
    .filter((s) => /(负责|跟进|需要|记得|完成|截止|安排|落实|推进|待办|TODO|准备)/.test(s))
    .slice(0, 4);

  const lines = ['**内容要点**', ...top.map((s) => `- ${truncate(s, 90)}`)];
  if (todoSentences.length) {
    lines.push('', '**可执行的待办**');
    for (const s of todoSentences) {
      const ownerMatch = s.match(/([\u4e00-\u9fa5]{2,4})(?:负责|来负责|跟进)/);
      const due = extractDue(s);
      const meta = [];
      if (ownerMatch) meta.push(`负责人：${ownerMatch[1]}`);
      if (due !== '未注明') meta.push(`截止：${due}`);
      const suffix = meta.length ? `（${meta.join('；')}）` : '';
      lines.push(`- [ ] ${truncate(s, 90)}${suffix}`);
    }
  }
  return lines.join('\n');
}

/** 将结构化纪要渲染为 Markdown（也用于对话气泡和导出文件） */
export function toMarkdown(content, meta = {}) {
  const lines = [];
  lines.push(`# ${content.title || meta.title || '聊天纪要'}`);
  lines.push('');
  const info = [];
  if (meta.conversationName) info.push(`来源：${meta.conversationName}`);
  if (meta.rangeLabel) info.push(`范围：${meta.rangeLabel}`);
  if (meta.messageCount != null) info.push(`消息数：${meta.messageCount}`);
  if (meta.periodStart && meta.periodEnd) {
    info.push(`时间：${formatDateTime(meta.periodStart)} ~ ${formatDateTime(meta.periodEnd)}`);
  }
  if (info.length) lines.push(`> ${info.join(' · ')}`);
  const info2 = [];
  if (meta.participants?.length) info2.push(`参与人：${meta.participants.join('、')}`);
  if (meta.engine) info2.push(`整理方式：${meta.engine === 'llm' ? '在线大模型' : '本地模式'}`);
  if (meta.createdAt) info2.push(`生成时间：${formatDateTime(meta.createdAt)}`);
  if (info2.length) lines.push(`> ${info2.join(' · ')}`);
  lines.push('');

  lines.push('## 概要');
  lines.push(content.overview || '暂无概要。');
  lines.push('');

  if (content.topics?.length) {
    lines.push('## 核心议题');
    content.topics.forEach((topic, i) => {
      lines.push(`### ${i + 1}. ${topic.title}`);
      for (const point of topic.points || []) lines.push(`- ${point}`);
      lines.push('');
    });
  }

  lines.push('## 已确定事项');
  if (content.decisions?.length) {
    for (const d of content.decisions) lines.push(`- ${d}`);
  } else {
    lines.push('- 暂无明确的决定或共识');
  }
  lines.push('');

  lines.push('## 待办事项');
  if (content.actionItems?.length) {
    for (const a of content.actionItems) {
      const owner = a.owner || '待定';
      const due = a.due && a.due !== '未注明' ? a.due : '未注明';
      lines.push(`- [ ] **${a.task}**（负责人：${owner}；截止：${due}）`);
    }
  } else {
    lines.push('- 暂无明确待办');
  }
  lines.push('');

  lines.push('## 待确认问题');
  if (content.openQuestions?.length) {
    for (const q of content.openQuestions) lines.push(`- ${q}`);
  } else {
    lines.push('- 暂无待确认问题');
  }
  lines.push('');

  lines.push('---');
  lines.push('_由微聊 AI 助手自动整理，内容仅依据所选范围内的聊天记录。_');
  return lines.join('\n');
}
