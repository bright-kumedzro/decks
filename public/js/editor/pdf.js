/* PDF import (editor only). PDF.js (Mozilla) is served from /vendor/pdfjs (npm pdfjs-dist, copied by scripts/vendor.mjs), module
   and worker straight from our own origin, so import works offline and no third-party code runs on this origin. Each page becomes a
   16:9 image (2560 x 1440 by default: sharp on a projector, about half the memory and time of 3840; 1920 on small devices and as
   the fallback for a page that is slow), its link annotations become clickable hotspots, and the biggest text near the top becomes
   the slide title (used as alt text).

   A page that is slow or broken never ends an import: renderResilient() retries it once at 1920 with a longer budget, and if that
   fails too the caller inserts a placeholder slide and carries on. Time limits adapt to the file (a multiple of the median of the
   pages so far, with a generous floor) because a photo-heavy deck can take 10 times longer per page than a text deck. Only a PDF
   that cannot be opened at all stops the import. */
const BASE = '/vendor/pdfjs/';
export const MAX_PAGES = 80;
let lib;

async function load() {
  if (lib) return lib;
  const m = await import(/* @vite-ignore */ BASE + 'pdf.min.mjs');
  m.GlobalWorkerOptions.workerSrc = BASE + 'pdf.worker.min.mjs';   // same origin, so CSP worker-src 'self' is enough (no blob:)
  return (lib = m);
}

const small = () => (navigator.deviceMemory && navigator.deviceMemory <= 4) || matchMedia('(pointer: coarse)').matches;
const safeUrl = (u) => { try { const x = new URL(u); return ['http:', 'https:', 'mailto:'].includes(x.protocol) ? x.href : null; } catch { return null; } };
/* The import's knobs (mutable on purpose: the measurements and tests change them).
   width: full size (null = 2560, or 1920 on small devices); previewWidth: the quick first pass; progressive: preview every page first, then
   upgrade each page to full size in the background; concurrency: PDF.js workers rendering at once ('auto' = 2 when the device can afford it);
   pickFormat: choose WebP or JPEG once per browser by how fast each encodes (WebP q0.8 when it is fast, JPEG q0.82 otherwise). */
export const RENDER = { width: null, previewWidth: 960, progressive: true, concurrency: 'auto', webpQuality: 0.8, jpegQuality: 0.82, pickFormat: true };
export const widthFor = () => RENDER.width || (small() ? 1920 : 2560);
export const concurrencyFor = (file) => {
  if (Number.isInteger(RENDER.concurrency)) return Math.max(1, RENDER.concurrency);
  const cores = navigator.hardwareConcurrency || 2, lowMem = (navigator.deviceMemory && navigator.deviceMemory <= 4) || matchMedia('(pointer: coarse)').matches;
  return lowMem || cores < 4 || (file?.size || 0) > 80 * 1048576 ? 1 : Math.min(2, cores >> 1);   // two copies of the bytes are held: not for huge files or small devices
};
let format = null;   // 'image/webp' | 'image/jpeg', decided on the first encode
async function encode(canvas) {
  const to = (type, q) => new Promise((r) => canvas.toBlob(r, type, q));
  if (!RENDER.pickFormat) { let b = await to('image/webp', RENDER.webpQuality); if (!b || b.type !== 'image/webp') b = await to('image/jpeg', RENDER.jpegQuality); return b; }
  if (!format) {
    const t0 = performance.now(), w = await to('image/webp', RENDER.webpQuality), t1 = performance.now(), j = await to('image/jpeg', RENDER.jpegQuality), t2 = performance.now();
    format = w && w.type === 'image/webp' && (t1 - t0) <= 1.5 * (t2 - t1) + 15 && (!j || w.size <= j.size * 1.1) ? 'image/webp' : 'image/jpeg';
    return format === 'image/webp' ? w : j;
  }
  return to(format, format === 'image/webp' ? RENDER.webpQuality : RENDER.jpegQuality);
}
export const FALLBACK_W = 1920;

function titleOf(items) {
  const rows = new Map();
  for (const it of items) {
    const t = it.str?.trim(); if (!t) continue;
    const size = Math.hypot(it.transform[0], it.transform[1]) || it.height, y = Math.round(it.transform[5] / 4);
    const r = rows.get(y) || { y: it.transform[5], size: 0, parts: [] };
    r.size = Math.max(r.size, size); r.parts.push({ x: it.transform[4], t }); rows.set(y, r);
  }
  const best = [...rows.values()].filter((r) => r.parts.join('').length > 1).sort((a, b) => b.size - a.size || b.y - a.y)[0];
  return best ? best.parts.sort((a, b) => a.x - b.x).map((p) => p.t).join(' ').replace(/\s+/g, ' ').slice(0, 90) : '';
}

/* A hostile PDF can make any call hang, so each one gets a time limit (ms). These are mutable on purpose: the tests shrink them. */
export const TIME = {
  open: 60000, page: 15000, text: 10000, annots: 10000,
  first: 60000,      // a page render's budget before there is anything to compare with
  floor: 45000,      // the least a render is ever given once there is history
  cap: 240000,       // the most a first attempt is given
  mult: 8,           // budget = this many times the median of the recent pages
  retryMin: 90000,   // the retry at 1920 gets at least this long ...
  retryCap: 300000,  // ... and at most this
};
/* Test seam: hooks.render(n, width) runs inside the guarded render, so a test can make one page slow or hang without a special PDF. */
export const hooks = { render: null };

export const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/* The time one page render may take. `times` = how long the recent pages took (ms). Pure: see the unit tests. */
export function renderBudget(times, { retry = false, t = TIME } = {}) {
  const recent = times.slice(-15);
  const first = recent.length ? Math.min(t.cap, Math.max(t.floor, median(recent) * t.mult)) : t.first;
  return retry ? Math.min(t.retryCap, Math.max(t.retryMin, first * 2)) : first;
}

const fail = (code, message) => Object.assign(new Error(message), { code });

/* One PDF held open. `renderPage(n, { width, budget })` yields { blob, w, h, type, hotspots, title, ms } or throws an error with a
   `code`: 'abort' (cancelled), 'open' (the PDF cannot be opened), 'timeout', 'size' or 'render'. After any time-out the PDF.js
   worker is destroyed (a runaway parse cannot be interrupted any other way) and the next call opens the file again. */
export async function openPdf(file, { signal } = {}) {
  const pdfjs = await load();
  let task = null, pdf = null, destroyed = false, pages = 0;
  const kill = () => { const t = task; task = null; pdf = null; try { t?.destroy(); } catch {} };
  const onAbort = () => { destroyed = true; kill(); };
  signal?.addEventListener('abort', onAbort, { once: true });
  const guard = (p, ms, what, code = 'timeout') => {
    let tm, onA;
    const stop = new Promise((_, rej) => { tm = setTimeout(() => { kill(); rej(fail(code, `${what} took too long`)); }, ms); onA = () => rej(fail('abort', 'Cancelled')); if (signal?.aborted) onA(); else signal?.addEventListener('abort', onA, { once: true }); });
    return Promise.race([p, stop]).finally(() => { clearTimeout(tm); signal?.removeEventListener('abort', onA); });
  };
  const check = () => { if (signal?.aborted || destroyed) throw fail('abort', 'Cancelled'); };

  async function ensure() {
    check();
    if (pdf) return pdf;
    const data = await file.arrayBuffer();   // read again on every (re)open: the File stays valid for the whole session
    check();
    task = pdfjs.getDocument({ data, wasmUrl: BASE + 'wasm/', cMapUrl: BASE + 'cmaps/', cMapPacked: true, standardFontDataUrl: BASE + 'standard_fonts/', iccUrl: BASE + 'iccs/', isEvalSupported: false, enableXfa: false, maxImageSize: 16 * 1024 * 1024, stopAtErrors: false });
    const mine = task;
    try { const d = await guard(mine.promise, TIME.open, 'Opening the PDF', 'open'); if (task !== mine) throw fail('abort', 'Cancelled'); pdf = d; return d; }
    catch (e) { check(); throw e.code ? e : fail('open', e.message || 'Could not open the PDF'); }
  }

  const api = {
    /* open it and say how many pages it has */
    async open() { const d = await ensure(); return (pages = d.numPages); },
    get numPages() { return pages; },
    async renderPage(n, { width = widthFor(), budget = TIME.first, extras = true } = {}) {
      const t0 = performance.now();
      let d = await ensure();
      const W = width, H = (W * 9) / 16;
      let page;
      try { page = await guard(d.getPage(n), TIME.page, `Page ${n}`); } catch (e) { check(); throw e.code ? e : fail('render', e.message); }
      const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
      try {
        const vp = page.getViewport({ scale: 1 });
        if (!(vp.width > 1 && vp.height > 1) || vp.width > 20000 || vp.height > 20000) throw fail('size', `Page ${n} has an unsupported size`);
        const sc = Math.min(W / vp.width, H / vp.height);   // contain: a 4:3 page gets bars in its own corner colour
        const dw = vp.width * sc, dh = vp.height * sc, ox = (W - dw) / 2, oy = (H - dh) / 2;
        const v2 = page.getViewport({ scale: sc, offsetX: ox, offsetY: oy });
        const ctx = canvas.getContext('2d', { willReadFrequently: false });
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
        const rt = page.render({ canvasContext: ctx, canvas, viewport: v2, background: '#ffffff' });
        try { await guard(Promise.all([rt.promise, hooks.render ? hooks.render(n, W) : null]), budget, `Rendering page ${n}`); } catch (e) { check(); throw e.code ? e : fail('render', e.message); }
        if (ox > 1 || oy > 1) {
          const px = ctx.getImageData(Math.round(ox) + 3, Math.round(oy) + 3, 1, 1).data;
          ctx.fillStyle = `rgb(${px[0]},${px[1]},${px[2]})`;
          if (ox > 1) { ctx.fillRect(0, 0, ox, H); ctx.fillRect(W - ox, 0, ox, H); }
          if (oy > 1) { ctx.fillRect(0, 0, W, oy); ctx.fillRect(0, H - oy, W, oy); }
        }
        // links and the title are extras: a failure or a time-out in either costs that page its links or its title, never the page
        const hotspots = [];
        if (extras) try {
          for (const a of await guard(page.getAnnotations(), TIME.annots, `Page ${n} links`)) {
            const url = a.subtype === 'Link' && a.url && safeUrl(a.url); if (!url) continue;
            const [ta, tb, tc, td, te, tf] = v2.transform, pt = (X, Y) => [ta * X + tc * Y + te, tb * X + td * Y + tf];
            const [x1, y1] = pt(a.rect[0], a.rect[1]), [x2, y2] = pt(a.rect[2], a.rect[3]);
            const x = Math.min(x1, x2) / W, y = Math.min(y1, y2) / H, w = Math.abs(x2 - x1) / W, h = Math.abs(y2 - y1) / H;
            if (w > 0.004 && h > 0.004) hotspots.push({ x: Math.max(0, x), y: Math.max(0, y), w: Math.min(w, 1 - x), h: Math.min(h, 1 - y), url });
          }
        } catch (e) { check(); console.warn('annotations ' + e.message); hotspots.length = 0; }
        let title = '';
        if (extras) try { title = titleOf((await guard(page.getTextContent(), TIME.text, `Page ${n} text`)).items); } catch (e) { check(); }
        const blob = await encode(canvas);
        if (!blob) throw fail('render', `Page ${n} could not be encoded`);
        return { blob, w: W, h: H, type: blob.type, hotspots, title, ms: performance.now() - t0 };
      } finally { try { page.cleanup(); } catch {} canvas.width = canvas.height = 0; }
    },
    destroy() { destroyed = true; signal?.removeEventListener('abort', onAbort); kill(); },
  };
  return api;
}

/* Render page n; on any failure but a cancel, try once more at 1920 with a longer budget. `times` (ms of the pages done so far) feeds
   the adaptive budget and is appended to on success. Returns { ok: true, page } or { ok: false, error, fatal }
   (fatal: the PDF itself can no longer be opened, which is the only thing that stops an import). */
export async function renderResilient(session, n, { times = [], width = widthFor(), onRetry, generous = false, extras = true } = {}) {
  let err;
  const widths = width > FALLBACK_W ? [width, FALLBACK_W] : [width];
  for (let attempt = 0; attempt < widths.length + (widths.length === 1 ? 1 : 0); attempt++) {
    const retry = attempt > 0, w = widths[Math.min(attempt, widths.length - 1)];
    if (retry) onRetry?.(n, err);
    try {
      const page = await session.renderPage(n, { width: w, budget: renderBudget(times, { retry: retry || generous }), extras });
      times.push(page.ms);
      return { ok: true, page };
    } catch (e) {
      if (e.code === 'abort') throw e;
      err = e;
      if (e.code === 'open' && retry) return { ok: false, error: e, fatal: true };
    }
  }
  return { ok: false, error: err, fatal: false };
}

/* Render `pages` (page numbers) in order with up to `concurrency` PDF.js workers (each its own loading task of the same bytes), a few
   pages ahead of the consumer at most (bounded memory). Yields { n, r } in page order, r as from renderResilient. `session` is an
   already open session to use as the first worker (the caller keeps owning it); the others are opened here and closed at the end. */
export async function* renderQueue(file, pages, { signal, concurrency = 1, width = widthFor(), extras = true, times = [], onRetry, session } = {}) {
  const owned = [], results = new Map(); let next = 0, consumed = 0, stop = false, waiters = [], active = 0;
  const wake = () => { const w = waiters; waiters = []; w.forEach((f) => f()); };
  const pause = () => new Promise((r) => waiters.push(r));
  const ahead = concurrency + 1;
  const worker = async (k) => {
    let s = k === 0 ? session : null;
    try {
      if (!s) { s = await openPdf(file, { signal }); owned.push(s); await s.open(); }
      while (!stop) {
        while (!stop && next - consumed >= ahead) await pause();
        if (stop) break;
        const i = next++; if (i >= pages.length) break;
        let r;
        try { r = await renderResilient(s, pages[i], { times, width, extras, onRetry }); } catch (e) { r = { abort: true, error: e }; }
        results.set(i, r); wake();
      }
    } catch (e) {
      if (k === 0) { const i = next++; if (i < pages.length) results.set(i, { ok: false, fatal: true, error: e }); }   // the first worker cannot open the file: that is fatal
    } finally { active--; wake(); }
  };
  try {
    for (let k = 0; k < Math.max(1, concurrency); k++) { active++; worker(k); }
    for (let i = 0; i < pages.length; i++) {
      while (!results.has(i)) { if (active === 0 && !results.has(i)) return; await pause(); }
      const r = results.get(i); results.delete(i); consumed = i + 1; wake();
      if (r.abort) return;
      yield { n: pages[i], r };
    }
  } finally { stop = true; wake(); for (const o of owned) o.destroy(); }
}

/* Yields { index, total, blob, w, h, type, hotspots, title } per page; throws if a page fails (the editor's own import uses
   openPdf and renderResilient instead, which carry on). Stops cleanly when `signal` aborts. */
export async function* pdfPages(file, { signal, onTotal } = {}) {
  const session = await openPdf(file, { signal });
  try {
    const numPages = await session.open();
    const total = Math.min(numPages, MAX_PAGES);
    onTotal?.(total, numPages);
    const times = [];
    for (let n = 1; n <= total; n++) {
      if (signal?.aborted) return;
      let r;
      try { r = await renderResilient(session, n, { times }); } catch (e) { if (e.code === 'abort') return; throw e; }
      if (!r.ok) throw r.error;
      yield { index: n, total, ...r.page };
    }
  } finally { session.destroy(); }
}
