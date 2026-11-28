/* The focus steps beyond zoom and spotlight: highlight, circle, arrow, blur, reveal and magnify. Loaded on demand, only for slides that
   use one. Everything is drawn as DOM / SVG inside `host` (an absolutely positioned layer over the stage, sized like the slide), from
   the step rectangles (0..1 of the stage). Text is never built from deck data; the only strings used are numbers and colours that
   passed the validator.
   createFocus(host, { reduced, accent, source }) -> { build(steps, tones), update(played, active), layout(), clear(), destroy() }
   - played: how many steps have been played (a reveal step stays uncovered once played); active: index of the step on screen, or -1.
   - update() returns { tail } (where the caption belongs, for an arrow) or null.
   - source() gives the element the magnify lens copies (the slide). */
const NS = 'http://www.w3.org/2000/svg';
export const KINDS = ['highlight', 'circle', 'arrow', 'blur', 'reveal', 'magnify'];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const VW = 1600, VH = 900;   // the SVG's own coordinate space (the stage is 16:9, the svg stretches to it)

const box = (el, r, pad = 0) => {
  el.style.left = (r.x - pad) * 100 + '%'; el.style.top = (r.y - pad) * 100 + '%';
  el.style.width = (r.w + pad * 2) * 100 + '%'; el.style.height = (r.h + pad * 2) * 100 + '%';
};
const div = (cls) => { const d = document.createElement('div'); d.className = cls; return d; };
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const rng = (seed) => { let t = (seed * 2654435761) >>> 0; return () => { t = (t + 0x6d2b79f5) >>> 0; let x = Math.imul(t ^ (t >>> 15), 1 | t); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; };

/* A hand-drawn ellipse around the rectangle: a little more than one turn, uneven radius, a wobbly start and a small overshoot. */
function roughEllipse(r, seed) {
  const rand = rng(seed + 11), cx = (r.x + r.w / 2) * VW, cy = (r.y + r.h / 2) * VH;
  const rx = (r.w * VW) / 2 * 1.16 + 16, ry = (r.h * VH) / 2 * 1.2 + 16;
  const n = 28, turn = 1.09, a0 = -Math.PI * (0.55 + rand() * 0.25), pts = [];
  const wob = [rand() * 6.28, rand() * 6.28];
  for (let i = 0; i <= n; i++) {
    const t = i / n, a = a0 + t * turn * Math.PI * 2;
    const k = 1 + 0.05 * Math.sin(a * 2 + wob[0]) + 0.035 * Math.sin(a * 3 + wob[1]) + (rand() - 0.5) * 0.035 + 0.045 * t;
    pts.push([clamp(cx + Math.cos(a) * rx * k, 4, VW - 4), clamp(cy + Math.sin(a) * ry * k, 4, VH - 4)]);
  }
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) { const m = [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2]; d += `Q${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${m[0].toFixed(1)} ${m[1].toFixed(1)}`; }
  return d;
}

/* A curved arrow that swoops in from the roomiest side. Returns the two paths and the tail (normalised) for the caption. */
function arrowGeometry(r, seed) {
  const rand = rng(seed + 5), cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  const room = { l: r.x, r: 1 - (r.x + r.w), u: r.y * 0.56, d: (1 - r.y - r.h) * 0.56 };
  const side = Object.keys(room).sort((a, b) => room[b] - room[a])[0];
  const off = 0.2 + rand() * 0.04, sway = (rand() - 0.5) * 0.12;
  let tail, head;
  if (side === 'l') { tail = [r.x - off, cy - 0.17 + sway]; head = [r.x - 0.012, cy - Math.min(r.h * 0.18, 0.04)]; }
  else if (side === 'r') { tail = [r.x + r.w + off, cy - 0.17 + sway]; head = [r.x + r.w + 0.012, cy - Math.min(r.h * 0.18, 0.04)]; }
  else if (side === 'u') { tail = [cx - 0.2 + sway, r.y - off * 0.9]; head = [cx - Math.min(r.w * 0.18, 0.05), r.y - 0.016]; }
  else { tail = [cx - 0.2 + sway, r.y + r.h + off * 0.9]; head = [cx - Math.min(r.w * 0.18, 0.05), r.y + r.h + 0.016]; }
  tail = [clamp(tail[0], 0.05, 0.95), clamp(tail[1], 0.07, 0.93)];
  const T = [tail[0] * VW, tail[1] * VH], H = [head[0] * VW, head[1] * VH];
  const mx = (T[0] + H[0]) / 2, my = (T[1] + H[1]) / 2, dx = H[0] - T[0], dy = H[1] - T[1], len = Math.hypot(dx, dy) || 1;
  const bend = (side === 'l' || side === 'u' ? 1 : -1) * len * 0.3;
  const C = [mx - (dy / len) * bend, my + (dx / len) * bend];
  const ang = Math.atan2(H[1] - C[1], H[0] - C[0]), hl = 38;
  const wing = (s) => [H[0] - Math.cos(ang + s * 0.5) * hl, H[1] - Math.sin(ang + s * 0.5) * hl];
  const w1 = wing(1), w2 = wing(-1);
  return {
    shaft: `M${T[0].toFixed(1)} ${T[1].toFixed(1)}Q${C[0].toFixed(1)} ${C[1].toFixed(1)} ${H[0].toFixed(1)} ${H[1].toFixed(1)}`,
    head: `M${w1[0].toFixed(1)} ${w1[1].toFixed(1)}L${H[0].toFixed(1)} ${H[1].toFixed(1)}L${w2[0].toFixed(1)} ${w2[1].toFixed(1)}`,
    tail: { x: tail[0], y: tail[1], side },
  };
}

export function createFocus(host, { reduced = false, accent = '#33adff', source = () => null } = {}) {
  host.classList.add('dk-fs'); host.classList.toggle('dk-fs-rm', !!reduced);
  host.style.setProperty('--hl', /^#[0-9a-fA-F]{6}$/.test(accent) ? accent : '#33adff');
  let items = [], last = { played: 0, active: -1 };

  function build(steps, tones = []) {
    host.replaceChildren(); items = [];
    steps.forEach((st, k) => {
      const r = st.rect; let it = null;
      if (st.kind === 'highlight') {
        const w = div('dk-hl'); box(w, r, 0.008);
        w.append(div('dk-hl-m'), div('dk-hl-n')); host.appendChild(w); it = { el: w, kind: st.kind };
      } else if (st.kind === 'circle') {
        const s = svgEl('svg', { class: 'dk-svg', viewBox: `0 0 ${VW} ${VH}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
        for (const cls of ['dk-ink dk-ink2', 'dk-ink']) { const p = svgEl('path', { d: roughEllipse(r, k + (cls.length > 8 ? 40 : 0)), pathLength: '1', class: cls }); s.appendChild(p); }
        // two strokes: a faint under-stroke, then the main one, drawn a beat later
        host.appendChild(s); it = { el: s, kind: st.kind };
      } else if (st.kind === 'arrow') {
        const g = arrowGeometry(r, k), s = svgEl('svg', { class: 'dk-svg dk-arrow', viewBox: `0 0 ${VW} ${VH}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
        s.append(svgEl('path', { d: g.shaft, pathLength: '1', class: 'dk-ink dk-shaft' }), svgEl('path', { d: g.head, pathLength: '1', class: 'dk-ink dk-ahead' }));
        host.appendChild(s); it = { el: s, kind: st.kind, tail: g.tail };
      } else if (st.kind === 'blur') {
        const b = div('dk-blur'), x1 = r.x * 100, y1 = r.y * 100, x2 = (r.x + r.w) * 100, y2 = (r.y + r.h) * 100;
        b.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1}% ${y1}%, ${x1}% ${y2}%, ${x2}% ${y2}%, ${x2}% ${y1}%, ${x1}% ${y1}%)`;
        host.appendChild(b); it = { el: b, kind: st.kind };
      } else if (st.kind === 'reveal') {
        const c = div('dk-cover'); box(c, r, 0.002); c.style.setProperty('--tone', /^#[0-9a-fA-F]{6}$/.test(tones[k]) ? tones[k] : '#8d939e');
        host.prepend(c); it = { el: c, kind: st.kind };   // covers sit under the other marks
      } else if (st.kind === 'magnify') {
        const lens = div('dk-lens'), inner = div('dk-lensin'); lens.appendChild(inner);
        host.appendChild(lens); it = { el: lens, inner, kind: st.kind, r, filled: false };
      }
      items[k] = it;
    });
    layout();
  }

  /* the lens is sized in pixels (it must stay round and show the slide at its real proportions) */
  function layout() {
    const W = host.clientWidth, H = host.clientHeight; if (!W || !H) return;
    for (const it of items) {
      if (it?.kind !== 'magnify') continue;
      const r = it.r, cx = (r.x + r.w / 2) * W, cy = (r.y + r.h / 2) * H;
      const D = Math.round(clamp(Math.max(r.w * W, r.h * H) * 1.8 + 24, H * 0.24, H * 0.78));
      const lx = clamp(cx - D / 2, 6, W - D - 6), ly = clamp(cy - D / 2, 6, H - D - 6);
      Object.assign(it.el.style, { width: D + 'px', height: D + 'px', left: lx + 'px', top: ly + 'px' });
      Object.assign(it.inner.style, { width: W + 'px', height: H + 'px', left: D / 2 - cx + 'px', top: D / 2 - cy + 'px', transformOrigin: `${cx}px ${cy}px`, transform: 'scale(1.8)' });
    }
  }
  const fillLens = (it) => {
    const src = source();
    if (!src) return;
    const c = src.cloneNode(true); c.removeAttribute('id'); c.setAttribute('aria-hidden', 'true'); c.querySelectorAll?.('[id]').forEach((n) => n.removeAttribute('id'));
    it.inner.replaceChildren(c); it.filled = true;
  };

  function update(played, active, instant = false) {
    last = { played, active };
    let tail = null;
    if (instant) host.classList.add('dk-nt');   // no transitions: the state is simply there (a slide appearing, a resize)
    items.forEach((it, k) => {
      if (!it) return;
      if (it.kind === 'reveal') { it.el.classList.toggle('on', played <= k); return; }   // covered until its step plays
      const on = active === k;
      if (on && it.kind === 'magnify') { layout(); fillLens(it); }
      it.el.classList.toggle('on', on);
      if (on && it.kind === 'arrow') tail = it.tail;
    });
    if (instant) { host.offsetWidth; host.classList.remove('dk-nt'); }
    return tail ? { tail } : null;
  }

  return {
    build, update, layout,
    clear() { host.replaceChildren(); items = []; },
    destroy() { host.replaceChildren(); host.classList.remove('dk-fs', 'dk-fs-rm'); items = []; },
    get state() { return last; },
  };
}

/* The colour a cover should be: the average of a thin band just around each reveal rectangle (so it matches the slide's tone).
   Needs a readable image (same origin, or a store that sends CORS headers); otherwise null and the cover is a neutral grey. */
export async function tones(url, steps) {
  const out = steps.map(() => null);
  if (!steps.some((s) => s.kind === 'reveal')) return out;
  try {
    const im = new Image(); im.crossOrigin = 'anonymous'; im.src = url; await im.decode();
    const W = 96, H = 54, c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, W, H);
    const d = x.getImageData(0, 0, W, H).data;
    steps.forEach((st, k) => {
      if (st.kind !== 'reveal') return;
      const r = st.rect, pad = 0.04; let R = 0, G = 0, B = 0, n = 0;
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        const u = (i + 0.5) / W, v = (j + 0.5) / H;
        const inner = u >= r.x && u <= r.x + r.w && v >= r.y && v <= r.y + r.h;
        const outer = u >= r.x - pad && u <= r.x + r.w + pad && v >= r.y - pad * 1.6 && v <= r.y + r.h + pad * 1.6;
        if (outer && !inner) { const o = (j * W + i) * 4; R += d[o]; G += d[o + 1]; B += d[o + 2]; n++; }
      }
      if (n) out[k] = '#' + [R, G, B].map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('');
    });
  } catch { /* a tainted or unreadable image: neutral grey */ }
  return out;
}
