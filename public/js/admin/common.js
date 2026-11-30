/* Shared pieces of the admin dashboard: formatting, small components (tags, tables, pager, field), CSV download, toast. Everything from the server goes in with textContent. */
import { el, api } from '../editor/account.js';
export { el };

const nf = new Intl.NumberFormat();
export const num = (n) => (n == null ? '–' : nf.format(n));
export const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');
export const day = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return ''; } };
export const dayShort = (iso) => { try { return new Date(iso + (String(iso).length === 10 ? 'T00:00:00Z' : '')).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }); } catch { return ''; } };
export const stamp = (iso) => { try { return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
export const dur = (ms) => { const s = Math.round(ms / 1000); if (s < 60) return `${s}s`; const m = Math.floor(s / 60); return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
export const bytes = (n) => (n == null ? '–' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
const rtf = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null;
export function ago(iso) {
  const ms = Date.parse(iso); if (!ms) return '–';
  const s = Math.round((ms - Date.now()) / 1000), a = Math.abs(s);
  if (!rtf) return day(iso);
  if (a < 45) return 'just now';
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), 'day');
  return day(iso);
}
export const METHODS = { email: 'Email code', google: 'Google', passkey: 'Passkey', unknown: 'Not recorded' };
export const methodName = (m) => METHODS[m] || m;
const region = (() => { try { return new Intl.DisplayNames(undefined, { type: 'region' }); } catch { return null; } })();
export const place = (c) => (c ? (region?.of(c) || c) : '');
export const who = (p) => (p ? p.name || p.email || p.label || '' : '');

export const tag = (text, kind = '') => el('span', { class: 'adm-tag ' + kind, text });
export const link = (href, text, extra = {}) => el('a', { href, 'data-r': '', text, ...extra });
export const field = (label, control, cls = '') => el('label', { class: 'field ' + cls }, el('span', { text: label }), control);
export const card = (title, sub, ...kids) => el('section', { class: 'adm-card' }, el('h2', { text: title }), sub ? el('p', { class: 'muted small', text: sub }) : null, ...kids);
export const note = (text) => el('p', { class: 'adm-note', text });
export function tile(label, value, sub = '') { return el('div', { class: 'adm-tile' }, el('span', { class: 'v', text: value }), el('span', { class: 'l', text: label }), sub ? el('span', { class: 's', text: sub }) : null); }
export function kv(rows) { return el('dl', { class: 'adm-kv' }, ...rows.filter(Boolean).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', {}, v instanceof Node ? v : String(v ?? ''))])); }

/* A table with real header cells; a sortable header is a button with aria-sort. cols: [{ label, key?, sort?, num?, wide?, cell(row) -> Node | string }] */
export function table({ caption, cols, rows, sort, dir, onSort, tight = false, id }) {
  const head = el('tr', {}, ...cols.map((c) => {
    const on = c.sort && sort === c.sort;
    const th = el('th', { scope: 'col', class: c.num ? 'num' : '', ...(c.sort ? { 'aria-sort': on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none' } : {}) });
    if (c.sort && onSort) th.append(el('button', { type: 'button', text: c.label, 'aria-label': `Sort by ${c.label}${on ? (dir === 'asc' ? ', now ascending' : ', now descending') : ''}`, onclick: () => onSort(c.sort) })); else th.textContent = c.label;
    return th;
  }));
  const body = rows.map((r) => el('tr', {}, ...cols.map((c, i) => { const v = c.cell(r); return el('td', { class: [c.num ? 'num' : '', c.wide ? 'wide' : ''].join(' ').trim(), ...(i ? { 'data-l': c.label } : {}) }, v instanceof Node || Array.isArray(v) ? v : String(v ?? '')); })));
  return el('div', { class: 'adm-table-wrap' }, el('table', { class: 'adm-table' + (tight ? ' tight' : ''), id }, el('caption', { class: 'sr', text: caption }), el('thead', {}, head), el('tbody', {}, ...body)));
}

export function pager({ page, pageSize, total, onPage, what = 'people' }) {
  const last = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0, to = Math.min(total, page * pageSize);
  return el('nav', { class: 'adm-pager', 'aria-label': 'Pages' }, el('span', { class: 'adm-count', role: 'status', text: total ? `${num(from)}–${num(to)} of ${num(total)} ${what}` : `No ${what} match` }),
    el('span', { class: 'adm-tags' }, el('button', { class: 'btn sm', type: 'button', text: '‹ Previous', disabled: page <= 1, onclick: () => onPage(page - 1) }), el('span', { class: 'muted small', text: `Page ${page} of ${last}` }), el('button', { class: 'btn sm', type: 'button', text: 'Next ›', disabled: page >= last, onclick: () => onPage(page + 1) })));
}

export const empty = (text) => el('p', { class: 'adm-state', text });

let toastT = 0;
export function toast(msg) {
  const t = document.getElementById('adm-toast'); if (!t) return;
  t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3200);
}
/* hand a text file to the browser */
export function saveText(filename, text, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a', { href: url, download: filename }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
}
export const qs = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== '' && v != null) p.set(k, String(v)); const s = p.toString(); return s ? '?' + s : ''; };
export const debounce = (f, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };
export { api };

/* the plain-language name of a security-log action */
const AREA = { auth: 'Sign-in', account: 'Account', passkey: 'Passkey', deck: 'Deck', share: 'Sharing', link: 'Link', analytics: 'Analytics', settings: 'Settings', pro: 'Pro list', viewer: 'Viewer', admin: 'Admin' };
export function actionName(a) {
  const [area, ...rest] = String(a).split('.');
  return `${AREA[area] || area} · ${rest.join(' ').replace(/_/g, ' ')}`;
}
export const detailText = (d) => Object.entries(d || {}).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(', ');
