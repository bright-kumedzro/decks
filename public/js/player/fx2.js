/* The lightweight transitions: push, slide over, wipe, zoom in/out, flip, cube, iris, blinds, pixel dissolve. Plain CSS transforms,
   clip-paths and one 2D canvas, no WebGL, so they run everywhere. Loaded only when a deck uses one of them.
   create(host, { effect, direction, from, to }) returns { ready, progress(p), destroy() } like a Reveal effect, so the player
   drives both the same way. `from` and `to` are <img> or <canvas> elements (the old and the new slide). */
const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const clamp01 = (p) => Math.min(1, Math.max(0, p));

function layer(src, cls = '') {
  const w = document.createElement('div'); w.className = 'dk-xl ' + cls;
  const el = src instanceof HTMLCanvasElement ? src : src.cloneNode();
  el.className = 'dk-fxfade'; w.appendChild(el);
  return w;
}

/* A seeded shuffle, so the pixel dissolve looks the same every time. */
function shuffled(n, seed = 7) {
  const a = Array.from({ length: n }, (_, i) => i);
  let t = seed >>> 0;
  const rnd = () => { t = (t + 0x6d2b79f5) >>> 0; let x = Math.imul(t ^ (t >>> 15), 1 | t); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const BANDS = 8;
const inset = (d, q) => ({ l: `inset(0 0 0 ${q}%)`, r: `inset(0 ${q}% 0 0)`, u: `inset(${q}% 0 0 0)`, d: `inset(0 0 ${q}% 0)` })[d];
const move = (d, q) => ({ l: `translate(${q}%,0)`, r: `translate(${-q}%,0)`, u: `translate(0,${q}%)`, d: `translate(0,${-q}%)` })[d];   // q = 100 puts the layer one full step behind its direction of travel

/* effect -> (a, b, host, dir, root) => progress function. a = the slide leaving, b = the slide arriving. */
const DRIVERS = {
  push: (a, b, h, d) => (p) => { a.style.transform = move(d, -p * 100); b.style.transform = move(d, (1 - p) * 100); },
  slideover: (a, b, h, d) => (p) => { b.style.transform = move(d, (1 - p) * 100); a.style.transform = move(d, -p * 18); a.style.filter = `brightness(${1 - 0.5 * p})`; b.style.boxShadow = `0 0 ${60 * (1 - p)}px rgba(0,0,0,.5)`; },
  wipe: (a, b, h, d) => (p) => { b.style.clipPath = inset(d, (1 - p) * 100); },
  zoomin: (a, b) => (p) => { a.style.transform = `scale(${1 + p * 0.7})`; a.style.opacity = String(1 - p); b.style.transform = `scale(${0.88 + 0.12 * p})`; b.style.opacity = String(clamp01(p * 1.4 - 0.2)); },
  zoomout: (a, b) => (p) => { a.style.transform = `scale(${1 - p * 0.35})`; a.style.opacity = String(1 - p); b.style.transform = `scale(${1.6 - 0.6 * p})`; b.style.opacity = String(clamp01(p * 1.4 - 0.2)); },
  flip: (a, b, h, d) => { const ax = d === 'v' ? 'X' : 'Y'; return (p) => { a.style.transform = `rotate${ax}(${-180 * p}deg)`; b.style.transform = `rotate${ax}(${180 - 180 * p}deg)`; }; },
  cube: (a, b, h, d, root) => {
    const W = h.clientWidth || 1000, s = d === 'r' ? -1 : 1;
    a.style.transform = `translateZ(${W / 2}px)`; b.style.transform = `rotateY(${90 * s}deg) translateZ(${W / 2}px)`;
    return (p) => { root.style.transform = `translateZ(${-W / 2}px) rotateY(${-90 * s * p}deg)`; };
  },
  iris: (a, b) => (p) => { b.style.clipPath = `circle(${(p * 72).toFixed(2)}% at 50% 50%)`; },
  blinds: (a, b, h, d) => {
    const W = h.clientWidth || 1000, H = h.clientHeight || 562;
    return (p) => {
      let path = '';
      for (let i = 0; i < BANDS; i++) {
        if (d === 'v') { const w = W / BANDS; path += `M${(i * w).toFixed(1)} 0h${(w * p + 0.5).toFixed(1)}v${H}h${(-(w * p + 0.5)).toFixed(1)}z`; }
        else { const hh = H / BANDS; path += `M0 ${(i * hh).toFixed(1)}h${W}v${(hh * p + 0.5).toFixed(1)}h${-W}z`; }
      }
      b.style.clipPath = p >= 1 ? 'none' : `path('${path}')`;
    };
  },
};

export const EFFECTS = [...Object.keys(DRIVERS), 'pixel'];

/* Pixel dissolve: the new slide arrives as a field of small squares, in a fixed scrambled order. */
function pixel(host, from, to) {
  const W = 960, H = 540, T = 24, cols = W / T, rows = Math.ceil(H / T), total = cols * rows, order = shuffled(total);
  const c = document.createElement('canvas'); c.width = W; c.height = H; c.className = 'dk-fxfade';
  const ctx = c.getContext('2d');
  const paint = (src) => {
    const o = document.createElement('canvas'); o.width = W; o.height = H; const x = o.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
    const sw = src.naturalWidth || src.width || W, sh = src.naturalHeight || src.height || H, k = Math.min(W / sw, H / sh);
    try { x.drawImage(src, (W - sw * k) / 2, (H - sh * k) / 2, sw * k, sh * k); } catch {}
    return o;
  };
  const A = paint(from), B = paint(to);
  ctx.drawImage(A, 0, 0); host.appendChild(c);
  let done = 0;
  return {
    ready: Promise.resolve(),
    progress(p) {
      const n = Math.floor(clamp01(p) * total);
      if (n < done) { ctx.drawImage(A, 0, 0); done = 0; }
      for (; done < n; done++) { const k = order[done], x = (k % cols) * T, y = Math.floor(k / cols) * T; ctx.drawImage(B, x, y, T, T, x, y, T, T); }
      if (p >= 1) ctx.drawImage(B, 0, 0);
    },
    destroy() { c.remove(); },
  };
}

export function create(host, { effect, direction, from, to }) {
  host.replaceChildren();
  if (effect === 'pixel') return pixel(host, from, to);
  const root = document.createElement('div'); root.className = 'dk-xp';
  const a = layer(from), b = layer(to);
  const threeD = effect === 'flip' || effect === 'cube';
  if (threeD) { root.classList.add('dk-3d'); a.classList.add('dk-face'); b.classList.add('dk-face'); }
  // the layers live inside one box (rotated for the cube), so the perspective sits on an outer element
  const outer = document.createElement('div'); outer.className = 'dk-xp' + (threeD ? ' dk-persp' : '');
  outer.appendChild(root); host.appendChild(outer);
  root.append(a, b);
  const d = direction || { flip: 'h', blinds: 'h', cube: 'l' }[effect] || 'l';
  const set = DRIVERS[effect](a, b, host, d, root);
  const hardEase = effect === 'cube' || effect === 'flip' || effect === 'push' || effect === 'slideover' || effect === 'wipe' || effect === 'zoomin' || effect === 'zoomout';
  set(0);
  return {
    ready: Promise.resolve(),
    progress(p) { set(hardEase ? ease(clamp01(p)) : clamp01(p)); },
    destroy() { outer.remove(); },
  };
}
