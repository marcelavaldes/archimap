import { NextRequest, NextResponse } from 'next/server';
import { fail, listAreas, selectionProblem, withAreas } from '@/lib/admin/area-routes';
import { parseArea } from '@/lib/admin/areas';
import type { DbClient } from '@/lib/db/rest';

export const runtime = 'nodejs';

type Params = { params: Promise<{ id: string }> };

/** Hiding or deleting this area would leave the map with none to show. */
async function isLastShown(db: DbClient, id: string): Promise<boolean> {
  const shown = (await listAreas(db)).filter((a) => a.enabled && a.communes > 0);
  return shown.length === 1 && shown[0].id === id;
}
const LAST = 'C’est la dernière zone affichée : la carte serait vide';

/**
 * PUT /api/admin/areas/[id] — replace an area. Its id stays, whatever its new
 * name: links already sent carry it.
 */
export async function PUT(request: NextRequest, { params }: Params) {
  const { id } = await params;
  return withAreas(request, async (db) => {
    const input = parseArea(await request.json().catch(() => null));
    if ('error' in input) return fail(input.error, 400);
    const problem = await selectionProblem(db, input);
    if (problem) return fail(problem, 400);
    if (!input.enabled && (await isLastShown(db, id))) return fail(LAST, 409);

    const { data, error } = await db
      .from('map_areas')
      .update({ ...input, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .maybeSingle();
    if (error) return fail(error.message, 400);
    if (!data) return fail('Cette zone n’existe plus', 404);
    return NextResponse.json(data);
  });
}

/** DELETE /api/admin/areas/[id] — the area only: communes and their data stay */
export async function DELETE(request: NextRequest, { params }: Params) {
  const { id } = await params;
  return withAreas(request, async (db) => {
    if (await isLastShown(db, id)) return fail(LAST, 409);
    const { data, error } = await db.from('map_areas').delete().eq('id', id).select('id').maybeSingle();
    if (error) return fail(error.message, 500);
    if (!data) return fail('Cette zone n’existe plus', 404);
    return NextResponse.json({ ok: true });
  });
}
