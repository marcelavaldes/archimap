import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { DEMO_REGION, isFixtureMode, loadFixture, type FixtureCommunes } from '@/lib/fixture';
import type { MapArea } from '@/lib/map/region';
import type { AreaRow } from '@/lib/admin/areas';

export const runtime = 'nodejs';

/**
 * GET /api/areas?commune=<code> — the areas the map offers, in order.
 *
 * An area that holds no commune is left out: its button would only empty the
 * map. That is the case of an area made of employment zones until
 * db/load-zones.ts has run. Never cached: an edit in /admin/areas shows at once.
 */
export async function GET(request: NextRequest) {
  const commune = request.nextUrl.searchParams.get('commune');

  if (isFixtureMode()) {
    const communes = await loadFixture<FixtureCommunes>(request, 'communes.json');
    const area: MapArea = {
      id: 'loire',
      label: 'Loire',
      communes: Object.keys(communes).length,
      bounds: DEMO_REGION.bounds,
      version: 'fixture',
      holdsCommune: commune !== null && commune in communes,
    };
    return NextResponse.json([area], { headers: { 'Cache-Control': 'no-store', 'X-Archimap-Fixture': '1' } });
  }

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('get_map_areas', { p_commune: commune });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const areas: MapArea[] = (data as AreaRow[]).flatMap((a) =>
      a.enabled && a.bounds
        ? [{
            id: a.id,
            label: a.label,
            communes: a.communes,
            bounds: a.bounds,
            version: String(Date.parse(a.updated_at)),
            holdsCommune: a.holds_commune,
          }]
        : []
    );
    return NextResponse.json(areas, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Internal error' }, { status: 500 });
  }
}
