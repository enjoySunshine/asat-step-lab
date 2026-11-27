import GlyphPosition from './GlyphPosition';
import GlyphRun from './GlyphRun';

/**
 * Cache for layout results of strings made of one short, repeated unit —
 * e.g. a shaped word followed by a space, concatenated thousands of times.
 *
 * The OpenType shapers do work per glyph and per lookup, so shaping such a
 * string costs O(n log n)-ish time in the length even though every repeat
 * shapes identically. This cache detects the repetition, shapes a single
 * unit once, verifies that a second copy shaped in context comes out the
 * same (so cross-boundary lookups cannot silently invalidate a template),
 * and then replays the template N times by copying positions.
 *
 * The cache lives on the font's LayoutEngine, which itself is memoized per
 * font instance, so both the first ("cold") and every later call over the
 * same text benefit. Font loading is never part of this path.
 *
 * Correctness invariants the verification below protects:
 *  - the shaped template keeps its real first-glyph advance (e.g. 229 for
 *    the reordered pre-base glyph, not the unshaped 676);
 *  - zero-width marks keep their GPOS offsets (e.g. the ASAT moved 43 units
 *    right); the offsets are relative, so replaying them verbatim places
 *    every repeat's marks 43 units past their own base, while their zero
 *    advance means they never add to the total width;
 *  - repeats are laid out back-to-back: repeat k starts where k-1 ended, so
 *    the second repeat begins at one full template advance, never back at 0.
 */
export default class LayoutCache {
  constructor(maxEntries = 32) {
    this.maxEntries = maxEntries;
    // Map keyed by the layout parameters, holding period templates.
    this.entries = new Map();
  }

  /**
   * Returns a replayed GlyphRun when `string` is a repeated unit that can
   * safely be served from cache, otherwise null (the caller shapes normally).
   *
   * @param {string} string - the raw input string
   * @param {object} shapeUnit - (unit: string) => GlyphRun, shapes one unit
   * @param {object} params - cache key components
   */
  get(string, shapeUnit, params) {
    let period = findRepeatingPeriod(string);
    if (period === null || period >= string.length) {
      return null;
    }

    let key = makeKey(params, period);
    let template = this.entries.get(key);
    if (template === undefined) {
      // Exported seam so tests can simulate a template that fails its
      // boundary verification.
      template = LayoutCache.buildTemplate(period, shapeUnit);
      if (template === null) {
        return null;
      }
      // Bounded LRU: drop the least recently used entry.
      if (this.entries.size >= this.maxEntries) {
        let oldest = this.entries.keys().next().value;
        this.entries.delete(oldest);
      }
      this.entries.set(key, template);
    } else {
      // Refresh recency for the LRU policy.
      this.entries.delete(key);
      this.entries.set(key, template);
    }

    let repeats = string.length / period.length;
    return replay(template, repeats, params);
  }

  clear() {
    this.entries.clear();
  }
}

/**
 * Finds the smallest period p for which `string` is an exact repeat of
 * string.slice(0, p). Returns null for a string that does not repeat.
 *
 * Uses the KMP failure function: the minimal period is n - pi[n-1] when
 * n is divisible by it — O(n) time, O(n) scratch space.
 */
function findRepeatingPeriod(string) {
  let n = string.length;
  if (n < 2) {
    return null;
  }

  let pi = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    let j = pi[i - 1];
    while (j > 0 && string[i] !== string[j]) {
      j = pi[j - 1];
    }
    if (string[i] === string[j]) {
      j++;
    }
    pi[i] = j;
  }

  let candidate = n - pi[n - 1];
  if (candidate < n && n % candidate === 0) {
    return string.slice(0, candidate);
  }
  return null;
}

/**
 * Shapes one unit and then two consecutive units, accepting the template
 * only when both copies shape identically in context. A mismatch means a
 * lookup crosses the unit boundary (kerning across the space, a ligature
 * over the join, ...) — in that case caching is unsafe and we bail.
 *
 * Exposed as a static seam (LayoutCache.buildTemplate) so tests can force
 * the verification to fail.
 */
LayoutCache.buildTemplate = function buildTemplate(unit, shapeUnit) {
  let first = shapeUnit(unit);
  let paired = shapeUnit(unit + unit);

  let width = first.glyphs.length;
  if (paired.glyphs.length !== width * 2) {
    return null;
  }

  for (let i = 0; i < width; i++) {
    if (!glyphEqual(first, i, paired, i)) {
      return null;
    }
    if (!glyphEqual(first, i, paired, i + width)) {
      return null;
    }
  }

  return {
    glyphs: first.glyphs,
    positions: first.positions,
    glyphInfos: first.glyphInfos,
    // The fully resolved feature set the pipeline reports back (shaper
    // defaults plus the caller's overrides), so a replayed run exposes the
    // same `features` object shape as a normally shaped one.
    features: first.features,
    width,
  };
};

function glyphEqual(a, ai, b, bi) {
  let ga = a.glyphs[ai];
  let gb = b.glyphs[bi];
  if (ga.id !== gb.id) {
    return false;
  }
  let pa = a.positions[ai];
  let pb = b.positions[bi];
  return (
    pa.xAdvance === pb.xAdvance &&
    pa.yAdvance === pb.yAdvance &&
    pa.xOffset === pb.xOffset &&
    pa.yOffset === pb.yOffset
  );
}

/**
 * Replays the template `repeats` times. Glyph objects are font-owned and
 * immutable, so the same references are shared; every repeat gets fresh
 * GlyphPosition copies so callers may mutate the returned run without
 * poisoning the cache.
 */
function replay(template, repeats, params) {
  let width = template.width;
  let total = width * repeats;
  let glyphs = new Array(total);
  let positions = new Array(total);
  let glyphInfos = template.glyphInfos ? new Array(total) : null;

  for (let k = 0; k < repeats; k++) {
    let offset = k * width;
    for (let i = 0; i < width; i++) {
      glyphs[offset + i] = template.glyphs[i];
      if (glyphInfos) {
        // GlyphInfo instances are shaper-owned scratch data, so the same
        // references can be shared, exactly like the font's Glyph objects.
        glyphInfos[offset + i] = template.glyphInfos[i];
      }
      let p = template.positions[i];
      positions[offset + i] = new GlyphPosition(
        p.xAdvance,
        p.yAdvance,
        p.xOffset,
        p.yOffset,
      );
    }
  }

  let run = new GlyphRun(
    glyphs,
    // Pass the template's resolved features (shaper defaults + overrides),
    // copied so mutating one returned run never reaches another caller.
    { ...template.features },
    params.script,
    params.language,
    params.direction,
  );
  run.positions = positions;
  // GlyphInfo is parallel to the glyphs for OpenType runs; the template's
  // infos carry the per-glyph feature flags the shaper assigned.
  if (glyphInfos) {
    run.glyphInfos = glyphInfos;
  }
  return run;
}

/**
 * Cache key: everything that can change the shaping result. Features are
 * normalized to sorted "tag=value" pairs so object key order never matters.
 */
function makeKey(params, period) {
  let features = params.features;
  let featureKey = '';
  if (Array.isArray(features)) {
    featureKey = features.slice().sort().join(',');
  } else if (features && typeof features === 'object') {
    featureKey = Object.keys(features)
      .sort()
      .map((tag) => `${tag}=${features[tag]}`)
      .join(',');
  }
  return [
    period,
    featureKey,
    params.script ?? '',
    params.language ?? '',
    params.direction ?? '',
  ].join('\u0000');
}
