import { esc, icon, fmtDT, fmtFull, fmtMDHM, fmtShort, roleBadge, statusPill, renderMarkdown } from './utils.js';
import { state, skillById, skillLabel, defaultPromptForSkill } from './state.js';
import { traceContentHtml } from './trace.js';

export function progressStepsHtml() {
  const steps = state.progressSteps;
  if (!steps.length) return '';
  return steps
    .slice(-10)
    .map((s, i) => `<div class="progress-step"><span class="progress-dot">${i + 1}</span><div>${esc(s.message || s.stage)}${s.tool ? ` <span class="badge badge-blue mono">${esc(s.tool)}</span>` : ''}</div></div>`)
    .join('');
}

function skillCardsHtml() {
  const active = state.queryForm.skill;
  const role = state.me?.role;
  return `<div class="skill-grid">${state.skillsMeta
    .map((s) => {
      const isRec = s.recommendedFor?.includes(role);
      const isActive = active === s.id;
      return `
        <button type="button" class="skill-card ${isActive ? 'active' : ''}" data-action="select-skill-card" data-skill="${esc(s.id)}" title="${esc(s.description)}">
          ${isRec ? '<span class="skill-rec">角色推荐</span>' : ''}
          <div class="skill-card-head"><span class="skill-card-icon">${esc(s.icon || '✨')}</span><span class="badge badge-gray" style="font-size:10px">${esc((s.tools || []).length)} 工具</span></div>
          <div class="skill-card-name">${esc(s.name)}</div>
          <div class="skill-card-desc">${esc(s.description)}</div>
        </button>
      `;
    })
    .join('')}</div>`;
}

function convPickerHtml() {
  const scopeConvs = state.permScope?.accessibleConversations || [];
  const fullMap = new Map(state.conversations.map((c) => [String(c.id), c]));
  const selected = new Set(state.queryForm.conversationIds.map(String));
  const sorted = [...scopeConvs].sort((a, b) => (a.type === b.type ? 0 : a.type === 'group' ? -1 : 1));
  return `
    <div class="row wrap" style="margin-bottom:6px;justify-content:space-between">
      <span class="small muted">${selected.size ? `已选 ${selected.size} 个会话` : '未指定则默认检索全部授权会话'}</span>
      <span class="row" style="gap:4px">
        <button type="button" class="btn btn-xs btn-ghost" data-action="q-conv-groups">仅全部群聊</button>
        <button type="button" class="btn btn-xs btn-ghost" data-action="q-conv-clear">清空</button>
      </span>
    </div>
    <div class="conv-picker">
      ${sorted
        .map((c) => {
          const full = fullMap.get(String(c.id));
          const title = full?.title || c.title;
          const leftBadge = !c.membershipActive ? `<span class="badge badge-amber" style="font-size:10px">已退群</span>` : '';
          return `
            <label class="conv-opt">
              <input type="checkbox" name="qConv" value="${esc(c.id)}" ${selected.has(String(c.id)) ? 'checked' : ''}>
              <span class="badge ${c.type === 'group' ? 'badge-blue' : 'badge-gray'}" style="font-size:10px;padding:1px 5px">${c.type === 'group' ? '群' : '单'}</span>
              <span class="grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(title)}</span>
              ${leftBadge}
            </label>
          `;
        })
        .join('')}
    </div>
  `;
}

const RANGE_OPTIONS = [
  { key: 'default', label: '按技能默认' },
  { key: 'today', label: '今天(11/30)' },
  { key: 'yesterday', label: '昨天(11/29)' },
  { key: '7d', label: '最近7天' },
  { key: 'month', label: '11月全月' },
  { key: 'all', label: '全部历史' },
  { key: 'custom', label: '自定义日期' },
];

function formCardHtml() {
  const f = state.queryForm;
  return `
    <div class="card">
      <div class="card-head">
        <div class="card-title">${icon('sparkles', 'icon icon-sm')} 提问与分析参数</div>
        ${f.skill !== 'auto' ? '<button type="button" class="btn btn-xs btn-ghost" data-action="reset-auto-skill">改回自动识别</button>' : ''}
      </div>
      <div class="card-body">
        <div class="field">
          <label class="field-label" for="qSkill">执行技能 <span class="field-hint">默认由智能体自主判断意图</span></label>
          <select class="select" id="qSkill" data-change="q-skill">
            <option value="auto" ${f.skill === 'auto' ? 'selected' : ''}>自动识别意图（智能路由到合适技能）</option>
            ${state.skillsMeta.map((s) => `<option value="${esc(s.id)}" ${f.skill === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <div class="field-label">会话范围 <span class="field-hint">已按你的身份过滤</span></div>
          ${convPickerHtml()}
        </div>
        <div class="field">
          <div class="field-label">时间范围 <span class="field-hint">基准为消息数据日期而非现实时钟</span></div>
          <div class="range-pills">
            ${RANGE_OPTIONS.map((r) => `<button type="button" class="range-pill ${f.rangePreset === r.key ? 'active' : ''}" data-action="q-range" data-val="${r.key}">${r.label}</button>`).join('')}
          </div>
          ${f.rangePreset === 'custom' ? `<div class="row" style="margin-top:8px;gap:6px"><input type="date" class="input" id="qStartDate" data-change="q-date" data-kind="start" value="${esc(f.startDate)}" min="2026-11-01" max="2026-11-30"><span class="muted small">至</span><input type="date" class="input" id="qEndDate" data-change="q-date" data-kind="end" value="${esc(f.endDate)}" min="2026-11-01" max="2026-11-30"></div>` : ''}
        </div>
        <div class="field" style="margin-bottom:10px">
          <label class="field-label" for="qPrompt">自然语言问题 <span class="field-hint">可指定编号、日期、人名、群名</span></label>
          <textarea class="textarea" id="qPrompt" placeholder="例如：分析 YS-1108-01 在 11月8日 的处理进展">${esc(f.prompt)}</textarea>
        </div>
        <button type="button" class="btn btn-primary btn-lg btn-block" data-action="run-query" id="runQueryBtn" ${state.running ? 'disabled' : ''}>
          ${state.running ? '<span class="spinner"></span> 智能体分析中…' : `${icon('play', 'icon icon-sm')} 开始智能分析`}
        </button>
        <div class="small muted" style="margin-top:8px;line-height:1.5;font-size:11px">提示：每次分析会自动保存为「报告」（仅你可见），并记录完整决策与工具调用过程。</div>
      </div>
    </div>
  `;
}

function shortcutsHtml() {
  return `
    <div class="shortcut-wrap">
      <div class="row" style="justify-content:space-between">
        <div class="small" style="font-weight:700;color:#1e293b">${icon('zap', 'icon icon-sm')} 快捷指令 <span class="muted" style="font-weight:400">（点击带入输入框）</span></div>
        <button type="button" class="btn btn-xs" data-action="shortcut-new">${icon('plus', 'icon icon-sm')} 新建</button>
      </div>
      <div class="shortcut-list">
        ${state.shortcuts
          .map(
            (s) => `
          <div class="shortcut-item" title="${esc(s.prompt)}">
            <button type="button" class="shortcut-fill" data-action="shortcut-fill" data-id="${s.id}">${esc(s.name)}</button>
            <button type="button" class="shortcut-icon-btn" title="立即执行：${esc(s.prompt)}" data-action="shortcut-run" data-id="${s.id}">${icon('play', 'icon icon-sm')}</button>
            <button type="button" class="shortcut-icon-btn" title="编辑名称与正文（不可重名）" data-action="shortcut-edit" data-id="${s.id}">${icon('edit', 'icon icon-sm')}</button>
            <button type="button" class="shortcut-icon-btn" title="删除" data-action="shortcut-del" data-id="${s.id}">${icon('trash', 'icon icon-sm')}</button>
          </div>`,
          )
          .join('')}
      </div>
    </div>
  `;
}

function examplesHtml() {
  const role = state.me?.role || '运维人员';
  const list = [];
  for (const s of state.skillsMeta) {
    const ex = s.examples?.[role]?.[0];
    if (ex) list.push({ skillId: s.id, icon: s.icon, text: ex });
  }
  return `
    <div class="card">
      <div class="card-head"><div class="card-title">${icon('target', 'icon icon-sm')} ${esc(role)}专属推荐问法</div><span class="badge badge-blue">点击填入</span></div>
      <div class="card-body examples-box">
        ${list
          .map(
            (e, i) => `<div class="row" style="align-items:stretch;gap:5px">
              <button type="button" class="example-chip grow" data-action="fill-example" data-text="${esc(e.text)}">${e.icon} ${esc(e.text)}</button>
              <button type="button" class="btn btn-xs" data-action="run-example" data-text="${esc(e.text)}" title="立即运行">▶</button>
            </div>`,
          )
          .join('')}
      </div>
    </div>
  `;
}

function scopeCardHtml() {
  const s = state.permScope;
  if (!s || !state.me) return '';
  return `
    <div class="scope-card">
      <div class="scope-top">
        <div class="grow">
          <div class="row wrap" style="gap:6px"><span class="scope-name">${esc(state.me.displayName)}</span><span class="badge" style="background:rgba(255,255,255,.18);color:#fff">${esc(state.me.role)}</span></div>
          <div class="scope-meta">${esc(state.me.department)} · ${esc(state.me.position)}</div>
        </div>
        <button type="button" class="btn btn-xs" style="background:rgba(255,255,255,.14);color:#fff;border-color:rgba(255,255,255,.25)" data-action="open-permissions">${icon('shield', 'icon icon-sm')} 权限规则</button>
      </div>
      <div class="scope-stats">
        <div class="scope-stat"><div class="scope-stat-v">${s.groupCount}</div><div class="scope-stat-l">可检索群聊</div></div>
        <div class="scope-stat"><div class="scope-stat-v">${s.directCount}</div><div class="scope-stat-l">可检索单聊</div></div>
        <div class="scope-stat"><div class="scope-stat-v">${s.exGroupCount}</div><div class="scope-stat-l">退群历史群</div></div>
      </div>
      <div class="scope-anchor"><span>业务数据截至 ${esc(fmtMDHM(s.referenceTime))}</span><span>仅限本人权限</span></div>
    </div>
  `;
}

function stageBadge(stage) {
  const map = {
    '恢复确认': 'badge-green',
    '风险/待闭环': 'badge-red',
    '计划变更': 'badge-amber',
    '原因定位': 'badge-purple',
    '问题发现': 'badge-blue',
    '任务派发': 'badge-teal',
    '阶段产出': 'badge-green',
  };
  return `<span class="badge ${map[stage] || 'badge-blue'}">${esc(stage || '进展')}</span>`;
}

function todosTableHtml(todos) {
  if (!todos?.length) return '';
  return `
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>负责人</th><th>事项内容</th><th>截止时间（原消息锚定）</th><th>状态与证据核对</th><th>约束条件</th><th>来源</th></tr></thead>
        <tbody>
          ${todos
            .map(
              (t) => `<tr>
                <td><strong>${esc(t.owner)}</strong><div class="small muted" style="font-size:11px">${esc(t.department || '')}</div></td>
                <td style="min-width:160px">${esc(t.task)}</td>
                <td class="mono" style="white-space:nowrap">${t.dueTime ? esc(fmtDT(t.dueTime)) : esc(t.dueText || '未注明')}${t.dueTime && t.dueText && !t.dueText.includes(fmtDT(t.dueTime)) ? `<div class="small muted" style="font-family:var(--font);font-size:10.5px">${esc(t.dueText)}</div>` : ''}</td>
                <td>${statusPill(t.statusType, t.status)}<div class="small muted" style="font-size:10.5px;max-width:190px">${esc(t.statusNote || '')}</div></td>
                <td>${t.constraints?.length ? t.constraints.map((c) => `<div class="badge badge-amber" style="white-space:normal;text-align:left;margin:1px 0">${esc(c)}</div>`).join('') : '<span class="muted">—</span>'}</td>
                <td style="white-space:nowrap">${(t.sourceMessageIds || []).map((id) => `<button type="button" class="cite-chip" data-action="open-citation" data-mid="${esc(id)}">${esc(id)}</button>`).join('')}</td>
              </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

export function structuredResultHtml(run) {
  const s = run.structured || {};
  const bannerClass = `status-banner status-banner-${s.statusBanner?.level || 'info'}`;
  const llmAnswerBlock = run.engine === 'llm' && run.structured?.directAnswer
    ? ''
    : '';

  return `
    <div class="run-meta-strip">
      <span class="badge badge-blue">${esc(run.skillLabel || skillLabel(run.skill))}</span>
      <span class="badge ${run.engine === 'llm' ? 'badge-purple' : 'badge-teal'}">${run.engine === 'llm' ? '在线模型编排' : run.llmFallback ? '本地引擎（模型降级）' : '本地技能引擎'}</span>
      ${run.reusedEvidence ? '<span class="badge badge-green">复用上一轮证据 · 未重复检索</span>' : ''}
      <span>耗时 <strong class="mono">${esc(run.durationMs)} ms</strong></span>
      <span>运行编号 <strong class="mono">${esc(run.runId)}</strong></span>
      ${run.reportId ? `<span class="badge badge-gray">已存报告 #${esc(run.reportId)}（仅你可见）</span>` : ''}
    </div>

    ${run.llmFallback && run.engine === 'local' ? `<div class="security-note" style="margin-bottom:14px">在线模型暂时不可用，已自动切换本地智能分析引擎完成本次任务。</div>` : ''}
    ${run.llmAnswer ? `<div class="card" style="border-color:#bfdbfe;background:#f8fbff;margin-bottom:16px"><div class="card-body"><div class="small" style="font-weight:700;color:#1d4ed8;margin-bottom:6px">在线大模型综合回答</div><div class="md-content">${renderMarkdown(run.llmAnswer)}</div></div></div>` : ''}

    ${s.statusBanner ? `<div class="${bannerClass}"><div>${icon(s.statusBanner.level === 'danger' ? 'alert' : s.statusBanner.level === 'success' ? 'check-circle' : 'info', 'icon')}</div><div><div class="status-banner-label">${esc(s.statusBanner.label)}</div><div class="status-banner-text">${esc(s.statusBanner.text)}</div></div></div>` : ''}
    ${s.overview ? `<div class="overview-box">${esc(s.overview)}</div>` : ''}
    ${llmAnswerBlock}

    ${s.metrics?.length ? `<div class="metrics-grid">${s.metrics.map((m) => `<div class="metric-tile"><div class="metric-label">${esc(m.label)}</div><div class="metric-value">${esc(m.value)}${esc(m.unit || '')}</div><div class="metric-hint">${esc(m.hint || '')}</div></div>`).join('')}</div>` : ''}

    ${s.rootCause ? `<div class="struct-section"><h4 class="struct-title">根因研判</h4><div class="point-list"><div class="point-item">${esc(s.rootCause)}</div></div></div>` : ''}
    ${s.impact?.length ? `<div class="struct-section"><h4 class="struct-title">影响范围与业务口径</h4><ul class="point-list">${s.impact.map((it) => `<li class="point-item">${esc(typeof it === 'string' ? it : it.text)}${typeof it === 'object' && it.messageIds ? it.messageIds.map((id) => `<button type="button" class="cite-chip" data-action="open-citation" data-mid="${esc(id)}">${esc(id)}</button>`).join('') : ''}</li>`).join('')}</ul></div>` : ''}

    ${s.timeline?.length ? `<div class="struct-section"><h4 class="struct-title">事件时间线（按原消息发送时间排序，共 ${s.timeline.length} 个节点）</h4><div class="timeline">${s.timeline
      .map(
        (t) => `<div class="tl-item ${t.stage === '风险/待闭环' ? 'risk' : t.stage === '恢复确认' ? 'recover' : ''}">
          <div class="tl-head"><span class="tl-time">${esc(t.timeLabel || fmtMDHM(t.createdAt))}</span>${stageBadge(t.stage)}${t.subCode ? `<span class="badge badge-outline mono">${esc(t.subCode)}</span>` : ''}${!t.resolved && !t.messageId ? '<span class="badge badge-amber">汇总稿引述</span>' : ''}</div>
          <div class="tl-text">${esc(t.text)}</div>
          <div class="tl-foot"><span>${esc(t.senderName || '')} · ${esc(t.conversationTitle || '')}</span>
          ${t.messageId ? `<button type="button" class="cite-chip" data-action="open-citation" data-mid="${esc(t.messageId)}">${esc(t.messageId)}</button>` : ''}
          ${t.fromDraftId ? `<button type="button" class="btn btn-xs btn-ghost" data-action="open-citation" data-mid="${esc(t.fromDraftId)}" title="查看整理该里程碑的汇总稿原消息">汇总稿 ${esc(t.fromDraftId)}</button>` : ''}
          </div>
        </div>`,
      )
      .join('')}</div></div>` : ''}

    ${s.todos?.length || s.kind === 'todo_extraction' ? `<div class="struct-section"><h4 class="struct-title">待办事项清单（共 ${esc(s.totalTodos ?? s.todos?.length ?? 0)} 项）</h4>${todosTableHtml(s.todos)}</div>` : ''}

    ${(s.sections || []).filter((sec) => sec.items?.length).map((sec) => `<div class="struct-section"><h4 class="struct-title">${esc(sec.title)}</h4><ul class="point-list">${sec.items.map((it) => {
      if (typeof it === 'string') return `<li class="point-item">${esc(it)}</li>`;
      return `<li class="point-item">${esc(it.text)}${(it.messageIds || (it.messageId ? [it.messageId] : [])).map((id) => `<button type="button" class="cite-chip" data-action="open-citation" data-mid="${esc(id)}">${esc(id)}</button>`).join('')}</li>`;
    }).join('')}</ul></div>`).join('')}

    ${s.decisions?.length ? `<div class="struct-section"><h4 class="struct-title">关键结论与决策</h4><ul class="point-list">${s.decisions.map((d) => `<li class="point-item">${esc(d.text)} <span class="small muted">— ${esc(d.senderName || '')}，${esc(d.timeLabel || '')}，${esc(d.conversationTitle || '')}</span> ${d.messageId ? `<button type="button" class="cite-chip" data-action="open-citation" data-mid="${esc(d.messageId)}">${esc(d.messageId)}</button>` : ''}</li>`).join('')}</ul></div>` : ''}

    ${s.risks?.length ? `<div class="struct-section"><h4 class="struct-title">风险与未闭环事项</h4><div class="risk-list">${s.risks.map((r) => `<div class="risk-item"><span style="color:#dc2626;flex-shrink:0">${icon('alert', 'icon icon-sm')}</span><div style="flex:1">${esc(r.text)}${r.timeLabel ? ` <span class="muted mono small">(${esc(r.timeLabel)})</span>` : ''}</div>${r.messageId ? `<button type="button" class="cite-chip" data-action="open-citation" data-mid="${esc(r.messageId)}">${esc(r.messageId)}</button>` : ''}</div>`).join('')}</div></div>` : ''}

    ${s.caveatList?.length ? `<div class="struct-section"><h4 class="struct-title">统计口径与注意事项（取自汇总稿附注）</h4><ul class="point-list">${s.caveatList.map((c) => `<li class="point-item">${esc(c)}</li>`).join('')}</ul></div>` : ''}

    ${s.participants?.length ? `<div class="struct-section"><h4 class="struct-title">主要参与成员</h4><div class="row wrap">${s.participants.slice(0, 10).map((p) => `<span class="badge badge-gray" style="padding:4px 10px;font-weight:500">${esc(p.name)} · ${esc(p.department || '')}（${esc(p.count)}）</span>`).join('')}</div></div>` : ''}

    ${s.directAnswer && !run.llmAnswer ? `<div class="struct-section"><h4 class="struct-title">回答</h4><div class="md-content card" style="padding:14px 16px">${renderMarkdown(s.directAnswer)}</div></div>` : ''}
  `;
}

function resultToolbarHtml(run) {
  return `
    <div class="result-toolbar">
      <div class="row wrap" style="gap:6px">
        <button type="button" class="btn btn-sm ${state.resultView === 'structured' ? 'btn-primary' : ''}" data-action="result-view" data-view="structured">结构化卡片</button>
        <button type="button" class="btn btn-sm ${state.resultView === 'markdown' ? 'btn-primary' : ''}" data-action="result-view" data-view="markdown">Markdown 正文</button>
      </div>
      <div class="row wrap" style="gap:6px">
        <button type="button" class="btn btn-sm ${state.showTraceDrawer ? 'btn-primary' : ''}" data-action="toggle-trace-drawer">${icon('cpu', 'icon icon-sm')} 决策与工具调用${run.trace ? ` (${run.trace.length})` : ''}</button>
        ${run.citations?.length ? `<button type="button" class="btn btn-sm" data-action="open-current-trace-cites">${icon('link', 'icon icon-sm')} 引用 (${run.citations.length})</button>` : ''}
        ${run.reportId ? `<a class="btn btn-sm" href="/api/summaries/${run.reportId}/export" download>${icon('download', 'icon icon-sm')} 导出 Markdown</a>` : ''}
        <button type="button" class="btn btn-sm" data-action="copy-result">${icon('copy', 'icon icon-sm')} 复制</button>
      </div>
    </div>
  `;
}

function followupBarHtml(run) {
  const label = run.range?.label || '';
  let dateChip = '那昨天呢';
  if (label.includes('11月8日')) dateChip = '那11月9日呢';
  else if (label.includes('11月9日')) dateChip = '那11月10日呢';
  const chips = [
    { text: '再简短一点', tip: '仅压缩篇幅，复用上一轮已授权证据' },
    { text: '换成表格', tip: '仅改排版为表格，复用证据不重新拉取' },
    { text: dateChip, tip: '日期发生变化，将重新检索新时间窗消息' },
    { text: '只看未闭环', tip: '仅按状态过滤已有证据' },
  ];
  return `
    <div class="followup-bar">
      <div class="row small" style="justify-content:space-between;margin-bottom:8px">
        <span style="font-weight:700;color:#1e3a8a">继续追问 ${icon('refresh', 'icon icon-sm')}</span>
        <span class="muted" style="font-size:11px">改格式复用证据 ｜ 改日期/对象重新调用 Tool 检索</span>
      </div>
      <div class="followup-chips">
        ${chips.map((c) => `<button type="button" class="followup-chip" title="${esc(c.tip)}" data-action="quick-followup" data-text="${esc(c.text)}" ${state.running ? 'disabled' : ''}>${esc(c.text)}</button>`).join('')}
      </div>
      <div class="followup-row">
        <input type="text" class="input" id="followUpInput" placeholder="基于上一轮结果继续追问，例如：那李敏的呢 / 再详细一点…" ${state.running ? 'disabled' : ''}>
        <button type="button" class="btn btn-primary" data-action="send-followup" ${state.running ? 'disabled' : ''}>发送追问</button>
      </div>
    </div>
  `;
}

function statsCardHtml() {
  const st = state.stats;
  if (!st) return '';
  return `
    <div class="card">
      <div class="card-head"><div class="card-title">${icon('briefcase', 'icon icon-sm')} 我的运行统计</div></div>
      <div class="card-body">
        <div class="stats-row">
          <div class="stats-mini"><div class="stats-mini-v">${esc(st.totalCalls || 0)}</div><div class="stats-mini-l">累计调用</div></div>
          <div class="stats-mini"><div class="stats-mini-v">${esc(st.successRate ?? 100)}%</div><div class="stats-mini-l">成功率</div></div>
          <div class="stats-mini"><div class="stats-mini-v">${esc(st.avgDurationMs || 0)}ms</div><div class="stats-mini-l">平均耗时</div></div>
        </div>
        ${st.platformAggregate ? `<div class="security-note" style="background:#eff6ff;border-color:#bfdbfe;color:#1e40af;margin-top:10px"><strong>平台运营看板（仅管理人员可见计数）</strong><br>总调用 ${esc(st.platformAggregate.totalCalls)} 次 · 活跃用户 ${esc(st.platformAggregate.activeUsers)} 人 · 失败 ${esc(st.platformAggregate.failedCalls)} 次<div style="font-size:10.5px;margin-top:2px;opacity:.85">仅统计次数指标，不包含任何他人的消息或提问内容。</div></div>` : ''}
      </div>
    </div>
  `;
}

function recentRunsCardHtml() {
  const list = state.runs.slice(0, 6);
  return `
    <div class="card">
      <div class="card-head"><div class="card-title">${icon('clock', 'icon icon-sm')} 最近分析记录</div><span class="small muted">点击回看</span></div>
      <div class="card-body" style="display:flex;flex-direction:column;gap:7px">
        ${list.length ? list.map((r) => `<div class="run-item" data-action="load-run" data-run-id="${esc(r.runId)}" role="button" tabindex="0">
          <div class="row" style="justify-content:space-between;margin-bottom:3px"><span class="badge badge-blue" style="font-size:10.5px">${esc(skillLabel(r.skill))}</span><span class="small muted mono">${esc(fmtShort(r.createdAt))}</span></div>
          <div class="small" style="font-weight:500;color:#1e293b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.prompt)}</div>
          <div class="small muted" style="font-size:11px;margin-top:2px">引用 ${esc(r.citationCount || 0)} 条 · ${esc(r.durationMs)} ms · ${r.engine === 'llm' ? '在线模型' : '本地引擎'}</div>
        </div>`).join('') : '<div class="small muted">暂无历史分析记录，运行一次即可在这里回看并追溯过程。</div>'}
      </div>
    </div>
  `;
}

function emptyWelcomeHtml() {
  const role = state.me?.role || '运维人员';
  const feats = [
    { title: '群聊总结与个人分析', desc: '自动提炼议题、结论与分工，区分谁在做什么事、口径如何变化。' },
    { title: '跨群事件进展还原', desc: '输入 YS-1108-01、YS-1109 等编号，按原消息时间还原时间线，不把转发汇总时间当发生时间。' },
    { title: '待办提取与全程溯源', desc: '自动拆分多负责人任务、识别“别承诺恢复时间”等约束；每一步工具调用与引用都能点开核验。' },
  ];
  return `
    <div class="card" style="margin-bottom:16px;background:linear-gradient(135deg,#ffffff,#eff6ff);border-color:#dbeafe">
      <div class="card-body" style="padding:22px 24px">
        <div class="badge badge-blue" style="margin-bottom:10px">电信云网运维 × 智能办公协同</div>
        <h2 style="margin:0 0 8px;font-size:22px;color:var(--navy)">${esc(state.me?.displayName)}，你好！从一次可追溯的分析开始</h2>
        <p class="muted" style="margin:0 0 16px;line-height:1.75;font-size:13.5px">你当前以「${esc(role)}」身份登录。智能体只会在你有权限的会话和可见时间窗内检索消息；在左侧选择技能与范围直接提问，或点击下方推荐场景一键体验。</p>
        <div class="row wrap" style="gap:10px">
          <button type="button" class="btn btn-primary btn-lg" data-action="demo-run" data-prompt="分析 YS-1108-01 在 11月8日 的处理进展">${icon('play', 'icon icon-sm')} 一键体验：北站离线事件（11月8日）</button>
          <button type="button" class="btn btn-lg" data-action="demo-run" data-prompt="分析 YS-1109 的最新状态和根因">${icon('sparkles', 'icon icon-sm')} 体验：临港丢包根因研判</button>
          <button type="button" class="btn btn-lg" data-action="demo-run" data-prompt="提取 11月30日 的待办事项" data-skill="todo_extraction">提取 11月30日 待办</button>
        </div>
        <div class="metrics-grid" style="margin-top:18px;margin-bottom:0">
          ${feats.map((f) => `<div class="metric-tile"><div style="font-weight:700;font-size:13px;color:var(--navy);margin-bottom:4px">${esc(f.title)}</div><div class="small muted" style="line-height:1.65">${esc(f.desc)}</div></div>`).join('')}
        </div>
      </div>
    </div>
  `;
}

function traceDrawerHtml(run) {
  const src = state.traceSource || (run ? { runId: run.runId, trace: run.trace, citations: run.citations, permission: run.permission } : null);
  const tab = state.traceDrawerTab;
  const traceCount = src?.trace?.length || 0;
  const citeCount = src?.citations?.length || 0;
  return `
    <aside class="trace-panel">
      <div class="card-head" style="flex-wrap:wrap">
        <div class="card-title">${icon('cpu', 'icon icon-sm')} 决策与工具调用</div>
        <button type="button" class="btn btn-xs btn-ghost" data-action="toggle-trace-drawer">${icon('close', 'icon icon-sm')}</button>
      </div>
      <div style="padding:8px 12px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:7px">
        <div class="modal-tabs" style="width:100%">
          <button type="button" class="modal-tab ${tab === 'trace' ? 'active' : ''}" style="flex:1" data-action="trace-tab" data-tab="trace">工具与决策 ${traceCount}</button>
          <button type="button" class="modal-tab ${tab === 'citations' ? 'active' : ''}" style="flex:1" data-action="trace-tab" data-tab="citations">引用 ${citeCount}</button>
          <button type="button" class="modal-tab ${tab === 'permission' ? 'active' : ''}" style="flex:1" data-action="trace-tab" data-tab="permission">权限</button>
        </div>
        ${src?.runId ? `<div class="small muted mono" style="font-size:10.5px">RUN ID: ${esc(src.runId)}</div>` : ''}
      </div>
      <div class="trace-body">${traceContentHtml(src, tab)}</div>
    </aside>
  `;
}

export function renderWorkspaceHtml() {
  const run = state.currentRun;
  const role = state.me?.role || '';
  return `
    <section class="workspace-view">
      <div class="topbar">
        <div>
          <div class="topbar-title">${icon('grid')} 智能分析工作台 <span class="topbar-sub">角色权限检索 · Skill/Tool 智能体 · 全程可溯源</span></div>
        </div>
        <div class="topbar-actions">
          <span class="badge ${state.llmEnabled ? 'badge-purple' : 'badge-teal'}" title="${state.llmEnabled ? esc(state.model) : '本地规则与语义分析引擎，无需 API Key'}">${state.llmEnabled ? `在线模型 · ${esc(state.model)}` : '本地智能分析引擎'}</span>
          <button type="button" class="btn btn-sm btn-primary" data-action="open-bot-chat">${icon('robot', 'icon icon-sm')} AI 助手对话</button>
          <button type="button" class="btn btn-sm" data-action="open-permissions">${icon('shield', 'icon icon-sm')} 我的检索权限</button>
        </div>
      </div>

      <div class="ws-grid ${state.showTraceDrawer ? 'with-trace' : ''}">
        <div class="ws-left">
          ${scopeCardHtml()}
          <div class="card">
            <div class="card-head"><div class="card-title">${icon('sparkles', 'icon icon-sm')} 六大分析技能</div><span class="small muted">${esc(role)}视角</span></div>
            <div class="card-body">${skillCardsHtml()}</div>
          </div>
          ${formCardHtml()}
          ${shortcutsHtml()}
          ${examplesHtml()}
        </div>

        <div class="ws-center" id="wsCenterScroll">
          ${state.running ? `<div class="run-progress"><div class="progress-head"><span class="spinner spinner-dark"></span><span>智能体正在处理你的请求，实时步骤如下（基于数据基准 ${esc(fmtMDHM(state.permScope?.referenceTime || Date.now()))}）：</span></div><div id="progressStepsBox">${progressStepsHtml()}</div></div>` : ''}

          ${run ? `
            <div class="result-panel">
              ${resultToolbarHtml(run)}
              <div class="result-body">
                ${state.resultView === 'markdown' ? `<div class="md-content">${renderMarkdown(run.markdown || run.content || '')}</div>` : structuredResultHtml(run)}
              </div>
            </div>
            ${followupBarHtml(run)}
          ` : emptyWelcomeHtml()}

          ${!run ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:12px;margin-top:16px">${statsCardHtml()}${recentRunsCardHtml()}</div>` : ''}
        </div>

        ${state.showTraceDrawer ? traceDrawerHtml(run) : ''}
      </div>
    </section>
  `;
}

export function rangeToExplicit(form) {
  const bj = (s) => new Date(`${s}+08:00`).getTime();
  switch (form.rangePreset) {
    case 'today': return { startTime: bj('2026-11-30T00:00:00'), endTime: bj('2026-11-30T23:59:59.999') };
    case 'yesterday': return { startTime: bj('2026-11-29T00:00:00'), endTime: bj('2026-11-29T23:59:59.999') };
    case '7d': return { startTime: (state.permScope?.referenceTime || bj('2026-11-30T22:45:01')) - 7 * 86400000, endTime: state.permScope?.referenceTime || bj('2026-11-30T22:45:01') };
    case 'month': return { startTime: bj('2026-11-01T00:00:00'), endTime: bj('2026-11-30T23:59:59.999') };
    case 'all': return { startTime: bj('2026-01-01T00:00:00'), endTime: state.permScope?.referenceTime || bj('2026-11-30T23:59:59.999') };
    case 'custom': {
      const s = form.startDate ? bj(`${form.startDate}T00:00:00`) : undefined;
      const e = form.endDate ? bj(`${form.endDate}T23:59:59.999`) : undefined;
      return { startTime: s, endTime: e, custom: true };
    }
    default: return {};
  }
}

export function defaultPrompt(skillId) {
  return defaultPromptForSkill(skillId || state.queryForm.skill || 'group_summary');
}
