/**
 * db/ingest.ts must not report a partial or empty run as a success.
 *
 * Found by /reviewPR on PR #10 (codex gpt-6.1-terra, both passes): a run where
 * one upsert batch failed and another succeeded printed `ok`, exited 0 and
 * stamped last_updated, presenting an incomplete criterion as current.
 */
import { describe, expect, test } from 'bun:test';
import { ingestFailure } from '../db/ingest-verdict';

describe('ingestFailure', () => {
  test('a complete run succeeds', () => {
    expect(ingestFailure({ inserted: 34_870, errors: 0, communes: 34_870 })).toBeNull();
  });

  test('a run that wrote nothing fails', () => {
    expect(ingestFailure({ inserted: 0, errors: 0, communes: 0 })).toContain('0 rows');
  });

  test('a run with failed batches fails, even when other batches wrote rows', () => {
    expect(ingestFailure({ inserted: 30_000, errors: 4_870, communes: 34_870 })).toContain('partial write');
  });
});
