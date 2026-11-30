/* Viewer analytics client (loaded by the public viewer after the deck has rendered; nothing third party, nothing stored except three
   localStorage keys: a random per-browser id for this deck, the "Don't track me" choice and whether the notice was already shown).
   The owner sees how the deck is viewed: opens, time per slide, how far people got. Timing pauses while the tab is hidden. Do Not
   Track and Global Privacy Control mean no request at all (the notice still says so: a browser that asked not to be tracked is told it is
   not). The owner or an editor opening their own deck (signed in: the server answers why:'own', which nobody else ever gets) sees the
   notice as a preview. Bots and every other reason to not record stay silent. Batches go out with fetch keepalive (same-origin JSON, the same CSRF rule
   as every other write). The notice is one compact line; after the first view (or 6 s) it folds into a small info button that
   reopens it. Privacy and "Don't track me" stay reachable by keyboard and screen reader through that button. */
const OFF = 'decks:notrack', SEEN = 'decks:note';
const ls = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { return null; } };
const post = (b) => fetch('/api/v', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b), keepalive: true }).then((r) => r.json().catch(() => ({})), () => ({}));
const rid = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const mk = (tag, props) => Object.assign(document.createElement(tag), props);

export async function startTracking(first = 0) {
  const n = navigator;
  if (n.webdriver) return;
  const dnt = n.doNotTrack === '1' || window.doNotTrack === '1' || n.msDoNotTrack === '1' || n.globalPrivacyControl;
  const [, , id, link = ''] = location.pathname.split('/');
  if (document.prerendering) await new Promise((r) => document.addEventListener('prerenderingchange', r, { once: true }));
  const note = mk('div', { className: 'dk-note', role: 'group' }), text = mk('span', { className: 'dk-nb', id: 'dk-nb' });
  const info = mk('button', { type: 'button', className: 'dk-info', textContent: 'i', id: 'dk-info' });
  info.setAttribute('aria-controls', 'dk-nb'); info.setAttribute('aria-label', 'About tracking on this deck');
  note.setAttribute('aria-label', 'Tracking notice'); note.append(text, info); document.body.append(note);
  let tok = '', seq = 0, cur = first, t0 = null, q = [], timer = 0, on = false, fold = 0;
  const show = (open) => { text.hidden = !open; note.classList.toggle('min', !open); info.setAttribute('aria-expanded', String(open)); };
  info.onclick = () => { clearTimeout(fold); show(text.hidden); };
  const say = (msg, label, fn, collapse) => {
    clearTimeout(fold);
    text.replaceChildren(msg + ' · ');
    const priv = () => mk('a', { href: '/privacy', target: '_blank', rel: 'noopener', textContent: 'Privacy' });
    if (!label) text.append(priv());   // nothing to switch: just the way to the privacy page
    else { if (label === "Don't track me") text.append(priv(), ' · '); text.append(mk('button', { type: 'button', textContent: label, id: 'dk-notrack', onclick: fn })); }
    show(true);
    if (!collapse) return;
    if (ls(SEEN) === '1') show(false);
    else fold = setTimeout(() => { if (!note.matches(':hover,:focus-within')) { show(false); ls(SEEN, '1'); } }, 6000);
  };
  const close = () => { if (t0 != null) { const ms = Math.min(performance.now() - t0, 1800000); if (ms >= 100) q.push([cur, Math.round(ms)]); t0 = null; } };
  const flush = async () => {
    clearTimeout(timer); timer = 0; close(); if (document.visibilityState === 'visible') t0 = performance.now();
    if (!on || !q.length || !tok) return;
    const s = q.splice(0, 50), r = await post({ t: 'ev', tok, q: ++seq, s });
    if (r.tok) tok = r.tok; else if (r.error === 'expired') { tok = ''; await begin(); }
    arm();
  };
  const arm = () => { if (!timer && on) timer = setTimeout(flush, 15000); };
  async function begin() {
    let k = ls('decks:vk:' + id); if (!k) ls('decks:vk:' + id, k = rid());
    const r = await post({ t: 'start', d: id, l: link, k });
    if (r.why === 'own') { say("Preview: viewers see a notice here. Your own views aren't counted", 0, 0, true); return 'own'; }
    if (!r.track) return false;
    tok = r.tok; seq = 0; q = []; t0 = document.visibilityState === 'visible' ? performance.now() : null; on = true; arm();
    say('The owner can see how this deck is viewed', "Don't track me", stop, true);
    return true;
  }
  const turnOn = async () => { ls(OFF, null); if (!(await begin())) note.remove(); };
  async function stop() {
    on = false; close(); q = []; clearTimeout(timer); timer = 0;
    ls(OFF, '1'); ls('decks:vk:' + id, null);
    if (tok) post({ t: 'forget', tok }); tok = '';
    say('Tracking is off for you', 'Turn on', turnOn);
  }
  document.addEventListener('visibilitychange', () => { if (!on) return; if (document.visibilityState === 'hidden') { close(); flush(); } else if (t0 == null) t0 = performance.now(); });
  addEventListener('pagehide', () => { if (on) { close(); flush(); } });
  const api = { slide(i) { if (i === cur) return; if (on) close(); cur = i; if (on) { if (document.visibilityState === 'visible') t0 = performance.now(); arm(); } } };
  if (dnt) say('Your browser asked not to be tracked, so nothing is recorded', 0, 0, true);   // no request at all
  else if (ls(OFF) === '1') say('Tracking is off for you', 'Turn on', turnOn);
  else if (!(await begin())) { note.remove(); return; }
  return api;
}
