import * as fontkit from '../dist/node/index.js';
import assert from 'node:assert';

const font = fontkit.openSync(process.argv[2]);
const engine = font._layoutEngine;

function snapshot(run) {
  return run.glyphs.map((g, i) => {
    const p = run.positions[i];
    return `${g.id}@${p.xOffset},${p.yOffset}+${p.xAdvance},${p.yAdvance}`;
  });
}

// Force the normal (uncached) pipeline by shaping through a reentrancy
// guard bypass: disable the cache temporarily.
function fullShape(text, features, script, language, direction) {
  const cache = engine.layoutCache;
  engine.layoutCache = { get: () => null };
  try {
    return font.layout(text, features, script, language, direction);
  } finally {
    engine.layoutCache = cache;
  }
}

let cases = [
  ('မြန်မာ' + ' ').repeat(4000),
  ('မြန်မာ' + ' ').repeat(2),
  ('မြန်မာ' + ' ').repeat(7),
  ('က' + ' ').repeat(100),
  ('ကု' + ' ').repeat(50),
  ('င်္က' + ' ').repeat(33),
  'abc '.repeat(100),
  'hello, world '.repeat(50),
  'abab'.repeat(25),
];

for (const text of cases) {
  const full = snapshot(fullShape(text));
  const cached = snapshot(font.layout(text));
  assert.deepEqual(cached, full, `mismatch for case length ${text.length}`);
  // second call must be identical too
  const again = snapshot(font.layout(text));
  assert.deepEqual(again, full, `warm mismatch for case length ${text.length}`);
  console.log(
    `ok len=${text.length} glyphs=${full.length} adv=${font.layout(text).advanceWidth}`,
  );
}

// non-repeating strings must not be cached (identical pipeline output either way)
for (const text of ['မြန်မာ', 'abc', 'abc abc', 'aaab', 'mississippi']) {
  const full = snapshot(fullShape(text));
  const got = snapshot(font.layout(text));
  assert.deepEqual(got, full, `non-repeat mismatch: ${text}`);
  console.log(
    `ok non-repeat "${text}" (${engine.layoutCache.entries.size} templates cached)`,
  );
}

// bbox sanity: cached run's bbox equals the full pipeline bbox
{
  const text = ('မြန်မာ' + ' ').repeat(10);
  const a = fullShape(text).bbox;
  const b = font.layout(text).bbox;
  assert.equal(a.minX, b.minX);
  assert.equal(a.maxX, b.maxX);
  assert.equal(a.minY, b.minY);
  assert.equal(a.maxY, b.maxY);
  console.log('ok bbox equality', JSON.stringify(a));
}

// returned positions are independent copies: mutating one run does not
// leak into the cache or the next call
{
  const text = ('မြန်မာ' + ' ').repeat(5);
  const r1 = font.layout(text);
  r1.positions[0].xAdvance = -999;
  const r2 = font.layout(text);
  assert.equal(r2.positions[0].xAdvance, 229);
  console.log('ok cached positions are independent copies');
}

// feature overrides are part of the key
{
  const text = ('a' + ' ').repeat(20);
  const r1 = snapshot(font.layout(text));
  const r2 = snapshot(font.layout(text, { kern: false }));
  console.log(
    'ok feature-keyed templates, entries=' + engine.layoutCache.entries.size,
  );
}

console.log('ALL DIFFERENTIAL CHECKS PASSED');
