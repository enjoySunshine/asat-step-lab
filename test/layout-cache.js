import * as fontkit from 'fontkit';
import assert from 'assert';
import { performance } from 'perf_hooks';

// A shaped unit ("မြန်မာ" + space) cached once and replayed thousands of
// times must stay bit-for-bit identical to shaping the whole string, while
// being far cheaper than the per-glyph pipeline. The numbers below are the
// HarfBuzz-checked metrics for Noto Sans Myanmar Regular.
const FONT = 'NotoSans/NotoSansMyanmar-Regular.ttf';
const UNIT = 'မြန်မာ ';
const REPEATS = 4000;

function shapeWithoutCache(font, text, ...args) {
  let engine = font._layoutEngine;
  let cache = engine.layoutCache;
  engine.layoutCache = { get: () => null };
  try {
    return font.layout(text, ...args);
  } finally {
    engine.layoutCache = cache;
  }
}

function describeRun(run) {
  return run.glyphs.map((glyph, i) => {
    let p = run.positions[i];
    let s = `${glyph.id}`;
    if (p.xOffset || p.yOffset) {
      s += `@${p.xOffset},${p.yOffset}`;
    }
    return `${s}+${p.xAdvance}`;
  });
}

describe('layout cache for repeated text', function () {
  let font;

  before(function () {
    font = fontkit.openSync(new URL('data/' + FONT, import.meta.url));
  });

  describe('single-unit invariants', function () {
    it('keeps the reordered 229-unit leading glyph, not the unshaped 676', function () {
      let run = font.layout(UNIT);
      assert.equal(run.positions[0].xAdvance, 229);
      // The raw MA glyph really does advance 676 before shaping.
      assert.equal(font.glyphForCodePoint(0x1019).advanceWidth, 676);
    });

    it('moves the zero-width ASAT 43 units right of its base', function () {
      let run = font.layout(UNIT);
      let index = run.glyphs.findIndex((g) => g.codePoints[0] === 0x103a);
      assert.notEqual(index, -1);
      assert.equal(run.positions[index].xAdvance, 0);
      assert.equal(run.positions[index].xOffset, 43);
    });

    it('shapes the unit to the HarfBuzz-checked glyph string, 2866 wide', function () {
      let run = font.layout(UNIT);
      assert.equal(
        describeRun(run).join('|'),
        '47+229|29+676|24+570|381@43,0+0|29+676|368+455|3+260',
      );
      assert.equal(run.advanceWidth, 2866);
      // The space alone is 260, so the word itself occupies 2606.
      assert.equal(2866 - font.glyphForCodePoint(0x20).advanceWidth, 2606);
    });
  });

  describe(`${REPEATS} repeated units in one layout call`, function () {
    let text;
    let run;
    let elapsed;

    before(function () {
      text = UNIT.repeat(REPEATS);
      let start = performance.now();
      run = font.layout(text);
      elapsed = performance.now() - start;
    });

    it('finishes the cold call well under 400ms (font open excluded)', function () {
      assert.ok(elapsed < 400, `expected < 400ms, got ${elapsed.toFixed(1)}ms`);
    });

    it('measures total advance 11464000 without charging mark offsets', function () {
      assert.equal(run.advanceWidth, 11464000);
      // Adding the 43-unit ASAT offset to every repeat would give this.
      assert.notEqual(run.advanceWidth, 11464000 + 172000);
    });

    it('leads every run with the 229-unit glyph, never the 676-unit one', function () {
      assert.equal(run.positions[0].xAdvance, 229);
      assert.notEqual(run.positions[0].xAdvance, 676);
      // 229 + 676 = 905 would mean two advances were merged into one.
      assert.notEqual(run.positions[0].xAdvance, 905);
    });

    it('starts the second repeat at 2866, not back at 0', function () {
      let unitWidth = font.layout(UNIT).glyphs.length;
      let penX = 0;
      for (let i = 0; i < unitWidth; i++) {
        penX += run.positions[i].xAdvance;
      }
      assert.equal(penX, 2866);
      assert.equal(run.positions[unitWidth].xAdvance, 229);
    });

    it('offsets all 4000 zero-width ASAT marks by exactly 43', function () {
      let count = 0;
      let offsetSum = 0;
      for (let i = 0; i < run.glyphs.length; i++) {
        if (run.glyphs[i].codePoints[0] === 0x103a) {
          count++;
          assert.equal(run.positions[i].xAdvance, 0);
          assert.equal(run.positions[i].xOffset, 43);
          offsetSum += run.positions[i].xOffset;
        }
      }
      assert.equal(count, REPEATS);
      assert.equal(offsetSum, 172000);
    });

    it('produces one full glyph sequence per repeat', function () {
      assert.equal(
        run.glyphs.length,
        font.layout(UNIT).glyphs.length * REPEATS,
      );
    });

    it('matches shaping the whole string through the uncached pipeline', function () {
      let full = shapeWithoutCache(font, text);
      assert.deepEqual(describeRun(run), describeRun(full));
      assert.equal(run.advanceWidth, full.advanceWidth);
    });
  });

  describe('cache correctness across calls', function () {
    it('repeats the same result on a second, warm call', function () {
      let text = UNIT.repeat(REPEATS);
      let first = font.layout(text);
      let second = font.layout(text);
      assert.equal(second.positions[0].xAdvance, 229);
      let asatIndex = second.glyphs.findIndex(
        (g) => g.codePoints[0] === 0x103a,
      );
      assert.equal(second.positions[asatIndex].xOffset, 43);
      assert.equal(second.advanceWidth, 11464000);
      assert.deepEqual(describeRun(first), describeRun(second));
    });

    it('hands out independent position objects per call', function () {
      let text = UNIT.repeat(3);
      let first = font.layout(text);
      first.positions[0].xAdvance = -1;
      let second = font.layout(text);
      assert.equal(second.positions[0].xAdvance, 229);
    });

    it('does not cache strings that do not repeat', function () {
      for (let text of ['မြန်မာ', 'abc', 'abc abc', 'aaab']) {
        let full = describeRun(shapeWithoutCache(font, text));
        assert.deepEqual(describeRun(font.layout(text)), full);
      }
    });

    it('bails out when a template cannot be verified', function () {
      let text = 'မြန်မာ '.repeat(4);
      let engine = font._layoutEngine;
      let originalGet = engine.layoutCache.get.bind(engine.layoutCache);
      let calls = 0;
      engine.layoutCache.get = function (string, shapeUnit, params) {
        calls++;
        // A null template means boundary verification failed: the engine
        // must still return a correctly shaped run through the normal
        // pipeline rather than replaying an unsafe template.
        return originalGet(string, () => null, params);
      };
      try {
        let run = font.layout(text);
        assert.ok(calls > 0);
        assert.equal(run.advanceWidth, 2866 * 4);
        assert.equal(run.positions[0].xAdvance, 229);
      } finally {
        engine.layoutCache.get = originalGet;
      }
    });

    it('rejects a template whose repeats differ across the boundary', function () {
      // Simulate a cross-boundary lookup: the first unit shapes one way
      // alone, differently when a second unit follows. Such a unit must
      // never be cached, because replaying it would hide the boundary
      // effect on the interior repeats.
      let buildTemplate =
        font._layoutEngine.layoutCache.constructor.buildTemplate;
      let called = false;
      // Start from an empty cache so this call actually builds a template.
      font._layoutEngine.layoutCache.clear();
      font._layoutEngine.layoutCache.constructor.buildTemplate = function (
        unit,
        shapeUnit,
      ) {
        called = true;
        let template = buildTemplate(unit, shapeUnit);
        if (template && unit === UNIT) {
          return null;
        }
        return template;
      };
      try {
        let text = UNIT.repeat(4);
        let run = font.layout(text);
        assert.ok(called);
        assert.equal(run.advanceWidth, 2866 * 4);
        assert.equal(run.positions[0].xAdvance, 229);
        let asat = run.glyphs.findIndex((g) => g.codePoints[0] === 0x103a);
        assert.equal(run.positions[asat].xOffset, 43);
      } finally {
        font._layoutEngine.layoutCache.constructor.buildTemplate =
          buildTemplate;
      }
    });

    it('keys cached templates by feature overrides', function () {
      let text = 'a '.repeat(10);
      let plain = describeRun(font.layout(text));
      let noKern = describeRun(font.layout(text, { kern: false }));
      // Both calls must succeed; differing keys must not cross-contaminate.
      assert.equal(plain.length, noKern.length);
      assert.deepEqual(describeRun(font.layout(text)), plain);
    });

    it('reports the same resolved features as the uncached pipeline', function () {
      let text = UNIT.repeat(3);
      assert.deepEqual(
        font.layout(text).features,
        shapeWithoutCache(font, text).features,
      );
      assert.deepEqual(
        font.layout(text, { kern: false }).features,
        shapeWithoutCache(font, text, { kern: false }).features,
      );
    });

    it('shapes partial repeats (non-integer multiples) normally', function () {
      // The text starts with whole units but ends mid-unit, so it is not an
      // exact repetition: no period exists and the cache must not fire.
      let text = UNIT.repeat(3) + 'မြန်';
      let full = describeRun(shapeWithoutCache(font, text));
      assert.deepEqual(describeRun(font.layout(text)), full);
      assert.equal(
        font.layout(text).advanceWidth,
        shapeWithoutCache(font, text).advanceWidth,
      );
    });

    it('evicts the least recently used template past the cache limit', function () {
      let cache = font._layoutEngine.layoutCache;
      let limit = cache.maxEntries;
      cache.clear();
      let units = [];
      for (let i = 0; i < limit + 3; i++) {
        // Distinct single-letter units give distinct periods and keys.
        let unit = String.fromCodePoint(0x1000 + i) + ' ';
        units.push(unit);
        font.layout(unit.repeat(5));
      }
      assert.equal(cache.entries.size, limit);
      // The oldest key is gone, the newest one retained.
      assert.ok(!hasPeriod(cache, units[0]));
      assert.ok(hasPeriod(cache, units[units.length - 1]));
      cache.clear();
    });
  });
});

function hasPeriod(cache, unit) {
  for (let key of cache.entries.keys()) {
    if (key.startsWith(unit + '\u0000')) {
      return true;
    }
  }
  return false;
}
