/**
 * "Today" for the diary. The server is the source of truth (athlete timezone, and the demo clock in
 * demo mode): the nutrition snapshot carries its `date`. Until that loads, fall back to the athlete's
 * timezone from Settings, else the browser's.
 */
import type { NutritionSnapshot, Settings } from '@cadence/core';
import { useQuery } from '@tanstack/react-query';
import { api, call } from '@/lib/api';
import { localToday, useToday } from '@/lib/hooks/useToday';
import { useSettings } from '@/lib/queries/shared';
import { qk, queryClient } from '@/lib/query';

/** Same key + payload as trendQueries' useNutritionSnapshot, so the two share one cache entry. */
const SNAPSHOT_KEY = ['nutrition', 'snapshot'] as const;

export const athleteTimezone = (): string | undefined => queryClient.getQueryData<Settings>(qk.settings)?.timezone;

/** Non-hook read (shell handlers, palette). */
export const nutritionToday = () => queryClient.getQueryData<NutritionSnapshot>(SNAPSHOT_KEY)?.date ?? localToday(athleteTimezone());

/** Hook: the server's today; re-renders at local midnight. */
export function useNutritionToday(): string {
  return useNutritionTodayState().today;
}

/** Today + whether it came from the server yet (the diary waits for it to avoid fetching the wrong day). */
export function useNutritionTodayState(): { today: string; ready: boolean } {
  const local = useToday(useSettings().data?.timezone);
  const snap = useQuery({
    queryKey: SNAPSHOT_KEY,
    queryFn: () => call(api.nutrition.snapshot.$get()) as Promise<NutritionSnapshot>,
    staleTime: 30_000,
  });
  return { today: snap.data?.date ?? local, ready: !!snap.data || snap.isError };
}
