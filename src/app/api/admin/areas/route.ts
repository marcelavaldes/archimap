import { NextRequest, NextResponse } from 'next/server';
import { fail, listAreas, selectionProblem, withAreas } from '@/lib/admin/area-routes';
import { areaId, parseArea } from '@/lib/admin/areas';

export const runtime = 'nodejs';

/** GET /api/admin/areas — every area, drafts included, in the order of the map */
export async function GET(request: NextRequest) {
  return withAreas(request, async (db) => NextResponse.json(await listAreas(db)));
}

/** POST /api/admin/areas — create one, last in the order */
export async function POST(request: NextRequest) {
  return withAreas(request, async (db) => {
    const input = parseArea(await request.json().catch(() => null));
    if ('error' in input) return fail(input.error, 400);
    const problem = await selectionProblem(db, input);
    if (problem) return fail(problem, 400);

    const areas = await listAreas(db);
    const { data, error } = await db
      .from('map_areas')
      .insert({
        ...input,
        id: areaId(input.label, areas.map((a) => a.id)),
        position: Math.max(0, ...areas.map((a) => a.position)) + 1,
      })
      .select()
      .single();
    if (error) return fail(error.message, 400);
    return NextResponse.json(data, { status: 201 });
  });
}

/** PATCH /api/admin/areas — { order: [id, …] }, every area once */
export async function PATCH(request: NextRequest) {
  return withAreas(request, async (db) => {
    const order = (await request.json().catch(() => null))?.order;
    const known = (await listAreas(db)).map((a) => a.id);
    if (!Array.isArray(order) || order.length !== known.length || !known.every((id) => order.includes(id))) {
      return fail('La liste des zones a changé entre-temps : rechargez la page', 409);
    }
    for (const [i, id] of order.entries()) {
      const { error } = await db.from('map_areas').update({ position: i + 1 }).eq('id', id);
      if (error) return fail(error.message, 500);
    }
    return NextResponse.json({ ok: true });
  });
}
