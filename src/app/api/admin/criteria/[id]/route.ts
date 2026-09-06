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
import { recomputeCriterionValues, type RecomputeResult } from '@/lib/admin/scoring';

export const runtime = 'nodejs';
// A direction flip on a fully-ingested criterion rewrites ~35,000 rows. See
// the PUT handler below for why that fits, and what was changed to make it.
export const maxDuration = 300;

/**
 * Columns a PUT may write. Anything else in the body is dropped, so a client
 * that round-trips a GET (which adds `coverage`) cannot smuggle it into an
 * UPDATE.
 */
const ALLOWED_FIELDS = [
  'name', 'name_en', 'category', 'description', 'unit', 'source',
  'last_updated', 'higher_is_better', 'color_scale_low', 'color_scale_mid',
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
 *
 * Flipping `higher_is_better` changes how every already-stored `score` and
 * `rank_national` for this criterion must be read, while leaving the numbers
 * themselves untouched — so accepting the flip and writing nothing else leaves
 * the map rendering the driest commune as the wettest, with no error anywhere
 * (the three-way invariant documented in src/lib/map/colors.ts). The handler
 * therefore re-derives both columns from the untouched, direction-agnostic
 * `value` column via recomputeCriterionValues(), which is the shared
 * normalizeToScore / calculateRanks maths in src/lib/admin/scoring.ts applied
 * in bulk — this route does not carry a second implementation of it. GH #5.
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

    // Reject a non-boolean rather than coercing: the string "false" is truthy,
    // and a truthy direction fed to the recompute below would invert every
    // score in the criterion while looking like a correct save.
    if (body.higher_is_better !== undefined && typeof body.higher_is_better !== 'boolean') {
      return NextResponse.json(
        { error: 'higher_is_better must be a boolean' },
        { status: 400 }
      );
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
      patchCriterion(id, updateData as Partial<FixtureAdminCriterion>);
      return NextResponse.json(fixtureWriteResult({ ...current, ...updateData }), {
        headers: FIXTURE_HEADER,
      });
    }

    const supabase = createAdminClient();

    // Read the stored direction before writing. The admin form resubmits every
    // field on every save, so `higher_is_better` being present in the body says
    // nothing about whether it changed — only a comparison against the stored
    // row does.
    const { data: existing, error: readError } = await supabase
      .from('criteria')
      .select('id, higher_is_better')
      .eq('id', id)
      .single();

    if (readError || !existing) {
      return NextResponse.json({ error: 'Criterion not found' }, { status: 404 });
    }

    const nextDirection = updateData.higher_is_better as boolean | undefined;
    const directionFlipped =
      nextDirection !== undefined && nextDirection !== existing.higher_is_better;

    // Recompute BEFORE flipping the flag, deliberately. The expensive,
    // many-round-trip step runs while the criterion still declares the old
    // direction, so if it fails the flag never moves and re-submitting the same
    // save re-detects the flip and retries — the derivation is pure and the
    // write is an upsert, so a partial run is completed, not corrupted, by the
    // retry. Writing the flag first would be a one-way trap: the next save
    // would see no flip and there would be no way to trigger the recompute
    // through the admin UI at all.
    let recompute: RecomputeResult | null = null;
    if (directionFlipped) {
      recompute = await recomputeCriterionValues(id, nextDirection as boolean);

      if (recompute.errors > 0) {
        return NextResponse.json(
          {
            error:
              `Direction change aborted: ${recompute.errors} of ${recompute.rows} stored values ` +
              `for "${id}" could not be recomputed, so higher_is_better was left unchanged. ` +
              `Some rows may already carry the new derivation — retry the save to finish it.`,
            recompute,
          },
          { status: 500 }
        );
      }
    }

    const { data, error } = await supabase
      .from('criteria')
      .update(updateData)
      .eq('id', id)
      .select()
      .single();

    if (error) {
      const suffix = directionFlipped
        ? ` Stored values for "${id}" were already recomputed for higher_is_better=${nextDirection}` +
          ` but the criterion still declares ${existing.higher_is_better} — retry the save.`
        : '';
      return NextResponse.json({ error: error.message + suffix }, { status: 400 });
    }

    if (!data) {
      return NextResponse.json({ error: 'Criterion not found' }, { status: 404 });
    }

    return NextResponse.json({ ...data, recompute });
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
