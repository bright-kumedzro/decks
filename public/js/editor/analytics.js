/* The Analytics page for one deck (route /e/<id>/analytics): summary tiles, per-slide charts (hand-written SVG, each with a text
   table for screen readers), the visit list, and one visit's timeline in a dialog. Every string from the server is set with
   textContent. Owner and editors may read; only the owner deletes data.
   renderAnalytics({ root, id, title, role, go, toast, onShare }) */
import { el, api } from './account.js';
import { illo } from './illo.js';
import { createSelect } from '../ui/select.js';
import { confirmDialog } from '../ui/confirm.js';
import { ago } from './home.js';

const RANGES = [{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }, { value: '0', label: 'All time (12 months kept)' }];
const DEVICES = { phone: 'Phone', tablet: 'Tablet', desktop: 'Computer' };
const region = (() => { try { return new Intl.DisplayNames(undefined, { type: 'region' }); } catch { return null; } })();
const place = (c) => (c ? (region?.of(c) || c) : 'Unknown');
export function dur(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); n.append(...kids); return n; };

/* A column chart: one bar per slide. `value(s)` is the height, `label(s)` the text of its tooltip and table cell. */
function columns({ slides, value, fmt, cls, name, summary, caption, width }) {
  const n = slides.length, W = Math.max(width, n * 16 + 40), H = 190, L = 34, B = 24, T = 8, bw = (W - L) / n;
  const max = Math.max(1, ...slides.map(value));
  const g = svg('svg', { class: 'an-svg ' + cls, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': summary });
  g.append(svg('title', {}, summary));
  for (const f of [0, 0.5, 1]) {
    const y = T + (H - T - B) * (1 - f);
    g.append(svg('line', { x1: L, x2: W, y1: y, y2: y, class: 'an-grid' }), svg('text', { x: L - 6, y: y + 4, class: 'an-axis', 'text-anchor': 'end' }, fmt(max * f)));
  }
  const every = Math.ceil(n / Math.floor((W - L) / 36));
  slides.forEach((s, i) => {
    const h = ((H - T - B) * value(s)) / max, x = L + i * bw + bw * 0.16, w = bw * 0.68;
    const bar = svg('rect', { x, y: H - B - h, width: w, height: Math.max(h, value(s) ? 2 : 0), rx: Math.min(4, w / 3), class: 'an-bar' });
    bar.append(svg('title', {}, `Slide ${s.n}${s.title ? ' (' + s.title + ')' : ''}: ${fmt(value(s))}`));
    g.append(bar);
    if (i % every === 0) g.append(svg('text', { x: x + w / 2, y: H - 6, class: 'an-axis', 'text-anchor': 'middle' }, String(s.n)));
  });
  const table = el('table', { class: 'sr' }, el('caption', { text: caption }), el('thead', {}, el('tr', {}, el('th', { text: 'Slide' }), el('th', { text: name }))),
    el('tbody', {}, ...slides.map((s) => el('tr', {}, el('td', { text: `${s.n}${s.title ? ' ' + s.title : ''}` }), el('td', { text: fmt(value(s)) })))));
  return el('figure', { class: 'an-fig' }, g, table);
}

export async function renderAnalytics({ root, id, title, role, go, toast, onShare }) {
  const cw = Math.min(root.clientWidth || 900, 1120), chartW = Math.round(cw > 900 ? (cw - 12) / 2 - 38 : cw - 38);
  const owner = role === 'owner';
  let days = '30', data = null, more = null;
  const back = el('a', { class: 'btn ghost sm', href: `/e/${id}`, id: 'an-back', text: '‹ Back to the deck', onclick: (e) => { if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); go(`/e/${id}`); } } });
  const pro = el('span', { class: 'pro-badge', text: 'Pro soon' });
  const join = el('button', { class: 'btn sm', type: 'button', id: 'an-pro', text: 'Join the Pro list' });
  const joined = el('span', { class: 'muted small', id: 'an-listed', text: "You're on the list", hidden: true });
  join.onclick = async () => {
    join.disabled = true;
    try { await api('POST', '/api/decks/waitlist', {}); join.hidden = true; joined.hidden = false; toast?.("You're on the list"); } catch { join.disabled = false; toast?.('Could not join the list. Try again.'); }
  };
  const rangeSel = createSelect({ options: RANGES, value: days, label: 'Time range', id: 'an-range', className: 'sm', onChange: (v) => { days = v; load(); } });
  const head = el('div', { class: 'home-head an-head' }, el('div', { class: 'an-t' }, back, el('h1', { id: 'an-h', text: 'Analytics' }), el('p', { class: 'muted', id: 'an-sub', text: title || '' })),
    el('div', { class: 'home-acts an-acts' }, pro, join, joined, rangeSel.el));
  const body = el('div', { id: 'an-body', 'aria-live': 'polite' });
  root.replaceChildren(el('div', { class: 'home-in an' }, head, body));
  document.title = `Analytics · ${title || 'Deck'} · Decks`;

  const tile = (label, value, id) => el('div', { class: 'an-tile', id }, el('span', { class: 'an-v', text: value }), el('span', { class: 'an-l', text: label }));
  function paint() {
    const t = data.tiles;
    if (!t.opens && !data.visits.length) {
      body.replaceChildren(el('div', { class: 'dempty an-empty', id: 'an-empty' }, illo('empty-decks', 220, 143), el('p', { class: 'dempty-h', text: 'No views yet' }),
        el('p', { class: 'muted', text: 'Share the link to see who opens it, which slides they spend time on, and where they stop.' }),
        owner ? el('p', { class: 'drop-actions' }, el('button', { class: 'btn primary', type: 'button', id: 'an-share', text: 'Share this deck', onclick: () => onShare?.() })) : null));
      return;
    }
    const tiles = el('div', { class: 'an-tiles', id: 'an-tiles' }, tile('Opens', String(t.opens), 'at-opens'), tile('Unique viewers', String(t.viewers), 'at-viewers'),
      tile('Median time', dur(t.medianMs), 'at-median'), tile('Reached the last slide', `${t.completion}%`, 'at-completion'));
    const slides = data.chart;
    const reach = el('section', { class: 'an-card', 'aria-labelledby': 'an-reach-h' }, el('h2', { id: 'an-reach-h', text: 'Who stayed' }),
      el('p', { class: 'muted small', text: 'How many opens reached each slide. Where the bars fall away is where people stopped.' }),
      columns({ slides, value: (s) => s.reached, fmt: (v) => String(Math.round(v)), cls: 'a', width: chartW, name: 'Opens that reached it', caption: 'Opens that reached each slide', summary: `Opens that reached each slide: ${slides.map((s) => `slide ${s.n} ${s.reached}`).join(', ')}.` }));
    const time = el('section', { class: 'an-card', 'aria-labelledby': 'an-time-h' }, el('h2', { id: 'an-time-h', text: 'Time on each slide' }),
      el('p', { class: 'muted small', text: 'Average time among the people who reached the slide.' }),
      columns({ slides, value: (s) => s.avgMs, fmt: (v) => dur(v), cls: 'b', width: chartW, name: 'Average time', caption: 'Average time on each slide', summary: `Average time on each slide: ${slides.map((s) => `slide ${s.n} ${dur(s.avgMs)}`).join(', ')}.` }));
    const rows = data.visits.map(visitRow);
    const list = el('table', { class: 'an-visits', id: 'an-visits' }, el('caption', { class: 'sr', text: 'Visits, newest first' }),
      el('thead', {}, el('tr', {}, ...['Viewer', 'Link', 'Country', 'Device', 'When', 'Time', 'Got to'].map((h) => el('th', { scope: 'col', text: h })))), el('tbody', {}, ...rows));
    const moreBtn = more ? el('p', { class: 'drop-actions' }, el('button', { class: 'btn', type: 'button', id: 'an-more', text: 'Show older visits', onclick: loadMore })) : null;
    body.replaceChildren(...[tiles, el('div', { class: 'an-grid2' }, reach, time), el('section', { class: 'an-card', 'aria-labelledby': 'an-v-h' }, el('h2', { id: 'an-v-h', text: 'Visits' }),
      el('p', { class: 'muted small', text: 'Select a visit to see it slide by slide. Viewers are anonymous unless they typed an email ("entered email") or were invited.' }), list, moreBtn),
      owner ? el('p', { class: 'muted small an-foot' }, el('button', { class: 'btn ghost sm danger', type: 'button', id: 'an-wipe', text: 'Delete all analytics for this deck', onclick: wipe })) : null].filter(Boolean));
  }
  function visitRow(v) {
    const open = () => timeline(v.id);
    const name = el('button', { class: 'an-who', type: 'button', onclick: open, 'aria-label': `Open the visit by ${v.label}${v.email ? ' (' + v.email + ')' : ''}` }, el('span', { class: 'an-nm' }, el('b', { text: v.label }), v.email ? el('small', { class: 'an-em', text: v.email }) : null), v.kind === 'entered' ? el('span', { class: 'an-tag', text: 'entered email' }) : v.kind === 'account' ? el('span', { class: 'an-tag', text: 'invited' }) : null);
    return el('tr', { class: 'an-row', 'data-id': v.id }, el('td', { 'data-l': 'Viewer' }, name), el('td', { 'data-l': 'Link', text: v.link || 'Anyone with the link' }), el('td', { 'data-l': 'Country', text: place(v.country) }),
      el('td', { 'data-l': 'Device', text: DEVICES[v.device] || '' }), el('td', { 'data-l': 'When', text: ago(Date.parse(v.at)) }), el('td', { 'data-l': 'Time', text: dur(v.ms) }), el('td', { 'data-l': 'Got to', text: `${v.reached} of ${v.of}` }));
  }
  async function load() {
    body.replaceChildren(el('p', { class: 'muted', text: 'Loading…' }));
    try { data = await api('GET', `/api/decks/${id}/analytics?days=${days}`); more = data.more; if (data.pro.listed) { join.hidden = true; joined.hidden = false; } paint(); }
    catch (e) { body.replaceChildren(el('p', { class: 'err', role: 'alert', text: e.status === 403 ? 'Only the owner and editors can see analytics.' : 'Could not load analytics. Try again.' })); }
  }
  async function loadMore() {
    try { const r = await api('GET', `/api/decks/${id}/analytics?days=${days}&before=${encodeURIComponent(more)}`); data.visits.push(...r.visits); more = r.more; paint(); } catch { toast?.('Could not load more.'); }
  }
  async function wipe() {
    if (!(await confirmDialog({ title: 'Delete all analytics for this deck?', message: 'Every visit and its timeline is removed for good. Links and settings stay.', confirm: 'Delete analytics' }))) return;
    try { await api('DELETE', `/api/decks/${id}/analytics`); toast?.('Analytics deleted'); load(); } catch { toast?.('Could not delete.'); }
  }
  async function timeline(vid) {
    let v; try { v = await api('GET', `/api/decks/${id}/analytics/visit/${vid}`); } catch { toast?.('Could not load that visit.'); return; }
    const d = el('dialog', { class: 'dlg wide an-dlg', id: 'an-visit', 'aria-labelledby': 'anv-h' });
    const max = Math.max(1, ...v.steps.map((s) => s.ms));
    const steps = v.steps.length ? el('ol', { class: 'an-steps' }, ...v.steps.map((s) => el('li', {}, el('span', { class: 'an-sn', text: `Slide ${s.n}${s.removed ? ' (removed)' : ''}` }), el('span', { class: 'an-sb', 'aria-hidden': 'true' }, el('i', { style: `width:${Math.max(2, (s.ms / max) * 100)}%` })), el('span', { class: 'an-ss', text: dur(s.ms) }))))
      : el('p', { class: 'muted', text: 'No slide time was recorded for this visit.' });
    const meta = [v.link || 'Anyone with the link', place(v.country), DEVICES[v.device], ago(Date.parse(v.at)), `${dur(v.ms)} · got to slide ${v.reached} of ${v.of}`].filter(Boolean).join(' · ');
    const acts = el('div', { class: 'dlg-actions' }, owner ? el('button', { class: 'btn danger', type: 'button', id: 'anv-del', text: "Delete this viewer's data", onclick: async () => {
      if (!(await confirmDialog({ title: `Delete data for ${v.label}?`, message: 'All visits from this browser on this deck are removed.', confirm: 'Delete' }))) return;
      try { await api('DELETE', `/api/decks/${id}/analytics/viewer/${v.viewer}`); d.close(); toast?.('Viewer data deleted'); load(); } catch { toast?.('Could not delete.'); }
    } }) : null, el('button', { class: 'btn primary', type: 'button', id: 'anv-close', text: 'Close', onclick: () => d.close() }));
    d.append(el('h2', { id: 'anv-h', text: v.label }), v.email ? el('p', { class: 'muted small an-em', text: v.email }) : null, el('p', { class: 'muted small', text: meta }), steps, acts);
    d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal();
  }
  await load();
}
