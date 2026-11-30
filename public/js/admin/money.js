/* Money: billing is not live, so there is nothing to show but what will appear here. No numbers are made up. */
import { el } from './common.js';
import { illo } from '../editor/illo.js';

const WILL = ['Monthly recurring revenue, in GH₵', 'Revenue by card and by Mobile Money', 'Pitch Passes sold', 'Refunds', 'Failed payments', 'People on Pro right now', 'Cancellations and churn', 'How many free people upgrade to Pro, and the path they take to get there'];

export async function moneyPage(ctx) {
  await ctx.call('GET', 'money');   // the visit is recorded like any other page
  ctx.main.replaceChildren(el('div', { class: 'adm-head' }, el('div', {}, el('h1', { text: 'Money' }))),
    el('section', { class: 'adm-card adm-money', id: 'money-empty', 'aria-labelledby': 'money-h' }, illo('publish-not-configured', 280, 182, 'illo'),
      el('h2', { id: 'money-h', text: 'Billing isn’t live yet' }), el('p', { class: 'muted', text: 'Nothing is charged and nothing is recorded, so there are no numbers here. When billing launches this page will show:' }),
      el('ul', {}, ...WILL.map((t) => el('li', { text: t }))),
      el('p', { class: 'muted small adm-credit' }, 'Illustration by ', el('a', { href: 'https://storyset.com', target: '_blank', rel: 'noopener', text: 'Storyset' }))));
}
