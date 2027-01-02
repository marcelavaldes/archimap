import { NextRequest, NextResponse } from 'next/server';
import { verifyAdmin } from '@/lib/admin/auth';
import { createAdminClient } from '@/lib/admin/supabase';
import type { DbClient } from '@/lib/db/rest';
import { isFixtureMode } from '@/lib/fixture';
import { FIXTURE_HEADER } from '@/lib/fixture/admin';
import { sizeProblem, type AreaRow, type AreaSelection } from '@/lib/admin/areas';

export const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

/**
 * What every route of /api/admin/areas starts and ends with: the session, the
 * offline sample data, which has no areas to edit, and an error that reaches the
 * screen as JSON.
 */
export async function withAreas(
  request: NextRequest,
  answer: (db: DbClient) => Promise<NextResponse>
): Promise<NextResponse> {
  const authError = await verifyAdmin(request);
  if (authError) return authError;
  if (isFixtureMode()) {
    return NextResponse.json(
      { error: 'Les zones se modifient avec une base de données. Les données d’exemple ne contiennent que la Loire.' },
      { status: 409, headers: FIXTURE_HEADER }
    );
  }
  try {
    return await answer(createAdminClient());
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'Internal error', 500);
  }
}

/** Every area, drafts included, with what it holds. */
export async function listAreas(db: DbClient): Promise<AreaRow[]> {
  const { data, error } = await db.rpc('get_map_areas', {});
  if (error) throw new Error(error.message);
  return data as AreaRow[];
}

/** Why this selection may not be saved, or null. Counted by the database, not by the page. */
export async function selectionProblem(db: DbClient, selection: AreaSelection): Promise<string | null> {
  const { count, error } = await db.rpc('select_communes', selectionArgs(selection), { count: 'exact', head: true });
  if (error) throw new Error(error.message);
  return sizeProblem(count ?? 0);
}

export const selectionArgs = (s: AreaSelection) => ({
  p_zones: s.zones,
  p_departements: s.departements,
  p_added: s.added_communes,
  p_excluded: s.excluded_communes,
});
