#!/usr/bin/env bun
/**
 * Load regions, départements and communes into a self-hosted ArchiMap database.
 *
 *   ( set -o pipefail; bun run db/load-geography.ts | psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 )
 *
 * pipefail matters: on a failed download this script writes nothing to stdout,
 * and psql given an empty input exits 0, so without it the pipeline reports
 * success over an empty database.
 *
 * Writes one SQL transaction to stdout; it never connects to a database itself,
 * so it needs no credential. Run it after db/migrate.sh.
 *
 * Sources, all French public open data:
 *   - Contours: Etalab "contours administratifs" 2026, simplified to 100 m —
 *     https://etalab-datasets.geo.data.gouv.fr/contours-administratifs/2026/geojson/
 *     The same official boundaries geo.api.gouv.fr serves, as three files, so a
 *     load is one download each instead of ~100 per-département API calls.
 *   - Legal populations: https://geo.api.gouv.fr/communes?fields=code,population
 *
 * Every commune in France, overseas included (~34,900): the ingestion runners
 * score each criterion against the whole national population and refuse to run
 * below EXPECTED_MIN_COMMUNES (src/lib/admin/scoring.ts). The map itself only
 * shows the configured demo scope.
 *
 * Idempotent: rows are upserted, so a re-run refreshes names, populations and
 * geometry. It deletes nothing, and it never touches criterion_values.
 */

const ETALAB = 'https://etalab-datasets.geo.data.gouv.fr/contours-administratifs/2026/geojson';
const POPULATIONS = 'https://geo.api.gouv.fr/communes?fields=code,population&format=json';

interface Feature {
  properties: Record<string, string | undefined>;
  geometry: unknown;
}

async function fetchGeoJson(name: string): Promise<Feature[]> {
  const res = await fetch(`${ETALAB}/${name}.geojson.gz`);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const text = new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await res.arrayBuffer())));
  const features = (JSON.parse(text) as { features: Feature[] }).features;
  console.error(`  ${name}: ${features.length} features`);
  return features;
}

/** Escape a value for COPY ... FROM STDIN in PostgreSQL's text format. */
function copyField(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '\\N';
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\t/g, '\\t')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
}

function required(f: Feature, key: string, kind: string): string {
  const v = f.properties[key];
  if (!v) throw new Error(`${kind} feature without "${key}": ${JSON.stringify(f.properties)}`);
  return v;
}

async function main() {
  console.error('Downloading sources…');
  const [regions, departements, communes, popRes] = await Promise.all([
    fetchGeoJson('regions-100m'),
    fetchGeoJson('departements-100m'),
    fetchGeoJson('communes-100m'),
    fetch(POPULATIONS),
  ]);
  if (!popRes.ok) throw new Error(`populations: HTTP ${popRes.status}`);
  const populations = new Map<string, number>();
  for (const row of (await popRes.json()) as { code?: string; population?: number }[]) {
    if (row.code && typeof row.population === 'number') populations.set(row.code, row.population);
  }
  console.error(`  populations: ${populations.size} communes`);

  const out: string[] = [];
  out.push('BEGIN;');
  out.push(`CREATE TEMP TABLE geo_staging (
  kind text NOT NULL, code text NOT NULL, nom text NOT NULL,
  dept text, region text, population integer, geojson text NOT NULL
) ON COMMIT DROP;`);
  out.push('COPY geo_staging (kind, code, nom, dept, region, population, geojson) FROM STDIN;');

  const row = (...fields: (string | number | null | undefined)[]) => out.push(fields.map(copyField).join('\t'));
  for (const f of regions) {
    row('region', required(f, 'code', 'region'), required(f, 'nom', 'region'), null, null, null, JSON.stringify(f.geometry));
  }
  for (const f of departements) {
    row('departement', required(f, 'code', 'departement'), required(f, 'nom', 'departement'),
      null, required(f, 'region', 'departement'), null, JSON.stringify(f.geometry));
  }
  let withoutPopulation = 0;
  for (const f of communes) {
    const code = required(f, 'code', 'commune');
    const population = populations.get(code);
    if (population === undefined) withoutPopulation++;
    row('commune', code, required(f, 'nom', 'commune'), required(f, 'departement', 'commune'),
      required(f, 'region', 'commune'), population ?? null, JSON.stringify(f.geometry));
  }
  out.push('\\.');
  console.error(`  communes without a legal population: ${withoutPopulation}`);

  // ST_Multi: the columns are MultiPolygon and most features are plain Polygons.
  // ST_MakeValid: simplification to 100 m can leave a self-intersection, which
  // would make ST_Centroid (the generated column) and the GiST index misbehave.
  const geom = `ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(s.geojson), 4326)), 3))`;
  out.push(`
INSERT INTO regions (code, nom, geometry)
SELECT s.code, s.nom, ${geom} FROM geo_staging s WHERE s.kind = 'region'
ON CONFLICT (code) DO UPDATE SET nom = EXCLUDED.nom, geometry = EXCLUDED.geometry;

INSERT INTO departements (code, nom, code_region, geometry)
SELECT s.code, s.nom, s.region, ${geom} FROM geo_staging s WHERE s.kind = 'departement'
ON CONFLICT (code) DO UPDATE SET nom = EXCLUDED.nom, code_region = EXCLUDED.code_region, geometry = EXCLUDED.geometry;

INSERT INTO communes (code, nom, code_departement, code_region, population, superficie, geometry)
SELECT s.code, s.nom, s.dept, s.region, s.population,
       round((ST_Area(${geom}::geography) / 1e6)::numeric, 2),
       ${geom}
FROM geo_staging s WHERE s.kind = 'commune'
ON CONFLICT (code) DO UPDATE SET
  nom = EXCLUDED.nom, code_departement = EXCLUDED.code_departement,
  code_region = EXCLUDED.code_region, population = EXCLUDED.population,
  superficie = EXCLUDED.superficie, geometry = EXCLUDED.geometry;

COMMIT;

ANALYZE regions; ANALYZE departements; ANALYZE communes;
SELECT 'loaded' AS status,
       (SELECT count(*) FROM regions) AS regions,
       (SELECT count(*) FROM departements) AS departements,
       (SELECT count(*) FROM communes) AS communes,
       (SELECT count(*) FROM communes WHERE population IS NULL) AS communes_without_population;
`);

  process.stdout.write(out.join('\n') + '\n');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
