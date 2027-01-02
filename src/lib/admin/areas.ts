/**
 * The areas of the map, as /admin/areas edits them: what a selection is, which
 * ones may be saved, and what a click on the editor's map does to one.
 */
import type { Bounds } from '@/lib/map/region';

/** What an area is made of. An excluded commune wins over everything else. */
export interface AreaSelection {
  zones: string[];
  departements: string[];
  added_communes: string[];
  excluded_communes: string[];
}

/** A row of get_map_areas(): the map_areas row, plus what it holds today. */
export interface AreaRow extends AreaSelection {
  id: string;
  label: string;
  position: number;
  enabled: boolean;
  updated_at: string;
  communes: number;
  population: number;
  holds_commune: boolean;
  bounds: Bounds | null;
}

export type AreaInput = AreaSelection & { label: string; enabled: boolean };

export const EMPTY_SELECTION: AreaSelection = { zones: [], departements: [], added_communes: [], excluded_communes: [] };

/**
 * The most communes one area may hold. The map draws them all at once, and the
 * largest area today has 1,890; about a seventh of France is where a phone suffers.
 */
export const MAX_COMMUNES = 5000;

const MAX_LABEL = 40;
const CODES = {
  zones: /^\d{4}$/,
  departements: /^(\d{2,3}|2[AB])$/,
  added_communes: /^(\d{5}|2[AB]\d{3})$/,
  excluded_communes: /^(\d{5}|2[AB]\d{3})$/,
} as const;
const LISTS = Object.keys(CODES) as (keyof AreaSelection)[];

/** The selection in a request body, or why it is not one. */
export function parseSelection(body: unknown): AreaSelection | { error: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { error: 'Requête invalide' };
  const selection = { ...EMPTY_SELECTION };
  for (const key of LISTS) {
    const list = (body as Record<string, unknown>)[key] ?? [];
    if (!Array.isArray(list) || !list.every((c) => typeof c === 'string' && CODES[key].test(c))) {
      return { error: `Liste invalide : ${key}` };
    }
    selection[key] = [...new Set(list as string[])].sort();
  }
  return selection;
}

export function parseArea(body: unknown): AreaInput | { error: string } {
  const selection = parseSelection(body);
  if ('error' in selection) return selection;
  const { label, enabled } = body as { label?: unknown; enabled?: unknown };
  const name = typeof label === 'string' ? label.trim() : '';
  if (!name || name.length > MAX_LABEL) return { error: `Donnez un nom de 1 à ${MAX_LABEL} caractères` };
  if (enabled !== undefined && typeof enabled !== 'boolean') return { error: 'enabled doit être un booléen' };
  return { ...selection, label: name, enabled: enabled ?? true };
}

/** Why an area of this size may not be saved, or null. */
export function sizeProblem(communes: number): string | null {
  if (communes === 0) return 'Cette zone ne contient aucune commune';
  if (communes > MAX_COMMUNES) {
    return `Cette zone contient ${communes.toLocaleString('fr-FR')} communes ; la carte en affiche au plus ${MAX_COMMUNES.toLocaleString('fr-FR')}`;
  }
  return null;
}

/** The id an area gets in links, from its name: "Pyrénées (est)" -> "pyrenees-est". */
export function areaId(label: string, taken: string[]): string {
  const base = label
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 34).replace(/-+$/, '') || 'zone';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

const without = (list: string[], code: string) => list.filter((c) => c !== code);
const toggled = (list: string[], code: string) => (list.includes(code) ? without(list, code) : [...list, code]);

export const toggleZone = (s: AreaSelection, code: string): AreaSelection => ({ ...s, zones: toggled(s.zones, code) });
export const toggleDepartement = (s: AreaSelection, code: string): AreaSelection => ({
  ...s, departements: toggled(s.departements, code),
});

/** Add a commune the area does not hold, or leave out one that it does. */
export function toggleCommune(s: AreaSelection, code: string, isHeld: boolean): AreaSelection {
  if (!isHeld) {
    return s.excluded_communes.includes(code)
      ? { ...s, excluded_communes: without(s.excluded_communes, code) }
      : { ...s, added_communes: [...s.added_communes, code] };
  }
  // One added by hand is taken back first. If a zone holds it as well, it stays
  // on the map, and a second click leaves it out.
  return {
    ...s,
    added_communes: without(s.added_communes, code),
    excluded_communes: s.added_communes.includes(code) ? s.excluded_communes : [...s.excluded_communes, code],
  };
}

/** Add every zone that touches one already chosen. */
export function addNeighbours(s: AreaSelection, neighboursOf: Map<string, string[]>): AreaSelection {
  return { ...s, zones: [...new Set([...s.zones, ...s.zones.flatMap((z) => neighboursOf.get(z) ?? [])])] };
}
