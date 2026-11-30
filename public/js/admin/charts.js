/* Hand-written charts for the admin dashboard. Every chart is an SVG with a text alternative (role="img" and an aria-label that says the numbers) and a table for screen readers
   (class "sr"); colours are the colour-blind-safe pair from the tokens (--an-a blue, --an-b orange) plus --an-c (green), the same in light and dark, and every bar is also named in text. */
import { el, num, dayShort } from './common.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); n.append(...kids); return n; };

/* bars: [{ label, value }]; fmtLabel(label) shortens the axis text; unit is the word in the table. */
export function bars({ data, cls = 'a', summary, caption, unit = 'People', fmtLabel = (x) => x, fmt = (v) => num(Math.round(v)), height = 170 }) {
  const n = data.length, W = 640, H = height, L = 34, B = 24, T = 14, bw = (W - L) / Math.max(1, n);
  const max = Math.max(2, ...data.map((d) => d.value));
  const g = svg('svg', { class: 'adm-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': summary });
  g.append(svg('title', {}, summary));
  for (const f of [0, 0.5, 1]) { const y = T + (H - T - B) * (1 - f); g.append(svg('line', { x1: L, x2: W, y1: y, y2: y, class: 'grid' }), svg('text', { x: L - 6, y: y + 4, class: 'axis', 'text-anchor': 'end' }, fmt(max * f))); }
  const every = Math.ceil(n / Math.max(1, Math.floor((W - L) / 54)));
  data.forEach((d, i) => {
    const h = ((H - T - B) * d.value) / max, w = bw * 0.66, x = L + i * bw + (bw - w) / 2;
    const bar = svg('rect', { x, y: H - B - h, width: w, height: Math.max(h, d.value ? 2 : 0), rx: Math.min(4, w / 3), class: 'bar ' + cls });
    bar.append(svg('title', {}, `${fmtLabel(d.label)}: ${fmt(d.value)}`));
    g.append(bar);
    if (n <= 14 && d.value) g.append(svg('text', { x: x + w / 2, y: H - B - h - 4, class: 'val', 'text-anchor': 'middle' }, fmt(d.value)));
    if (i % every === 0) g.append(svg('text', { x: x + w / 2, y: H - 6, class: 'axis', 'text-anchor': 'middle' }, fmtLabel(d.label)));
  });
  const table = el('table', { class: 'sr' }, el('caption', { text: caption }), el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Period' }), el('th', { scope: 'col', text: unit }))),
    el('tbody', {}, ...data.map((d) => el('tr', {}, el('td', { text: fmtLabel(d.label) }), el('td', { text: fmt(d.value) })))));
  return el('figure', { class: 'adm-fig' }, g, table);
}
export const weekBars = (data, opts) => bars({ data: data.map((d) => ({ label: d.week, value: d.n ?? d.value })), fmtLabel: (w) => dayShort(w), ...opts });

/* one bar split into named parts: parts [{ label, value, cls }] */
export function stacked({ parts, summary, unit = 'People' }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  const bar = el('div', { class: 'adm-stack', role: 'img', 'aria-label': summary }, ...parts.filter((p) => p.value).map((p) => el('i', { class: p.cls, style: `flex:${p.value}`, title: `${p.label}: ${num(p.value)}` })));
  const list = el('ul', { class: 'adm-legend' }, ...parts.map((p) => el('li', {}, el('span', { class: 'sw ' + p.cls, 'aria-hidden': 'true' }), el('span', { text: p.label }), el('b', { text: `${num(p.value)}${total ? ` · ${Math.round((p.value / total) * 100)}%` : ''}` }))));
  return el('figure', { class: 'adm-fig' }, total ? bar : null, list, el('figcaption', { class: 'sr', text: `${unit}: ${summary}` }));
}
