/* The Pro list, shared by Analytics and Profile: the "Pro soon" badge with its explanation (a real button with a popover, keyboard and
   touch friendly), the Join button and the confirmation. Admins (the server says so: `admin`) see the badge and nothing to join.
   Nothing is emailed yet: joining stores the address's place on the list (pro_waitlist) and the wording says only that we will email when Pro launches. */
import { el, api } from './account.js';
import { attachTip } from '../ui/tip.js';

export const PRO_TIP = "Pro is coming: custom branding, removing the Decks badge, named links with email gates and more. Analytics is free while we're in beta.";
export const PRO_THANKS = "Thanks! We'll email you when Pro launches. Analytics stays free during the beta.";

let n = 0;
export function proBadge() {
  const b = el('button', { class: 'pro-badge', type: 'button', text: 'Pro soon' });
  const wrap = el('span', { class: 'tip-wrap' }, b);
  attachTip(b, PRO_TIP, 'pro-tip-' + ++n);
  return wrap;
}

/* { badge, join, thanks, set({ listed, admin }) }: place the three where they belong; `set` shows the right one */
export function proControls({ toast, idPrefix = 'an', thanksOnLoad = true, onSet } = {}) {
  const badge = proBadge();
  const join = el('button', { class: 'btn sm', type: 'button', id: idPrefix + '-pro', text: 'Join the Pro list' });
  const thanks = el('span', { class: 'muted small pro-thanks', id: idPrefix + '-listed', role: 'status', text: PRO_THANKS, hidden: true });
  const set = ({ listed, admin }, joinedNow = false) => { join.hidden = !!listed || !!admin; thanks.hidden = !listed || !(joinedNow || thanksOnLoad); onSet?.({ listed, admin }); };
  join.onclick = async () => {
    join.disabled = true;
    try { const r = await api('POST', '/api/decks/waitlist', {}); set({ listed: r.listed, admin: r.admin }, true); if (r.listed) toast?.(PRO_THANKS); }
    catch { toast?.('Could not join the list. Try again.'); }
    join.disabled = false;
  };
  return { badge, join, thanks, set };
}
