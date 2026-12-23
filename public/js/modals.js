import { esc, icon, fmtFull, fmtMDHM, avatarHtml, roleBadge } from './utils.js';
import { state } from './state.js';
import { traceContentHtml, citationContextBodyHtml } from './trace.js';
import { reportDetailHtml } from './pages.js';

function shell({ title, iconName = 'info', body, foot = '', size = '', tabs = '' }) {
  return `
    <div class="modal-backdrop" data-action="backdrop-close">
      <div class="modal ${size}" role="dialog" aria-modal="true" data-modal-box="1">
        <div class="modal-head">
          <div class="modal-title">${icon(iconName, 'icon')} ${title}</div>
          <button type="button" class="btn btn-xs btn-ghost" data-action="close-modal" aria-label="关闭">${icon('close', 'icon')}</button>
        </div>
        ${tabs ? `<div style="padding:10px 20px 0">${tabs}</div>` : ''}
        <div class="modal-body" id="modalBody">${body}</div>
        ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
      </div>
    </div>
  `;
}

function permissionsModal() {
  const s = state.permScope;
  if (!s) return shell({ title: '权限规则', body: '<div class="empty-box">权限信息加载中…</div>' });
  const active = s.accessibleConversations.filter((c) => c.membershipActive);
  const ex = s.accessibleConversations.filter((c) => !c.membershipActive);
  const convRow = (c) => `
    <div class="member-row" style="justify-content:space-between;flex-wrap:wrap">
      <div class="row wrap">
        <span class="badge ${c.type === 'group' ? 'badge-blue' : 'badge-gray'}">${c.type === 'group' ? '群聊' : '单聊'}</span>
        <strong>${esc(c.title)}</strong>
        <span class="mono small muted">${esc(c.id)}</span>
      </div>
      <div class="small muted mono">可见窗口：${esc(fmtMDHM(c.joinedAt))} ~ ${c.leftAt ? esc(fmtMDHM(c.leftAt)) : '至今（当前最新）'}</div>
    </div>`;
  const body = `
    <div class="metrics-grid">
      <div class="metric-tile"><div class="metric-label">当前可检索群聊</div><div class="metric-value">${esc(s.groupCount)}</div><div class="metric-hint">其中当前在群 ${esc(s.activeGroupCount)} 个</div></div>
      <div class="metric-tile"><div class="metric-label">可检索单聊</div><div class="metric-value">${esc(s.directCount)}</div><div class="metric-hint">仅限本人参与的私聊</div></div>
      <div class="metric-tile"><div class="metric-label">退群历史群</div><div class="metric-value">${esc(s.exGroupCount)}</div><div class="metric-hint">仅限在群时间段内历史</div></div>
      <div class="metric-tile"><div class="metric-label">业务数据基准</div><div class="metric-value" style="font-size:14px">${esc(fmtMDHM(s.referenceTime))}</div><div class="metric-hint">相对时间锚点（非现实时钟）</div></div>
    </div>

    <div class="struct-section" style="margin-top:6px">
      <h4 class="struct-title">五条权限红线（服务端强制执行，前端与模型参数均不可绕过）</h4>
      ${(s.rules || []).map((r, i) => `<div class="rule-item"><span class="rule-num">${i + 1}</span><div>${esc(r)}</div></div>`).join('')}
    </div>

    <div class="struct-section">
      <h4 class="struct-title">智能助手的两种触发场景</h4>
      <div class="point-list">
        <div class="point-item"><strong>AI 私聊（云网智能助手）</strong>：以你的登录身份检索你全部授权会话（群聊 + 你参与的单聊），答案仅你本人可见。</div>
        <div class="point-item"><strong>群内 @云网智能助手</strong>：检索范围强制锁定在<strong>当前这一个群</strong>且仅统计你在群时间窗内的消息，避免把其他群或单聊信息泄露给群内其他成员。</div>
        <div class="point-item"><strong>管理人员运营统计</strong>：管理人员在工作台可额外看到全平台「调用总次数 / 活跃人数 / 失败次数」计数指标，但不包含任何他人的提问或聊天内容。</div>
      </div>
    </div>

    <div class="struct-section">
      <h4 class="struct-title">当前在群/可见会话（${active.length}）</h4>
      ${active.map(convRow).join('') || '<div class="small muted">无</div>'}
    </div>
    ${ex.length ? `<div class="struct-section"><h4 class="struct-title">已退群会话 · 仅限退群前历史（${ex.length}）</h4>${ex.map(convRow).join('')}</div>` : ''}
  `;
  return shell({ title: `我的检索权限 · ${s.userName}（${s.role}）`, iconName: 'shield', body, size: 'modal-lg' });
}

function traceModal() {
  const src = state.modalData;
  const tab = state.modalTab || 'trace';
  const traceCount = src?.trace?.length || 0;
  const citeCount = src?.citations?.length || 0;
  const tabs = `
    <div class="row wrap" style="justify-content:space-between;gap:8px">
      <div class="modal-tabs">
        <button type="button" class="modal-tab ${tab === 'trace' ? 'active' : ''}" data-action="modal-trace-tab" data-tab="trace">决策与工具调用 (${traceCount})</button>
        <button type="button" class="modal-tab ${tab === 'citations' ? 'active' : ''}" data-action="modal-trace-tab" data-tab="citations">引用消息 (${citeCount})</button>
        <button type="button" class="modal-tab ${tab === 'permission' ? 'active' : ''}" data-action="modal-trace-tab" data-tab="permission">权限校验</button>
      </div>
      ${src?.runId ? `<span class="small muted mono" style="font-size:11px">${esc(src.runId)}</span>` : ''}
    </div>
  `;
  return shell({
    title: '智能体决策与工具调用过程',
    iconName: 'cpu',
    body: `<div id="modalTraceContent">${traceContentHtml(src, tab)}</div>`,
    size: 'modal-xl',
    tabs,
  });
}

function citationModal() {
  const ctx = state.modalData;
  const title = ctx?.message ? `原消息溯源 · ${esc(ctx.message.id)}` : '原消息溯源';
  return shell({ title, iconName: 'link', body: citationContextBodyHtml(ctx), size: 'modal-xl' });
}

function memberLine(m) {
  const mrMap = { owner: ['badge-purple', '群主'], admin: ['badge-blue', '管理员'], member: ['badge-gray', '成员'] };
  const [cls, label] = mrMap[m.memberRole] || ['badge-gray', m.memberRole || '成员'];
  return `
    <div class="member-row" style="justify-content:space-between">
      <div class="row wrap">
        ${avatarHtml(m.displayName, m.avatarColor, 'avatar avatar-sm')}
        <strong>${esc(m.displayName)}</strong>
        ${m.nickname && m.nickname !== m.displayName ? `<span class="small muted">（群昵称：${esc(m.nickname)}）</span>` : ''}
        <span class="badge ${cls}">${label}</span>
        ${roleBadge(m.role)}
        ${m.status !== 1 ? '<span class="badge badge-red">账号停用</span>' : ''}
      </div>
      <div class="small muted">
        ${esc(m.department || '')} · ${esc(m.position || '')}
        <span class="mono" style="margin-left:6px">入群 ${esc(fmtMDHM(m.joinedAt))}</span>
      </div>
    </div>`;
}

function groupInfoModal() {
  const conv = state.modalData;
  if (!conv) return shell({ title: '群信息', body: '<div class="empty-box">加载中…</div>' });
  const canAdd = conv.type === 'group' && conv.membershipActive && ['owner', 'admin'].includes(conv.myMemberRole);
  const existingIds = new Set(conv.members.map((m) => String(m.id)));
  const candidates = state.users.filter((u) => !existingIds.has(String(u.id)) && u.status === 1 && !u.isBot);
  const active = conv.members.filter((m) => m.active);
  const left = conv.members.filter((m) => !m.active);
  const body = `
    <div class="card" style="margin-bottom:14px;background:#f8fbff">
      <div class="card-body">
        <div class="row wrap" style="gap:8px;margin-bottom:6px">
          <strong style="font-size:15px">${esc(conv.title)}</strong>
          <span class="badge badge-blue mono">${esc(conv.id)}</span>
          <span class="badge badge-gray">当前在群 ${conv.memberCount} 人</span>
          ${!conv.membershipActive ? '<span class="badge badge-amber">你已退群</span>' : ''}
        </div>
        <div class="small muted">入群时间：${esc(fmtFull(conv.joinedAt))}${conv.leftAt ? ` ｜ 退群时间：${esc(fmtFull(conv.leftAt))}（此后消息不可见）` : ''}</div>
        <div class="small muted" style="margin-top:4px">你的群成员身份：${esc(conv.myMemberRole || 'member')} ｜ 退群后群内新增消息、发言与拉人均由服务端拦截。</div>
      </div>
    </div>

    ${canAdd ? `
      <div class="field">
        <label class="field-label" for="addMemberSelect">添加新成员 <span class="field-hint">仅群主/管理员可操作</span></label>
        <div class="row">
          <select class="select" id="addMemberSelect">
            ${candidates.length ? candidates.map((u) => `<option value="${esc(u.id)}">${esc(u.displayName)} — ${esc(u.department)} · ${esc(u.role)}</option>`).join('') : '<option value="">暂无可添加人员</option>'}
          </select>
          <button type="button" class="btn btn-primary" data-action="add-group-member" data-id="${esc(conv.id)}" ${candidates.length ? '' : 'disabled'}>添加</button>
        </div>
      </div>` : `<div class="small muted" style="margin-bottom:10px">${!conv.membershipActive ? '你已退出该群，不能添加成员。' : '只有群主或群管理员可以添加成员。'}</div>`}

    <h4 class="struct-title" style="margin-top:14px">在群成员（${active.length}）</h4>
    ${active.map(memberLine).join('') || '<div class="small muted">无</div>'}

    ${left.length ? `<h4 class="struct-title" style="margin-top:18px">已退出成员（${left.length}）</h4>${left.map((m) => `<div class="member-row" style="opacity:.8"><div class="row wrap">${avatarHtml(m.displayName, m.avatarColor, 'avatar avatar-sm')}<strong>${esc(m.displayName)}</strong><span class="badge badge-amber">已于 ${esc(fmtMDHM(m.leftAt))} 退出</span><span class="small muted">退群后新消息不可见</span></div></div>`).join('')}` : ''}
  `;
  return shell({ title: '群成员与群信息', iconName: 'users', body, size: 'modal-lg' });
}

function newGroupModal() {
  const users = state.users.filter((u) => !u.isBot && u.id !== state.me?.id && u.status === 1);
  const body = `
    <div class="field">
      <label class="field-label" for="newGroupName">群聊名称</label>
      <input type="text" class="input" id="newGroupName" maxlength="30" placeholder="例如：云网割接协同小组">
    </div>
    <div class="field">
      <div class="field-label">选择成员 <span class="field-hint">至少 1 人（停用账号不可选）</span></div>
      <div class="picker-user-list">
        ${users.map((u) => `<label class="conv-opt"><input type="checkbox" name="newGroupMember" value="${esc(u.id)}"><span>${esc(u.displayName)}</span><span class="small muted">${esc(u.department)} · ${esc(u.role)}</span></label>`).join('')}
      </div>
    </div>
    <div id="groupCreateError"></div>
  `;
  return shell({
    title: '创建群聊',
    iconName: 'users',
    body,
    foot: `<button type="button" class="btn" data-action="close-modal">取消</button><button type="button" class="btn btn-primary" data-action="create-group-submit">创建群聊</button>`,
  });
}

function newDirectModal() {
  const users = state.users.filter((u) => !u.isBot && u.id !== state.me?.id);
  const body = `
    <div class="small muted" style="margin-bottom:10px">单聊仅会话双方可见，包括部门经理在内的第三方也无法查看。停用账号不可发起新会话。</div>
    <div class="picker-user-list" style="max-height:420px">
      ${users.map((u) => {
        const inactive = u.status !== 1;
        return `<div class="member-row" style="justify-content:space-between">
          <div class="row wrap">${avatarHtml(u.displayName, u.avatarColor, 'avatar avatar-sm')}<strong>${esc(u.displayName)}</strong><span class="small muted">${esc(u.department)} · ${esc(u.position)}</span>${roleBadge(u.role)}${inactive ? '<span class="badge badge-red">停用</span>' : ''}</div>
          <button type="button" class="btn btn-xs ${inactive ? '' : 'btn-primary'}" data-action="contact-chat" data-id="${esc(u.id)}">${inactive ? '尝试发起（验证拦截）' : '发起单聊'}</button>
        </div>`;
      }).join('')}
    </div>
  `;
  return shell({ title: '发起单聊', iconName: 'chat', body });
}

function shortcutModal() {
  const d = state.modalData || {};
  const isEdit = Boolean(d.id);
  const body = `
    <div class="field">
      <label class="field-label" for="scName">指令名称 <span class="field-hint">1–20 字，个人范围内不可重名</span></label>
      <input type="text" class="input" id="scName" maxlength="20" value="${esc(d.name || '')}" placeholder="例如：本周待办速览">
    </div>
    <div class="field">
      <label class="field-label" for="scPrompt">指令内容（自然语言提问）</label>
      <textarea class="textarea" id="scPrompt" placeholder="例如：提取我最近 7 天的待办事项，标注截止时间和约束条件">${esc(d.prompt || '')}</textarea>
    </div>
    <div class="field">
      <label class="field-label" for="scSkillHint">默认绑定技能（可选）</label>
      <select class="select" id="scSkillHint">
        <option value="" ${!d.skillHint ? 'selected' : ''}>自动识别意图</option>
        ${state.skillsMeta.map((s) => `<option value="${esc(s.id)}" ${d.skillHint === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
      </select>
    </div>
    <div id="shortcutError">${d.error ? `<div class="error-banner">${icon('alert', 'icon icon-sm')} ${esc(d.error)}</div>` : ''}</div>
  `;
  return shell({
    title: isEdit ? '编辑快捷指令' : '新建快捷指令',
    iconName: 'zap',
    body,
    size: 'modal',
    foot: `<button type="button" class="btn" data-action="close-modal">取消</button><button type="button" class="btn btn-primary" data-action="shortcut-save">${isEdit ? '保存修改' : '保存指令'}</button>`,
  });
}

function reportModal() {
  const report = state.modalData;
  if (!report) return shell({ title: '报告详情', body: '<div class="empty-box"><span class="spinner spinner-dark"></span> 报告加载中…</div>' });
  return shell({
    title: esc(report.title || '分析报告'),
    iconName: 'file',
    body: reportDetailHtml(report),
    size: 'modal-xl',
  });
}

function confirmDeleteReportModal() {
  const r = state.modalData;
  return shell({
    title: '删除分析报告',
    iconName: 'trash',
    size: 'modal-sm',
    body: `<p style="margin:0;line-height:1.7">确定要删除报告 <strong>「${esc(r?.title || '')}」</strong> 吗？删除后不可恢复（仅影响你本人的报告，不影响聊天原始消息）。</p>`,
    foot: `<button type="button" class="btn" data-action="close-modal">取消</button><button type="button" class="btn btn-danger" data-action="confirm-delete-report-submit" data-id="${Number(r?.id || 0)}">确认删除</button>`,
  });
}

function confirmDeleteShortcutModal() {
  const s = state.modalData;
  return shell({
    title: '删除快捷指令',
    iconName: 'trash',
    size: 'modal-sm',
    body: `<p style="margin:0">确定删除快捷指令「<strong>${esc(s?.name || '')}</strong>」吗？</p>`,
    foot: `<button type="button" class="btn" data-action="close-modal">取消</button><button type="button" class="btn btn-danger" data-action="confirm-delete-shortcut-submit" data-id="${Number(s?.id || 0)}">删除</button>`,
  });
}

function registerModal() {
  const d = state.modalData || {};
  return shell({
    title: '注册外部协作账号',
    iconName: 'users',
    size: 'modal-sm',
    body: `
      <div class="security-note" style="margin-top:0;margin-bottom:12px">注册账号默认为「一线员工」外部协作身份，<strong>不会自动加入任何企业业务群</strong>，也无法查看内部单聊；仅可与云网智能助手对话或自行建群邀请他人。企业演示账号请直接用演示卡片登录。</div>
      <div class="field"><label class="field-label">登录账号（3–20 位字母/数字/下划线）</label><input class="input" id="regUsername" value="${esc(d.username || '')}" placeholder="例如 partner01"></div>
      <div class="field"><label class="field-label">姓名 / 昵称</label><input class="input" id="regName" value="${esc(d.displayName || '')}" placeholder="例如 外部协作员"></div>
      <div class="field"><label class="field-label">密码（至少 6 位）</label><input type="password" class="input" id="regPassword" value="${esc(d.password || '')}" placeholder="至少 6 位"></div>
      <div id="registerError">${d.error ? `<div class="error-banner">${esc(d.error)}</div>` : ''}</div>
    `,
    foot: `<button type="button" class="btn" data-action="close-modal">取消</button><button type="button" class="btn btn-primary" data-action="register-submit">注册并登录</button>`,
  });
}

export function renderModalHtml() {
  switch (state.modal) {
    case 'permissions': return permissionsModal();
    case 'trace': return traceModal();
    case 'citation': return citationModal();
    case 'groupInfo': return groupInfoModal();
    case 'newGroup': return newGroupModal();
    case 'newDirect': return newDirectModal();
    case 'shortcut': return shortcutModal();
    case 'report': return reportModal();
    case 'confirmDeleteReport': return confirmDeleteReportModal();
    case 'confirmDeleteShortcut': return confirmDeleteShortcutModal();
    case 'register': return registerModal();
    default: return '';
  }
}
