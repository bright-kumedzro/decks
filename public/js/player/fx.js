/* Slide transitions. Reveal (Bright's own library) takes the old slide apart to show the new one; each effect is its own
   small module (npm @brightkumedzro/reveal, copied to /vendor/reveal by scripts/vendor.mjs, served from our own origin), loaded only when a deck uses it. No WebGL2, reduced motion, or a failed download: crossfade. */
const BASE = '/vendor/reveal/js/entry/';
export const PACKS = {
  elemental: ['fire', 'water', 'air', 'earth', 'lightning', 'frost', 'snow'],
  shinobi: ['clone', 'vortex', 'spiral', 'blade', 'storm', 'twister', 'magma', 'shuriken'],
  paper: ['curl', 'fold', 'draw'],
};
/* The light transitions (fx2.js: CSS and canvas, no WebGL) are loaded the first time a deck uses one. */
export const CSS_FX = ['push', 'slideover', 'wipe', 'zoomin', 'zoomout', 'flip', 'cube', 'iris', 'blinds', 'pixel'];
export const EFFECTS = ['none', 'fade', ...CSS_FX, ...Object.values(PACKS).flat()];
export const isCss = (e) => CSS_FX.includes(e);
let cssMod;
export const loadCss = () => (cssMod ||= import('./fx2.js').catch(() => null));
const packOf = (e) => Object.keys(PACKS).find((p) => PACKS[p].includes(e));

let gl2;
export const canGL = () => {
  if (gl2 === undefined) {
    try { const c = document.createElement('canvas'); const g = c.getContext('webgl2'); gl2 = !!g; g?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { gl2 = false; }
  }
  return gl2;
};

const mods = new Map();
export function loadEffect(name) {
  const pack = packOf(name);
  if (!pack || !canGL()) return Promise.resolve(null);
  if (!mods.has(name)) mods.set(name, import(/* @vite-ignore */ `${BASE}${pack}/${name}.js`).then((m) => m.reveal).catch(() => null));
  return mods.get(name);
}

const frames = (n = 2) => new Promise((r) => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const asEl = (src) => (src instanceof HTMLCanvasElement ? src : src.cloneNode());

/* Play a transition inside `host` (an absolutely positioned layer over the stage).
   `swap()` is called once the layer is on screen, so the new slide can be mounted underneath without a flash.
   Returns { done, finish } where finish() skips to the end. */
export function playTransition(host, { effect, direction, from, to, duration = 1300, reduced = false, swap }) {
  let skip = false, release = null;
  const finish = () => { skip = true; release?.(); };
  const done = (async () => {
    duration = Math.min(10000, Math.max(200, duration));
    const css = isCss(effect) && !reduced ? await loadCss() : null;
    const reveal = !css && effect !== 'fade' && effect !== 'none' && !isCss(effect) && !reduced ? await loadEffect(effect) : null;
    if (!css && !reveal) {                           // crossfade: honours the chosen length (reduced motion: short)
      const ms = reduced ? 220 : duration;
      const el = asEl(from); el.className = 'dk-fxfade'; host.replaceChildren(el);
      swap(); await frames(2);
      el.style.transition = `opacity ${ms}ms ease`; el.style.opacity = '0';
      const t0 = performance.now(); while (!skip && performance.now() - t0 < ms) await sleep(30);
      host.replaceChildren(); return;
    }
    const fx = css ? css.create(host, { effect, direction, from, to }) : reveal(host, { from, to, progress: 'manual', interactive: false, credit: false, fit: 'cover' });
    const tail = css ? 0 : 300;
    try {
      await Promise.race([fx.ready, sleep(2500)]);
      await frames(2); swap();
      const hold = typeof window.__decksHold === 'number' ? window.__decksHold : null;   // test hook: freeze mid-transition
      const t0 = performance.now(), ms = Math.max(300, duration - tail);
      while (!skip) {
        const p = Math.min(1, (performance.now() - t0) / ms);
        if (hold !== null && p >= hold) { fx.progress(hold); await new Promise((r) => { release = r; window.__decksRelease = r; }); break; }
        fx.progress(p);
        if (p >= 1) break;
        await frames(1);
      }
      fx.progress(1);
      if (!skip) await sleep(tail); else await frames(2);
    } finally { fx.destroy?.(); host.replaceChildren(); }
  })();
  return { done, finish };
}
