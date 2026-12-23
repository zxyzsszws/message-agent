export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function icon(name, cls = 'icon') {
  return `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

const TZ = 8 * 3600 * 1000;
const pad = (n) => String(n).padStart(2, '0');

export function parts(ms) {
  const d = new Date(Number(ms) + TZ);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes(), s: d.getUTCSeconds() };
}

export function fmtDT(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '—';
  const p = parts(ms);
  return `${p.y}-${pad(p.m)}-${pad(p.d)} ${pad(p.h)}:${pad(p.min)}`;
}

export function fmtFull(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '—';
  const p = parts(ms);
  return `${fmtDT(ms)}:${pad(p.s)}`;
}

export function fmtMDHM(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '—';
  const p = parts(ms);
  return `${p.m}月${p.d}日 ${pad(p.h)}:${pad(p.min)}`;
}

export function fmtShort(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '';
  const p = parts(ms);
  return `${pad(p.m)}-${pad(p.d)} ${pad(p.h)}:${pad(p.min)}`;
}

export function fmtDayKey(ms) {
  const p = parts(ms);
  return `${p.y}年${p.m}月${p.d}日`;
}

export function avatarHtml(nameOrUser, color, cls = 'avatar') {
  const name = typeof nameOrUser === 'object' && nameOrUser ? nameOrUser.displayName || nameOrUser.name || '?' : String(nameOrUser || '?');
  const bg = color || (typeof nameOrUser === 'object' && nameOrUser ? nameOrUser.avatarColor : null) || '#2563eb';
  const label = name.length >= 2 ? name.slice(-2) : name.slice(0, 1);
  return `<span class="${cls}" style="background:${esc(bg)}">${esc(label)}</span>`;
}

export function roleBadge(role) {
  const map = { 管理人员: 'badge-purple', 运维人员: 'badge-blue', 一线员工: 'badge-teal' };
  if (!role) return '';
  return `<span class="badge ${map[role] || 'badge-gray'}">${esc(role)}</span>`;
}

export function statusPill(statusType, statusText) {
  const map = { done: 'badge-green', doing: 'badge-blue', overdue: 'badge-red', open: 'badge-amber' };
  return `<span class="badge ${map[statusType] || 'badge-gray'}">${esc(statusText || statusType || '—')}</span>`;
}

let sessionEpoch = 1;
export function bumpSessionEpoch() {
  sessionEpoch += 1;
  return sessionEpoch;
}

export async function api(method, path, body) {
  const reqEpoch = sessionEpoch;
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/') && reqEpoch === sessionEpoch) {
      window.dispatchEvent(new CustomEvent('auth-expired'));
    }
    const err = new Error((data && data.error) || `请求失败（HTTP ${res.status}）`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function toast(message, type = 'info', duration = 2800) {
  const root = document.getElementById('toastRoot');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'toast-error' : type === 'success' ? 'toast-success' : ''}`;
  el.textContent = String(message || '');
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .25s';
    setTimeout(() => el.remove(), 260);
  }, duration);
}

function inlineMd(raw) {
  let s = esc(raw);
  const tokens = [];
  const stash = (html) => {
    tokens.push(html);
    return `\u0001${tokens.length - 1}\u0001`;
  };

  // 先规范化类似 [来源:[MA...] [MA...]] 的包裹
  s = s.replace(/\[\[?来源[:：]\s*((?:\[[A-Z0-9]+\]\s*)+)\]\]?/gi, '$1');
  s = s.replace(/\(\s*来源[:：]\s*((?:\[[A-Z0-9]+\]\s*)+)\s*\)/gi, '（$1）');
  s = s.replace(/\[来源:\s*((?:\[[A-Z0-9]+\]\s*)+)\]/gi, '$1');

  s = s.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${code}</code>`));
  s = s.replace(/\[((?:MA\d{6}|UM[A-Z0-9]+))\]/g, (_, id) =>
    stash(`<button type="button" class="cite-chip" data-action="open-citation" data-mid="${id}" title="点击查看原消息与上下文">${id}</button>`),
  );
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s（(])_([^_\n]+)_(?=$|[\s，。：；！？）)\]]|[\u0001])/g, '$1<em>$2</em>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  s = s.replace(/\u0001(\d+)\u0001/g, (_, idx) => tokens[Number(idx)]);
  return s;
}

export function renderMarkdown(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      const buf = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) buf.push(lines[i++]);
      i += 1;
      out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    if (!trimmed) { i += 1; continue; }

    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      const headerCells = trimmed.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
        i += 1;
      }
      out.push(
        `<div class="table-wrap"><table class="data-table"><thead><tr>${headerCells.map((h) => `<th>${inlineMd(h)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${headerCells.map((_, idx) => `<td>${inlineMd(r[idx] || '')}</td>`).join('')}</tr>`)
          .join('')}</tbody></table></div>`,
      );
      continue;
    }

    const h = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      const lvl = Math.min(h[1].length, 3);
      out.push(`<h${lvl}>${inlineMd(h[2])}</h${lvl}>`);
      i += 1;
      continue;
    }
    if (/^---+$/.test(trimmed)) { out.push('<hr>'); i += 1; continue; }

    if (trimmed.startsWith('>')) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        buf.push(inlineMd(lines[i].trim().replace(/^>\s?/, '')));
        i += 1;
      }
      out.push(`<blockquote>${buf.join('<br>')}</blockquote>`);
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const item = lines[i].trim().replace(/^[-*]\s+/, '').replace(/^\[ \]\s*/, '');
        items.push(`<li>${inlineMd(item)}</li>`);
        i += 1;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${inlineMd(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|>|[-*]\s|\d+\.\s|\||---+$|```)/.test(lines[i].trim())) {
      para.push(inlineMd(lines[i].trim()));
      i += 1;
    }
    if (para.length) out.push(`<p>${para.join('<br>')}</p>`);
    else i += 1;
  }
  return out.join('\n');
}

export function linkifyCodesPlain(content) {
  return esc(content).replace(/((?:YS|RW|XM)-\d{4}(?:-\d{2})?)/gi, (m) => {
    return `<button type="button" class="cite-chip" data-action="run-code" data-code="${esc(m)}" title="点击分析该业务编号进展" style="font-size:11.5px">${esc(m)}</button>`;
  });
}
