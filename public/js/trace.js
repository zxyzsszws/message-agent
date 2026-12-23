import { esc, icon, fmtFull, fmtMDHM } from './utils.js';
import { userById } from './state.js';

function userLabel(id) {
  const u = userById(id);
  return u ? `${u.displayName}(${id})` : id;
}

function argValueHtml(val) {
  if (Array.isArray(val)) return esc(val.join(', '));
  if (val && typeof val === 'object') return esc(JSON.stringify(val));
  return esc(val == null || val === '' ? '不限' : String(val));
}

function resultSummaryHtml(summary = {}) {
  const items = [];
  for (const [k, v] of Object.entries(summary)) {
    if (k === 'note' || k === 'sampleTimeSpan' || k === 'topSender') continue;
    if (v == null || typeof v === 'object') {
      if (Array.isArray(v) && v.length && k === 'deniedConversationIds') {
        items.push(`<span class="kv-pill danger"><strong>${esc(k)}:</strong> ${esc(v.join(', '))}</span>`);
      }
      continue;
    }
    const isZeroBad = k === 'deniedConversationCount' || k === 'deniedConversationIds';
    items.push(`<span class="kv-pill ${isZeroBad && Number(v) > 0 ? 'danger' : ''}"><strong>${esc(k)}:</strong> ${esc(v)}</span>`);
  }
  const extra = [];
  if (summary.sampleTimeSpan) extra.push(`时间跨度 ${esc(summary.sampleTimeSpan)}`);
  if (summary.topSender) extra.push(`发言最多 ${esc(summary.topSender)}`);
  if (summary.matchedNames?.length) extra.push(`解析人员：${esc(summary.matchedNames.join('、'))}`);
  if (summary.note) extra.push(esc(summary.note));
  return `<div class="kv-pills">${items.join('')}</div>${extra.length ? `<div class="small muted" style="margin-top:6px">${extra.join(' ｜ ')}</div>` : ''}`;
}

export function traceTimelineHtml(trace = []) {
  if (!trace?.length) return '<div class="empty-box">暂无运行轨迹</div>';
  return `<div class="trace-timeline">${trace
    .map((t, idx) => {
      const type = t.type || 'step';
      let inner = '';
      if (type === 'tool') {
        const argEntries = Object.entries(t.args || {});
        inner = `
          <div class="small muted" style="margin-bottom:4px">调用目的：${esc(t.purpose || '—')}</div>
          <div class="row wrap small" style="margin-bottom:2px"><span class="badge badge-blue">工具参数</span><span class="badge ${t.args?.userId ? 'badge-green' : 'badge-gray'}">${t.args?.userId ? '服务端身份强制注入' : ''}</span></div>
          <div class="code-block">${argEntries.map(([k, v]) => `${esc(k)}: ${argValueHtml(v)}`).join('\n')}</div>
          <div style="margin-top:8px;font-weight:600;font-size:11.5px;color:#475569">返回结果摘要</div>
          ${resultSummaryHtml(t.resultSummary)}
          ${t.sampleMessageIds?.length ? `<div class="small muted" style="margin-top:7px">样本消息（点击溯源）：${t.sampleMessageIds.map((id) => `<button type="button" class="cite-chip" data-action="open-citation" data-mid="${esc(id)}">${esc(id)}</button>`).join('')}</div>` : ''}
        `;
      } else if (type === 'permission') {
        const p = t.permission || {};
        inner = `
          <div>${esc(t.detail || '')}</div>
          <div class="kv-pills" style="margin-top:8px">
            <span class="kv-pill"><strong>登录身份</strong> ${esc(p.userName)} (${esc(p.userId)})</span>
            <span class="kv-pill"><strong>角色</strong> ${esc(p.role)} · ${esc(p.department)}</span>
            <span class="kv-pill"><strong>授权群</strong> ${p.allowedGroupIds?.length ?? 0}</span>
            <span class="kv-pill"><strong>授权单聊</strong> ${p.allowedDirectIds?.length ?? 0}</span>
          </div>
          ${p.deniedConversationIds?.length ? `<div class="security-note">已拦截无权会话请求：${p.deniedConversationIds.map((id) => `<span class="badge badge-red">${esc(id)}</span>`).join(' ')}（仅返回你有权限的会话结果）</div>` : ''}
        `;
      } else if (type === 'rewrite') {
        inner = `
          <div>${esc(t.detail || '')}</div>
          <div class="kv-pills">
            <span class="kv-pill"><strong>独立查询</strong> ${esc(t.rewrittenQuery || '')}</span>
            <span class="kv-pill"><strong>时间窗</strong> ${esc(t.range?.label || '')}</span>
            <span class="kv-pill ${t.reusedEvidence ? '' : 'danger'}" style="${t.reusedEvidence ? 'background:#ccfbf1;color:#0f766e' : ''}"><strong>证据策略</strong> ${t.reusedEvidence ? '复用上一轮证据' : '重新检索消息'}</span>
          </div>
          ${t.recommendedTools?.length ? `<div class="small muted" style="margin-top:6px">推荐工具链：${t.recommendedTools.map((x) => `<code>${esc(x)}</code>`).join(' → ')}</div>` : ''}
        `;
      } else if (type === 'resolve_original') {
        inner = `
          <div>${esc(t.detail || '')}</div>
          <div class="kv-pills">
            <span class="kv-pill"><strong>已还原原消息</strong> ${esc(t.resolvedCount)}</span>
            <span class="kv-pill"><strong>仅引述/受限</strong> ${esc(t.unresolvedCount)}</span>
          </div>
          ${t.draftIds?.length ? `<div class="small muted" style="margin-top:6px">参考汇总稿编号：${t.draftIds.map((id) => `<button type="button" class="cite-chip" data-action="open-citation" data-mid="${esc(id)}">${esc(id)}</button>`).join('')}</div>` : ''}
        `;
      } else if (type === 'llm_decision') {
        inner = `<div>${esc(t.detail || '')}</div><div class="code-block">${esc(JSON.stringify(t.calls || [], null, 2))}</div>`;
      } else {
        inner = `<div>${esc(t.detail || '')}</div>`;
        if (t.removedIds?.length) inner += `<div class="security-note">已移除引用：${esc(t.removedIds.join(', '))}</div>`;
      }

      return `
        <div class="trace-card type-${esc(type)}">
          <div class="trace-card-head">
            <div class="trace-card-title"><span class="trace-step-num">${idx + 1}</span>${esc(t.title || type)}</div>
            ${t.type === 'tool' ? `<span class="badge badge-gray mono">${esc(t.durationMs)} ms</span>` : `<span class="small muted mono">+${esc(t.elapsedMs ?? 0)}ms</span>`}
          </div>
          <div class="trace-card-body">
            ${inner}
            ${t.securityNote ? `<div class="security-note">${esc(t.securityNote)}</div>` : ''}
            ${t.status === 'error' ? `<div class="security-note">工具执行异常：${esc(t.resultSummary?.error || '')}</div>` : ''}
          </div>
        </div>
      `;
    })
    .join('')}</div>`;
}

export function citationsListHtml(citations = []) {
  if (!citations?.length) return '<div class="empty-box">本次回答没有可列出的引用消息（可能为纯规则问答或无匹配内容）</div>';
  return citations
    .map(
      (c) => `
    <div class="cite-list-item" data-action="open-citation" data-mid="${esc(c.id || c.messageId)}" role="button" tabindex="0">
      <div class="row wrap" style="justify-content:space-between;margin-bottom:4px">
        <span class="row" style="gap:6px"><span class="badge badge-blue mono">${esc(c.id || c.messageId)}</span><strong class="small">${esc(c.senderName)}</strong></span>
        <span class="small muted mono">${esc(c.timeLabel || fmtFull(c.createdAt))}</span>
      </div>
      <div class="small" style="line-height:1.6;color:#334155">${esc(c.content || '')}</div>
      <div class="small muted" style="margin-top:4px">来源会话：${esc(c.conversationTitle || c.conversationId)} ｜ 点击查看原文、回复链与前后上下文 →</div>
    </div>`,
    )
    .join('');
}

export function permissionDetailHtml(permission) {
  if (!permission) return '<div class="empty-box">暂无权限信息</div>';
  return `
    <div class="metrics-grid">
      <div class="metric-tile"><div class="metric-label">当前身份（服务端确认）</div><div class="metric-value" style="font-size:16px">${esc(permission.userName)}</div><div class="metric-hint">${esc(permission.userId)} · ${esc(permission.role)}</div></div>
      <div class="metric-tile"><div class="metric-label">可检索群聊</div><div class="metric-value">${permission.allowedGroupIds?.length ?? 0}</div><div class="metric-hint">含退群前可见历史窗</div></div>
      <div class="metric-tile"><div class="metric-label">可检索单聊</div><div class="metric-value">${permission.allowedDirectIds?.length ?? 0}</div><div class="metric-hint">不含未参与的私聊</div></div>
      <div class="metric-tile"><div class="metric-label">被拦截越权会话</div><div class="metric-value" style="color:${permission.deniedConversationCount ? '#dc2626' : '#059669'}">${permission.deniedConversationCount || 0}</div><div class="metric-hint">${permission.deniedConversationIds?.length ? esc(permission.deniedConversationIds.join(', ')) : '本次无越权请求'}</div></div>
    </div>
    <div class="struct-section">
      <h4 class="struct-title">平台权限红线</h4>
      <div>${(permission.rules || []).map((r, i) => `<div class="rule-item"><span class="rule-num">${i + 1}</span><div>${esc(r)}</div></div>`).join('')}</div>
    </div>
  `;
}

export function traceContentHtml(source, tab = 'trace') {
  if (!source) return '<div class="empty-box">尚未选择分析记录</div>';
  if (tab === 'citations') return `<div class="small muted" style="margin-bottom:10px">以下 ${source.citations?.length || 0} 条引用均已通过服务端成员身份与时间窗校验，点击任意条目可查看原消息完整上下文。</div>${citationsListHtml(source.citations)}`;
  if (tab === 'permission') return permissionDetailHtml(source.permission);
  return traceTimelineHtml(source.trace);
}

function simpleMsgCard(m, extraBadge = '', isPrimary = false) {
  if (!m) return '';
  const attrs = isPrimary ? '' : `data-action="open-citation" data-mid="${esc(m.id)}" role="button"`;
  return `
    <div class="ctx-msg ${isPrimary ? 'primary' : ''}" ${attrs}>
      <div class="row wrap" style="justify-content:space-between;margin-bottom:4px">
        <span class="row wrap" style="gap:6px"><strong>${esc(m.senderName)}</strong><span class="small muted">${esc(m.senderDepartment || '')} ${esc(m.senderPosition || '')}</span>${extraBadge}<span class="badge badge-outline mono">${esc(m.id)}</span></span>
        <span class="small mono ${isPrimary ? '' : 'muted'}">${esc(fmtFull(m.createdAt))}</span>
      </div>
      <div style="white-space:pre-wrap;line-height:1.7;color:#1e293b">${esc(m.content)}</div>
      ${m.atUserIds?.length ? `<div class="small muted" style="margin-top:5px">@ 提醒：${m.atUserIds.map((id) => esc(userLabel(id))).join('、')}</div>` : ''}
    </div>
  `;
}

export function citationContextBodyHtml(ctx) {
  if (!ctx) return '<div class="empty-box">加载中…</div>';
  const { message, conversation, replyChain = [], replies = [], nearbyBefore = [], nearbyAfter = [] } = ctx;
  return `
    <div class="row wrap small" style="justify-content:space-between;background:#f8fafc;border:1px solid var(--border);padding:9px 12px;border-radius:9px;margin-bottom:14px">
      <div class="row wrap">
        <span class="badge badge-blue">${esc(conversation?.type === 'group' ? '群聊' : '单聊')}</span>
        <strong>${esc(conversation?.title || message.conversationId)}</strong>
        <span class="mono muted">${esc(conversation?.id || message.conversationId)}</span>
        ${conversation && !conversation.membershipActive ? `<span class="badge badge-amber">已退群 · 仅见 ${esc(fmtMDHM(conversation.leftAt))} 前记录</span>` : ''}
      </div>
      <button type="button" class="btn btn-primary btn-sm" data-action="goto-chat-msg" data-conv="${esc(message.conversationId)}" data-mid="${esc(message.id)}">${icon('chat', 'icon icon-sm')} 前往会话定位</button>
    </div>

    ${replyChain.length ? `<div class="struct-section" style="margin-top:0"><h4 class="struct-title">回复链路（被回复的原始消息，点击可继续溯源）</h4>${replyChain.map((m, i) => simpleMsgCard(m, `<span class="badge badge-gray">上级 ${i + 1}</span>`)).join('')}</div>` : ''}

    <div class="struct-section">
      <h4 class="struct-title">目标原始消息</h4>
      ${simpleMsgCard(message, '<span class="badge badge-blue">目标消息</span>', true)}
      <div class="row wrap small muted" style="margin-top:8px">
        <span>消息编号：<strong class="mono">${esc(message.id)}</strong></span>
        <span>发送时间（原消息 send_time）：<strong class="mono">${esc(fmtFull(message.createdAt))}</strong></span>
        <span>发送人编号：${esc(message.senderId)}</span>
        ${message.isProcessDraft ? '<span class="badge badge-purple">过程稿/汇总稿</span>' : ''}
      </div>
    </div>

    <div class="struct-section">
      <h4 class="struct-title">后续直接回复（${replies.length} 条）</h4>
      ${replies.length ? replies.map((m) => simpleMsgCard(m, '<span class="badge badge-green">回复本消息</span>')).join('') : '<div class="small muted" style="padding:6px 0">在可见范围内暂无直接回复此消息的记录</div>'}
    </div>

    <div class="struct-section">
      <h4 class="struct-title">同会话相邻上下文（前后消息）</h4>
      ${nearbyBefore.map((m) => simpleMsgCard(m, '<span class="badge badge-gray">前文</span>')).join('')}
      <div class="ctx-msg primary" style="cursor:default"><div class="small muted">↑ 上文 ｜ 当前查看的目标消息见上方蓝色高亮卡片 ｜ 下文 ↓</div></div>
      ${nearbyAfter.map((m) => simpleMsgCard(m, '<span class="badge badge-gray">后文</span>')).join('')}
    </div>
  `;
}
