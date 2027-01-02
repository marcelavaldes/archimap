import { NextRequest, NextResponse } from 'next/server';
import { withAreas } from '@/lib/admin/area-routes';

export const runtime = 'nodejs';

/** GET /api/admin/areas/zones — the employment zones to pick from, as GeoJSON */
export async function GET(request: NextRequest) {
  return withAreas(request, async (db) => {
    const { data, error } = await db.rpc('get_employment_zones_geojson', {});
    if (error) throw new Error(error.message);
    return NextResponse.json(data);
  });
}
