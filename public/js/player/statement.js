/* Statement slides: big type on a colour, one line per advance. Drawn two ways from the same layout rules:
   as DOM (animated, selectable) while presenting, and onto a canvas (for transitions and thumbnails).
   Layout: block 80% wide, font size = SIZE% of the stage height, line height 1.1, 0.32em between lines, centred vertically.
   *word* in a line is shown in the accent colour. */
import { FONTS } from './themes.js';

export const SIZES = { m: 7, l: 10.5, xl: 15 };
const GAP = 0.32, LH = 1.1;

export function words(line) {
  const out = []; let acc = false;
  String(line).split('*').forEach((chunk, i) => {
    if (i > 0) acc = !acc;
    chunk.split(/\s+/).filter(Boolean).forEach((w) => out.push({ w, acc }));
  });
  return out;
}

export function statementEl(slide, theme) {
  const el = document.createElement('div');
  el.className = 'dk-st dk-' + (slide.align === 'center' ? 'c' : 'l');
  el.style.cssText = `background:${theme.bg};color:${theme.ink};--ac:${theme.accent};font-family:"${theme.font}",system-ui,sans-serif;font-weight:${FONTS[theme.font]?.weight || 700};font-size:calc(var(--u) * ${SIZES[slide.size] || SIZES.l})`;
  const box = document.createElement('div'); box.className = 'dk-stb';
  for (const l of slide.lines || []) {
    const d = document.createElement('div'); d.className = 'dk-ln';
    words(l).forEach((o, i, a) => {
      const s = document.createElement('span'); if (o.acc) s.className = 'ac';
      s.textContent = o.w + (i < a.length - 1 ? ' ' : '');
      d.appendChild(s);
    });
    box.appendChild(d);
  }
  el.appendChild(box);
  return el;
}

/* Paint a statement slide on a canvas. `shown` lines are drawn (0 = just the background). */
export function drawStatement(canvas, slide, theme, shown = Infinity) {
  const W = canvas.width, H = canvas.height, c = canvas.getContext('2d');
  c.fillStyle = theme.bg; c.fillRect(0, 0, W, H);
  const lines = slide.lines || [];
  if (!lines.length || shown <= 0) return canvas;
  const fs = (H / 100) * (SIZES[slide.size] || SIZES.l), maxW = W * 0.8, weight = FONTS[theme.font]?.weight || 700;
  c.font = `${weight} ${fs}px "${theme.font}", system-ui, sans-serif`;
  c.textBaseline = 'alphabetic';
  const space = c.measureText(' ').width;
  const blocks = lines.map((l) => {
    const rows = []; let row = [], w = 0;
    for (const o of words(l)) {
      const ww = c.measureText(o.w).width;
      if (row.length && w + space + ww > maxW) { rows.push({ row, w }); row = []; w = 0; }
      w += (row.length ? space : 0) + ww; row.push({ ...o, ww });
    }
    if (row.length) rows.push({ row, w });
    return rows;
  });
  const total = blocks.reduce((n, b) => n + b.length * fs * LH + fs * GAP, 0);
  let y = (H - total) / 2;
  const x0 = slide.align === 'center' ? null : W * 0.1;
  blocks.forEach((rows, bi) => {
    rows.forEach(({ row, w }) => {
      let x = x0 ?? (W - w) / 2;
      const base = y + fs * LH / 2 + fs * 0.34;   // visual middle of the line box
      if (bi < shown) for (const o of row) { c.fillStyle = o.acc ? theme.accent : theme.ink; c.fillText(o.w, x, base); x += o.ww + space; }
      y += fs * LH;
    });
    y += fs * GAP;
  });
  return canvas;
}
