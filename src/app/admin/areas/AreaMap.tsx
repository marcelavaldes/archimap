'use client';

import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Bounds } from '@/lib/map/region';

/** What a click on the map picks. */
export type PickLevel = 'zones' | 'departements' | 'communes';

interface AreaMapProps {
  level: PickLevel;
  zones: GeoJSON.FeatureCollection;
  /** The communes the area holds. */
  held: GeoJSON.FeatureCollection;
  /** Codes of the zones or départements chosen, outlined at their own level. */
  chosen: string[];
  /** Where to look when another area is opened. */
  bounds: Bounds | null;
  onPick: (level: PickLevel, code: string) => void;
}

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const MAINLAND: Bounds = [-5.2, 41.3, 9.6, 51.1];
/** Below this zoom a view holds thousands of communes, too small to click. */
const COMMUNE_ZOOM = 8;
const LEVELS: PickLevel[] = ['zones', 'departements', 'communes'];

export function AreaMap({ level, zones, held, chosen, bounds, onPick }: AreaMapProps) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [pointed, setPointed] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The listeners are bound once; they read the latest choice from here.
  const latest = useRef({ level, onPick });
  useEffect(() => {
    latest.current = { level, onPick };
  }, [level, onPick]);

  useEffect(() => {
    if (!container.current) return;
    const instance = new maplibregl.Map({
      container: container.current,
      style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
      bounds: MAINLAND,
    });
    instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    instance.on('load', () => {
      instance.addSource('held', { type: 'geojson', data: EMPTY });
      instance.addLayer({ id: 'held-fill', type: 'fill', source: 'held', paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.4 } });
      for (const id of LEVELS) {
        instance.addSource(id, { type: 'geojson', data: EMPTY });
        // Invisible, but it takes the clicks.
        instance.addLayer({ id: `${id}-fill`, type: 'fill', source: id, paint: { 'fill-opacity': 0 } });
        instance.addLayer({
          id: `${id}-line`, type: 'line', source: id,
          paint: { 'line-color': '#475569', 'line-width': id === 'communes' ? 0.5 : 0.8 },
        });
        instance.on('mousemove', `${id}-fill`, (e) => {
          instance.getCanvas().style.cursor = 'pointer';
          setPointed(String(e.features?.[0]?.properties.nom ?? ''));
        });
        instance.on('mouseleave', `${id}-fill`, () => {
          instance.getCanvas().style.cursor = '';
          setPointed(null);
        });
        instance.on('click', `${id}-fill`, (e) => {
          const code = e.features?.[0]?.properties.code;
          if (code && latest.current.level === id) latest.current.onPick(id, String(code));
        });
      }
      instance.addLayer({
        id: 'chosen-line', type: 'line', source: 'zones', filter: ['in', ['get', 'code'], ['literal', []]],
        paint: { 'line-color': '#1d4ed8', 'line-width': 2 },
      });
      setMap(instance);
    });
    return () => {
      setMap(null);
      instance.remove();
    };
  }, []);

  const fill = (instance: maplibregl.Map, source: string, data: GeoJSON.FeatureCollection) =>
    (instance.getSource(source) as maplibregl.GeoJSONSource | undefined)?.setData(data);

  useEffect(() => {
    if (map) fill(map, 'held', held);
  }, [map, held]);

  useEffect(() => {
    if (map && bounds) map.fitBounds(bounds, { padding: 40, duration: 600 });
  }, [map, bounds]);

  useEffect(() => {
    map?.setFilter('chosen-line', ['in', ['get', 'code'], ['literal', level === 'zones' ? chosen : []]]);
  }, [map, level, chosen]);

  // Show the outlines of the level being picked, and no other.
  useEffect(() => {
    if (!map) return;
    for (const id of LEVELS) {
      if (id !== level) fill(map, id, EMPTY);
    }
    if (level === 'zones') {
      fill(map, 'zones', zones);
      return;
    }

    // Only the last thing asked for may be drawn: an earlier view can be answered later.
    let latestLoad = 0;
    const load = (url: string) => {
      const thisLoad = ++latestLoad;
      fetch(url)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((data) => {
          if (thisLoad !== latestLoad) return;
          fill(map, level, data);
          setNotice(null);
        })
        .catch((e) => {
          if (thisLoad === latestLoad) setNotice(`Contours indisponibles (${e.message})`);
        });
    };
    if (level === 'departements') {
      load('/api/geo/departements');
      return () => {
        latestLoad++;
        setNotice(null);
      };
    }

    const loadView = () => {
      if (map.getZoom() < COMMUNE_ZOOM) {
        latestLoad++;
        fill(map, 'communes', EMPTY);
        setNotice('Zoomez pour choisir des communes');
        return;
      }
      load(`/api/geo/communes?bbox=${map.getBounds().toArray().flat().map((n) => n.toFixed(4)).join(',')}`);
    };
    queueMicrotask(loadView);
    map.on('moveend', loadView);
    return () => {
      latestLoad++;
      map.off('moveend', loadView);
      setNotice(null);
    };
  }, [map, level, zones]);

  return (
    <div className="relative h-[calc(100vh-12rem)] min-h-[32rem] overflow-hidden rounded-lg border border-gray-200">
      {/* A wrapper, because MapLibre's stylesheet makes its own element position:relative. */}
      <div className="absolute inset-0">
        <div ref={container} className="h-full w-full" />
      </div>
      {(notice || pointed) && (
        <div role="status" className="absolute left-3 top-3 rounded-md bg-white/95 px-3 py-1.5 text-sm text-gray-800 shadow">
          {pointed || notice}
        </div>
      )}
    </div>
  );
}
