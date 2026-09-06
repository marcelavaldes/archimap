import { createAdminClient } from './supabase';
import { fetchAllRows } from './pagination';

/** The 2nd/98th percentile clip a criterion's scores are normalized against. */
export interface PercentileBounds {
  p2: number;
  p98: number;
}

/**
 * Compute the 2nd/98th percentile clip for a reference population, or null for
 * an empty one.
 *
 * Split out of normalizeToScore because the sort is the expensive half and it
 * does not depend on the value being scored. Scoring N rows against an N-row
 * population by calling normalizeToScore per row re-sorts the population N
 * times — O(N^2 log N). Measured on the real function, that is 2.3s at 3,000
 * rows, 31s at 10,000, and roughly eight minutes at the ~35,000 communes of a
 * fully-ingested criterion, which is what put a full-population ingest, and a
 * recompute after a direction flip, out of reach. Hoisting the bounds makes it
 * one sort.
 */
export function percentileBounds(allValues: number[]): PercentileBounds | null {
  if (allValues.length === 0) return null;

  const sorted = [...allValues].sort((a, b) => a - b);
  const p2Index = Math.floor(sorted.length * 0.02);
  const p98Index = Math.floor(sorted.length * 0.98);

  return { p2: sorted[p2Index], p98: sorted[p98Index] };
}

/**
 * Map a raw value onto a 0-100 score against precomputed bounds.
 *
 * This is the single implementation of the percentile-clipped min-max —
 * normalizeToScore below is a thin wrapper over it, so the batch path and the
 * per-value path can never drift apart. The `higherIsBetter` inversion lives
 * here: the stored score always means "100 is good", whatever the criterion's
 * raw direction (see the invariant documented in src/lib/map/colors.ts).
 */
export function scoreFromBounds(
  value: number,
  bounds: PercentileBounds | null,
  higherIsBetter: boolean
): number {
  if (!bounds) return 50;

  const { p2, p98 } = bounds;
  if (p98 === p2) return 50;

  let score = ((value - p2) / (p98 - p2)) * 100;
  score = Math.max(0, Math.min(100, score));

  return higherIsBetter ? Math.round(score) : Math.round(100 - score);
}

/**
 * Normalize a value to a score using percentile-clipped min-max (2nd-98th
 * percentile). Ported from scripts/ingest/lib/utils.ts for use in API routes.
 *
 * Convenience wrapper for one-off scoring. To score many values against the
 * same population, call percentileBounds once and scoreFromBounds per value —
 * see deriveScoresAndRanks.
 */
export function normalizeToScore(
  value: number,
  allValues: number[],
  higherIsBetter: boolean
): number {
  return scoreFromBounds(value, percentileBounds(allValues), higherIsBetter);
}

/**
 * Calculate national ranks for values.
 *
 * Uses competition ranking (1, 2, 2, 4): communes tied on the raw value
 * share the same rank, and the next distinct value skips ahead accordingly.
 * Assigning tied communes different ranks (the previous `index + 1`
 * behaviour) presented false precision — this is a relocation tool, and two
 * communes with an identical value should not appear as 4th and 5th.
 */
export function calculateRanks(
  values: Map<string, number>,
  higherIsBetter: boolean
): Map<string, number> {
  const entries = Array.from(values.entries());

  entries.sort((a, b) => {
    return higherIsBetter ? b[1] - a[1] : a[1] - b[1];
  });

  const ranks = new Map<string, number>();
  let previousValue: number | null = null;
  let previousRank = 0;
  entries.forEach(([code, value], index) => {
    const rank = value === previousValue ? previousRank : index + 1;
    ranks.set(code, rank);
    previousValue = value;
    previousRank = rank;
  });

  return ranks;
}

/**
 * Metropolitan France + DOM has ~34,900 communes as of 2026; INSEE mergers
 * shift that by a few dozen every January, so this is a floor, not an exact
 * figure. PostgREST caps an unbounded select at 1,000 rows by default — if
 * pagination ever regresses, the fetched count will fall far short of this
 * floor and ingestion must abort rather than silently score against a
 * fraction of the country.
 */
export const EXPECTED_MIN_COMMUNES = 30000;

/**
 * Guard against ingesting against a truncated commune reference set. Shared
 * by both getCommuneCodes() implementations (src/lib/admin/ingestion-runners.ts
 * and scripts/ingest/lib/utils.ts) so the pagination regression this guards
 * against only needs to be tested once.
 */
export function assertSufficientCommuneCount(
  count: number,
  min: number = EXPECTED_MIN_COMMUNES
): void {
  if (count < min) {
    throw new Error(
      `Commune count too low: fetched ${count}, expected at least ${min}. ` +
        `Refusing to ingest against a truncated reference population — check pagination and the communes table.`
    );
  }
}

export interface CriterionRecord {
  commune_code: string;
  criterion_id: string;
  value: number;
  score: number;
  rank_national: number;
  /**
   * Nullable because both columns are nullable in the schema and a recompute
   * carries each row's existing provenance back through the upsert unchanged
   * — writing a placeholder there would rewrite history that the recompute has
   * no business touching. Ingestion callers always pass a real string.
   */
  source: string | null;
  source_date: string | null;
}

/**
 * Batch upsert criterion values into database.
 */
export async function upsertCriterionValues(
  records: CriterionRecord[],
  batchSize: number = 500
): Promise<{ inserted: number; errors: number; sampleErrors: string[] }> {
  const supabase = createAdminClient();
  let inserted = 0;
  let errors = 0;
  const sampleErrors: string[] = [];

  for (let i = 0; i < records.length; i += batchSize) {
    const batch = records.slice(i, i + batchSize);

    const { error } = await supabase.from('criterion_values').upsert(
      batch.map((r) => ({
        commune_code: r.commune_code,
        criterion_id: r.criterion_id,
        value: r.value,
        score: r.score,
        rank_national: r.rank_national,
        source: r.source,
        source_date: r.source_date,
      })),
      { onConflict: 'commune_code,criterion_id' }
    );

    if (error) {
      errors += batch.length;
      if (sampleErrors.length < 5) {
        sampleErrors.push(`Batch ${Math.floor(i / batchSize) + 1}: ${error.message}`);
      }
    } else {
      inserted += batch.length;
    }
  }

  return { inserted, errors, sampleErrors };
}

/** A stored criterion_values row as the recompute reads it back. */
export interface StoredCriterionValue {
  commune_code: string;
  value: number;
  source: string | null;
  source_date: string | null;
}

/**
 * Re-derive `score` and `rank_national` for a whole criterion from the raw
 * `value` column and a direction.
 *
 * Both columns are pure functions of (value, population, higher_is_better), so
 * this is the only thing needed to repair them after the criterion's direction
 * changes — `value` itself is direction-agnostic and is carried through
 * untouched, as are `source` and `source_date`.
 *
 * Pure: no database access, so the direction invariant can be tested directly.
 */
export function deriveScoresAndRanks(
  criterionId: string,
  rows: StoredCriterionValue[],
  higherIsBetter: boolean
): CriterionRecord[] {
  // One sort for the whole population instead of one per row — see
  // percentileBounds. calculateRanks likewise sorts once for all rows.
  const bounds = percentileBounds(rows.map((r) => r.value));
  const ranks = calculateRanks(
    new Map(rows.map((r) => [r.commune_code, r.value])),
    higherIsBetter
  );

  return rows.map((r) => ({
    commune_code: r.commune_code,
    criterion_id: criterionId,
    value: r.value,
    score: scoreFromBounds(r.value, bounds, higherIsBetter),
    rank_national: ranks.get(r.commune_code) ?? 0,
    source: r.source,
    source_date: r.source_date,
  }));
}

export interface RecomputeResult {
  /** Rows found for the criterion. 0 means there was nothing to recompute. */
  rows: number;
  /** Rows written back successfully. */
  updated: number;
  /** Rows in batches that failed to write. */
  errors: number;
  sampleErrors: string[];
}

/**
 * Recompute every stored `score` and `rank_national` for one criterion under a
 * given direction, and write them back.
 *
 * Called when an admin flips `higher_is_better`: the stored numbers stay
 * numerically identical but their meaning inverts, so without this the map
 * renders the best commune as the worst with no error anywhere (see the
 * three-way invariant in src/lib/map/colors.ts).
 *
 * Idempotent — the derivation is a pure function of the untouched `value`
 * column and the target direction, and the write is an upsert, so a run that
 * fails halfway is completed rather than corrupted by re-running it.
 *
 * A criterion with no ingested values costs one paged read and no writes.
 */
export async function recomputeCriterionValues(
  criterionId: string,
  higherIsBetter: boolean
): Promise<RecomputeResult> {
  const supabase = createAdminClient();

  // .order('commune_code') is load-bearing for the same reason it is in
  // getCommuneCodes(): offset pagination over an unordered query has no stable
  // row order, so a row can come back twice while another is never read — and
  // a row never read keeps its old, now-inverted score.
  const rows = await fetchAllRows<StoredCriterionValue>((from, to) =>
    supabase
      .from('criterion_values')
      .select('commune_code, value, source, source_date')
      .eq('criterion_id', criterionId)
      .order('commune_code')
      .range(from, to)
  );

  if (rows.length === 0) {
    return { rows: 0, updated: 0, errors: 0, sampleErrors: [] };
  }

  const records = deriveScoresAndRanks(criterionId, rows, higherIsBetter);
  const result = await upsertCriterionValues(records);

  return {
    rows: rows.length,
    updated: result.inserted,
    errors: result.errors,
    sampleErrors: result.sampleErrors,
  };
}
