#!/usr/bin/env bun
/**
 * Load INSEE's employment zones (zones d'emploi 2020) into an ArchiMap database:
 * which commune is in which zone, the outline of each zone, and which zones touch.
 *
 *   ( set -o pipefail; bun run db/load-zones.ts | psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 )
 *
 * Like db/load-geography.ts, it writes one SQL transaction to stdout and never
 * connects to a database itself; pipefail matters for the same reason. Run it
 * after db/load-geography.ts: the outlines are drawn from the communes already there.
 *
 * Sources, both public open data:
 *   - https://www.insee.fr/fr/information/4652957, composition on 1 January 2026
 *   - Etalab's 2026 contours, as in db/load-geography.ts, to find the neighbours
 *
 * Idempotent: a re-run replaces the zones. It never touches map_areas.
 */
import JSZip from 'jszip';

const ZONES = 'https://www.insee.fr/fr/statistiques/fichier/4652957/ZE2020_au_01-01-2026.zip';
const COMMUNES =
  'https://etalab-datasets.geo.data.gouv.fr/contours-administratifs/2026/geojson/communes-100m.geojson.gz';
/** There are 306 zones and about 34,900 communes: far fewer means a broken file. */
const MIN_ZONES = 290;
const MIN_COMMUNES = 30_000;

interface CommuneFeature {
  properties: { code: string };
  geometry: { type: string; coordinates: unknown };
}

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

const unescapeXml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** The rows of every sheet of a workbook, as text. Just what INSEE's files use. */
export async function readSheets(xlsx: Uint8Array): Promise<string[][][]> {
  const zip = await JSZip.loadAsync(xlsx);
  const strings = [...((await zip.file('xl/sharedStrings.xml')?.async('string')) ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map(([, si]) => unescapeXml([...si.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map(([, t]) => t).join('')));
  const sheets: string[][][] = [];
  for (const file of zip.file(/^xl\/worksheets\/sheet\d+\.xml$/)) {
    const xml = await file.async('string');
    sheets.push([...xml.matchAll(/<row[ >][\s\S]*?<\/row>/g)].map(([row]) =>
      [...row.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map(([, attributes, body = '']) => {
        const value = /<v>([^<]*)<\/v>/.exec(body)?.[1] ?? /<t[^>]*>([^<]*)<\/t>/.exec(body)?.[1] ?? '';
        return /t="s"/.test(attributes) ? strings[Number(value)] ?? '' : unescapeXml(value);
      })
    ));
  }
  return sheets;
}

/** commune -> zone, and zone -> name, from the sheet whose header starts with CODGEO. */
export function readComposition(sheets: string[][][]) {
  for (const rows of sheets) {
    const at = rows.findIndex((r) => r[0] === 'CODGEO');
    if (at < 0) continue;
    const zone = rows[at].indexOf('ZE2020');
    const name = rows[at].indexOf('LIBZE2020');
    if (zone < 0 || name < 0) throw new Error(`Unexpected columns: ${rows[at].join(', ')}`);
    const zoneOf = new Map<string, string>();
    const names = new Map<string, string>();
    for (const row of rows.slice(at + 1)) {
      if (!row[0] || !row[zone]) continue;
      zoneOf.set(row[0], row[zone]);
      names.set(row[zone], row[name]);
    }
    return { zoneOf, names };
  }
  throw new Error('No sheet with a CODGEO column: INSEE changed the file');
}

/**
 * Which zones touch. Neighbouring communes share the points of their common
 * border in these contours, so two zones touch when they share a point.
 */
export function findNeighbours(communes: CommuneFeature[], zoneOf: Map<string, string>) {
  const zonesAt = new Map<string, Set<string>>();
  const visit = (coordinates: unknown, zone: string) => {
    if (!Array.isArray(coordinates)) return;
    if (typeof coordinates[0] === 'number') {
      const key = `${coordinates[0]},${coordinates[1]}`;
      const zones = zonesAt.get(key);
      if (zones) zones.add(zone);
      else zonesAt.set(key, new Set([zone]));
    } else for (const inner of coordinates) visit(inner, zone);
  };
  for (const { properties, geometry } of communes) {
    const zone = zoneOf.get(properties.code);
    if (zone) visit(geometry.coordinates, zone);
  }
  const neighbours = new Map<string, Set<string>>();
  for (const zones of zonesAt.values()) {
    if (zones.size < 2) continue;
    for (const a of zones) for (const b of zones) {
      if (a !== b) neighbours.set(a, (neighbours.get(a) ?? new Set()).add(b));
    }
  }
  return neighbours;
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

async function main() {
  console.error('Downloading sources…');
  const [zip, contours] = await Promise.all([download(ZONES), download(COMMUNES)]);
  const workbook = (await JSZip.loadAsync(zip)).file(/\.xlsx$/)[0];
  if (!workbook) throw new Error('No workbook in the INSEE archive');
  const { zoneOf, names } = readComposition(await readSheets(await workbook.async('uint8array')));
  const communes = (JSON.parse(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(contours)))) as { features: CommuneFeature[] }).features;
  const neighbours = findNeighbours(communes, zoneOf);
  console.error(`  ${names.size} zones, ${zoneOf.size} communes`);
  if (names.size < MIN_ZONES || zoneOf.size < MIN_COMMUNES) throw new Error('Far fewer zones or communes than expected: refusing');

  // A commune INSEE lists and the contours do not have is left out by the join.
  process.stdout.write(`BEGIN;
SET LOCAL search_path TO public, extensions;
CREATE TEMP TABLE zone_staging (code text, nom text, neighbours text[]) ON COMMIT DROP;
CREATE TEMP TABLE member_staging (commune text, zone text) ON COMMIT DROP;
INSERT INTO zone_staging VALUES
${[...names].map(([code, nom]) => `(${quote(code)}, ${quote(nom)}, ${quote(`{${[...(neighbours.get(code) ?? [])].sort().join(',')}}`)})`).join(',\n')};
COPY member_staging FROM STDIN;
${[...zoneOf].map(([commune, zone]) => `${commune}\t${zone}`).join('\n')}
\\.
DELETE FROM employment_zones;
INSERT INTO employment_zones (code, nom, neighbours, geometry)
SELECT z.code, z.nom, z.neighbours, ST_Multi(ST_CollectionExtract(ST_Union(c.geometry), 3))
FROM zone_staging z
JOIN member_staging m ON m.zone = z.code
JOIN communes c ON c.code = m.commune
GROUP BY z.code, z.nom, z.neighbours;
INSERT INTO commune_employment_zones (commune_code, zone_code)
SELECT m.commune, m.zone FROM member_staging m JOIN communes c ON c.code = m.commune;
DO $$ BEGIN
  IF (SELECT count(*) FROM commune_employment_zones) < ${MIN_COMMUNES} THEN
    RAISE EXCEPTION 'too few communes in a zone: load the geography first (db/load-geography.ts)';
  END IF;
END $$;
COMMIT;
ANALYZE employment_zones; ANALYZE commune_employment_zones;
SELECT 'loaded' AS status, (SELECT count(*) FROM employment_zones) AS zones,
       (SELECT count(*) FROM commune_employment_zones) AS communes,
       (SELECT count(*) FROM communes c WHERE NOT EXISTS
         (SELECT 1 FROM commune_employment_zones z WHERE z.commune_code = c.code)) AS communes_without_zone;
`);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
