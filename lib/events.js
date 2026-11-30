/* Platform usage events for the product owner (not deck analytics): table product_events. Server side only, no client script, no
   third party. track() never throws and never makes the request wait: it starts the insert, hands it to waitUntil and swallows
   errors. Props are checked against an allow-list per event (enums, booleans, small integers only), so an email address, a deck
   title, a file name or any free text cannot be stored, whatever a caller passes. Kept 24 months (lib/cleanup.js); deleting an
   account sets user_id to NULL (ON DELETE SET NULL in lib/db.js), the counts stay. */
import { waitUntil } from '@vercel/functions';
import { db } from './db.js';

const METHOD = ['email', 'google', 'passkey'];
const BUCKET = ['1-5', '6-20', '21-50', '51+'];
/* event -> { prop: allowed values (array) | 'bool' | 'int' } ; a prop may be left out */
export const EVENTS = {
  signed_up: { method: METHOD },
  signed_in: { method: METHOD },
  deck_created: { source: ['blank', 'pdf_import', 'duplicate'] },
  pdf_imported: { pages: BUCKET },
  share_changed: { general: ['restricted', 'link_view'] },
  invite_sent: { count: 'int' },
  link_created: { named: 'bool', ask_email: 'bool' },
  present_started: { mode: ['present', 'presenter'] },
  pro_list_joined: {},
  passkey_added: {},
  name_set: { source: ['google', 'signup', 'prompt', 'menu', 'account'] },
  analytics_viewed: {},
  digest_sent: { count: 'int' },
};
export const pageBucket = (n) => (n <= 5 ? '1-5' : n <= 20 ? '6-20' : n <= 50 ? '21-50' : '51+');

/* the props that pass the allow-list, or null when the event is unknown. Anything not listed, or of the wrong type or value, is dropped. */
export function cleanProps(name, props) {
  const spec = Object.hasOwn(EVENTS, name) ? EVENTS[name] : null;
  if (!spec) return null;
  const out = {};
  for (const [k, rule] of Object.entries(spec)) {
    const v = props?.[k];
    if (Array.isArray(rule)) { if (typeof v === 'string' && rule.includes(v)) out[k] = v; }
    else if (rule === 'bool') { if (typeof v === 'boolean') out[k] = v; }
    else if (rule === 'int') { if (Number.isInteger(v) && v >= 0 && v <= 1000) out[k] = v; }
  }
  return out;
}

/* fire and forget. Returns the promise only so tests can await it; callers ignore it. */
export function track(name, userId, props = {}) {
  try {
    const p = cleanProps(name, props);
    if (!p) return Promise.resolve();
    const run = (async () => {
      const q = await db();
      await q`INSERT INTO product_events (user_id, name, props) VALUES (${userId || null}, ${name}, ${JSON.stringify(p)}::jsonb)`;
    })().catch((e) => { if (process.env.DEBUG) console.debug('track error', e?.code || e?.message); });
    try { waitUntil(run); } catch { /* no Vercel runtime (tests, dev) */ }
    return run;
  } catch { return Promise.resolve(); }
}
