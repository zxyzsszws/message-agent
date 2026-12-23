import { esc, icon, fmtDT, fmtMDHM, fmtShort, fmtDayKey, avatarHtml, roleBadge, renderMarkdown, linkifyCodesPlain } from './utils.js';
import { state, convById, userById } from './state.js';

function convAvatar(c) {
  if (c.isBot) return `<span class="avatar" style="background:linear-gradient(135deg,#2563eb,#0ea5e9)">${icon('robot', 'icon')}</span>`;
  if (c.type === 'group') return `<span class="avatar" style="background:linear-gradient(135deg,#1e3a8a,#3b82f6)">${icon('users', 'icon')}</span>`;
  const peer = c.members?.find((m) => m.id !== state.me?.id);
  return avatarHtml(peer?.displayName || c.title, peer?.avatarColor);
}

export function filteredConversations() {
  const q = state.chatSearch.trim().toLowerCase();
  return state.conversations.filter((c) => {
    if (state.chatFilter === 'group' && (c.type !== 'group' || c.isBot)) return false;
    if (state.chatFilter === 'bot' && !c.isBot) return false;
    if (state.chatFilter === 'direct' && (c.type !== 'direct' || c.isBot)) return false;
    if (q && !c.title.toLowerCase().includes(q) && !String(c.id).toLowerCase().includes(q) && !(c.lastMessage?.content || '').toLowerCase().includes(q)) return false;
    return true;
  });
}

export function convListItemsHtml() {
  const list = filteredConversations();
  if (!list.length) return '<div class="empty-box small">没有匹配的会话</div>';
  return list
    .map((c) => {
      const last = c.lastMessage;
      const preview = last ? `${last.senderId === state.me?.id ? '我' : last.senderName}：${String(last.content).replace(/\s+/g, ' ').slice(0, 48)}` : '暂无可见历史消息';
      return `
        <div class="conv-item ${String(state.activeConvId) === String(c.id) ? 'active' : ''} ${c.isExMember ? 'ex-member' : ''}" data-action="select-conv" data-id="${esc(c.id)}" role="button" tabindex="0">
          <div class="conv-avatar-wrap">
            ${convAvatar(c)}
            ${c.unread > 0 && !c.isExMember ? `<span class="conv-unread">${c.unread > 99 ? '99+' : c.unread}</span>` : ''}
          </div>
          <div class="grow" style="min-width:0">
            <div class="row" style="justify-content:space-between;margin-bottom:2px">
              <div class="conv-item-title">${esc(c.title)}</div>
              <div class="conv-item-time">${esc(fmtShort(last?.createdAt || c.lastActivityAt).slice(0, 5) === fmtShort(last?.createdAt || c.lastActivityAt).slice(0, 5) ? fmtShort(last?.createdAt || c.lastActivityAt) : '')}</div>
            </div>
            <div class="row wrap" style="gap:4px;margin-bottom:2px">
              ${c.isExMember ? `<span class="badge badge-amber" style="font-size:10px;padding:0 5px">已退群</span>` : ''}
              ${c.isBot ? `<span class="badge badge-blue" style="font-size:10px;padding:0 5px">AI</span>` : ''}
            </div>
            <div class="conv-item-preview">${esc(preview)}</div>
          </div>
        </div>
      `;
    })
    .join('');
}

function quoteBoxHtml(msg) {
  if (!msg.replyToMessageId) return '';
  const cached = state.replyCache.get(msg.replyToMessageId) || state.messages.find((m) => m.id === msg.replyToMessageId);
  return `
    <div class="quote-box" data-reply-id="${esc(msg.replyToMessageId)}" data-action="open-citation" data-mid="${esc(msg.replyToMessageId)}" role="button" title="点击查看被回复消息的完整上下文">
      ${cached ? `<strong>${esc(cached.senderName)}</strong>：${esc(String(cached.content).replace(/\s+/g, ' ').slice(0, 70))}${String(cached.content).length > 70 ? '…' : ''}` : `回复消息 ${esc(msg.replyToMessageId)}（点击查看原文）`}
    </div>
  `;
}

export function messageRowHtml(msg, conv) {
  const isSelf = msg.senderId === state.me?.id;
  const atMe = !isSelf && Array.isArray(msg.atUserIds) && msg.atUserIds.includes(state.me?.id);
  const isDraft = Boolean(msg.isProcessDraft);
  const expanded = state.expandedDrafts.has(msg.id);
  let bodyHtml = '';
  if (msg.senderIsBot) {
    bodyHtml = `<div class="md-content">${renderMarkdown(msg.content)}</div>`;
  } else if (isDraft && !expanded) {
    const snippet = String(msg.content).split('\n').slice(0, 5).join('\n');
    bodyHtml = `<div style="white-space:pre-wrap">${linkifyCodesPlain(snippet)}\n…</div>`;
  } else {
    bodyHtml = `<div style="white-space:pre-wrap">${linkifyCodesPlain(msg.content)}</div>`;
  }

  const cls = `msg-row ${isSelf ? 'self' : ''}`;
  const bubbleCls = `msg-bubble ${msg.senderIsBot ? 'bot-bubble' : ''}`;
  return `
    <div class="${cls}" data-mid="${esc(msg.id)}" data-seq="${esc(msg.seq)}" id="msg-${esc(msg.id)}">
      ${avatarHtml(msg.senderName, msg.senderColor)}
      <div class="msg-col">
        <div class="msg-sender-line">
          ${!isSelf ? `<strong style="color:#334155">${esc(msg.senderName)}</strong>` : ''}
          ${msg.senderNickname && msg.senderNickname !== msg.senderName ? `<span style="color:#64748b">（群昵称：${esc(msg.senderNickname)}）</span>` : ''}
          ${!msg.senderIsBot && !isSelf ? `<span>${esc(msg.senderDepartment || '')} · ${esc(msg.senderRole || '')}</span>` : ''}
          ${msg.senderIsBot ? `<span class="badge badge-blue" style="font-size:10px">云网智能助手</span>` : ''}
          ${isDraft ? `<span class="badge badge-purple" style="font-size:10px">汇总稿/过程稿</span>` : ''}
          <span class="mono" style="font-size:10.5px">${esc(fmtDT(msg.createdAt))}</span>
        </div>
        <div class="${bubbleCls}">
          ${atMe ? '<span class="msg-at-me">@我</span>' : ''}
          ${quoteBoxHtml(msg)}
          ${bodyHtml}
          ${isDraft ? `<div class="draft-toggle"><button type="button" class="btn btn-xs" data-action="toggle-draft" data-mid="${esc(msg.id)}">${expanded ? '收起内容' : `展开汇总稿全文（共 ${String(msg.content).split('\n').length} 行）`}</button></div>` : ''}
        </div>
        <div class="msg-actions">
          ${msg.runId ? `<button type="button" class="btn btn-xs" data-action="open-run-trace" data-run="${esc(msg.runId)}" style="background:#fff;color:#1d4ed8;border-color:#bfdbfe">${icon('cpu', 'icon icon-sm')} 决策与工具调用</button>` : ''}
          <button type="button" class="btn btn-xs btn-ghost" data-action="reply-to-msg" data-mid="${esc(msg.id)}" title="回复此消息">回复</button>
          <button type="button" class="btn btn-xs btn-ghost" data-action="open-citation" data-mid="${esc(msg.id)}" title="查看上下文与来源">溯源</button>
        </div>
      </div>
    </div>
  `;
}

export function messagesInnerHtml(conv) {
  const out = [];
  if (state.hasMore) out.push('<div class="load-more-bar"><button type="button" class="btn btn-sm" data-action="load-older">加载更早的在群/可见消息</button></div>');
  else out.push('<div class="load-more-bar"><span class="small muted">— 已到达你可见范围的起始消息 —</span></div>');

  let lastDay = '';
  for (const m of state.messages) {
    const day = fmtDayKey(m.createdAt);
    if (day !== lastDay) {
      out.push(`<div class="day-divider"><span>${esc(day)}</span></div>`);
      lastDay = day;
    }
    out.push(messageRowHtml(m, conv));
  }
  if (!state.messages.length) out.push('<div class="empty-box small">当前可见时间窗内暂无消息</div>');
  return out.join('');
}

function chatHeaderAndBodyHtml(conv) {
  if (!conv) {
    return `
      <div class="chat-header"><div class="chat-title">消息协同</div></div>
      <div class="empty-box" style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center">
        <div class="empty-icon">${icon('chat', 'icon icon-lg')}</div>
        <div style="font-weight:700;font-size:15px;color:#334155;margin-bottom:6px">选择一个会话开始沟通</div>
        <div class="small muted" style="margin-bottom:16px">支持单聊、群聊、@ 提及提醒与 @AI 助手；群聊分析严格限制在当前群权限内。</div>
        <div class="row">
          <button type="button" class="btn btn-primary" data-action="open-bot-chat">与云网智能助手对话</button>
          <button type="button" class="btn" data-action="switch-view" data-view="workspace">前往智能分析</button>
        </div>
      </div>
    `;
  }

  const isGroup = conv.type === 'group';
  let subtitle = '';
  if (conv.isBot) subtitle = '基于你本人权限的企业消息分析助手，所有回答可溯源';
  else if (isGroup) subtitle = `${conv.memberCount} 名在群成员（群编号 ${conv.id}）${conv.myNickname ? ` · 我的群昵称：${conv.myNickname}` : ''}`;
  else {
    const peer = conv.members?.find((m) => m.id !== state.me?.id);
    subtitle = peer ? `${peer.department || ''} · ${peer.position || ''} · ${peer.role || ''}` : '单聊仅双方可见';
  }

  return `
    <div class="chat-header">
      <div class="row">
        <button type="button" class="btn btn-sm btn-ghost mobile-back" data-action="chat-back">${icon('chevron-left', 'icon icon-sm')} 会话</button>
        ${convAvatar(conv)}
        <div>
          <div class="chat-title row wrap" style="gap:6px">${esc(conv.title)} ${conv.isExMember ? '<span class="badge badge-amber">已退出</span>' : ''} ${!conv.isBot && conv.type === 'direct' ? '<span class="badge badge-gray" style="font-size:10px">仅双方可见</span>' : ''}</div>
          <div class="chat-subtitle">${esc(subtitle)}</div>
        </div>
      </div>
      <div class="row wrap">
        <button type="button" class="btn btn-sm btn-primary" data-action="analyze-current-conv" data-id="${esc(conv.id)}" title="在工作台对当前会话可见消息进行智能分析">${icon('sparkles', 'icon icon-sm')} AI 分析本会话</button>
        ${isGroup ? `<button type="button" class="btn btn-sm" data-action="open-group-info" data-id="${esc(conv.id)}">${icon('users', 'icon icon-sm')} 成员与群信息</button>` : ''}
      </div>
    </div>

    ${!conv.membershipActive ? `<div class="ex-banner"><span>${icon('info', 'icon icon-sm')} 你已于 <strong>${esc(fmtDT(conv.leftAt))}</strong> 退出该群，仅可查看 ${esc(fmtMDHM(conv.joinedAt))} 至退群期间的消息；无法发送新消息或添加成员。</span><button type="button" class="btn btn-xs" data-action="analyze-ex-group" data-id="${esc(conv.id)}">分析在群期间记录</button></div>` : ''}
    ${conv.peerInactive ? `<div class="ex-banner"><span>${icon('info', 'icon icon-sm')} 对方账号已停用，无法继续向其发送消息，历史聊天记录仍可查看。</span></div>` : ''}

    <div class="messages-scroll" id="messagesScroll">
      <div id="messageListInner">${messagesInnerHtml(conv)}</div>
    </div>

    ${state.typingConvs.has(conv.id) ? `<div class="typing-bar"><span class="spinner spinner-dark" style="width:12px;height:12px"></span><span>${icon('robot', 'icon icon-sm')} 云网智能助手正在分析与整理…</span></div>` : ''}

    <div class="composer">
      <div class="composer-tools">
        <div class="quick-prompt-chips">
          ${conv.isBot
            ? `<button type="button" class="q-chip" data-action="bot-quick" data-text="帮我总结最近 7 天群里的关键结论">总结群聊重点</button>
               <button type="button" class="q-chip" data-action="bot-quick" data-text="提取我的待办事项">我的待办</button>
               <button type="button" class="q-chip" data-action="bot-quick" data-text="分析 YS-1108-01 在 11月8日 的进展">YS-1108-01 进展</button>
               <button type="button" class="q-chip" data-action="bot-quick" data-text="分析 YS-1109 的根因和最新状态">YS-1109 根因</button>`
            : `<span class="small muted">${isGroup ? '群内 @云网智能助手 或直接输入 @小云 可唤起智能分析（仅检索当前群可见消息）' : '单聊仅双方可见；输入 @云网智能助手 可唤起助手分析'}</span>`}
        </div>
        <div class="row" style="gap:4px">
          <button type="button" class="btn btn-xs btn-ghost" data-action="insert-mention" data-name="云网智能助手">@ 助手</button>
          <button type="button" class="btn btn-xs btn-ghost" data-action="insert-mention-me">@ 我测试</button>
        </div>
      </div>
      <div class="composer-row">
        <textarea class="composer-textarea" id="chatComposerInput" title="Enter 发送，Shift+Enter 换行" placeholder="${conv.canPost ? `发消息给 ${esc(conv.title)}…` : conv.isExMember ? '你已退出该群，无法发送消息' : '当前会话不可发送消息'}" ${!conv.canPost ? 'disabled' : ''}>${esc(state.chatInput)}</textarea>
        <button type="button" class="btn btn-primary btn-lg" data-action="send-chat" ${!conv.canPost ? 'disabled' : ''}>${icon('send', 'icon icon-sm')} 发送</button>
      </div>
    </div>
  `;
}

export function renderChatHtml() {
  const activeConv = state.activeConvId ? convById(state.activeConvId) : null;
  const filters = [
    ['all', '全部'],
    ['group', '群聊'],
    ['direct', '单聊'],
    ['bot', 'AI 助手'],
  ];
  return `
    <div class="chat-layout ${activeConv ? 'has-active' : ''}" id="chatLayout">
      <aside class="conv-sidebar">
        <div class="conv-side-head">
          <div class="conv-side-title">
            <span>消息</span>
            <div class="row" style="gap:4px">
              <button type="button" class="btn btn-xs" data-action="open-new-direct" title="发起单聊">${icon('plus', 'icon icon-sm')} 单聊</button>
              <button type="button" class="btn btn-xs" data-action="open-new-group" title="创建群聊">建群</button>
            </div>
          </div>
          <input type="text" class="input" id="chatSearchInput" data-input="chat-search" placeholder="搜索会话名称 / 编号" value="${esc(state.chatSearch)}" style="padding:7px 10px;font-size:12.5px">
          <div class="row wrap" style="gap:5px;margin-top:9px">
            ${filters.map(([k, label]) => `<button type="button" class="filter-pill ${state.chatFilter === k ? 'active' : ''}" data-action="chat-filter" data-val="${k}" style="padding:3px 10px;font-size:11.5px">${label}</button>`).join('')}
          </div>
        </div>
        <div class="conv-list" id="convListItems">${convListItemsHtml()}</div>
      </aside>
      <div class="chat-main" id="chatMain">${chatHeaderAndBodyHtml(activeConv)}</div>
    </div>
  `;
}
