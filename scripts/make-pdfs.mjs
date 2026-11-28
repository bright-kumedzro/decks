// Makes two test PDFs with headless Chrome (what PowerPoint / Keynote / Slides / Canva exports look like to the importer):
//   out/nglo-pitch.pdf  10-slide pitch deck for Ŋlɔ (facts from ../nglo/README.md) with real links
//   out/minimal.pdf     3 slides, light, one link
//   node scripts/make-pdfs.mjs
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const require = createRequire(resolve(root, '../holeshot/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
mkdirSync(resolve(root, 'out'), { recursive: true });

const FONT = `<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;800&display=swap" rel="stylesheet">`;
const BASE = `
  @page { size: 1920px 1080px; margin: 0; }
  * { box-sizing: border-box; margin: 0; }
  body { font-family: 'Plus Jakarta Sans', system-ui, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .s { width: 1920px; height: 1080px; page-break-after: always; position: relative; overflow: hidden; padding: 120px 140px; display: flex; flex-direction: column; justify-content: center; }
  .s:last-child { page-break-after: auto; }
  a { color: inherit; }
  .foot { position: absolute; left: 140px; right: 140px; bottom: 60px; display: flex; justify-content: space-between; font-size: 26px; opacity: .7; }
`;

const nglo = `
  .s { background: #0c0c0c; color: #f4f4f5; }
  .k { font-size: 30px; letter-spacing: .14em; text-transform: uppercase; color: #33adff; font-weight: 800; margin-bottom: 36px; }
  h1 { font-size: 190px; line-height: .95; letter-spacing: -.04em; font-weight: 800; }
  h2 { font-size: 112px; line-height: 1.02; letter-spacing: -.035em; font-weight: 800; max-width: 1500px; }
  p.l { font-size: 44px; line-height: 1.35; color: #a1a1aa; margin-top: 40px; max-width: 1300px; }
  .ac { color: #33adff; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 32px; margin-top: 70px; }
  .card { background: #161616; border: 2px solid #262628; border-radius: 36px; padding: 44px; }
  .card b { display: block; font-size: 46px; margin-bottom: 14px; }
  .card span { font-size: 30px; color: #a1a1aa; line-height: 1.4; }
  .big { font-size: 300px; font-weight: 800; letter-spacing: -.05em; color: #33adff; line-height: 1; }
  .chips { display: flex; flex-wrap: wrap; gap: 20px; margin-top: 60px; }
  .chip { font-size: 80px; font-weight: 800; background: #161616; border: 2px solid #262628; border-radius: 28px; padding: 14px 38px; }
  .btn { display: inline-block; margin-top: 60px; background: #33adff; color: #04121c; font-weight: 800; font-size: 54px; padding: 28px 64px; border-radius: 999px; text-decoration: none; }
  table { margin-top: 50px; border-collapse: collapse; font-size: 36px; width: 1500px; }
  td { padding: 22px 0; border-bottom: 2px solid #262628; } td:first-child { font-weight: 800; width: 460px; color: #33adff; font-family: ui-monospace, Consolas, monospace; }
`;

const ngloSlides = [
  `<div class="k">Pitch</div><h1>Ŋlɔ</h1><p class="l">Write your name and watch it become a font.</p><div class="foot"><span>Bright Kumedzro</span><a href="https://fonts.brightkumedzro.com">fonts.brightkumedzro.com</a></div>`,
  `<div class="k">The problem</div><h2>Making a font takes <span class="ac">expert software</span> and weeks of work.</h2><p class="l">So most people never own a typeface, and a Ghanaian name rarely renders properly in the fonts they do have.</p>`,
  `<div class="k">The idea</div><h2>Type your name. It rises as ink and <span class="ac">settles into type.</span></h2><p class="l"><i>Ŋlɔ</i> (say <i>nglaw</i>) is Ewe for “write”. The page opens with <i>Ŋlɔ wò ŋkɔ</i>: write your name.</p>`,
  `<div class="k">What you get</div><h2>Remix it, tune it, keep it.</h2><div class="grid">
     <div class="card"><b>Your name, alive</b><span>Tap the word and it melts into a new font.</span></div>
     <div class="card"><b>Seven dials</b><span>Weight, width, roundness, contrast, slant, x-height, wobble.</span></div>
     <div class="card"><b>A complete font</b><span>172 characters with automatic kerning.</span></div>
     <div class="card"><b>Real downloads</b><span>.ttf, .woff and ready CSS in one zip.</span></div>
     <div class="card"><b>A share card</b><span>Your name in your font, ready to post.</span></div>
     <div class="card"><b>Free</b><span>In the browser. No sign-up.</span></div></div>`,
  `<div class="k">Eight starting styles</div><h2>One word, <span class="ac">eight faces.</span></h2><div class="chips">${['Sans', 'Grotesk', 'Condensed', 'High-contrast', 'Bubble', 'Hand-drawn', 'Light', 'Italic'].map((t) => `<span class="chip">${t}</span>`).join('')}</div>`,
  `<div class="k">Built for our names</div><h2>The letters other fonts forget.</h2><div class="chips">${['Ɛ ɛ', 'Ɔ ɔ', 'Ŋ ŋ', 'Ɖ ɖ', 'Ʋ ʋ', 'Ɣ ɣ', 'Ƒ ƒ', 'ò ó ǒ'].map((t) => `<span class="chip">${t}</span>`).join('')}</div><p class="l">Tone marks and combining accents, composed automatically.</p>`,
  `<div class="k">By the numbers</div><div style="display:flex;gap:120px;align-items:flex-end"><div><div class="big">172</div><p class="l" style="margin-top:10px">characters per font</p></div><div><div class="big">8</div><p class="l" style="margin-top:10px">styles to remix</p></div><div><div class="big">0</div><p class="l" style="margin-top:10px">servers or sign-ups</p></div></div>`,
  `<div class="k">The download</div><h2>A zip that works <span class="ac">everywhere.</span></h2><table><tr><td>.ttf</td><td>Install it on Mac, Windows or phone</td></tr><tr><td>.woff</td><td>A web font for your website</td></tr><tr><td>@font-face .css</td><td>Paste and go</td></tr><tr><td>specimen.html</td><td>See every glyph</td></tr></table>`,
  `<div class="k">Under the hood</div><h2>Everything runs in the browser.</h2><p class="l">Skeleton strokes become outlines, kerning is measured from ink, and a small TrueType writer assembles the file. No server, no libraries.</p><p class="l" style="margin-top:28px">The code is MIT. The fonts people make belong to them.</p>`,
  `<div class="k">Try it</div><h2>Write your name.<br><span class="ac">Download your font.</span></h2><a class="btn" href="https://fonts.brightkumedzro.com">fonts.brightkumedzro.com</a><div class="foot"><span>Made by Bright Kumedzro in Accra</span><a href="https://www.brightkumedzro.com">brightkumedzro.com</a></div>`,
];

const minimal = `
  .s { background: #f4f1ea; color: #16130f; }
  h1 { font-size: 200px; letter-spacing: -.04em; line-height: .95; font-weight: 800; }
  h2 { font-size: 130px; letter-spacing: -.035em; line-height: 1; font-weight: 800; }
  p { font-size: 48px; margin-top: 40px; color: #5c554a; }
  .btn { display: inline-block; margin-top: 50px; background: #16130f; color: #f4f1ea; font-size: 50px; font-weight: 800; padding: 26px 60px; border-radius: 999px; text-decoration: none; }
`;
const minimalSlides = [
  `<h1>Small deck.</h1><p>Three slides. Nothing to hide behind.</p>`,
  `<h2>One idea per slide, big enough to read from the back.</h2>`,
  `<h2>Questions?</h2><p>Say hello:</p><a class="btn" href="https://www.brightkumedzro.com">brightkumedzro.com</a>`,
];

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
async function make(name, css, slides) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  await page.setContent(`<!doctype html><meta charset="utf-8">${FONT}<style>${BASE}${css}</style>${slides.map((s) => `<section class="s">${s}</section>`).join('')}`, { waitUntil: 'networkidle0' });
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: resolve(root, 'out', name), width: '1920px', height: '1080px', printBackground: true, preferCSSPageSize: true });
  await page.close();
  console.log('wrote out/' + name, slides.length, 'pages');
}
await make('nglo-pitch.pdf', nglo, ngloSlides);
await make('minimal.pdf', minimal, minimalSlides);
await browser.close();
