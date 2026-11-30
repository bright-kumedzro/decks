/* Overview: how Decks is doing over a chosen range. Every number is counted from what is stored; where something cannot be measured the page says so. */
import { el, num, pct, dur, day, methodName, tag, card, tile, note, table, empty } from './common.js';
import { weekBars, bars, stacked } from './charts.js';
import { createSelect } from '../ui/select.js';

const RANGES = [{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }, { value: '365', label: 'Last 12 months' }];
const monthName = (m) => { try { return new Date(m + '-01T00:00:00Z').toLocaleDateString(undefined, { month: 'short', year: '2-digit', timeZone: 'UTC' }); } catch { return m; } };

export async function overviewPage(ctx) {
  const { main, call, params } = ctx;
  let days = ['7', '30', '90', '365'].includes(params.get('days')) ? params.get('days') : '30';
  const body = el('div', { id: 'ov-body', 'aria-live': 'polite' });
  const sel = createSelect({ options: RANGES, value: days, label: 'Time range', id: 'ov-range', onChange: (v) => { days = v; history.replaceState(null, '', location.pathname + '?days=' + v); load(); } });
  main.replaceChildren(el('div', { class: 'adm-head' }, el('div', {}, el('h1', { text: 'Overview' }), el('p', { class: 'muted', id: 'ov-sub', text: 'How Decks is being used.' })), el('div', { class: 'adm-acts' }, sel.el)), body);

  async function load() {
    body.replaceChildren(el('p', { class: 'muted', text: 'Loading…' }));
    let d;
    try { d = await call('GET', 'overview?days=' + days); } catch (e) { if (ctx.alive()) body.replaceChildren(ctx.failed(e, load)); return; }
    if (!ctx.alive()) return;
    document.getElementById('ov-sub').textContent = `${RANGES.find((r) => r.value === days).label}, counted in UTC. Updated ${new Date(d.generatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.`;
    body.replaceChildren(...paint(d));
  }

  function paint(d) {
    const out = [];
    out.push(el('div', { class: 'adm-tiles', id: 'ov-tiles' },
      tile('People signed up', num(d.people.new), `${num(d.people.total)} in all`),
      tile('Active creators, past 7 days', num(d.creators.week), 'made or edited a deck'),
      tile('Active creators, past 30 days', num(d.creators.month), 'made or edited a deck'),
      tile('Decks made', num(d.decks.created)),
      tile('Decks shared', num(d.decks.shared), 'by link or invitation'),
      tile('Shared decks someone viewed', num(d.decks.sharedViewed), d.decks.shared ? `${pct(d.decks.sharedViewed, d.decks.shared)} of shared decks` : ''),
      tile('Viewer visits', num(d.visits.total), `${num(d.visits.viewers)} different viewers`),
      tile('Typical view time', d.visits.total ? dur(d.visits.medianMs) : '–', 'the middle visit'),
      tile('On the Pro list', num(d.pro.total), `${num(d.pro.new)} joined in this range`)));

    const methodParts = ['email', 'google', 'passkey'].map((m, i) => ({ label: methodName(m), value: d.people.methods.find((x) => x.method === m)?.n || 0, cls: 'abc'[i] }));
    const other = d.people.methods.filter((x) => !['email', 'google', 'passkey'].includes(x.method)).reduce((n, x) => n + x.n, 0);
    if (other) methodParts.push({ label: 'Not recorded', value: other, cls: 'd' });
    const mTotal = methodParts.reduce((n, p) => n + p.value, 0);
    out.push(el('div', { class: 'adm-grid' },
      card('New sign-ups each week', 'People who created an account.', weekBars(d.people.signupsByWeek, { cls: 'a', summary: `New sign-ups each week: ${d.people.signupsByWeek.map((w) => `week of ${w.week} ${w.n}`).join(', ')}.`, caption: 'New sign-ups each week', unit: 'Sign-ups' })),
      card('How people sign in', 'Every sign-up and sign-in in this range.', mTotal ? stacked({ parts: methodParts, summary: methodParts.map((p) => `${p.label} ${p.value}`).join(', ') }) : empty('No sign-ins in this range.'),
        note(d.people.methodsSince ? `Recorded since ${day(d.people.methodsSince)}.` : 'Nothing recorded yet.'))));

    out.push(el('div', { class: 'adm-grid' },
      card('People who made or edited a deck, by week', 'Each person counts once a week.', weekBars(d.creators.byWeek, { cls: 'b', summary: `Active creators each week: ${d.creators.byWeek.map((w) => `week of ${w.week} ${w.n}`).join(', ')}.`, caption: 'Active creators each week' }),
        note(d.creators.trackedSince ? `Counted from ${day(d.creators.trackedSince)}. Before that, the first days are built from when decks were made and last edited, so older weeks can read low.` : 'Nothing recorded yet.')),
      card('People who made or edited a deck, by month', 'The latest month is still going.', bars({ data: d.creators.byMonth.map((m) => ({ label: m.month, value: m.n })), cls: 'b', fmtLabel: monthName, summary: `Active creators each month: ${d.creators.byMonth.map((m) => `${m.month} ${m.n}`).join(', ')}.`, caption: 'Active creators each month' }))));

    const made = [{ label: 'Blank deck', value: d.decks.blank, cls: 'a' }, { label: 'PDF import', value: d.decks.pdfImport, cls: 'b' }, { label: 'Copy of a deck', value: d.decks.duplicate, cls: 'c' }];
    if (d.decks.notRecorded) made.push({ label: 'Not recorded', value: d.decks.notRecorded, cls: 'd' });
    out.push(el('div', { class: 'adm-grid' },
      card('How decks were made', `${num(d.decks.created)} decks in this range.`, d.decks.created ? stacked({ parts: made, unit: 'Decks', summary: made.map((p) => `${p.label} ${p.value}`).join(', ') }) : empty('No decks made in this range.')),
      card('Viewer visits each week', 'People opening shared decks. Your own views are not counted.', weekBars(d.visits.byWeek, { cls: 'a', unit: 'Visits', summary: `Viewer visits each week: ${d.visits.byWeek.map((w) => `week of ${w.week} ${w.n}`).join(', ')}.`, caption: 'Viewer visits each week' }), note('Visits are kept for 12 months.'))));

    // coming back
    const cell = (v, size) => (v == null ? el('span', { class: 'muted', text: 'Too early' }) : size ? `${num(v)} · ${pct(v, size)}` : '–');
    out.push(card('Coming back', 'Of the people who signed up in a week, how many were active again one week and four weeks later.',
      table({ caption: 'People who came back, by sign-up week', id: 'ov-cohorts', cols: [
        { label: 'Signed up in the week of', cell: (r) => day(r.week + 'T00:00:00Z') }, { label: 'People', num: true, cell: (r) => num(r.size) },
        { label: 'Active again 1 week later', num: true, cell: (r) => cell(r.w1, r.size) }, { label: 'Active again 4 weeks later', num: true, cell: (r) => cell(r.w4, r.size) }], rows: d.comingBack.cohorts }),
      note('“Active” means they used Decks while signed in. A cell stays empty until that week is over.')));

    // where people drop off
    const top = d.dropOff.steps[0].n || 0;
    const steps = d.dropOff.steps.map((s, i) => {
      const prev = i ? d.dropOff.steps[i - 1].n : null;
      return el('li', {}, el('span', { text: s.label }), el('span', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: `width:${top ? Math.max(s.n ? 2 : 0, (s.n / top) * 100) : 0}%` })), el('span', { class: 'n', text: `${num(s.n)}${prev ? ` · ${pct(s.n, prev)} of the step before` : ''}` }));
    });
    out.push(card('Where people drop off', 'People who signed up in this range, and how far they got.',
      el('ol', { class: 'adm-funnel', id: 'ov-funnel' }, el('li', { class: 'off' }, el('span', { text: 'Tried the editor' }), el('span', { class: 'bar', 'aria-hidden': 'true' }), el('span', { class: 'n', text: 'Can’t be counted' })), ...steps),
      note(d.dropOff.tried.reason)));

    out.push(
      card('Pro list', `${num(d.pro.total)} people, ${num(d.pro.new)} joined in this range.`, el('div', { class: 'adm-half' }, weekBars(d.pro.byWeek, { cls: 'c', unit: 'Joined', summary: `Joined the Pro list each week: ${d.pro.byWeek.map((w) => `week of ${w.week} ${w.n}`).join(', ')}.`, caption: 'Joined the Pro list each week' }))),
      effectsCard(d.effects));
    return out;
  }

  function effectsCard(f) {
    const rows = (list) => table({ caption: 'Effects used', tight: true, cols: [{ label: 'Effect', cell: (r) => el('span', { class: 'adm-tags' }, r.name, r.pro ? tag('Pro', 'pro') : null) }, { label: 'Decks', num: true, cell: (r) => num(r.decks) }, { label: 'Uses', num: true, cell: (r) => num(r.uses) }], rows: list });
    const missing = f.decks - f.counted;
    const c = card('Effects people use', `${num(f.counted)} of ${num(f.decks)} decks counted. Pro effects are marked.`,
      el('div', { class: 'adm-grid' }, el('div', {}, el('h3', { text: 'Transitions' }), rows(f.transitions.filter((r) => r.id !== 'none'))), el('div', {}, el('h3', { text: 'Focus steps' }), rows(f.steps))),
      note('Uses means slides with that transition, or steps of that kind. Counts are kept up to date every time a deck is edited, so nothing is read from the decks when you open this page.'));
    if (missing > 0) {
      const b = el('button', { class: 'btn sm', type: 'button', id: 'ov-count', text: `Count ${num(Math.min(missing, 100))} older decks now`, onclick: async () => {
        b.disabled = true;
        try { const r = await call('POST', 'effects/count', {}); ctx.toast(`Counted ${r.counted} decks`); load(); } catch { ctx.toast('Could not count them. Try again.'); b.disabled = false; }
      } });
      c.append(el('p', {}, b), note(`${num(missing)} decks were made before the counts were kept. They are counted a few hundred at a time every night, or here.`));
    }
    return c;
  }
  await load();
}
