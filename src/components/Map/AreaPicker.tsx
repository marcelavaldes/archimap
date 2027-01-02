'use client';

import type { MapArea } from '@/lib/map/region';

interface AreaPickerProps {
  areas: MapArea[];
  area: MapArea;
  onChange: (area: MapArea) => void;
}

/** Which part of France the map draws. Hidden when there is nothing to choose between. */
export function AreaPicker({ areas, area, onChange }: AreaPickerProps) {
  if (areas.length < 2) return null;

  return (
    <div
      role="group"
      aria-label="Zone affichée"
      className="absolute top-4 left-4 z-30 flex flex-wrap gap-1 p-1 max-w-[calc(100%-5rem)] bg-white/90 backdrop-blur-sm border border-gray-200 rounded-lg shadow-sm"
    >
      {areas.map((option) => (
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
