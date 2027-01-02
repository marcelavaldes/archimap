/**
 * The demo's geographic scope — ONE source of truth.
 *
 * This used to be a hardcoded array in src/app/map/page.tsx, duplicated again
 * in the fixture builder and the fixture server module. Three copies of the
 * same list is a silent-failure waiting to happen: the map asks for a
 * département the fixture never built, gets an empty FeatureCollection, and
 * renders a blank map with no error anywhere. Everything now imports from here.
 *
 * WHY IT IS ONE DÉPARTEMENT. The PRD's MVP scope is all of France (~35,000
 * communes), which the current architecture cannot serve — /api/geo assembles
 * GeoJSON in Postgres per request and the payload for France is ~50 MB. Until
 * geometry is split out and served as tiles (tasket 20260826-1610), the demo
 * covers one département properly rather than all of France badly.
 * Since 2027-01-02 the map offers a few such areas, one at a time: MAP_AREAS below.
 * DEMO_REGION stays the default one, and all that the offline fixture holds.
 */

export interface DemoRegion {
  /** Département codes to load, as INSEE 2-char codes. */
  departements: string[];
  /** Human label for the UI. */
  label: string;
  /** Initial map centre, [lng, lat]. */
  center: [number, number];
  /** Initial zoom once commune data is showing. */
  zoom: number;
  /**
   * Département code -> display name.
   *
   * The detail panel names the département a commune sits in, and the fixture's
   * communes.json carries only the code. Nothing else in the demo scope knows
   * the name, so it lives here with the rest of the scope definition rather
   * than being hardcoded at the one call site that needs it.
   */
  departementNames: Record<string, string>;
  /** The administrative region these départements sit in. */
  region: { code: string; nom: string };
}

/**
 * Loire (42) — Saint-Étienne, Roanne, Montbrison. 320 communes in the
 * geo.api.gouv.fr contours the fixture was built from (manifest.json).
 *
 * Small enough that the fixture is a few MB and every commune's real
 * open-data value can be captured and checked, large enough to read as a real
 * territory rather than a toy.
 */
export const DEMO_REGION: DemoRegion = {
  departements: ['42'],
  label: 'Loire (42)',
  center: [4.15, 45.72],
  zoom: 8.6,
  departementNames: { '42': 'Loire' },
  region: { code: '84', nom: 'Auvergne-Rhône-Alpes' },
};

/**
 * An area the map can show. Only one is drawn at a time: each is a set of whole
 * départements, small enough for /api/geo to serve (see the note above), and
 * scores are national, so a colour means the same in all of them.
 */
export interface MapArea {
  /** In the address, as ?zone=<id>. */
  id: string;
  label: string;
  departements: string[];
  center: [number, number];
  zoom: number;
}

/**
 * The areas on offer. The first is the default, and the only one the offline
 * sample data holds.
 */
export const MAP_AREAS: MapArea[] = [
  {
    id: 'loire',
    label: 'Loire',
    departements: DEMO_REGION.departements,
    center: DEMO_REGION.center,
    zoom: DEMO_REGION.zoom,
  },
  {
    id: 'mazamet',
    label: 'Mazamet',
    // Mazamet is in the Tarn, a few kilometres from the Aude and the Hérault.
    departements: ['81', '11', '34'],
    center: [2.55, 43.5],
    zoom: 8.2,
  },
  {
    id: 'limoges',
    label: 'Limoges',
    // Haute-Vienne and every département that touches it.
    departements: ['87', '23', '19', '24', '16', '86'],
    center: [1.15, 45.75],
    zoom: 7.5,
  },
  {
    id: 'pyrenees',
    label: 'Pyrénées',
    departements: ['64', '65', '31', '09', '11', '66'],
    center: [0.75, 43.0],
    zoom: 7.3,
  },
];

/** INSEE codes start with the département: two characters, three overseas. */
export const departementOf = (commune: string) => commune.slice(0, commune.startsWith('97') ? 3 : 2);

/**
 * The area to open on: the one the address names, else the first that holds the
 * commune it links to, else the default. An unknown name is ignored.
 */
export function initialArea(zone: string | null, commune?: string): MapArea {
  return (
    MAP_AREAS.find((a) => a.id === zone) ??
    (commune ? MAP_AREAS.find((a) => a.departements.includes(departementOf(commune))) : undefined) ??
    MAP_AREAS[0]
  );
}

/**
 * The area to write in the address, or null when the address says it already.
 * An area that only came from a commune's link must be written once that commune
 * is closed, or another is open: the address would otherwise open elsewhere.
 */
export function zoneInAddress(area: MapArea, isChosen: boolean, commune?: string): string | null {
  return isChosen || initialArea(null, commune).id !== area.id ? area.id : null;
}
