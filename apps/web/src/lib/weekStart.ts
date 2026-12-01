/**
 * The athlete's week start for UI primitives that can't depend on the query layer (src/ui —
 * DatePicker / MonthGrid). Mirrored from Settings.weekStart by `useSettingsSync` (lib/queries/shared);
 * feature code should prefer `useWeekStart()` from lib/queries/shared.
 */
import { useSyncExternalStore } from 'react';
import type { WeekStartDay } from '@cadence/core/time';

let current: WeekStartDay = 'monday';
const subs = new Set<() => void>();

export const getWeekStartPref = (): WeekStartDay => current;

export function setWeekStartPref(ws: WeekStartDay): void {
  if (ws === current) return;
  current = ws;
  subs.forEach((f) => f());
}

export function useWeekStartPref(): WeekStartDay {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    getWeekStartPref,
    getWeekStartPref,
  );
}
