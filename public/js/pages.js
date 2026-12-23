import { esc, icon, fmtDT, avatarHtml, roleBadge, renderMarkdown } from './utils.js';
import { state, skillById } from './state.js';

export function reportTypeBadge(reportType) {
  const map = {
    group_summary: ['badge-blue', '群聊总结'],
    personal_work: ['badge-teal', '个人分析'],
    event_progress: ['badge-purple', '事件进展'],
    work_briefing: ['badge-green', '工作简报'],
    todo_extraction: ['badge-amber', '待办提取'],
    free_qa: ['badge-gray', '自由问答'],
  };
  const [cls, label] = map[reportType] || ['badge-gray', reportType || '报告'];
  return `<span class="badge ${cls}">${label}</span>`;
}

export function filteredReports() {
  const q = state.notesSearch.trim().toLowerCase();
  return state.reports.filter((r) => {
    if (state.notesFilter !== 'all' && r.reportType !== state.notesFilter) return false;
    if (q && !(`${r.title} ${r.sourceName} ${r.overview || r.content?.overview || ''}`.toLowerCase().includes(q))) return false;
    return true;
  });
}

export function reportCardsHtml() {
  const list = filteredReports();
  if (!list.length) {
    return `<div class="empty-box card" style="margin-top:16px">
      <div class="empty-icon">${icon('file', 'icon icon-lg')}</div>
      <div style="font-weight:700;font-size:15px;margin-bottom:6px">还没有匹配的分析报告</div>
      <div class="small muted" style="margin-bottom:14px">在「智能分析」工作台运行技能后，报告会自动保存到这里（仅你本人可见），也可在聊天中点「整理记录」。</div>
      <button type="button" class="btn btn-primary" data-action="switch-view" data-view="workspace">去智能分析生成第一份报告</button>
    </div>`;
  }
  return `<div class="notes-grid">${list
    .map(
      (r) => `
    <div class="note-card">
      <div class="row" style="justify-content:space-between">
        <div class="row" style="gap:5px">${reportTypeBadge(r.reportType)}<span class="badge ${r.engine === 'llm' ? 'badge-purple' : 'badge-gray'}" style="font-size:10px">${r.engine === 'llm' ? '在线模型' : '本地引擎'}</span></div>
        <span class="small muted mono">${esc(fmtDT(r.createdAt))}</span>
      </div>
      <div class="note-title">${esc(r.title)}</div>
      <div class="small muted" style="font-size:11.5px">来源：${esc(r.sourceName || '综合分析')}<br>时间范围：${esc(r.rangeLabel)}</div>
      <div class="note-overview">${esc(r.content?.overview || r.content?.statusBanner?.text || '结构化分析报告')}</div>
      <div class="row wrap small muted" style="font-size:11px;gap:8px">
        <span>参考证据 ${esc(r.messageCount)} 条</span>
        <span>溯源引用 ${esc(r.citations?.length || 0)} 条</span>
        ${r.runId ? `<span class="mono" style="font-size:10px">${esc(r.runId.slice(0, 16))}…</span>` : ''}
      </div>
      <div class="divider" style="margin:4px 0"></div>
      <div class="row wrap" style="gap:6px">
        <button type="button" class="btn btn-sm btn-primary grow" data-action="open-report" data-id="${r.id}">${icon('eye', 'icon icon-sm')} 查看详情与溯源</button>
        <a class="btn btn-sm" href="/api/summaries/${r.id}/export" download title="导出 Markdown">${icon('download', 'icon icon-sm')}</a>
        <button type="button" class="btn btn-sm btn-danger" data-action="delete-report" data-id="${r.id}" title="删除报告">${icon('trash', 'icon icon-sm')}</button>
      </div>
    </div>`,
    )
    .join('')}</div>`;
}

export function renderNotesHtml() {
  const types = [
    ['all', '全部'],
    ['group_summary', '群聊总结'],
    ['personal_work', '个人分析'],
    ['event_progress', '事件进展'],
    ['work_briefing', '工作简报'],
    ['todo_extraction', '待办提取'],
    ['free_qa', '自由问答'],
  ];
  return `
    <div class="page-scroll">
      <div class="page-inner">
        <div class="row wrap" style="justify-content:space-between;gap:12px">
          <div>
            <h2 style="margin:0 0 6px;font-size:21px;color:var(--navy)">分析报告中心</h2>
            <p class="small muted" style="margin:0">仅展示由你发起并保存的报告；跨群或涉及个人数据的报告不会自动共享给群成员。</p>
          </div>
          <div class="row wrap">
            <input type="text" class="input" data-input="notes-search" placeholder="搜索报告标题、来源、概要…" value="${esc(state.notesSearch)}" style="width:230px;padding:7px 10px;font-size:12.5px">
            <button type="button" class="btn btn-sm" data-action="refresh-reports">${icon('refresh', 'icon icon-sm')} 刷新</button>
            <button type="button" class="btn btn-primary btn-sm" data-action="switch-view" data-view="workspace">${icon('plus', 'icon icon-sm')} 新建分析</button>
          </div>
        </div>
        <div class="row wrap" style="margin-top:16px;gap:6px">
          ${types.map(([k, label]) => `<button type="button" class="filter-pill ${state.notesFilter === k ? 'active' : ''}" data-action="notes-filter" data-val="${k}">${label}${k !== 'all' ? `<span class="count">${state.reports.filter((r) => r.reportType === k).length}</span>` : `<span class="count">${state.reports.length}</span>`}</button>`).join('')}
        </div>
        <div id="reportCardsContainer">${reportCardsHtml()}</div>
      </div>
    </div>
  `;
}

function deptOrder(name) {
  const order = ['云网运营部', '网络监控中心', '传输维护中心', '信息化部', '政企客户部', '智能支撑'];
  const idx = order.indexOf(name);
  return idx === -1 ? 99 : idx;
}

export function renderContactsHtml() {
  const all = state.users;
  const depts = [...new Set(all.map((u) => u.department || '其他'))].sort((a, b) => deptOrder(a) - deptOrder(b));
  const q = state.contactsSearch.trim().toLowerCase();
  const filtered = all.filter((u) => {
    if (state.contactsDept !== 'all' && (u.department || '其他') !== state.contactsDept) return false;
    if (q && !`${u.displayName} ${u.username} ${u.position} ${u.department} ${u.role}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const grouped = new Map();
  for (const u of filtered) {
    const d = u.department || '其他';
    if (!grouped.has(d)) grouped.set(d, []);
    grouped.get(d).push(u);
  }
  const leaderName = (uid) => (uid ? all.find((u) => String(u.id) === String(uid))?.displayName || uid : '—');

  return `
    <div class="page-scroll">
      <div class="page-inner">
        <div class="row wrap" style="justify-content:space-between;gap:12px">
          <div>
            <h2 style="margin:0 0 6px;font-size:21px;color:var(--navy)">企业通讯录 <span class="badge badge-blue">${all.filter((u) => u.status === 1 && !u.isBot).length} 名在岗员工</span></h2>
            <p class="small muted" style="margin:0">展示姓名、部门、岗位、角色与汇报关系；停用账号保留历史记录展示，但不可登录或发起会话。</p>
          </div>
          <input type="text" class="input" data-input="contacts-search" placeholder="搜索姓名、岗位、部门…" value="${esc(state.contactsSearch)}" style="width:240px;padding:8px 11px;font-size:12.5px">
        </div>
        <div class="row wrap" style="margin-top:14px;gap:6px">
          <button type="button" class="filter-pill ${state.contactsDept === 'all' ? 'active' : ''}" data-action="contacts-dept" data-val="all">全部部门</button>
          ${depts.map((d) => `<button type="button" class="filter-pill ${state.contactsDept === d ? 'active' : ''}" data-action="contacts-dept" data-val="${esc(d)}">${esc(d)}</button>`).join('')}
        </div>

        <div id="contactsGroups">
          ${[...grouped.entries()].map(([dept, users]) => `
            <div class="contacts-dept">
              <div class="dept-head">${icon('briefcase', 'icon')} ${esc(dept)} <span class="badge badge-gray">${users.length} 人</span></div>
              <div class="contacts-grid">
                ${users.map((u) => {
                  const inactive = u.status !== 1;
                  const isMe = u.id === state.me?.id;
                  return `
                    <div class="contact-card ${inactive ? 'inactive' : ''}">
                      <div class="contact-top">
                        ${avatarHtml(u.displayName, u.avatarColor, 'avatar avatar-lg')}
                        <div class="grow">
                          <div class="contact-name">${esc(u.displayName)} ${u.isBot ? '<span class="badge badge-blue">AI 助手</span>' : roleBadge(u.role)}</div>
                          <div class="contact-meta">${esc(u.position)} · <span class="mono">${esc(u.username)}</span></div>
                        </div>
                        ${inactive ? '<span class="badge badge-gray">停用</span>' : '<span class="badge badge-green">在岗</span>'}
                      </div>
                      <div class="contact-info-line"><span class="muted">直属上级</span><span>${esc(leaderName(u.leaderId))}</span></div>
                      <div class="contact-info-line"><span class="muted">员工编号</span><span class="mono">${esc(u.id)}</span></div>
                      <div class="row wrap" style="margin-top:2px;gap:6px">
                        ${u.isBot
                          ? `<button type="button" class="btn btn-sm btn-primary grow" data-action="open-bot-chat">${icon('robot', 'icon icon-sm')} 与智能助手对话</button>`
                          : inactive
                            ? `<button type="button" class="btn btn-xs grow" disabled title="停用账号不可发起会话">${icon('close', 'icon icon-sm')} 停用不可发消息</button>`
                            : `<button type="button" class="btn btn-sm btn-primary grow" data-action="contact-chat" data-id="${esc(u.id)}" ${isMe ? 'disabled' : ''}>${icon('chat', 'icon icon-sm')} ${isMe ? '本人' : '发消息'}</button>`}
                        ${!u.isBot && u.status === 1 ? `<button type="button" class="btn btn-sm" data-action="analyze-person" data-name="${esc(u.displayName)}" data-id="${esc(u.id)}">AI 分析</button>` : ''}
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          `).join('')}
          ${!grouped.size ? '<div class="empty-box card" style="margin-top:16px">未找到匹配的人员</div>' : ''}
        </div>
      </div>
    </div>
  `;
}

export function reportDetailHtml(report) {
  const s = report.content || {};
  const overview = s.overview || '';
  return `
    <div class="run-meta-strip">
      ${reportTypeBadge(report.reportType)}
      <span>来源：${esc(report.sourceName)}</span>
      <span>范围：${esc(report.rangeLabel)}</span>
      <span>生成时间：${esc(fmtDT(report.createdAt))}</span>
      ${report.runId ? `<span class="mono">RUN：${esc(report.runId)}</span>` : ''}
    </div>
    ${s.statusBanner ? `<div class="status-banner status-banner-${s.statusBanner.level || 'info'}"><div><div class="status-banner-label">${esc(s.statusBanner.label)}</div><div class="status-banner-text">${esc(s.statusBanner.text)}</div></div></div>` : ''}
    ${overview ? `<div class="overview-box">${esc(overview)}</div>` : ''}
    <div class="row wrap" style="margin-bottom:14px;gap:8px">
      ${report.runId ? `<button type="button" class="btn btn-sm btn-primary" data-action="open-report-trace" data-run="${esc(report.runId)}">${icon('cpu', 'icon icon-sm')} 查看完整决策与工具调用</button>` : ''}
      <a class="btn btn-sm" href="/api/summaries/${report.id}/export" download>${icon('download', 'icon icon-sm')} 导出 Markdown</a>
    </div>
    <div class="md-content">${renderMarkdown(report.markdown || '')}</div>
  `;
}
