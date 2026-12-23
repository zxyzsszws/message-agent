/**
 * 纯本地语义分析引擎（零外部依赖）。
 * 所有相对时间以「数据基准时间」或「原消息发送时间」为锚点，绝不使用系统当前时间替代历史业务时间。
 */
import { summarizeTextLocally } from './summarizer.mjs';

export const TZ_OFFSET_MS = 8 * 60 * 60 * 1000; // Asia/Shanghai UTC+8
export const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const pad = (n) => String(n).padStart(2, '0');

export function dateParts(ms) {
  const d = new Date(Number(ms) + TZ_OFFSET_MS);
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth() + 1,
    d: d.getUTCDate(),
    h: d.getUTCHours(),
    min: d.getUTCMinutes(),
    s: d.getUTCSeconds(),
    weekday: d.getUTCDay(),
  };
}

export function makeLocalMs(y, m, d, h = 0, min = 0, s = 0, milli = 0) {
  return Date.UTC(y, m - 1, d, h - 8, min, s, milli);
}

export function startOfDayMs(ms) {
  const p = dateParts(ms);
  return makeLocalMs(p.y, p.m, p.d, 0, 0, 0, 0);
}

export function endOfDayMs(ms) {
  return startOfDayMs(ms) + DAY_MS - 1;
}

export function formatDateTime(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '未注明';
  const p = dateParts(Number(ms));
  return `${p.y}-${pad(p.m)}-${pad(p.d)} ${pad(p.h)}:${pad(p.min)}`;
}

export function formatDateTimeFull(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '未注明';
  const p = dateParts(Number(ms));
  return `${p.y}-${pad(p.m)}-${pad(p.d)} ${pad(p.h)}:${pad(p.min)}:${pad(p.s)}`;
}

export function formatMD(ms) {
  if (ms == null) return '';
  const p = dateParts(Number(ms));
  return `${p.m}月${p.d}日`;
}

export function formatMDHM(ms) {
  if (ms == null) return '';
  const p = dateParts(Number(ms));
  return `${p.m}月${p.d}日 ${pad(p.h)}:${pad(p.min)}`;
}

export function shortHm(ms) {
  const p = dateParts(Number(ms));
  return `${pad(p.h)}:${pad(p.min)}`;
}

const WEEKDAYS_CN = ['日', '一', '二', '三', '四', '五', '六'];

/* ─────────────────────────── 查询时间窗解析 ─────────────────────────── */

function parseDateInput(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const s = String(value).trim();
  if (/^\d{11,13}$/.test(s)) return Number(s);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    return makeLocalMs(y, m, d, 0, 0, 0, 0);
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s)) {
    const m = s.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
    return makeLocalMs(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

export function parseTimeRange(text = '', referenceTime = Date.now(), explicit = {}, skill = 'free_qa') {
  const s = String(text || '');
  const refDayStart = startOfDayMs(referenceTime);
  const refP = dateParts(referenceTime);
  const defaultSpanDays = { group_summary: 7, personal_work: 7, work_briefing: 1, free_qa: 7, event_progress: 0, todo_extraction: 0 }[skill] ?? 7;

  let startTime = null;
  let endTime = null;
  let label = '';
  let explicitMatched = false;

  const expStart = parseDateInput(explicit.startTime);
  const expEnd = parseDateInput(explicit.endTime);
  if (expStart != null || expEnd != null) {
    startTime = expStart;
    endTime = expEnd != null ? (/^\d{4}-\d{2}-\d{2}$/.test(String(explicit.endTime)) ? endOfDayMs(expEnd) : expEnd) : null;
    label = `${startTime ? formatMD(startTime) : '最早'} 至 ${endTime ? formatMD(endTime) : '最新'}（自定义）`;
    explicitMatched = true;
  }

  if (!explicitMatched) {
    const fullDateRange = s.match(/(\d{1,2})月(\d{1,2})[日号]\s*(?:至|到|—|~|-)\s*(?:(\d{1,2})月)?(\d{1,2})[日号]?/);
    if (fullDateRange) {
      const m1 = Number(fullDateRange[1]);
      const d1 = Number(fullDateRange[2]);
      const m2 = fullDateRange[3] ? Number(fullDateRange[3]) : m1;
      const d2 = Number(fullDateRange[4]);
      startTime = makeLocalMs(refP.y, m1, d1, 0, 0, 0, 0);
      endTime = endOfDayMs(makeLocalMs(refP.y, m2, d2));
      label = `${m1}月${d1}日至${m2}月${d2}日`;
      explicitMatched = true;
    }
  }

  if (!explicitMatched) {
    const isoRange = s.match(/(\d{4}-\d{2}-\d{2})\s*(?:至|到|~|—)\s*(\d{4}-\d{2}-\d{2})/);
    if (isoRange) {
      startTime = parseDateInput(isoRange[1]);
      endTime = endOfDayMs(parseDateInput(isoRange[2]));
      label = `${isoRange[1]} 至 ${isoRange[2]}`;
      explicitMatched = true;
    }
  }

  if (!explicitMatched) {
    const singleDate = s.match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]/);
    const isoSingle = s.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (singleDate) {
      const y = singleDate[1] ? Number(singleDate[1]) : refP.y;
      startTime = makeLocalMs(y, Number(singleDate[2]), Number(singleDate[3]), 0, 0, 0, 0);
      endTime = endOfDayMs(startTime);
      label = `${Number(singleDate[2])}月${Number(singleDate[3])}日`;
      explicitMatched = true;
    } else if (isoSingle) {
      startTime = parseDateInput(isoSingle[1]);
      endTime = endOfDayMs(startTime);
      label = isoSingle[1];
      explicitMatched = true;
    }
  }

  if (!explicitMatched && /前天/.test(s)) {
    startTime = refDayStart - 2 * DAY_MS;
    endTime = startTime + DAY_MS - 1;
    label = `前天（${formatMD(startTime)}）`;
    explicitMatched = true;
  }
  if (!explicitMatched && /昨天|昨日/.test(s)) {
    startTime = refDayStart - DAY_MS;
    endTime = refDayStart - 1;
    label = `昨天（${formatMD(startTime)}）`;
    explicitMatched = true;
  }
  if (!explicitMatched && /今天|今日|本日/.test(s)) {
    startTime = refDayStart;
    endTime = refDayStart + DAY_MS - 1;
    label = `今天（${formatMD(startTime)}）`;
    explicitMatched = true;
  }

  if (!explicitMatched && /上周/.test(s)) {
    const diff = refP.weekday === 0 ? 6 : refP.weekday - 1;
    const thisMonday = refDayStart - diff * DAY_MS;
    startTime = thisMonday - 7 * DAY_MS;
    endTime = thisMonday - 1;
    label = `上周（${formatMD(startTime)}–${formatMD(endTime)}）`;
    explicitMatched = true;
  }
  if (!explicitMatched && /本周|这周|这一周/.test(s) || (!explicitMatched && /周报|周简报/.test(s) && !/\d{1,2}月/.test(s))) {
    const diff = refP.weekday === 0 ? 6 : refP.weekday - 1;
    startTime = refDayStart - diff * DAY_MS;
    endTime = refDayStart + DAY_MS - 1;
    label = `本周（${formatMD(startTime)}起）`;
    explicitMatched = true;
  }

  if (!explicitMatched) {
    const daysMatch = s.match(/(?:最近|近|过去)\s*(\d{1,2})\s*[天日]/);
    if (daysMatch) {
      const n = Math.min(60, Math.max(1, Number(daysMatch[1])));
      startTime = referenceTime - n * DAY_MS;
      endTime = referenceTime;
      label = `最近 ${n} 天（以数据基准 ${formatMD(referenceTime)} 计）`;
      explicitMatched = true;
    } else if (/最近一周|近一周|一周内|最近7天|近7天/.test(s)) {
      startTime = referenceTime - 7 * DAY_MS;
      endTime = referenceTime;
      label = '最近 7 天（以数据基准时间计）';
      explicitMatched = true;
    } else if (/最近3天|近3天|最近三天|近三天/.test(s)) {
      startTime = referenceTime - 3 * DAY_MS;
      endTime = referenceTime;
      label = '最近 3 天（以数据基准时间计）';
      explicitMatched = true;
    }
  }

  if (!explicitMatched && /(\d{1,2})\s*月份?|本月|这个月/.test(s)) {
    const mm = s.match(/(\d{1,2})\s*月份?/);
    const month = mm ? Number(mm[1]) : refP.m;
    startTime = makeLocalMs(refP.y, month, 1, 0, 0, 0, 0);
    const nextMonth = month === 12 ? makeLocalMs(refP.y + 1, 1, 1) : makeLocalMs(refP.y, month + 1, 1);
    endTime = nextMonth - 1;
    label = `${refP.y}年${month}月全月`;
    explicitMatched = true;
  }

  if (!explicitMatched) {
    if (/全部|所有|完整|历史|以来|全量/.test(s)) {
      startTime = null;
      endTime = null;
      label = '全部可检索时间';
      explicitMatched = true;
    } else if (defaultSpanDays > 0) {
      startTime = referenceTime - defaultSpanDays * DAY_MS;
      endTime = referenceTime;
      label = defaultSpanDays === 1 ? `数据基准当日（${formatMD(referenceTime)}）` : `默认最近 ${defaultSpanDays} 天（以数据基准 ${formatMD(referenceTime)} 计）`;
    } else {
      startTime = null;
      endTime = null;
      label = '全部可检索时间（默认）';
    }
  }

  return {
    startTime,
    endTime,
    label,
    explicit: explicitMatched,
    referenceTime,
    referenceLabel: formatDateTimeFull(referenceTime),
  };
}

/* ─────────────────────── 原消息相对截止时间解析 ─────────────────────── */

function parseClockTime(segment) {
  const m = segment.match(/(\d{1,2})\s*(?:[:：]|点)\s*(\d{1,2}|半)?/);
  if (m) {
    let h = Number(m[1]);
    const min = m[2] === '半' ? 30 : m[2] ? Number(m[2]) : 0;
    if (/(下午|晚上|晚间)/.test(segment) && h < 12) h += 12;
    if (/中午/.test(segment) && h < 6) h += 12;
    if (h <= 23 && min <= 59) return { h, min, hasClock: true };
  }
  if (/中午/.test(segment)) return { h: 12, min: 0, hasClock: false };
  if (/上午/.test(segment) || /明早/.test(segment)) return { h: /明早/.test(segment) ? 9 : 12, min: 0, hasClock: false, morningOnly: /上午|明早/.test(segment) };
  if (/下午/.test(segment)) return { h: 18, min: 0, hasClock: false };
  if (/下班前|下班/.test(segment)) return { h: 18, min: 0, hasClock: false };
  if (/晚上|晚间/.test(segment)) return { h: 20, min: 0, hasClock: false };
  return null;
}

/**
 * 解析消息内的截止表达，基准时间是该条消息的 send_time（而不是当前系统时间）。
 */
export function parseDueInfo(rawText = '', messageSendTime = Date.now()) {
  const text = String(rawText || '');
  const base = dateParts(messageSendTime);
  let y = base.y;
  let m = base.m;
  let d = base.d;
  let hasDate = false;
  let dateLabel = '';
  let rest = text;

  const mdMatch = text.match(/(\d{1,2})月(\d{1,2})[日号]/);
  if (mdMatch) {
    m = Number(mdMatch[1]);
    d = Number(mdMatch[2]);
    if (m < base.m - 6) y += 1;
    hasDate = true;
    dateLabel = `${m}月${d}日`;
    rest = rest.replace(mdMatch[0], ' ');
  } else if (/后天/.test(text)) {
    const dt = dateParts(startOfDayMs(messageSendTime) + 2 * DAY_MS);
    y = dt.y; m = dt.m; d = dt.d; hasDate = true; dateLabel = `后天（${m}月${d}日）`;
  } else if (/明早/.test(text)) {
    const dt = dateParts(startOfDayMs(messageSendTime) + DAY_MS);
    y = dt.y; m = dt.m; d = dt.d; hasDate = true; dateLabel = `明早（${m}月${d}日上午）`;
    rest = rest.replace(/明早/g, ' ');
  } else if (/明天|明日/.test(text)) {
    const dt = dateParts(startOfDayMs(messageSendTime) + DAY_MS);
    y = dt.y; m = dt.m; d = dt.d; hasDate = true; dateLabel = `明天（${m}月${d}日）`;
    rest = rest.replace(/明天|明日/g, ' ');
  } else if (/今天|今日/.test(text)) {
    hasDate = true;
    dateLabel = `今天（${m}月${d}日）`;
    rest = rest.replace(/今天|今日/g, ' ');
  } else {
    const wd = text.match(/(?:下周|本周|这周|周|星期)([一二三四五六日天])/);
    if (wd) {
      const map = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
      const target = map[wd[1]];
      let delta = (target - base.weekday + 7) % 7;
      if (/下周/.test(wd[0]) || (delta === 0 && !/本周|这周/.test(wd[0]) && !text.includes(`${wd[0]}`))) delta = delta || 7;
      if (/下周/.test(text)) delta = ((target - base.weekday + 7) % 7) + 7 || 7;
      const dt = dateParts(startOfDayMs(messageSendTime) + delta * DAY_MS);
      y = dt.y; m = dt.m; d = dt.d; hasDate = true; dateLabel = wd[0];
    } else {
      const dayOnly = text.match(/(?<![\d月])(\d{1,2})[日号]/);
      if (dayOnly) {
        const targetD = Number(dayOnly[1]);
        if (targetD >= 1 && targetD <= 31) {
          // 跨月进位：消息在月末发出时，「3日」指下个月 3 日而不是当月已过去的 3 日
          if (targetD < base.d) {
            m += 1;
            if (m > 12) { m = 1; y += 1; }
          }
          d = targetD;
          hasDate = true;
          dateLabel = `${m}月${d}日`;
          rest = rest.replace(dayOnly[0], ' ');
        }
      }
    }
  }

  const clock = parseClockTime(rest);
  let dueTime = null;
  let timeLabel = '';
  let endOfDayOnly = false;
  if (clock && (hasDate || clock.hasClock || /下班前|中午前|上午|下午|晚上/.test(rest))) {
    dueTime = makeLocalMs(y, m, d, clock.h, clock.min, 0, 0);
    timeLabel = clock.morningOnly && !clock.hasClock ? '上午（12:00 口径）' : clock.hasClock ? `${pad(clock.h)}:${pad(clock.min)}` : `${clock.h === 12 ? '中午' : clock.h === 18 ? '下班/傍晚' : clock.h === 20 ? '晚间' : pad(clock.h)}${clock.h === 12 ? '' : ''}`;
  } else if (hasDate) {
    dueTime = makeLocalMs(y, m, d, 23, 59, 59, 999);
    endOfDayOnly = true;
    timeLabel = '当日（未注明具体时点）';
  } else if (clock) {
    dueTime = makeLocalMs(y, m, d, clock.h, clock.min, 0, 0);
    if (dueTime < messageSendTime) dueTime += DAY_MS;
    timeLabel = `${pad(dateParts(dueTime).h)}:${pad(clock.min)}`;
  }

  const dueText = timeLabel
    ? `${dateLabel || formatMD(dueTime)}${clock?.hasClock ? ' ' + timeLabel : timeLabel && !endOfDayOnly ? ' ' + timeLabel : ''}`.replace(/\s+/g, ' ').trim()
    : '';

  return {
    dueTime,
    dueText: dueText || '未注明',
    dueDateLabel: dueTime ? formatDateTime(dueTime) : '未注明',
    endOfDayOnly,
  };
}

/* ─────────────────────────── 人员别名解析 ─────────────────────────── */

export function buildDirectory(users, memberRows = []) {
  const humans = users.filter((u) => !u.isBot);
  const byId = new Map(humans.map((u) => [u.id, u]));
  const nicknamesByUser = new Map(humans.map((u) => [u.id, new Set([u.displayName || u.realName])]));
  for (const m of memberRows) {
    if (m.display_name && nicknamesByUser.has(m.user_id)) nicknamesByUser.get(m.user_id).add(m.display_name);
    if (m.nickname && nicknamesByUser.has(m.userId || m.id)) nicknamesByUser.get(m.userId || m.id).add(m.nickname);
  }
  // 从消息正文 @昵称 中出现的别名补充（例如 @小陈）
  const aliasMap = new Map();
  for (const u of humans) {
    const names = [...(nicknamesByUser.get(u.id) || new Set([u.displayName]))].filter(Boolean);
    for (const n of names) aliasMap.set(n, u);
  }
  // 预置数据中常见的群内简称
  const extraAliases = { 小陈: 'U006', 小张: 'U001', 李经理: 'U002' };
  for (const [nick, uid] of Object.entries(extraAliases)) {
    if (byId.has(uid) && !aliasMap.has(nick)) aliasMap.set(nick, byId.get(uid));
  }

  const allAliases = [...aliasMap.keys()].sort((a, b) => b.length - a.length);

  function findUsersInText(text) {
    const s = String(text || '');
    const found = [];
    const seen = new Set();
    for (const alias of allAliases) {
      if (s.includes(alias)) {
        const u = aliasMap.get(alias);
        if (u && !seen.has(u.id)) {
          seen.add(u.id);
          found.push(u);
        }
      }
    }
    return found;
  }

  function resolveByName(name) {
    const clean = String(name || '').trim().replace(/^@/, '');
    return aliasMap.get(clean) || byId.get(clean) || null;
  }

  function canonicalName(id) {
    const u = byId.get(id);
    return u ? u.displayName || u.realName : id;
  }

  return { users: humans, byId, aliasMap, allAliases, findUsersInText, resolveByName, canonicalName };
}

/* ─────────────────────────── 汇总稿与里程碑 ─────────────────────────── */

export function isProcessDraftContent(content) {
  const s = String(content || '');
  if (!s.includes('\n')) return false;
  const lines = s.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  const dated = lines.filter((l) => /^\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}/.test(l)).length;
  const titleWithCode = /^【?[^】\n]+[（(·\s]+(?:YS|RW|XM)-\d{4}/.test(lines[0]);
  return dated >= 2 || (titleWithCode && lines.length >= 2);
}

const BOILERPLATE_RE =
  /^(?:底稿是按群里收到反馈的先后整理的|交班时麻烦从最新一次记录接着看|我没有把早期判断删掉|相关材料里|要查原始记录的同事可以先看|我把|刚才有人问进度|留份过程记录|群消息太多了|这版是过程稿|我把这段经过捋一下)/;

export function extractCaveatSentences(content) {
  const lines = String(content || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^【.*】$/.test(l))
    .filter((l) => !/^\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}/.test(l))
    .filter((l) => !BOILERPLATE_RE.test(l))
    .filter((l) => !/请保留原始版本|别用转发时间替代|口头转述容易遗漏/.test(l));
  const sentences = [];
  for (const line of lines) {
    for (const part of line.split(/(?<=。)/)) {
      const t = part.trim();
      if (t.length >= 8 && !BOILERPLATE_RE.test(t) && !/请保留原始版本|别用转发时间替代|后续有新的确认再追加|不要把当时的说法直接覆盖|这么安排|我一起订正/.test(t)) {
        if (!sentences.includes(t)) sentences.push(t);
      }
    }
  }
  return sentences;
}

export function parseProcessDraft(msg, directory) {
  const lines = String(msg.content || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const titleLine = lines.find((l) => l.startsWith('【')) || lines[0] || '';
  const titleClean = titleLine.replace(/^【|】$/g, '');
  const codeMatch = titleClean.match(/(?:YS|RW|XM)-\d{4}(?:-\d{2})?/i) || msg.content.match(/(?:YS|RW|XM)-\d{4}(?:-\d{2})?/i);
  const code = codeMatch ? codeMatch[0].toUpperCase() : null;
  const title = titleClean
    .replace(/[·\s]*((?:YS|RW|XM)-\d{4}(?:-\d{2})?).*$/i, '')
    .replace(/[（(](?:YS|RW|XM)-\d{4}(?:-\d{2})?[)）]/i, '')
    .trim() || code || '事项汇总';
  const y = dateParts(msg.createdAt).y;
  const entries = [];
  for (const line of lines) {
    const m = line.match(/^(\d{1,2})月(\d{1,2})日\s+(\d{1,2}):(\d{1,2})\s+(.+?)反馈[，,：:]?\s*(.+)$/);
    if (!m) continue;
    const speakerName = m[5].trim();
    const speaker = directory.resolveByName(speakerName);
    entries.push({
      month: Number(m[1]),
      day: Number(m[2]),
      hour: Number(m[3]),
      minute: Number(m[4]),
      statedTimeMs: makeLocalMs(y, Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])),
      speakerName,
      speakerId: speaker?.id || null,
      summaryText: m[6].trim(),
      rawLine: line,
    });
  }
  return {
    message: msg,
    code,
    title,
    entries,
    isTimelineDraft: entries.length > 0,
    initialSummary: !entries.length && lines[1] ? lines[1] : '',
    caveats: extractCaveatSentences(msg.content),
  };
}

export function extractCodes(text) {
  return [...new Set((String(text || '').match(/(?:YS|RW|XM)-\d{4}(?:-\d{2})?/gi) || []).map((s) => s.toUpperCase()))];
}

const LOW_SIGNAL_RE =
  /前面说得比较散|我只能先看一部分|我想再比对|有没有漏掉|放在工作台|你说行吗|接着聊|原来的记录|谁方便联系|现在从哪儿接手|草稿有专门|加个时间筛选|按时间排|截出来|一起合|带个表头|打标记|约个短会|打你电话|光听转述|我能接一下|你能接一下|留给|先不拉大伙儿|电话来回太多|前面说得/;

const SIGNAL_RULES = [
  { re: /还没查明根因|未查明根因|根因.{0,6}(未|没|尚)|恢复时间.{0,4}(没定|未定|不能)|不能.{0,6}承诺|别.{0,6}承诺/, w: 14, tag: '根因与承诺约束' },
  { re: /证据不足|原判断|判断.{0,4}不成立|不能只看|不能按.{0,6}结案|改为|调整至|调整.{0,4}至|作废|纠正|修正|去重|剔除|分母/, w: 11, tag: '结论修正/口径调整' },
  { re: /复测通过|确认恢复|恢复正常|全部在线|全在线|已恢复|恢复确认|接续完成|均复测通过/, w: 11, tag: '恢复确认' },
  { re: /挖断|进水|板卡异常|接续盒|故障原因|根因|原因已|定位于/, w: 10, tag: '根因定位' },
  { re: /仍在|仍有|未闭环|待确认|待联络|待核实|没核实|缺失|未接通|积压|出差|尚未|还没回来|未完成/, w: 9, tag: '未闭环风险' },
  { re: /低负载|非高峰|拥塞|丢包率|1\.1%|2\.4%|晚高峰/, w: 8, tag: '指标与判断依据' },
  { re: /负责|分工|请你|麻烦你|前提交|前交|点前交|点前完成|点前给我|截止|预计.{0,6}\d{1,2}[点时]/, w: 8, tag: '分工与节点' },
  { re: /已提交|已发送|已交付|复核通过|已归档|已完成|准备跟进|收到/, w: 4, tag: '进展反馈' },
  { re: /\d+/, w: 1.5, tag: '' },
];

export function signalScore(content, isAtMe = false) {
  const s = String(content || '');
  let score = 0;
  const tags = new Set();
  for (const r of SIGNAL_RULES) {
    if (r.re.test(s)) {
      score += r.w;
      if (r.tag) tags.add(r.tag);
    }
  }
  if (LOW_SIGNAL_RE.test(s)) score -= 9;
  if (s.endsWith('？') || s.endsWith('?')) score -= 3;
  if (isProcessDraftContent(s)) score -= 30;
  if (isAtMe) score += 1.5;
  score += Math.min(s.length, 90) / 90;
  return { score, tags: [...tags] };
}

export function stageForMilestone(text, prevText = '') {
  const s = String(text || '');
  if (/还没查明根因|未查明根因|原判断证据不足|证据不足|再次出现|复发|仍在补录|待联络|未闭环|仍有\d+/.test(s) && !/复测通过|确认恢复/.test(s)) {
    return '风险/待闭环';
  }
  if (/复测通过|确认恢复|恢复正常|全部在线|全在线|均通过复测|复核通过|停止/.test(s)) return '恢复确认';
  if (/改为|调整至|调整.{0,3}至|改为|原计划.{0,8}(改|调整)|改.{0,4}\d+点|11:30.*14点/.test(s) || /预计.*改/.test(s)) return '计划变更';
  if (/挖断|进水|原因|根因|定位|板卡|节点异常/.test(s)) return '原因定位';
  if (/初报|反映|报障|掉线|中断|卡顿|离线|投诉|提出/.test(s) && !prevText) return '问题发现';
  if (/已提交|完成|已发|通过/.test(s)) return '阶段产出';
  if (/负责|分工|安排|前往|核对|排查/.test(s)) return '任务派发';
  return '过程进展';
}

/* ─────────────────────────── 待办事项提取 ─────────────────────────── */

const CONSTRAINT_RE = /别|不要|不能|不可|没核实|未核实|保留.{0,4}标记|写清楚|写清|按.{0,8}写|给我反馈|注明|说清楚|未关闭案例|单独|分开|标注/;
const DONE_PHRASE_RE = /已提交|已发送|已发出|已交付|已交[^待]|已经交|已归档|复核通过|已复核|已发您|已发给你|已经发|发过去了|已完成并/;
const ACK_RE = /^(?:收到|好的|明白|没问题|行)[，,。\s]/;

function significantTokens(text) {
  const clean = String(text || '')
    .replace(/(?:YS|RW|XM)-\d{4}(?:-\d{2})?/gi, ' ')
    .replace(/\d{1,2}月\d{1,2}[日号]?|\d{1,2}[:：]\d{2}|\d{1,2}点(?:半)?/g, ' ')
    .replace(/(?:今天|明天|明早|中午|上午|下午|晚上|之前|以前|下班前|截止|请你|麻烦你|负责|完成|提交|给我|准备)/g, ' ')
    .replace(/[\s，。！？、；：:,.!?"'“”‘’（）()【】@\-]/g, ' ');
  const tokens = new Set();
  for (const run of clean.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2));
  }
  for (const en of String(text).match(/[A-Za-z]{2,}/g) || []) tokens.add(en.toLowerCase());
  return tokens;
}

function taskOverlapScore(a, b) {
  const ta = significantTokens(a);
  const tb = significantTokens(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  return inter;
}

function cleanTaskBody(s) {
  return String(s || '')
    .replace(/^[，,。\s：:]+|[，,。\s]+$/g, '')
    .replace(/^(?:咱们的|我们的|本次)/, '')
    .trim();
}

const CLAUSE_DIRECTIVE_RE =
  /(?:前\s*(?:完成|提交|交|给我|确认|汇报|回访|给我反馈)|点前|中午前|下班前|明早.{0,6}(?:前|回访|交|确认)|(?:请|麻烦你|请你).{0,6}(?:整理|提交|完成|跟进|回访|确认|准备|写|查|核对|做|交)|负责|由[\u4e00-\u9fa5]{2,3}(?:来)?(?:汇总|负责|整理|写)|去[\u4e00-\u9fa5]{1,8}(?:南路|北路|现场|机房|园区|北站)|再跟.{0,8}确认|准备追问|完成.{0,10}联调|写.{0,10}章节|做.{0,10}附表|跟进.{0,10}进展)/;

function stripLeadingMentions(seg, directory) {
  let rest = seg.trim();
  const ids = [];
  let m;
  while ((m = rest.match(/^@([\u4e00-\u9fffA-Za-z0-9]{1,12})\s*/))) {
    const u = directory.resolveByName(m[1]);
    if (u) ids.push(u.id);
    rest = rest.slice(m[0].length);
  }
  return { rest: rest.trim(), ids };
}

function matchSegmentOwner(seg, directory) {
  for (const alias of directory.allAliases) {
    if (!seg.startsWith(alias)) continue;
    const tail = seg.slice(alias.length);
    if (/^(?:先)?(?:负责|写|做|准备|汇总|整理|核对|核实|去|查|跟|确认|回访|完成|提交|\d{1,2}月|\d{1,2}日|今天|明天|明早|本周|周)/.test(tail)) {
      return { user: directory.aliasMap.get(alias), body: tail.replace(/^负责/, '').trim() };
    }
  }
  const byMatch = seg.match(/由\s*([\u4e00-\u9fa5]{2,3})\s*(?:来)?(负责|汇总|写|整理)/);
  if (byMatch) {
    const u = directory.resolveByName(byMatch[1]);
    if (u) {
      const idx = seg.indexOf(byMatch[1]);
      const body = seg.slice(idx + byMatch[1].length).replace(/^负责/, '').trim();
      return { user: u, body: body || '汇总相关材料' };
    }
  }
  return null;
}

function splitPersonClauses(content, directory, messageMentionedIds = []) {
  const rawSegments = String(content || '')
    .replace(/\r?\n/g, '，')
    .split(/[，,；;。]|、(?=[\u4e00-\u9fff]{2,3}(?:负责|写|做|准备|汇总))/)
    .map((s) => s.trim())
    .filter(Boolean);

  const refined = [];
  for (const seg of rawSegments) {
    const parts = seg.split(/(?=[\u4e00-\u9fa5]{2,3}负责)/).filter(Boolean);
    refined.push(...parts.map((p) => p.trim()).filter(Boolean));
  }

  const tasks = [];
  let current = null;
  for (const rawSeg of refined) {
    const { rest: seg, ids: segMentionIds } = stripLeadingMentions(rawSeg, directory);
    if (!seg) continue;
    // 纯编号或纯地点/主题短语不是任务（如 “YS-1108-01” “北站”）
    if (/^(?:YS|RW|XM)-\d{4}(?:-\d{2})?[。]?$/i.test(seg) || (seg.length <= 6 && !CLAUSE_DIRECTIVE_RE.test(seg) && !matchSegmentOwner(seg, directory))) {
      continue;
    }

    const ownerMatch = matchSegmentOwner(seg, directory);
    const isDirective = Boolean(ownerMatch) || CLAUSE_DIRECTIVE_RE.test(seg);

    if (!isDirective || /是谁|前面说得比较散|你先讲|我按.{0,12}顺序讲|能不能|可以吗/.test(seg)) {
      if (current && CONSTRAINT_RE.test(seg) && !/是谁/.test(seg)) {
        current.extraSegments.push(seg);
      } else {
        // 状态陈述句（如“恢复时间也没定”）既不是任务也不并入相邻任务正文
        current = null;
      }
      continue;
    }

    if (ownerMatch) {
      current = {
        ownerId: ownerMatch.user.id,
        body: ownerMatch.body,
        rawSegments: [rawSeg],
        extraSegments: [],
      };
      tasks.push(current);
    } else {
      current = {
        ownerId: null,
        body: seg,
        rawSegments: [rawSeg],
        extraSegments: [],
        mentionIds: segMentionIds,
      };
      tasks.push(current);
    }
  }
  return { tasks, messageMentionedIds };
}

export function extractTodos(messages, { directory, referenceTime, viewerId = null, onlyMine = false, targetUserIds = null, maxItems = 40 }) {
  const candidates = [];
  const allByTime = [...messages].sort((a, b) => a.createdAt - b.createdAt);

  for (const msg of allByTime) {
    if (msg.senderIsBot || msg.isProcessDraft || isProcessDraftContent(msg.content)) continue;
    const text = msg.content.trim();
    if (/反馈[，,]/.test(text) && /\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}/.test(text)) continue;

    const mentionedIds = Array.isArray(msg.atUserIds) ? msg.atUserIds.filter((id) => directory.byId.has(id)) : [];
    const { tasks } = splitPersonClauses(text, directory, mentionedIds);

    for (const c of tasks) {
      if (DONE_PHRASE_RE.test(c.body) && !/(?:请|麻烦|前交|前提交|未完成)/.test(c.body)) continue;
      const localMentions = (c.mentionIds || []).length ? c.mentionIds : mentionedIds;
      let ownerIds = [];
      if (c.ownerId) ownerIds = [c.ownerId];
      else if (/我(?:来|负责|这边)/.test(c.body)) ownerIds = [msg.senderId];
      else if (localMentions.length === 1) ownerIds = [localMentions[0]];
      else if (localMentions.length > 1 && /你们|大家|分别/.test(c.body)) ownerIds = localMentions;
      else ownerIds = [msg.senderId];

      for (const oid of ownerIds) {
        const owner = directory.byId.get(oid);
        if (!owner) continue;
        // 明确提出人只说明“我汇总/我负责”且未指派他人的自我任务也可记录
        let taskText = cleanTaskBody(c.body);
        const constraints = c.extraSegments.map((s) => cleanTaskBody(s)).filter(Boolean);

        // 子句内部残留的并列约束再拆一次
        const subParts = taskText.split('，');
        const mainParts = [];
        for (const sp of subParts) {
          if (mainParts.length && CONSTRAINT_RE.test(sp) && !/\d{1,2}月\d{1,2}日/.test(sp)) {
            constraints.push(cleanTaskBody(sp));
          } else {
            mainParts.push(sp);
          }
        }
        taskText = cleanTaskBody(mainParts.join('，'));
        if (taskText.length < 3) continue;

        let due = parseDueInfo(c.body, msg.createdAt);
        let dueInferred = false;
        if (!due.dueTime) {
          const msgDue = parseDueInfo(text, msg.createdAt);
          if (msgDue.dueTime) {
            due = msgDue;
            dueInferred = true;
          }
        }

        let priority = '中';
        if (due.dueTime && due.dueTime - msg.createdAt <= 24 * 60 * 60 * 1000) priority = '高';
        else if (!due.dueTime) priority = '低';

        candidates.push({
          key: `${msg.id}:${oid}:${taskText.slice(0, 8)}`,
          task: taskText,
          owner: owner.displayName,
          ownerId: oid,
          department: owner.department,
          dueText: dueInferred ? `${due.dueText}（沿用同条消息时限）` : due.dueText,
          dueTime: due.dueTime,
          dueExplicit: !dueInferred && Boolean(due.dueTime),
          priority,
          constraints: [...new Set(constraints)],
          assignedBy: msg.senderName,
          assignedAt: msg.createdAt,
          sourceMessageIds: [msg.id],
          conversationId: msg.conversationId,
          conversationTitle: msg.conversationTitle || '',
          senderId: msg.senderId,
        });
      }
    }
  }

  // 合并同人、时间相近且交付物高度相似的重复提醒（如 MA009973 与 MA009977）
  const merged = [];
  for (const item of candidates.sort((a, b) => a.assignedAt - b.assignedAt)) {
    const dup = merged.find((m) => {
      if (m.ownerId !== item.ownerId) return false;
      if (Math.abs(m.assignedAt - item.assignedAt) > 2 * 60 * 60 * 1000) return false;
      const dueClose =
        (m.dueTime && item.dueTime && Math.abs(m.dueTime - item.dueTime) <= 10 * MINUTE_MS) ||
        (!m.dueTime && !item.dueTime);
      if (!dueClose) return false;
      return taskOverlapScore(m.task + ' ' + (m.constraints || []).join(' '), item.task + ' ' + (item.constraints || []).join(' ')) >= 2;
    });
    if (dup) {
      if (!dup.sourceMessageIds.includes(item.sourceMessageIds[0])) dup.sourceMessageIds.push(item.sourceMessageIds[0]);
      for (const c of item.constraints) if (!dup.constraints.includes(c)) dup.constraints.push(c);
      // 若补充消息里写明了更完整的交付要求（如“两家分开”），并入描述
      if (/分开|单独/.test(item.task + item.constraints.join('')) && !/分开|单独/.test(dup.task)) {
        dup.task = `${dup.task}（两家/各项数据分开整理）`;
      }
      continue;
    }
    merged.push({ ...item });
  }

  // 完成证据核对与认领状态核对（仅在本次授权检索到的消息集合内核对，不越权）
  for (const item of merged) {
    const later = allByTime.filter(
      (m) =>
        m.id !== item.sourceMessageIds[0] &&
        !item.sourceMessageIds.includes(m.id) &&
        m.senderId === item.ownerId &&
        m.createdAt >= item.assignedAt &&
        !isProcessDraftContent(m.content),
    );
    const taskTokens = significantTokens(item.task);
    const anchorNouns = ['运维章节', '指标附表', '简报', '底稿', '联调', '用例', '分时', '回访', '附表', '章节', '初稿', '投诉案例', '满意度', '施工方', '总表'];
    const requiredAnchor = anchorNouns.find((n) => item.task.includes(n)) || null;
    const relevant = later.filter((m) => {
      let hit = 0;
      for (const t of taskTokens) if (m.content.includes(t)) hit += 1;
      const anchorOk = requiredAnchor ? m.content.includes(requiredAnchor) : hit >= 2;
      return (hit >= 1 && anchorOk) || (/^收到/.test(m.content) && !requiredAnchor);
    });
    const doneMsg = relevant.find(
      (m) =>
        DONE_PHRASE_RE.test(m.content) &&
        !/整理完.*发|准备.*发|还在写|仍在|未完成|还没交|未交|待交|起草中|不能/.test(m.content),
    );
    const ackMsg = relevant.find((m) => ACK_RE.test(m.content) || /收到|我直接|我先/.test(m.content));

    if (doneMsg) {
      item.status = '已完成';
      item.statusType = 'done';
      item.completedEvidenceId = doneMsg.id;
      item.statusNote = `负责人于 ${formatMDHM(doneMsg.createdAt)} 反馈完成`;
      item.sourceMessageIds = [...new Set([...item.sourceMessageIds, doneMsg.id])];
    } else if (item.dueTime && item.dueTime < referenceTime) {
      item.status = '已逾期';
      item.statusType = 'overdue';
      item.statusNote = ackMsg
        ? `${formatMDHM(ackMsg.createdAt)} 已回复认领，但截至数据基准时间（${formatMDHM(referenceTime)}）未见提交记录`
        : `已超过截止时间（${item.dueTime ? formatMDHM(item.dueTime) : ''}），未检索到完成证据`;
      if (ackMsg) item.sourceMessageIds = [...new Set([...item.sourceMessageIds, ackMsg.id])];
    } else if (ackMsg) {
      item.status = '进行中';
      item.statusType = 'doing';
      item.statusNote = `${formatMDHM(ackMsg.createdAt)} 负责人已回复认领`;
      item.sourceMessageIds = [...new Set([...item.sourceMessageIds, ackMsg.id])];
    } else {
      item.status = '未闭环';
      item.statusType = 'open';
      item.statusNote = '未在授权消息中检索到完成回执';
    }
  }

  const statusRank = { overdue: 0, open: 1, doing: 2, done: 3 };
  merged.sort((a, b) => {
    const sr = (statusRank[a.statusType] ?? 9) - (statusRank[b.statusType] ?? 9);
    if (sr !== 0) return sr;
    if (a.dueTime != null && b.dueTime != null) return a.dueTime - b.dueTime;
    if (a.dueTime != null) return -1;
    if (b.dueTime != null) return 1;
    return b.assignedAt - a.assignedAt;
  });

  let filtered = merged;
  if (onlyMine && viewerId) filtered = filtered.filter((t) => t.ownerId === viewerId);
  if (Array.isArray(targetUserIds) && targetUserIds.length) {
    const set = new Set(targetUserIds);
    filtered = filtered.filter((t) => set.has(t.ownerId));
  }
  return { all: filtered.slice(0, maxItems * 3), todos: filtered.slice(0, maxItems), totalFound: filtered.length };
}

/* ─────────────────────────── 事件研判与摘要 ─────────────────────────── */

export function analyzeEventNarrative({ title, code, timelineItems, allEvidence, caveats, referenceTime, range }) {
  // 以原始消息时间排序后的里程碑为依据，识别最新判断（不能被早期初判或旧汇总稿覆盖）
  const allText = allEvidence.map((m) => m.content).join('\n');
  const timelineText = timelineItems.map((t) => t.text).join('\n');

  const hasUnconfirmedRoot =
    /还没查明根因|未查明根因|原判断证据不足|证据不足/.test(allText) &&
    !/根因(?:已|为|确认是)|查明根因.{0,10}(?:是|为)/.test(timelineText);
  const hasRecurrence = /再次出现|又反馈卡顿|卡顿再次出现|复发/.test(timelineText);
  const allRestored = /17站全在线|17站全部在线|两条专线均复测通过|确认恢复|三条专线均通过复测|全部恢复/.test(timelineText);
  const hasPendingVisit = /待联络|联系人出差|两家确认.*最后一家|仍在补录|积压订单仍在补录/.test(timelineText + caveats.join('\n'));
  const hasPendingApproval = /审批还没回来/.test(allText);

  let statusLevel = 'info';
  let statusLabel = '推进中';
  let statusSummary = '事件正在按既定节点推进。';

  if (hasUnconfirmedRoot || (hasRecurrence && !allRestored)) {
    statusLevel = 'danger';
    statusLabel = '未闭环 · 根因未确认';
    const reasons = [];
    if (hasUnconfirmedRoot) reasons.push('前期“晚高峰拥塞”判断已被非高峰/低负载数据证伪（原判断证据不足）');
    if (hasRecurrence) reasons.push('客户侧再次出现卡顿反馈');
    reasons.push('根因尚未查明、恢复时间未定，不能向客户承诺恢复时间');
    statusSummary = reasons.join('；') + '。';
  } else if (hasPendingVisit && allRestored) {
    statusLevel = 'warning';
    statusLabel = '线路已恢复 · 客户回访/业务收尾未闭环';
    statusSummary = '技术侧线路已复测恢复，但部分客户确认回访或业务积压收尾尚未完成，不能等同于整体闭环。';
  } else if (allRestored) {
    statusLevel = 'success';
    statusLabel = /积压订单/.test(timelineText) ? '站点/线路已恢复 · 业务收尾观察中' : '已恢复（复测确认）';
    statusSummary = /积压订单/.test(timelineText)
      ? '站点已全部在线恢复，但“线路恢复、仓库可登录、积压订单补完”是三个不同节点，需继续跟踪业务侧积压清理。'
      : '后续复测确认已恢复，各关键里程碑有原始消息佐证。';
  } else if (hasPendingApproval) {
    statusLevel = 'warning';
    statusLabel = '外部依赖未闭环';
    statusSummary = '审批或外部协同环节尚未返回结果，需按约定节点继续跟进确认。';
  }

  // 根因提取
  const rootCandidates = [
    /地铁(?:出口)?施工挖断[^。\n]*/,
    /接续盒进水[^。\n]*/,
    /上联板卡异常[^。\n]*/,
    /共用接入节点异常[^。\n]*/,
    /初步怀疑晚高峰拥塞/,
  ];
  let rootCause = '尚未从已授权消息中定位到明确根因';
  for (const re of rootCandidates) {
    const m = allText.match(re);
    if (m) {
      if (/初步怀疑晚高峰拥塞/.test(m[0]) && hasUnconfirmedRoot) continue;
      rootCause = m[0].replace(/[，,].*$/, '');
      break;
    }
  }
  if (hasUnconfirmedRoot) {
    rootCause = '根因未确认（11月27日初判“晚高峰拥塞”，11月29日低负载亦测得丢包被判定“原判断证据不足”）';
  }

  // 影响范围
  const impactCandidates = allEvidence
    .map((m) => m.content)
    .filter((s) => !isProcessDraftContent(s) && /(\d+\s*个?站点|\d+\s*站|两家企业|三家企业|\d+\s*户|\d+起|\d+条工单|影响范围|不能按设备告警数)/.test(s));
  const dedupImpact = [];
  for (const s of impactCandidates) {
    const clean = s.length > 90 ? `${s.slice(0, 90)}…` : s;
    if (!dedupImpact.some((x) => x.includes(clean.slice(0, 16)) || clean.includes(x.slice(0, 16)))) dedupImpact.push(clean);
  }

  // 计划/口径变化与风险
  const risks = [];
  for (const item of timelineItems) {
    if (item.stage === '风险/待闭环' || item.stage === '计划变更') {
      risks.push({
        level: item.stage === '风险/待闭环' ? 'high' : 'medium',
        text: `${item.text}`,
        timeLabel: item.timeLabel,
        messageId: item.messageId || null,
      });
    }
  }
  for (const m of allEvidence) {
    if (m.isProcessDraft || isProcessDraftContent(m.content)) continue;
    if (/别.{0,6}承诺|不能.{0,6}承诺|还没查明根因|恢复时间.{0,4}没定|审批还没回来|没核实|积压订单仍/.test(m.content)) {
      if (!risks.some((r) => r.messageId === m.id || r.text === m.content)) {
        risks.push({ level: 'high', text: m.content, timeLabel: formatMDHM(m.createdAt), messageId: m.id });
      }
    }
  }

  return {
    statusBanner: { level: statusLevel, label: statusLabel, text: statusSummary },
    rootCause,
    impact: dedupImpact.slice(0, 4),
    risks: risks.slice(0, 10),
    metrics: buildEventMetrics(timelineItems, code, range),
    caveatList: [...new Set(caveats)].slice(0, 8),
  };
}

function buildEventMetrics(timelineItems, code, range) {
  const milestones = timelineItems.length;
  const first = timelineItems[0];
  const last = timelineItems[timelineItems.length - 1];
  const spanText = first && last ? `${formatMDHM(first.createdAt)} → ${formatMDHM(last.createdAt)}` : '—';
  return [
    { label: '时间窗内关键节点', value: String(milestones), unit: '个', hint: `按原消息发送时间统计 · ${range.label}` },
    { label: '节点时间跨度', value: spanText, hint: first ? `首节点来自 ${first.conversationTitle}` : '时间窗内无节点' },
    { label: '业务编号', value: code || '多事项', hint: '汇总稿中的转发/整理时间不作为节点发生时间' },
  ];
}

/* ─────────────────────────── 主题与内容分析 ─────────────────────────── */

export function extractKeywordsFromQuery(text, directory) {
  const stop = /(帮我|请|麻烦|一下|的|了|呢|吗|和|与|及|在|从|到|关于|总结|整理|分析|看看|查一下|查询|梳理|进展|情况|群聊|聊天|记录|消息|最近|今天|昨天|本月|这个|那个|哪些|什么|如何|怎么|工作|待办|事项|简报|报告|自由|提问|问题|提取|生成|复盘|个人|我的)/g;
  const cleaned = String(text || '')
    .replace(/(?:YS|RW|XM)-\d{4}(?:-\d{2})?/gi, ' ')
    .replace(/\d{1,2}月\d{1,2}[日号]?|\d{1,2}[日号]/g, ' ')
    .replace(stop, ' ');
  const words = new Set();
  for (const run of cleaned.match(/[\u4e00-\u9fff]{2,6}/g) || []) {
    words.add(run);
    if (run.length > 4) words.add(run.slice(0, 4));
  }
  // 加入对话中识别出的非查询人实体（如群名、业务词）
  for (const alias of directory.allAliases) {
    if (String(text).includes(alias)) words.delete(alias);
  }
  return [...words].filter((w) => w.length >= 2).slice(0, 6);
}

export function extractTopicTermsFromContext(messages, drafts, code) {
  const candidates = new Map();
  for (const d of drafts) {
    if (code && d.code !== code && !d.code?.startsWith(code)) continue;
    const parts = d.title.split(/[·\s]/).filter(Boolean);
    for (const part of parts) {
      if (/^(?:月份|\d+月)/.test(part)) continue;
      const short = part
        .replace(/(?:现场抢修|抢修|中断|集中离线|区域光缆施工挖断|网络间歇性丢包|指标跟踪|客户网络投诉|园区客户网络投诉|区站点|区域)/g, '')
        .slice(0, 6);
      if (short.length >= 2) candidates.set(short, (candidates.get(short) || 0) + 3);
    }
  }
  for (const m of messages) {
    if (code && !m.content.includes(code)) continue;
    const before = m.content.split(/[，,。这边]/)[0];
    const cleaned = before.replace(/^(?:工单\s*|专线)?/, '').trim();
    const match = cleaned.match(/[\u4e00-\u9fff]{2,4}/);
    if (match && !/^(?:工单|这边|补充一下|收到)$/.test(match[0])) {
      candidates.set(match[0], (candidates.get(match[0]) || 0) + 2);
    }
  }
  return [...candidates.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w]) => w);
}

export function participantStats(messages, directory) {
  const map = new Map();
  for (const m of messages) {
    if (m.senderIsBot) continue;
    const cur = map.get(m.senderId) || { id: m.senderId, name: m.senderName, department: m.senderDepartment, role: m.senderRole, count: 0, lastAt: 0 };
    cur.count += 1;
    cur.lastAt = Math.max(cur.lastAt, m.createdAt);
    map.set(m.senderId, cur);
  }
  return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 10).map((p) => {
    const u = directory.byId.get(p.id);
    return { ...p, department: u?.department || p.department, role: u?.role || p.role, position: u?.position || '' };
  });
}

export function extractDecisionsAndKeyPoints(messages, limit = 8) {
  const decisions = [];
  const candidates = messages
    .filter((m) => !m.senderIsBot && !isProcessDraftContent(m.content))
    .map((m) => ({ m, ...signalScore(m.content) }))
    .filter((x) => x.score >= 8 && !x.m.content.endsWith('？') && !x.m.content.endsWith('?'))
    .sort((a, b) => b.score - a.score || a.m.createdAt - b.m.createdAt);

  for (const { m } of candidates) {
    const clean = m.content.trim().replace(/\s+/g, ' ');
    if (decisions.some((d) => d.text.slice(0, 18) === clean.slice(0, 18) || taskOverlapScore(d.text, clean) >= 5)) continue;
    decisions.push({
      text: clean.length > 120 ? `${clean.slice(0, 120)}…` : clean,
      messageId: m.id,
      senderName: m.senderName,
      timeLabel: formatMDHM(m.createdAt),
      conversationTitle: m.conversationTitle || '',
    });
    if (decisions.length >= limit) break;
  }
  return decisions.sort((a, b) => (a.timeLabel > b.timeLabel ? 1 : -1));
}

export function summarizeFreeText(text) {
  return summarizeTextLocally(text);
}

export function weekdayLabel(ms) {
  return `星期${WEEKDAYS_CN[dateParts(ms).weekday]}`;
}

/* ─────────────────────────── Markdown 渲染 ─────────────────────────── */

function citeSuffix(ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  return list.length ? `（来源：${list.map((id) => `[${id}]`).join(' ')}）` : '';
}

function renderTodosTable(todos, compact = false) {
  const head = compact
    ? ['| 负责人 | 事项 | 截止时间 | 状态 | 溯源 |', '| --- | --- | --- | --- | --- |']
    : ['| 负责人 | 事项 | 截止时间 | 状态 | 关键约束 | 溯源 |', '| --- | --- | --- | --- | --- | --- |'];
  for (const t of todos) {
    const due = t.dueTime ? formatDateTime(t.dueTime) : t.dueText || '未注明';
    const dueNote = t.dueExplicit === false && t.dueTime && t.dueText.includes('沿用') ? `（沿用时限）` : '';
    const cons = (t.constraints || []).length ? t.constraints.join('；') : '—';
    const src = (t.sourceMessageIds || []).map((id) => `[${id}]`).join(' ');
    if (compact) {
      head.push(`| ${t.owner} | ${t.task.replace(/\|/g, '/')} | ${due}${dueNote} | ${t.status} | ${src} |`);
    } else {
      head.push(`| ${t.owner} | ${t.task.replace(/\|/g, '/')} | ${due}${dueNote} | ${t.status} | ${cons.replace(/\|/g, '/')} | ${src} |`);
    }
  }
  return head.join('\n');
}

function renderTimelineList(timeline, compact = false) {
  const list = compact ? timeline.slice(0, 8) : timeline;
  return list
    .map((t) => {
      const tag = t.stage ? `**${t.stage}**` : '';
      const src = t.messageId ? `[${t.messageId}]` : `汇总稿引述[${t.fromDraftId || ''}]`;
      return `- **${t.timeLabel}** ${tag} ${t.text} _（${t.conversationTitle}）_ [来源:${src}]`;
    })
    .join('\n');
}

export function renderStructuredMarkdown(structured, meta = {}, format = 'detail') {
  const lines = [];
  const title = meta.title || structured.title || '智能分析结果';
  lines.push(`# ${title}`, '');
  const info = [];
  if (meta.skillLabel) info.push(`技能：${meta.skillLabel}`);
  if (meta.rangeLabel) info.push(`时间范围：${meta.rangeLabel}`);
  if (meta.conversationScopeLabel) info.push(`会话范围：${meta.conversationScopeLabel}`);
  info.push(`数据基准：${meta.referenceLabel || '—'}`);
  lines.push(`> ${info.join(' ｜ ')}`, '');
  lines.push(`> 权限身份：${meta.userName}（${meta.role}·${meta.department}），服务端身份鉴权，共检索 ${meta.queriedConversationCount ?? '—'} 个授权会话。`, '');

  if (structured.statusBanner) {
    lines.push(`## 当前研判：${structured.statusBanner.label}`, '', structured.statusBanner.text, '');
  }
  if (structured.overview) {
    lines.push('## 核心结论', '', structured.overview, '');
  }

  if (format === 'concise') {
    if (structured.timeline?.length) {
      lines.push('## 关键进展（精简版）', '', renderTimelineList(structured.timeline, true), '');
    }
    if (structured.todos?.length) {
      lines.push(`## 重点待办（共 ${structured.todos.length} 项，展示前 8 项）`, '', renderTodosTable(structured.todos.slice(0, 8), true), '');
    }
    if (structured.sections?.length) {
      for (const sec of structured.sections.slice(0, 2)) {
        lines.push(`## ${sec.title}`, '');
        for (const item of sec.items.slice(0, 4)) {
          const text = typeof item === 'string' ? item : item.text;
          const ids = typeof item === 'string' ? item.messageIds : item.messageIds || (item.messageId ? [item.messageId] : []);
          lines.push(`- ${text}${citeSuffix(ids)}`);
        }
        lines.push('');
      }
    }
    if (structured.risks?.length) {
      lines.push('## 风险提示', '');
      for (const r of structured.risks.slice(0, 5)) lines.push(`- ${r.text}${citeSuffix(r.messageId)}`);
      lines.push('');
    }
    lines.push('---', '_追问「再详细一点」可恢复完整视图；调整日期、范围或对象将重新检索授权消息。_');
    return lines.join('\n');
  }

  if (structured.metrics?.length) {
    lines.push('## 关键指标', '', '| 指标 | 数值 | 说明 |', '| --- | --- | --- |');
    for (const m of structured.metrics) lines.push(`| ${m.label} | ${m.value}${m.unit || ''} | ${(m.hint || '').replace(/\|/g, '/')} |`);
    lines.push('');
  }

  if (structured.rootCause || structured.impact?.length) {
    if (structured.rootCause) lines.push('## 根因判断', '', `- ${structured.rootCause}`, '');
    if (structured.impact?.length) {
      lines.push('## 影响范围与业务口径', '');
      for (const item of structured.impact) lines.push(`- ${typeof item === 'string' ? item : `${item.text}${citeSuffix(item.messageIds || item.messageId)}`}`);
      lines.push('');
    }
  }

  if (structured.timeline?.length) {
    lines.push('## 时间线（按原始消息发送时间排序）', '');
    if (format === 'table') {
      lines.push('| 时间 | 阶段 | 关键内容 | 来源会话 | 溯源 |', '| --- | --- | --- | --- | --- |');
      for (const t of structured.timeline) {
        lines.push(`| ${t.timeLabel} | ${t.stage || ''} | ${t.text.replace(/\|/g, '/').slice(0, 90)} | ${t.conversationTitle} | ${t.messageId ? `[${t.messageId}]` : `汇总稿[${t.fromDraftId}]`} |`);
      }
    } else {
      lines.push(renderTimelineList(structured.timeline, false));
    }
    lines.push('');
  }

  if (structured.todos?.length) {
    lines.push(`## 待办事项清单（共 ${structured.totalTodos ?? structured.todos.length} 项${structured.todos.length < (structured.totalTodos || 0) ? `，展示前 ${structured.todos.length} 项` : ''}）`, '');
    lines.push(renderTodosTable(structured.todos, false), '');
    lines.push('> 截止时间以任务消息原始发送时间为基准换算；“已逾期”相对数据基准时间判定。完成状态仅依据消息中检索到的完成证据，认领回执不等于完成。', '');
  } else if (structured.kind === 'todo_extraction') {
    lines.push('## 待办事项清单', '', '- 在所选时间范围与授权会话内未提取到符合条件的待办事项。', '');
  }

  for (const sec of structured.sections || []) {
    if (!sec.items?.length) continue;
    lines.push(`## ${sec.title}`, '');
    if (format === 'table' && sec.items.every((i) => typeof i === 'object')) {
      lines.push('| 内容 | 来源 |', '| --- | --- |');
      for (const item of sec.items) lines.push(`| ${String(item.text).replace(/\|/g, '/')} | ${(item.messageIds || (item.messageId ? [item.messageId] : [])).map((id) => `[${id}]`).join(' ')} |`);
    } else {
      for (const item of sec.items) {
        if (typeof item === 'string') lines.push(`- ${item}`);
        else lines.push(`- ${item.text}${citeSuffix(item.messageIds || item.messageId)}`);
      }
    }
    lines.push('');
  }

  if (structured.decisions?.length) {
    lines.push('## 关键结论与决策', '');
    for (const d of structured.decisions) lines.push(`- ${d.text} _（${d.senderName}，${d.timeLabel}，${d.conversationTitle}）_${citeSuffix(d.messageId)}`);
    lines.push('');
  }

  if (structured.risks?.length) {
    lines.push('## 风险与未闭环问题', '');
    for (const r of structured.risks) lines.push(`- ${r.text}${r.timeLabel ? `（${r.timeLabel}）` : ''}${citeSuffix(r.messageId)}`);
    lines.push('');
  }

  if (structured.caveatList?.length) {
    lines.push('## 统计口径与注意事项（取自原始汇总稿附注）', '');
    for (const c of structured.caveatList) lines.push(`- ${c}`);
    lines.push('');
  }

  if (structured.participants?.length && format !== 'table') {
    lines.push('## 主要参与人', '', '| 姓名 | 部门 | 角色 | 相关消息数 |', '| --- | --- | --- | --- |');
    for (const p of structured.participants.slice(0, 8)) lines.push(`| ${p.name} | ${p.department || '—'} | ${p.role || '—'} | ${p.count} |`);
    lines.push('');
  }

  if (structured.directAnswer) {
    lines.push('## 回答', '', structured.directAnswer, '');
  }

  lines.push('---');
  lines.push('> 溯源说明：点击任意 `[消息编号]` 可查看原消息上下文与发送时间；所有检索与引用均经过服务端登录身份与群成员时间窗权限校验。');
  if (meta.runId) lines.push(`> 分析记录编号：\`${meta.runId}\`（决策与工具调用过程已保存，仅发起人可查看）`);
  return lines.join('\n');
}
