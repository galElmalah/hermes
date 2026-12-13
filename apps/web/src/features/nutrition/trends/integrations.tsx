/**
 * Nutrition lines shown outside the Nutrition section (UX spec §10.2):
 *  - DayNutrition: the calendar Day page's "Nutrition" section (one line, a neutral meter, the review
 *    count, Open diary →; empty: Nothing logged + Add food).
 *  - WeekIntake: "Avg intake 1,980 kcal · target 2,100 · 6 of 7 days logged" for the week page / week hover card.
 *  - useDayIntake: per-day kcal for a calendar range, for the hover card line "1,980 kcal eaten".
 */
import type { LocalDate } from '@cadence/core';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Plus } from 'lucide-react';
import { useMemo } from 'react';
import { links } from '@/shell/links';
import { Button, Meter, Skeleton } from '@/ui';
import { openAddFood } from '../addStore';
import { mealNow } from '../model';
import { useNutritionDay } from '../queries';
import { useNutritionTrend } from '../trendQueries';
import { dayIntakeLine, fmtKcal, weekIntake } from './logic';

export function DayNutrition({ date }: { date: LocalDate }) {
  const q = useNutritionDay(date);
  const d = q.data;
  if (!d) return q.isError ? <p className="text-body-sm text-fg-3">Couldn't load nutrition for this day.</p> : <Skeleton className="h-16 w-full rounded-md" />;
  if (d.entryCount === 0) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-body text-fg-2">Nothing logged.</p>
        <Button size="sm" variant="ghost" icon={<Plus />} onClick={() => openAddFood({ date, meal: mealNow() })}>
          Add food
        </Button>
      </div>
    );
  }
  const kcal = d.totals.kcal ?? 0;
  const budget = d.budgetKcal;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-body text-fg-2 num">
        {dayIntakeLine({ kcal, targetKcal: d.targets?.kcal, ...(budget != null ? { budgetKcal: budget } : {}), proteinG: d.totals.proteinG ?? 0, carbsG: d.totals.carbsG ?? 0, fatG: d.totals.fatG ?? 0 })}
      </p>
      {budget != null && <Meter value={kcal} max={budget} target={budget} aria-label={`${fmtKcal(kcal)} of ${fmtKcal(budget)} calories eaten`} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-body-sm">
        {d.unreviewedCount > 0 && (
          <Link {...links.nutritionDay(date)} className="text-fg-2 hover:text-fg-1 hover:underline">
            {d.unreviewedCount} to review
          </Link>
        )}
        <Link {...links.nutritionDay(date)} className="inline-flex items-center gap-1 text-fg-2 hover:text-fg-1">
          Open diary <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      </div>
    </div>
  );
}

/** "Avg intake 1,980 kcal · target 2,100 · 6 of 7 days logged" — nothing when no day of the week was logged. */
export function WeekIntake({ from, to, today, variant = 'stat' }: { from: LocalDate; to: LocalDate; today?: LocalDate; variant?: 'stat' | 'row' }) {
  const end = today && today < to ? today : to;
  const q = useNutritionTrend(from, end, { enabled: !today || from <= today });
  const w = q.data ? weekIntake(q.data.days, from, end) : null;
  if (!w) return null;
  // days that are over (today counts only once it is marked complete)
  const total = q.data!.days.filter((d) => d.date >= from && d.date <= end && (!today || d.date < today || d.counted)).length || w.total;
  const context = `${w.targetKcal != null ? `target ${fmtKcal(w.targetKcal)} · ` : ''}${w.counted} of ${total} days logged`;
  if (variant === 'row')
    return (
      <div className="flex items-baseline justify-between gap-3 text-body-sm">
        <span className="whitespace-nowrap text-fg-3">Avg intake</span>
        <span className="text-right text-fg-2 num">
          <span className="text-fg-1">{fmtKcal(w.avgKcal)}</span> kcal · {w.counted} of {total} days
        </span>
      </div>
    );
  return (
    <p className="text-body-sm text-fg-3 num">
      <Link {...links.nutritionTrends()} className="rounded-xs hover:text-fg-1">
        Avg intake <span className="text-fg-1">{fmtKcal(w.avgKcal)} kcal</span> · {context}
      </Link>
    </p>
  );
}

/** kcal eaten per date over a calendar range (dates with entries only). */
export function useDayIntake(from: LocalDate | undefined, to: LocalDate | undefined): Map<LocalDate, number> {
  const q = useNutritionTrend(from, to);
  return useMemo(() => new Map((q.data?.days ?? []).filter((d) => d.logged).map((d) => [d.date, d.kcal])), [q.data]);
}

/** Future days show the Nutrition section only when food is already planned for them. */
export function useHasPlannedFood(date: LocalDate, future: boolean): boolean {
  const q = useNutritionTrend(date, date, { enabled: future });
  return !!q.data?.days.some((d) => d.logged);
}

/** Hover-card line: "1,980 kcal eaten" (today: "so far") when the day has entries. */
export function DayIntakeLine({ date, today }: { date: LocalDate; today?: LocalDate }) {
  const q = useNutritionTrend(date, date, { enabled: !today || date <= today });
  const d = q.data?.days[0];
  if (!d?.logged) return null;
  return (
    <span className="text-label text-fg-3 num">
      <span className="text-fg-2">{fmtKcal(d.kcal)} kcal</span> eaten{date === today ? ' so far' : ''}
    </span>
  );
}
