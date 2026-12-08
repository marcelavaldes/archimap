import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  DEMO_REGION,
  isFixtureMode,
  loadFixture,
  type FixtureCommunes,
  type FixtureScores,
} from '@/lib/fixture';

export const runtime = 'nodejs';

interface RouteParams {
  params: Promise<{ code: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  const { code } = await params;

  if (!code) {
    return NextResponse.json({ error: 'Commune code is required' }, { status: 400 });
  }

  if (isFixtureMode()) {
    return fixtureCommune(request, code);
  }

  try {
    const supabase = await createClient();

    // Fetch commune basic info
    const { data: commune, error: communeError } = await supabase
      .from('communes')
      .select('code, nom, population, code_departement')
      .eq('code', code)
      .single();

    if (communeError || !commune) {
      return NextResponse.json({ error: 'Commune not found' }, { status: 404 });
    }

    // Fetch department info
    const { data: dept } = await supabase
      .from('departements')
      .select('nom, code_region')
      .eq('code', commune.code_departement)
      .single();

    // Fetch region info
    const { data: region } = dept ? await supabase
      .from('regions')
      .select('nom')
      .eq('code', dept.code_region)
      .single() : { data: null };

    // Fetch all criterion values for this commune
    const { data: criterionValues, error: criteriaError } = await supabase
      .from('criterion_values')
      .select('criterion_id, value, score, rank_national, rank_departement')
      .eq('commune_code', code);

    if (criteriaError) {
      console.error('Error fetching criteria:', criteriaError);
    }

    // Transform criterion values into a map
    const criteria: Record<string, {
      value: number;
      score: number;
      rankNational?: number;
      rankDepartement?: number;
    }> = {};

    if (criterionValues) {
      for (const cv of criterionValues) {
        criteria[cv.criterion_id] = {
          value: cv.value,
          score: cv.score,
          rankNational: cv.rank_national ?? undefined,
          rankDepartement: cv.rank_departement ?? undefined,
        };
      }
    }

    return NextResponse.json({
      code: commune.code,
      nom: commune.nom,
      population: commune.population,
      departement: dept ? {
        code: commune.code_departement,
        nom: dept.nom,
      } : null,
      region: region ? {
        code: dept?.code_region,
        nom: region.nom,
      } : null,
      criteria,
    }, {
      headers: { 'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400' },
    });
  } catch (error) {
    console.error('Error in commune API:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * The fixture stand-in for the query block above.
 *
 * Without this the detail panel opened on a 500: it still showed the name and
 * population it already had from the GeoJSON feature, but the criteria radar —
 * the substance of the panel — was silently empty, which reads as a rendering
 * bug rather than a missing route.
 *
 * `rank` in scores.json is the national rank (the fixture builder scores each
 * commune against all 34,746), so it maps to rankNational. There is no
 * département-level rank in the fixture and none is invented here;
 * rankDepartement stays undefined and the panel omits it.
 */
async function fixtureCommune(request: Request, code: string) {
  const [communes, scores] = await Promise.all([
    loadFixture<FixtureCommunes>(request, 'communes.json'),
    loadFixture<FixtureScores>(request, 'scores.json'),
  ]);

  const commune = communes[code];
  if (!commune) {
    return NextResponse.json({ error: 'Commune not found' }, { status: 404 });
  }

  const criteria: Record<
    string,
    { value: number; score: number; rankNational?: number; rankDepartement?: number }
  > = {};
  for (const [criterionId, entry] of Object.entries(scores[code] ?? {})) {
    criteria[criterionId] = {
      value: entry.value,
      score: entry.score,
      rankNational: entry.rank,
    };
  }

  const departementNom = DEMO_REGION.departementNames[commune.dept];

  return NextResponse.json({
    code,
    nom: commune.nom,
    population: commune.population,
    departement: departementNom
      ? { code: commune.dept, nom: departementNom }
      : null,
    region: DEMO_REGION.region,
    criteria,
  }, {
    headers: { 'Cache-Control': 'no-store', 'X-Archimap-Fixture': '1' },
  });
}
