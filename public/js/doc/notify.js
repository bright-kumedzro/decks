/* How a deck's owner hears about views: one mode per deck (Share), and a default for new decks (Profile). Shared by the server and the browser.
     links  Named links + daily summary   instant email only for the FIRST open of a named link and for a viewer who enters an email at the gate; plus the daily summary (default)
     every  Every new viewer              an instant email for each new viewer (once per viewer per deck per day, with the daily caps); plus the daily summary
     daily  Daily summary only            nothing instant; the daily summary
     off    Off                           no email about views (analytics still counts them) */
export const MODES = [
  { value: 'links', label: 'Named links + daily summary', hint: 'An instant email when a named link is opened for the first time or someone enters their email, and one summary a day.' },
  { value: 'every', label: 'Every new viewer', hint: 'An email for each new viewer, once per viewer per deck per day, plus the daily summary.' },
  { value: 'daily', label: 'Daily summary only', hint: 'One email a day with the views of the day before. Nothing instant.' },
  { value: 'off', label: 'Off', hint: 'No emails about views. Analytics still counts them.' },
];
export const DEFAULT_MODE = 'links';
export const isMode = (v) => typeof v === 'string' && MODES.some((m) => m.value === v);
export const modeHint = (v) => (MODES.find((m) => m.value === v) || MODES[0]).hint;
