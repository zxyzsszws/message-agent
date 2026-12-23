/**
 * 智能体可调用的原子 Tool 注册表与带追踪的执行器。
 * 安全约束：所有 Tool 的用户身份一律由服务端登录会话强制注入，
 * 即使模型或外部参数传入 userId 也会被忽略并记录在 trace 中。
 */
import { formatDateTimeFull, formatMDHM } from './analysis.mjs';

export const SKILL_TOOLS = {
  group_summary: ['list_accessible_conversations', 'search_messages', 'get_message_statistics', 'get_message_thread'],
  personal_work: ['list_accessible_conversations', 'search_messages', 'query_user_directory', 'get_message_statistics'],
  event_progress: ['list_accessible_conversations', 'search_messages', 'get_message_thread', 'get_message_statistics'],
  work_briefing: ['list_accessible_conversations', 'search_messages', 'get_message_statistics', 'get_message_thread'],
  todo_extraction: ['list_accessible_conversations', 'search_messages', 'query_user_directory', 'get_message_thread'],
  free_qa: ['list_accessible_conversations', 'search_messages', 'query_user_directory', 'get_message_thread'],
};

const idArraySchema = { type: 'array', items: { type: 'string' }, description: '会话编号数组，例如 ["C001"]，仅支持当前用户有权限的会话' };

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_accessible_conversations',
      description: '列出当前登录用户有权访问的业务群聊与单聊（含已退群历史群的时间窗标记）。用户身份由服务端强制注入。',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['group', 'direct', 'all'], description: '会话类型过滤' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_messages',
      description: '在当前登录用户权限范围内按会话、时间范围、关键词、发送人或被@人检索聊天消息。自动强制会话成员身份与入退群时间窗。',
      parameters: {
        type: 'object',
        properties: {
          conversationIds: idArraySchema,
          startTime: { description: '开始时间（Unix毫秒时间戳或 YYYY-MM-DD HH:mm）', type: ['number', 'string'] },
          endTime: { description: '结束时间（Unix毫秒时间戳或 YYYY-MM-DD HH:mm）', type: ['number', 'string'] },
          keywords: { type: 'array', items: { type: 'string' }, description: '关键词列表' },
          keywordMode: { type: 'string', enum: ['any', 'all'], description: '多个关键词之间是 OR(any) 还是 AND(all)' },
          senderId: { type: 'string', description: '发送人用户编号，如 U006' },
          mentionedUserId: { type: 'string', description: '被@的用户编号，如 U002' },
          limit: { type: 'number', description: '最大返回条数，默认 400' },
          excludeProcessDrafts: { type: 'boolean', description: '是否排除过程稿/汇总稿正文' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_message_thread',
      description: '获取某条消息的上下文（原消息、回复链、后续回复与前后相邻消息），或按会话拉取一段消息串。严格受成员时间窗约束。',
      parameters: {
        type: 'object',
        properties: {
          messageId: { type: 'string', description: '消息编号，例如 MA002358' },
          conversationId: { type: 'string', description: '会话编号（未提供 messageId 时使用）' },
          startTime: { type: ['number', 'string'] },
          endTime: { type: ['number', 'string'] },
          before: { type: 'number' },
          after: { type: 'number' },
          limit: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_user_directory',
      description: '查询企业通讯录（姓名、群昵称别名、部门、岗位、角色、直属上级、在岗状态），用于把“李主管/小陈”等昵称解析为具体人员。',
      parameters: {
        type: 'object',
        properties: {
          names: { type: 'array', items: { type: 'string' }, description: '姓名或昵称关键词' },
          department: { type: 'string', description: '部门名称过滤' },
          role: { type: 'string', enum: ['管理人员', '运维人员', '一线员工'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_message_statistics',
      description: '统计授权范围内消息数量、活跃发言人排行、按会话分布。仅返回聚合数字与有权限的消息统计。',
      parameters: {
        type: 'object',
        properties: {
          conversationIds: idArraySchema,
          startTime: { type: ['number', 'string'] },
          endTime: { type: ['number', 'string'] },
          senderId: { type: 'string' },
        },
      },
    },
  },
];

function toMs(v) {
  if (v == null || v === '') return undefined;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = String(v).trim();
  if (/^\d{11,13}$/.test(s)) return Number(s);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T00:00:00+08:00`).getTime();
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})/);
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4].padStart(2, '0')}:${m[5]}:00+08:00`).getTime();
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : undefined;
}

function formatArgsForTrace(args) {
  const out = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (k === 'userId') continue;
    if ((k === 'startTime' || k === 'endTime') && v != null) {
      const ms = toMs(v);
      out[k] = ms != null ? `${v}（${formatDateTimeFull(ms)}）` : v;
    } else if (Array.isArray(v) && v.length > 15) {
      out[k] = [...v.slice(0, 15), `…共 ${v.length} 项`];
    } else {
      out[k] = v;
    }
  }
  out.userId = args?.userId; // 由调用方在格式化后覆盖为服务端 userId
  return out;
}

export function createToolExecutor({ store, userId, directory, addTrace, emitProgress }) {
  const users = directory?.users || store.listUsers({ includeBot: false });
  const userMap = new Map(users.map((u) => [u.id, u]));
  const nickMap = new Map();
  for (const u of users) nickMap.set(u.id, new Set([u.displayName]));
  for (const r of store.db
    .prepare('SELECT user_id, display_name FROM conversation_members WHERE display_name IS NOT NULL GROUP BY user_id, display_name')
    .all()) {
    if (nickMap.has(r.user_id)) nickMap.get(r.user_id).add(r.display_name);
  }

  function convTitleMap() {
    return new Map(store.listAccessibleConversations(userId, { includeBot: true }).map((c) => [c.id, c.title]));
  }

  function compactMessage(m, withTitle) {
    return {
      id: m.id,
      seq: m.seq,
      conversationId: m.conversationId,
      conversationTitle: withTitle ? withTitle.get(m.conversationId) || '' : m.conversationTitle || '',
      senderId: m.senderId,
      senderName: m.senderName,
      senderRole: m.senderRole,
      createdAt: m.createdAt,
      timeLabel: formatDateTimeFull(m.createdAt),
      content: m.content.length > 500 ? `${m.content.slice(0, 500)}…` : m.content,
      atUserIds: m.atUserIds,
      replyToMessageId: m.replyToMessageId,
      isProcessDraft: Boolean(m.isProcessDraft),
    };
  }

  function collectEvidence(messages, evidenceMap, titles) {
    for (const m of messages || []) {
      if (!evidenceMap.has(m.id)) {
        evidenceMap.set(m.id, { ...m, conversationTitle: m.conversationTitle || titles.get(m.conversationId) || '' });
      }
    }
  }

  async function executeTool(name, rawArgs = {}, context = null) {
    const { evidenceMap, titles } = context || { evidenceMap: new Map(), titles: convTitleMap() };
    const titlesNow = titles || convTitleMap();
    const args = { ...(rawArgs || {}) };
    // 服务端强制身份：丢弃任何调用方传入的身份字段
    const attemptedUserId = args.userId;
    delete args.userId;
    args.userId = userId;

    let data = null;
    let summary = {};
    let sampleIds = [];
    let securityNote = null;

    if (attemptedUserId != null && String(attemptedUserId) !== String(userId)) {
      securityNote = `模型/调用方尝试指定 userId=${attemptedUserId}，已被服务端强制纠正为登录用户 ${userId}`;
    }

    switch (name) {
      case 'list_accessible_conversations': {
        const all = store.listAccessibleConversations(userId, { includeBot: false });
        const filtered = args.type && args.type !== 'all' ? all.filter((c) => c.type === args.type) : all;
        data = {
          conversations: filtered.map((c) => ({
            id: c.id,
            title: c.title,
            type: c.type,
            membershipActive: c.membershipActive,
            joinedAt: c.joinedAt,
            leftAt: c.leftAt,
            memberCount: c.memberCount,
            myMemberRole: c.myMemberRole,
          })),
        };
        summary = {
          returnedConversations: filtered.length,
          groupCount: filtered.filter((c) => c.type === 'group').length,
          directCount: filtered.filter((c) => c.type === 'direct').length,
          exitedGroupCount: filtered.filter((c) => c.type === 'group' && !c.membershipActive).length,
          note: '仅包含当前登录用户有成员关系的会话，不含 AI 私聊与未加入会话',
        };
        break;
      }

      case 'search_messages': {
        const startTime = toMs(args.startTime);
        const endTime = toMs(args.endTime);
        const res = store.searchMessagesForUser(userId, {
          conversationIds: Array.isArray(args.conversationIds) ? args.conversationIds : undefined,
          startTime,
          endTime,
          senderId: args.senderId || undefined,
          mentionedUserId: args.mentionedUserId || undefined,
          keywords: Array.isArray(args.keywords) ? args.keywords : args.keywords ? [String(args.keywords)] : [],
          keywordMode: args.keywordMode === 'all' ? 'all' : 'any',
          limit: Math.min(2000, Math.max(1, Number(args.limit) || 400)),
          order: args.order === 'desc' ? 'desc' : 'asc',
        });
        let msgs = res.messages;
        const beforeDraftFilter = msgs.length;
        if (args.excludeProcessDrafts) msgs = msgs.filter((m) => !m.isProcessDraft);
        const enriched = msgs.map((m) => ({ ...m, conversationTitle: titlesNow.get(m.conversationId) || '' }));
        collectEvidence(enriched, evidenceMap, titlesNow);
        data = {
          messages: enriched,
          totalMatched: res.totalMatched,
          returnedCount: enriched.length,
          truncated: res.truncated,
          deniedConversationIds: res.deniedConversationIds,
          membershipFilteredCount: res.membershipFilteredCount,
        };
        summary = {
          totalMatched: res.totalMatched,
          returnedCount: enriched.length,
          truncated: res.truncated,
          queriedConversationCount: res.queriedConversationIds.length,
          deniedConversationIds: res.deniedConversationIds,
          deniedConversationCount: res.deniedConversationIds.length,
          membershipFilteredCount: res.membershipFilteredCount,
          excludedProcessDrafts: args.excludeProcessDrafts ? beforeDraftFilter - msgs.length : 0,
          sampleTimeSpan: enriched.length
            ? `${formatMDHM(enriched[0].createdAt)} ~ ${formatMDHM(enriched[enriched.length - 1].createdAt)}`
            : '无命中',
        };
        sampleIds = enriched.slice(0, 12).map((m) => m.id);
        break;
      }

      case 'get_message_thread': {
        if (args.messageId) {
          const ctx = store.getMessageContextForUser(userId, String(args.messageId), {
            before: args.before ?? 5,
            after: args.after ?? 5,
          });
          if (!ctx) {
            data = { found: false, messageId: String(args.messageId) };
            summary = {
              found: false,
              permissionFiltered: true,
              note: '该消息不存在，或不在当前登录用户的会话成员/入退群时间窗权限内，已拒绝返回',
            };
            securityNote = securityNote || `消息 ${args.messageId} 未通过权限/时间窗校验，未返回内容`;
          } else {
            const enrichOne = (m) => ({ ...m, conversationTitle: titlesNow.get(m.conversationId) || '' });
            const allRelated = [ctx.message, ...ctx.replyChain, ...ctx.replies, ...ctx.nearbyBefore, ...ctx.nearbyAfter].map(enrichOne);
            collectEvidence(allRelated, evidenceMap, titlesNow);
            data = {
              found: true,
              message: compactMessage(enrichOne(ctx.message), titlesNow),
              replyChain: ctx.replyChain.map((m) => compactMessage(enrichOne(m), titlesNow)),
              replies: ctx.replies.map((m) => compactMessage(enrichOne(m), titlesNow)),
              nearby: allRelated.filter((m) => m.id !== ctx.message.id).slice(0, 16),
              conversation: ctx.conversation,
            };
            summary = {
              found: true,
              messageId: ctx.message.id,
              conversationId: ctx.message.conversationId,
              replyChainCount: ctx.replyChain.length,
              directReplies: ctx.replies.length,
              contextMessagesReturned: allRelated.length,
            };
            sampleIds = allRelated.slice(0, 10).map((m) => m.id);
          }
        } else if (args.conversationId) {
          const res = store.searchMessagesForUser(userId, {
            conversationIds: [String(args.conversationId)],
            startTime: toMs(args.startTime),
            endTime: toMs(args.endTime),
            limit: Math.min(300, Number(args.limit) || 80),
          });
          const enriched = res.messages.map((m) => ({ ...m, conversationTitle: titlesNow.get(m.conversationId) || '' }));
          collectEvidence(enriched, evidenceMap, titlesNow);
          data = {
            conversationId: String(args.conversationId),
            messages: enriched.map((m) => compactMessage(m, titlesNow)),
            totalMatched: res.totalMatched,
            truncated: res.truncated,
          };
          summary = {
            conversationId: String(args.conversationId),
            totalMatched: res.totalMatched,
            returnedCount: enriched.length,
            truncated: res.truncated,
            membershipFilteredCount: res.membershipFilteredCount,
            deniedConversationCount: res.deniedConversationIds.length,
          };
          sampleIds = enriched.slice(0, 10).map((m) => m.id);
        } else {
          data = { messages: [] };
          summary = { error: '需要 messageId 或 conversationId' };
        }
        break;
      }

      case 'query_user_directory': {
        let list = users;
        if (Array.isArray(args.names) && args.names.length) {
          list = list.filter((u) => args.names.some((n) => u.displayName.includes(n) || nickMap.get(u.id)?.has(n)));
        }
        if (args.department) list = list.filter((u) => u.department.includes(String(args.department)));
        if (args.role) list = list.filter((u) => u.role === args.role);
        data = {
          users: list.map((u) => ({
            id: u.id,
            realName: u.displayName,
            department: u.department,
            position: u.position,
            role: u.role,
            leaderName: u.leaderId ? userMap.get(u.leaderId)?.displayName || null : null,
            status: u.status === 1 ? '在岗' : '停用',
            nicknames: [...(nickMap.get(u.id) || [])].filter((n) => n !== u.displayName),
          })),
        };
        summary = { returnedUsers: data.users.length, matchedNames: data.users.map((u) => `${u.realName}${u.nicknames.length ? `(${u.nicknames.join('/')})` : ''}`) };
        break;
      }

      case 'get_message_statistics': {
        const res = store.searchMessagesForUser(userId, {
          conversationIds: Array.isArray(args.conversationIds) ? args.conversationIds : undefined,
          startTime: toMs(args.startTime),
          endTime: toMs(args.endTime),
          senderId: args.senderId || undefined,
          limit: 2000,
        });
        collectEvidence(res.messages, evidenceMap, titlesNow);
        const bySender = new Map();
        const byConv = new Map();
        for (const m of res.messages) {
          bySender.set(m.senderId, (bySender.get(m.senderId) || 0) + 1);
          byConv.set(m.conversationId, (byConv.get(m.conversationId) || 0) + 1);
        }
        const topSenders = [...bySender.entries()]
          .map(([uid, count]) => ({ userId: uid, name: userMap.get(uid)?.displayName || uid, department: userMap.get(uid)?.department || '', count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 12);
        data = {
          totalMatched: res.totalMatched,
          countedMessages: res.messages.length,
          truncated: res.truncated,
          topSenders,
          conversationCounts: [...byConv.entries()].map(([cid, count]) => ({ conversationId: cid, title: titlesNow.get(cid) || cid, count })),
        };
        summary = {
          totalMatched: res.totalMatched,
          countedMessages: res.messages.length,
          truncated: res.truncated,
          activeSenders: bySender.size,
          topSender: topSenders[0] ? `${topSenders[0].name}(${topSenders[0].count})` : null,
        };
        break;
      }

      default:
        data = null;
        summary = { error: `未知工具 ${name}` };
    }

    const argsForTrace = formatArgsForTrace(args);
    argsForTrace.userId = userId;
    return { data, summary, sampleIds, securityNote, argsForTrace };
  }

  const sharedContext = { evidenceMap: new Map(), titles: convTitleMap() };

  async function runTool(name, args = {}, { purpose = '', stageIndex = null } = {}) {
    const start = performance.now();
    if (emitProgress) emitProgress('tool', `正在调用工具 ${name}：${purpose || '获取授权消息'}`, { tool: name, purpose });
    let out;
    let errorMsg = null;
    try {
      out = await executeTool(name, args, sharedContext);
    } catch (err) {
      errorMsg = err?.message || String(err);
      out = { data: { error: errorMsg }, summary: { error: errorMsg }, sampleIds: [], securityNote: null, argsForTrace: { ...args, userId } };
    }
    const durationMs = Math.max(1, Math.round(performance.now() - start));
    const traceItem = {
      type: 'tool',
      stageIndex,
      title: `调用工具 ${name}`,
      tool: name,
      purpose: purpose || '',
      args: out.argsForTrace,
      durationMs,
      status: errorMsg ? 'error' : 'success',
      resultSummary: out.summary,
      sampleMessageIds: out.sampleIds || [],
    };
    if (out.securityNote) traceItem.securityNote = out.securityNote;
    if (addTrace) addTrace(traceItem);
    return { ok: !errorMsg, data: out.data, durationMs, securityNote: out.securityNote };
  }

  return {
    runTool,
    toolNames: TOOL_DEFINITIONS.map((t) => t.function.name),
    getCollectedEvidence: () => [...sharedContext.evidenceMap.values()].sort((a, b) => a.seq - b.seq),
    getEvidenceMap: () => sharedContext.evidenceMap,
    titles: sharedContext.titles,
  };
}
