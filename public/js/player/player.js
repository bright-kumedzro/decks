/* The player: a letterboxed 16:9 stage that plays a deck. Used by the public viewer and by the editor's present mode.
   State is (slide i, step s).  Image slide: s 0 = whole slide, 1..N = focus steps, N+1 = whole slide again, then the
   next slide.  Statement slide: s = lines shown (the first appears on arrival).  Back goes one step, then one slide.
   createPlayer(root, deck, { assetUrl(id), reduced, chrome, badge, onState(st), onExit(), channel }) */
import { playTransition, loadEffect, isCss, loadCss } from './fx.js';
import { statementEl, drawStatement } from './statement.js';
import { themeOf, loadFont } from './themes.js';
import { STEP_KINDS, OWN_TEXT } from './schema.js';

export const playable = (deck) => deck.slides.filter((s) => s.type === 'image' || s.type === 'statement');
/* Steps of a kind this player does not know (made by a newer version) are kept in the deck and skipped here. */
export const stepsOf = (sl) => (sl.steps || []).filter((st) => STEP_KINDS.includes(st.kind));
const linesOf = (sl) => (sl.lines || []).length;
/* Image slide: s 0 = whole, 1..K = focus steps, K+1 = whole again. Statement: s = lines shown, then K focus steps on the finished slide. */
export const stepsMax = (sl) => (sl.type === 'statement' ? linesOf(sl) + stepsOf(sl).length : stepsOf(sl).length ? stepsOf(sl).length + 1 : 0);
export const stepsStart = (sl) => (sl.type === 'statement' ? Math.min(1, linesOf(sl)) : 0);
/* Where a state (slide, s) stands: the steps, how many have played, and which one is on screen (-1: none). */
export function stepInfo(sl, s) {
  const steps = stepsOf(sl), K = steps.length, t = sl.type === 'statement' ? s - linesOf(sl) : s;
  return { steps, played: clamp(t, 0, K), active: t >= 1 && t <= K ? t - 1 : -1, lines: sl.type === 'statement' ? Math.min(s, linesOf(sl)) : 0 };
}
const usesFocus = (sl) => stepsOf(sl).some((st) => st.kind !== 'zoom' && st.kind !== 'spotlight');

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const frames = (n = 1) => new Promise((r) => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });

export function createPlayer(root, deck, opts = {}) {
  const reduced = opts.reduced ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
  const list = playable(deck), N = list.length;
  let i = 0, s = 0, blank = false, busy = false, fxCtl = null, dead = false, paced = false, buf = '', bufT = 0, idleT = 0, swiped = false;
  const imgs = new Map(), tonesBy = new Map();
  let FM = null, focus = null;   // focus.js and marks.js (every focus kind but zoom and spotlight), loaded when a slide needs it

  root.classList.add('dk-root'); root.tabIndex = -1;
  root.innerHTML = `<div class="dk-stage"><div class="dk-cam"><div class="dk-slide"></div><div class="dk-hot"></div><div class="dk-fsl"></div></div>
    <div class="dk-spot"></div><div class="dk-ring"></div><div class="dk-cap" aria-hidden="true"></div><div class="dk-fx"></div><div class="dk-blank"></div></div>
    <div class="dk-live" aria-live="polite"></div><div class="dk-jump" aria-hidden="true"></div><div class="dk-prog"></div>
    ${opts.chrome && opts.onExit ? '<button type="button" class="dk-exit" data-a="exit" aria-label="Exit presentation">&#10005; Exit</button>' : ''}
    ${opts.badge ? '<a class="dk-badge" href="https://www.brightkumedzro.com" target="_blank" rel="noopener">Made with Decks by Bright Kumedzro</a>' : ''}
    ${opts.chrome ? `<div class="dk-bar" role="toolbar" aria-label="Presentation controls">
      <button type="button" data-a="prev" aria-label="Previous">&#8249;</button><span class="dk-count" aria-hidden="true"></span><button type="button" data-a="next" aria-label="Next">&#8250;</button>
      <span class="dk-sp"></span><button type="button" data-a="paced" aria-pressed="false">Self-paced</button><button type="button" data-a="fs">Fullscreen</button></div>` : ''}`;
  const $ = (c) => root.querySelector('.' + c);
  const stage = $('dk-stage'), cam = $('dk-cam'), layer = $('dk-slide'), fsl = $('dk-fsl'), hot = $('dk-hot'), spot = $('dk-spot'), ring = $('dk-ring'), cap = $('dk-cap'), fxl = $('dk-fx'), live = $('dk-live');
  if (reduced) root.classList.add('dk-reduced');

  /* ---- sizing: the stage is the largest 16:9 box that fits ---- */
  const fit = () => {
    const rw = root.clientWidth, rh = root.clientHeight;
    let w = rw, h = (rw * 9) / 16; if (h > rh) { h = rh; w = (rh * 16) / 9; }
    stage.style.width = w + 'px'; stage.style.height = h + 'px'; stage.style.setProperty('--u', h / 100 + 'px');
    if (list[i]) { apply(false, true); focus?.layout(); }
  };
  const ro = new ResizeObserver(fit); ro.observe(root);

  /* ---- sources: images are decoded ahead of time; statements are painted once per state ---- */
  const imgOf = (sl) => {
    if (!imgs.has(sl.asset)) {
      const im = new Image(); im.decoding = 'async'; im.src = opts.assetUrl(sl.asset);
      imgs.set(sl.asset, im.decode().then(() => im, () => im));
    }
    return imgs.get(sl.asset);
  };
  const toneOf = (sl) => (sl.type === 'statement' ? themeOf(deck, sl).bg : '#8d939e');
  const snap = async (sl, shown, played) => {
    const covers = usesFocus(sl) ? stepsOf(sl).map((st, k) => (st.kind === 'reveal' && played <= k ? k : -1)).filter((k) => k >= 0) : [];
    let el;
    if (sl.type === 'image') {
      el = await imgOf(sl);
      if (!covers.length) return el;
      const c = document.createElement('canvas'); c.width = 1920; c.height = 1080; const x = c.getContext('2d');
      x.fillStyle = '#000'; x.fillRect(0, 0, 1920, 1080);
      const k = Math.min(1920 / (el.naturalWidth || 1920), 1080 / (el.naturalHeight || 1080));
      try { x.drawImage(el, (1920 - el.naturalWidth * k) / 2, (1080 - el.naturalHeight * k) / 2, el.naturalWidth * k, el.naturalHeight * k); } catch {}
      el = c;
    } else {
      const th = themeOf(deck, sl); await loadFont(th.font);
      el = document.createElement('canvas'); el.width = 1920; el.height = 1080;
      drawStatement(el, sl, th, Math.min(shown, linesOf(sl)));
    }
    if (covers.length) {   // a slide that arrives with covered areas shows them from the first frame of its transition
      const x = el.getContext('2d'), steps = stepsOf(sl), ts = tonesBy.get(sl.id) || [];
      for (const k of covers) { const r = steps[k].rect; x.fillStyle = ts[k] || toneOf(sl); x.fillRect(r.x * 1920, r.y * 1080, r.w * 1920, r.h * 1080); }
    }
    return el;
  };
  const ensure = async (j) => {
    if (j < 0 || j >= N) return;
    const sl = list[j];
    await (sl.type === 'image' ? imgOf(sl) : loadFont(themeOf(deck, sl).font));
    if (usesFocus(sl)) {
      FM ||= await import('./focus.js');
      if (!tonesBy.has(sl.id)) tonesBy.set(sl.id, sl.type === 'image' ? await FM.tones(opts.assetUrl(sl.asset), stepsOf(sl)) : stepsOf(sl).map(() => themeOf(deck, sl).bg));
    }
  };
  const preload = (j) => {
    ensure(j); ensure(j + 1);
    const t = list[j + 1]?.transition?.effect; if (t && t !== 'none' && t !== 'fade' && !reduced) (isCss(t) ? loadCss() : loadEffect(t));
    if (list[j - 1]) ensure(j - 1);
  };

  /* ---- mounting a slide ---- */
  function mount(sl, linesOn) {
    focus?.clear(); layer.replaceChildren(); hot.replaceChildren(); fsl.replaceChildren(); fsl.className = 'dk-fsl'; focus = null;
    cam.style.transition = 'none'; cam.style.transform = ''; spot.className = 'dk-spot'; ring.className = 'dk-ring'; cap.textContent = ''; cap.className = 'dk-cap'; cap.removeAttribute('style');
    if (sl.type === 'image') {
      const im = new Image(); im.src = opts.assetUrl(sl.asset); im.alt = sl.title || `Slide ${list.indexOf(sl) + 1}`; im.draggable = false;
      layer.appendChild(im);
      for (const h of sl.hotspots || []) {
        const a = document.createElement('a'); a.className = 'dk-hs'; a.href = h.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
        a.setAttribute('aria-label', 'Open link ' + h.url); a.title = h.url; a.dataset.url = h.url;
        a.style.cssText = `left:${h.x * 100}%;top:${h.y * 100}%;width:${h.w * 100}%;height:${h.h * 100}%`;
        hot.appendChild(a);
      }
    } else {
      const th = themeOf(deck, sl); loadFont(th.font);
      const el = statementEl(sl, th); layer.appendChild(el);
      el.setAttribute('role', 'group'); el.setAttribute('aria-label', (sl.lines || []).join('. ').replace(/\*/g, ''));
      if (linesOn) el.querySelectorAll('.dk-ln').forEach((l, k) => l.classList.toggle('on', k < Math.min(s, linesOf(sl))));
    }
    if (FM && usesFocus(sl)) {
      focus = FM.createFocus(fsl, { reduced, accent: themeOf(deck, sl).accent, source: () => layer.firstElementChild });
      focus.build(stepsOf(sl), tonesBy.get(sl.id) || []);
    }
  }

  /* ---- applying the step ---- */
  const place = (el, r, pad = 0) => {
    el.style.left = (r.x - pad) * 100 + '%'; el.style.top = (r.y - pad) * 100 + '%';
    el.style.width = (r.w + pad * 2) * 100 + '%'; el.style.height = (r.h + pad * 2) * 100 + '%';
  };
  function camTo(r, animate) {
    const W = stage.clientWidth, H = stage.clientHeight;
    cam.style.transition = animate && !reduced ? 'transform .75s cubic-bezier(.65,0,.3,1)' : 'none';
    if (!r) { cam.style.transform = 'translate(0,0) scale(1)'; return; }
    const m = 0.07, k = clamp(Math.min(W / (r.w * W * (1 + 2 * m)), H / (r.h * H * (1 + 2 * m))), 1, 6);
    const tx = clamp(W / 2 - (r.x + r.w / 2) * W * k, W - W * k, 0), ty = clamp(H / 2 - (r.y + r.h / 2) * H * k, H - H * k, 0);
    cam.style.transform = `translate(${tx}px,${ty}px) scale(${k})`;
  }
  function apply(animate, quiet) {
    const sl = list[i]; if (!sl) return;
    const { steps, played, active, lines } = stepInfo(sl, s), st = active >= 0 ? steps[active] : null;
    {
      const zoom = st?.kind === 'zoom' ? st : null;
      camTo(zoom ? st.rect : null, animate);
      if (st?.kind === 'spotlight') {
        const was = spot.classList.contains('on');
        if (!was) { spot.style.transition = 'none'; place(spot, st.rect, 0.006); spot.offsetWidth; }
        spot.style.transition = ''; spot.classList.add('on'); place(spot, st.rect, 0.006);
      } else spot.classList.remove('on');
      if (zoom && reduced) { place(ring, st.rect); ring.classList.add('on'); } else ring.classList.remove('on');
      const f = focus?.update(played, active, !animate);
      const capText = st && !OWN_TEXT.includes(st.kind) ? st.label || '' : '';   // a note or a stamp shows its own text
      cap.textContent = capText; cap.classList.toggle('on', !!capText);
      cap.classList.toggle('tail', !!f?.tail);
      if (f?.tail) { cap.style.left = f.tail.x * 100 + '%'; cap.style.top = f.tail.y * 100 + '%'; } else { cap.style.left = ''; cap.style.top = ''; }
    }
    if (sl.type === 'statement') layer.querySelectorAll('.dk-ln').forEach((l, k) => l.classList.toggle('on', k < lines));
    if (!quiet) {
      const said = active >= 0 ? focus?.say(active) : '';   // a note, a stamp or a count-up's final number: announced once, when its step plays
      live.textContent = `Slide ${i + 1} of ${N}${sl.title ? ': ' + sl.title : ''}${stepsMax(sl) ? `, step ${s + 1} of ${stepsMax(sl) + 1}` : ''}${said ? ': ' + said : ''}`;
      const c = $('dk-count'); if (c) c.textContent = `${i + 1} / ${N}`;
      $('dk-prog').style.transform = `scaleX(${N > 1 ? (i + (stepsMax(sl) ? s / (stepsMax(sl) + 1) : 0)) / (N - 1) : 1})`;
      opts.onState?.({ i, s, n: N, max: stepsMax(sl), blank });
    }
  }

  /* ---- moving ---- */
  async function go(j, dir) {
    if (j < 0 || j >= N || (j === i && dir !== 'init')) return;
    busy = true;
    const to = list[j], from = list[i], back = dir === 'back';
    const ns = back ? stepsMax(to) : stepsStart(to);
    const tr = to.transition || { effect: 'fade', duration: 1300 };
    const effect = dir === 'init' ? 'none' : dir === 'fwd' ? tr.effect : tr.effect === 'none' ? 'none' : 'fade';
    const commit = () => { i = j; s = ns; mount(to, back); apply(false); };
    await ensure(j);
    if (effect === 'none') { commit(); busy = false; if (!back) reveal1(to); preload(j); return; }
    const [a, b] = await Promise.all([snap(from, s, stepInfo(from, s).played), snap(to, ns, stepInfo(to, ns).played)]);
    fxCtl = playTransition(fxl, { effect, direction: tr.direction, from: a, to: b, duration: dir === 'fwd' ? tr.duration : 350, reduced, swap: commit });
    await fxCtl.done; fxCtl = null; busy = false;
    if (!back) reveal1(to);
    preload(j);
  }
  /* a statement's first line rises in on arrival */
  function reveal1(sl) { if (sl.type === 'statement' && s > 0) frames(2).then(() => apply(true, true)); }

  const next = () => {
    if (blank) return toggleBlank(false);
    if (busy) { fxCtl?.finish(); return; }
    const sl = list[i];
    if (s < stepsMax(sl)) { s++; apply(true); } else if (i < N - 1) go(i + 1, 'fwd');
  };
  const prev = () => {
    if (blank) return toggleBlank(false);
    if (busy) { fxCtl?.finish(); return; }
    const sl = list[i];
    if (s > stepsStart(sl)) { s--; apply(true); } else if (i > 0) go(i - 1, 'back');
  };
  const jump = (j) => { if (busy) fxCtl?.finish(); go(clamp(j, 0, N - 1), 'jump'); };
  function toggleBlank(v) { blank = v ?? !blank; root.classList.toggle('dk-isblank', blank); opts.onState?.({ i, s, n: N, max: stepsMax(list[i]), blank }); }
  const fullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else (root.requestFullscreen?.() ?? Promise.reject()).catch?.(() => {});
  };
  function setPaced(v) {
    paced = v; root.classList.toggle('dk-paced', v);
    const b = root.querySelector('[data-a=paced]'); if (b) b.setAttribute('aria-pressed', String(v));
  }

  /* ---- input ---- */
  const typing = (t) => t instanceof Element && root.contains(t) && t.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"]');   // only fields inside the player count
  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
    const onCtl = e.target instanceof Element && e.target.closest('button,a');
    const k = e.key;
    if (/^[0-9]$/.test(k)) { buf = (buf + k).slice(-3); $('dk-jump').textContent = buf; $('dk-jump').classList.add('on'); clearTimeout(bufT); bufT = setTimeout(() => { buf = ''; $('dk-jump').classList.remove('on'); }, 2500); return e.preventDefault(); }
    if (k === 'Enter' && buf) { jump(+buf - 1); buf = ''; $('dk-jump').classList.remove('on'); return e.preventDefault(); }
    if ((k === ' ' || k === 'Enter') && onCtl) return;   // let a focused button or link do its own thing
    const act = { ArrowRight: next, ArrowDown: next, ' ': next, Enter: next, PageDown: next, ArrowLeft: prev, ArrowUp: prev, PageUp: prev, Backspace: prev,
      Home: () => jump(0), End: () => jump(N - 1), f: fullscreen, F: fullscreen, b: () => toggleBlank(), B: () => toggleBlank(), '.': () => toggleBlank(),
      Escape: () => { if (blank) toggleBlank(false); else opts.onExit?.(); } }[k];
    if (act) { e.preventDefault(); act(); wake(); }
  };
  document.addEventListener('keydown', onKey);

  let down = null, lastTap = -1e9;
  const tapAt = (x) => { if (paced && x - stage.getBoundingClientRect().left < stage.clientWidth * 0.3) prev(); else next(); };
  const onCtl = (t) => t instanceof Element && t.closest('a,button,.dk-bar');
  root.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: e.pointerType, at: performance.now() }; swiped = false; });
  root.addEventListener('pointerup', (e) => {
    if (!down) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y, d = down; down = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) { swiped = true; dx < 0 ? next() : prev(); }
    else if (d.t === 'touch' && Math.hypot(dx, dy) < 12 && performance.now() - d.at < 600 && !onCtl(e.target)) { lastTap = performance.now(); tapAt(e.clientX); }   // a touch tap is handled here; some browsers send no click after a swipe
  });
  root.addEventListener('click', (e) => {
    if (swiped) { swiped = false; return; }
    if (performance.now() - lastTap < 600 || onCtl(e.target) || e.button) return;
    tapAt(e.clientX);
  });
  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]'); if (!a) return;
    ({ exit: () => opts.onExit?.(), prev, next, fs: fullscreen, paced: () => setPaced(!paced) })[a.dataset.a]?.();
  });
  const wake = () => { root.classList.remove('dk-idle'); clearTimeout(idleT); idleT = setTimeout(() => { if (!paced) root.classList.add('dk-idle'); }, 2500); };
  root.addEventListener('pointermove', wake); root.addEventListener('pointerdown', wake);

  /* ---- start ---- */
  const ready = (async () => {
    fit();
    const st = clamp(opts.start || 0, 0, Math.max(0, N - 1));
    await ensure(st); await go(st, 'init'); fit();
    root.querySelector('.dk-loading')?.remove(); wake();
  })();

  return {
    ready, list,
    state: () => ({ i, s, n: N, max: stepsMax(list[i]), blank, busy }),
    cmd(name, arg) { ({ next, prev, first: () => jump(0), last: () => jump(N - 1), goto: () => jump(arg), blank: () => toggleBlank(arg), fullscreen, paced: () => setPaced(!!arg) })[name]?.(); },
    destroy() { dead = true; document.removeEventListener('keydown', onKey); ro.disconnect(); clearTimeout(idleT); clearTimeout(bufT); fxCtl?.finish(); root.innerHTML = ''; root.className = ''; },
  };
}
