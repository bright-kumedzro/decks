/* Publish: sign in (email link), upload the slide images one by one, then the deck JSON. Gives an unlisted /d/<id> link.
   Speaker notes are never uploaded. If the server is missing Blob or the mailer, the dialog says exactly what to set. */
import { themeOf, loadFont } from '../player/themes.js';
import { drawStatement } from '../player/statement.js';
import { illo as illoPair } from './illo.js';
import { authSync } from '../authsync.js';

const LIMIT = { slides: 80, bytes: 40 * 1024 * 1024 };
const UPLOADS = 3;   // at most this many images in flight per deck (the server's size limit is checked per request, so keep the overshoot small)
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k in n) n[k] = v; else n.setAttribute(k, v); } n.append(...kids.flat().filter(Boolean)); return n; };
const illo = (slot) => illoPair(slot, 220, 143);
const WAIT_POLL = 3000, WAIT_MAX = 15 * 60_000;   // while waiting for the sign-in link: ask the server this often, give up after this long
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
  let me = null, busy = false, waiting = null;
  const close = el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => dlg.close() });
  const set = (kids, acts = []) => { body.replaceChildren(...[].concat(kids).filter(Boolean)); actions.replaceChildren(...acts, close); };   // null entries (optional parts) are skipped, not shown as the text "null"
  const onFocus = () => { if (!dlg.open || busy) return; if (waiting) waiting.poll(); else if (me && !me.email) check(); };
  addEventListener('focus', onFocus);
  dlg.addEventListener('close', () => waiting?.stop());

  /* After the sign-in email is sent: this tab keeps the deck and waits. It hears about the sign-in from the other tab
     (BroadcastChannel / storage event) and polls as a last resort, so nothing needs focus. Then it publishes by itself. */
  function wait() {
    waiting?.stop();
    let timer = 0, stopped = false, checking = false;
    const t0 = Date.now();
    const poll = async () => {
      if (stopped || checking || busy) return;
      if (Date.now() - t0 > WAIT_MAX) { w.stop(); return; }
      checking = true;
      try { const m = await api('GET', '/api/auth/me'); if (!stopped && m.email) { me = m; w.stop(); ready({ auto: true }); } } catch {} finally { checking = false; }
    };
    const sync = authSync((m) => { if (m.t === 'signed-in') { if (dlg.open && !stopped) sync.send('ack', m.n); poll(); } });
    timer = setInterval(poll, WAIT_POLL);
    const w = waiting = { poll, stop() { if (stopped) return; stopped = true; clearInterval(timer); sync.close(); if (waiting === w) waiting = null; } };
  }

  async function check() {
    try { me = await api('GET', '/api/auth/me'); } catch { me = null; set([illo('offline'), el('p', { text: 'Publishing needs the Decks server, which is not reachable from here. Everything else still works on this device.' })]); return; }
    if (!me.configured) return set([illo('publish-not-configured'),
      el('p', { text: 'Publishing is not set up on this server yet. Everything else works locally, and your deck is safe on this device.' }),
      el('p', { class: 'muted small', text: 'If this is your server, the setup steps are in the README (Environment variables).' })]);
    if (!me.email) return signIn();
    ready();
  }

  const sendLink = (email) => api('POST', '/api/auth/request', { email, deck: getDeck()?.title || '' });

  function waitView(email) {
    wait();
    const status = el('p', { class: 'muted', role: 'status', text: '' });
    const resend = el('button', { class: 'btn', type: 'button', text: 'Resend link', onclick: async () => {
      resend.disabled = true; status.textContent = 'Sending…';
      try { await sendLink(email); status.textContent = 'Sent again. If that address can publish, the link is on its way.'; }
      catch (err) { status.textContent = err.status === 429 ? 'Too many tries. Wait a little and try again.' : 'Could not send the link. Try again in a moment.'; }
      setTimeout(() => { resend.disabled = false; }, 4000);
    } });
    set([el('div', { class: 'pub-wait' }, el('p', { class: 'pub-wait-h', text: 'Check your email and open the link.' }),
      el('p', { text: 'Keep this tab open: publishing continues here automatically.' }),
      el('p', { class: 'muted small', text: 'If that address can publish, a sign-in link is on its way. It works once and expires in 15 minutes.' }), status)],
      [el('button', { class: 'btn', type: 'button', id: 'pub-other', text: 'Use a different email', onclick: () => signIn() }), resend]);
  }

  function signIn(msg) {
    waiting?.stop();
    const input = el('input', { type: 'email', id: 'pub-email', autocomplete: 'email', placeholder: 'you@example.com', required: true });
    const status = el('p', { class: 'muted', role: 'status', text: msg || '' });
    const form = el('form', { onsubmit: async (e) => {
      e.preventDefault(); status.textContent = 'Sending…';
      try { await sendLink(input.value); waitView(input.value.trim().toLowerCase()); }
      catch (err) { status.textContent = err.status === 429 ? 'Too many tries. Wait a little and try again.' : 'Could not send the link. Check the address and try again.'; }
    } }, el('p', { text: 'Publishing creates a link anyone can open, so you sign in first. We email you a one-time link, no password.' }),
      el('label', { class: 'field' }, el('span', { text: 'Your email' }), input), el('p', {}, el('button', { class: 'btn primary', type: 'submit', text: 'Email me a sign-in link' })), status);
    set([form]); input.focus();
  }

  /* The Share panel, like Google Sheets: the public link on top (copy, open, native share), and below it "Share by email" with
     address chips and a short note. Who it was sent to is remembered only on this device (deck.published.sharedWith, saved
     with the deck in IndexedDB); the server never keeps recipients and the public store never sees them. */
  const MAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/, MAX_TO = 10, NOTE_MAX = 280;
  function sharePanel(deck, pub, fresh) {
    const url = pub.url, pending = [];
    const copyBtn = el('button', { class: 'btn primary', type: 'button', id: 'pub-copy', text: 'Copy link' });
    let copiedTimer = 0;
    copyBtn.onclick = async () => {
      try { await navigator.clipboard.writeText(url); } catch { $('pub-link').select(); try { document.execCommand('copy'); } catch {} }
      copyBtn.textContent = 'Copied ✓'; copyBtn.classList.add('copied'); toast('Link copied');
      clearTimeout(copiedTimer); copiedTimer = setTimeout(() => { copyBtn.textContent = 'Copy link'; copyBtn.classList.remove('copied'); }, 2200);
    };
    const nativeShare = typeof navigator.share === 'function' ? el('button', { class: 'btn', type: 'button', id: 'pub-share', text: 'Share…', onclick: async () => { try { await navigator.share({ title: deck.title, url }); } catch {} } }) : null;

    const chips = el('div', { class: 'chips', id: 'sh-chips' });
    const input = el('input', { type: 'text', id: 'sh-in', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, placeholder: 'Add email addresses', 'aria-label': 'Email addresses to share with' });
    const note = el('textarea', { id: 'sh-note', rows: 2, maxLength: NOTE_MAX, placeholder: 'Add a note (optional)', 'aria-label': 'Note (optional, up to 280 characters)' });
    const count = el('span', { class: 'muted small', text: `0 / ${NOTE_MAX}` });
    const msg = el('p', { class: 'muted small', role: 'status', id: 'sh-msg', text: '' });
    const send = el('button', { class: 'btn primary', type: 'button', id: 'sh-send', text: 'Send', disabled: true });
    const done = el('ul', { class: 'shared-with', id: 'sh-done', 'aria-label': 'Shared with' });
    const draw = () => {
      // the input stays in place (moving a focused element would blur it, and typing would stop mid-word)
      for (const c of [...chips.querySelectorAll('.chip')]) c.remove();
      for (const e of pending) input.before(el('span', { class: 'chip' }, e, el('button', { type: 'button', class: 'chip-x', 'aria-label': `Remove ${e}`, text: '×', onclick: () => { pending.splice(pending.indexOf(e), 1); draw(); input.focus(); } })));
      if (!input.isConnected) chips.append(input);
      send.disabled = !pending.length && !input.value.trim();
    };
    /* Turn what was typed or pasted into chips. Separators: space, comma, semicolon, new line. While typing, the last word stays
       in the box; on Enter, blur or Send everything is taken. Anything that is not an address stays in the box, named in a message. */
    const take = (final) => {
      const parts = input.value.split(/[\s,;]+/), tail = final ? [] : [parts.pop()], keep = []; let full = false;
      for (const t of parts.filter(Boolean)) {
        const e = t.toLowerCase();
        if (e.length > 254 || !MAIL_RE.test(e)) { keep.push(t); continue; }
        if (pending.includes(e)) continue;
        if (pending.length >= MAX_TO) { full = true; keep.push(t); continue; }
        pending.push(e);
      }
      input.value = [...keep, ...tail].join(' ');
      msg.className = keep.length ? 'err small' : 'muted small';
      msg.textContent = full ? `Up to ${MAX_TO} people at a time.` : keep.length ? `Not an email address: ${keep.slice(0, 3).join(', ')}${keep.length > 3 ? '…' : ''}` : '';
      draw();
    };
    input.addEventListener('input', () => take(false));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); take(true); }
      else if (e.key === 'Backspace' && !input.value && pending.length) { pending.pop(); draw(); }
    });
    input.addEventListener('blur', () => take(true));
    chips.addEventListener('click', (e) => { if (e.target === chips) input.focus(); });
    note.addEventListener('input', () => { count.textContent = `${[...note.value].length} / ${NOTE_MAX}`; });

    const drawDone = () => {
      const list = (pub.sharedWith || []).slice().sort((a, b) => b.at - a.at);
      done.replaceChildren(...list.map((s) => el('li', {}, el('span', { text: s.email }), el('span', { class: 'muted small', text: new Date(s.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) }))));
      doneWrap.hidden = !list.length;
    };
    const doneWrap = el('div', { class: 'shared-wrap' }, el('p', { class: 'sh-h', text: 'Shared with' }), done, el('p', { class: 'muted small', text: 'Remembered on this device only.' }));
    send.onclick = async () => {
      take(true);
      if (!pending.length) { msg.className = 'err small'; msg.textContent = 'Add at least one email address.'; return; }
      send.disabled = true; msg.className = 'muted small'; msg.textContent = 'Sending…';
      try {
        const r = await api('POST', `/api/decks/${pub.id}/share`, { emails: pending, note: note.value });
        const at = Date.now(), have = new Map((pub.sharedWith || []).map((s) => [s.email, s]));
        for (const e of r.accepted) have.set(e, { email: e, at });
        pub.sharedWith = [...have.values()]; await save();
        msg.textContent = `Sent to ${r.accepted.length} ${r.accepted.length === 1 ? 'person' : 'people'}.${r.rejected ? ` ${r.rejected} did not look like an address and was skipped.` : ''}`;
        pending.length = 0; input.value = ''; note.value = ''; count.textContent = `0 / ${NOTE_MAX}`; draw(); drawDone();
      } catch (e) { msg.className = 'err small'; msg.textContent = e.message || 'Could not send. Try again.'; send.disabled = false; }
    };
    draw(); drawDone();
    return el('div', { class: 'pub-live' },
      el('p', { class: 'pub-live-h', text: fresh ? 'Your deck is live ✓' : 'Your deck is live' }),
      el('p', { class: 'sh-h', text: 'Anyone with the link can view' }),
      el('div', { class: 'link-out' }, el('input', { type: 'text', readOnly: true, value: url, id: 'pub-link', 'aria-label': 'Public link (anyone with it can view)', onfocus: (e) => e.target.select() }), copyBtn),
      el('div', { class: 'pub-live-acts' }, el('a', { class: 'btn', id: 'pub-open', href: url, target: '_blank', rel: 'noopener', text: 'Open' }), nativeShare),
      fresh ? el('p', { class: 'muted small', text: `We also emailed the link to ${me.email}.` }) : null,
      el('div', { class: 'sh-mail' }, el('p', { class: 'sh-h', text: 'Share by email' }), chips,
        el('div', { class: 'sh-note' }, note, count),
        el('div', { class: 'sh-row' }, send, msg), doneWrap));
  }

  function ready({ auto = false, fresh = false } = {}) {
    const deck = getDeck(), pub = deck.published, live = !!(pub && pub.at), pending = !!(pub && !pub.at);
    const slides = deck.slides.filter((s) => s.type === 'image' || s.type === 'statement').length;
    const bytes = Object.entries(deck.assets).reduce((n, [a, m]) => n + (m.size || 0), 0);
    const tooBig = deck.slides.length > LIMIT.slides || bytes > LIMIT.bytes;
    const link = live ? sharePanel(deck, pub, fresh) : null;
    const prog = el('progress', { max: 1, value: 0, hidden: true, 'aria-label': 'Upload progress' }), status = el('p', { role: 'status', class: 'muted', text: '' });
    const go = el('button', { class: 'btn primary', type: 'button', id: 'pub-go', text: live ? 'Update published deck' : pending ? 'Resume publishing' : 'Publish', disabled: tooBig, onclick: () => run(go, prog, status) });
    const acts = [];
    if (pub) {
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
    if (auto && !tooBig && !busy) run(go, prog, status);   // signed in while waiting: publish now, nobody has to press anything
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
    const deck = getDeck(), first = !deck.published?.at;
    try {
      await publishOnce(deck, prog, status, false);
      toast('Published'); ready({ fresh: first });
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
      deck.published = { id: pub.id, url: r.url, at: Date.now(), ...(pub.sharedWith ? { sharedWith: pub.sharedWith } : {}), assets: Object.fromEntries(Object.entries(pub.assets).filter(([k]) => keep.has(k))) };
      await save();
    } catch (e) {
      if (e.status === 404 && deck.published && !retried) { delete deck.published; return publishOnce(deck, prog, status, true); }   // it was deleted elsewhere: start again
      throw e;
    }
  }

  return { listPublished, unpublish, open() { dlg.showModal(); set([el('p', { class: 'muted', text: 'Checking…' })]); check(); } };
}
