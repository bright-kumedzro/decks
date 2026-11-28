/* PDF import (editor only). PDF.js (Mozilla) is served from /vendor/pdfjs (npm pdfjs-dist, copied by scripts/vendor.mjs), module
   and worker straight from our own origin, so import works offline and no third-party code runs on this origin. Each page becomes a
   16:9 image (3840 x 2160, or 2560 on small devices), its link annotations become clickable hotspots, and the biggest
   text near the top becomes the slide title (used as alt text). */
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

/* A hostile PDF can make any call hang, so each one gets a time limit (ms). */
const LIMIT = { open: 60000, page: 15000, text: 10000, annots: 10000, render: 30000 };

/* Yields { index, total, blob, w, h, type, hotspots, title } per page. Stops cleanly when `signal` aborts. */
export async function* pdfPages(file, { signal, onTotal } = {}) {
  const pdfjs = await load();
  const task = pdfjs.getDocument({ data: await file.arrayBuffer(), wasmUrl: BASE + 'wasm/', cMapUrl: BASE + 'cmaps/', cMapPacked: true, standardFontDataUrl: BASE + 'standard_fonts/', iccUrl: BASE + 'iccs/', isEvalSupported: false, enableXfa: false, maxImageSize: 16 * 1024 * 1024, stopAtErrors: false });
  // on cancel or timeout the loading task is destroyed, which terminates the worker (and any runaway parse inside it)
  const kill = () => task.destroy();
  signal?.addEventListener('abort', kill, { once: true });
  const guard = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => { kill(); rej(new Error(`${what} took too long`)); }, ms); })]).finally(() => clearTimeout(t)); };
  try {
    const pdf = await guard(task.promise, LIMIT.open, 'Opening the PDF');
    const total = Math.min(pdf.numPages, MAX_PAGES);
    onTotal?.(total, pdf.numPages);
    const W = small() ? 2560 : 3840, H = (W * 9) / 16;
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: false });
    for (let n = 1; n <= total; n++) {
      if (signal?.aborted) return;
      const page = await guard(pdf.getPage(n), LIMIT.page, `Page ${n}`);
      const vp = page.getViewport({ scale: 1 });
      if (!(vp.width > 1 && vp.height > 1) || vp.width > 20000 || vp.height > 20000) throw new Error(`Page ${n} has an unsupported size`);
      const sc = Math.min(W / vp.width, H / vp.height);   // contain: a 4:3 page gets bars in its own corner colour
      const dw = vp.width * sc, dh = vp.height * sc, ox = (W - dw) / 2, oy = (H - dh) / 2;
      const v2 = page.getViewport({ scale: sc, offsetX: ox, offsetY: oy });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      // a hostile PDF can make a render run forever: give each page 30 s, then give up on the whole file
      const rt = page.render({ canvasContext: ctx, canvas, viewport: v2, background: '#ffffff' });
      await guard(rt.promise, LIMIT.render, `Rendering page ${n}`);
      if (ox > 1 || oy > 1) {
        const px = ctx.getImageData(Math.round(ox) + 3, Math.round(oy) + 3, 1, 1).data;
        ctx.fillStyle = `rgb(${px[0]},${px[1]},${px[2]})`;
        if (ox > 1) { ctx.fillRect(0, 0, ox, H); ctx.fillRect(W - ox, 0, ox, H); }
        if (oy > 1) { ctx.fillRect(0, 0, W, oy); ctx.fillRect(0, H - oy, W, oy); }
      }
      const hotspots = [];
      try {
        for (const a of await guard(page.getAnnotations(), LIMIT.annots, `Page ${n} links`)) {
          const url = a.subtype === 'Link' && a.url && safeUrl(a.url); if (!url) continue;
          const [ta, tb, tc, td, te, tf] = v2.transform, pt = (X, Y) => [ta * X + tc * Y + te, tb * X + td * Y + tf];
          const [x1, y1] = pt(a.rect[0], a.rect[1]), [x2, y2] = pt(a.rect[2], a.rect[3]);
          const x = Math.min(x1, x2) / W, y = Math.min(y1, y2) / H, w = Math.abs(x2 - x1) / W, h = Math.abs(y2 - y1) / H;
          if (w > 0.004 && h > 0.004) hotspots.push({ x: Math.max(0, x), y: Math.max(0, y), w: Math.min(w, 1 - x), h: Math.min(h, 1 - y), url });
        }
      } catch (e) { if (/too long/.test(e.message)) throw e; console.warn('annotations ' + e.message); }
      let title = '';
      try { title = titleOf((await guard(page.getTextContent(), LIMIT.text, `Page ${n} text`)).items); } catch (e) { if (/too long/.test(e.message)) throw e; }
      let blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.84));
      if (!blob || blob.type !== 'image/webp') blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.88));   // Safari cannot encode WebP
      page.cleanup();
      yield { index: n, total, blob, w: W, h: H, type: blob.type, hotspots, title };
    }
  } finally { signal?.removeEventListener('abort', kill); task.destroy(); }
}
