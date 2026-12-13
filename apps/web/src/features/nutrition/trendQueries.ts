/**
 * Read queries for the nutrition analytics (trends, nutrients, Today card, calendar lines). Writes go
 * through the diary's `useDiaryActions` (queries.ts). Keys live under ['nutrition', …] so any diary
 * mutation that invalidates ['nutrition'] refreshes these too.
 */
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import type { LocalDate, NutritionDay, NutritionSnapshot, NutritionTrend } from '@cadence/core';
import { useMemo } from 'react';
import { api, call } from '@/lib/api';
import { chunkRange } from './trends/logic';

export const nutritionTrendKey = (from?: LocalDate, to?: LocalDate) => ['nutrition', 'trend', from ?? null, to ?? null] as const;
export const nutritionDiaryKey = (from: LocalDate, to: LocalDate) => ['nutrition', 'diary', from, to] as const;

export function useNutritionTrend(from: LocalDate | undefined, to: LocalDate | undefined, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: nutritionTrendKey(from, to),
    queryFn: () => call(api.nutrition.trend.$get({ query: { from: from!, to: to! } })) as Promise<NutritionTrend>,
    enabled: !!from && !!to && opts.enabled !== false,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

export function useNutritionSnapshot() {
  return useQuery({
    queryKey: ['nutrition', 'snapshot'] as const,
    queryFn: () => call(api.nutrition.snapshot.$get()) as Promise<NutritionSnapshot>,
    staleTime: 30_000,
  });
}

/**
 * Diary days for a range (fetched in ≤ 31-day chunks, merged in date order). Used where entries
 * matter: micronutrient averages, top food sources, foods to re-log.
 */
export function useNutritionDiary(from: LocalDate | undefined, to: LocalDate | undefined) {
  const chunks = from && to ? chunkRange(from, to, 31) : [];
  const qs = useQueries({
    queries: chunks.map((c) => ({
      queryKey: nutritionDiaryKey(c.from, c.to),
      queryFn: () => call(api.nutrition.diary.$get({ query: { from: c.from, to: c.to } })) as Promise<{ from: LocalDate; to: LocalDate; days: NutritionDay[] }>,
      placeholderData: keepPreviousData,
      staleTime: 60_000,
    })),
  });
  const ready = qs.length > 0 && qs.every((q) => q.data);
  const stamp = qs.map((q) => q.dataUpdatedAt).join(',');
  const days = useMemo(
    () => (ready ? qs.flatMap((q) => q.data!.days).sort((a, b) => (a.date < b.date ? -1 : 1)) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ready, stamp, from, to],
  );
  return {
    days,
    isError: qs.some((q) => q.isError),
    isFetching: qs.some((q) => q.isFetching),
    refetch: () => Promise.all(qs.map((q) => q.refetch())),
  };
}
