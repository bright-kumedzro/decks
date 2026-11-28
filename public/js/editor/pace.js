/* How often the editor asks the server for changes (see sync.js). Pure, so tests can check it without a browser.
   While nothing changes the interval grows from 2 s towards 15 s (x1.5 each time); any change, local or remote, or the tab coming
   back to the front, starts again at 2 s. A hidden tab does not poll at all. */
export const POLL = { min: 2000, max: 15000, factor: 1.5 };
export const nextDelay = (delay, changed) => (changed ? POLL.min : Math.min(POLL.max, Math.round(delay * POLL.factor)));
/* While the live stream is up the poll is only a safety net (a missed notification, a listener that reconnected). */
export const LIVE_POLL = 45000;
