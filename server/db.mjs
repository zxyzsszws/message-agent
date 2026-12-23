import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const BOT_USERNAME = 'ai';
export const BOT_GREETING =
  '嗨，我是小微 👋\n我是你的聊天助理：可以陪你聊天、回答简单问题，也能把群聊或私聊记录整理成结构化纪要。\n\n试试对我说：「整理产品研发小组的聊天记录」，或者直接问我「你能做什么？」';

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const AVATAR_COLORS = ['#07c160', '#3b82f6', '#8b5cf6', '#f59e0b', '#ec4899', '#14b8a6', '#f97316', '#6366f1'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  avatar_color TEXT NOT NULL DEFAULT '#07c160',
  tagline TEXT NOT NULL DEFAULT '',
  is_bot INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK(type IN ('direct', 'group')),
  name TEXT,
  direct_key TEXT UNIQUE,
  owner_id INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  joined_at INTEGER NOT NULL,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id),
  content TEXT NOT NULL,
  client_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client
  ON messages(sender_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conv
  ON messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_by INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  range_label TEXT NOT NULL,
  message_count INTEGER NOT NULL,
  period_start INTEGER,
  period_end INTEGER,
  engine TEXT NOT NULL,
  content_json TEXT NOT NULL,
  markdown TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_summaries_conv ON summaries(conversation_id, created_at);
`;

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

function userDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarColor: row.avatar_color,
    tagline: row.tagline || '',
    isBot: Boolean(row.is_bot),
    isDemo: Boolean(row.is_demo),
  };
}

function memberDto(row) {
  return {
    id: row.user_id,
    username: row.username,
    displayName: row.display_name,
    avatarColor: row.avatar_color,
    tagline: row.tagline || '',
    isBot: Boolean(row.is_bot),
    role: row.role,
  };
}

function colorFromUsername(username) {
  let sum = 0;
  for (const ch of username) sum = (sum + ch.codePointAt(0)) % 9973;
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

function messageDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    content: row.content,
    clientId: row.client_id ?? null,
    createdAt: row.created_at,
    senderName: row.display_name,
    senderIsBot: Boolean(row.is_bot),
    senderColor: row.avatar_color,
  };
}

export function createStore(dbPath) {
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
  db.exec(SCHEMA);

  const tx = (fn) => {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  /* ───────────────────────────── users ───────────────────────────── */

  function getUserRowById(id) {
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  }

  function getUserById(id) {
    return userDto(getUserRowById(id));
  }

  function getUserRowByUsername(username) {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  }

  function listUsers() {
    return db.prepare('SELECT * FROM users ORDER BY is_bot DESC, id ASC').all().map(userDto);
  }

  function listDemoUsers() {
    return db.prepare('SELECT * FROM users WHERE is_demo = 1 ORDER BY id ASC').all().map(userDto);
  }

  function getBotUser() {
    return userDto(getUserRowByUsername(BOT_USERNAME));
  }

  function createUser({ username, displayName, password, avatarColor, tagline = '', isBot = false, isDemo = false }) {
    const now = Date.now();
    const color = avatarColor || colorFromUsername(username);
    const info = db
      .prepare(
        `INSERT INTO users (username, display_name, password_hash, avatar_color, tagline, is_bot, is_demo, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        username,
        displayName,
        password ? hashPassword(password) : null,
        color,
        tagline,
        isBot ? 1 : 0,
        isDemo ? 1 : 0,
        now,
      );
    return getUserById(Number(info.lastInsertRowid));
  }

  /* ──────────────────────────── sessions ─────────────────────────── */

  function createSession(userId, ttlMs = 30 * DAY) {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      token,
      userId,
      now,
      now + ttlMs,
    );
    return token;
  }

  function getSessionUser(token) {
    if (!token) return null;
    const row = db
      .prepare(
        `SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
      )
      .get(token);
    if (!row) return null;
    if (row.expires_at < Date.now()) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }
    return userDto(row);
  }

  function deleteSession(token) {
    if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  function getCredentialRow(username) {
    return getUserRowByUsername(username) || null;
  }

  /* ────────────────────────── conversations ──────────────────────── */

  function directKeyFor(a, b) {
    return [Number(a), Number(b)].sort((x, y) => x - y).join(':');
  }

  function getConversationRow(id) {
    return db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) || null;
  }

  function getMemberRows(conversationId) {
    return db
      .prepare(
        `SELECT cm.user_id, cm.role, cm.joined_at, u.username, u.display_name, u.avatar_color, u.tagline, u.is_bot
         FROM conversation_members cm
         JOIN users u ON u.id = cm.user_id
         WHERE cm.conversation_id = ?
         ORDER BY u.is_bot ASC, cm.joined_at ASC, u.id ASC`,
      )
      .all(conversationId);
  }

  function isMember(conversationId, userId) {
    return Boolean(
      db
        .prepare('SELECT 1 AS ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
        .get(conversationId, userId),
    );
  }

  function getMemberIds(conversationId) {
    return db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(conversationId)
      .map((r) => r.user_id);
  }

  function listMembers(conversationId) {
    return getMemberRows(conversationId).map(memberDto);
  }

  function lastMessageRow(conversationId) {
    return (
      db
        .prepare(
          `SELECT m.*, u.display_name, u.is_bot, u.avatar_color
           FROM messages m JOIN users u ON u.id = m.sender_id
           WHERE m.conversation_id = ?
           ORDER BY m.id DESC LIMIT 1`,
        )
        .get(conversationId) || null
    );
  }

  function getConversationDto(conversationId, viewerId) {
    const conv = getConversationRow(conversationId);
    if (!conv) return null;
    const memberRow = db
      .prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(conversationId, viewerId);
    if (!memberRow) return null;

    const members = getMemberRows(conversationId).map(memberDto);
    const peer = conv.type === 'direct' ? members.find((m) => m.id !== viewerId) || null : null;
    const title = conv.type === 'group' ? conv.name || '群聊' : peer?.displayName || '会话';
    const last = lastMessageRow(conversationId);
    const lastMessage = last
      ? {
          id: last.id,
          content: last.content,
          senderId: last.sender_id,
          senderName: last.display_name,
          senderIsBot: Boolean(last.is_bot),
          createdAt: last.created_at,
        }
      : null;
    const unreadRow = db
      .prepare(
        'SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ? AND id > ? AND sender_id != ?',
      )
      .get(conversationId, memberRow.last_read_message_id, viewerId);

    return {
      id: conv.id,
      type: conv.type,
      name: conv.name || null,
      title,
      isBot: Boolean(conv.type === 'direct' && peer?.isBot),
      peerId: peer?.id ?? null,
      ownerId: conv.owner_id ?? null,
      members,
      memberCount: members.length,
      lastMessage,
      unread: unreadRow?.c || 0,
      lastActivityAt: lastMessage?.createdAt ?? conv.updated_at,
      createdAt: conv.created_at,
      updatedAt: conv.updated_at,
    };
  }

  function listConversationsForUser(userId) {
    const rows = db
      .prepare(
        `SELECT c.id FROM conversations c
         JOIN conversation_members cm ON cm.conversation_id = c.id
         WHERE cm.user_id = ?`,
      )
      .all(userId);
    return rows
      .map((r) => getConversationDto(r.id, userId))
      .filter(Boolean)
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  function ensureDirect(userId, peerId) {
    const key = directKeyFor(userId, peerId);
    const existing = db.prepare('SELECT * FROM conversations WHERE direct_key = ?').get(key);
    if (existing) return { id: existing.id, created: false };
    const now = Date.now();
    const id = tx(() => {
      const info = db
        .prepare(
          `INSERT INTO conversations (type, name, direct_key, owner_id, created_at, updated_at)
           VALUES ('direct', NULL, ?, NULL, ?, ?)`,
        )
        .run(key, now, now);
      const convId = Number(info.lastInsertRowid);
      const add = db.prepare(
        `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_message_id)
         VALUES (?, ?, 'member', ?, 0)`,
      );
      add.run(convId, userId, now);
      add.run(convId, peerId, now);
      return convId;
    });
    return { id, created: true };
  }

  function createGroup(ownerId, name, memberIds) {
    const now = Date.now();
    const ids = [...new Set([ownerId, ...memberIds].map(Number))].filter((n) => Number.isInteger(n));
    const id = tx(() => {
      const info = db
        .prepare(
          `INSERT INTO conversations (type, name, direct_key, owner_id, created_at, updated_at)
           VALUES ('group', ?, NULL, ?, ?, ?)`,
        )
        .run(name, ownerId, now, now);
      const convId = Number(info.lastInsertRowid);
      const add = db.prepare(
        `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_message_id)
         VALUES (?, ?, ?, ?, 0)`,
      );
      for (const uid of ids) add.run(convId, uid, uid === ownerId ? 'owner' : 'member', now);
      return convId;
    });
    return { id, created: true };
  }

  function addMember(conversationId, userId) {
    const exists = isMember(conversationId, userId);
    if (exists) return false;
    db.prepare(
      `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_message_id)
       VALUES (?, ?, 'member', ?, 0)`,
    ).run(conversationId, userId, Date.now());
    return true;
  }

  /* ──────────────────────────── messages ─────────────────────────── */

  function getMessageRow(id) {
    return (
      db
        .prepare(
          `SELECT m.*, u.display_name, u.is_bot, u.avatar_color
           FROM messages m JOIN users u ON u.id = m.sender_id
           WHERE m.id = ?`,
        )
        .get(id) || null
    );
  }

  function getMessageDto(id) {
    return messageDto(getMessageRow(id));
  }

  function createMessage(conversationId, senderId, content, clientId = null, createdAt = Date.now()) {
    if (clientId) {
      const existing = db
        .prepare(
          `SELECT m.*, u.display_name, u.is_bot, u.avatar_color
           FROM messages m JOIN users u ON u.id = m.sender_id
           WHERE m.sender_id = ? AND m.client_id = ?`,
        )
        .get(senderId, clientId);
      if (existing) return { message: messageDto(existing), duplicate: true };
    }
    const id = tx(() => {
      const info = db
        .prepare(
          `INSERT INTO messages (conversation_id, sender_id, content, client_id, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(conversationId, senderId, content, clientId, createdAt);
      const msgId = Number(info.lastInsertRowid);
      db.prepare('UPDATE conversations SET updated_at = MAX(updated_at, ?) WHERE id = ?').run(
        createdAt,
        conversationId,
      );
      return msgId;
    });
    return { message: getMessageDto(id), duplicate: false };
  }

  function listMessages(conversationId, { beforeId = null, limit = 50 } = {}) {
    const lim = Math.min(100, Math.max(1, Number(limit) || 50));
    const rows = beforeId
      ? db
          .prepare(
            `SELECT m.*, u.display_name, u.is_bot, u.avatar_color
             FROM messages m JOIN users u ON u.id = m.sender_id
             WHERE m.conversation_id = ? AND m.id < ?
             ORDER BY m.id DESC LIMIT ?`,
          )
          .all(conversationId, beforeId, lim + 1)
      : db
          .prepare(
            `SELECT m.*, u.display_name, u.is_bot, u.avatar_color
             FROM messages m JOIN users u ON u.id = m.sender_id
             WHERE m.conversation_id = ?
             ORDER BY m.id DESC LIMIT ?`,
          )
          .all(conversationId, lim + 1);
    const hasMore = rows.length > lim;
    const page = rows.slice(0, lim).reverse();
    return { messages: page.map(messageDto), hasMore };
  }

  function getRecentMessages(conversationId, limit = 24) {
    const rows = db
      .prepare(
        `SELECT m.*, u.display_name, u.is_bot, u.avatar_color
         FROM messages m JOIN users u ON u.id = m.sender_id
         WHERE m.conversation_id = ?
         ORDER BY m.id DESC LIMIT ?`,
      )
      .all(conversationId, limit);
    return rows.reverse().map(messageDto);
  }

  function markRead(conversationId, userId, messageId = null) {
    const row = db
      .prepare('SELECT MAX(id) AS maxId FROM messages WHERE conversation_id = ?')
      .get(conversationId);
    const target = Math.min(Number(messageId) || row?.maxId || 0, row?.maxId || 0);
    db.prepare(
      `UPDATE conversation_members
       SET last_read_message_id = MAX(last_read_message_id, ?)
       WHERE conversation_id = ? AND user_id = ?`,
    ).run(target, conversationId, userId);
    return target;
  }

  /** scope: '50' | '7d' | 'all' */
  function getMessagesForSummary(conversationId, scope = '50', now = Date.now()) {
    let rows;
    if (scope === 'all') {
      rows = db
        .prepare(
          `SELECT m.*, u.display_name, u.is_bot, u.avatar_color
           FROM messages m JOIN users u ON u.id = m.sender_id
           WHERE m.conversation_id = ? ORDER BY m.id ASC`,
        )
        .all(conversationId);
    } else if (scope === '7d') {
      rows = db
        .prepare(
          `SELECT m.*, u.display_name, u.is_bot, u.avatar_color
           FROM messages m JOIN users u ON u.id = m.sender_id
           WHERE m.conversation_id = ? AND m.created_at >= ? ORDER BY m.id ASC`,
        )
        .all(conversationId, now - 7 * DAY);
    } else {
      rows = db
        .prepare(
          `SELECT m.*, u.display_name, u.is_bot, u.avatar_color
           FROM messages m JOIN users u ON u.id = m.sender_id
           WHERE m.conversation_id = ? ORDER BY m.id DESC LIMIT 50`,
        )
        .all(conversationId)
        .reverse();
    }
    return rows.map(messageDto);
  }

  /* ──────────────────────────── summaries ────────────────────────── */

  function getSummaryDto(id, viewerId) {
    const row = db
      .prepare(
        `SELECT s.*, c.type AS conv_type, c.name AS conv_name
         FROM summaries s
         JOIN conversations c ON c.id = s.conversation_id
         JOIN conversation_members cm ON cm.conversation_id = s.conversation_id AND cm.user_id = ?
         WHERE s.id = ?`,
      )
      .get(viewerId, id);
    if (!row) return null;
    const conv = getConversationDto(row.conversation_id, viewerId);
    let content;
    try {
      content = JSON.parse(row.content_json);
    } catch {
      content = {};
    }
    return {
      id: row.id,
      conversationId: row.conversation_id,
      createdBy: row.created_by,
      title: row.title,
      rangeLabel: row.range_label,
      messageCount: row.message_count,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      engine: row.engine,
      content,
      markdown: row.markdown,
      createdAt: row.created_at,
      sourceType: row.conv_type,
      sourceName: conv?.title || row.conv_name || '会话',
    };
  }

  function createSummary({
    conversationId,
    createdBy,
    title,
    rangeLabel,
    messageCount,
    periodStart,
    periodEnd,
    engine,
    content,
    markdown,
    createdAt = Date.now(),
  }) {
    const info = db
      .prepare(
        `INSERT INTO summaries
          (conversation_id, created_by, title, range_label, message_count, period_start, period_end, engine, content_json, markdown, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        conversationId,
        createdBy,
        title,
        rangeLabel,
        messageCount,
        periodStart ?? null,
        periodEnd ?? null,
        engine,
        JSON.stringify(content),
        markdown,
        createdAt,
      );
    return getSummaryDto(Number(info.lastInsertRowid), createdBy);
  }

  function listSummariesForUser(userId) {
    const rows = db
      .prepare(
        `SELECT s.id FROM summaries s
         JOIN conversation_members cm ON cm.conversation_id = s.conversation_id AND cm.user_id = ?
         ORDER BY s.created_at DESC, s.id DESC`,
      )
      .all(userId);
    return rows.map((r) => getSummaryDto(r.id, userId)).filter(Boolean);
  }

  function deleteSummary(id, userId) {
    const info = db.prepare('DELETE FROM summaries WHERE id = ? AND created_by = ?').run(id, userId);
    return info.changes > 0;
  }

  /* ────────────────────────────── bot ────────────────────────────── */

  function ensureBotConversation(userId, createdAt = Date.now()) {
    const bot = getBotUser();
    if (!bot) throw new Error('Bot user is missing');
    const { id } = ensureDirect(userId, bot.id);
    const count = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?').get(id);
    if (!count.c) {
      createMessage(id, bot.id, BOT_GREETING, null, createdAt);
    }
    return getConversationDto(id, userId);
  }

  /* ────────────────────────────── seed ───────────────────────────── */

  let seeded = false;
  function seedIfEmpty() {
    if (seeded) return;
    seeded = true;
    const count = db.prepare('SELECT COUNT(*) AS c FROM users').get();
    if (count.c > 0) return;

    const now = Date.now();
    const bot = createUser({
      username: BOT_USERNAME,
      displayName: 'AI 助手',
      password: crypto.randomBytes(24).toString('hex'),
      avatarColor: '#10a37f',
      tagline: '你的聊天助理 · 能聊天，也能整理纪要',
      isBot: true,
    });

    const [lin, chen, su, zhou, wang] = [
      ['linzhixia', '林知夏', '#07c160', '产品经理 · 负责原型范围与排期'],
      ['chenyiming', '陈一鸣', '#3b82f6', '全栈开发 · 负责消息与后端'],
      ['suxiaoman', '苏小满', '#8b5cf6', '视觉设计 · 负责界面与纪要'],
      ['zhouyuan', '周予安', '#f59e0b', '运营策划 · 负责演示与脚本'],
      ['wangkexin', '王可欣', '#ec4899', '体验官 · 新加入的聊天达人'],
    ].map(([username, displayName, avatarColor, tagline]) =>
      createUser({ username, displayName, avatarColor, tagline, password: '123456', isDemo: true }),
    );

    // 每位演示用户都有一个专属的 AI 助手会话
    for (const user of [lin, chen, su, zhou, wang]) {
      ensureBotConversation(user.id, now - 2 * MINUTE);
    }

    // 产品研发小组
    const group = createGroup(lin.id, '产品研发小组', [chen.id, su.id, zhou.id, bot.id]);
    const day1 = now - 2 * DAY;
    const day2 = now - 1 * DAY;
    const day3 = now - 26 * MINUTE;
    const groupMessages = [
      [day1 + 0 * MINUTE, lin, '大家好，今天把「微聊 1.0」的原型范围对齐一下。目标这周五前能演示私聊、群聊和 AI 助手。'],
      [day1 + 1.2 * MINUTE, chen, '收到。后端我建议用 Node.js + SQLite，实时消息先用 SSE，原型阶段够用也稳定。'],
      [day1 + 2.5 * MINUTE, su, '设计稿我今天下班前出第一版，主色还是微信绿，布局按桌面端三栏来。'],
      [day1 + 3.8 * MINUTE, zhou, '我这边准备演示脚本和种子数据，最好有 2 个群聊、3 个私聊，看起来不空。'],
      [day1 + 5 * MINUTE, lin, '可以，那就先做私聊、群聊、AI 助手和聊天记录整理，其他功能先不进这版。'],
      [day1 + 6.5 * MINUTE, chen, '明白，那我今晚先把消息收发和会话列表搭起来。'],

      [day2 + 0 * MINUTE, su, '高保真好了，侧边栏我加了「纪要」入口，整理结果可以统一查看和导出。'],
      [day2 + 1.5 * MINUTE, lin, '这个好，整理结果要有结论、待办和未解决问题，不要只做简单摘要。'],
      [day2 + 3 * MINUTE, zhou, '演示账号我准备了 5 个，密码统一 123456，登录页可以一键体验。'],
      [day2 + 4.5 * MINUTE, chen, '群聊里 @AI助手 也会触发回复，私聊 AI 助手直接对话就行。'],
      [day2 + 6 * MINUTE, su, '那空状态和加载状态我也补一下，避免演示时白屏。'],
      [day2 + 8 * MINUTE, lin, '截止时间确认一下：周四晚上封版，周五上午 10 点内部演示。'],
      [day2 + 9.5 * MINUTE, chen, '没问题，我周四 18:00 前把可演示版本发到群里。'],
      [day2 + 11 * MINUTE, zhou, '我负责周五上午的演示环境和讲解，周四下午彩排一次。'],
      [day2 + 14 * MINUTE, lin, '还有两个问题没定：群聊头像先用自动生成还是上传？历史记录整理默认取最近 50 条还是全部？'],
      [day2 + 15.5 * MINUTE, su, '头像先自动生成吧？上传可以放到下一版。整理范围我倾向让用户自己选。'],
      [day2 + 17 * MINUTE, chen, '同意头像下版再做。整理范围做成可选：最近 50 条、最近 7 天、全部。'],
      [day2 + 18.5 * MINUTE, lin, '好，那这两个问题就这么定：群头像自动生成，整理范围用户可选。'],

      [day3 + 0 * MINUTE, zhou, '提醒一下，演示时记得先展示群聊里 @AI助手 整理记录，再展示纪要导出。'],
      [day3 + 2 * MINUTE, lin, '另外，在线大模型接口默认接哪家还没定，大家有建议吗？'],
      [day3 + 4 * MINUTE, chen, '收到，我先把本地模式跑通，在线大模型接口后面再定。'],
    ];
    for (const [at, sender, content] of groupMessages) {
      createMessage(group.id, sender.id, content, null, Math.round(at));
    }

    // 私聊：林知夏 ↔ 陈一鸣
    const directChen = ensureDirect(lin.id, chen.id);
    [
      [now - 5.5 * 60 * MINUTE, chen, '知夏，消息接口我先按 REST + SSE 做了，你看字段够不够？'],
      [now - 5.3 * 60 * MINUTE, lin, '够的。记得把未读数也带上，不然侧边栏体验不完整。'],
      [now - 5.1 * 60 * MINUTE, chen, '已加。明天下班前我把群聊 @AI助手 的联调也做完。'],
      [now - 4.9 * 60 * MINUTE, lin, '好，做完直接在群里说一声。'],
    ].forEach(([at, sender, content]) => createMessage(directChen.id, sender.id, content, null, Math.round(at)));

    // 私聊：林知夏 ↔ 苏小满
    const directSu = ensureDirect(lin.id, su.id);
    [
      [now - 8 * 60 * MINUTE, lin, '小满，纪要页面的卡片信息层级再清楚一点，标题、来源和时间要一眼能看到。'],
      [now - 7.7 * 60 * MINUTE, su, '收到，我把来源和消息条数放到标题下面，操作按钮收进右侧。'],
      [now - 7.4 * 60 * MINUTE, su, '另外空状态我加了一个「去整理第一条记录」的引导，可以吗？'],
      [now - 7.1 * 60 * MINUTE, lin, '可以，就按这个来。'],
    ].forEach(([at, sender, content]) => createMessage(directSu.id, sender.id, content, null, Math.round(at)));

    // 默认全部标记为已读；给林知夏的「产品研发小组」留 2 条未读，方便直接体验未读提醒
    db.prepare(
      `UPDATE conversation_members SET last_read_message_id =
         COALESCE((SELECT MAX(id) FROM messages WHERE conversation_id = conversation_members.conversation_id), 0)`,
    ).run();
    db.prepare(
      `UPDATE conversation_members
       SET last_read_message_id = MAX(0, COALESCE((SELECT MAX(id) FROM messages WHERE conversation_id = ?), 0) - 3)
       WHERE conversation_id = ? AND user_id = ?`,
    ).run(group.id, group.id, lin.id);
  }

  const store = {
    db,
    getUserById,
    getUserRowById,
    getUserRowByUsername,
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
    getConversationDto,
    getConversationRow,
    listConversationsForUser,
    listMembers,
    getMemberIds,
    getMemberRows,
    isMember,
    createMessage,
    getMessageDto,
    listMessages,
    getRecentMessages,
    markRead,
    getMessagesForSummary,
    createSummary,
    getSummaryDto,
    listSummariesForUser,
    deleteSummary,
    ensureBotConversation,
    close: () => db.close(),
  };

  seedIfEmpty();
  return store;
}

export const DEMO_PASSWORD = '123456';
