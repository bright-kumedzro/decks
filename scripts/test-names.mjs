// Names on accounts (no browser): node scripts/test-names.mjs
// The validator, the name API and its limits, how names are set (code, Google, prompt, menu), and where they show: presence, Share,
// Analytics, emails (From display name, subject, greeting), with the fallbacks, who sees what, and no leaks on public pages.
import { createHash, randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { startDev } from './dev.mjs';
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';
import { db } from '../lib/db.js';
import { __setGoogle } from '../lib/google.js';
import { mockGoogle } from './lib/mockgoogle.mjs';
import { cleanName, initialsOf, NAME_MAX } from '../public/js/doc/name.js';
import { personOf, firstName } from '../public/js/doc/people.js';
import { viaName, inviteEmail, viewEmail, passkeyAddedEmail } from '../lib/emails.js';
import { cleanProps } from '../lib/events.js';
import { cleanDetails } from '../lib/audit.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = +process.env.TEST_PORT || 3116, URL0 = `http://localhost:${PORT}`, WS0 = `ws://localhost:${PORT}`;
const dev = await startDev({ port: PORT, quiet: true, env: { ALLOWED_OWNERS: 'owner@example.com,newbie@example.com,old@example.com,named@example.com,goog@example.com,goog2@example.com,unnamed.owner@example.com,googthree@example.com,rate@example.com', OWNER_KEY: 'owner-key-owner-key-owner-key-1234' } });
const sql = dev.sql; await db();
const J = { 'Content-Type': 'application/json', Origin: URL0 };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const sha = (b) => createHash('sha256').update(b).digest('hex');
const reset = () => sql`DELETE FROM rate_limits`;
const BAD = [String.fromCharCode(0x202e), String.fromCharCode(0x200b), String.fromCharCode(0x2066), String.fromCharCode(0xfeff), String.fromCharCode(0x200d)];

/* a signed-in person without the email dance: a user row (optionally named) and a session row */
async function person(email, name = null, { age = '2 days' } = {}) {
  const [u] = await sql`INSERT INTO users (email, name, name_set_at, created_at) VALUES (${email}, ${name}, ${name ? new Date() : null}, now() - ${age}::interval)
    ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, name_set_at = EXCLUDED.name_set_at RETURNING id`;
  await sql`UPDATE deck_members SET user_id = ${u.id} WHERE email = ${email} AND user_id IS NULL`;
  const raw = randomBytes(32).toString('base64url');
  await sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${sha(raw)}, ${u.id}, now() + interval '1 day')`;
  return { email, id: u.id, cookie: `__Host-decks_session=${raw}` };
}
const call = (who, method, path, body, extra = {}) => fetch(URL0 + path, { method, headers: { ...J, ...(who ? { Cookie: who.cookie } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
const get = (who, path, extra = {}) => fetch(URL0 + path, { redirect: 'manual', headers: { ...(who ? { Cookie: who.cookie } : {}), ...extra } });
const me = async (who) => (await get(who, '/api/auth/me')).json();
const setName = (who, name, source) => call(who, 'POST', '/api/auth/name', { name, ...(source ? { source } : {}) });
const IMG = WEBP(40, 30), AID = sha(IMG).slice(0, 32);
const deckJson = (n = 3) => ({ title: 'Names deck', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 40, h: 30, type: 'image/webp', size: IMG.length } },
  slides: Array.from({ length: n }, (_, i) => i === 0 ? { id: 's0', type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'fade', duration: 1000 }, steps: [], notes: 'secret notes' } : { id: 's' + i, type: 'statement', lines: ['Hello', 'world'], align: 'left', size: 'l', title: 'T' + i, notes: 'n', transition: { effect: 'fade', duration: 1000 }, steps: [] }) });
async function makeDeck(owner, { general = 'restricted' } = {}) {
  const id = (await (await call(owner, 'POST', '/api/decks', {})).json()).id;
  await fetch(`${URL0}/api/decks/${id}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
  const doc = new Y.Doc(); applyJson(doc, deckJson());
  await fetch(`${URL0}/api/decks/${id}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
  if (general !== 'restricted') await call(owner, 'PATCH', `/api/decks/${id}`, { general });
  return id;
}
const share = (owner, id, emails, role, extra = {}) => call(owner, 'POST', `/api/decks/${id}/members`, { emails, role, notify: false, ...extra });
const mailsTo = (to) => dev.mails.filter((m) => m.to === to);
const key = () => randomBytes(16).toString('base64url');

try {
  console.log('what a name may be');
  {
    const good = ['Ɛfua Mɔnsa', 'Kwame Nkrumah', "Zoë O'Neil", 'Zoë Smith', 'Jean-Luc Picard', 'Dr. Ama Boateng', 'A.J. Smith', 'Nana Yaa Asantewaa', 'María José', 'Åsa Öberg', '李小龙', 'Ama', 'O’Brien'];
    for (const n of good) ok(cleanName(n).ok, `accepted: ${n}`);
    ok(cleanName('  Ama   Mensah \n').name === 'Ama Mensah' && cleanName('O’Brien').name === "O'Brien", 'trimmed, whitespace collapsed, the typographic apostrophe normalised');
    ok(cleanName('Zoë').name === 'Zoë', 'NFC normalised (e + combining diaeresis becomes one character)');
    const refuse = { 'http://evil.example': 'link', 'https://x.co/a': 'link', 'ama@example.com': 'link', 'www.evil.com': 'link', 'acme.com': 'link', 'Visit acme.co.uk': 'link', 'a.b.cd': 'link', '12345': 'chars', 'bk1987': 'chars', 'Ama 2': 'chars', '': 'empty', '   ': 'empty', '-Ama': 'chars', "'x": 'chars', 'Ama_Mensah': 'chars', 'Ama <b>': 'chars', 'Ama"': 'chars', 'Ama;DROP': 'chars', 'Ama\u0000': 'chars', 'Ama\u0007': 'chars', 'Smile \u{1F600}': 'chars', 'Ama ❤️': 'chars', '\u{1F1EC}\u{1F1ED}': 'chars', 'Amá̂̃̄̅': 'chars' };
    for (const [n, why] of Object.entries(refuse)) { const r = cleanName(n); ok(!r.ok && r.reason === why, `refused (${why}): ${JSON.stringify(n).slice(0, 40)}`); }
    for (const c of BAD) ok(!cleanName('Ama' + c + 'Mensah').ok && !cleanName(c + 'Ama').ok, `refused: invisible or bidi character U+${c.codePointAt(0).toString(16)}`);
    ok(cleanName('x'.repeat(NAME_MAX)).ok && !cleanName('x'.repeat(NAME_MAX + 1)).ok && cleanName('x'.repeat(NAME_MAX + 1)).reason === 'long', `${NAME_MAX} characters pass, ${NAME_MAX + 1} do not`);
    ok(cleanName('é'.repeat(NAME_MAX)).ok && !cleanName('é'.repeat(NAME_MAX + 1)).ok, 'length counts what a person sees (e + accent is one character)');
    ok(!cleanName('x'.repeat(401)).ok && !cleanName(null).ok && !cleanName(42).ok && !cleanName({}).ok && !cleanName(['Ama']).ok, 'huge input and non-strings are refused');
    ok(initialsOf('Ama Mensah') === 'AM' && initialsOf('Kwame') === 'K' && initialsOf('Mary Jane Watson') === 'MW' && initialsOf('Ɛfua Mɔnsa') === 'ƐM' && initialsOf("Zoë O'Neil") === 'ZO' && initialsOf('') === '', 'initials: first letters of the first and last word, at most two');
    const p = personOf('bk1987@gmail.com'), q = personOf('bk1987@gmail.com', 'Bright Kumedzro'), r = personOf('bk1987@gmail.com', 'not a name 12');
    ok(p.name === 'bk1987' && p.initial === 'B' && q.name === 'Bright Kumedzro' && q.initial === 'BK' && q.email === 'bk1987@gmail.com' && q.color === p.color, 'personOf: the name and its initials, the guess without one, the colour always from the address');
    ok(r.name === 'bk1987', 'a stored value that is not a valid name is never used (falls back to the guess)');
    ok(firstName('ama.mensah@x.com') === 'Ama', 'the guess from the address is unchanged');
  }

  console.log('the name API');
  {
    await reset();
    const old = await person('old@example.com');           // an account from before names: older than the sign-up window, never confirmed
    const nm = await me(old);
    ok(nm.nameStep === 'offer' && nm.nameSet === false && nm.name === 'Old' && nm.guess === 'Old', 'an older unnamed account: step "offer", shown by the guess meanwhile');
    ok((await call(null, 'POST', '/api/auth/name', { name: 'Ama' })).status === 401, 'no session: 401');
    ok((await call(old, 'POST', '/api/auth/name', { name: 'Ama' }, { Origin: 'https://evil.example' })).status === 403, 'another origin: 403 (CSRF)');
    ok((await get(old, '/api/auth/name')).status === 405, 'POST only');
    for (const [n, why] of [['http://x.y', 'link'], ['12345', 'chars'], ['a@b.co', 'link'], ['', 'empty'], ['x'.repeat(51), 'long']]) {
      const r = await setName(old, n, 'menu'); const b = await r.json();
      ok(r.status === 400 && b.error === 'name' && b.reason === why, `the server refuses ${JSON.stringify(n).slice(0, 14)} (${why})`);
    }
    ok((await sql`SELECT name FROM users WHERE email = 'old@example.com'`)[0].name === null, 'nothing was stored by the refused attempts');
    for (let i = 0; i < 12; i++) await setName(old, 'x'.repeat(51), 'menu');
    const r1 = await setName(old, '  Ɛfua   Mɔnsa ', 'prompt');
    ok(r1.status === 200 && (await r1.json()).name === 'Ɛfua Mɔnsa', 'a typo, however many times, does not use up the day\'s changes; a good name is saved normalised');
    await sleep(150);
    const after = await me(old);
    ok(after.name === 'Ɛfua Mɔnsa' && after.nameSet === true && after.nameStep === null, 'me: the name, confirmed, no step left');
    const row = (await sql`SELECT name, name_set_at FROM users WHERE email = 'old@example.com'`)[0];
    ok(row.name === 'Ɛfua Mɔnsa' && row.name_set_at, 'users.name and users.name_set_at are set');
    const ev = await sql`SELECT props FROM product_events WHERE name = 'name_set' ORDER BY id DESC LIMIT 1`;
    ok(ev[0]?.props.source === 'prompt' && !JSON.stringify(ev[0].props).includes('Ɛfua'), 'product event name_set carries the source and no name');
    const au = await sql`SELECT details, actor_user_id FROM audit_log WHERE action = 'account.renamed' ORDER BY id DESC LIMIT 1`;
    ok(au[0]?.details.source === 'prompt' && au[0].actor_user_id === old.id && !JSON.stringify(au[0]).includes('Ɛfua'), 'audit account.renamed carries the source and no name');
    ok(JSON.stringify(cleanProps('name_set', { source: 'menu', name: 'Ama' })) === '{"source":"menu"}' && JSON.stringify(cleanDetails('account.renamed', { source: 'x', name: 'Ama' })) === '{}', 'the allow-lists drop a name and unknown sources');
    const unknownSrc = await setName(old, 'Ɛfua Mɔnsa', 'hacked'); await sleep(150);
    ok(unknownSrc.status === 200 && (await sql`SELECT details FROM audit_log WHERE action = 'account.renamed' ORDER BY id DESC LIMIT 1`)[0].details.source === 'menu', 'an unknown source is recorded as "menu"');

    // the rate limit: 10 saved changes a day (the ones above count: three saves so far)
    await reset();
    const rate = await person('rate@example.com', 'Rate Limit');
    let last = 0;
    for (let i = 0; i < 10; i++) last = (await setName(rate, 'Name ' + 'abcdefghijklmnop'[i], 'menu')).status;
    ok(last === 200, 'ten changes in a day are fine');
    const eleventh = await setName(rate, 'Name Z', 'menu');
    ok(eleventh.status === 429 && (await me(rate)).name === 'Name ' + 'abcdefghijklmnop'[9], 'the eleventh is refused (429) and the name stays');
    await reset();

    // a brand-new account: required, then saved with the signup source
    const fresh = await person('newbie@example.com', null, { age: '1 minute' });
    const fm = await me(fresh);
    ok(fm.nameStep === 'required' && fm.name === 'Newbie' && fm.guess === 'Newbie', 'a new account: step "required", prefill "Newbie"');
    ok((await setName(fresh, 'Newbie Person', 'signup')).status === 200 && (await me(fresh)).nameStep === null, 'one field, saved: no step left');
    await sleep(150);
    ok((await sql`SELECT props FROM product_events WHERE name = 'name_set' ORDER BY id DESC LIMIT 1`)[0].props.source === 'signup', 'recorded as source "signup"');
    // a named account is never asked again
    const named = await person('named@example.com', 'Named Person');
    ok((await me(named)).nameStep === null && (await me(null)).nameStep === undefined, 'a named account has no step; signed out there is nothing');
  }

  console.log('first sign-in by code: a new account must say what to call it');
  {
    await reset();
    const request = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'newbie@example.com' }) });
    const pre = /__Host-decks_pre=([\w-]+)/.exec(request.headers.get('set-cookie') || '')?.[1]; await request.text();
    // a second, brand-new address (an invitee with no account yet)
    await sql`DELETE FROM users WHERE email = 'newbie@example.com'`;
    const code = [...dev.mails].reverse().find((m) => m.to === 'newbie@example.com')?.text.match(/Your code: (\d{6})/)?.[1];
    const r = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: { ...J, Cookie: `__Host-decks_pre=${pre}` }, body: JSON.stringify({ email: 'newbie@example.com', code }) });
    const cookie = r.headers.get('set-cookie').split(';')[0], who = { cookie };
    const m = await me(who);
    ok(r.ok && m.email === 'newbie@example.com' && m.nameStep === 'required' && m.nameSet === false, 'signing in to a new account says nameStep: "required" (the browser shows the step before the app)');
    ok((await sql`SELECT name, name_set_at FROM users WHERE email = 'newbie@example.com'`)[0].name === null, 'nothing is stored until the person confirms');
  }

  console.log('Continue with Google');
  {
    const g = await mockGoogle();
    process.env.GOOGLE_CLIENT_ID = g.clientId; process.env.GOOGLE_CLIENT_SECRET = 'test-secret'; __setGoogle(g.endpoints);
    const cookieOf = (r, n) => (r.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith(n + '='));
    async function via(email, claims = {}, cookie) {
      await reset();
      Object.assign(g, { who: { email }, claims, header: {} });
      const s = await get(cookie ? { cookie } : null, '/api/auth/google'), jar = cookieOf(s, '__Host-decks_goog');
      const a = await fetch(s.headers.get('location'), { redirect: 'manual' }), back = new URL(a.headers.get('location'));
      const cb = await get(null, back.pathname + back.search, { Cookie: jar });
      return { cb, who: { cookie: cookieOf(cb, '__Host-decks_session') } };
    }
    const a = await via('goog@example.com', { name: 'Kwame Nkrumah', picture: 'https://example.com/p.jpg' });
    const ma = await me(a.who);
    ok(a.cb.status === 302 && ma.name === 'Kwame Nkrumah' && ma.nameSet === true && ma.nameStep === null, 'Google: its name is used and confirmed (no step)');
    const ua = (await sql`SELECT * FROM users WHERE email = 'goog@example.com'`)[0];
    ok(ua.name === 'Kwame Nkrumah' && ua.name_set_at && !Object.values(ua).some((v) => /example\.com\/p\.jpg|picture/.test(String(v))), 'stored: the name and when; no picture');
    await sleep(150);
    ok((await sql`SELECT props FROM product_events WHERE name = 'name_set' ORDER BY id DESC LIMIT 1`)[0].props.source === 'google', 'event source "google"');
    const b = await via('goog2@example.com', { name: undefined, given_name: 'Zoë', family_name: "O'Neil" });
    ok((await me(b.who)).name === "Zoë O'Neil", 'no `name` claim: given_name + family_name');
    for (const [email, claims, why] of [['googthree@example.com', { name: 'http://evil.example' }, 'a link'], ['googthree@example.com', { name: 'a@b.co' }, 'an address'], ['googthree@example.com', { name: 'Smile \u{1F600}' }, 'an emoji'], ['googthree@example.com', { name: 'x'.repeat(80) }, 'too long'], ['googthree@example.com', { name: 'Ama' + BAD[0] + 'x' }, 'a bidi override']]) {
      const c = await via(email, claims), mc = await me(c.who);
      ok(c.cb.status === 302 && mc.nameSet === false && mc.nameStep === 'required' && mc.name === 'Googthree', `Google name that is ${why}: dropped, signed in, the app asks`);
    }
    ok((await sql`SELECT name FROM users WHERE email = 'googthree@example.com'`)[0].name === null, 'and nothing was stored');
    // a name the person chose is not overwritten by Google at the next sign-in
    await setName(a.who, 'Nana Kwame', 'menu');
    const again = await via('goog@example.com', { name: 'Someone Else' });
    ok((await me(again.who)).name === 'Nana Kwame', 'a chosen name is kept: Google never overwrites it');
    await g.close();
    __setGoogle(null);
  }

  console.log('Share: names with the email beneath, and no lookup oracle');
  {
    await reset();
    const owner = await person('owner@example.com', 'Bright Kumedzro'), ama = await person('ama.test@example.com', 'Ama Mensah'), noname = await person('plain.person@example.com');
    const id = await makeDeck(owner);
    await share(owner, id, ['ama.test@example.com', 'plain.person@example.com', 'pending@example.com', 'never.signed.in@example.com'], 'edit');
    const first = await (await get(owner, `/api/decks/${id}/members`)).json();
    ok(first.owner === 'owner@example.com' && first.ownerName === 'Bright Kumedzro', 'the owner row carries the owner\'s name');
    ok(first.members.every((m) => !('name' in m)) && first.members.length === 4, 'invited people who have not opened the deck show the email only (nobody can look up a name by typing an address)');
    const probe = await (await share(owner, id, ['owner@example.com', 'goog@example.com'], 'view')).json();
    ok(!JSON.stringify(probe).includes('Kwame') && !JSON.stringify(probe).includes('Nana'), 'inviting an address that has a named account does not reveal the name');
    await get(ama, `/api/decks/${id}`);                               // Ama opens the deck: from now on she is "seen"
    await get(noname, `/api/decks/${id}`);
    const after = await (await get(owner, `/api/decks/${id}/members`)).json();
    const byEmail = Object.fromEntries(after.members.map((m) => [m.email, m]));
    ok(byEmail['ama.test@example.com'].name === 'Ama Mensah', 'once she has opened the deck the people list shows her name (the page puts the email beneath)');
    ok(!('name' in byEmail['plain.person@example.com']) && !('name' in byEmail['pending@example.com']), 'no name: the email only; pending invites: the email only');
    const asEditor = await (await get(ama, `/api/decks/${id}/members`)).json();
    ok(asEditor.ownerName === 'Bright Kumedzro' && asEditor.members.find((m) => m.email === 'ama.test@example.com').name === 'Ama Mensah', 'editors see the same list');
    const meta = await (await get(ama, `/api/decks/${id}`)).json();
    ok(meta.ownerName === 'Bright Kumedzro' && meta.owner === 'owner@example.com', 'a member of the deck learns the owner\'s name');
    // the link-only visitor never learns the owner
    const open = await makeDeck(owner, { general: 'link_view' });
    const stranger = await person('stranger.link@example.com', 'Strange Person');
    const sm = await (await get(stranger, `/api/decks/${open}`)).json();
    ok(!('owner' in sm) && !('ownerName' in sm) && !JSON.stringify(sm).includes('Bright'), 'somebody with only the link learns neither the owner nor their name');
  }

  console.log('Analytics: invited viewers by name, owner and editors see the email, gate-typed addresses stay owner-only');
  {
    await reset();
    const owner = await person('owner@example.com', 'Bright Kumedzro'), editor = await person('editor.ed@example.com', 'Edith Editor'), viewer = await person('invitee.v@example.com', 'Vera Viewer'), plainv = await person('plain.v@example.com');
    const id = await makeDeck(owner, { general: 'link_view' }); await call(owner, 'PATCH', `/api/decks/${id}/settings`, { mode: 'every' });   // the per-viewer email is the "every new viewer" mode
    await share(owner, id, ['editor.ed@example.com'], 'edit'); await share(owner, id, ['invitee.v@example.com', 'plain.v@example.com'], 'view');
    const start = (k, who, extra = {}) => call(who, 'POST', '/api/v', { t: 'start', d: id, k, ...extra }, { 'User-Agent': UA });
    ok((await (await start(key(), viewer)).json()).track, 'a signed-in invited viewer starts a visit');
    await start(key(), plainv); await start(key(), null);
    const L = (await (await call(owner, 'POST', `/api/decks/${id}/links`, { name: 'Gated', askEmail: true })).json()).link;
    const gr = await call(null, 'POST', '/api/v', { t: 'gate', d: id, l: L.token, email: 'typed.at.gate@example.com' }, { 'User-Agent': UA });
    await call(null, 'POST', '/api/v', { t: 'start', d: id, k: key(), l: L.token }, { 'User-Agent': UA, Cookie: gr.headers.get('set-cookie').split(';')[0] });
    const own = await (await get(owner, `/api/decks/${id}/analytics`)).json(), ed = await (await get(editor, `/api/decks/${id}/analytics`)).json();
    const find = (a, l) => a.visits.find((v) => v.label === l);
    ok(find(own, 'Vera Viewer')?.email === 'invitee.v@example.com' && find(own, 'Vera Viewer').kind === 'account', 'owner: the invited viewer shows by name, the email beneath');
    ok(find(ed, 'Vera Viewer')?.email === 'invitee.v@example.com', 'editors: the same (they can already read the member list)');
    const plain = own.visits.find((v) => v.label === 'plain.v@example.com');
    ok(plain && plain.kind === 'account' && !('email' in plain), 'an invited viewer with no name shows by email as before (no duplicate line)');
    ok(own.visits.some((v) => v.kind === 'anonymous' && /^Viewer \d+$/.test(v.label) && !('email' in v)), 'anonymous visits stay "Viewer n", no name, no email');
    ok(!JSON.stringify(ed).includes('typed.at.gate@example.com') && JSON.stringify(own).includes('typed.at.gate@example.com'), 'a gate-typed address is owner-only (unchanged)');
    ok(!JSON.stringify(own.visits.filter((v) => v.kind !== 'account')).match(/Vera|Edith|Bright/), 'no account name on a visit that is not an account');
    const t = await (await get(owner, `/api/decks/${id}/analytics/visit/${find(own, 'Vera Viewer').id}`)).json();
    ok(t.label === 'Vera Viewer' && t.email === 'invitee.v@example.com', 'the visit timeline carries the name and the email too');
    // the view notification to the owner uses the name where known
    const notes = mailsTo('owner@example.com').filter((m) => /Vera Viewer just opened/.test(m.subject));
    ok(notes.length === 1 && /invitee\.v@example\.com/.test(notes[0].text) && /Vera Viewer/.test(notes[0].html), 'the owner\'s view email names the invitee (name in subject and heading, address in the body)');
    const entered = mailsTo('owner@example.com').find((m) => /^Someone just opened/.test(m.subject));
    ok(!!entered, 'an anonymous view is still "Someone"');
    const v = viewEmail({ title: 'T', who: 'plain.v@example.com', url: 'https://x/y', unsubUrl: 'https://x/u' });
    ok(/^plain\.v@example\.com just opened/.test(v.subject), 'a view by an unnamed member reads as before');
  }

  console.log('emails: sender name, subject, From display name');
  {
    await reset();
    const owner = await person('owner@example.com', 'Bright Kumedzro');
    const id = await makeDeck(owner);
    dev.mails.length = 0;
    await call(owner, 'POST', `/api/decks/${id}/members`, { emails: ['guest.one@example.com'], role: 'view', note: 'Hello there' });
    const m = mailsTo('guest.one@example.com')[0];
    ok(m && /^Bright Kumedzro invited you to view Names deck$/.test(m.subject), 'subject: "<Name> invited you to <deck>"');
    ok(m.from === '"Bright Kumedzro via Decks" <no-reply@brightkumedzro.com>' && m.replyTo === 'owner@example.com', 'From display name "Bright Kumedzro via Decks"; the address stays ours; replies go to the owner');
    ok(/Bright Kumedzro/.test(m.html) && /owner@example\.com/.test(m.html) && /Bright Kumedzro \(owner@example\.com\)/.test(m.text) && /Bright invited|Bright shared/.test(m.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')), 'body: the sender\'s name with their address beneath');
    const editInvite = await call(owner, 'POST', `/api/decks/${id}/members`, { emails: ['guest.two@example.com'], role: 'edit' }); await editInvite.text();
    ok(/^Bright Kumedzro invited you to edit Names deck$/.test(mailsTo('guest.two@example.com')[0].subject), 'an editor invite says "edit"');
    // an owner whose name has dots and an apostrophe; an owner with no name
    const dr = await person('dr.person@example.com', "Dr. Ama O'Neil-Boateng"); await sql`INSERT INTO users (email) VALUES ('dr.person@example.com') ON CONFLICT DO NOTHING`;
    await sql`UPDATE users SET name = ${"Dr. Ama O'Neil-Boateng"} WHERE email = 'dr.person@example.com'`;
    ok(viaName('x@y.com', "Dr. Ama O'Neil-Boateng") === '"Dr. Ama O\'Neil-Boateng via Decks"', 'the display name is double-quoted (it has dots)');
    ok(viaName('ama.mensah@x.com') === 'ama.mensah via Decks' && viaName('x@y.com', 'http://evil.example') === 'x via Decks', 'no name (or one that does not validate): the old display name from the mailbox');
    for (const n of [BAD[0] + 'Ama', 'Ama<ama@evil.example>', 'Ama"', 'Ama\r\nBcc: x@y.z']) ok(!/[<>\r\n\\]/.test(viaName('x@y.com', n).replace(/ via Decks$/, '')) && !viaName('x@y.com', n).includes('evil'), `sanitised: ${JSON.stringify(n).slice(0, 24)}`);
    const unnamed = await person('unnamed.owner@example.com'); await sql`UPDATE users SET name = NULL, name_set_at = NULL WHERE email = 'unnamed.owner@example.com'`;
    const id2 = await makeDeck(unnamed); dev.mails.length = 0;
    await share(unnamed, id2, ['guest.three@example.com'], 'view', { notify: true });
    const m3 = mailsTo('guest.three@example.com')[0];
    ok(m3 && /^unnamed\.owner@example\.com invited you to view/.test(m3.subject) && m3.from === 'unnamed.owner via Decks <no-reply@brightkumedzro.com>', 'an owner without a name: the address in the subject and the old From name, never blank');
    ok(/^Hi Ama,/m.test(passkeyAddedEmail({ name: 'Laptop', when: Date.now(), link: 'https://x', person: 'Ama Mensah' }).text) && !/^Hi /m.test(passkeyAddedEmail({ name: 'Laptop', when: Date.now(), link: 'https://x' }).text), 'the passkey-added email greets by first name when there is one');
    ok(/Hi Ama/.test(passkeyAddedEmail({ name: 'Laptop', when: Date.now(), link: 'https://x', person: 'Ama Mensah' }).html), '...in the HTML too');
    const inv = inviteEmail({ owner: 'o@x.com', ownerName: '<script>alert(1)</script>', title: 'T', slides: 1, url: 'https://x/y' });
    ok(!/<script/.test(inv.html) && /^o@x\.com invited you/.test(inv.subject), 'a name that is not valid never reaches an email (and would be escaped anyway)');
    const img = inviteEmail({ owner: 'o@x.com', ownerName: 'Ɛfua Mɔnsa', title: 'T', slides: 1, url: 'https://x/y' });
    ok(/>ƐM</.test(img.html), 'the invite avatar shows the two initials');
  }

  console.log('presence: the name, with the guess as the fallback; a rename reaches live sessions');
  {
    await reset();
    const owner = await person('owner@example.com', 'Bright Kumedzro'), ama = await person('ama.test@example.com', 'Ama Mensah'), plain = await person('kofi.test@example.com');
    await sql`UPDATE users SET name = NULL, name_set_at = NULL WHERE email = 'kofi.test@example.com'`;
    const id = await makeDeck(owner);
    await share(owner, id, ['ama.test@example.com', 'kofi.test@example.com'], 'edit');
    function open(who) {
      return new Promise((resolve) => {
        const ws = new WebSocket(`${WS0}/api/ws?deck=${id}&since=0`, { headers: { Origin: URL0, Cookie: who.cookie } });
        const o = { ws, msgs: [], hello: null, send: (m) => ws.send(JSON.stringify(m)), close: () => ws.close(),
          wait: async (pred, ms = 5000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; ) { const m = o.msgs.find(pred); if (m) return m; await sleep(20); } return null; } };
        ws.on('message', (d) => { const m = JSON.parse(d.toString()); o.msgs.push(m); if (m.t === 'hello') o.hello = m; });
        ws.on('open', async () => { await o.wait((m) => m.t === 'hello', 3000); resolve(o); });
        ws.on('error', () => resolve(o));
      });
    }
    const A = await open(owner), B = await open(ama), C = await open(plain);
    ok(B.hello.me.name === 'Ama Mensah' && B.hello.me.initial === 'AM' && B.hello.me.email === 'ama.test@example.com', 'hello: your own name and initials, from the account');
    ok(C.hello.me.name === 'Kofi' && C.hello.me.initial === 'K', 'an account with no name: the guess from the address, never blank');
    B.send({ t: 'p', s: 's1', f: 'title', x: 0.2, y: 0.3 });
    const seen = await A.wait((m) => m.t === 'p' && m.peers.some((p) => p.name === 'Ama Mensah' && p.f === 'title'));
    const peer = seen?.peers.find((p) => p.name === 'Ama Mensah');
    ok(peer && peer.initial === 'AM' && peer.email === 'ama.test@example.com' && peer.f === 'title', 'the others see the name, the initials and the email (tooltip), with the field she is in ("Ama Mensah is editing the title")');
    ok(A.hello.peers.every((p) => !/^Ama$/.test(p.name)), 'no first-name guess where a name exists');
    // rename: the others see it within seconds (the rename publishes a re-check), and the stored name is the new one
    const t0 = Date.now();
    const rn = await setName(ama, 'Ama Serwaa Mensah', 'menu'); await rn.text();
    const renamed = await A.wait((m) => m.t === 'p' && m.peers.some((p) => p.name === 'Ama Serwaa Mensah'), 6000);
    ok(rn.ok && renamed && renamed.peers.find((p) => p.name === 'Ama Serwaa Mensah').initial === 'AM', `a live rename reaches the other editors' presence (${Date.now() - t0} ms)`);
    // an update row's author is named too
    for (const s of [A, B, C]) s.close();
  }

  console.log('public pages never carry a name');
  {
    await reset();
    const owner = await person('owner@example.com', 'Zzyzx Qwertyuiop');
    const id = await makeDeck(owner, { general: 'link_view' });
    await share(owner, id, ['pub.member@example.com'], 'view');
    const member = await person('pub.member@example.com', 'Qqxx Memberperson'); await get(member, `/api/decks/${id}`);
    const bodies = [];
    for (const p of [`/d/${id}`, `/api/d/${id}`, `/api/d?id=${id}`, `/e/${id}`]) { const r = await get(null, p, { 'User-Agent': UA }); bodies.push(await r.text()); }
    const asMember = await get(member, `/d/${id}`, { 'User-Agent': UA }); bodies.push(await asMember.text());
    ok(bodies.length === 5 && !bodies.join('\n').match(/Zzyzx|Qwertyuiop|Qqxx|Memberperson/), 'neither the owner\'s nor a member\'s name is in a public /d/ page, its data, the editor shell, or what a member of the deck gets there');
    const anon = await (await get(null, `/api/decks/${id}`)).text();
    ok(!/Zzyzx/.test(anon), 'the deck API says nothing to an anonymous caller');
  }

  console.log('look-alikes, invisible letters, brands, mixed scripts (security review)');
  {
    const u = (...n) => String.fromCharCode(...n);
    for (const n of ['Kwabena Ɔforiwaa', 'Ɛfua Mɔnsa', "Zoë O'Neil", 'José-María', 'Nguyễn Văn An', 'Алексей Иванов', 'Γιάννης', 'محمد', '李小龙', 'ジョージ', 'O' + u(0x2bc) + 'Brien', 'Ŋ Ɖ Ʋ Ɣ Ƒ Ɔ', 'Dr. Ama Boateng', 'Mary Jane Watson Ama Kofi'])
      ok(cleanName(n).ok, `still accepted: ${n}`);
    ok(cleanName('O' + u(0x2bc) + 'Brien').name === "O'Brien", 'U+02BC is normalised to an apostrophe, not refused');
    const hidden = { 'Hangul filler U+3164': u(0x3164), 'U+115F': u(0x115f), 'U+1160': u(0x1160), 'half-width filler U+FFA0': u(0xffa0), 'combining grapheme joiner U+034F': u(0x34f), 'Khmer U+17B4': u(0x17b4), 'Khmer U+17B5': u(0x17b5), 'soft hyphen': u(0xad), 'word joiner': u(0x2060), 'Mongolian vowel separator': u(0x180e) };
    for (const [k, c] of Object.entries(hidden)) {
      ok(!cleanName(c).ok && !cleanName(c + c).ok, `${k} alone is not a name (no blank names)`);
      ok(!cleanName('Ama Mensah' + c).ok && !cleanName('Ama' + c + ' Mensah').ok, `${k} inside or after a real name is refused (no impersonation by padding)`);
    }
    const lure = { 'a brand': 'Decks Support', 'a Cyrillic e in Decks': 'D' + u(0x435) + 'cks Security', 'the sinological dot': 'paypal' + u(0xa78f) + 'com', 'modifier colon and clicks': 'https' + u(0x2d0) + u(0x1c0) + u(0x1c0) + 'x.com', 'modifier quotes': u(0x2ee) + 'Decks' + u(0x2ee), 'Cyrillic digits': 'Call ' + u(0x417, 0x41e, 0x417) + ' ' + u(0x1c0, 0x417, 0x417), 'a sentence': 'Your account is locked. Verify now', 'Admin': 'Ama Admin', 'Google': 'Google', 'Greek look-alike': 'Ama Dec' + u(0x3ba) + 's', 'Cyrillic security': 'Ama ' + u(0x455, 0x435) + 'curity', 'seven words': 'a b c d e f g', 'Verification': 'Ama Verification', 'Vercel': 'Vercel Ama', 'Resend': 'Resend', 'Noreply': 'Noreply', 'Helpdesk': 'Helpdesk Ama' };
    for (const [k, n] of Object.entries(lure)) ok(!cleanName(n).ok, `refused (${k})`);
    ok(cleanName('Decks Support').reason === 'reserved' && cleanName('D' + u(0x435) + 'cks Security').reason === 'mixed', 'with the reason: reserved word, mixed scripts');
    ok(cleanName('Ama ' + u(0x3b1, 0x3b2)).reason === 'mixed', 'Latin and Greek in one name is mixed');
    ok(cleanName('Dr. Ama').ok && cleanName('Ama Jr.').ok && cleanName('St. John').ok && cleanName('A.J. Smith').ok && !cleanName('Ama Smith.').ok && !cleanName('Mensah. Ama').ok, 'a dot only after a short word (Dr. Jr. St.) or in initials; never ends a sentence');
    ok(cleanName('a b c d e f').ok && !cleanName('a b c d e f g').ok, 'six words at most');
    ok(cleanName(u(0x1100).repeat(260)).reason === 'long' && cleanName('a'.repeat(81)).reason === 'long' && cleanName('a'.repeat(50)).ok, 'the code-point cap: 260 one-grapheme code points are "long"');
  }

  console.log('limits: refused attempts, long names, and a friendly error');
  {
    await reset();
    const lim = await person('rate@example.com', 'Rate Limit');
    const r = await setName(lim, String.fromCharCode(0x1100).repeat(260), 'menu'), b = await r.json();
    ok(r.status === 400 && b.reason === 'long', 'a name of 260 stacked code points is a friendly 400 ("long"), not a 500');
    ok((await sql`SELECT n FROM rate_limits WHERE key LIKE 'nm:%'`).length === 0, 'and it did not spend a slot of the daily limit');
    let status = 0;
    for (let i = 0; i < 32; i++) status = (await setName(lim, 'http://x.y', 'menu')).status;
    ok(status === 429, 'refused attempts are limited too (30 an hour per account)');
    ok((await setName(lim, 'Fine Name', 'menu')).status === 429, '...even for a good name until the hour passes');
    await reset();
    ok((await setName(lim, 'Fine Name', 'menu')).status === 200 && (await sql`SELECT name FROM users WHERE email = 'rate@example.com'`)[0].name === 'Fine Name', 'then it works again');
  }

  console.log('a name is shown only after a deliberate open (images, tracking and the stream do not count)');
  {
    await reset();
    const owner = await person('owner@example.com', 'Bright Kumedzro');
    const inv = await person('lure.target@example.com', 'Lure Target');
    const id = await makeDeck(owner, { general: 'link_view' });
    await share(owner, id, ['lure.target@example.com'], 'edit');
    const seen = async () => (await sql`SELECT seen_at FROM deck_members WHERE deck_id = ${id} AND email = 'lure.target@example.com'`)[0].seen_at;
    await get(inv, `/api/a/${id}/${AID}.webp`);
    await call(inv, 'POST', '/api/v', { t: 'start', d: id, k: key() }, { 'User-Agent': UA });
    const ws = await new Promise((res) => { const w = new WebSocket(`${WS0}/api/ws?deck=${id}&since=0`, { headers: { Origin: URL0, Cookie: inv.cookie } }); w.on('open', () => setTimeout(() => res(w), 600)); w.on('error', () => res(null)); });
    await sleep(300);
    ok(await seen() === null, 'an image request, a tracking start and a live stream do not mark the invitee as having opened the deck');
    ok(!('name' in (await (await get(owner, `/api/decks/${id}/members`)).json()).members[0]), 'so the owner still sees the email only');
    try { ws?.close(); } catch {}
    await get(inv, `/d/${id}`, { 'User-Agent': UA });
    ok(await seen() !== null, 'the /d/ page rendered for the signed-in member marks it');
    await sql`UPDATE deck_members SET seen_at = NULL WHERE deck_id = ${id}`;
    await get(inv, `/api/decks/${id}`);
    ok(await seen() !== null && (await (await get(owner, `/api/decks/${id}/members`)).json()).members[0].name === 'Lure Target', 'and so does the editor loading the deck; then the name shows');
  }

  console.log('migrations: one transaction, safe to run again');
  {
    const { __setSql } = await import('../lib/db.js');
    __setSql(sql);                       // a cold start: the whole list runs again over the existing database
    await db();
    const tg = (await sql`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname IN ('passkeys_cap', 'audit_guard', 'audit_notruncate', 'audit_user_gone')`)[0].n;
    ok(tg === 4, 'a second run leaves the four triggers in place (CREATE OR REPLACE, no drop window, no "already exists")');
    const c = (await sql`SELECT convalidated FROM pg_constraint WHERE conname = 'users_name_len'`)[0];
    ok(c && c.convalidated === true, 'the name length check was added NOT VALID and validated');
    let refused = false; try { await sql`UPDATE audit_log SET action = 'x' WHERE id = (SELECT min(id) FROM audit_log)`; } catch (e) { refused = /append-only/.test(e.message); }
    ok(refused, 'the append-only guard still refuses an UPDATE');
    let tx = false; try { await sql.transaction((t) => [t`SELECT 1`, t`SELECT no_such_column FROM users`]); } catch { tx = true; }
    ok(tx && typeof sql.transaction === 'function', 'the list runs through sql.transaction (all or nothing on an error)');
    const t0 = Date.now(); await db(); ok(Date.now() - t0 < 200, 'the fast path (all columns present) does not rerun anything');
  }

  console.log('mail: a refused sender name falls back to the default sender');
  {
    const { sendMail, __setMailer } = await import('../lib/mail.js');
    __setMailer(null);
    const saved = { key: process.env.RESEND_API_KEY, fetch: globalThis.fetch }, calls = [], errs = [], log = console.error;
    process.env.RESEND_API_KEY = 're_test';
    console.error = (...a) => errs.push(a.join(' '));
    try {
      const mk = (plan) => async (url, init) => {
        const body = JSON.parse(init.body); calls.push(body.from);
        const p = plan.shift();
        return new Response(p.body || '{}', { status: p.status });
      };
      const mail = { to: 'a@b.co', subject: 's', text: 't', html: '<p>t</p>', from: '"Kwabena ' + String.fromCharCode(0x186) + 'foriwaa via Decks" <no-reply@brightkumedzro.com>', replyTo: 'o@b.co' };
      globalThis.fetch = mk([{ status: 422, body: '{"message":"Invalid from field"}' }, { status: 200 }]);
      await sendMail(mail);
      ok(calls.length === 2 && /Kwabena/.test(calls[0]) && calls[1] === 'Decks <no-reply@brightkumedzro.com>', 'a 422 about the from field is retried once with the default sender');
      ok(errs.length === 1 && !/Kwabena/.test(errs[0]), 'the fallback is logged without the name');
      calls.length = 0; globalThis.fetch = mk([{ status: 422, body: '{"message":"Invalid to"}' }]);
      let threw = false; try { await sendMail(mail); } catch (e) { threw = /resend 422/.test(e.message); }
      ok(threw && calls.length === 1, 'a 4xx about something else is not retried');
      calls.length = 0; globalThis.fetch = mk([{ status: 500 }]);
      threw = false; try { await sendMail(mail); } catch { threw = true; }
      ok(threw && calls.length === 1, 'a 5xx is not retried');
      calls.length = 0; globalThis.fetch = mk([{ status: 422, body: 'from' }, { status: 422, body: 'from' }]);
      threw = false; try { await sendMail({ ...mail, from: undefined }); } catch { threw = true; }
      ok(threw && calls.length === 1, 'mail already sent from the default sender is not retried');
      calls.length = 0; globalThis.fetch = mk([{ status: 422, body: 'from' }, { status: 422, body: 'from' }]);
      threw = false; try { await sendMail(mail); } catch { threw = true; }
      ok(threw && calls.length === 2, 'if the default sender fails too it fails (retried once, never looped)');
    } finally { console.error = log; globalThis.fetch = saved.fetch; if (saved.key === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = saved.key; }
  }

  console.log('deleting an account removes its name');
  {
    const gone = await person('gone.soon@example.com', 'Vanishing Person');
    await setName(gone, 'Vanishing Person', 'menu');
    ok((await sql`SELECT count(*)::int AS n FROM users WHERE name = 'Vanishing Person'`)[0].n === 1, 'the name is on the account row');
    await sql`DELETE FROM users WHERE email = 'gone.soon@example.com'`;
    ok((await sql`SELECT count(*)::int AS n FROM users WHERE name = 'Vanishing Person'`)[0].n === 0, 'deleting the account row deletes the name');
    const all = JSON.stringify(await sql`SELECT * FROM audit_log`) + JSON.stringify(await sql`SELECT * FROM product_events`);
    ok(!/Vanishing|Kwame Nkrumah|Bright Kumedzro|Ɛfua|Ama Mensah/.test(all), 'no name text anywhere in the audit log or the product events');
  }
} catch (e) { fail++; console.log('  FAIL unexpected error', e); }
console.log(`\n${pass} passed, ${fail} failed`);
await dev.close();
process.exit(fail ? 1 : 0);
