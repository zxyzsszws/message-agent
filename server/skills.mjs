/**
 * 5 个业务 Skill + 自由问答 的定义与执行体。
 * 每个 Skill 只通过受控 Tool 与权限内查询获取消息，产出结构化结果，由统一渲染器生成 Markdown。
 */
import {
  extractCodes,
  extractKeywordsFromQuery,
  extractTopicTermsFromContext,
  extractTodos,
  extractDecisionsAndKeyPoints,
  participantStats,
  parseProcessDraft,
  signalScore,
  isProcessDraftContent,
  stageForMilestone,
  analyzeEventNarrative,
  formatDateTime,
  formatMDHM,
  formatDateShortSafe,
} from './skills-deps.mjs';

export { renderStructuredMarkdown } from './analysis.mjs';

export const SKILL_REGISTRY = [
  {
    id: 'group_summary',
    name: '群聊信息总结',
    label: '群聊信息总结',
    shortName: '群聊总结',
    icon: '💬',
    description: '提炼指定群聊在选定时间内的核心议题、关键结论、分工与未决问题，支持多群交叉对比。',
    color: '#2563eb',
    recommendedFor: ['管理人员', '运维人员', '一线员工'],
    defaultRangeHint: '默认最近 7 天（以数据基准时间计）',
    examples: {
      管理人员: ['总结网络故障应急处置群本周的关键决策与跨部门协同卡点', '对比云网运营部工作群与智能化项目推进群本周的重点工作'],
      运维人员: ['总结网络运行监控群最近 7 天的告警处置与结论', '整理传输维护协同群最近 3 天的抢修进展'],
      一线员工: ['总结政企客户服务保障群最近一周的客户诉求与回复口径', '帮我整理这个群最近 7 天的关键讨论和待办'],
    },
  },
  {
    id: 'personal_work',
    name: '个人工作分析',
    label: '个人工作分析',
    shortName: '个人分析',
    icon: '🧭',
    description: '围绕本人（或指定同事）在授权会话内的发言与任务，归纳工作重点、产出、协作对象与未闭环事项。',
    color: '#0ea5e9',
    recommendedFor: ['运维人员', '一线员工', '管理人员'],
    defaultRangeHint: '默认最近 7 天（以数据基准时间计）',
    examples: {
      管理人员: ['分析我本周的统筹与协调工作重点', '分析李敏最近 7 天负责的事项和当前进展'],
      运维人员: ['分析我最近 7 天的工作内容和重点产出', '看看陈晨最近一周在处理哪些故障和客户问题'],
      一线员工: ['分析我最近在政企客户保障方面的工作与待办', '整理我本周参与的现场维护与客户沟通重点'],
    },
  },
  {
    id: 'event_progress',
    name: '事件进展分析',
    label: '事件进展分析',
    shortName: '事件进展',
    icon: '📈',
    description: '输入工单/项目编号（如 YS-1108-01、YS-1109、RW-1112），还原真实时间线、根因演变、口径修正与闭环状态。',
    color: '#7c3aed',
    recommendedFor: ['管理人员', '运维人员'],
    defaultRangeHint: '默认检索全部可检索历史，再按里程碑原消息时间过滤',
    examples: {
      管理人员: ['分析 YS-1108-01 在 11月8日 的处理进展', '分析 YS-1109 临港丢包事件的最新状态和根因判断'],
      运维人员: ['梳理 YS-1108-01 的完整处理时间线与根因', '分析 YS-1102 高新区专线现在的闭环情况'],
      一线员工: ['分析 YS-1109 客户投诉最新进展和回访注意事项', '梳理 XM-1143 Skill 改造当前进展'],
    },
  },
  {
    id: 'work_briefing',
    name: '工作简报生成',
    label: '工作简报生成',
    shortName: '工作简报',
    icon: '📋',
    description: '面向日报、周报和专题汇报自动生成结构完整的简报，包含运行概览、重点进展、待办与风险。',
    color: '#059669',
    recommendedFor: ['管理人员', '运维人员', '一线员工'],
    defaultRangeHint: '默认数据基准当日（11月30日）',
    examples: {
      管理人员: ['生成本周云网运行管理工作周报（侧重跨部门风险与协调事项）', '生成 11月30日 运维保障领导简报'],
      运维人员: ['生成 11月30日 网络运行监控工作日报', '生成本周传输维护工作简报'],
      一线员工: ['生成我今天的工作简报', '生成 11月30日 客户服务保障工作简报'],
    },
  },
  {
    id: 'todo_extraction',
    name: '待办事项提取',
    label: '待办事项提取',
    shortName: '待办提取',
    icon: '✅',
    description: '提取指定范围内的任务分工，按人拆分多负责人任务、换算相对截止时间、识别约束条件并核对完成证据。',
    color: '#d97706',
    recommendedFor: ['一线员工', '运维人员', '管理人员'],
    defaultRangeHint: '默认全部可检索时间，便于找出历史未闭环任务',
    examples: {
      管理人员: ['提取 11月30日 各部门负责人新布置的待办事项', '提取与我相关的待办事项，按截止时间排序'],
      运维人员: ['提取我最近的待办事项，标出截止时间和约束要求', '提取 11月30日 我名下未完成的待办'],
      一线员工: ['提取我的待办事项（含截止时间、约束和来源）', '提取 11月30日 客户回访相关的未闭环待办'],
    },
  },
  {
    id: 'free_qa',
    name: '自由提问',
    label: '自由问答',
    shortName: '自由问答',
    icon: '🔍',
    description: '直接用自然语言询问消息细节、数字口径、人物分工或跨群线索，回答均附原始消息引用。',
    color: '#475569',
    recommendedFor: ['管理人员', '运维人员', '一线员工'],
    defaultRangeHint: '默认最近 7 天（以数据基准时间计）',
    examples: {
      管理人员: ['11月网络运营分析里 368 和 312 两个数字有什么区别？', '谁能看到我和李敏的单聊内容？'],
      运维人员: ['北站站点离线到底是多少站，是什么原因？', '临港丢包晚高峰最高丢包率是多少，后来为什么推翻原判断？'],
      一线员工: ['仓储系统恢复登录后是不是业务就全部恢复了？', '年度服务报告里我负责哪部分？'],
    },
  },
];

export function getSkillMeta(id) {
  return SKILL_REGISTRY.find((s) => s.id === id) || SKILL_REGISTRY[SKILL_REGISTRY.length - 1];
}

function targetConvIdsFromInput(ctx) {
  if (Array.isArray(ctx.conversationIds) && ctx.conversationIds.length) return ctx.conversationIds;
  return undefined; // undefined = 全部授权会话
}

function attachConvTitles(messages, titles) {
  return messages.map((m) => ({ ...m, conversationTitle: m.conversationTitle || titles.get(m.conversationId) || m.conversationId }));
}

function uniquePush(arr, id) {
  if (id && !arr.includes(id)) arr.push(id);
}

/* ───────────────────────── 1. 群聊信息总结 ───────────────────────── */

async function runGroupSummary(ctx) {
  const { toolRunner, text, range, titles, directory } = ctx;
  const convsRes = (await toolRunner.runTool('list_accessible_conversations', { type: 'all' }, { purpose: '确认当前用户可检索的群聊与单聊范围' })).data.conversations;
  const groups = convsRes.filter((c) => c.type === 'group');
  const directs = convsRes.filter((c) => c.type === 'direct');

  let selected = targetConvIdsFromInput(ctx);
  if (!selected) {
    const named = convsRes.filter((c) => text.includes(c.title) || (c.type === 'group' && text.includes(c.title.replace(/群$/, ''))));
    if (named.length) selected = named.map((c) => c.id);
    else if (ctx.preferredConversationId && convsRes.some((c) => c.id === ctx.preferredConversationId)) selected = [ctx.preferredConversationId];
    else selected = groups.map((g) => g.id);
  }
  const scopeLabel = selected.map((id) => titles.get(id) || id).join('、');

  const searchRes = (await toolRunner.runTool(
    'search_messages',
    { conversationIds: selected, startTime: range.startTime, endTime: range.endTime, limit: 1800 },
    { purpose: `检索「${scopeLabel}」在 ${range.label} 内的授权消息` },
  )).data;

  const statsRes = (await toolRunner.runTool(
    'get_message_statistics',
    { conversationIds: selected, startTime: range.startTime, endTime: range.endTime },
    { purpose: '统计消息活跃度与主要发言成员' },
  )).data;

  const all = attachConvTitles(searchRes.messages, titles);
  const nonDrafts = all.filter((m) => !m.isProcessDraft);
  const drafts = all.filter((m) => m.isProcessDraft).map((m) => parseProcessDraft(m, directory));
  const participants = participantStats(nonDrafts, directory);

  // 按业务编号或主题聚类形成议题
  const topicBuckets = new Map();
  for (const m of nonDrafts) {
    const codes = extractCodes(m.content);
    const key = codes[0] || (m.content.match(/[\u4e00-\u9fff]{2,4}(?:工单|保障|巡检|联调|排班|回访|评审|总结|报告|演练|故障|指标)/)?.[0] || '日常协同');
    if (!topicBuckets.has(key)) topicBuckets.set(key, []);
    topicBuckets.get(key).push(m);
  }
  const topics = [...topicBuckets.entries()]
    .map(([key, list]) => ({ key, list, score: list.reduce((s, m) => s + Math.max(0, signalScore(m.content).score), 0) + (key === '日常协同' ? -100 : 0) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  const sections = topics.map((t) => {
    const topMsgs = [...t.list]
      .filter((m) => m.content.length >= 10)
      .sort((a, b) => signalScore(b.content).score - signalScore(a.content).score || b.createdAt - a.createdAt)
      .slice(0, 3);
    return {
      title: `议题 · ${t.key}（${t.list.length} 条讨论）`,
      items: topMsgs.map((m) => ({
        text: `${m.content.slice(0, 100)}（${m.senderName}，${formatMDHM(m.createdAt)}，${m.conversationTitle}）`,
        messageIds: [m.id],
      })),
    };
  });

  const todosResult = extractTodos(nonDrafts, { directory, referenceTime: ctx.referenceTime, maxItems: 10 });
  const decisions = extractDecisionsAndKeyPoints(nonDrafts, 6);
  const risks = [];
  for (const m of nonDrafts) {
    if (/待确认|还没定|未闭环|风险|逾期|延期|缺|担心|未接通|待回访|未提交/.test(m.content) && signalScore(m.content).score >= 7) {
      if (!risks.some((r) => r.text.slice(0, 18) === m.content.slice(0, 18))) {
        risks.push({ text: `${m.content.slice(0, 100)}（${m.senderName}，${m.conversationTitle}）`, level: 'medium', messageId: m.id, timeLabel: formatMDHM(m.createdAt) });
      }
    }
    if (risks.length >= 6) break;
  }

  const scopeGroupCount = selected.filter((id) => groups.some((g) => g.id === id)).length;
  const scopeDirectCount = selected.filter((id) => directs.some((d) => d.id === id)).length;
  const caveats = [...new Set(drafts.flatMap((d) => d.caveats))].slice(0, 6);

  const overview = `在 ${range.label} 内，所选范围（${scopeLabel.slice(0, 60)}${scopeLabel.length > 60 ? '…' : ''}）共有 ${nonDrafts.length} 条有效发言消息（另有 ${drafts.length} 份过程/汇总稿供口径参考），${participants.length} 位成员参与发言。内容集中在 ${topics.slice(0, 3).map((t) => `「${t.key}」`).join('、') || '日常协同'} 等方向；共提炼 ${decisions.length} 条关键结论、${todosResult.totalFound} 项待办线索${risks.length ? `，以及 ${risks.length} 项需持续关注的风险/未决点` : ''}。`;

  return {
    kind: 'group_summary',
    title: `${selected.length === 1 ? scopeLabel : '群聊综合'} · 信息总结`,
    overview,
    metrics: [
      { label: '有效消息数', value: String(nonDrafts.length), unit: '条', hint: `检索命中 ${searchRes.totalMatched} 条（含汇总稿）` },
      { label: '覆盖范围', value: `${scopeGroupCount} 群`, unit: scopeDirectCount ? ` + ${scopeDirectCount} 单聊` : '', hint: `均为当前账号授权会话` },
      { label: '参与成员', value: String(participants.length), unit: '人', hint: statsRes.topSenders?.[0] ? `发言最多：${statsRes.topSenders[0].name}` : '' },
      { label: '待办线索', value: String(todosResult.totalFound), unit: '项', hint: '详见待办表，含负责人与截止时间' },
    ],
    sections,
    decisions,
    todos: todosResult.todos,
    totalTodos: todosResult.totalFound,
    risks,
    caveatList: caveats,
    participants,
    rangeLabel: range.label,
    conversationScopeLabel: scopeLabel,
  };
}

/* ───────────────────────── 2. 个人工作分析 ───────────────────────── */

async function runPersonalWork(ctx) {
  const { toolRunner, text, range, titles, directory, user, userId } = ctx;
  // 识别是否指定他人：排除“我/本人”与查询通用词后的已知姓名/昵称
  const candidatesInText = directory.findUsersInText(text).filter((u) => u.id !== userId || !/^(?:我|个人工作)/.test(text) ? !/^(?:帮我分析|分析)我(?:自己)?(?:最近|本周|今天)/.test(text) || u.id !== userId : true);
  const selfPronounOnly = !text.includes(user.displayName) && !/^(?:.*分析)?/.test('') && candidatesInText.length === 0;
  void selfPronounOnly;
  // 若文本含“我”且没有明确其他人名则为自己；若明确出现他人姓名（非“向我/给我”语境）则分析该人
  let target = user;
  for (const u of candidatesInText) {
    if (u.id === userId) continue;
    const escaped = u.displayName;
    const idx = text.indexOf(escaped);
    const before = idx >= 0 ? text.slice(Math.max(0, idx - 2), idx) : '';
    if (!/(给我|向我|替我向)$/.test(before)) {
      target = u;
      break;
    }
  }

  await toolRunner.runTool(
    'query_user_directory',
    { names: [target.displayName] },
    { purpose: `核对分析对象 ${target.displayName} 的岗位、角色与汇报关系` },
  );

  const convIds = targetConvIdsFromInput(ctx);
  const sentRes = (await toolRunner.runTool(
    'search_messages',
    { conversationIds: convIds, senderId: target.id, startTime: range.startTime, endTime: range.endTime, limit: 1500, excludeProcessDrafts: true },
    { purpose: `检索 ${target.displayName} 在授权会话中发出的消息` },
  )).data;

  const mentionedRes = (await toolRunner.runTool(
    'search_messages',
    { conversationIds: convIds, mentionedUserId: target.id, startTime: range.startTime, endTime: range.endTime, limit: 800, excludeProcessDrafts: true },
    { purpose: `检索授权会话中 @${target.displayName}（含群昵称）的协作与指派消息` },
  )).data;

  const sent = attachConvTitles(sentRes.messages, titles);
  const mentioned = attachConvTitles(mentionedRes.messages, titles);
  const mergedPool = attachConvTitles([...sent, ...mentioned], titles);
  const dedupPool = [...new Map(mergedPool.map((m) => [m.id, m])).values()];
  const stats = (await toolRunner.runTool(
    'get_message_statistics',
    { conversationIds: convIds, startTime: range.startTime, endTime: range.endTime, senderId: target.id },
    { purpose: `汇总 ${target.displayName} 的消息分布` },
  )).data;

  const activeConvs = new Set(sent.map((m) => m.conversationId)).size;
  // 主题聚类
  const themeMap = new Map();
  for (const m of sent) {
    const code = extractCodes(m.content)[0];
    const label = code || (m.content.match(/[\u4e00-\u9fff]{2,4}(?:工单|故障|巡检|联调|回访|测试|评审|材料|指标|总结|告警|线路|客户|简报|需求)/)?.[0]) || '日常沟通协同';
    if (!themeMap.has(label)) themeMap.set(label, []);
    themeMap.get(label).push(m);
  }
  const themes = [...themeMap.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 5);
  const sections = [
    {
      title: `主要工作方向（按发言主题归纳）`,
      items: themes.map(([name, list]) => {
        const sample = [...list].sort((a, b) => signalScore(b.content).score - signalScore(a.content).score)[0];
        return {
          text: `${name}：相关发言 ${list.length} 条。代表内容：“${sample.content.slice(0, 70)}”（${formatMDHM(sample.createdAt)}，${sample.conversationTitle}）`,
          messageIds: [sample.id],
        };
      }),
    },
  ];

  const outputs = sent
    .filter((m) => /完成|已提交|已发|通过|确认|核实|复测|整理|交付|恢复|定位|修正|汇总/.test(m.content) && signalScore(m.content).score >= 7)
    .sort((a, b) => signalScore(b.content).score - signalScore(a.content).score)
    .slice(0, 6)
    .map((m) => ({ text: `${m.content.slice(0, 105)}（${formatMDHM(m.createdAt)} · ${m.conversationTitle}）`, messageIds: [m.id] }));
  if (outputs.length) sections.push({ title: '阶段性产出与推进动作', items: outputs });

  const todosResult = extractTodos(dedupPool, { directory, referenceTime: ctx.referenceTime, targetUserIds: [target.id], maxItems: 12 });
  const openTodos = todosResult.all.filter((t) => t.statusType !== 'done');
  const roleAngle = {
    管理人员: '从管理视角看，发言侧重目标部署、资源协调、进度督办与结果审核',
    运维人员: '从技术运维视角看，工作以故障研判、指标分析、现场处置协调与复测验证为主',
    一线员工: '从一线执行视角看，工作聚焦现场任务落实、客户响应回访与具体交付物推进',
  }[target.role] || '';

  const overview = `${target.displayName}（${target.department}·${target.position}，${target.role}）在 ${range.label} 内、你可访问的会话中共有 ${sent.length} 条非汇总稿发言，活跃于 ${activeConvs} 个会话，被他人 @ 提及 ${mentioned.length} 次。${roleAngle}。结合授权范围内的指派与回执消息，当前识别出 ${openTodos.length} 项尚未见完成回执的事项。`;

  return {
    kind: 'personal_work',
    title: `${target.displayName} · 个人工作分析`,
    overview,
    metrics: [
      { label: '个人发言', value: String(sent.length), unit: '条', hint: `覆盖 ${activeConvs} 个授权会话` },
      { label: '被@协作', value: String(mentioned.length), unit: '次', hint: '含群内 @ 与单聊提及（仅你可见会话）' },
      { label: '未闭环事项', value: String(openTodos.length), unit: '项', hint: '含已逾期与未见完成回执的任务' },
      { label: '分析视角', value: target.role, hint: `${target.department} · ${target.position}` },
    ],
    sections,
    todos: todosResult.todos,
    totalTodos: todosResult.totalFound,
    participants: participantStats(mentioned, directory),
    risks: todosResult.todos.filter((t) => t.statusType === 'overdue').slice(0, 5).map((t) => ({
      text: `${t.owner} 的「${t.task.slice(0, 40)}」已超截止时间（${formatDateTime(t.dueTime)}）未见完成记录`,
      level: 'high',
      messageId: t.sourceMessageIds[0],
    })),
    permissionScopeNote: `个人工作分析仅在「${user.displayName}」有权限查看的会话与可见时间窗内统计 ${target.displayName} 的公开群内发言与被@消息，不包含其私密单聊或未共享群聊。`,
    rangeLabel: range.label,
    conversationScopeLabel: convIds?.map((id) => titles.get(id) || id).join('、') || '全部可检索会话（仅限本人可见范围）',
  };
}

/* ───────────────────────── 3. 事件进展分析 ───────────────────────── */

async function runEventProgress(ctx) {
  const { toolRunner, store, text, range, titles, directory, userId } = ctx;
  await toolRunner.runTool('list_accessible_conversations', { type: 'all' }, { purpose: '确认事件跨群检索时的可用会话边界' });

  let codes = extractCodes(text);
  let explicit = [];
  if (!codes.length) {
    // 用事件关键词找候选编号
    const kws = extractKeywordsFromQuery(text, directory);
    if (kws.length) {
      const probe = await toolRunner.runTool(
        'search_messages',
        { conversationIds: targetConvIdsFromInput(ctx), keywords: kws, keywordMode: 'any', limit: 400 },
        { purpose: `未指定工单编号，先按关键词「${kws.join('、')}」定位关联业务编号` },
      );
      const codeFreq = new Map();
      for (const m of probe.data.messages || []) {
        for (const c of extractCodes(m.content)) codeFreq.set(c, (codeFreq.get(c) || 0) + 1);
      }
      codes = [...codeFreq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 1).map(([c]) => c);
    }
  }
  const targetCode = codes[0] || null;
  const convIds = targetConvIdsFromInput(ctx);

  // 第一步：全时间窗内定位该编号的显式消息与汇总稿（汇总稿可能晚于事件日才发出）
  const codeQuery = targetCode || '工单';
  const codeRes = (await toolRunner.runTool(
    'search_messages',
    { conversationIds: convIds, keywords: [codeQuery], keywordMode: 'any', limit: 1500 },
    { purpose: `跨全量可检索时间定位业务编号 ${targetCode || '事件'} 的原始消息与过程汇总稿（不受汇总稿发送日晚于事件日的限制）` },
  )).data;
  explicit = attachConvTitles(codeRes.messages || [], titles);
  const allDrafts = explicit.filter((m) => m.isProcessDraft).map((m) => parseProcessDraft(m, directory));
  const exactDrafts = targetCode ? allDrafts.filter((d) => d.code === targetCode) : allDrafts;
  const effectiveDrafts = exactDrafts.length ? exactDrafts : targetCode ? allDrafts.filter((d) => d.code?.startsWith(`${targetCode}-`)) : allDrafts;

  const relatedSubCodes = [...new Set(allDrafts.map((d) => d.code).filter(Boolean))];

  // 第二步：汇总稿里程碑还原原始消息
  const resolvedItems = [];
  let resolvedCount = 0;
  let unresolvedCount = 0;
  const evidenceMap = toolRunner.getEvidenceMap();
  for (const d of effectiveDrafts) {
    for (const e of d.entries) {
      const orig = e.speakerId
        ? store.findOriginalMessageNear(userId, d.message.conversationId, e.speakerId, e.statedTimeMs, 90 * 1000, e.summaryText)
        : null;
      if (orig) {
        resolvedCount += 1;
        const enriched = { ...orig, conversationTitle: titles.get(orig.conversationId) || orig.conversationTitle || '' };
        if (!evidenceMap.has(orig.id)) evidenceMap.set(orig.id, enriched);
        resolvedItems.push({
          createdAt: orig.createdAt,
          timeLabel: formatDateTime(orig.createdAt),
          text: orig.content,
          summaryText: e.summaryText,
          senderName: orig.senderName,
          conversationTitle: enriched.conversationTitle,
          messageId: orig.id,
          fromDraftId: d.message.id,
          resolved: true,
          subCode: d.code,
        });
      } else {
        unresolvedCount += 1;
        resolvedItems.push({
          createdAt: e.statedTimeMs,
          timeLabel: formatDateTime(e.statedTimeMs),
          text: `${e.summaryText}（${e.speakerName}）`,
          summaryText: e.summaryText,
          senderName: e.speakerName,
          conversationTitle: titles.get(d.message.conversationId) || '',
          messageId: null,
          fromDraftId: d.message.id,
          resolved: false,
          subCode: d.code,
        });
      }
    }
  }

  ctx.addTrace({
    type: 'resolve_original',
    title: '汇总稿时间溯源：回溯原始消息发送时间',
    detail: `从 ${effectiveDrafts.length} 份相关汇总稿中提取里程碑条目，按「发言人 + 原始时间点（±90秒）」在权限时间窗内回溯原消息：成功还原 ${resolvedCount} 条原始消息，${unresolvedCount} 条因退群时间窗或无原文仅保留汇总稿引述（已标注）。未使用汇总稿转发时间替代节点时间。`,
    resolvedCount,
    unresolvedCount,
    draftIds: effectiveDrafts.map((d) => d.message.id),
  });

  // 第三步：按主题词补充检索未显式带编号的关键回复、根因说明与约束
  const topicTerms = targetCode ? extractTopicTermsFromContext(explicit, effectiveDrafts, targetCode) : [];
  let supplemental = [];
  if (topicTerms.length) {
    const supRes = (await toolRunner.runTool(
      'search_messages',
      { conversationIds: convIds, keywords: topicTerms, keywordMode: 'any', startTime: null, endTime: range.endTime, limit: 1500, excludeProcessDrafts: true },
      { purpose: `按事件主题词「${topicTerms.join('、')}」补充检索未带编号的关键根因、复测结论与风险约束` },
    )).data;
    supplemental = attachConvTitles(supRes.messages || [], titles)
      .filter((m) => !m.isProcessDraft && (m.content.includes(targetCode || '___') || signalScore(m.content).score >= 8))
      .sort((a, b) => signalScore(b.content).score - signalScore(a.content).score)
      .slice(0, 18);
  }

  // 合并候选，严格按原消息 createdAt 过滤到请求时间窗
  const inRange = (ts) => (range.startTime == null || ts >= range.startTime) && (range.endTime == null || ts <= range.endTime);
  const mergedMap = new Map();
  const explicitMatched = explicit.filter((m) => {
    if (m.isProcessDraft) return false;
    if (targetCode && !m.content.toUpperCase().includes(targetCode)) return false;
    return inRange(m.createdAt);
  });
  for (const m of explicitMatched) {
    mergedMap.set(m.id, {
      createdAt: m.createdAt,
      timeLabel: formatDateTime(m.createdAt),
      text: m.content,
      senderName: m.senderName,
      conversationTitle: m.conversationTitle,
      messageId: m.id,
      resolved: true,
      subCode: extractCodes(m.content)[0] || targetCode,
    });
  }
  for (const item of resolvedItems) {
    if (!inRange(item.createdAt)) continue; // 关键：11月8日查询绝不混入11月9/10日节点
    const key = item.messageId || `draft:${item.fromDraftId}:${item.timeLabel}:${item.text.slice(0, 12)}`;
    if (!mergedMap.has(key)) mergedMap.set(key, item);
  }
  for (const m of supplemental) {
    if (!inRange(m.createdAt)) continue;
    if (targetCode && m.content.includes(targetCode) === false) {
      // 补充主题词消息仅保留强信号节点，避免跨事件混入
      if (signalScore(m.content).score < 10) continue;
      // 若主题属于明确其他编号则不混入本编号时间线
      const otherCodes = extractCodes(m.content);
      if (otherCodes.length && !otherCodes.includes(targetCode)) continue;
    }
    if (!mergedMap.has(m.id)) {
      mergedMap.set(m.id, {
        createdAt: m.createdAt,
        timeLabel: formatDateTime(m.createdAt),
        text: m.content,
        senderName: m.senderName,
        conversationTitle: m.conversationTitle,
        messageId: m.id,
        resolved: true,
        supplemental: true,
        subCode: extractCodes(m.content)[0] || targetCode,
      });
    }
  }

  const sorted = [...mergedMap.values()].sort((a, b) => a.createdAt - b.createdAt || (a.messageId || '').localeCompare(b.messageId || ''));
  // 控制规模：保留首尾及全部高风险/阶段转折，避免超长
  const trimmed = sorted.length > 45 ? [...sorted.slice(0, 20), ...sorted.filter((x) => /恢复|根因|证据不足|改|风险|承诺/.test(x.text)).slice(0, 15), ...sorted.slice(-10)] : sorted;
  const dedupFinal = [...new Map(trimmed.map((x) => [x.messageId || `${x.timeLabel}-${x.text.slice(0, 10)}`, x])).values()]
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((t, i, arr) => ({
      ...t,
      timeLabel: formatMDHM(t.createdAt),
      stage: stageForMilestone(t.summaryText || t.text, i > 0 ? arr[i - 1].text : ''),
    }));

  const allEvidence = toolRunner.getCollectedEvidence();
  const caveats = [...new Set(effectiveDrafts.flatMap((d) => d.caveats))];
  const narrative = analyzeEventNarrative({
    title: effectiveDrafts[0]?.title || targetCode || '事件',
    code: targetCode,
    timelineItems: sorted.map((t) => ({ ...t, stage: stageForMilestone(t.summaryText || t.text) })),
    allEvidence: [...allEvidence, ...explicit].filter((m, idx, arr) => arr.findIndex((x) => x.id === m.id) === idx),
    caveats,
    referenceTime: ctx.referenceTime,
    range,
  });

  const relatedTodos = extractTodos(allEvidence, { directory, referenceTime: ctx.referenceTime, maxItems: 6 });
  const impactWithIds = narrative.impact.map((txt) => {
    const src = allEvidence.find((m) => m.content && txt.startsWith(m.content.slice(0, 20)));
    return { text: txt, messageIds: src ? [src.id] : [] };
  });

  const sections = [];
  if (relatedSubCodes.length > 1 && targetCode && relatedSubCodes.some((c) => c !== targetCode)) {
    sections.push({
      title: '关联编号与子事件区分（避免混淆）',
      items: relatedSubCodes.map((c) => ({
        text: c === targetCode ? `${c}：本次分析主对象（已隔离分析其专属汇总稿与原文）` : `${c}：与 ${targetCode} 共享前缀但属于不同子事件，已单独区分，未混入本次主时间线`,
        messageIds: effectiveDrafts.filter((d) => d.code === c).slice(0, 1).map((d) => d.message.id),
      })),
    });
  }

  const titleBase = effectiveDrafts.find((d) => d.code === targetCode)?.title || targetCode || '事件进展';
  return {
    kind: 'event_progress',
    title: `${targetCode ? `${targetCode} ` : ''}${titleBase.replace(new RegExp(`^${targetCode || '___'}`), '')} · 进展分析`,
    statusBanner: narrative.statusBanner,
    overview: `${narrative.statusBanner.text} 本次在 ${range.label} 内共归纳 ${dedupFinal.length} 个关键时间节点（全部按原消息发送时间排序）。当前根因研判：${narrative.rootCause}。`,
    rootCause: narrative.rootCause,
    impact: impactWithIds,
    metrics: narrative.metrics,
    timeline: dedupFinal,
    sections,
    todos: relatedTodos.todos,
    totalTodos: relatedTodos.totalFound,
    risks: narrative.risks,
    caveatList: narrative.caveatList,
    rangeLabel: range.label,
    conversationScopeLabel: convIds?.map((id) => titles.get(id) || id).join('、') || '全部授权会话',
  };
}

/* ───────────────────────── 4. 工作简报生成 ───────────────────────── */

async function runWorkBriefing(ctx) {
  const { toolRunner, text, range, titles, directory, user } = ctx;
  const convIds = targetConvIdsFromInput(ctx);
  const scopeLabel = convIds ? convIds.map((id) => titles.get(id) || id).join('、') : '全部可检索授权会话';
  const res = (await toolRunner.runTool(
    'search_messages',
    { conversationIds: convIds, startTime: range.startTime, endTime: range.endTime, limit: 1800 },
    { purpose: `获取「${scopeLabel.slice(0, 50)}」在 ${range.label} 的简报素材` },
  )).data;
  const all = attachConvTitles(res.messages || [], titles);
  const nonDrafts = all.filter((m) => !m.isProcessDraft);
  const drafts = all.filter((m) => m.isProcessDraft).map((m) => parseProcessDraft(m, directory));
  await toolRunner.runTool(
    'get_message_statistics',
    { conversationIds: convIds, startTime: range.startTime, endTime: range.endTime },
    { purpose: '汇总简报所需的消息总量、活跃人数与会话分布指标' },
  );

  // 重点事件/业务专题排行（按编号聚合）
  const codeGroups = new Map();
  for (const m of nonDrafts) {
    for (const c of extractCodes(m.content)) {
      if (!codeGroups.has(c)) codeGroups.set(c, []);
      codeGroups.get(c).push(m);
    }
  }
  const topCodes = [...codeGroups.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 5);
  const focusItems = topCodes.map(([code, list]) => {
    const best = [...list].sort((a, b) => signalScore(b.content).score - signalScore(a.content).score || b.createdAt - a.createdAt)[0];
    const first = [...list].sort((a, b) => a.createdAt - b.createdAt)[0];
    return {
      text: `${code}（${list.length} 条相关讨论，${first.conversationTitle}）：最新关键动态：“${best.content.slice(0, 90)}”（${best.senderName}，${formatMDHM(best.createdAt)}）`,
      messageIds: [best.id],
    };
  });

  const decisions = extractDecisionsAndKeyPoints(nonDrafts, 6);
  const todosResult = extractTodos(nonDrafts, { directory, referenceTime: ctx.referenceTime, maxItems: 10 });
  const openTodos = todosResult.all.filter((t) => t.statusType !== 'done');
  const overdue = openTodos.filter((t) => t.statusType === 'overdue');
  const risks = todosResult.todos
    .filter((t) => t.statusType === 'overdue' || (t.constraints || []).length)
    .slice(0, 5)
    .map((t) => ({
      text: `${t.statusType === 'overdue' ? '【逾期风险】' : '【约束关注】'}${t.owner}「${t.task.slice(0, 36)}」${t.dueTime ? `（截止 ${formatDateTime(t.dueTime)}）` : ''}${t.constraints.length ? `：${t.constraints.join('；')}` : ''}`,
      level: t.statusType === 'overdue' ? 'high' : 'medium',
      messageId: t.sourceMessageIds[0],
      timeLabel: formatMDHM(t.assignedAt),
    }));
  const caveats = [...new Set(drafts.flatMap((d) => d.caveats))].slice(0, 5);

  const sections = [
    { title: '二、重点业务与事件进展', items: focusItems },
  ];
  if (todosResult.todos.length) {
    // 明日/后续重点关注由待办表承担
  }

  const perspective = {
    管理人员: '面向经营管理视角，重点关注整体运行态势、关键事件闭环、逾期任务与跨部门协调风险',
    运维人员: '面向运行保障视角，重点呈现故障处置进展、指标波动原因与待执行的技术核查任务',
    一线员工: '面向执行汇报视角，重点梳理个人/团队承接任务、客户反馈与交付节点',
  }[user.role] || '';

  const overview = `本简报覆盖 ${range.label}、${scopeLabel.slice(0, 50)}${scopeLabel.length > 50 ? '…' : ''} 的授权消息，共统计 ${nonDrafts.length} 条有效发言。${perspective}。期间活跃讨论主题涉及 ${topCodes.slice(0, 3).map(([c]) => c).join('、') || '日常办公与运行保障'}；当前共梳理 ${openTodos.length} 项未闭环待办（其中已逾期 ${overdue.length} 项）${risks.length ? `，需关注 ${risks.length} 项风险与约束` : ''}。`;

  return {
    kind: 'work_briefing',
    title: `${formatDateShortSafe(range.endTime || ctx.referenceTime)} 工作简报`,
    statusBanner: overdue.length
      ? { level: 'warning', label: `需关注 · ${overdue.length} 项任务已逾期`, text: `截至数据基准时间（${formatDateTime(ctx.referenceTime)}），有 ${overdue.length} 项指派任务已过截止时间但尚未检索到提交回执，建议优先督办。` }
      : null,
    overview,
    metrics: [
      { label: '简报消息基数', value: String(nonDrafts.length), unit: '条', hint: `${scopeLabel.slice(0, 20)}` },
      { label: '重点业务专题', value: String(topCodes.length), unit: '个', hint: topCodes.slice(0, 3).map(([c]) => c).join('、') },
      { label: '未闭环待办', value: String(openTodos.length), unit: '项', hint: `其中已逾期 ${overdue.length} 项` },
      { label: '起草角色视角', value: user.role, hint: `${user.department}` },
    ],
    sections,
    decisions,
    todos: todosResult.todos,
    totalTodos: todosResult.totalFound,
    risks,
    caveatList: caveats,
    participants: participantStats(nonDrafts, directory),
    rangeLabel: range.label,
    conversationScopeLabel: scopeLabel,
  };
}

/* ───────────────────────── 5. 待办事项提取 ───────────────────────── */

async function runTodoExtraction(ctx) {
  const { toolRunner, text, range, titles, directory, user, userId } = ctx;
  const mentionedTarget = directory.findUsersInText(text).filter((u) => u.id !== userId || !/我的待办|我名下|我的任务|和我有关|与我相关/.test(text));
  const onlyMine = /我的待办|我(?:名下|负责|手上|最近)的?(?:待办|任务|事项)|和我有关|与我相关|@我(?:的)?/i.test(text) || (onlyMineExplicit(text) && !mentionedTarget.some((u) => u.id !== userId));
  const targetUserIds = mentionedTarget.length && !onlyMine ? mentionedTarget.map((u) => u.id) : onlyMine ? [userId] : null;
  const unfinishedOnly = /未完成|未闭环|还没完成|没完成|进行中|逾期/.test(text);

  const convIds = targetConvIdsFromInput(ctx);
  const scopeLabel = convIds ? convIds.map((id) => titles.get(id) || id).join('、') : '全部可检索授权会话';
  const res = (await toolRunner.runTool(
    'search_messages',
    { conversationIds: convIds, startTime: range.startTime, endTime: range.endTime, limit: 2000, excludeProcessDrafts: true },
    { purpose: `检索 ${range.label} 内「${scopeLabel.slice(0, 50)}」的非汇总稿消息以提取任务指派` },
  )).data;

  let messages = attachConvTitles(res.messages || [], titles);
  // 确保即便 @我的 消息在排序靠后被截断也能覆盖：补充一次 mentionedUserId 检索
  if (onlyMine || targetUserIds?.includes(userId)) {
    const mineMentioned = (await toolRunner.runTool(
      'search_messages',
      { conversationIds: convIds, mentionedUserId: userId, startTime: range.startTime, endTime: range.endTime, limit: 1000, excludeProcessDrafts: true },
      { purpose: `补充检索明确 @${user.displayName}（含群昵称）的指派消息，避免漏掉 @提及任务` },
    )).data;
    messages = [...new Map([...messages, ...attachConvTitles(mineMentioned.messages || [], titles)].map((m) => [m.id, m])).values()];
  }

  await toolRunner.runTool('query_user_directory', {}, { purpose: '解析任务负责人姓名、群昵称与岗位角色映射' });

  const result = extractTodos(messages, {
    directory,
    referenceTime: ctx.referenceTime,
    viewerId: userId,
    onlyMine: Boolean(onlyMine),
    targetUserIds,
    maxItems: 50,
  });
  let todos = result.todos;
  if (unfinishedOnly) todos = todos.filter((t) => t.statusType !== 'done');

  const overdueCount = todos.filter((t) => t.statusType === 'overdue').length;
  const doingCount = todos.filter((t) => t.statusType === 'doing').length;
  const doneCount = todos.filter((t) => t.statusType === 'done').length;
  const openCount = todos.filter((t) => t.statusType === 'open').length;
  const dueSorted = [...todos].filter((t) => t.dueTime).sort((a, b) => a.dueTime - b.dueTime);

  const ownerSummaryMap = new Map();
  for (const t of todos) ownerSummaryMap.set(t.owner, (ownerSummaryMap.get(t.owner) || 0) + 1);
  const ownerSummary = [...ownerSummaryMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);

  const whoLabel = onlyMine ? `${user.displayName}（本人）` : targetUserIds ? targetUserIds.map((id) => directory.canonicalName(id)).join('、') : '所选范围内全部相关责任人';
  return {
    kind: 'todo_extraction',
    title: `${onlyMine ? '我的' : targetUserIds ? `${whoLabel}的` : ''}待办事项清单`,
    overview: `在 ${range.label}、「${scopeLabel.slice(0, 60)}」范围内，围绕「${whoLabel}」共提取 ${todos.length} 项待办（已按负责人拆分多人任务、合并同一任务的重复提醒，并以原消息发送时间为基准换算截止时间）。其中已逾期 ${overdueCount} 项、进行中 ${doingCount} 项、未闭环 ${openCount} 项、已有完成证据 ${doneCount} 项。`,
    metrics: [
      { label: '待办总数', value: String(todos.length), unit: '项', hint: `展示 ${todos.length} / ${result.totalFound}` },
      { label: '已逾期（相对数据基准）', value: String(overdueCount), unit: '项', hint: `数据基准 ${formatDateTime(ctx.referenceTime)}` },
      { label: '未闭环 / 进行中', value: `${openCount + doingCount}`, unit: '项', hint: `未闭环 ${openCount}，进行中 ${doingCount}` },
      { label: '已完成（有回执）', value: String(doneCount), unit: '项', hint: '认领回执不计入完成' },
    ],
    todos,
    totalTodos: todos.length,
    sections: [
      {
        title: '负责人任务分布（按任务项数）',
        items: ownerSummary.map(([name, cnt]) => ({ text: `${name}：${cnt} 项`, messageIds: todos.filter((t) => t.owner === name).slice(0, 3).map((t) => t.sourceMessageIds[0]) })),
      },
      ...(dueSorted.length
        ? [{
            title: '最近时间节点提醒',
            items: dueSorted.slice(0, 5).map((t) => ({ text: `${t.dueText}（${formatDateTime(t.dueTime)}）— ${t.owner}：${t.task.slice(0, 40)} [${t.status}]`, messageIds: t.sourceMessageIds })),
          }]
        : []),
    ],
    risks: todos
      .filter((t) => t.statusType === 'overdue')
      .slice(0, 6)
      .map((t) => ({ text: `【已逾期】${t.owner}：${t.task.slice(0, 50)}（原定截止 ${formatDateTime(t.dueTime)}）`, level: 'high', messageId: t.sourceMessageIds[0], timeLabel: formatDateTime(t.dueTime) })),
    rangeLabel: range.label,
    conversationScopeLabel: scopeLabel,
  };
}

function onlyMineExplicit(text) {
  return /我的|给我自己|本人/.test(text);
}

/* ───────────────────────── 6. 自由问答 ───────────────────────── */

async function runFreeQa(ctx) {
  const { toolRunner, text, range, titles, directory, user, userId } = ctx;
  const codes = extractCodes(text);
  let keywords = codes.length ? codes : extractKeywordsFromQuery(text, directory);
  const convIds = targetConvIdsFromInput(ctx);

  // 若问的是“谁能看到我的单聊”等平台权限问题，直接结合权限模型与工具回答
  if (/谁能看到|谁能查看|谁能检索|领导.{0,6}(?:看到|查看)|单聊.{0,6}(?:保密|可见|权限)|跨群.{0,6}权限/.test(text)) {
    const scope = ctx.permissionScope;
    const convList = (await toolRunner.runTool('list_accessible_conversations', { type: 'direct' }, { purpose: '列出当前账号可见的单聊会话以说明单聊可见性边界' })).data.conversations;
    return {
      kind: 'free_qa',
      title: '权限与数据可见性解答',
      overview: `你的问题涉及平台数据权限规则。以下结论来自服务端权限模型与当前账号（${user.displayName}）的实际会话成员关系。`,
      directAnswer: [
        `1. **单聊仅双方可见**：单聊消息只有会话两名成员能查看，即使是直属领导或部门经理也不能检索下属与他人的单聊。当前你拥有 ${convList.length} 个可检索的业务单聊会话。`,
        `2. **群聊按成员身份与时间窗限定**：只能检索你加入过的群聊；已退群的群只能看到退群时间之前、入群时间之后的消息（例如退群成员不可见退群后消息且不能在群内继续发言）。`,
        `3. **角色不放大检索边界**：管理人员与一线员工遵循同一套会话成员边界，角色仅影响分析视角与推荐问题（如管理人员额外看到仅含次数的汇总统计指标）。`,
        `4. **分析产物归属发起人**：你发起的智能体运行记录、工具调用轨迹和生成的报告仅你本人可查看，其他群成员无法通过报告 ID 或运行 ID 越权读取。`,
      ].join('\n\n'),
      sections: [
        {
          title: '当前账号权限边界摘要',
          items: scope.rules.map((r) => ({ text: r, messageIds: [] })),
        },
      ],
      metrics: [
        { label: '可检索群聊', value: String(scope.groupCount), unit: '个', hint: `含退群历史群 ${scope.exGroupCount} 个` },
        { label: '可检索单聊', value: String(scope.directCount), unit: '个', hint: '不含与 AI 助手的对话' },
        { label: '数据基准时间', value: formatMDHM(scope.referenceTime), hint: '以你可见的最新业务消息时间为准' },
      ],
      rangeLabel: '不适用（权限规则说明）',
      conversationScopeLabel: '本人授权会话',
    };
  }

  let searchRes = (await toolRunner.runTool(
    'search_messages',
    { conversationIds: convIds, startTime: range.startTime, endTime: range.endTime, keywords, keywordMode: codes.length ? 'any' : 'any', limit: 500, excludeProcessDrafts: false },
    { purpose: keywords.length ? `按关键词「${keywords.join('、')}」检索问题相关消息` : `检索 ${range.label} 内的高信号消息以回答问题` },
  )).data;

  if ((searchRes.totalMatched || 0) < 3 && keywords.length > 1) {
    const subTokens = keywords.flatMap((k) => (k.length > 4 ? [k, k.slice(0, 2), k.slice(-2)] : [k])).filter((s) => s.length >= 2);
    const uniqueTokens = [...new Set(subTokens)].slice(0, 8);
    searchRes = (await toolRunner.runTool(
      'search_messages',
      { conversationIds: convIds, startTime: null, endTime: range.endTime, keywords: uniqueTokens, keywordMode: 'any', limit: 500, excludeProcessDrafts: true },
      { purpose: `精确关键词命中较少（${searchRes.totalMatched} 条），自动放宽为子词组合并在更大时间范围内补查` },
    )).data;
    keywords = uniqueTokens;
  }

  const all = attachConvTitles(searchRes.messages || [], titles);
  const nonDrafts = all.filter((m) => !m.isProcessDraft);
  const drafts = all.filter((m) => m.isProcessDraft).map((m) => parseProcessDraft(m, directory));

  const ranked = [...nonDrafts]
    .map((m) => {
      let score = signalScore(m.content).score;
      for (const k of keywords) if (m.content.includes(k)) score += 6;
      for (const c of codes) if (m.content.includes(c)) score += 10;
      return { m, score };
    })
    .sort((a, b) => b.score - a.score || b.m.createdAt - a.m.createdAt);

  const picked = [];
  for (const { m } of ranked) {
    if (picked.some((p) => p.content.slice(0, 20) === m.content.slice(0, 20))) continue;
    picked.push(m);
    if (picked.length >= 10) break;
  }
  picked.sort((a, b) => a.createdAt - b.createdAt);

  const points = picked.map((m) => ({
    text: `${m.senderName}（${m.senderDepartment}·${m.senderPosition}）在 ${formatDateTime(m.createdAt)} [${m.conversationTitle}] 提到：“${m.content.slice(0, 120)}”`,
    messageIds: [m.id],
  }));

  const caveats = [...new Set(drafts.flatMap((d) => d.caveats))].slice(0, 5);
  const todoExtract = extractTodos(picked, { directory, referenceTime: ctx.referenceTime, maxItems: 5 });

  let directAnswer = '';
  if (!picked.length && !caveats.length) {
    directAnswer = `在你当前有权限查看的会话和「${range.label}」范围内，没有找到与「${keywords.join('、') || text}」直接相关的消息。这可能是因为：① 相关讨论发生在你未加入的群聊或他人单聊中（受权限隔离保护，系统不会检索）；② 关键词表述与群里的说法不同（可以尝试换成工单编号或更短的关键词）；③ 相关消息不在当前时间范围内。`;
  } else {
    const topMsgs = picked.slice(0, 4).map((m) => `「${m.content.slice(0, 65)}」（${m.senderName}，${formatMDHM(m.createdAt)}）`);
    directAnswer = `根据你有权限查看的 ${picked.length} 条高相关消息，可以确认的信息如下：\n\n` +
      topMsgs.map((s, i) => `${i + 1}. ${s}（来源：[${picked.slice(0, 4)[i].id}]）`).join('\n');
    if (caveats.length) directAnswer += `\n\n**口径提醒**：${caveats[0]}`;
  }

  return {
    kind: 'free_qa',
    title: `自由问答 · ${text.slice(0, 24)}`,
    overview: `本次回答共参考 ${picked.length} 条直接相关原始消息${caveats.length ? `，并参考了 ${drafts.length} 份过程汇总稿中的口径说明` : ''}。所有引用均已验证在你的可见会话与时间窗内。`,
    directAnswer,
    sections: points.length ? [{ title: '相关消息依据（按时间先后）', items: points }] : [],
    todos: todoExtract.todos,
    totalTodos: todoExtract.totalFound,
    caveatList: caveats,
    rangeLabel: range.label,
    conversationScopeLabel: convIds?.map((id) => titles.get(id) || id).join('、') || '全部可检索会话',
  };
}

export const SKILL_EXECUTORS = {
  group_summary: runGroupSummary,
  personal_work: runPersonalWork,
  event_progress: runEventProgress,
  work_briefing: runWorkBriefing,
  todo_extraction: runTodoExtraction,
  free_qa: runFreeQa,
};
