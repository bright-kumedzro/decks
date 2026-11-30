/* System: how the service itself is doing: emails, scheduled jobs, the database, rate limits, recent errors, and the product-events explorer. */
import { el, num, ago, stamp, bytes, dur, tag, card, note, table, empty } from './common.js';
import { createSelect } from '../ui/select.js';

const KIND = { sign_in: 'Sign-in code', invite: 'Invitation', view: 'Someone viewed a deck', digest: 'Daily summary', account_deleted: 'Account deleted', passkey: 'Passkey added', other: 'Other' };
const STATUS = { sent: 'Sent', failed: 'Failed', retried_default_sender: 'Sent with our own sender name' };
const JOB = { cleanup: 'Nightly clean-up', digest: 'Daily summary of views' };
const RANGES = [{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }, { value: '365', label: 'Last 12 months' }];
const SIGNIN = { email_request: 'Asking for a code', code: 'Typing a code', code_daily: 'Too many wrong codes in a day', link: 'Using a link', google: 'Google', passkey: 'Passkey', other: 'Other' };
const LIMITS = { adm: 'Admin pages', admp: 'Admin page loads', admaction: 'Admin actions', admexport: 'Admin downloads', api: 'Deck pages and lists', apiip: 'Deck pages and lists (per network)', poll: 'Checking for deck changes', pollip: 'Checking for deck changes (per network)',
  upd: 'Saving deck changes', updbig: 'Saving large deck changes', updb: 'Saving deck changes (data volume)', asset: 'Uploading images', create: 'Making new decks', lk: 'Named links', s: 'Sharing with people', si: 'Sharing (per network)', sh: 'Share emails per hour', sd: 'Share emails per day', sg: 'Share emails, everyone',
  img: 'Showing slide images', v: 'Opening shared decks', vs: 'Viewer visits (per network)', vsd: 'Viewer visits (per deck)', vsg: 'Viewer visits (everyone)', ev: 'Viewer activity', evip: 'Viewer activity (per network)', fg: 'Viewers opting out', fgip: 'Viewers opting out (per network)', gate: 'Email gate', unsub: 'Unsubscribe links',
  e: 'Asking for a sign-in code', ep: 'Asking for a code (per network and address)', i: 'Sign-in requests (per network)', ce: 'Typing sign-in codes', ci: 'Typing sign-in codes (per network)', cf: 'Wrong codes in a day', vi: 'Sign-in links', gs: 'Starting Google sign-in', gc: 'Finishing Google sign-in', po: 'Passkey sign-in', pl: 'Passkey sign-in (per network)',
  nm: 'Changing your name', nma: 'Name attempts', acx: 'Downloading your data', acd: 'Deleting an account', acg: 'Profile page', acp: 'Profile settings', acr: 'Signing devices out', acs: 'Devices list', ws: 'Live editing connections', wsip: 'Live editing (per network)' };
const limitName = (c) => LIMITS[c] || 'Other';
const statusTag = (s) => tag(STATUS[s] || s, s === 'failed' ? 'bad' : s === 'sent' ? 'ok' : 'warn');

export async function systemPage(ctx) {
  const { main, call } = ctx;
  main.replaceChildren(el('div', { class: 'adm-head' }, el('div', {}, el('h1', { text: 'System' }), el('p', { class: 'muted', text: 'How the service itself is doing.' }))), el('div', { id: 'sys-body', 'aria-live': 'polite' }, el('p', { class: 'muted', text: 'Loading…' })));
  const body = document.getElementById('sys-body');
  let s;
  try { s = await call('GET', 'system'); } catch (e) { if (ctx.alive()) body.replaceChildren(ctx.failed(e, () => systemPage(ctx))); return; }
  if (!ctx.alive()) return;

  const email = card('Emails', 'Every email we send. The people are shown only when they have an account.',
    s.email.counts.length ? table({ caption: 'Emails by kind, last 30 days', tight: true, rows: s.email.counts, cols: [{ label: 'Kind', cell: (r) => KIND[r.kind] || r.kind }, { label: 'How it went', cell: (r) => statusTag(r.status) }, { label: 'Last 7 days', num: true, cell: (r) => num(r.last7) }, { label: 'Last 30 days', num: true, cell: (r) => num(r.last30) }] }) : empty('No emails sent in the last 30 days.'),
    el('h3', { text: 'Most recent' }),
    s.email.recent.length ? table({ caption: 'The most recent emails', id: 'sys-mails', tight: true, rows: s.email.recent.slice(0, 15), cols: [{ label: 'When', cell: (r) => stamp(r.at) }, { label: 'Kind', cell: (r) => KIND[r.kind] || r.kind }, { label: 'To', cell: (r) => (r.to ? r.to.name || r.to.email : 'Not an account') }, { label: 'Result', cell: (r) => statusTag(r.status) }, { label: 'Provider id', cell: (r) => r.providerId || '–' }] }) : empty('Nothing yet.'),
    note('Kept for 90 days.'));
  const cron = card('Scheduled jobs', 'Last run of each job.', s.cron.last.length ? table({ caption: 'Scheduled jobs', id: 'sys-cron', tight: true, rows: s.cron.last, cols: [{ label: 'Job', cell: (r) => JOB[r.job] || r.job }, { label: 'Last run', cell: (r) => `${ago(r.at)}` }, { label: 'How long', num: true, cell: (r) => dur(r.ms) }, { label: 'Result', cell: (r) => tag(r.ok ? 'Worked' : 'Failed', r.ok ? 'ok' : 'bad') },
    { label: 'What it did', wide: true, cell: (r) => el('span', { class: 'wrap', text: Object.entries(r.counts).filter(([, v]) => v).map(([k, v]) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()}: ${v}`).join(', ') || 'Nothing to do' }) }] }) : empty('No scheduled run recorded yet. They run once a day.'), note('Kept for 90 days.'));
  const db = card('Database', s.database.bytes != null ? `${bytes(s.database.bytes)} in all.` : 'Size not available.', table({ caption: 'Rows in the main tables', id: 'sys-tables', tight: true, rows: s.database.tables, cols: [{ label: 'Table', cell: (r) => r.name.replace(/_/g, ' ') }, { label: 'Rows', num: true, cell: (r) => num(r.rows) }] }));
  const lim = card('Rate limits, past 24 hours', 'How busy each limit was. A limit is “blocked” when someone went over it.', s.limits.buckets.length ? table({ caption: 'Busiest rate limits', id: 'sys-limits', tight: true, rows: s.limits.buckets, cols: [{ label: 'What', cell: (r) => el('span', {}, limitName(r.name), el('small', { class: 'sub mono', text: r.name })) }, { label: 'Requests', num: true, cell: (r) => num(r.uses) }, { label: 'Blocked', num: true, cell: (r) => num(r.blocked) }, { label: 'Busiest counter', num: true, cell: (r) => num(r.busiest) }] }) : empty('Nothing counted in the past 24 hours.'),
    s.limits.signinRefused.length ? el('div', {}, el('h3', { text: 'Sign-in attempts refused' }), el('ul', { class: 'adm-list' }, ...s.limits.signinRefused.map((r) => el('li', {}, el('span', { text: SIGNIN[r.kind] || r.kind }), el('b', { text: num(r.n) }))))) : null);
  const errs = card('Recent errors', 'Server errors. Only the place, the status and a short cleaned-up message are kept: never what someone sent.', s.errors.recent.length ? table({ caption: 'Recent server errors', id: 'sys-errors', tight: true, rows: s.errors.recent, cols: [{ label: 'When', cell: (r) => stamp(r.at) }, { label: 'Where', cell: (r) => r.route }, { label: 'Status', num: true, cell: (r) => String(r.status) }, { label: 'Kind', cell: (r) => r.class }, { label: 'Message', wide: true, cell: (r) => el('span', { class: 'wrap', text: r.message }) }] }) : empty('No errors recorded. Good.'), note('Kept for 30 days.'));

  const evBody = el('div', { id: 'sys-events' }), range = createSelect({ options: RANGES, value: '30', label: 'Time range', id: 'sys-ev-range', className: 'sm', onChange: loadEvents });
  async function loadEvents(days = '30') {
    try {
      const r = await call('GET', 'events?days=' + days);
      evBody.replaceChildren(r.events.length ? table({ caption: 'Product events', tight: true, rows: r.events, cols: [{ label: 'What happened', cell: (e) => e.name.replace(/_/g, ' ') }, { label: 'Times', num: true, cell: (e) => num(e.n) }, { label: 'Different people', num: true, cell: (e) => num(e.people) }] }) : empty('Nothing recorded in this range.'));
    } catch { evBody.replaceChildren(el('p', { class: 'err', role: 'alert', text: 'Could not load the events.' })); }
  }
  const events = card('Product events', 'What people did in Decks, counted. Only the kind of thing and a few options are kept: never a name, a title or an address.', el('div', { class: 'adm-filters' }, el('div', { class: 'field' }, el('span', { text: 'Time range' }), range.el)), evBody, note('Kept for 24 months.'));
  body.replaceChildren(el('div', { class: 'adm-grid' }, cron, db), lim, errs, email, events);
  loadEvents('30');
}
