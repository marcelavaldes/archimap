import { NextRequest, NextResponse } from 'next/server';
import { fail, selectionArgs, selectionProblem, withAreas } from '@/lib/admin/area-routes';
import { parseSelection } from '@/lib/admin/areas';

export const runtime = 'nodejs';

/**
 * POST /api/admin/areas/preview — the communes a selection holds, as GeoJSON,
 * before it is saved, and the names of what was picked by code. Changes nothing.
 */
export async function POST(request: NextRequest) {
  return withAreas(request, async (db) => {
    const selection = parseSelection(await request.json().catch(() => null));
    if ('error' in selection) return fail(selection.error, 400);
    const [problem, communes, departements] = await Promise.all([
      selectionProblem(db, selection),
      db.from('communes').select('code, nom').in('code', [...selection.added_communes, ...selection.excluded_communes]),
      db.from('departements').select('code, nom').in('code', selection.departements),
    ]);
    const named = [...(communes.data ?? []), ...(departements.data ?? [])] as { code: string; nom: string }[];
    const names = Object.fromEntries(named.map((n) => [n.code, n.nom]));
    if (problem) return NextResponse.json({ problem, communes: null, names });
    const { data, error } = await db.rpc('get_selection_geojson', selectionArgs(selection));
    if (error) throw new Error(error.message);
    return NextResponse.json({ problem: null, communes: data, names });
  });
}
