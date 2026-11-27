import * as fontkit from '../dist/node/index.js';
import { performance } from 'node:perf_hooks';

const fontPath = process.argv[2];
const font = fontkit.openSync(fontPath); // font opening is intentionally NOT timed

const WORD = 'မြန်မာ';
const UNIT = WORD + ' ';
const REPEATS = 4000;

// ---- single word reference metrics (already the HarfBuzz-checked output) ----
const one = font.layout(UNIT);
const fmt = (run) =>
  run.glyphs
    .map((g, i) => {
      const p = run.positions[i];
      let s = `${g.id}`;
      if (p.xOffset || p.yOffset) s += `@${p.xOffset},${p.yOffset}`;
      return `${s}+${p.xAdvance}`;
    })
    .join('|');
console.log('one unit :', fmt(one));
console.log('unit adv :', one.advanceWidth, '(expect 2866)');

// raw, unshaped glyph of the first codepoint (MA): its own advance is 676
const rawFirst = font.glyphForCodePoint(WORD.codePointAt(0));
console.log('raw lead :', rawFirst.advanceWidth, '(expect 676)');
console.log('shaped lead:', one.positions[0].xAdvance, '(expect 229)');
const asat = one.glyphs.find((g) => g.codePoints[0] === 0x103a);
const asatIdx = one.glyphs.indexOf(asat);
console.log('asat off :', one.positions[asatIdx].xOffset, '(expect 43)');
console.log('asat adv :', one.positions[asatIdx].xAdvance, '(expect 0)');

// ---- 4000 repeats, one layout call, timed ----
const text = UNIT.repeat(REPEATS);

const t0 = performance.now();
const run = font.layout(text);
const t1 = performance.now();
const elapsed = t1 - t0;

const total = run.advanceWidth;
const markOffsetSum = run.positions.reduce(
  (sum, p, i) =>
    run.glyphs[i].codePoints[0] === 0x103a ? sum + p.xOffset : sum,
  0,
);
const markCount = run.glyphs.filter((g) => g.codePoints[0] === 0x103a).length;

// absolute pen x of the first glyph of every iteration
const unitLen = one.glyphs.length;
const leadAdvances = [];
const secondIterLeadX = (() => {
  let x = 0;
  for (let i = 0; i < unitLen; i++) x += run.positions[i].xAdvance;
  return x;
})();

console.log('---- 4000-repeat run ----');
console.log('cold ms  :', elapsed.toFixed(1), '(must be < 400)');
console.log('total adv:', total, '(expect 11464000)');
console.log('lead adv :', run.positions[0].xAdvance, '(expect 229)');
console.log('2nd leadX:', secondIterLeadX, '(expect 2866)');
console.log(
  'marks    :',
  markCount,
  'offset sum:',
  markOffsetSum,
  '(expect 4000 / 172000)',
);
console.log('glyphs   :', run.glyphs.length, '(expect', unitLen * REPEATS, ')');

// second, warm call over the same string
const t2 = performance.now();
const run2 = font.layout(text);
const t3 = performance.now();
console.log('warm ms  :', (t3 - t2).toFixed(1));
console.log(
  'warm lead:',
  run2.positions[0].xAdvance,
  'warm asat:',
  run2.positions[run2.glyphs.findIndex((g) => g.codePoints[0] === 0x103a)]
    .xOffset,
);
console.log('warm total:', run2.advanceWidth);
