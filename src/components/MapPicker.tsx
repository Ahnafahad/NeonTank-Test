'use client';

import { useSettingsStore } from '@/store/useSettingsStore';
import { MAP_VARIANTS, MAP_NAMES, isMapVariant } from '@/engine/map/MapPresets';

/** One-line map choice bound to the shared `mapVariant` setting (Practice, Local 2P, online host lobby). */
export function MapPicker({ className = '' }: { className?: string }) {
  const map = useSettingsStore((s) => s.mapVariant);
  const update = useSettingsStore((s) => s.updateSetting);
  return (
    <label className={`flex items-center gap-2 text-sm text-gray-300 ${className}`}>
      Map
      <select
        data-testid="map-picker"
        value={map}
        onChange={(e) => isMapVariant(e.target.value) && update('mapVariant', e.target.value)}
        className="bg-black/60 border border-cyan-500/60 text-cyan-200 rounded px-2 py-1"
      >
        {[...MAP_VARIANTS].sort((a, b) => Number(b === 'rotate') - Number(a === 'rotate')).map((v) => (
          <option key={v} value={v}>{MAP_NAMES[v]}</option>
        ))}
      </select>
    </label>
  );
}
