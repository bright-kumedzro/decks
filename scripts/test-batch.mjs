// Unit tests (no server, no browser) for the batch of: resilient PDF import (page ranges, adaptive time limits, the retry-then-placeholder
// logic, import metadata), apply to all, and multi-select edits (one transaction, one undo).   node scripts/test-batch.mjs
import { parsePageSpec, formatRanges, parseRanges, cleanImport } from '../public/js/player/pages.js';
import { renderBudget, median, renderResilient, TIME } from '../public/js/editor/pdf.js';
import { cleanDeck } from '../public/js/player/schema.js';
import { Y, applyJson, docToJson, checkShape } from '../public/js/doc/ydeck.js';
import * as bulk from '../public/js/editor/bulk.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const H = 'c'.repeat(64);

console.log('page ranges');
{
  const p = (t, n = 75) => parsePageSpec(t, n);
  ok(p('all').pages.length === 75 && p(' ALL ').ok, '"all" is every page');
  ok(JSON.stringify(p('32-70').pages) === JSON.stringify(Array.from({ length: 39 }, (_, i) => 32 + i)), '32-70 is 39 pages');
  ok(p('32–70').ok && p('32—70').ok && p(' 5 ').pages.join() === '5', 'en dash, em dash, a single page and spaces');
  ok(p('1-3, 9, 5-6').pages.join() === '1,2,3,5,6,9', 'lists are merged and sorted');
  ok(p('2-4,3-5').pages.join() === '2,3,4,5', 'overlaps do not duplicate pages');
  for (const bad of ['', '   ', '0', '0-5', '76', '1-76', '70-32', 'abc', '1,,2', '1-', '-5', '1--2', '5-3-1', '1.5', '<script>', '1;2', '9'.repeat(200), '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41'])
    ok(!p(bad).ok && typeof p(bad).error === 'string', `rejected with a message: ${JSON.stringify(bad.slice(0, 24))}`);
  ok(!parsePageSpec(null, 5).ok && !parsePageSpec(undefined, 5).ok && !parsePageSpec({}, 5).ok, 'non-strings are rejected, never thrown');
  ok(/runs backwards/.test(p('70-32').error) && /75 pages/.test(p('76').error), 'the messages say what is wrong');
  ok(formatRanges([1, 2, 3, 5, 9, 10]) === '1-3,5,9-10' && formatRanges([3, 1, 2, 2]) === '1-3' && formatRanges([]) === '', 'ranges are written in the canonical form');
  ok(parseRanges('1-31,40').length === 32 && parseRanges('') .length === 0, 'the stored form parses back');
  for (const bad of ['3,1', '1-3,2', '1-3,4', '5-2', '0', '1-', 'a', '1,1', ' 1', '1-5001', '9'.repeat(300)]) ok(parseRanges(bad) === null, `a non-canonical stored list is refused: ${JSON.stringify(bad.slice(0, 20))}`);
  ok(cleanImport({ pages: 75, done: '1-31' })?.done === '1-31' && !cleanImport({ pages: 5, done: '1-9' }) && !cleanImport({ pages: 0, done: '' }) && !cleanImport({ pages: 2.5, done: '1' }) && !cleanImport(null) && !cleanImport([]), 'import records are checked as a whole');
}

console.log('adaptive time limits');
{
  const T = { first: 60000, floor: 45000, cap: 240000, mult: 8, retryMin: 90000, retryCap: 300000 };
  const b = (t, o) => renderBudget(t, { ...o, t: T });
  ok(median([]) === 0 && median([5]) === 5 && median([1, 9, 3]) === 3 && median([1, 2, 3, 4]) === 2.5, 'median');
  ok(b([]) === 60000, 'no history yet: the first budget');
  ok(b([1000, 1200, 900]) === 45000, 'fast pages: never below the floor');
  ok(b([10000, 12000, 11000]) === 88000, 'a median of 11 s gives 8 x = 88 s');
  ok(b([50000, 60000, 55000]) === 240000, 'never above the cap');
  ok(b(Array(30).fill(1000).concat(Array(15).fill(20000))) === 160000, 'only the last 15 pages count (the file got heavier)');
  ok(b([], { retry: true }) === 120000 && b([1000], { retry: true }) === 90000 && b([50000], { retry: true }) === 300000, 'the retry gets at least 90 s, twice the first budget, at most 300 s');
  ok(b([5000]) >= 45000 && b([5000], { retry: true }) > b([5000]), 'a retry always gets longer than the first try');
  ok(TIME.floor >= 30000 && TIME.first >= 60000, 'the default floor is more generous than the old fixed 30 s');
}

console.log('a failing page never ends the import (retry, then placeholder)');
{
  const mk = (behaviour) => ({ calls: [], async renderPage(n, o) { this.calls.push([n, o.width, o.budget]); const r = behaviour(n, o.width, this.calls.filter((c) => c[0] === n).length); if (r instanceof Error) throw r; return { blob: {}, w: o.width, h: 0, type: 'image/webp', hotspots: [], title: '', ms: 1000 }; } });
  const to = () => Object.assign(new Error('Rendering page 2 took too long'), { code: 'timeout' });
  const times = [];
  let s = mk((n, w) => (n === 2 && w > 1920 ? to() : {}));
  let r = await renderResilient(s, 2, { times, width: 2560 });
  ok(r.ok && s.calls.length === 2 && s.calls[0][1] === 2560 && s.calls[1][1] === 1920 && s.calls[1][2] > s.calls[0][2], 'a timeout at 2560 is retried once at 1920 with a longer budget, and then succeeds');
  s = mk((n) => (n === 3 ? to() : {}));
  r = await renderResilient(s, 3, { times, width: 2560 });
  ok(!r.ok && !r.fatal && s.calls.length === 2, 'two timeouts: no more tries, not fatal (the caller inserts a placeholder)');
  s = mk(() => Object.assign(new Error('x'), { code: 'size' }));
  r = await renderResilient(s, 1, { times, width: 2560 });
  ok(!r.ok && !r.fatal, 'any page-level error is skipped, not fatal');
  s = mk((n, w, k) => Object.assign(new Error('gone'), { code: 'open' }));
  r = await renderResilient(s, 1, { times, width: 2560 });
  ok(!r.ok && r.fatal, 'only a PDF that cannot be opened again is fatal');
  s = mk(() => Object.assign(new Error('Cancelled'), { code: 'abort' }));
  let thrown = null; try { await renderResilient(s, 1, { times, width: 2560 }); } catch (e) { thrown = e; }
  ok(thrown?.code === 'abort' && s.calls.length === 1, 'a cancel is passed up at once, with no retry');
  s = mk(() => ({})); const t2 = [];
  await renderResilient(s, 1, { times: t2, width: 2560 }); await renderResilient(s, 2, { times: t2, width: 2560 });
  ok(t2.length === 2, 'the time of each good page feeds the next budget');
  s = mk((n, w, k) => (k === 1 ? to() : {}));
  r = await renderResilient(s, 4, { times: [], width: 1920 });
  ok(r.ok && s.calls.length === 2 && s.calls[1][1] === 1920, 'on a small device (already 1920) the retry is the same size with the longer budget');
}

console.log('import metadata in the deck format');
{
  const base = { title: 't', theme: {}, assets: {}, slides: [{ id: 'a', type: 'statement', lines: ['x'], transition: { effect: 'fade', duration: 1000 }, steps: [] }] };
  const c = (d, o = { cloud: true }) => cleanDeck({ ...base, ...d }, o);
  ok(c({ imports: { [H]: { pages: 75, done: '1-31' } } }).imports[H].done === '1-31', 'a valid record is kept (cloud and local)');
  ok(!('imports' in c({})), 'old decks without the field are unchanged');
  ok(!('imports' in cleanDeck({ ...base, imports: { [H]: { pages: 75, done: '1-31' } }, assets: {} }, { assetUrl: () => true })), 'a published copy never carries it');
  const hostile = JSON.parse(JSON.stringify({ [H]: { pages: 5, done: '1-2', name: 'secret.pdf', extra: { a: 1 } }, ['d'.repeat(64)]: { pages: 99999, done: '1' }, ['e'.repeat(64)]: { pages: 5, done: '<b>' }, ['x'.repeat(64)]: { pages: 5, done: '1' } }).replace('{"' + H, '{"__proto__":{"pages":5,"done":"1"},"' + H));
  const clean = c({ imports: hostile }).imports;
  ok(Object.keys(clean).join() === H && Object.keys(clean[H]).sort().join() === 'done,pages', 'hostile keys and values are dropped, unknown fields stripped');
  ok(Object.keys(c({ imports: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i.toString(16).padStart(2, '0').repeat(32), { pages: 3, done: '1' }])) }).imports).length === 8, 'at most 8 records');
  const pend = c({ slides: [{ id: 'p', type: 'pending', src: H, page: 32, notes: 'n' }] }).slides[0];
  ok(pend.src === H && pend.page === 32 && pend.steps.length === 0, 'a placeholder slide keeps its source and page');
  ok(!('src' in c({ slides: [{ id: 'p', type: 'pending', src: 'nope', page: 32 }] }).slides[0]) && !('page' in c({ slides: [{ id: 'p', type: 'pending', src: H, page: -3 }] }).slides[0]) && !('src' in c({ slides: [{ id: 'p', type: 'statement', lines: ['x'], src: H, page: 3 }] }).slides[0]), 'a bad or misplaced source is dropped');
  // through the Yjs document and back, and the strict server check
  const doc = new Y.Doc();
  applyJson(doc, { ...base, assets: {}, imports: { [H]: { pages: 75, done: '1-31,40' } }, slides: [...base.slides, { id: 'pend', type: 'pending', src: H, page: 32, transition: { effect: 'fade', duration: 1000 }, steps: [] }] });
  const j = docToJson(doc);
  ok(j.imports[H].done === '1-31,40' && j.slides[1].src === H && j.slides[1].page === 32, 'metadata round-trips through the Yjs document');
  let err = null; try { checkShape(doc); } catch (e) { err = e; }
  ok(!err, 'checkShape accepts it' + (err ? ': ' + err.message : ''));
  const old = new Y.Doc(); applyJson(old, base);
  let err2 = null; try { checkShape(old); } catch (e) { err2 = e; }
  ok(!err2 && !('imports' in docToJson(old)), 'and an old deck without any of it');
  const hostileDoc = (f) => { const d = new Y.Doc(); applyJson(d, { ...base, assets: {} }); f(d.getMap('deck')); try { checkShape(d); return false; } catch (e) { return e.status === 400; } };
  const rec = (m) => { const mm = new Y.Map(); const e = new Y.Map(); for (const [k, v] of Object.entries(m)) e.set(k, v); mm.set(H, e); return mm; };
  ok(hostileDoc((r) => r.set('imports', rec({ pages: 5, done: '1', name: 'x' }))), 'unknown field in a record refused');
  ok(hostileDoc((r) => r.set('imports', rec({ pages: 5.5, done: '1' }))) && hostileDoc((r) => r.set('imports', rec({ pages: 5, done: '2,1' }))) && hostileDoc((r) => r.set('imports', rec({ pages: 5, done: '1-9' }))) && hostileDoc((r) => r.set('imports', rec({ pages: 5 }))), 'bad numbers, non-canonical or out-of-range lists and missing fields refused');
  ok(hostileDoc((r) => r.set('imports', 'x')) && hostileDoc((r) => { const mm = rec({ pages: 5, done: '1' }); mm.set('bad key', new Y.Map()); r.set('imports', mm); }), 'a non-map and a bad key refused');
  ok(hostileDoc((r) => { const mm = new Y.Map(); for (let i = 0; i < 9; i++) { const e = new Y.Map(); e.set('pages', 3); e.set('done', '1'); mm.set(i.toString(16).padStart(2, '0').repeat(32), e); } r.set('imports', mm); }), 'more than eight records refused');
}

console.log('apply to all and multi-select: one transaction, one undo');
{
  const mkSlides = (n) => Array.from({ length: n }, (_, i) => ({ id: 's' + i, type: 'statement', lines: ['Slide ' + i], align: 'left', size: 'l', notes: '', transition: { effect: i % 2 ? 'fade' : 'wipe', duration: 1000 + i * 100, ...(i % 2 ? {} : { direction: 'r' }) }, steps: [] }));
  const setup = (n = 10) => {
    const doc = new Y.Doc(), json = { title: 'd', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: {}, slides: mkSlides(n) };
    applyJson(doc, cleanDeck(json, { cloud: true }), 'seed');
    const um = new Y.UndoManager(doc.getMap('deck'), { trackedOrigins: new Set(['local']), captureTimeout: 400 });
    let tx = 0; doc.on('afterTransaction', (t) => { if (t.changed.size) tx++; });
    const deck = docToJson(doc);
    const commit = () => applyJson(doc, cleanDeck(deck, { cloud: true }), 'local');   // what the editor's touch() does
    return { doc, um, deck, commit, tx: () => tx, reset: () => { tx = 0; } };
  };
  {
    const e = setup(10), before = JSON.stringify(e.deck.slides.map((s) => s.transition));
    e.um.stopCapturing(); e.reset();
    bulk.applyEffect(bulk.allButFirst(e.deck), 'push', 'u'); e.commit(); e.um.stopCapturing();
    ok(e.tx() === 1, 'apply effect to all: ONE Yjs transaction for 9 slides');
    const j = docToJson(e.doc);
    ok(j.slides.slice(1).every((s) => s.transition.effect === 'push' && s.transition.direction === 'u') && j.slides[0].transition.effect === 'wipe', 'every slide but the first has Push, Up; the first is untouched');
    ok(j.slides.slice(1).map((s) => s.transition.duration).join() === mkSlides(10).slice(1).map((s) => s.transition.duration).join(), 'their lengths are kept');
    e.um.undo();
    ok(JSON.stringify(docToJson(e.doc).slides.map((s) => s.transition)) === before && e.um.undoStack.length === 0, 'one Undo restores every slide\'s previous effect, direction and length');
    e.um.redo(); ok(docToJson(e.doc).slides[5].transition.effect === 'push', 'and Redo brings it back');
  }
  {
    const e = setup(10); e.um.stopCapturing(); e.reset();
    bulk.applyDuration(bulk.allButFirst(e.deck), 1500); e.commit(); e.um.stopCapturing();
    ok(e.tx() === 1 && docToJson(e.doc).slides.slice(1).every((s) => s.transition.duration === 1500) && docToJson(e.doc).slides[0].transition.duration === 1000, 'apply length to all: one transaction, first slide untouched');
    e.um.undo(); ok(docToJson(e.doc).slides[3].transition.duration === 1300, 'undo restores each previous length');
  }
  {
    const e = setup(10); const prev = bulk.applyEffect(bulk.allButFirst(e.deck), 'flip', 'zzz');
    ok(e.deck.slides[2].transition.direction === 'h', 'an unknown direction falls back to the effect\'s default');
    bulk.applyEffect(e.deck.slides, 'iris'); ok(!('direction' in e.deck.slides[2].transition), 'an effect without directions carries none');
    bulk.restoreTransitions(e.deck, prev); ok(e.deck.slides[2].transition.effect === 'wipe' && e.deck.slides[2].transition.direction === 'r', 'the manual restore puts the previous values back');
  }
  {
    const e = setup(40), ids = bulk.idsBetween(e.deck, 5, 35);
    ok(ids.length === 31 && ids[0] === 's5' && bulk.idsBetween(e.deck, 35, 5).length === 31, 'a range selects both ends, in either direction');
    e.um.stopCapturing(); e.reset();
    const gone = bulk.removeSlides(e.deck, ids); e.commit(); e.um.stopCapturing();
    ok(e.tx() === 1 && docToJson(e.doc).slides.length === 9 && gone.length === 31, 'deleting 31 slides is ONE transaction');
    e.um.undo();
    ok(docToJson(e.doc).slides.length === 40 && docToJson(e.doc).slides.map((s) => s.id).join() === mkSlides(40).map((s) => s.id).join(), 'one Undo brings all 31 back in place');
    bulk.removeSlides(e.deck, ids); bulk.reinsert(e.deck, gone); ok(e.deck.slides.map((s) => s.id).join() === mkSlides(40).map((s) => s.id).join(), 'the manual restore (local decks) puts them back in order too');
  }
  {
    // undo stays the local person's: a co-editor's change in between is not undone
    const e = setup(10); e.um.stopCapturing();
    bulk.removeSlides(e.deck, ['s2', 's3']); e.commit(); e.um.stopCapturing();
    const other = new Y.Doc(); Y.applyUpdate(other, Y.encodeStateAsUpdate(e.doc)); other.transact(() => { other.getMap('deck').get('slides').get(0).get('title') ?? other.getMap('deck').get('slides').get(0).set('title', new Y.Text('theirs')); }, 'x');
    Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(other), 'remote');
    e.um.undo();
    const j = docToJson(e.doc);
    ok(j.slides.length === 10 && j.slides[0].title === 'theirs', 'undo restores my delete and keeps the co-editor\'s edit');
  }
  {
    const e = setup(10), ids = ['s2', 's3', 's7'];
    let n = 0; const copies = bulk.duplicateSlides(e.deck, ids, () => 'n' + n++);
    ok(copies.length === 3 && e.deck.slides.map((s) => s.id).join() === 's0,s1,s2,s3,s4,s5,s6,s7,n0,n1,n2,s8,s9', 'duplicate puts the copies as a block after the last selected slide');
    const e2 = setup(10); e2.um.stopCapturing(); e2.reset();
    const at = bulk.moveSlides(e2.deck, ['s1', 's2', 's3'], 8); e2.commit();
    ok(at === 5 && e2.deck.slides.map((s) => s.id).join() === 's0,s4,s5,s6,s7,s1,s2,s3,s8,s9' && e2.tx() === 1, 'dragging a selection moves all of it to the drop position in one transaction');
    ok(bulk.moveSlides(e2.deck, ['s9', 's8'], 10) === -1 && bulk.moveSlides(e2.deck, ['s1'], 0) === 0 && e2.deck.slides[0].id === 's1', 'a drop that changes nothing reports it; a move to the start works');
    const e3 = setup(6); bulk.moveSlides(e3.deck, ['s0', 's4'], 2); ok(e3.deck.slides.map((s) => s.id).join() === 's1,s0,s4,s2,s3,s5', 'non-adjacent selections gather at the drop position, keeping their order');
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
