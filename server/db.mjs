import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BOT_USERNAME = 'ai';
export const BOT_USER_ID = 'BOT';
export const DEMO_PASSWORD = '123456';
export const SCHEMA_VERSION = 3;
export const SEED_VERSION = 'cloudops-dataset-v1';

export const BOT_GREETING =
  '你好，我是云网智能助手（小云）👋\n我可以基于你有权限查看的聊天消息完成：群聊信息总结、个人工作分析、事件进展分析、工作简报生成、待办事项提取和自由问答。\n\n试试对我说：「帮我分析 YS-1108-01 的处理进展」或「提取我最近的待办事项」。所有结论都会标注消息来源，并可查看我的决策与工具调用过程。';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const AVATAR_COLORS = ['#2563eb', '#0ea5e9', '#14b8a6', '#6366f1', '#8b5cf6', '#f59e0b', '#10b981', '#ef4444'];

const ROLE_TAGLINES = {
  管理人员: '统筹云网运营与跨团队协同',
  运维人员: '负责监控、故障处置与运行分析',
  一线员工: '负责现场执行、客户响应与项目交付',
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  department TEXT NOT NULL DEFAULT '',
  position TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '一线员工',
  leader_id TEXT,
  status INTEGER NOT NULL DEFAULT 1,
  avatar_color TEXT NOT NULL DEFAULT '#2563eb',
  tagline TEXT NOT NULL DEFAULT '',
  is_bot INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('direct', 'group')),
  conversation_type INTEGER NOT NULL DEFAULT 3,
  name TEXT,
  direct_key TEXT UNIQUE,
  owner_id TEXT REFERENCES users(id),
  is_bot INTEGER NOT NULL DEFAULT 0,
  status INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_role TEXT NOT NULL DEFAULT 'member',
  display_name TEXT,
  joined_at INTEGER NOT NULL,
  left_at INTEGER,
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_cm_user ON conversation_members(user_id, conversation_id);

CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id),
  content TEXT NOT NULL,
  at_user_ids TEXT,
  reply_to_message_id TEXT,
  client_id TEXT,
  run_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client
  ON messages(sender_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conv_seq ON messages(conversation_id, seq);
CREATE INDEX IF NOT EXISTS idx_messages_conv_time ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_sender_time ON messages(sender_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_reply ON messages(reply_to_message_id);

CREATE TABLE IF NOT EXISTS summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT,
  report_type TEXT NOT NULL DEFAULT 'group_summary',
  title TEXT NOT NULL,
  source_name TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES users(id),
  range_label TEXT NOT NULL,
  message_count INTEGER NOT NULL,
  period_start INTEGER,
  period_end INTEGER,
  engine TEXT NOT NULL,
  content_json TEXT NOT NULL,
  markdown TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]',
  trace_json TEXT,
  run_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_summaries_creator ON summaries(created_by, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_runs (
  run_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  conversation_id TEXT,
  parent_run_id TEXT,
  prompt TEXT NOT NULL,
  rewritten_query TEXT NOT NULL,
  skill TEXT NOT NULL,
  skill_label TEXT NOT NULL,
  engine TEXT NOT NULL,
  status TEXT NOT NULL,
  range_label TEXT NOT NULL,
  period_start INTEGER,
  period_end INTEGER,
  permission_json TEXT NOT NULL,
  trace_json TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]',
  evidence_ids_json TEXT NOT NULL DEFAULT '[]',
  result_markdown TEXT NOT NULL,
  result_json TEXT NOT NULL DEFAULT '{}',
  report_id INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_user ON agent_runs(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_shortcuts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  skill_hint TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

function loadSeedData() {
  const file = path.join(__dirname, 'seed-data.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  try {
    const expected = Buffer.from(hash, 'hex');
    const actual = crypto.scryptSync(password, salt, 64);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function colorFromString(value) {
  let sum = 0;
  for (const ch of String(value || '')) sum = (sum + ch.codePointAt(0)) % 9973;
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

function userDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.id,
    username: row.username,
    displayName: row.display_name,
    realName: row.display_name,
    department: row.department || '',
    position: row.position || '',
    role: row.role || '一线员工',
    leaderId: row.leader_id || null,
    status: Number(row.status ?? 1),
    statusLabel: Number(row.status ?? 1) === 1 ? '在岗' : '停用',
    avatarColor: row.avatar_color,
    tagline: row.tagline || '',
    isBot: Boolean(row.is_bot),
    isDemo: Boolean(row.is_demo),
  };
}

function parseAtUserIds(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const PROCESS_DRAFT_RE = /(?:过程稿|汇总稿|整理稿|初稿|草稿)[^\n]{0,20}\n【|【[^\n】]+】\s*\n(?:\d{1,2}月\d{1,2}日|备注|说明)/;

function isProcessDraftContent(content) {
  const s = String(content || '');
  if (!s.includes('\n')) return false;
  const lines = s.split('\n').filter(Boolean);
  if (lines.length < 3) return false;
  const bracketHead = lines.some((l) => /^【[^】]+】/.test(l.trim()));
  const datedLines = lines.filter((l) => /^\s*\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}/.test(l)).length;
  return (bracketHead && datedLines >= 2) || datedLines >= 3 || PROCESS_DRAFT_RE.test(s);
}

function messageDto(row) {
  if (!row) return null;
  const content = row.content || '';
  return {
    id: row.id,
    messageId: row.id,
    seq: Number(row.seq || 0),
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    content,
    atUserIds: Array.isArray(row.at_user_ids) ? row.at_user_ids : parseAtUserIds(row.at_user_ids),
    replyToMessageId: row.reply_to_message_id || null,
    clientId: row.client_id ?? null,
    runId: row.run_id || null,
    createdAt: row.created_at,
    sendTime: row.created_at,
    senderName: row.sender_name || row.display_name,
    senderNickname: row.sender_nickname || row.nickname || null,
    senderDepartment: row.sender_department || row.department || '',
    senderPosition: row.sender_position || row.position || '',
    senderRole: row.sender_role || row.role || '',
    senderIsBot: Boolean(row.sender_is_bot ?? row.is_bot),
    senderColor: row.sender_color || row.avatar_color || '#2563eb',
    isProcessDraft: isProcessDraftContent(content),
  };
}

const MESSAGE_SELECT = `
  SELECT m.*, u.display_name AS sender_name, u.department AS sender_department,
         u.position AS sender_position, u.role AS sender_role,
         u.is_bot AS sender_is_bot, u.avatar_color AS sender_color, cm_nick.display_name AS sender_nickname
  FROM messages m
  JOIN users u ON u.id = m.sender_id
  LEFT JOIN conversation_members cm_nick ON cm_nick.conversation_id = m.conversation_id AND cm_nick.user_id = m.sender_id
`;

function likeEscape(term) {
  return String(term).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function normalizeId(value) {
  return value == null ? null : String(value);
}

export function createStore(dbPath, options = {}) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    try {
      db.exec('PRAGMA journal_mode = WAL;');
    } catch {
      /* ignore */
    }
  }

  const currentVersion = db.prepare('PRAGMA user_version').get().user_version;
  if (currentVersion !== SCHEMA_VERSION) {
    db.exec('PRAGMA foreign_keys = OFF;');
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all();
    for (const t of tables) db.exec(`DROP TABLE IF EXISTS "${t.name}"`);
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  } else {
    db.exec(SCHEMA);
  }

  const tx = (fn) => {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw error;
    }
  };

  const httpError = (message, status = 400) => {
    const err = new Error(message);
    err.status = status;
    err.expose = true;
    return err;
  };

  /* ───────────────────────────── users ───────────────────────────── */

  function getUserRowById(id) {
    const uid = normalizeId(id);
    if (!uid) return null;
    return db.prepare('SELECT * FROM users WHERE id = ?').get(uid) || null;
  }

  function getUserById(id) {
    return userDto(getUserRowById(id));
  }

  function getUserRowByUsername(username) {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').toLowerCase()) || null;
  }

  function getUserByNicknameOrName(name) {
    const clean = String(name || '').trim().replace(/^@/, '');
    if (!clean) return null;
    return userDto(
      db
        .prepare(
          `SELECT * FROM users WHERE display_name = ? OR username = ?
           UNION
           SELECT u.* FROM users u JOIN conversation_members cm ON cm.user_id = u.id
           WHERE cm.display_name = ? LIMIT 1`,
        )
        .get(clean, clean.toLowerCase(), clean) || null,
    );
  }

  function listUsers({ includeBot = true } = {}) {
    const sql = includeBot
      ? 'SELECT * FROM users ORDER BY is_bot DESC, status DESC, id ASC'
      : 'SELECT * FROM users WHERE is_bot = 0 ORDER BY status DESC, id ASC';
    return db.prepare(sql).all().map(userDto);
  }

  function listDemoUsers({ includeInactive = true } = {}) {
    const sql = includeInactive
      ? 'SELECT * FROM users WHERE is_demo = 1 ORDER BY status DESC, id ASC'
      : 'SELECT * FROM users WHERE is_demo = 1 AND status = 1 ORDER BY id ASC';
    return db.prepare(sql).all().map(userDto);
  }

  function getBotUser() {
    return userDto(getUserRowByUsername(BOT_USERNAME));
  }

  function createUser({
    id = null,
    username,
    displayName,
    password,
    passwordHash = null,
    department = '',
    position = '',
    role = '一线员工',
    leaderId = null,
    status = 1,
    avatarColor,
    tagline = '',
    isBot = false,
    isDemo = false,
    createdAt = Date.now(),
  }) {
    const uid = id || (isBot ? BOT_USER_ID : `R${crypto.randomBytes(5).toString('hex')}`);
    const uname = String(username).trim().toLowerCase();
    const hash = passwordHash || (password ? hashPassword(password) : null);
    const color = avatarColor || colorFromString(uname);
    db.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, department, position, role, leader_id, status, avatar_color, tagline, is_bot, is_demo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      uid,
      uname,
      displayName,
      hash,
      department,
      position,
      role,
      leaderId || null,
      status ? 1 : 0,
      color,
      tagline || ROLE_TAGLINES[role] || '',
      isBot ? 1 : 0,
      isDemo ? 1 : 0,
      createdAt,
    );
    return getUserById(uid);
  }

  /* ──────────────────────────── sessions ─────────────────────────── */

  function createSession(userId, ttlMs = 30 * DAY) {
    const uid = normalizeId(userId);
    const row = getUserRowById(uid);
    if (!row || row.status !== 1) throw httpError('账号已停用，无法登录', 403);
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      token,
      uid,
      now,
      now + ttlMs,
    );
    return token;
  }

  function getSessionUser(token) {
    if (!token) return null;
    const row = db
      .prepare('SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?')
      .get(token);
    if (!row) return null;
    if (row.expires_at < Date.now() || Number(row.status) !== 1) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }
    return userDto(row);
  }

  function deleteSession(token) {
    if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  function getCredentialRow(username) {
    return getUserRowByUsername(username);
  }

  /* ────────────────────────── conversations ──────────────────────── */

  function directKeyFor(a, b) {
    return [String(a), String(b)].sort().join(':');
  }

  function getConversationRow(id) {
    const cid = normalizeId(id);
    if (!cid) return null;
    return db.prepare('SELECT * FROM conversations WHERE id = ?').get(cid) || null;
  }

  function getMemberRow(conversationId, userId) {
    return (
      db
        .prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
        .get(normalizeId(conversationId), normalizeId(userId)) || null
    );
  }

  function getMembership(conversationId, userId) {
    const r = getMemberRow(conversationId, userId);
    if (!r) return null;
    return {
      conversationId: r.conversation_id,
      userId: r.user_id,
      memberRole: r.member_role,
      nickname: r.display_name || null,
      joinedAt: r.joined_at,
      leftAt: r.left_at || null,
      active: !r.left_at,
      lastReadSeq: Number(r.last_read_seq || 0),
    };
  }

  function getMemberRows(conversationId) {
    return db
      .prepare(
        `SELECT cm.*, u.username, u.display_name AS real_name, u.department, u.position, u.role AS user_role,
                u.leader_id, u.status, u.avatar_color, u.tagline, u.is_bot
         FROM conversation_members cm
         JOIN users u ON u.id = cm.user_id
         WHERE cm.conversation_id = ?
         ORDER BY CASE WHEN cm.left_at IS NULL THEN 0 ELSE 1 END,
                  CASE cm.member_role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
                  u.is_bot DESC, cm.joined_at ASC, u.id ASC`,
      )
      .all(normalizeId(conversationId));
  }

  function memberRowToDto(r) {
    return {
      id: r.user_id,
      userId: r.user_id,
      username: r.username,
      displayName: r.real_name,
      realName: r.real_name,
      nickname: r.display_name || r.real_name,
      department: r.department || '',
      position: r.position || '',
      role: r.user_role || '一线员工',
      leaderId: r.leader_id || null,
      status: Number(r.status ?? 1),
      avatarColor: r.avatar_color,
      tagline: r.tagline || '',
      isBot: Boolean(r.is_bot),
      memberRole: r.member_role,
      joinedAt: r.joined_at,
      leftAt: r.left_at || null,
      active: !r.left_at,
    };
  }

  function isMember(conversationId, userId) {
    return Boolean(getMemberRow(conversationId, userId));
  }

  function isActiveMember(conversationId, userId) {
    const m = getMembership(conversationId, userId);
    return Boolean(m && m.active);
  }

  function getMemberIds(conversationId) {
    return db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND left_at IS NULL')
      .all(normalizeId(conversationId))
      .map((r) => r.user_id);
  }

  function getAllMemberIdsIncludingLeft(conversationId) {
    return db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(normalizeId(conversationId))
      .map((r) => r.user_id);
  }

  function listMembers(conversationId) {
    return getMemberRows(conversationId).map(memberRowToDto);
  }

  function lastVisibleMessageRow(conversationId, viewerId) {
    return (
      db
        .prepare(
          `${MESSAGE_SELECT}
           JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
           WHERE m.conversation_id = ? AND m.created_at >= cm.joined_at AND (cm.left_at IS NULL OR m.created_at <= cm.left_at)
           ORDER BY m.seq DESC LIMIT 1`,
        )
        .get(viewerId, conversationId) || null
    );
  }

  function getConversationDto(conversationId, viewerId) {
    const cid = normalizeId(conversationId);
    const vid = normalizeId(viewerId);
    const conv = getConversationRow(cid);
    if (!conv) return null;
    const memberRow = getMemberRow(cid, vid);
    if (!memberRow) return null;

    const memberRows = getMemberRows(cid);
    const members = memberRows.map(memberRowToDto);
    const activeMembers = members.filter((m) => m.active);
    const peerRow = conv.type === 'direct' ? memberRows.find((m) => m.user_id !== vid) : null;
    const peer = peerRow
      ? members.find((m) => m.id === peerRow.user_id) || null
      : null;
    const title =
      conv.type === 'group'
        ? conv.name || '群聊'
        : peer?.isBot
          ? '云网智能助手'
          : peer?.displayName || '会话';
    const last = lastVisibleMessageRow(cid, vid);
    const lastMessage = last
      ? {
          id: last.id,
          seq: last.seq,
          content: last.content,
          senderId: last.sender_id,
          senderName: last.sender_name,
          senderIsBot: Boolean(last.sender_is_bot),
          createdAt: last.created_at,
        }
      : null;
    const lastReadSeq = Number(memberRow.last_read_seq || 0);
    const unreadRow = db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM messages m
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
         WHERE m.conversation_id = ? AND m.created_at >= cm.joined_at
         AND (cm.left_at IS NULL OR m.created_at <= cm.left_at)
         AND m.seq > ? AND m.sender_id != ?`,
      )
      .get(vid, cid, lastReadSeq, vid);

    const isExMember = Boolean(memberRow.left_at);
    const peerInactive = Boolean(peer && !peer.isBot && peer.status !== 1);
    return {
      id: conv.id,
      type: conv.type,
      conversationType: conv.conversation_type,
      name: conv.name || null,
      title,
      isBot: Boolean(conv.is_bot || (conv.type === 'direct' && peer?.isBot)),
      peerId: peer?.id ?? null,
      peerStatus: peer?.status ?? null,
      peerInactive,
      ownerId: conv.owner_id || null,
      myMemberRole: memberRow.member_role,
      myNickname: memberRow.display_name || null,
      members,
      activeMembers,
      memberCount: activeMembers.length,
      totalMemberCount: members.length,
      exMembers: members.filter((m) => !m.active),
      joinedAt: memberRow.joined_at,
      leftAt: memberRow.left_at || null,
      isExMember,
      membershipActive: !isExMember,
      canPost: !isExMember && !peerInactive && conv.status === 1,
      lastMessage,
      unread: Number(unreadRow?.c || 0),
      lastActivityAt: lastMessage?.createdAt ?? conv.updated_at,
      createdAt: conv.created_at,
      updatedAt: conv.updated_at,
      status: conv.status,
    };
  }

  function listConversationsForUser(userId) {
    const uid = normalizeId(userId);
    const rows = db
      .prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?')
      .all(uid);
    return rows
      .map((r) => getConversationDto(r.conversation_id, uid))
      .filter(Boolean)
      .sort((a, b) => {
        if (a.isExMember !== b.isExMember) return a.isExMember ? 1 : -1;
        return b.lastActivityAt - a.lastActivityAt;
      });
  }

  function listAccessibleConversations(userId, { includeBot = false } = {}) {
    return listConversationsForUser(userId).filter((c) => includeBot || !c.isBot);
  }

  function getReferenceTime(userId) {
    const row = db
      .prepare(
        `SELECT MAX(m.created_at) AS maxTs
         FROM messages m
         JOIN users u ON u.id = m.sender_id
         JOIN conversations c ON c.id = m.conversation_id AND c.is_bot = 0
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
         WHERE u.is_bot = 0 AND m.created_at >= cm.joined_at AND (cm.left_at IS NULL OR m.created_at <= cm.left_at)`,
      )
      .get(normalizeId(userId));
    return row?.maxTs || Date.now();
  }

  function getPermissionScope(userId) {
    const user = getUserById(userId);
    const convs = listAccessibleConversations(userId, { includeBot: false });
    const groups = convs.filter((c) => c.type === 'group');
    const directs = convs.filter((c) => c.type === 'direct');
    const activeGroups = groups.filter((c) => c.membershipActive);
    const exGroups = groups.filter((c) => !c.membershipActive);
    const referenceTime = getReferenceTime(userId);
    return {
      userId: user.id,
      userName: user.displayName,
      role: user.role,
      department: user.department,
      position: user.position,
      groupCount: groups.length,
      activeGroupCount: activeGroups.length,
      exGroupCount: exGroups.length,
      directCount: directs.length,
      conversationIds: convs.map((c) => c.id),
      groupIds: groups.map((c) => c.id),
      directIds: directs.map((c) => c.id),
      accessibleConversations: convs.map((c) => ({
        id: c.id,
        title: c.title,
        type: c.type,
        membershipActive: c.membershipActive,
        joinedAt: c.joinedAt,
        leftAt: c.leftAt,
        myMemberRole: c.myMemberRole,
      })),
      referenceTime,
      rules: [
        '仅可检索本人加入过的群聊（含退群前在群期间的历史消息）与本人参与的单聊',
        '退群成员不可查看退群时间之后的消息，也不可继续在群内发言或添加成员',
        '单聊内容仅会话双方可见，直属领导或部门经理也不例外',
        '角色影响分析视角与推荐问题；管理人员可查看团队汇总，但不能越权读取他人单聊',
        '个人分析结果、报告与智能体运行轨迹仅发起人本人可见；账号停用后无法登录',
      ],
    };
  }

  function insertConversationMember(conversationId, userId, memberRole, displayName, joinedAt) {
    db.prepare(
      `INSERT INTO conversation_members (conversation_id, user_id, member_role, display_name, joined_at, left_at, last_read_seq)
       VALUES (?, ?, ?, ?, ?, NULL, 0)`,
    ).run(conversationId, userId, memberRole, displayName || null, joinedAt);
  }

  function ensureDirect(userId, peerId) {
    const a = normalizeId(userId);
    const b = normalizeId(peerId);
    if (!a || !b) throw httpError('请选择有效的聊天对象');
    const userA = getUserRowById(a);
    const userB = getUserRowById(b);
    if (!userA || !userB) throw httpError('用户不存在', 404);
    if (userA.status !== 1) throw httpError('当前账号已停用', 403);
    if (userB.status !== 1 && !userB.is_bot) throw httpError('对方账号已停用，无法发起会话', 403);
    const key = directKeyFor(a, b);
    const existing = db.prepare('SELECT * FROM conversations WHERE direct_key = ?').get(key);
    if (existing) return { id: existing.id, created: false };
    const now = Date.now();
    const id = `DC_${crypto.randomBytes(5).toString('hex')}`;
    tx(() => {
      db.prepare(
        `INSERT INTO conversations (id, type, conversation_type, name, direct_key, owner_id, is_bot, status, created_at, updated_at)
         VALUES (?, 'direct', 2, NULL, ?, NULL, ?, 1, ?, ?)`,
      ).run(id, key, userA.is_bot || userB.is_bot ? 1 : 0, now, now);
      insertConversationMember(id, a, 'member', null, now);
      insertConversationMember(id, b, 'member', null, now);
    });
    return { id, created: true };
  }

  function createGroup(ownerId, name, memberIds, { id = null, createdAt = Date.now() } = {}) {
    const owner = getUserRowById(ownerId);
    if (!owner) throw httpError('创建人不存在', 404);
    const ids = [...new Set([String(ownerId), ...(memberIds || []).map(String)])];
    for (const uid of ids) {
      const u = getUserRowById(uid);
      if (!u) throw httpError('所选成员中包含不存在的用户');
      if (u.status !== 1 && !u.is_bot) throw httpError(`成员「${u.display_name}」账号已停用，无法加入群聊`);
    }
    const cid = id || `CG_${crypto.randomBytes(5).toString('hex')}`;
    tx(() => {
      db.prepare(
        `INSERT INTO conversations (id, type, conversation_type, name, direct_key, owner_id, is_bot, status, created_at, updated_at)
         VALUES (?, 'group', 3, ?, NULL, ?, 0, 1, ?, ?)`,
      ).run(cid, name, String(ownerId), createdAt, createdAt);
      for (const uid of ids) insertConversationMember(cid, uid, uid === String(ownerId) ? 'owner' : 'member', null, createdAt);
    });
    return { id: cid, created: true };
  }

  function addMember(conversationId, userId, requesterId = null) {
    const cid = normalizeId(conversationId);
    const uid = normalizeId(userId);
    const conv = getConversationRow(cid);
    if (!conv || conv.type !== 'group') throw httpError('会话不存在或不是群聊', 404);
    if (requesterId != null) {
      const reqMember = getMembership(cid, requesterId);
      if (!reqMember || !reqMember.active || !['owner', 'admin'].includes(reqMember.memberRole)) {
        throw httpError('仅群主或群管理员可以添加成员', 403);
      }
    }
    const target = getUserRowById(uid);
    if (!target) throw httpError('用户不存在', 404);
    if (target.status !== 1 && !target.is_bot) throw httpError('该用户账号已停用，无法加入群聊', 400);
    const existing = getMemberRow(cid, uid);
    if (existing) return false;
    insertConversationMember(cid, uid, 'member', null, Date.now());
    return true;
  }

  function canPostToConversation(conversationId, userId) {
    const conv = getConversationRow(conversationId);
    const m = getMembership(conversationId, userId);
    if (!conv || !m) return { ok: false, status: 404, reason: '会话不存在或你没有访问权限' };
    if (!m.active) return { ok: false, status: 403, reason: '你已于退群后离开该会话，仅可查看在群期间的历史消息，无法发送消息' };
    if (conv.type === 'direct') {
      const peer = db
        .prepare('SELECT u.* FROM users u WHERE u.id != ? AND u.id IN (SELECT user_id FROM conversation_members WHERE conversation_id = ?) LIMIT 1')
        .get(String(userId), conversationId);
      if (peer && peer.status !== 1 && !peer.is_bot) {
        return { ok: false, status: 403, reason: '对方账号已停用，无法发送消息' };
      }
    }
    if (conv.status !== 1) return { ok: false, status: 403, reason: '会话已停用' };
    return { ok: true };
  }

  /* ──────────────────────────── messages ─────────────────────────── */

  const WINDOW_SQL = 'm.created_at >= cm.joined_at AND (cm.left_at IS NULL OR m.created_at <= cm.left_at)';

  function getMessageRowById(id) {
    return db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(normalizeId(id)) || null;
  }

  function getMessageDto(id, viewerId = null) {
    const row = getMessageRowById(id);
    if (!row) return null;
    if (viewerId != null) {
      return findVisibleMessageById(viewerId, row.id);
    }
    return messageDto(row);
  }

  function findVisibleMessageById(viewerId, messageId) {
    const row = db
      .prepare(
        `${MESSAGE_SELECT}
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
         WHERE m.id = ? AND ${WINDOW_SQL}`,
      )
      .get(normalizeId(viewerId), normalizeId(messageId));
    return row ? messageDto(row) : null;
  }

  function createMessage(conversationId, senderId, content, clientId = null, createdAt = Date.now(), extra = {}) {
    const cid = normalizeId(conversationId);
    const sid = normalizeId(senderId);
    const check = canPostToConversation(cid, sid);
    if (!check.ok && !extra.skipPermissionCheck) throw httpError(check.reason, check.status);
    if (clientId) {
      const existing = db
        .prepare(`${MESSAGE_SELECT} WHERE m.sender_id = ? AND m.client_id = ?`)
        .get(sid, clientId);
      if (existing) return { message: messageDto(existing), duplicate: true };
    }
    const msgId = extra.id || `UM${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const atIds = Array.isArray(extra.atUserIds)
      ? extra.atUserIds.map(String).join(',')
      : typeof extra.atUserIds === 'string'
        ? extra.atUserIds
        : null;
    const seq = tx(() => {
      const info = db
        .prepare(
          `INSERT INTO messages (id, conversation_id, sender_id, content, at_user_ids, reply_to_message_id, client_id, run_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          msgId,
          cid,
          sid,
          String(content),
          atIds || null,
          extra.replyToMessageId ? String(extra.replyToMessageId) : null,
          clientId,
          extra.runId || null,
          createdAt,
        );
      db.prepare('UPDATE conversations SET updated_at = MAX(updated_at, ?) WHERE id = ?').run(createdAt, cid);
      return Number(info.lastInsertRowid);
    });
    void seq;
    return { message: getMessageDto(msgId), duplicate: false };
  }

  function resolveSeq(conversationId, beforeValue) {
    if (beforeValue == null || beforeValue === '') return null;
    if (typeof beforeValue === 'number' && Number.isFinite(beforeValue)) return beforeValue;
    const s = String(beforeValue);
    if (/^\d+$/.test(s)) return Number(s);
    const row = db.prepare('SELECT seq FROM messages WHERE id = ? AND conversation_id = ?').get(s, conversationId);
    return row ? Number(row.seq) : null;
  }

  function listMessages(conversationId, { viewerId, before = null, around = null, limit = 50 } = {}) {
    const cid = normalizeId(conversationId);
    const vid = normalizeId(viewerId);
    const lim = Math.min(100, Math.max(1, Number(limit) || 50));
    if (!getMemberRow(cid, vid)) return { messages: [], hasMore: false, hasMoreNewer: false };

    if (around) {
      const focusRow = db
        .prepare(
          `SELECT m.seq FROM messages m
           JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
           WHERE m.conversation_id = ? AND m.id = ? AND ${WINDOW_SQL}`,
        )
        .get(vid, cid, String(around));
      if (!focusRow) return { messages: [], hasMore: false, hasMoreNewer: false, focusMissing: true };
      const focusSeq = Number(focusRow.seq);
      const beforeCount = Math.ceil(lim * 0.55);
      const afterCount = Math.max(10, lim - beforeCount);
      const older = db
        .prepare(
          `${MESSAGE_SELECT}
           JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
           WHERE m.conversation_id = ? AND m.seq <= ? AND ${WINDOW_SQL}
           ORDER BY m.seq DESC LIMIT ?`,
        )
        .all(vid, cid, focusSeq, beforeCount + 1);
      const newer = db
        .prepare(
          `${MESSAGE_SELECT}
           JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
           WHERE m.conversation_id = ? AND m.seq > ? AND ${WINDOW_SQL}
           ORDER BY m.seq ASC LIMIT ?`,
        )
        .all(vid, cid, focusSeq, afterCount + 1);
      const messages = [...older.reverse(), ...newer].map(messageDto);
      return {
        messages,
        hasMore: older.length > beforeCount,
        hasMoreNewer: newer.length > afterCount,
        focusId: String(around),
        focusSeq,
      };
    }

    const beforeSeq = resolveSeq(cid, before);
    const rows = beforeSeq
      ? db
          .prepare(
            `${MESSAGE_SELECT}
             JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
             WHERE m.conversation_id = ? AND m.seq < ? AND ${WINDOW_SQL}
             ORDER BY m.seq DESC LIMIT ?`,
          )
          .all(vid, cid, beforeSeq, lim + 1)
      : db
          .prepare(
            `${MESSAGE_SELECT}
             JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
             WHERE m.conversation_id = ? AND ${WINDOW_SQL}
             ORDER BY m.seq DESC LIMIT ?`,
          )
          .all(vid, cid, lim + 1);
    const hasMore = rows.length > lim;
    const page = rows.slice(0, lim).reverse();
    return { messages: page.map(messageDto), hasMore, hasMoreNewer: Boolean(beforeSeq) };
  }

  function getRecentMessages(conversationId, limit = 24, viewerId = null) {
    const cid = normalizeId(conversationId);
    const vid = viewerId != null ? normalizeId(viewerId) : null;
    if (vid) {
      if (!getMemberRow(cid, vid)) return [];
      const rows = db
        .prepare(
          `${MESSAGE_SELECT}
           JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
           WHERE m.conversation_id = ? AND ${WINDOW_SQL}
           ORDER BY m.seq DESC LIMIT ?`,
        )
        .all(vid, cid, limit);
      return rows.reverse().map(messageDto);
    }
    const rows = db
      .prepare(`${MESSAGE_SELECT} WHERE m.conversation_id = ? ORDER BY m.seq DESC LIMIT ?`)
      .all(cid, limit);
    return rows.reverse().map(messageDto);
  }

  function markRead(conversationId, userId, messageId = null) {
    const cid = normalizeId(conversationId);
    const vid = normalizeId(userId);
    const member = getMemberRow(cid, vid);
    if (!member) return 0;
    const maxRow = db
      .prepare(
        `SELECT MAX(m.seq) AS maxSeq FROM messages m
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
         WHERE m.conversation_id = ? AND ${WINDOW_SQL}`,
      )
      .get(vid, cid);
    let target = Number(maxRow?.maxSeq || 0);
    if (messageId != null && messageId !== '') {
      if (/^\d+$/.test(String(messageId))) target = Math.min(target, Number(messageId));
      else {
        const r = db.prepare('SELECT seq FROM messages WHERE id = ? AND conversation_id = ?').get(String(messageId), cid);
        if (r) target = Math.min(target, Number(r.seq));
      }
    }
    db.prepare(
      `UPDATE conversation_members SET last_read_seq = MAX(last_read_seq, ?) WHERE conversation_id = ? AND user_id = ?`,
    ).run(target, cid, vid);
    return target;
  }

  function getMessagesForSummary(conversationId, scope = '50', now = null, viewerId = null) {
    const cid = normalizeId(conversationId);
    const vid = viewerId != null ? normalizeId(viewerId) : null;
    const ref = now || (vid ? getReferenceTime(vid) : Date.now());
    const params = vid ? [vid, cid] : [cid];
    const where = vid
      ? `m.conversation_id = ? AND ${WINDOW_SQL}`
      : 'm.conversation_id = ?';
    const joinCm = vid ? 'JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?' : '';
    const args = vid ? [vid, cid] : [cid];
    void params;
    if (scope === 'all') {
      return db
        .prepare(`${MESSAGE_SELECT} ${joinCm} WHERE ${where} ORDER BY m.seq ASC`)
        .all(...args)
        .map(messageDto);
    }
    if (scope === '7d') {
      return db
        .prepare(`${MESSAGE_SELECT} ${joinCm} WHERE ${where} AND m.created_at >= ? ORDER BY m.seq ASC`)
        .all(...args, ref - 7 * DAY)
        .map(messageDto);
    }
    return db
      .prepare(`${MESSAGE_SELECT} ${joinCm} WHERE ${where} ORDER BY m.seq DESC LIMIT 50`)
      .all(...args)
      .reverse()
      .map(messageDto);
  }

  /**
   * 统一的权限受控检索入口（供 Tool 与搜索 API 使用）。
   * 强制使用服务端会话确认的 userId，并叠加会话成员关系与入退群时间窗。
   */
  function searchMessagesForUser(userId, opts = {}) {
    const vid = normalizeId(userId);
    const accessible = db
      .prepare(
        `SELECT c.id, c.type, c.name, cm.joined_at, cm.left_at
         FROM conversations c
         JOIN conversation_members cm ON cm.conversation_id = c.id
         WHERE cm.user_id = ? AND c.is_bot = 0 AND c.status = 1`,
      )
      .all(vid);
    const allowedMap = new Map(accessible.map((r) => [r.id, r]));
    const allAllowedIds = accessible.map((r) => r.id);

    const requestedRaw = Array.isArray(opts.conversationIds) && opts.conversationIds.length
      ? [...new Set(opts.conversationIds.map(String))]
      : allAllowedIds;
    const queriedConversationIds = requestedRaw.filter((id) => allowedMap.has(id));
    const deniedConversationIds = Array.isArray(opts.conversationIds)
      ? requestedRaw.filter((id) => !allowedMap.has(id))
      : [];

    const startTime = opts.startTime != null && opts.startTime !== '' ? Number(opts.startTime) : null;
    const endTime = opts.endTime != null && opts.endTime !== '' ? Number(opts.endTime) : null;
    const effectiveEndTime = endTime != null && Number.isFinite(endTime) ? endTime : getReferenceTime(vid);

    const result = {
      messages: [],
      totalMatched: 0,
      returnedCount: 0,
      truncated: false,
      queriedConversationIds,
      deniedConversationIds,
      deniedConversationCount: deniedConversationIds.length,
      membershipFilteredCount: 0,
      perConversation: [],
      effectiveRange: { startTime, endTime: endTime ?? effectiveEndTime },
    };
    if (!queriedConversationIds.length) return result;

    const conds = ['m.created_at >= cm.joined_at', '(cm.left_at IS NULL OR m.created_at <= cm.left_at)'];
    const params = [vid];
    if (!opts.includeBotMessages) conds.push('u.is_bot = 0');
    const placeholders = queriedConversationIds.map(() => '?').join(',');
    conds.push(`m.conversation_id IN (${placeholders})`);
    params.push(...queriedConversationIds);
    if (startTime != null && Number.isFinite(startTime)) {
      conds.push('m.created_at >= ?');
      params.push(startTime);
    }
    conds.push('m.created_at <= ?');
    params.push(effectiveEndTime);
    if (opts.senderId) {
      conds.push('m.sender_id = ?');
      params.push(String(opts.senderId));
    }
    if (opts.mentionedUserId) {
      const target = getUserRowById(opts.mentionedUserId);
      const mentionNames = new Set();
      if (target) {
        mentionNames.add(target.display_name);
        for (const r of db.prepare('SELECT DISTINCT display_name FROM conversation_members WHERE user_id = ? AND display_name IS NOT NULL').all(target.id)) {
          if (r.display_name) mentionNames.add(r.display_name);
        }
      }
      const mentionConds = [`(',' || IFNULL(m.at_user_ids, '') || ',') LIKE ?`];
      const mentionParams = [`%,${String(opts.mentionedUserId)},%`];
      for (const n of mentionNames) {
        mentionConds.push(`m.content LIKE ? ESCAPE '\\'`);
        mentionParams.push(`%@${likeEscape(n)}%`);
      }
      conds.push(`(${mentionConds.join(' OR ')})`);
      params.push(...mentionParams);
    }
    const keywords = Array.isArray(opts.keywords)
      ? opts.keywords.map((k) => String(k).trim()).filter(Boolean)
      : opts.keyword
        ? [String(opts.keyword).trim()]
        : [];
    if (keywords.length) {
      const mode = opts.keywordMode === 'all' ? 'AND' : 'OR';
      const kwConds = keywords.map(() => `m.content LIKE ? ESCAPE '\\'`);
      conds.push(`(${kwConds.join(` ${mode} `)})`);
      for (const k of keywords) params.push(`%${likeEscape(k)}%`);
    }
    if (Array.isArray(opts.excludeKeywords) && opts.excludeKeywords.length) {
      for (const k of opts.excludeKeywords) {
        if (!String(k).trim()) continue;
        conds.push(`m.content NOT LIKE ? ESCAPE '\\'`);
        params.push(`%${likeEscape(String(k).trim())}%`);
      }
    }
    if (opts.excludeSenderId) {
      conds.push('m.sender_id != ?');
      params.push(String(opts.excludeSenderId));
    }
    const whereSql = conds.join(' AND ');
    const fromSql = `${MESSAGE_SELECT} JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ? WHERE ${whereSql}`;

    const totalRow = db
      .prepare(
        `SELECT COUNT(*) AS c FROM messages m
         JOIN users u ON u.id = m.sender_id
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
         WHERE ${whereSql}`,
      )
      .get(...params);
    const totalMatched = Number(totalRow?.c || 0);

    const lim = Math.min(2000, Math.max(1, Number(opts.limit) || 400));
    const order = opts.order === 'desc' ? 'DESC' : 'ASC';
    const rows = db.prepare(`${fromSql} ORDER BY m.seq ${order} LIMIT ?`).all(...params, lim + 1);
    const page = rows.slice(0, lim).map(messageDto);
    result.messages = page;
    result.returnedCount = page.length;
    result.totalMatched = totalMatched;
    result.truncated = rows.length > lim || totalMatched > page.length;

    const countsMap = new Map();
    for (const m of page) {
      countsMap.set(m.conversationId, (countsMap.get(m.conversationId) || 0) + 1);
    }
    result.perConversation = queriedConversationIds
      .map((id) => ({ id, title: getConversationRow(id)?.name || id, returned: countsMap.get(id) || 0 }))
      .filter((x) => x.returned > 0 || opts.conversationIds);

    // 计算因入群/退群时间窗被过滤的消息数（证明权限边界生效）
    if (startTime != null || endTime != null) {
      const s = startTime != null && Number.isFinite(startTime) ? startTime : 0;
      const e = effectiveEndTime;
      let outsideTotal = 0;
      const stmtTotal = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ? AND created_at >= ? AND created_at <= ?');
      const stmtInside = db.prepare(
        `SELECT COUNT(*) AS c FROM messages m
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
         WHERE m.conversation_id = ? AND m.created_at >= ? AND m.created_at <= ? AND ${WINDOW_SQL}`,
      );
      for (const cid of queriedConversationIds) {
        const t = Number(stmtTotal.get(cid, s, e)?.c || 0);
        const inside = Number(stmtInside.get(vid, cid, s, e)?.c || 0);
        if (t > inside) outsideTotal += t - inside;
      }
      result.membershipFilteredCount = outsideTotal;
    }
    return result;
  }

  function getMessagesByIdsForUser(userId, ids) {
    const vid = normalizeId(userId);
    const list = [...new Set((ids || []).map(String).filter(Boolean))];
    if (!list.length) return [];
    const found = [];
    for (let i = 0; i < list.length; i += 400) {
      const chunk = list.slice(i, i + 400);
      const ph = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(
          `${MESSAGE_SELECT}
           JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
           WHERE ${WINDOW_SQL} AND m.id IN (${ph}) ORDER BY m.seq ASC`,
        )
        .all(vid, ...chunk)
        .map(messageDto);
      found.push(...rows);
    }
    const map = new Map(found.map((m) => [m.id, m]));
    return list.map((id) => map.get(id)).filter(Boolean);
  }

  function getMessageContextForUser(userId, messageId, { before = 5, after = 5 } = {}) {
    const vid = normalizeId(userId);
    const target = findVisibleMessageById(vid, messageId);
    if (!target) return null;
    const cid = target.conversationId;
    const chain = [];
    let cursor = target;
    for (let depth = 0; depth < 4 && cursor?.replyToMessageId; depth += 1) {
      const parent = findVisibleMessageById(vid, cursor.replyToMessageId);
      if (!parent) break;
      chain.unshift(parent);
      cursor = parent;
    }
    const replies = db
      .prepare(
        `${MESSAGE_SELECT}
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
         WHERE m.conversation_id = ? AND m.reply_to_message_id = ? AND ${WINDOW_SQL}
         ORDER BY m.seq ASC LIMIT 50`,
      )
      .all(vid, cid, target.id)
      .map(messageDto);
    const beforeRows = db
      .prepare(
        `${MESSAGE_SELECT}
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
         WHERE m.conversation_id = ? AND m.seq < ? AND ${WINDOW_SQL}
         ORDER BY m.seq DESC LIMIT ?`,
      )
      .all(vid, cid, target.seq, Math.min(30, Number(before) || 5))
      .reverse()
      .map(messageDto);
    const afterRows = db
      .prepare(
        `${MESSAGE_SELECT}
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
         WHERE m.conversation_id = ? AND m.seq > ? AND ${WINDOW_SQL}
         ORDER BY m.seq ASC LIMIT ?`,
      )
      .all(vid, cid, target.seq, Math.min(30, Number(after) || 5))
      .map(messageDto);
    const conv = getConversationDto(cid, vid);
    const mentionedUsers = target.atUserIds.map((uid) => getUserById(uid)).filter(Boolean);
    return {
      message: target,
      conversation: conv ? { id: conv.id, title: conv.title, type: conv.type, leftAt: conv.leftAt, membershipActive: conv.membershipActive } : null,
      replyChain: chain,
      replies,
      nearbyBefore: beforeRows,
      nearbyAfter: afterRows,
      mentionedUsers,
    };
  }

  function findOriginalMessageNear(userId, conversationId, senderId, timestampMs, toleranceMs = 90 * 1000, hintText = '') {
    const rows = db
      .prepare(
        `${MESSAGE_SELECT}
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
         WHERE m.conversation_id = ? AND m.sender_id = ? AND m.created_at >= ? AND m.created_at <= ? AND ${WINDOW_SQL}
         ORDER BY m.seq ASC`,
      )
      .all(normalizeId(userId), String(conversationId), String(senderId), timestampMs - toleranceMs, timestampMs + toleranceMs)
      .map(messageDto)
      .filter((m) => !m.isProcessDraft);
    if (!rows.length) return null;
    const hint = String(hintText || '').replace(/\s+/g, '').slice(0, 24);
    let best = null;
    let bestScore = -Infinity;
    for (const m of rows) {
      const diffSec = Math.abs(m.createdAt - timestampMs) / 1000;
      let score = 100 - diffSec;
      if (hint && m.content.replace(/\s+/g, '').includes(hint.slice(0, 12))) score += 200;
      if (score > bestScore) {
        bestScore = score;
        best = m;
      }
    }
    return best;
  }

  /* ──────────────────────────── summaries ────────────────────────── */

  function summaryRowToDto(row) {
    if (!row) return null;
    const parse = (s, fallback) => {
      try {
        return JSON.parse(s);
      } catch {
        return fallback;
      }
    };
    return {
      id: row.id,
      conversationId: row.conversation_id || null,
      reportType: row.report_type || 'group_summary',
      createdBy: row.created_by,
      title: row.title,
      sourceName: row.source_name || (row.conversation_id ? getConversationRow(row.conversation_id)?.name : '') || '综合分析',
      rangeLabel: row.range_label,
      messageCount: row.message_count,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      engine: row.engine,
      content: parse(row.content_json, {}),
      markdown: row.markdown,
      citations: parse(row.citations_json, []),
      trace: row.trace_json ? parse(row.trace_json, null) : null,
      runId: row.run_id || null,
      createdAt: row.created_at,
    };
  }

  function createSummary({
    conversationId = null,
    reportType = 'group_summary',
    createdBy,
    title,
    sourceName = '',
    rangeLabel,
    messageCount,
    periodStart = null,
    periodEnd = null,
    engine,
    content,
    markdown,
    citations = [],
    trace = null,
    runId = null,
    createdAt = Date.now(),
  }) {
    const info = db
      .prepare(
        `INSERT INTO summaries
          (conversation_id, report_type, title, source_name, created_by, range_label, message_count, period_start, period_end, engine, content_json, markdown, citations_json, trace_json, run_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        conversationId ? String(conversationId) : null,
        reportType,
        title,
        sourceName || (conversationId ? getConversationRow(conversationId)?.name || '' : ''),
        String(createdBy),
        rangeLabel,
        messageCount,
        periodStart,
        periodEnd,
        engine,
        JSON.stringify(content || {}),
        markdown || '',
        JSON.stringify(citations || []),
        trace ? JSON.stringify(trace) : null,
        runId,
        createdAt,
      );
    return getSummaryDto(Number(info.lastInsertRowid), createdBy);
  }

  function getSummaryDto(id, viewerId) {
    const row = db
      .prepare('SELECT * FROM summaries WHERE id = ? AND created_by = ?')
      .get(Number(id), String(viewerId));
    return summaryRowToDto(row);
  }

  function listSummariesForUser(userId, { reportType = null, limit = 200 } = {}) {
    const rows = reportType
      ? db.prepare('SELECT * FROM summaries WHERE created_by = ? AND report_type = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(String(userId), reportType, limit)
      : db.prepare('SELECT * FROM summaries WHERE created_by = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(String(userId), limit);
    return rows.map(summaryRowToDto);
  }

  function deleteSummary(id, userId) {
    const info = db.prepare('DELETE FROM summaries WHERE id = ? AND created_by = ?').run(Number(id), String(userId));
    return info.changes > 0;
  }

  /* ──────────────────────────── agent runs ───────────────────────── */

  function agentRunRowToDto(row, { includeFull = true } = {}) {
    if (!row) return null;
    const parse = (s, fallback) => {
      try {
        return JSON.parse(s);
      } catch {
        return fallback;
      }
    };
    const base = {
      runId: row.run_id,
      userId: row.user_id,
      conversationId: row.conversation_id || null,
      parentRunId: row.parent_run_id || null,
      prompt: row.prompt,
      rewrittenQuery: row.rewritten_query,
      skill: row.skill,
      skillLabel: row.skill_label,
      engine: row.engine,
      status: row.status,
      range: {
        label: row.range_label,
        startTime: row.period_start,
        endTime: row.period_end,
      },
      permission: parse(row.permission_json, {}),
      durationMs: row.duration_ms,
      reportId: row.report_id || null,
      createdAt: row.created_at,
    };
    if (!includeFull) {
      return {
        ...base,
        overview: parse(row.result_json, {})?.overview || '',
        citationCount: (parse(row.citations_json, []) || []).length,
      };
    }
    return {
      ...base,
      trace: parse(row.trace_json, []),
      citations: parse(row.citations_json, []),
      evidenceIds: parse(row.evidence_ids_json, []),
      markdown: row.result_markdown,
      structured: parse(row.result_json, {}),
    };
  }

  function saveAgentRun(data) {
    db.prepare(
      `INSERT INTO agent_runs
        (run_id, user_id, conversation_id, parent_run_id, prompt, rewritten_query, skill, skill_label, engine, status, range_label, period_start, period_end, permission_json, trace_json, citations_json, evidence_ids_json, result_markdown, result_json, report_id, duration_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      data.runId,
      String(data.userId),
      data.conversationId ? String(data.conversationId) : null,
      data.parentRunId || null,
      data.prompt,
      data.rewrittenQuery || data.prompt,
      data.skill,
      data.skillLabel || data.skill,
      data.engine || 'local',
      data.status || 'success',
      data.range?.label || '全部',
      data.range?.startTime ?? null,
      data.range?.endTime ?? null,
      JSON.stringify(data.permission || {}),
      JSON.stringify(data.trace || []),
      JSON.stringify(data.citations || []),
      JSON.stringify(data.evidenceIds || []),
      data.markdown || '',
      JSON.stringify(data.structured || {}),
      data.reportId ?? null,
      Number(data.durationMs || 0),
      data.createdAt || Date.now(),
    );
  }

  function linkAgentRunReport(runId, reportId) {
    db.prepare('UPDATE agent_runs SET report_id = ? WHERE run_id = ?').run(reportId, runId);
  }

  function getAgentRun(runId, userId) {
    const row = db.prepare('SELECT * FROM agent_runs WHERE run_id = ? AND user_id = ?').get(String(runId), String(userId));
    return agentRunRowToDto(row, { includeFull: true });
  }

  function listAgentRuns(userId, { skill = null, limit = 30 } = {}) {
    const lim = Math.min(100, Math.max(1, Number(limit) || 30));
    const rows = skill
      ? db.prepare('SELECT * FROM agent_runs WHERE user_id = ? AND skill = ? ORDER BY created_at DESC LIMIT ?').all(String(userId), String(skill), lim)
      : db.prepare('SELECT * FROM agent_runs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(String(userId), lim);
    return rows.map((r) => agentRunRowToDto(r, { includeFull: false }));
  }

  function getLastAgentRun(userId, { conversationId = undefined } = {}) {
    const row = conversationId
      ? db.prepare('SELECT * FROM agent_runs WHERE user_id = ? AND conversation_id = ? ORDER BY created_at DESC LIMIT 1').get(String(userId), String(conversationId))
      : db.prepare('SELECT * FROM agent_runs WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(String(userId));
    return agentRunRowToDto(row, { includeFull: true });
  }

  function getAgentStats(userId, role = null) {
    const uid = String(userId);
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success,
                SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS failed,
                COALESCE(AVG(duration_ms), 0) AS avgDuration
         FROM agent_runs WHERE user_id = ?`,
      )
      .get(uid);
    const bySkill = db
      .prepare(
        `SELECT skill, skill_label AS skillLabel, COUNT(*) AS count FROM agent_runs WHERE user_id = ? GROUP BY skill ORDER BY count DESC`,
      )
      .all(uid);
    const result = {
      totalCalls: Number(totals?.total || 0),
      successCalls: Number(totals?.success || 0),
      failedCalls: Number(totals?.failed || 0),
      successRate: totals?.total ? Math.round((Number(totals.success) / Number(totals.total)) * 1000) / 10 : 100,
      avgDurationMs: Math.round(Number(totals?.avgDuration || 0)),
      bySkill,
    };
    if (role === '管理人员') {
      const platform = db
        .prepare(
          `SELECT COUNT(*) AS totalCalls,
                  COUNT(DISTINCT user_id) AS activeUsers,
                  SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS failedCalls
           FROM agent_runs`,
        )
        .get();
      result.platformAggregate = {
        totalCalls: Number(platform?.totalCalls || 0),
        activeUsers: Number(platform?.activeUsers || 0),
        failedCalls: Number(platform?.failedCalls || 0),
        note: '仅统计调用次数、活跃用户数和失败次数，不包含任何他人的消息内容与提问内容。',
      };
    }
    return result;
  }

  /* ──────────────────────────── shortcuts ────────────────────────── */

  const DEFAULT_SHORTCUTS = [
    { name: '群聊重点总结', prompt: '帮我总结这个群最近 7 天的关键讨论、结论和待办事项', skillHint: 'group_summary' },
    { name: '我的待办清单', prompt: '提取与我相关的待办事项，按截止时间排序并标明负责人', skillHint: 'todo_extraction' },
    { name: '个人工作复盘', prompt: '分析我最近 7 天的工作内容、重点产出和协同事项', skillHint: 'personal_work' },
    { name: '重大事件进展', prompt: '梳理重点故障或事件的时间线、根因、当前状态和未闭环风险', skillHint: 'event_progress' },
    { name: '今日工作简报', prompt: '生成一份今天的工作简报，包含关键进展、待办与风险提示', skillHint: 'work_briefing' },
  ];

  function seedShortcutsForUser(userId) {
    const now = Date.now();
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO user_shortcuts (user_id, name, prompt, skill_hint, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    DEFAULT_SHORTCUTS.forEach((s, i) => stmt.run(String(userId), s.name, s.prompt, s.skillHint, i, now, now));
  }

  function listShortcuts(userId) {
    return db
      .prepare('SELECT * FROM user_shortcuts WHERE user_id = ? ORDER BY sort_order ASC, id ASC')
      .all(String(userId))
      .map((r) => ({
        id: r.id,
        name: r.name,
        prompt: r.prompt,
        skillHint: r.skill_hint || '',
        sortOrder: r.sort_order,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
  }

  function createShortcut(userId, { name, prompt, skillHint = '' }) {
    const cleanName = String(name || '').trim();
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanName || cleanName.length > 20) throw httpError('指令名称需为 1–20 个字符');
    if (!cleanPrompt || cleanPrompt.length > 500) throw httpError('指令正文需为 1–500 个字符');
    const dup = db.prepare('SELECT id FROM user_shortcuts WHERE user_id = ? AND name = ?').get(String(userId), cleanName);
    if (dup) throw httpError('指令名称已存在，请换一个名称（重名指令不可保存）', 409);
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM user_shortcuts WHERE user_id = ?').get(String(userId))?.m || 0;
    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO user_shortcuts (user_id, name, prompt, skill_hint, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(String(userId), cleanName, cleanPrompt, String(skillHint || ''), Number(maxOrder) + 1, now, now);
    return listShortcuts(userId).find((s) => s.id === Number(info.lastInsertRowid));
  }

  function updateShortcut(userId, id, { name, prompt, skillHint = '' }) {
    const existing = db.prepare('SELECT * FROM user_shortcuts WHERE id = ? AND user_id = ?').get(Number(id), String(userId));
    if (!existing) return null;
    const cleanName = name != null ? String(name).trim() : existing.name;
    const cleanPrompt = prompt != null ? String(prompt).trim() : existing.prompt;
    if (!cleanName || cleanName.length > 20) throw httpError('指令名称需为 1–20 个字符');
    if (!cleanPrompt || cleanPrompt.length > 500) throw httpError('指令正文需为 1–500 个字符');
    const dup = db.prepare('SELECT id FROM user_shortcuts WHERE user_id = ? AND name = ? AND id != ?').get(String(userId), cleanName, Number(id));
    if (dup) throw httpError('指令名称已存在，请换一个名称（重名指令不可保存）', 409);
    db.prepare('UPDATE user_shortcuts SET name = ?, prompt = ?, skill_hint = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(
      cleanName,
      cleanPrompt,
      skillHint !== undefined ? String(skillHint || '') : existing.skill_hint,
      Date.now(),
      Number(id),
      String(userId),
    );
    return listShortcuts(userId).find((s) => s.id === Number(id));
  }

  function deleteShortcut(userId, id) {
    return db.prepare('DELETE FROM user_shortcuts WHERE id = ? AND user_id = ?').run(Number(id), String(userId)).changes > 0;
  }

  /* ────────────────────────────── bot ────────────────────────────── */

  let cachedSeedRefTime = null;
  function seedReferenceTime() {
    if (!cachedSeedRefTime) {
      try { cachedSeedRefTime = loadSeedData().meta?.referenceTime || 0; } catch { cachedSeedRefTime = 0; }
    }
    return cachedSeedRefTime;
  }

  function ensureBotConversation(userId) {
    const bot = getBotUser();
    if (!bot) throw new Error('Bot user is missing');
    const { id } = ensureDirect(userId, bot.id);
    const row = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?').get(id);
    if (!row.c) {
      createMessage(id, bot.id, BOT_GREETING, null, getReferenceTime(userId) || seedReferenceTime() || Date.now(), { skipPermissionCheck: true });
    }
    return getConversationDto(id, userId);
  }

  /* ────────────────────────────── seed ───────────────────────────── */

  function seedIfEmpty() {
    const meta = db.prepare("SELECT value FROM app_meta WHERE key = 'seed_version'").get();
    if (meta?.value === SEED_VERSION) {
      for (const u of db.prepare('SELECT id FROM users WHERE is_bot = 0 AND status = 1').all()) seedShortcutsForUser(u.id);
      return;
    }

    const seed = loadSeedData();
    const sharedHash = hashPassword(DEMO_PASSWORD);
    const botCreatedAt = seed.conversations[0]?.createdAt || Date.now();

    tx(() => {
      createUser({
        id: BOT_USER_ID,
        username: BOT_USERNAME,
        displayName: '云网智能助手',
        passwordHash: sharedHash,
        department: '智能支撑',
        position: '企业智能助手',
        role: '运维人员',
        avatarColor: '#2563eb',
        tagline: '基于权限的消息分析 · 可追溯决策过程',
        isBot: true,
        isDemo: false,
        createdAt: botCreatedAt,
      });

      for (const u of seed.users) {
        createUser({
          id: u.id,
          username: u.username,
          displayName: u.realName,
          passwordHash: sharedHash,
          department: u.department,
          position: u.position,
          role: u.role,
          leaderId: u.leaderId || null,
          status: u.status,
          avatarColor: colorFromString(u.username),
          tagline: `${u.department} · ${u.position}`,
          isBot: false,
          isDemo: true,
          createdAt: botCreatedAt,
        });
      }

      const insertConv = db.prepare(
        `INSERT INTO conversations (id, type, conversation_type, name, direct_key, owner_id, is_bot, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, 0, ?, ?, ?)`,
      );
      for (const c of seed.conversations) {
        insertConv.run(c.id, c.type, c.conversationType, c.name || null, c.creatorId || null, c.status, c.createdAt, c.createdAt);
      }

      const insertMember = db.prepare(
        `INSERT INTO conversation_members (conversation_id, user_id, member_role, display_name, joined_at, left_at, last_read_seq)
         VALUES (?, ?, ?, ?, ?, ?, 0)`,
      );
      for (const m of seed.members) {
        insertMember.run(m.conversationId, m.userId, m.memberRole || 'member', m.displayName || null, m.joinedAt, m.leftAt ?? null);
      }

      const insertMsg = db.prepare(
        `INSERT INTO messages (id, conversation_id, sender_id, content, at_user_ids, reply_to_message_id, client_id, run_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      );
      for (const m of seed.messages) {
        insertMsg.run(
          m.id,
          m.conversationId,
          m.senderId,
          m.content,
          Array.isArray(m.atUserIds) && m.atUserIds.length ? m.atUserIds.join(',') : null,
          m.replyToMessageId || null,
          m.createdAt,
        );
      }

      // 预置群主/管理员等群成员已读位置为入群时间窗内最后一条消息，避免初次登录几千条未读干扰演示
      db.prepare(
        `UPDATE conversation_members SET last_read_seq = COALESCE((
           SELECT MAX(m.seq) FROM messages m
           WHERE m.conversation_id = conversation_members.conversation_id
             AND m.created_at >= conversation_members.joined_at
             AND (conversation_members.left_at IS NULL OR m.created_at <= conversation_members.left_at)
         ), 0)`,
      ).run();

      // 给每位在岗用户创建专属 AI 助手会话并放入欢迎语
      const activeUsers = db.prepare('SELECT id, display_name FROM users WHERE is_bot = 0 AND status = 1 ORDER BY id').all();
      for (const u of activeUsers) {
        const key = directKeyFor(u.id, BOT_USER_ID);
        const botConvId = `BC_${u.id}`;
        db.prepare(
          `INSERT INTO conversations (id, type, conversation_type, name, direct_key, owner_id, is_bot, status, created_at, updated_at)
           VALUES (?, 'direct', 2, NULL, ?, NULL, 1, 1, ?, ?)`,
        ).run(botConvId, key, botCreatedAt, botCreatedAt);
        insertMember.run(botConvId, u.id, 'member', null, botCreatedAt, null);
        insertMember.run(botConvId, BOT_USER_ID, 'member', null, botCreatedAt, null);
        const msgId = `BOTHELLO_${u.id}`;
        insertMsg.run(msgId, botConvId, BOT_USER_ID, BOT_GREETING, null, null, seed.meta?.referenceTime || botCreatedAt);
        db.prepare('UPDATE conversation_members SET last_read_seq = (SELECT MAX(seq) FROM messages WHERE conversation_id = ?) WHERE conversation_id = ? AND user_id = ?').run(botConvId, botConvId, u.id);
      }

      for (const u of seed.users) seedShortcutsForUser(u.id);
      db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seed_version', ?)").run(SEED_VERSION);
    });

    void MINUTE;
  }

  seedIfEmpty();
  void options;

  return {
    db,
    seedInfo: loadSeedMeta(),
    hashPassword,
    verifyPassword,
    getUserById,
    getUserRowById,
    getUserRowByUsername,
    getUserByNicknameOrName,
    getCredentialRow,
    listUsers,
    listDemoUsers,
    getBotUser,
    createUser,
    createSession,
    getSessionUser,
    deleteSession,
    ensureDirect,
    createGroup,
    addMember,
    canPostToConversation,
    getMembership,
    getConversationDto,
    getConversationRow,
    listConversationsForUser,
    listAccessibleConversations,
    getPermissionScope,
    getReferenceTime,
    listMembers,
    getMemberIds,
    getAllMemberIdsIncludingLeft,
    getMemberRows,
    isMember,
    isActiveMember,
    createMessage,
    getMessageDto,
    getMessageContextForUser,
    getMessagesByIdsForUser,
    findOriginalMessageNear,
    searchMessagesForUser,
    listMessages,
    getRecentMessages,
    markRead,
    getMessagesForSummary,
    createSummary,
    getSummaryDto,
    listSummariesForUser,
    deleteSummary,
    saveAgentRun,
    linkAgentRunReport,
    getAgentRun,
    listAgentRuns,
    getLastAgentRun,
    getAgentStats,
    listShortcuts,
    createShortcut,
    updateShortcut,
    deleteShortcut,
    ensureBotConversation,
    close: () => db.close(),
  };
}

function loadSeedMeta() {
  try {
    return loadSeedData().meta;
  } catch {
    return null;
  }
}
