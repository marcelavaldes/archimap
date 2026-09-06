import { describe, expect, test } from 'bun:test';
import {
  normalizeToScore,
  calculateRanks,
  percentileBounds,
  scoreFromBounds,
  deriveScoresAndRanks,
  assertSufficientCommuneCount,
  EXPECTED_MIN_COMMUNES,
} from './scoring';

describe('normalizeToScore', () => {
  // 100 values, 0..99, so p2Index = floor(100*0.02) = 2 -> p2 = 2,
  // p98Index = floor(100*0.98) = 98 -> p98 = 98.
  const reference = Array.from({ length: 100 }, (_, i) => i);

  test('scores the 2nd-percentile value at 0 when higher is better', () => {
    expect(normalizeToScore(2, reference, true)).toBe(0);
  });

  test('scores the 98th-percentile value at 100 when higher is better', () => {
    expect(normalizeToScore(98, reference, true)).toBe(100);
  });

  test('clamps values below the 2nd percentile rather than extrapolating', () => {
    expect(normalizeToScore(-1000, reference, true)).toBe(0);
  });

  test('clamps values above the 98th percentile rather than extrapolating', () => {
    expect(normalizeToScore(1000, reference, true)).toBe(100);
  });

  test('inverts the result when higherIsBetter is false', () => {
    expect(normalizeToScore(2, reference, false)).toBe(100);
    expect(normalizeToScore(98, reference, false)).toBe(0);
  });

  test('returns 50 for a degenerate set where p2 === p98', () => {
    const flat = Array.from({ length: 100 }, () => 42);
    expect(normalizeToScore(42, flat, true)).toBe(50);
    expect(normalizeToScore(42, flat, false)).toBe(50);
  });

  test('returns 50 when allValues is empty', () => {
    expect(normalizeToScore(50, [], true)).toBe(50);
  });

  test('reference-set regression: the same raw value scores differently against a truncated vs. full population', () => {
    // This is the exact shape of the truncation bug fixed in ee697cd: an
    // unpaginated select silently capped the commune fetch at 1,000 rows out
    // of ~35,000, so every score was computed against a 3% slice of France
    // instead of the whole country. A correct percentile-clip implementation
    // MUST be sensitive to the size/shape of the reference population — if a
    // raw value produced the identical score against both population sizes,
    // that would mean the reference set was being ignored entirely.
    const truncated = Array.from({ length: 1000 }, (_, i) => i); // 0..999
    const full = Array.from({ length: 35000 }, (_, i) => i); // 0..34999

    const rawValue = 990;
    const scoreAgainstTruncated = normalizeToScore(rawValue, truncated, true);
    const scoreAgainstFull = normalizeToScore(rawValue, full, true);

    expect(scoreAgainstTruncated).toBe(100); // clipped: 990 is above the truncated set's p98 (980)
    expect(scoreAgainstFull).toBeLessThan(scoreAgainstTruncated);
    expect(scoreAgainstFull).not.toBe(scoreAgainstTruncated);
  });
});

describe('calculateRanks', () => {
  test('ranks descending when higherIsBetter is true, rank 1 is the best', () => {
    const values = new Map([
      ['a', 10],
      ['b', 30],
      ['c', 20],
    ]);
    const ranks = calculateRanks(values, true);
    expect(ranks.get('b')).toBe(1);
    expect(ranks.get('c')).toBe(2);
    expect(ranks.get('a')).toBe(3);
  });

  test('ranks ascending when higherIsBetter is false, rank 1 is still the best commune', () => {
    const values = new Map([
      ['a', 10],
      ['b', 30],
      ['c', 20],
    ]);
    const ranks = calculateRanks(values, false);
    expect(ranks.get('a')).toBe(1);
    expect(ranks.get('c')).toBe(2);
    expect(ranks.get('b')).toBe(3);
  });

  test('tied values share a rank (competition ranking), and the next distinct value skips ahead', () => {
    const values = new Map([
      ['a', 30],
      ['b', 30],
      ['c', 20],
      ['d', 10],
    ]);
    const ranks = calculateRanks(values, true);
    expect(ranks.get('a')).toBe(1);
    expect(ranks.get('b')).toBe(1);
    expect(ranks.get('c')).toBe(3);
    expect(ranks.get('d')).toBe(4);
  });
});

describe('CSV upload score derivation (regression for GH #4 — a supplied score used to bypass normalizeToScore)', () => {
  test('lower-is-better: two uploaded rows derive scores whose direction matches calculateRanks, never a supplied value', () => {
    // Mirrors the exact derivation the upload route performs: allValues comes
    // from the uploaded rows, and each row's score is normalizeToScore(value,
    // allValues, higher_is_better) — there is no other input to the score.
    const rows = [
      { commune_code: '01001', value: 10 }, // low rainfall: good
      { commune_code: '01002', value: 90 }, // high rainfall: bad
    ];
    const allValues = rows.map(r => r.value);
    const valueMap = new Map(rows.map(r => [r.commune_code, r.value]));
    const higherIsBetter = false; // rainfall: lower raw value is better

    const scores = new Map(
      rows.map(r => [r.commune_code, normalizeToScore(r.value, allValues, higherIsBetter)])
    );
    const ranks = calculateRanks(valueMap, higherIsBetter);

    // The invariant this bug broke: for a lower-is-better criterion, the row
    // with the higher raw value must derive the lower stored score.
    expect(scores.get('01002')).toBeLessThan(scores.get('01001')!);
    expect(scores.get('01001')).toBe(100);
    expect(scores.get('01002')).toBe(0);

    // score and rank_national must agree on which commune is best — both are
    // derived from the same higher_is_better, so they cannot disagree.
    expect(ranks.get('01001')).toBe(1);
    expect(ranks.get('01002')).toBe(2);
  });
});

describe('assertSufficientCommuneCount (pagination guard)', () => {
  test('throws when the commune count falls below the floor', () => {
    expect(() => assertSufficientCommuneCount(1000)).toThrow(/Commune count too low/);
  });

  test('does not throw when the commune count meets the floor', () => {
    expect(() => assertSufficientCommuneCount(EXPECTED_MIN_COMMUNES)).not.toThrow();
    expect(() => assertSufficientCommuneCount(35000)).not.toThrow();
  });
});


describe('batch scoring (percentileBounds + scoreFromBounds)', () => {
  // normalizeToScore sorts the whole reference population on every call, so
  // scoring N rows against an N-row population is O(N^2 log N) — about eight
  // minutes at the ~35,000 communes of a national ingest, which is why a full
  // ingest never completed. The batch path hoists the sort out of the loop.
  // These tests exist to stop the two paths drifting apart: normalizeToScore is
  // now a thin wrapper over the same two functions, and must stay that way.
  const reference = Array.from({ length: 1000 }, (_, i) => i * 3.7);

  test('batch path agrees with normalizeToScore for every sampled value, higher-is-better', () => {
    const bounds = percentileBounds(reference);
    for (const value of reference.filter((_, i) => i % 37 === 0)) {
      expect(scoreFromBounds(value, bounds, true)).toBe(normalizeToScore(value, reference, true));
    }
  });

  test('batch path agrees with normalizeToScore for every sampled value, lower-is-better', () => {
    const bounds = percentileBounds(reference);
    for (const value of reference.filter((_, i) => i % 37 === 0)) {
      expect(scoreFromBounds(value, bounds, false)).toBe(normalizeToScore(value, reference, false));
    }
  });

  test('percentileBounds returns null for an empty population, and scoreFromBounds falls back to 50', () => {
    expect(percentileBounds([])).toBeNull();
    expect(scoreFromBounds(42, null, true)).toBe(50);
  });

  test('a degenerate population (p2 === p98) scores 50 rather than dividing by zero', () => {
    const flat = Array.from({ length: 100 }, () => 7);
    expect(scoreFromBounds(7, percentileBounds(flat), true)).toBe(50);
  });

  test('direction invariant survives the batch path: 100 still means good', () => {
    const bounds = percentileBounds(reference);
    const best = reference[reference.length - 1];
    const worst = reference[0];
    // higher-is-better: the largest raw value is the good one
    expect(scoreFromBounds(best, bounds, true)).toBe(100);
    expect(scoreFromBounds(worst, bounds, true)).toBe(0);
    // lower-is-better: the smallest raw value is the good one, and the stored
    // score is flipped so 100 still means good
    expect(scoreFromBounds(worst, bounds, false)).toBe(100);
    expect(scoreFromBounds(best, bounds, false)).toBe(0);
  });

  test('scoring a full population is not quadratic: 20k rows complete well under a second', () => {
    const population = Array.from({ length: 20000 }, (_, i) => Math.sin(i) * 1000 + i);
    const started = performance.now();
    const bounds = percentileBounds(population);
    for (const value of population) scoreFromBounds(value, bounds, true);
    const elapsed = performance.now() - started;
    // The per-call path would re-sort 20,000 elements 20,000 times here and
    // take minutes. A generous ceiling still catches a regression to that.
    expect(elapsed).toBeLessThan(2000);
  });
});

describe('percentileBounds / scoreFromBounds (the hoisted percentile clip)', () => {
  const reference = Array.from({ length: 100 }, (_, i) => i);

  test('returns the 2nd and 98th percentile of the population', () => {
    expect(percentileBounds(reference)).toEqual({ p2: 2, p98: 98 });
  });

  test('returns null for an empty population', () => {
    expect(percentileBounds([])).toBeNull();
    expect(scoreFromBounds(50, null, true)).toBe(50);
  });

  test('normalizeToScore is exactly the wrapper it claims to be — one implementation, not two', () => {
    // Guards the refactor that hoisted the sort out of the per-row loop: if
    // scoreFromBounds and normalizeToScore ever diverge, the batch recompute
    // and the per-value ingest path would write different scores for the same
    // raw value.
    const bounds = percentileBounds(reference);
    for (const value of [-1000, 0, 2, 17, 50, 98, 99, 1000]) {
      for (const higherIsBetter of [true, false]) {
        expect(scoreFromBounds(value, bounds, higherIsBetter)).toBe(
          normalizeToScore(value, reference, higherIsBetter)
        );
      }
    }
  });

  test('scoring a full-population criterion is linear, not quadratic', () => {
    // normalizeToScore sorts a fresh copy of the population on every call, so
    // scoring N rows against an N-row population used to be O(N^2 log N):
    // measured 2.3s at 3,000 rows and 31s at 10,000, extrapolating to roughly
    // eight minutes at the ~35,000 communes of a fully-ingested criterion —
    // which is what put a recompute out of reach of maxDuration = 300. With
    // the bounds hoisted, 35,000 rows derive in ~80ms. This budget is ~250x
    // the linear cost at 10,000 rows and ~6x under the quadratic cost, so it
    // fails on a regression rather than on a slow machine.
    const rows = Array.from({ length: 10_000 }, (_, i) => ({
      commune_code: String(i).padStart(5, '0'),
      value: (i * 7919) % 10_000,
      source: null,
      source_date: null,
    }));

    const started = performance.now();
    const derived = deriveScoresAndRanks('perf', rows, true);
    const elapsedMs = performance.now() - started;

    expect(derived).toHaveLength(10_000);
    expect(elapsedMs).toBeLessThan(5_000);
  });
});

describe('deriveScoresAndRanks (the direction flip, GH #5)', () => {
  // Rainfall in mm: 01001 is the driest commune, 01005 the wettest.
  const rows = [
    { commune_code: '01001', value: 500, source: 'meteo', source_date: '2026-01-01' },
    { commune_code: '01002', value: 700, source: 'meteo', source_date: '2026-01-01' },
    { commune_code: '01003', value: 900, source: 'meteo', source_date: '2026-01-01' },
    { commune_code: '01004', value: 1100, source: 'meteo', source_date: '2026-01-01' },
    { commune_code: '01005', value: 1500, source: 'meteo', source_date: '2026-01-01' },
  ];

  const at = (records: ReturnType<typeof deriveScoresAndRanks>, code: string) =>
    records.find((r) => r.commune_code === code)!;

  test('lower-is-better: the driest commune is the good one', () => {
    const derived = deriveScoresAndRanks('rainfall', rows, false);
    expect(at(derived, '01001').score).toBe(100);
    expect(at(derived, '01001').rank_national).toBe(1);
    expect(at(derived, '01005').score).toBe(0);
    expect(at(derived, '01005').rank_national).toBe(5);
  });

  test('higher-is-better: the same rows, re-derived, put the wettest commune first', () => {
    const derived = deriveScoresAndRanks('rainfall', rows, true);
    expect(at(derived, '01005').score).toBe(100);
    expect(at(derived, '01005').rank_national).toBe(1);
    expect(at(derived, '01001').score).toBe(0);
    expect(at(derived, '01001').rank_national).toBe(5);
  });

  test('the raw value and its provenance are carried through untouched', () => {
    // `value` is direction-agnostic, which is the only reason a flip is
    // recoverable at all; source/source_date belong to the ingest that wrote
    // the row and a recompute has no business rewriting them.
    const derived = deriveScoresAndRanks('rainfall', rows, true);
    for (const seeded of rows) {
      const record = at(derived, seeded.commune_code);
      expect(record.value).toBe(seeded.value);
      expect(record.source).toBe(seeded.source);
      expect(record.source_date).toBe(seeded.source_date);
      expect(record.criterion_id).toBe('rainfall');
    }
  });

  test('score and rank never disagree about which commune is best', () => {
    for (const higherIsBetter of [true, false]) {
      const derived = deriveScoresAndRanks('rainfall', rows, higherIsBetter);
      const best = derived.reduce((a, b) => (a.score >= b.score ? a : b));
      expect(best.rank_national).toBe(1);
    }
  });
});
