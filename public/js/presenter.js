/* Presenter view: current and next slide, the current step, big notes, a timer and the clock. It is a remote for the
   presenting window (same browser) over BroadcastChannel; keys work here too. */
import { store } from './editor/store.js';
import { cleanDeck } from './player/schema.js';
import { remoteSync } from './player/sync.js';
import { playable, stepsMax } from './player/player.js';
import { drawStatement } from './player/statement.js';
import { themeOf, loadFont } from './player/themes.js';

const $ = (id) => document.getElementById(id);
const id = new URLSearchParams(location.search).get('deck');
let deck = null;
try { deck = id ? cleanDeck(await store.getDeck(id), { local: true }) : null; } catch { deck = null; }
if (!deck) { $('pv-status').textContent = 'No deck to show. Open this from the editor.'; throw new Error('no deck'); }
document.title = `Presenter view · ${deck.title}`; $('pv-title').textContent = deck.title;
const list = playable(deck);

const src = new Map();   // slide id -> image URL
for (const sl of list) {
  if (sl.type === 'image') { const a = await store.getAsset(deck.id, sl.asset); if (a) src.set(sl.id, URL.createObjectURL(a.blob)); }
  else {
    const th = themeOf(deck, sl); await loadFont(th.font);
    const c = document.createElement('canvas'); c.width = 960; c.height = 540;
    src.set(sl.id, drawStatement(c, sl, th).toDataURL('image/jpeg', 0.8));
  }
}

const sync = remoteSync(id, show);
let last = null;
function show(st) {
  last = st; const sl = list[st.i]; if (!sl) return;
  $('pv-status').textContent = st.blank ? 'Screen is blank' : 'Connected';
  $('pv-blank').setAttribute('aria-pressed', String(!!st.blank));
  $('pv-img').src = src.get(sl.id) || ''; $('pv-img').alt = sl.title || `Slide ${st.i + 1}`;
  const stp = sl.type === 'image' && st.s >= 1 && st.s <= (sl.steps || []).length ? sl.steps[st.s - 1] : null;
  const box = $('pv-box'); box.hidden = !stp;
  if (stp) { const r = stp.rect; box.style.cssText = `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`; }
  const max = stepsMax(sl);
  $('pv-meta').textContent = `Slide ${st.i + 1} of ${st.n}${sl.title ? ' · ' + sl.title : ''}${max ? (sl.type === 'statement' ? ` · line ${st.s} of ${max}` : stp ? ` · focus ${st.s} of ${sl.steps.length}${stp.label ? ': ' + stp.label : ''} (${stp.kind})` : ` · ${sl.steps.length} focus steps`) : ''}`;
  const nx = list[st.i + 1];
  $('pv-next').src = nx ? src.get(nx.id) : ''; $('pv-next').alt = nx ? (nx.title || `Slide ${st.i + 2}`) : '';
  $('pv-next').parentElement.classList.toggle('end', !nx);
  const nextStep = sl.type === 'image' && max && st.s < max ? (st.s < sl.steps.length ? `Next: focus ${st.s + 1}${sl.steps[st.s].label ? ' · ' + sl.steps[st.s].label : ''}` : 'Next: back to the whole slide') : sl.type === 'statement' && st.s < max ? `Next: line ${st.s + 1}` : null;
  $('pv-nextmeta').textContent = nextStep || (nx ? `Slide ${st.i + 2}${nx.title ? ' · ' + nx.title : ''}` : 'End of the deck');
  $('pv-notes').textContent = sl.notes?.trim() || 'No notes for this slide.';
  $('pv-notes').classList.toggle('empty', !sl.notes?.trim());
}

// connect, retrying until the presenting window answers
let tries = 0;
const ping = setInterval(() => { if (last || ++tries > 12) { clearInterval(ping); if (!last) $('pv-status').textContent = 'Start the presentation in the main window (Present), then it appears here.'; return; } sync.hello(); }, 500);
sync.hello();

const cmd = (n, a) => sync.cmd(n, a);
$('pv-prev').onclick = () => cmd('prev'); $('pv-nextb').onclick = () => cmd('next'); $('pv-blank').onclick = () => cmd('blank');
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if ((e.key === ' ' || e.key === 'Enter') && e.target.closest?.('button')) return;
  const m = { ArrowRight: ['next'], ArrowDown: ['next'], ' ': ['next'], Enter: ['next'], PageDown: ['next'], ArrowLeft: ['prev'], ArrowUp: ['prev'], PageUp: ['prev'], Backspace: ['prev'], Home: ['first'], End: ['last'], b: ['blank'], B: ['blank'] }[e.key];
  if (m) { e.preventDefault(); cmd(...m); }
});

// timer and clock
let t0 = Date.now();
$('pv-reset').onclick = () => { t0 = Date.now(); tick(); };
const p2 = (n) => String(n).padStart(2, '0');
function tick() {
  const s = Math.floor((Date.now() - t0) / 1000);
  $('pv-timer').textContent = s >= 3600 ? `${Math.floor(s / 3600)}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}` : `${p2(Math.floor(s / 60))}:${p2(s % 60)}`;
  const d = new Date(); $('pv-clock').textContent = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
tick(); setInterval(tick, 1000);
