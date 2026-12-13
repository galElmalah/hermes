/**
 * Nutrition analytics — route exports (Trends, Nutrients, Nutrient detail, Weight). Lazily loaded
 * by src/shell/router.tsx as `nutritionAnalytics`.
 */
import { addDays } from '@cadence/core/time';
import { Link } from '@tanstack/react-router';
import { TrendsWeightPage, type WeightFrameProps } from '@/features/trends/WeightPage';
import { useApiToday } from '@/features/trends/data';
import { links } from '@/shell/links';
import { NutritionFrame } from '../layout';
import { useNutritionTrend } from '../trendQueries';
import { fmtKcal } from './logic';

export { NutritionTrendsPage } from './TrendsPage';
export { NutrientsPage, NutrientDetailPage } from './NutrientsPage';

function WeightFrame({ title, eyebrow, toolbar, children }: WeightFrameProps) {
  return (
    <NutritionFrame title={title} eyebrow={eyebrow} toolbar={toolbar}>
      {children}
    </NutritionFrame>
  );
}

/** "Avg intake 1,980 kcal over this range" under the weight chart — the only nutrition number on the page (spec §6.6). */
function AvgIntakeLine({ days }: { days: number }) {
  const { today } = useApiToday();
  const q = useNutritionTrend(today ? addDays(today, -(days - 1)) : undefined, today);
  const avg = q.data?.average;
  if (!avg || !avg.loggedDays) return null;
  const range = days <= 42 ? '6w' : days <= 90 ? '3m' : days <= 182 ? '6m' : '1y';
  return (
    <p className="mt-3 text-body-sm text-fg-3 num">
      <Link {...links.nutritionTrends({ range })} className="rounded-xs hover:text-fg-1 hover:underline">
        Avg intake {fmtKcal(avg.kcal)} kcal over this range
      </Link>
    </p>
  );
}

export function NutritionWeightPage() {
  return (
    <TrendsWeightPage
      frame={WeightFrame}
      belowChart={(days) => <AvgIntakeLine days={days} />}
      goalExtra={
        <Link {...links.nutritionTargets()} className="inline-flex h-8 items-center rounded-md px-3 text-body-sm text-fg-2 hover:bg-surface-2 hover:text-fg-1">
          Use for calorie target
        </Link>
      }
    />
  );
}
