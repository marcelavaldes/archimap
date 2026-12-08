#!/usr/bin/env bun
/**
 * Run the criterion ingestion runners from a shell, against any ArchiMap database.
 *
 *   POSTGREST_URL=… POSTGREST_SERVICE_JWT=… bun run db/ingest.ts internetSpeed temperature
 *   POSTGREST_URL=… POSTGREST_SERVICE_JWT=… bun run db/ingest.ts --all
 *
 * Does what POST /api/admin/ingestion/[criterionId]/run does: the same runner,
 * then the criterion's last_updated stamp. Reach for this instead of the admin
 * panel when a runner downloads national files (DVF, ARCEP, SAFRAN) that would
 * strain the machine serving the app, or outlast an HTTP request.
 *
 * Runners run one after another, never in parallel, and a failure in one does
 * not stop the next. Exit status is non-zero if any failed.
 */

import { ingestionRunners } from '@/lib/admin/ingestion-runners';
import { createAdminClient } from '@/lib/admin/supabase';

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
    const result = await ingestionRunners[id]((message) => console.log(`  ${message}`));
    // A runner whose source silently returned nothing still "succeeds" with 0
    // rows. That is a failure for whoever reads this summary, and stamping
    // last_updated would present an empty criterion as freshly updated.
    if (result.inserted === 0) throw new Error('runner wrote 0 rows (its source returned no data)');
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
