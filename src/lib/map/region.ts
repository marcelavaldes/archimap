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
 * This is now the offline fixture's scope only. With a database, the map offers
 * the areas of the map_areas table, one at a time, edited in /admin/areas.
 */

export type Bounds = [number, number, number, number];

export interface DemoRegion {
  /** Département codes to load, as INSEE 2-char codes. */
  departements: string[];
  /** Human label for the UI. */
  label: string;
  /** What the camera shows: west, south, east, north. */
  bounds: Bounds;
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
  bounds: [3.6911, 45.2312, 4.7601, 46.2765],
  departementNames: { '42': 'Loire' },
  region: { code: '84', nom: 'Auvergne-Rhône-Alpes' },
};

/**
 * An area the map can show. Only one is drawn at a time. Scores are national, so
 * a colour means the same in all of them.
 */
export interface MapArea {
  /** In the address, as ?zone=<id>. */
  id: string;
  label: string;
  communes: number;
  bounds: Bounds;
  /** Changes with every edit, so that an edited area is not read from a cache. */
  version: string;
  /** Whether it holds the commune the page was opened on. */
  holdsCommune: boolean;
}

/** INSEE codes start with the département: two characters, three overseas. */
export const departementOf = (commune: string) => commune.slice(0, commune.startsWith('97') ? 3 : 2);

/**
 * The area to open on: the one the address names, else the first that holds the
 * commune it links to, else the first. An unknown name is ignored.
 */
export function initialArea(areas: MapArea[], zone: string | null): MapArea | undefined {
  return areas.find((a) => a.id === zone) ?? areas.find((a) => a.holdsCommune) ?? areas[0];
}

/**
 * The area to write in the address, or null when the address needs none: the
 * first area, unless someone chose it. Any other is always written, or closing a
 * commune's profile would leave an address that opens elsewhere.
 */
export function zoneInAddress(areas: MapArea[], area: MapArea, isChosen: boolean): string | null {
  return isChosen || area.id !== areas[0]?.id ? area.id : null;
}
