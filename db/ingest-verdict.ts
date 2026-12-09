import type { IngestionResult } from '@/lib/admin/ingestion-runners';

/**
 * Why a runner's result must not count as a success, or null when it may.
 *
 * Kept apart from db/ingest.ts, which runs on import, so the rule can be tested.
 *
 * - 0 rows written: the source returned nothing, and stamping last_updated would
 *   present an empty criterion as freshly updated.
 * - any batch error: some communes kept their old values or have none, so the
 *   criterion is incomplete and must not be stamped as current either.
 */
export function ingestFailure(result: IngestionResult): string | null {
  if (result.inserted === 0) return 'runner wrote 0 rows (its source returned no data)';
  if (result.errors > 0) {
    return `partial write: ${result.inserted} inserted, ${result.errors} failed; last_updated not stamped`;
  }
  return null;
}
