'use client';

import { useEffect, useState } from 'react';
import { MAP_AREAS, type MapArea } from '@/lib/map/region';

interface AreaPickerProps {
  area: MapArea;
  onChange: (area: MapArea) => void;
}

/**
 * Which part of France the map draws.
 *
 * Hidden on the offline sample data, which holds the first area only: the others
 * would come up empty. The server says so with the header DemoBanner reads too.
 */
export function AreaPicker({ area, onChange }: AreaPickerProps) {
  const [isFixture, setIsFixture] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/criteria')
      .then((r) => {
        if (!cancelled) setIsFixture(r.headers.get('X-Archimap-Fixture') === '1');
      })
      .catch(() => {
        /* no answer, no data: nothing to choose between */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // A link can still name another area, and there is no button here to leave it.
  useEffect(() => {
    if (isFixture && area.id !== MAP_AREAS[0].id) onChange(MAP_AREAS[0]);
  }, [isFixture, area, onChange]);

  if (isFixture !== false) return null;

  return (
    <div
      role="group"
      aria-label="Zone affichée"
      className="absolute top-4 left-4 z-30 flex flex-wrap gap-1 p-1 max-w-[calc(100%-5rem)] bg-white/90 backdrop-blur-sm border border-gray-200 rounded-lg shadow-sm"
    >
      {MAP_AREAS.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={option.id === area.id}
          onClick={() => onChange(option)}
          className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
            option.id === area.id ? 'bg-gray-900 text-white' : 'text-gray-700 hover:bg-gray-100'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
