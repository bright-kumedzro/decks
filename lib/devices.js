/* A coarse description of the browser a session was started on: "Chrome on Windows". Only the label is kept (and the country code):
   never the user agent string, never an IP address. The label is built from two short fixed lists, so whatever a client sends,
   only one of those words can be stored. Used for the Devices list in Account settings (lib/accountroutes.js). */
const BROWSERS = [['Edge', /\bEdg(e|A|iOS)?\//], ['Opera', /\bOPR\/|\bOpera\b/], ['Samsung Internet', /SamsungBrowser/], ['Firefox', /\bFirefox\/|\bFxiOS\//], ['Chrome', /\bChrome\/|\bCriOS\//], ['Safari', /\bVersion\/[\d.]+.*\bSafari\//]];
/* order matters: an iPhone says "like Mac OS X", an Android phone says "Linux" */
const SYSTEMS = [['Windows', /Windows/], ['iOS', /iPhone|iPad|iPod/], ['Android', /Android/], ['ChromeOS', /\bCrOS\b/], ['macOS', /Mac OS X|Macintosh/], ['Linux', /Linux|X11/]];
export const UNKNOWN_DEVICE = 'Unknown device';

export function deviceLabel(ua) {
  const s = String(ua || '').slice(0, 500);
  const b = BROWSERS.find(([, re]) => re.test(s))?.[0], os = SYSTEMS.find(([, re]) => re.test(s))?.[0];
  return b && os ? `${b} on ${os}` : b || (os ? `${os} device` : UNKNOWN_DEVICE);
}
const country = (req) => { const c = String(req?.headers?.['x-vercel-ip-country'] || '').toUpperCase(); return /^[A-Z]{2}$/.test(c) && c !== 'XX' && c !== 'T1' ? c : null; };
/* what a new session stores about the request that started it */
export const sessionMeta = (req) => ({ device: req?.headers ? deviceLabel(req.headers['user-agent']) : null, country: country(req) });
