/* Names of people. One validator for the server (lib/auth.js, the /api/auth/name route, Google sign-in) and the browser (instant
   feedback in the name dialog), so both agree. A name travels into emails we send ("<Name> invited you to <deck>", the From display
   name), so it must never carry a link, an address, an invisible character, a brand or a look-alike of one.

   cleanName(input) -> { ok: true, name } | { ok: false, reason }
     NFC-normalised, whitespace collapsed to single spaces, trimmed; the typographic apostrophe and U+02BC become '
     1 to 50 graphemes AND at most MAX_CODEPOINTS (80) code points AND at most 400 raw units (so a stack of one-grapheme code points cannot be long)
     only letters, combining marks, spaces and . ' -   (no digits, no @, no :// , no other punctuation)
     refused: default-ignorable and format characters (zero width, bidi, joiners, soft hyphen, Hangul fillers U+3164 U+115F U+1160 U+FFA0,
       combining grapheme joiner U+034F, U+17B4/17B5 ...), control, private use, unassigned, emoji, more than three marks in a row,
       modifier letters (Lm: the length mark, U+02EE ... ; the Japanese and Chinese iteration and length marks are allowed), the look-alike
       letters U+A78F and U+01C0-U+01C3, www., domain-looking words ("acme.com"), a name with no visible letter
     one alphabet: every letter is of one script (Latin with its extensions and IPA letters such as Ɛ Ɔ Ŋ passes; Han, Hiragana, Katakana,
       Hangul and Bopomofo count as one group); "Dеcks" with a Cyrillic е is refused
     at most 6 words; every word starts with a letter; a '.' only ends a word of at most 3 letters (Dr. Jr. St.) or sits in initials (A.J.)
     reserved words (RESERVED, below), after folding case, accents and Cyrillic/Greek look-alikes to Latin
   reasons: 'type' | 'empty' | 'long' | 'link' | 'chars' | 'mixed' | 'reserved' */
export const NAME_MAX = 50;
export const MAX_CODEPOINTS = 80;
export const MAX_WORDS = 6;
export const NAME_MESSAGE = {
  type: 'Enter your name.', empty: 'Enter your name.', long: `Keep it to ${NAME_MAX} characters or fewer.`,
  link: 'A name cannot be an address or a link.', chars: 'Use letters, spaces and . ’ - only, and keep it to a real name.',
  mixed: 'Use one alphabet in your name.', reserved: 'That name is not available. Use your own name.',
};
/* Words nobody may use as a name (whole word, compared after folding). One list, here; a real person with one of these as a surname is
   acceptable collateral and can use a different spelling. Brands and roles that would make an email "from Decks" look official. */
export const RESERVED = ['decks', 'support', 'security', 'admin', 'administrator', 'official', 'verify', 'verification', 'account', 'team', 'staff', 'helpdesk', 'moderator', 'noreply', 'google', 'resend', 'vercel'];

const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
export const graphemes = (s) => (seg ? [...seg.segment(s)].length : [...s].length);

const cp = (n) => String.fromCharCode(n);
const HIDDEN = /[\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}\p{Variation_Selector}]/u;   // invisible: zero-width, bidi, joiners, fillers, selectors (line and paragraph separators are whitespace: collapsed below)
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Regional_Indicator}\p{Me}]/u;
const ALLOWED = /^[\p{L}\p{M} .'-]+$/u;
const LOOKALIKE = new RegExp('[' + cp(0xa78f) + cp(0x1c0) + '-' + cp(0x1c3) + ']');
const LM_OK = new RegExp('[' + cp(0x3005) + cp(0x3031) + '-' + cp(0x3035) + cp(0x309d) + cp(0x309e) + cp(0x30fc) + '-' + cp(0x30fe) + cp(0xff70) + ']');   // real name characters that are modifier letters
const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Arabic', 'Hebrew', 'Han', 'Hiragana', 'Katakana', 'Hangul', 'Bopomofo', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Thai', 'Lao', 'Tibetan', 'Myanmar', 'Khmer', 'Georgian', 'Armenian', 'Ethiopic', 'Thaana', 'Mongolian', 'Syriac', 'Tifinagh', 'Nko', 'Vai', 'Cherokee']
  .map((n) => [['Han', 'Hiragana', 'Katakana', 'Hangul', 'Bopomofo'].includes(n) ? 'CJK' : n, new RegExp('^\\p{Script=' + n + '}$', 'u')]);
const scriptOf = (ch) => { for (const [g, re] of SCRIPTS) if (re.test(ch)) return g; return /^\p{Script=Common}$/u.test(ch) || /^\p{Script=Inherited}$/u.test(ch) ? '' : '?'; };
/* look-alikes folded to Latin for the reserved-word check (Cyrillic and Greek letters that read as Latin ones) */
const FOLD = Object.fromEntries('а:a е:e о:o р:p с:c у:y х:x і:i ј:j ѕ:s һ:h к:k м:m т:t н:h ԁ:d ɡ:g ɑ:a ο:o α:a ε:e ι:i ν:v ρ:p τ:t υ:u κ:k χ:x ı:i'.split(' ').map((p) => [p[0], p[2]]));
const fold = (w) => [...w.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')].map((c) => FOLD[c] || c).join('').replace(/['.-]/g, '');

export function cleanName(input) {
  if (typeof input !== 'string') return { ok: false, reason: 'type' };
  if (input.length > 400) return { ok: false, reason: 'long' };           // before any work on it
  let s = input.normalize('NFC');
  if (HIDDEN.test(s) || EMOJI.test(s)) return { ok: false, reason: 'chars' };
  s = s.replace(/\s+/gu, ' ').replace(new RegExp('[' + cp(0x2019) + cp(0x2bc) + ']', 'g'), "'").trim();   // \s covers tabs, line breaks and the Unicode spaces
  if (!s) return { ok: false, reason: 'empty' };
  if ([...s].length > MAX_CODEPOINTS) return { ok: false, reason: 'long' };
  if (/[\p{Cc}]/u.test(s)) return { ok: false, reason: 'chars' };
  if (/@|:\/\/|www\./i.test(s)) return { ok: false, reason: 'link' };
  if (/[\p{L}\p{M}]\.[\p{L}]{2,}/u.test(s)) return { ok: false, reason: 'link' };   // "acme.com", "a.b.co": a dot with a word after it
  if (!ALLOWED.test(s) || LOOKALIKE.test(s)) return { ok: false, reason: 'chars' };
  for (const ch of s) if (/\p{Lm}/u.test(ch) && !LM_OK.test(ch)) return { ok: false, reason: 'chars' };
  if (/\p{M}{4,}/u.test(s)) return { ok: false, reason: 'chars' };
  const words = s.split(' ');
  if (words.length > MAX_WORDS) return { ok: false, reason: 'chars' };
  for (const w of words) {
    if (!/^\p{L}/u.test(w)) return { ok: false, reason: 'chars' };
    if (w.includes('.') && !(/^(\p{L}\p{M}*\.)+$/u.test(w) || (/^[\p{L}\p{M}'-]+\.$/u.test(w) && [...w.replace(/\p{M}/gu, '')].length <= 4))) return { ok: false, reason: 'chars' };   // "Dr." "Jr." "St." "A.J."
  }
  const scripts = new Set();
  for (const ch of s) if (/\p{L}/u.test(ch)) { const g = scriptOf(ch); if (g === '?') return { ok: false, reason: 'chars' }; if (g) scripts.add(g); }
  if (!scripts.size) return { ok: false, reason: 'chars' };   // no visible letter
  if (scripts.size > 1) return { ok: false, reason: 'mixed' };
  if (words.some((w) => RESERVED.includes(fold(w)))) return { ok: false, reason: 'reserved' };
  if (graphemes(s) > NAME_MAX) return { ok: false, reason: 'long' };
  return { ok: true, name: s };
}

/* the name as it is written, or '' */
export const nameOrEmpty = (v) => { const r = cleanName(v); return r.ok ? r.name : ''; };

/* "Ama Mensah" -> "AM", "Kwame" -> "K", "Mary Jane Watson" -> "MW": the first letters of the first and last word, at most two */
export function initialsOf(name) {
  const words = String(name || '').split(/\s+/).filter((w) => /^\p{L}/u.test(w));
  if (!words.length) return '';
  const first = (w) => { const g = seg ? [...seg.segment(w)][0]?.segment : [...w][0]; return (g || '').toLocaleUpperCase(); };
  return words.length === 1 ? first(words[0]) : first(words[0]) + first(words.at(-1));
}
