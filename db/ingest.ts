#!/usr/bin/env bun
/**
 * Run the criterion ingestion runners from a shell, against any ArchiMap database.
 *
 *   POSTGREST_URL=… POSTGREST_SERVICE_JWT=… bun run db/ingest.ts internetSpeed temperature
 *   POSTGREST_URL=… POSTGREST_SERVICE_JWT=… bun run db/ingest.ts --all
 *
 * Runs the same runner as POST /api/admin/ingestion/[criterionId]/run, then
 * stamps the criterion's last_updated. Stricter than that route about when: a
 * run that wrote 0 rows or had any failed batch is reported as a failure and is
 * not stamped (db/ingest-verdict.ts), whereas the route stamps after any run
 * that did not throw. Reach for this instead of the admin
 * panel when a runner downloads national files (DVF, ARCEP, SAFRAN) that would
 * strain the machine serving the app, or outlast an HTTP request.
 *
 * Runners run one after another, never in parallel, and a failure in one does
 * not stop the next. Exit status is non-zero if any failed.
 */

import { ingestionRunners } from '@/lib/admin/ingestion-runners';
import { createAdminClient } from '@/lib/admin/supabase';
import { ingestFailure } from './ingest-verdict';
import { directionMismatch } from '@/lib/admin/directions';

const args = process.argv.slice(2);
const ids = args.includes('--all') ? Object.keys(ingestionRunners) : args;

if (ids.length === 0) {
  console.error(`usage: bun run db/ingest.ts <criterionId…> | --all\nknown: ${Object.keys(ingestionRunners).join(', ')}`);
  process.exit(2);
}
const unknown = ids.filter((id) => !ingestionRunners[id]);
if (unknown.length) {
  console.error(`no runner for: ${unknown.join(', ')}`);
  process.exit(2);
}

const db = createAdminClient();
const summary: { id: string; ok: boolean; detail: string; seconds: number }[] = [];

for (const id of ids) {
  const started = Date.now();
  console.log(`\n=== ${id} ===`);
  try {
    // The runner scores with the direction in the code; refuse when the stored
    // flag the map colours by says otherwise (issue #19).
    const { data: stored, error: readError } = await db
      .from('criteria')
      .select('higher_is_better')
      .eq('id', id)
      .single();
    if (readError || !stored) throw new Error(`reading criteria.${id}: ${readError?.message ?? 'not found'}`);
    const mismatch = directionMismatch(id, stored.higher_is_better);
    if (mismatch) throw new Error(mismatch);

    const result = await ingestionRunners[id]((message) => console.log(`  ${message}`));
    // A runner whose source returned nothing, or whose batches partly failed,
    // still "succeeds". Both are failures for whoever reads this summary.
    const failure = ingestFailure(result);
    if (failure) throw new Error(failure);
    const { error } = await db
      .from('criteria')
      .update({ last_updated: new Date().toISOString().split('T')[0] })
      .eq('id', id);
    if (error) throw new Error(`stamping last_updated: ${error.message}`);
    summary.push({
      id,
      ok: true,
      detail: `${result.inserted} inserted, ${result.errors} errors, ${result.communes} communes`,
      seconds: Math.round((Date.now() - started) / 1000),
    });
  } catch (err) {
    summary.push({
      id,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      seconds: Math.round((Date.now() - started) / 1000),
    });
  }
}

console.log('\n=== summary ===');
for (const s of summary) {
  console.log(`${s.ok ? 'ok  ' : 'FAIL'} ${s.id.padEnd(16)} ${String(s.seconds).padStart(5)}s  ${s.detail}`);
}
process.exit(summary.every((s) => s.ok) ? 0 : 1);
