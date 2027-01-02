import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { DEMO_REGION, isFixtureMode, loadFixture, type FixtureScores } from '@/lib/fixture';

export const runtime = 'nodejs';

type AdminLevel = 'regions' | 'departements' | 'communes';

const VALID_LEVELS: AdminLevel[] = ['regions', 'departements', 'communes'];

// GeoJSON types for type safety
interface GeoJSONFeature {
  type: 'Feature';
  id: string;
  properties: Record<string, unknown>;
  geometry: unknown;
}

interface GeoJSONFeatureCollection {
  type: 'FeatureCollection';
  features: GeoJSONFeature[];
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ level: string }> }
) {
  const { level } = await params;

  if (!VALID_LEVELS.includes(level as AdminLevel)) {
    return NextResponse.json(
      { error: `Invalid level. Must be one of: ${VALID_LEVELS.join(', ')}` },
      { status: 400 }
    );
  }

  const searchParams = request.nextUrl.searchParams;
  const areaId = searchParams.get('area'); // an id of map_areas, communes only
  // The offline sample data is one area: one département.
  const parentCode = searchParams.get('parent') ?? (isFixtureMode() && areaId ? DEMO_REGION.departements[0] : null);
  const criterionId = searchParams.get('criterion');
  const bbox = searchParams.get('bbox'); // "minLng,minLat,maxLng,maxLat"

  // Fixture mode short-circuit — see src/lib/fixture/index.ts. No-op unless
  // ARCHIMAP_FIXTURE=1, so the Supabase path below is unchanged in production.
  if (isFixtureMode()) {
    return serveFixture(request, level as AdminLevel, parentCode, criterionId);
  }

  try {
    const supabase = await createClient();

    let data: GeoJSONFeatureCollection | null = null;

    // For communes with bbox, use optimized viewport function
    if (level === 'communes' && bbox) {
      const [minLng, minLat, maxLng, maxLat] = bbox.split(',').map(Number);

      if ([minLng, minLat, maxLng, maxLat].some(isNaN)) {
        return NextResponse.json(
          { error: 'Invalid bbox format. Expected: minLng,minLat,maxLng,maxLat' },
          { status: 400 }
        );
      }

      const { data: viewportData, error } = await supabase.rpc('get_communes_in_viewport', {
        min_lng: minLng,
        min_lat: minLat,
        max_lng: maxLng,
        max_lat: maxLat,
        p_criterion: criterionId,
      });

      if (error) {
        console.error('Viewport query error:', error);
        return NextResponse.json(
          { error: 'Failed to fetch communes in viewport' },
          { status: 500 }
        );
      }

      // Transform viewport result to GeoJSON FeatureCollection
      data = {
        type: 'FeatureCollection',
        features: (viewportData || []).map((row: {
          code: string;
          nom: string;
          geometry: unknown;
          criterion_value: number | null;
          criterion_score: number | null;
        }) => ({
          type: 'Feature' as const,
          id: row.code,
          properties: {
            code: row.code,
            nom: row.nom,
            level: 'commune',
            ...(criterionId && {
              criterionValue: row.criterion_value,
              criterionScore: row.criterion_score,
            }),
          },
          geometry: row.geometry,
        })),
      };
    }
    // For communes without bbox, require parent code to prevent timeout
    else if (level === 'communes' && !parentCode && !areaId) {
      return NextResponse.json(
        { error: 'Communes level requires "area", "parent" (departement code) or "bbox" to prevent timeout' },
        { status: 400 }
      );
    }
    // Standard path: one area, or everything under a parent
    else {
      const { data: rpcData, error } = level === 'communes' && areaId
        ? await supabase.rpc('get_area_geojson', { p_area: areaId })
        : await supabase.rpc('get_geojson_by_level', {
            p_level: level.replace(/s$/, ''), // regions -> region
            p_parent_code: parentCode,
          });

      if (error) {
        console.error('Database error:', error);
        return NextResponse.json(
          { error: 'Failed to fetch geographic data' },
          { status: 500 }
        );
      }

      if (areaId && !rpcData) {
        return NextResponse.json({ error: 'Unknown area' }, { status: 404 });
      }
      data = rpcData;

      // If criterion is specified, enrich with criterion values
      if (criterionId && data?.features) {
        const codes = data.features.map((f) => f.id);

        // Chunk large arrays to avoid query limits
        const CHUNK_SIZE = 500;
        const criterionMap = new Map<string, { value: number; score: number; rank_national: number }>();

        for (let i = 0; i < codes.length; i += CHUNK_SIZE) {
          const chunk = codes.slice(i, i + CHUNK_SIZE);
          const { data: criterionData, error: criterionError } = await supabase
            .from('criterion_values')
            .select('commune_code, value, score, rank_national')
            .eq('criterion_id', criterionId)
            .in('commune_code', chunk);

          // A half-scored map would pass for missing data.
          if (criterionError) throw new Error(criterionError.message);
          if (criterionData) {
            criterionData.forEach((c) => criterionMap.set(c.commune_code, c));
          }
        }

        let enrichedCount = 0;
        data.features = data.features.map((feature) => {
          const match = criterionMap.get(feature.id);
          if (match) enrichedCount++;
          return {
            ...feature,
            properties: {
              ...feature.properties,
              criterionValue: match?.value,
              criterionScore: match?.score,
              criterionRank: match?.rank_national,
            },
          };
        });

        // Log enrichment stats server-side
        console.log(`[DEBUG] Enrichment: ${enrichedCount}/${data.features.length} features matched for criterion=${criterionId}, level=${level}, parent=${parentCode}`);
        if (enrichedCount === 0 && data.features.length > 0) {
          const sampleFeatureId = data.features[0]?.id;
          const sampleMapKeys = Array.from(criterionMap.keys()).slice(0, 5);
          console.warn(`[DEBUG] Zero enrichment! Sample feature.id="${sampleFeatureId}", sample criterionMap keys=${JSON.stringify(sampleMapKeys)}`);
        }
      }
    }

    // Set cache headers + debug headers
    const headers = new Headers();
    headers.set('Content-Type', 'application/json');
    headers.set('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');

    // Debug headers for client-side observability
    if (data?.features) {
      headers.set('X-Debug-Feature-Count', String(data.features.length));
      headers.set('X-Debug-Level', level);
      if (criterionId) {
        headers.set('X-Debug-Criterion', criterionId);
        const enriched = data.features.filter(
          (f) => f.properties.criterionScore != null
        ).length;
        headers.set('X-Debug-Enriched-Count', String(enriched));
      }
    }

    return new NextResponse(JSON.stringify(data), { headers });
  } catch (error) {
    console.error('API error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

/**
 * Serve `level` from public/fixtures/, mirroring the real route's response
 * shape — same feature ids, same criterionValue/criterionScore/criterionRank
 * property names, same X-Debug-* headers — so the client cannot tell the
 * difference and no client code branches on fixture mode.
 */
async function serveFixture(
  request: NextRequest,
  level: AdminLevel,
  parentCode: string | null,
  criterionId: string | null
): Promise<NextResponse> {
  if (level === 'communes' && !parentCode) {
    return NextResponse.json(
      { error: 'Communes level requires either "parent" (departement code) or "bbox" parameter to prevent timeout' },
      { status: 400 }
    );
  }

  const file =
    level === 'communes' ? `geo/communes-${parentCode}.geojson` : `geo/${level}.geojson`;

  let data: GeoJSONFeatureCollection;
  try {
    data = await loadFixture<GeoJSONFeatureCollection>(request, file);
  } catch {
    // A département outside the fixture's 10 is an empty collection, not an
    // error: the map walks a fixed list and one gap should not fail the load.
    data = { type: 'FeatureCollection', features: [] };
  }

  let enrichedCount = 0;
  if (criterionId && data.features.length > 0) {
    const scores = await loadFixture<FixtureScores>(request, 'scores.json');
    data.features = data.features.map((feature) => {
      const entry = scores[feature.id]?.[criterionId];
      if (entry) enrichedCount++;
      return {
        ...feature,
        properties: {
          ...feature.properties,
          criterionValue: entry?.value,
          criterionScore: entry?.score,
          criterionRank: entry?.rank,
        },
      };
    });
  }

  const headers = new Headers();
  headers.set('Content-Type', 'application/json');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Archimap-Fixture', '1');
  headers.set('X-Debug-Feature-Count', String(data.features.length));
  headers.set('X-Debug-Level', level);
  if (criterionId) {
    headers.set('X-Debug-Criterion', criterionId);
    headers.set('X-Debug-Enriched-Count', String(enrichedCount));
  }

  return new NextResponse(JSON.stringify(data), { headers });
}
