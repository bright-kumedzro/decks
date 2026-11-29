/* The eight focus kinds that draw or place something of their own: click, pulse, underline, strike, box, note, stamp and countup,
   plus the small DOM / SVG helpers shared with focus.js. Loaded together with focus.js (on demand, only for slides that use a focus
   kind). Text from the deck (a note, a stamp, a count-up's prefix and suffix) only ever goes in with textContent; the numbers and colours
   used here passed the validator. Every mark is a factory (step, k, ctx) -> { el, layout?(W, H), set?(on, instant), say(), stop?() }:
   - layout runs when the stage has a size (and again on resize): things that need pixels (a note finding room, a stamp fitting the box).
   - set runs when the step comes on or goes off (the count-up counts); say() is what a screen reader announces for the step. */
/* the styles of these marks load with this module (a slide that uses none of them never downloads them) */
await new Promise((done) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = new URL('../../css/marks.css', import.meta.url).href; l.onload = l.onerror = done; document.head.appendChild(l); });
const NS = 'http://www.w3.org/2000/svg';
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const VW = 1600, VH = 900;   // the SVG's own coordinate space (the stage is 16:9, the svg stretches to it)
export const box = (el, r, pad = 0) => {
  el.style.left = (r.x - pad) * 100 + '%'; el.style.top = (r.y - pad) * 100 + '%';
  el.style.width = (r.w + pad * 2) * 100 + '%'; el.style.height = (r.h + pad * 2) * 100 + '%';
};
export const div = (cls) => { const d = document.createElement('div'); d.className = cls; return d; };
export const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
export const rng = (seed) => { let t = (seed * 2654435761) >>> 0; return () => { t = (t + 0x6d2b79f5) >>> 0; let x = Math.imul(t ^ (t >>> 15), 1 | t); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; };
const fx = (n) => n.toFixed(1);
const svgBox = (cls) => svgEl('svg', { class: 'dk-svg ' + cls, viewBox: `0 0 ${VW} ${VH}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
const ink = (d, cls) => svgEl('path', { d, pathLength: '1', class: cls });

/* A smooth hand-drawn path through points (quadratic curves between midpoints, like the circle's). */
function smooth(pts) {
  let d = `M${fx(pts[0][0])} ${fx(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) d += `Q${fx(pts[i][0])} ${fx(pts[i][1])} ${fx((pts[i][0] + pts[i + 1][0]) / 2)} ${fx((pts[i][1] + pts[i + 1][1]) / 2)}`;
  const e = pts[pts.length - 1]; return d + `L${fx(e[0])} ${fx(e[1])}`;
}
/* A marker stroke from A to B: a few wobbling points along the line and a tiny overshoot at the end. */
function stroke(a, b, seed, amp = 5) {
  const rand = rng(seed), len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, n = Math.max(3, Math.round(len / 110)), pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, w = (rand() - 0.5) * 2 * amp * (i && i < n ? 1 : 0.4), over = i === n ? 10 + rand() * 8 : 0;
    pts.push([clamp(a[0] + (b[0] - a[0]) * t - uy * w + ux * over, 4, VW - 4), clamp(a[1] + (b[1] - a[1]) * t + ux * w + uy * over, 4, VH - 4)]);
  }
  return smooth(pts);
}
/* A hand-drawn rectangle in one go: the four sides slightly bent, the corners a little off, and the pen runs past where it started. */
function roughBox(r, seed) {
  const rand = rng(seed + 3), pad = 14, x0 = r.x * VW - pad, y0 = r.y * VH - pad * 0.8, x1 = (r.x + r.w) * VW + pad, y1 = (r.y + r.h) * VH + pad * 0.8, j = () => (rand() - 0.5) * 10;
  const c = [[x0 + j(), y0 + j()], [x1 + j(), y0 + j()], [x1 + j(), y1 + j()], [x0 + j(), y1 + j()]].map(([x, y]) => [clamp(x, 4, VW - 4), clamp(y, 4, VH - 4)]);
  const side = (p, q) => { const m = [(p[0] + q[0]) / 2 + j() * 0.9, (p[1] + q[1]) / 2 + j() * 0.9]; return `Q${fx(m[0])} ${fx(m[1])} ${fx(q[0])} ${fx(q[1])}`; };
  const over = [c[0][0] + (c[1][0] - c[0][0]) * 0.07, c[0][1] + 6 + rand() * 4];
  return `M${fx(c[0][0] + 4)} ${fx(c[0][1] + 5)}${side(c[0], c[1])}${side(c[1], c[2])}${side(c[2], c[3])}${side(c[3], c[0])}L${fx(over[0])} ${fx(over[1])}`;
}

const drawn = (r, k, cls, paths) => {
  const s = svgBox(cls); for (const [d, c] of paths(r, k)) s.appendChild(ink(d, c));
  return { el: s };
};

/* A cleared box in which the number is the only thing: the formatted number, with the prefix and suffix. */
const place = (el, W, H, cx, cy, w, h, m) => { el.style.left = clamp(cx, w / 2 + m, W - w / 2 - m) + 'px'; el.style.top = clamp(cy, h / 2 + m, H - h / 2 - m) + 'px'; };

export const MARKS = {
  /* a cursor glides to the middle of the box, presses, and a ripple spreads */
  click(st) {
    const r = st.rect, cx = r.x + r.w / 2, cy = r.y + r.h / 2, w = div('dk-ck');
    w.style.left = cx * 100 + '%'; w.style.top = cy * 100 + '%'; w.style.setProperty('--sx', cx > 0.5 ? -15 : 15); w.style.setProperty('--sy', cy > 0.5 ? -9 : 9);
    const cur = svgEl('svg', { class: 'dk-ck-c', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    cur.appendChild(svgEl('path', { d: 'M5 3v16l4.2-3.8 2.8 6.3 2.6-1.2-2.8-6.2H18z' }));
    w.append(div('dk-ck-r'), div('dk-ck-r dk-ck-r2'), div('dk-ck-d'), cur);
    return { el: w };
  },
  /* a radar ping: rings expand from the box and fade, a few times, then it settles to a soft outline */
  pulse(st) {
    const w = div('dk-pl'); box(w, st.rect, 0.003);
    w.append(div('dk-pl-g'), div('dk-pl-o'));
    for (let i = 0; i < 3; i++) { const p = div('dk-pl-r'); p.style.setProperty('--d', i * 0.3 + 's'); w.appendChild(p); }
    return { el: w };
  },
  /* a marker line draws itself along the bottom edge */
  underline: (st, k) => drawn(st.rect, k, 'dk-mk', (r, k) => {
    const y = (r.y + r.h) * VH + 12, a = [r.x * VW - 6, y + 2], b = [(r.x + r.w) * VW + 8, y - 4 - (k % 2) * 3];
    return [[stroke([a[0] + 4, a[1] + 7], [b[0] - 6, b[1] + 6], k + 21, 3), 'dk-ink dk-ink2'], [stroke(a, b, k + 7, 4), 'dk-ink']];
  }),
  /* a line strikes through the middle: "not this", "the old price" */
  strike: (st, k) => drawn(st.rect, k, 'dk-mk dk-red', (r, k) => {
    const y = (r.y + r.h / 2) * VH, tilt = 7 + (k % 3) * 4, a = [r.x * VW - 12, y + tilt], b = [(r.x + r.w) * VW + 12, y - tilt];
    return [[stroke([a[0] + 6, a[1] + 8], [b[0] - 4, b[1] + 8], k + 13, 3), 'dk-ink dk-ink2'], [stroke(a, b, k + 31, 4), 'dk-ink']];
  }),
  /* a hand-drawn rectangle draws itself around the box (the Circle's sibling) */
  box: (st, k) => drawn(st.rect, k, '', (r, k) => [[roughBox(r, k + 40), 'dk-ink dk-ink2'], [roughBox(r, k), 'dk-ink']]),

  /* a sticky note beside the box (whichever side has room), tied to it by a short leader line */
  note(st) {
    const w = div('dk-nt-w'), tag = div('dk-note'), txt = st.label || 'Note', s = svgEl('svg', { class: 'dk-svg dk-nl', 'aria-hidden': 'true', preserveAspectRatio: 'none' });
    const lead = svgEl('path', { pathLength: '1', class: 'dk-ink dk-yel' }), dot = svgEl('circle', { class: 'dk-nd', r: 7 });
    s.append(lead, dot); box(w.appendChild(div('dk-nb')), st.rect, 0.004);
    tag.textContent = txt; w.append(s, tag); w.setAttribute('aria-hidden', 'true');   // announced by the player's live region instead
    const rot = ((st.rect.x * 7 + st.rect.y * 13) % 1) > 0.5 ? 1.6 : -1.8; tag.style.setProperty('--rot', rot + 'deg');
    return {
      el: w, say: () => txt,
      layout(W, H) {
        const r = st.rect, bx = r.x * W, by = r.y * H, bw = r.w * W, bh = r.h * H, g = H * 0.05, m = H * 0.03;
        tag.style.width = Math.round(clamp(W * 0.2, 130, W * 0.3)) + 'px';
        const nw = tag.offsetWidth, nh = tag.offsetHeight;
        const room = { r: W - bx - bw - nw - g, l: bx - nw - g, d: H - by - bh - nh - g, u: by - nh - g };
        const side = ['r', 'l', 'd', 'u'].sort((a, b) => room[b] - room[a])[0], cx = bx + bw / 2, cy = by + bh / 2;
        let nx, ny;
        if (side === 'r') { nx = bx + bw + g; ny = cy - nh / 2; } else if (side === 'l') { nx = bx - g - nw; ny = cy - nh / 2; }
        else if (side === 'd') { nx = cx - nw / 2; ny = by + bh + g; } else { nx = cx - nw / 2; ny = by - g - nh; }
        nx = clamp(nx, m, W - nw - m); ny = clamp(ny, m, H - nh - m);
        tag.style.left = nx + 'px'; tag.style.top = ny + 'px';
        tag.style.setProperty('--dx', (side === 'r' ? 1 : side === 'l' ? -1 : 0) * H * 0.04 + 'px'); tag.style.setProperty('--dy', (side === 'd' ? 1 : side === 'u' ? -1 : 0) * H * 0.04 + 'px');
        // the leader runs from the nearest edge of the box to the facing edge of the note
        const nc = [nx + nw / 2, ny + nh / 2];
        const e = side === 'r' ? [bx + bw, clamp(nc[1], by + bh * 0.2, by + bh * 0.8)] : side === 'l' ? [bx, clamp(nc[1], by + bh * 0.2, by + bh * 0.8)] : side === 'd' ? [clamp(nc[0], bx + bw * 0.2, bx + bw * 0.8), by + bh] : [clamp(nc[0], bx + bw * 0.2, bx + bw * 0.8), by];
        const f = side === 'r' ? [nx, clamp(e[1], ny + 8, ny + nh - 8)] : side === 'l' ? [nx + nw, clamp(e[1], ny + 8, ny + nh - 8)] : side === 'd' ? [clamp(e[0], nx + 8, nx + nw - 8), ny] : [clamp(e[0], nx + 8, nx + nw - 8), ny + nh];
        const len = Math.hypot(f[0] - e[0], f[1] - e[1]), bend = Math.min(len * 0.22, 26) * (side === 'l' || side === 'u' ? -1 : 1), mx = (e[0] + f[0]) / 2, my = (e[1] + f[1]) / 2;
        const q = [mx - ((f[1] - e[1]) / (len || 1)) * bend, my + ((f[0] - e[0]) / (len || 1)) * bend];
        s.setAttribute('viewBox', `0 0 ${W} ${H}`);
        lead.setAttribute('d', `M${fx(e[0])} ${fx(e[1])}Q${fx(q[0])} ${fx(q[1])} ${fx(f[0])} ${fx(f[1])}`);
        dot.setAttribute('cx', fx(e[0])); dot.setAttribute('cy', fx(e[1]));
        w.classList.toggle('dk-tight', len < 14);   // no room to tie them together: the note just sits against the box
      },
    };
  },

  /* a rubber stamp slams onto the box: custom text, a slight tilt, an uneven ink */
  stamp(st, k) {
    const txt = (st.label || 'Approved').slice(0, 24), w = div('dk-stamp'), t = div('dk-stamp-t');
    t.textContent = txt; w.appendChild(t); w.setAttribute('aria-hidden', 'true'); w.style.setProperty('--rot', [-7, 4, -4, 6][k % 4] + 'deg');
    return {
      el: w, say: () => txt,
      layout(W, H) {
        const r = st.rect, fs = clamp(Math.min(r.h * H * 0.5, (r.w * W * 0.8) / (txt.length * 0.68 + 1.4)), H * 0.05, H * 0.2);
        w.style.fontSize = fs + 'px';
        place(w, W, H, (r.x + r.w / 2) * W, (r.y + r.h / 2) * H, w.offsetWidth, w.offsetHeight, H * 0.02);
      },
    };
  },

  /* a big number counts up over the box: from -> to, eased, the time depends on how far it goes */
  countup(st) {
    const c = st.count || {}, from = c.from ?? 0, to = c.to ?? 100, dec = c.decimals ?? 0, pre = c.prefix || '', suf = c.suffix || '';
    const nf = new Intl.NumberFormat(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
    const w = div('dk-cu'), card = div('dk-cu-c'), p = div('dk-cu-p'), n = div('dk-cu-n'), x = div('dk-cu-s');
    p.textContent = pre; x.textContent = suf; card.append(p, n, x); w.appendChild(card); box(w, st.rect); w.setAttribute('aria-hidden', 'true');   // only the final value is announced (live region)
    const final = `${pre}${nf.format(to)}${suf}`, ms = clamp(1100 + 180 * Math.log10(Math.abs(to - from) + 1), 1100, 2300);
    let raf = 0, was = false;
    const show = (v) => { n.textContent = nf.format(v); };
    show(to);
    const stop = () => { cancelAnimationFrame(raf); raf = 0; };
    return {
      el: w, say: () => final, stop,
      layout(W, H) {
        const r = st.rect, len = final.length, fs = clamp(Math.min(r.h * H * 0.66, (r.w * W * 0.92) / (len * 0.6 + 1.2)), H * 0.06, H * 0.3);
        card.style.fontSize = fs + 'px'; card.style.minWidth = '';
        if (!raf) { show(to); card.style.minWidth = card.offsetWidth + 'px'; }
      },
      set(on, instant) {
        if (on === was) return; was = on; stop();
        if (!on) return;
        if (instant || w.closest('.dk-fs-rm')) { show(to); return; }
        show(from); const t0 = performance.now();
        const tick = (t) => {
          if (!w.isConnected) return;
          const u = Math.min(1, (t - t0) / ms); show(from + (to - from) * (1 - Math.pow(1 - u, 4)));
          raf = u < 1 ? requestAnimationFrame(tick) : 0;
        };
        raf = requestAnimationFrame(tick);
      },
    };
  },
};
