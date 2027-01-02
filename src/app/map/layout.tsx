'use client';

import { useState, useCallback, useEffect, createContext, useContext, Suspense, ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import type { Map } from 'maplibre-gl';
import type { Criterion } from '@/types/criteria';
import type { GeoFeatureProperties } from '@/types/geo';
import { useCriteria } from '@/lib/criteria';
import { Header, Sidebar } from '@/components/Layout';
import { DebugProvider } from '@/lib/debug/DebugContext';
import { DebugPanel } from '@/components/Debug/DebugPanel';
import { initialArea, zoneInAddress, type MapArea } from '@/lib/map/region';

/**
 * 'single'    — one criterion at a time, the original view. Its colouring goes
 *               through interpolateColor() and the per-criterion raw-ordered
 *               palettes.
 * 'composite' — a weighted blend of several criteria, coloured by its own
 *               good-to-bad ramp. See src/lib/map/composite.ts.
 *
 * The two are separate modes rather than one merged path because the
 * single-criterion colouring is correct, load-bearing and heavily commented;
 * folding a composite into it would risk the direction bugs that code exists
 * to prevent.
 */
export type MapMode = 'single' | 'composite';

// Map context for sharing state between layout and pages
interface MapContextType {
  map: Map | null;
  setMap: (map: Map | null) => void;
  darkMode: boolean;
  setDarkMode: (dark: boolean) => void;
  selectedCriterion: string | null;
  setSelectedCriterion: (criterion: string | null) => void;
  activeLayers: string[];
  toggleLayer: (criterionId: string) => void;
  criteria: Record<string, Criterion> | null;
  mode: MapMode;
  setMode: (mode: MapMode) => void;
  /**
   * criterionId -> relative importance (0 = ignored). Only ratios matter;
   * compositeScore() renormalises, so these are never forced to sum to 1.
   */
  weights: Record<string, number>;
  setWeight: (criterionId: string, weight: number) => void;
  resetWeights: () => void;
  /** The commune whose profile is open on /map, mirrored in the address. */
  selectedCommune: GeoFeatureProperties | null;
  setSelectedCommune: (commune: GeoFeatureProperties | null) => void;
  /** The areas on offer, or null until the server has said. */
  areas: MapArea[] | null;
  /** The area whose communes are drawn. Null while unknown, or when there is none. */
  area: MapArea | null;
  /** Why the areas are missing, when they could not be read. */
  areasError: string | null;
  setArea: (area: MapArea) => void;
  /** Whether someone chose the area, here or in the link, rather than getting the default. */
  isAreaChosen: boolean;
}

/**
 * The address of a commune: /map/commune/<INSEE code>. Together with the
 * weights in the query string it makes one link that carries a whole find —
 * the weighting, the commune and its open profile.
 */
const COMMUNE_PATH = /^\/map\/commune\/(\w+)$/;

/**
 * Weights live in the URL, not in a database.
 *
 * US-4.1 ("Create Client Profile") wanted saved per-client weightings, and was
 * deferred with the rest of the consultant tier. A query string gets most of
 * that value for none of the cost: a weighting becomes a link you can send,
 * bookmark or reopen, with no accounts, no persistence and no schema.
 *
 * Format: ?mode=composite&w=temperature:3,propertyPrice:1&zone=pyrenees
 */
function parseWeights(raw: string | null): Record<string, number> {
  if (!raw) return {};
  const out: Record<string, number> = {};
  for (const pair of raw.split(',')) {
    const [id, value] = pair.split(':');
    const weight = Number(value);
    if (id && Number.isFinite(weight) && weight > 0) out[id] = weight;
  }
  return out;
}

function serializeWeights(weights: Record<string, number>): string {
  return Object.entries(weights)
    .filter(([, w]) => w > 0)
    .map(([id, w]) => `${id}:${w}`)
    .join(',');
}

const MapContext = createContext<MapContextType | null>(null);

export function useMapContext() {
  const context = useContext(MapContext);
  if (!context) {
    throw new Error('useMapContext must be used within MapLayout');
  }
  return context;
}

/**
 * useSearchParams() opts this subtree into client-side rendering, so it must
 * sit under a Suspense boundary — hence the split between this wrapper and
 * MapLayoutInner below.
 */
export default function MapLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<div className="h-screen" />}>
      <MapLayoutInner>{children}</MapLayoutInner>
    </Suspense>
  );
}

function MapLayoutInner({ children }: { children: ReactNode }) {
  const [darkMode, setDarkMode] = useState(false);
  const [map, setMap] = useState<Map | null>(null);
  const [activeLayers, setActiveLayers] = useState<string[]>([]);
  const [selectedCriterion, setSelectedCriterion] = useState<string | null>(null);
  const { criteria } = useCriteria();

  // Seeded from the URL in the state initializers, so a shared link opens on
  // the same weighting with no post-mount state write and no flash of the
  // default view.
  const searchParams = useSearchParams();
  const [mode, setMode] = useState<MapMode>(() =>
    searchParams.get('mode') === 'composite' ? 'composite' : 'single'
  );
  const [weights, setWeights] = useState<Record<string, number>>(() =>
    parseWeights(searchParams.get('w'))
  );
  const pathname = usePathname();
  const [selectedCommune, setSelectedCommune] = useState<GeoFeatureProperties | null>(() => {
    const code = COMMUNE_PATH.exec(pathname)?.[1];
    // The address holds only the code; the detail panel fetches the rest.
    return code ? { code, nom: '', level: 'commune' } : null;
  });

  // The address is read once; it follows the choice from then on.
  const [areas, setAreas] = useState<MapArea[] | null>(null);
  const [areasError, setAreasError] = useState<string | null>(null);
  const [area, setAreaState] = useState<MapArea | null>(null);
  const [isAreaChosen, setIsAreaChosen] = useState(false);
  const setArea = useCallback((next: MapArea) => {
    setAreaState(next);
    setIsAreaChosen(true);
  }, []);
  const [opened] = useState(() => ({ zone: searchParams.get('zone'), commune: selectedCommune?.code }));
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/areas${opened.commune ? `?commune=${opened.commune}` : ''}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((offered: MapArea[]) => {
        if (cancelled) return;
        const first = initialArea(offered, opened.zone);
        setAreas(offered);
        setAreaState(first ?? null);
        setIsAreaChosen(first !== undefined && first.id === opened.zone);
      })
      .catch((e) => {
        if (!cancelled) setAreasError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [opened]);

  // Mirror mode, weights, area and commune back into the URL. replaceState rather than push: a
  // slider drag would otherwise bury the back button under dozens of entries.
  // Written directly rather than via router.replace to avoid re-running the
  // App Router's navigation for what is only a bookmarkable-state update.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const serialized = serializeWeights(weights);

    if (mode === 'composite') params.set('mode', 'composite');
    else params.delete('mode');

    if (serialized) params.set('w', serialized);
    else params.delete('w');

    // Until the areas are known, the zone in the address stays as it came.
    if (areas && area) {
      const zone = zoneInAddress(areas, area, isAreaChosen);
      if (zone) params.set('zone', zone);
      else params.delete('zone');
    }

    const current = window.location.pathname;
    const path = selectedCommune
      ? `/map/commune/${selectedCommune.code}`
      : COMMUNE_PATH.test(current) ? '/map' : current;

    const query = params.toString();
    window.history.replaceState(null, '', query ? `${path}?${query}` : path);
  }, [mode, weights, selectedCommune, areas, area, isAreaChosen]);

  const setWeight = useCallback((criterionId: string, weight: number) => {
    setWeights((prev) => {
      if (weight <= 0) {
        if (!(criterionId in prev)) return prev;
        const next = { ...prev };
        delete next[criterionId];
        return next;
      }
      if (prev[criterionId] === weight) return prev;
      return { ...prev, [criterionId]: weight };
    });
  }, []);

  const resetWeights = useCallback(() => setWeights({}), []);

  const handleDarkModeToggle = useCallback((isDark: boolean) => {
    setDarkMode(isDark);
  }, []);

  const toggleLayer = useCallback((criterionId: string) => {
    setActiveLayers((prev) =>
      prev.includes(criterionId)
        ? prev.filter((id) => id !== criterionId)
        : [...prev, criterionId]
    );
  }, []);

  const contextValue: MapContextType = {
    map,
    setMap,
    darkMode,
    setDarkMode,
    selectedCriterion,
    setSelectedCriterion,
    activeLayers,
    toggleLayer,
    criteria,
    mode,
    setMode,
    weights,
    setWeight,
    resetWeights,
    selectedCommune,
    setSelectedCommune,
    areas,
    area,
    areasError,
    setArea,
    isAreaChosen,
  };

  return (
    <MapContext.Provider value={contextValue}>
      <DebugProvider>
        <div className="flex flex-col h-screen">
          <Header onDarkModeToggle={handleDarkModeToggle} />

          <div className="flex flex-1 overflow-hidden">
            <Sidebar
              criteria={criteria}
              selectedCriterion={selectedCriterion}
              onCriterionSelect={setSelectedCriterion}
              activeLayers={activeLayers}
              onLayerToggle={toggleLayer}
              mode={mode}
              onModeChange={setMode}
              weights={weights}
              onWeightChange={setWeight}
              onResetWeights={resetWeights}
            />

            <main className="flex-1 relative">
              {children}

              {/* Active layers indicator */}
              {activeLayers.length > 0 && (
                <div className="absolute top-4 left-4 bg-background/90 backdrop-blur-sm border border-border rounded-lg px-3 py-2 text-sm z-30">
                  <span className="text-muted-foreground">Couches actives: </span>
                  <span className="font-medium">{activeLayers.length}</span>
                </div>
              )}

              {/* Map status + Build version */}
              <div className="absolute bottom-4 right-4 bg-background/90 backdrop-blur-sm border border-border rounded-lg px-3 py-2 text-xs text-muted-foreground z-30">
                <div>{map ? 'Carte prête' : 'Initialisation...'}</div>
                <div className="text-[10px] opacity-60 mt-1">Build: {process.env.NEXT_PUBLIC_BUILD_TIME ? new Date(process.env.NEXT_PUBLIC_BUILD_TIME).toLocaleString('fr-FR', { timeZone: 'UTC' }) : 'dev'}</div>
              </div>

              <DebugPanel />
            </main>
          </div>
        </div>
      </DebugProvider>
    </MapContext.Provider>
  );
}
