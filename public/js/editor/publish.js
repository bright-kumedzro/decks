/* Publish: sign in (email link), upload the slide images one by one, then the deck JSON. Gives an unlisted /d/<id> link.
   Speaker notes are never uploaded. If the server is missing Blob or the mailer, the dialog says exactly what to set. */
import { themeOf, loadFont } from '../player/themes.js';
import { drawStatement } from '../player/statement.js';
import { illo as illoPair } from './illo.js';

const LIMIT = { slides: 80, bytes: 40 * 1024 * 1024 };
const UPLOADS = 3;   // at most this many images in flight per deck (the server's size limit is checked per request, so keep the overshoot small)
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k in n) n[k] = v; else n.setAttribute(k, v); } n.append(...kids.flat().filter(Boolean)); return n; };
const illo = (slot) => illoPair(slot, 220, 143);
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';

async function api(method, path, body, headers = {}) {
  const raw = body instanceof Blob;
  const r = await fetch(path, { method, headers: { ...(raw ? { 'Content-Type': 'application/octet-stream' } : method !== 'GET' ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw ? body : body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { status: r.status, body: j });
  return j;
}

export function initPublish({ getDeck, blobs, save, toast }) {
  const dlg = $('dlg-publish'), body = $('pub-body'), actions = $('pub-actions');
  let me = null, busy = false;
  const close = el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => dlg.close() });
  const set = (kids, acts = []) => { body.replaceChildren(...[].concat(kids).filter(Boolean)); actions.replaceChildren(...acts, close); };   // null entries (optional parts) are skipped, not shown as the text "null"
  const onFocus = () => { if (dlg.open && me && !me.email && !busy) check(); };
  addEventListener('focus', onFocus);

  async function check() {
    try { me = await api('GET', '/api/auth/me'); } catch { me = null; set([illo('offline'), el('p', { text: 'Publishing needs the Decks server, which is not reachable from here. Everything else still works on this device.' })]); return; }
    if (!me.configured) return set([illo('publish-not-configured'),
      el('p', { text: 'Publishing is not set up on this server yet. Everything else works locally, and your deck is safe on this device.' }),
      el('p', { class: 'muted small', text: 'If this is your server, the setup steps are in the README (Environment variables).' })]);
    if (!me.email) return signIn();
    ready();
  }

  function signIn(msg) {
    const input = el('input', { type: 'email', id: 'pub-email', autocomplete: 'email', placeholder: 'you@example.com', required: true });
    const status = el('p', { class: 'muted', role: 'status', text: msg || '' });
    const form = el('form', { onsubmit: async (e) => {
      e.preventDefault(); status.textContent = 'Sending…';
      try { await api('POST', '/api/auth/request', { email: input.value }); status.textContent = 'If that address can publish, a sign-in link is on its way. Open it on this device, then come back here.'; }
      catch (err) { status.textContent = err.status === 429 ? 'Too many tries. Wait a little and try again.' : 'Could not send the link. Check the address and try again.'; }
    } }, el('p', { text: 'Publishing creates a link anyone can open, so you sign in first. We email you a one-time link, no password.' }),
      el('label', { class: 'field' }, el('span', { text: 'Your email' }), input), el('p', {}, el('button', { class: 'btn primary', type: 'submit', text: 'Email me a sign-in link' })), status);
    set([form]); input.focus();
  }

  function ready() {
    const deck = getDeck(), pub = deck.published, live = !!(pub && pub.at), pending = !!(pub && !pub.at);
    const slides = deck.slides.filter((s) => s.type === 'image' || s.type === 'statement').length;
    const bytes = Object.entries(deck.assets).reduce((n, [a, m]) => n + (m.size || 0), 0);
    const tooBig = deck.slides.length > LIMIT.slides || bytes > LIMIT.bytes;
    const link = live ? el('div', { class: 'field' }, el('span', { text: 'Link (anyone with it can view)' }), el('div', { class: 'link-out' }, el('input', { type: 'text', readOnly: true, value: pub.url, id: 'pub-link', 'aria-label': 'Public link', onfocus: (e) => e.target.select() }),
      el('button', { class: 'btn', type: 'button', text: 'Copy', onclick: async () => { try { await navigator.clipboard.writeText(pub.url); toast('Link copied'); } catch { $('pub-link').select(); } } }))) : null;
    const prog = el('progress', { max: 1, value: 0, hidden: true, 'aria-label': 'Upload progress' }), status = el('p', { role: 'status', class: 'muted', text: '' });
    const go = el('button', { class: 'btn primary', type: 'button', id: 'pub-go', text: live ? 'Update published deck' : pending ? 'Resume publishing' : 'Publish', disabled: tooBig, onclick: () => run(go, prog, status) });
    const acts = [];
    if (pub) {
      if (live) acts.push(el('a', { class: 'btn', href: pub.url, target: '_blank', rel: 'noopener', text: 'Open', style: 'display:inline-grid;place-items:center;text-decoration:none' }));
      acts.push(el('button', { class: 'btn danger', type: 'button', text: 'Unpublish', onclick: async () => {
        if (!(await unpublish(pub.id, 'this deck'))) return;
        ready();
      } }));
    }
    acts.push(go);
    set([el('p', { text: `Signed in as ${me.email}.` }),
      el('p', { class: 'muted', text: `${slides} slide${slides === 1 ? '' : 's'}, about ${mb(bytes)}. Speaker notes are not published.${live ? ' This deck is live.' : ''}` }),
      pending ? el('p', { class: 'muted', text: 'An earlier publish did not finish. Publish to resume it, or unpublish to discard what was uploaded.' }) : null,
      tooBig ? el('p', { class: 'err', text: `Published decks can have up to ${LIMIT.slides} slides and ${mb(LIMIT.bytes)}.` }) : null, link, prog, status], acts);
  }

  async function ogBlob(deck) {
    const first = deck.slides.find((s) => s.type === 'image' || s.type === 'statement');
    const c = el('canvas'); c.width = 1200; c.height = 675;
    if (first.type === 'image') { const bm = await createImageBitmap(blobs.get(first.asset).blob); c.getContext('2d').drawImage(bm, 0, 0, 1200, 675); }
    else { const th = themeOf(deck, first); await loadFont(th.font); drawStatement(c, first, th); }
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
    // the card is named after its content, so a changed first slide gets a new URL and no cache keeps showing the old image
    const h = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return { blob, id: 'og' + [...new Uint8Array(h).slice(0, 6)].map((b) => b.toString(16).padStart(2, '0')).join('') };
  }

  /* Unpublish by id: works for decks whose local copy was deleted too. Resolves true when it is gone. */
  async function unpublish(id, what) {
    if (!confirm(`Unpublish ${what}? The link stops working and the images are deleted from the server.`)) return false;
    try { await api('DELETE', `/api/decks/${id}`); } catch (e) { if (e.status !== 404) { toast(e.message); return false; } }
    const d = getDeck(); if (d?.published?.id === id) { delete d.published; await save(); }
    toast('Unpublished'); return true;
  }
  async function listPublished() {
    const who = await api('GET', '/api/auth/me');   // ask first: a signed-out GET /api/decks would be a 401 in the console
    return who.email ? (await api('GET', '/api/decks')).decks : [];
  }

  async function run(btn, prog, status) {
    busy = true; btn.disabled = true; prog.hidden = false; prog.removeAttribute('value');
    const deck = getDeck();
    try {
      await publishOnce(deck, prog, status, false);
      toast('Published'); ready();
    } catch (e) {
      status.textContent = e.message || 'Something went wrong.'; status.className = 'err'; btn.disabled = false; prog.hidden = true;
      if (e.status === 401) { me = null; check(); }
    } finally { busy = false; }
  }

  async function publishOnce(deck, prog, status, retried) {
    let pub = deck.published || null;
    try {
      status.textContent = 'Preparing…';
      if (!pub) {
        const made = await api('POST', '/api/decks');
        // remember the id on this device straight away: if an upload fails, the next try resumes it (or it can be unpublished)
        pub = deck.published = { id: made.id, url: made.url, at: 0, assets: {} }; await save();
      }
      const used = [...new Set(deck.slides.map((s) => s.asset).filter(Boolean))];
      const og = await ogBlob(deck);
      const todo = used.filter((a) => !pub.assets[a]);
      const jobs = [...todo.map((a) => [a, blobs.get(a).blob])]; if (!pub.assets[og.id]) jobs.push([og.id, og.blob]);
      let done = 0; prog.max = Math.max(1, jobs.length); prog.value = 0;
      const queue = [...jobs];
      const worker = async () => {
        for (let j = queue.shift(); j; j = queue.shift()) {
          try {
            const r = await api('PUT', `/api/decks/${pub.id}/asset/${j[0]}`, j[1]);
            pub.assets[j[0]] = r.url; prog.value = ++done; status.textContent = `Uploading ${done} of ${jobs.length}…`;
          } catch (e) { queue.length = 0; throw e; }
        }
      };
      await Promise.all(Array.from({ length: UPLOADS }, worker));
      if (jobs.length) await save();   // what is already uploaded survives a failure later
      status.textContent = 'Publishing…';
      const assets = {};
      for (const a of [...used, og.id]) { const m = deck.assets[a] || { w: 1200, h: 675 }; assets[a] = { url: pub.assets[a], w: m.w, h: m.h }; }
      const out = {
        version: 1, title: deck.title, aspect: '16:9', theme: deck.theme, og: og.id, assets,
        slides: deck.slides.map(({ notes, ...s }) => s),
      };
      const r = await api('PUT', `/api/decks/${pub.id}`, { deck: out });
      const keep = new Set([...used, og.id]);
      deck.published = { id: pub.id, url: r.url, at: Date.now(), assets: Object.fromEntries(Object.entries(pub.assets).filter(([k]) => keep.has(k))) };
      await save();
    } catch (e) {
      if (e.status === 404 && deck.published && !retried) { delete deck.published; return publishOnce(deck, prog, status, true); }   // it was deleted elsewhere: start again
      throw e;
    }
  }

  return { listPublished, unpublish, open() { dlg.showModal(); set([el('p', { class: 'muted', text: 'Checking…' })]); check(); } };
}
