import { NextRequest, NextResponse } from 'next/server';
import { verifyAdmin } from '@/lib/admin/auth';
import { createAdminClient } from '@/lib/admin/supabase';
import { isFixtureMode, type FixtureAdminCriterion } from '@/lib/fixture';
import {
  FIXTURE_HEADER,
  deleteCriterion,
  fixtureCoverage,
  fixtureCriterion,
  fixtureWriteResult,
  patchCriterion,
} from '@/lib/fixture/admin';

export const runtime = 'nodejs';

/**
 * `higher_is_better` is deliberately absent: a criterion's direction is fixed
 * once it exists (src/lib/admin/directions.ts). The form resubmits it on every
 * save, so an unchanged value is accepted and ignored; a changed one is refused
 * by directionChangeRefused below.
 *
 * Columns a PUT may write. Anything else in the body is dropped, so a client
 * that round-trips a GET (which adds `coverage`) cannot smuggle it into an
 * UPDATE.
 */
const ALLOWED_FIELDS = [
  'name', 'name_en', 'category', 'description', 'unit', 'source',
  'last_updated', 'color_scale_low', 'color_scale_mid',
  'color_scale_high', 'enabled', 'display_order', 'ingestion_type', 'api_config',
] as const;

/**
 * GET /api/admin/criteria/[id] — Get criterion detail
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await verifyAdmin(request);
  if (authError) return authError;

  const { id } = await params;

  try {
    // Fixture mode short-circuit — see src/lib/fixture/admin.ts. No-op unless
    // ARCHIMAP_FIXTURE=1, so the Supabase path below is unchanged in
    // production. Inside the try so an unbuilt fixture reports the message that
    // tells you to run `bun run fixture:build`.
    if (isFixtureMode()) {
      const criterion = await fixtureCriterion(request, id);
      if (!criterion) {
        return NextResponse.json(
          { error: 'Criterion not found' },
          { status: 404, headers: FIXTURE_HEADER }
        );
      }
      const coverage = (await fixtureCoverage(request)).find((c) => c.criterion_id === id);
      return NextResponse.json(
        { ...criterion, coverage: coverage ?? null },
        { headers: FIXTURE_HEADER }
      );
    }

    const supabase = createAdminClient();

    const { data, error } = await supabase
      .from('criteria')
      .select('*')
      .eq('id', id)
      .single();

    if (error || !data) {
      return NextResponse.json({ error: 'Criterion not found' }, { status: 404 });
    }

    // Get coverage info
    const { data: coverage } = await supabase
      .from('criterion_coverage')
      .select('*')
      .eq('criterion_id', id)
      .single();

    return NextResponse.json({ ...data, coverage: coverage ?? null });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal error' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/admin/criteria/[id] — Update criterion
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await verifyAdmin(request);
  if (authError) return authError;

  const { id } = await params;

  try {
    const body = await request.json();

    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: 'Body must be a JSON object' }, { status: 400 });
    }
    if (body.higher_is_better !== undefined && typeof body.higher_is_better !== 'boolean') {
      return NextResponse.json({ error: 'higher_is_better must be a boolean' }, { status: 400 });
    }

    const updateData: Record<string, unknown> = {};
    for (const field of ALLOWED_FIELDS) {
      if (body[field] !== undefined) {
        updateData[field] = body[field];
      }
    }

    // Fixture mode: apply to the in-memory overlay and label the response as
    // unpersisted, so the edit screen can navigate away truthfully.
    if (isFixtureMode()) {
      const current = await fixtureCriterion(request, id);
      if (!current) {
        return NextResponse.json(
          { error: 'Criterion not found' },
          { status: 404, headers: FIXTURE_HEADER }
        );
      }
      const refused = directionChangeRefused(id, body.higher_is_better, current.higher_is_better);
      if (refused) return NextResponse.json({ error: refused }, { status: 409, headers: FIXTURE_HEADER });
      patchCriterion(id, updateData as Partial<FixtureAdminCriterion>);
      return NextResponse.json(fixtureWriteResult({ ...current, ...updateData }), {
        headers: FIXTURE_HEADER,
      });
    }

    const supabase = createAdminClient();

    if (body.higher_is_better !== undefined) {
      const { data: stored, error: readError } = await supabase
        .from('criteria')
        .select('higher_is_better')
        .eq('id', id)
        .single();
      if (readError?.code === 'PGRST116' || (!readError && !stored)) {
        return NextResponse.json({ error: 'Criterion not found' }, { status: 404 });
      }
      if (readError || !stored) {
        return NextResponse.json(
          { error: `Reading the stored direction failed: ${readError?.message ?? 'no data'}` },
          { status: 500 }
        );
      }
      const refused = directionChangeRefused(id, body.higher_is_better, stored.higher_is_better);
      if (refused) return NextResponse.json({ error: refused }, { status: 409 });
    }

    const { data, error } = await supabase
      .from('criteria')
      .update(updateData)
      .eq('id', id)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    if (!data) {
      return NextResponse.json({ error: 'Criterion not found' }, { status: 404 });
    }

    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal error' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/admin/criteria/[id] — Delete criterion (cascades to criterion_values)
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await verifyAdmin(request);
  if (authError) return authError;

  const { id } = await params;

  try {
    if (isFixtureMode()) {
      const current = await fixtureCriterion(request, id);
      if (!current) {
        return NextResponse.json(
          { error: 'Criterion not found' },
          { status: 404, headers: FIXTURE_HEADER }
        );
      }
      deleteCriterion(id);
      return NextResponse.json(fixtureWriteResult({ ok: true }), { headers: FIXTURE_HEADER });
    }

    const supabase = createAdminClient();

    const { error } = await supabase
      .from('criteria')
      .delete()
      .eq('id', id);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal error' },
      { status: 500 }
    );
  }
}

/**
 * Why a PUT's `higher_is_better` must be refused, or null when it may pass.
 *
 * Flipping the flag alone would invert the meaning of every stored score and
 * rank without changing them, and the next ingest would score with the
 * direction in the code anyway (issues #5 and #19). So a direction is fixed
 * once the criterion exists; the editor shows it read-only.
 */
function directionChangeRefused(id: string, requested: unknown, stored: boolean): string | null {
  if (requested === undefined || requested === stored) return null;
  return (
    `The direction of "${id}" cannot be changed here: its scores and ranks were computed for ` +
    `higher_is_better = ${stored}. To change it, edit src/lib/admin/directions.ts, add a ` +
    `migration that updates the flag, and re-ingest the criterion.`
  );
}
