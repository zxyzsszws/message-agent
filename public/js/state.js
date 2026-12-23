export const state = {
  me: null,
  mode: 'local',
  llmEnabled: false,
  model: null,
  skillsMeta: [],
  toolsMeta: [],
  demoAccounts: [],
  users: [],
  online: [],

  view: 'workspace', // workspace | chat | notes | contacts
  permScope: null,
  shortcuts: [],
  conversations: [],
  activeConvId: null,
  messages: [],
  hasMore: false,
  hasMoreNewer: false,
  messagesLoading: false,
  focusMessageId: null,
  replyCache: new Map(),
  expandedDrafts: new Set(),
  chatSearch: '',
  chatFilter: 'all', // all | group | direct | bot
  chatInput: '',
  typingConvs: new Set(),

  queryForm: {
    skill: 'auto',
    conversationIds: [],
    rangePreset: 'default',
    startDate: '',
    endDate: '',
    prompt: '',
  },
  running: false,
  progressSteps: [],
  currentRun: null,
  resultView: 'structured', // structured | markdown
  showTraceDrawer: false,
  traceDrawerTab: 'trace',
  traceSource: null, // { runId?, trace, citations, permission, title }
  runs: [],
  runsLoading: false,
  stats: null,

  reports: [],
  notesFilter: 'all',
  notesSearch: '',

  contactsDept: 'all',
  contactsSearch: '',

  authTab: 'demo', // demo | password
  loginRoleFilter: '全部',
  loginError: '',
  loggingIn: false,

  modal: null, // string type
  modalData: null,
  modalTab: 'trace',
};

export function skillById(id) {
  return state.skillsMeta.find((s) => s.id === id) || null;
}

export function skillLabel(id) {
  return skillById(id)?.shortName || skillById(id)?.name || id || '分析';
}

export function userById(id) {
  const sid = String(id);
  return state.users.find((u) => String(u.id) === sid) || state.demoAccounts.find((u) => String(u.id) === sid) || null;
}

export function convById(id) {
  const sid = String(id);
  return state.conversations.find((c) => String(c.id) === sid) || null;
}

export function defaultPromptForSkill(skillId, me = state.me, form = state.queryForm) {
  const skill = skillById(skillId);
  if (skill?.examples && me?.role && skill.examples[me.role]?.length) return skill.examples[me.role][0];
  if (skill?.examples && Object.values(skill.examples)[0]?.length) return Object.values(skill.examples)[0][0];
  const names = (form.conversationIds || []).map((cid) => convById(cid)?.title || cid);
  const scope = names.length === 1 ? names[0] : '';
  if (skillId === 'group_summary') return scope ? `总结${scope}最近 7 天的关键讨论、结论和待办` : '帮我总结最近 7 天群里的关键讨论、结论和待办';
  if (skillId === 'personal_work') return '分析我最近 7 天的工作内容、重点产出和待办事项';
  if (skillId === 'event_progress') return '分析 YS-1108-01 在 11月8日 的处理进展';
  if (skillId === 'work_briefing') return '生成 11月30日 的工作简报';
  if (skillId === 'todo_extraction') return '提取我的待办事项，标出截止时间、状态与约束要求';
  return scope ? `在${scope}里，大家讨论的最重要的结论是什么？` : '临港丢包事件的根因查明了没有？现在谁在处理？';
}
