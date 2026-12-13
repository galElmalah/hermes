/**
 * /nutrition/trends — "am I eating to plan, and is the scale agreeing?" (UX spec §6).
 * Headline tiles (7-day intake, deficit vs estimated maintenance, days logged, weight rate), the
 * intake-vs-target hero chart, energy balance vs the weight trend (with the predicted weight and a
 * plain-words verdict), the weekly macro split, and adherence + observed maintenance.
 */
import type { LocalDate } from '@cadence/core';
import { addDays } from '@cadence/core/time';
import { useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { createHoverSync, type HoverSync } from '@/charts';
import { ChartCard, InlineError, useTrendsSearch } from '@/features/trends/shared';
import { useApiToday } from '@/features/trends/data';
import { formatWeight, formatWeightDelta } from '@/lib/format';
import { useWeekStart } from '@/lib/queries/shared';
import { KG_PER_LB, useUnits } from '@/lib/units';
import { Segmented, StatRow, StatTile } from '@/ui';
import { NutritionFrame } from '../layout';
import { useNutritionTrend } from '../trendQueries';
import { ChartNote, DailyBarsChart, EnergyBalanceChart, MacroSplitChart, type DailyPoint, type MacroMode, type RefLine } from './charts';
import { NUTRITION_RANGES, VERDICT_COPY, balanceVerdict, fmtKcal, fmtKcalSigned, proteinPerKgLine, rangeDays, weeklyBuckets } from './logic';

export function useWeightFmt() {
  const units = useUnits();
  const imperial = units.system === 'imperial';
  return {
    imperial,
    fmt: (kg: number) => formatWeight(kg, units),
    toDisplay: (kg: number) => (imperial ? kg / KG_PER_LB : kg),
    signed: (kg: number) => formatWeightDelta(kg, units),
  };
}

const kcalUnit = (v: number) => `${fmtKcal(v)} kcal`;

export function NutritionTrendsPage() {
  const { search, set } = useTrendsSearch();
  const { range, days: span } = rangeDays(search.range);
  const { today } = useApiToday();
  const from = today ? addDays(today, -(span - 1)) : undefined;
  const q = useNutritionTrend(from, today);
  const t = q.data;
  const ws = useWeekStart();
  const navigate = useNavigate();
  const w = useWeightFmt();
  const sync = useMemo(() => createHoverSync<LocalDate>(), []);
  const [macroMode, setMacroMode] = useState<MacroMode>('pct');

  const weeks = useMemo(() => (t ? weeklyBuckets(t.days, ws) : []), [t, ws]);
  const showBudget = !!t && t.targets?.exerciseAdjust !== 'none' && t.days.some((d) => d.budgetKcal != null && d.targetKcal != null && d.budgetKcal !== d.targetKcal);
  // The exercise-adjusted budget changes every day; drawn per day it reads as noise around the bars, so
  // the chart shows only the target line and the budget lives in the tooltip (and in Adherence).
  const refs: RefLine[] = [{ id: 'target', name: 'target', tone: 'fg2', dash: '4 4' }];
  const points: DailyPoint[] = useMemo(
    () =>
      (t?.days ?? []).map((d) => ({
        date: d.date,
        value: d.logged ? d.kcal : null,
        hollow: d.logged && !d.counted,
        ...(d.avg7Kcal != null ? { avg: d.avg7Kcal } : {}),
        refs: { target: d.targetKcal },
      })),
    [t],
  );
  const dayByDate = useMemo(() => new Map((t?.days ?? []).map((d) => [d.date, d])), [t]);

  const last7 = t?.last7;
  const eb = t?.energyBalance;
  const ok = !!eb?.sufficiency.ok;
  const verdict = ok ? balanceVerdict(eb?.expectedChangeKg, eb?.actualChangeKg) : null;
  const lastTrend = t ? [...t.days].reverse().find((d) => d.trendKg != null)?.trendKg : undefined;
  const lastWeek = [...weeks].reverse().find((x) => x.days > 0);
  const proteinLine = proteinPerKgLine(lastWeek?.proteinG, t?.targets?.proteinG, lastTrend);
  const adh = t?.adherence;
  const rangeLabel = NUTRITION_RANGES.find((r) => r.value === range)!.label;

  return (
    <NutritionFrame
      title="Trends"
      eyebrow={t ? `${adh?.countedDays ?? 0} complete days in the last ${span} days` : ' '}
      toolbar={<Segmented aria-label="Range" size="sm" value={range} onValueChange={(r) => set({ range: r })} options={NUTRITION_RANGES.map((r) => ({ value: r.value, label: r.label }))} />}
    >
      <StatRow columns={4}>
        <StatTile label="Avg intake" value={last7?.kcal ?? null} format={fmtKcal} unit="kcal" hint={last7 ? `7-day${t?.targets?.kcal != null ? ` · target ${fmtKcal(t.targets.kcal)}` : ''}` : 'no complete days this week'} />
        <StatTile
          label={ok && eb?.avgBalanceKcal != null && eb.avgBalanceKcal > 0 ? 'Surplus' : 'Deficit'}
          value={ok && eb?.avgBalanceKcal != null ? eb.avgBalanceKcal : null}
          format={(v) => `${fmtKcalSigned(v)}`}
          unit="kcal/day"
          hint={ok && eb?.maintenanceKcal != null ? 'vs maintenance + exercise' : 'Needs 2 weeks of logs and weigh-ins'}
        />
        <StatTile label="Days logged" value={adh?.countedDays ?? null} format={(v) => String(v)} unit={adh ? `of ${adh.totalDays}` : undefined} hint="complete days only" />
        <StatTile label="Weight trend" value={eb?.weightRatePerWeekKg ?? null} format={(v) => `${w.signed(v)}/wk`} hint={eb?.weightRatePerWeekKg != null ? `over ${rangeLabel}` : 'not enough weigh-ins'} />
      </StatRow>

      <ChartCard title="Intake vs target" question={`Bars are what you ate each day; the line is your 7-day average, the dashed line your target${showBudget ? ' (each day’s budget with exercise is in its tooltip)' : ''}. Outlined bars, today and days marked incomplete, are left out of averages.`}>
        {q.isError && !t ? (
          <InlineError onRetry={() => q.refetch()} />
        ) : (
          <DailyBarsChart
            points={points}
            refs={refs}
            format={kcalUnit}
            loading={!t}
            sync={sync as HoverSync<LocalDate>}
            height={260}
            onDayClick={(date) => void navigate({ to: `/nutrition/day/${date}` } as never)}
            ariaLabel={`Calorie intake, last ${span} days.${last7 ? ` 7-day average ${fmtKcal(last7.kcal)}` : ''}${t?.targets?.kcal != null ? `, target ${fmtKcal(t.targets.kcal)}` : ''}.`}
            summary={`Calorie intake over ${span} days.${last7 ? ` 7-day average ${fmtKcal(last7.kcal)} kcal.` : ''}`}
            emptyHint="Log a few days of food to see your intake against your target."
            tableColumns={['Date', 'kcal', 'Target', 'Protein g', 'Carbs g', 'Fat g']}
            tableRow={(p) => {
              const d = dayByDate.get(p.date)!;
              return [p.date, fmtKcal(d.kcal), d.targetKcal != null ? fmtKcal(d.targetKcal) : '—', Math.round(d.proteinG), Math.round(d.carbsG), Math.round(d.fatG)];
            }}
            tooltip={(p) => {
              const d = dayByDate.get(p.date)!;
              if (!d.logged) return [{ label: 'Nothing logged', value: '', muted: true }];
              return [
                { label: 'Eaten', value: kcalUnit(d.kcal), strong: true, hint: d.counted ? undefined : d.complete === false ? 'incomplete' : 'in progress' },
                ...(d.targetKcal != null ? [{ label: 'Target', value: fmtKcal(d.targetKcal), swatch: { tone: 'fg2' as const, dash: '3 2', width: 1.25 } }] : []),
                ...(d.exerciseKcal > 0 ? [{ label: 'Exercise', value: `+${fmtKcal(d.exerciseKcal)}` }] : []),
                ...(showBudget && d.budgetKcal != null && d.budgetKcal !== d.targetKcal ? [{ label: 'Budget', value: fmtKcal(d.budgetKcal), hint: 'with exercise' }] : []),
                ...(d.avg7Kcal != null ? [{ label: '7-day avg', value: fmtKcal(d.avg7Kcal), swatch: { tone: 'accent' as const } }] : []),
                { label: 'P · C · F', value: `${Math.round(d.proteinG)} · ${Math.round(d.carbsG)} · ${Math.round(d.fatG)} g` },
              ];
            }}
          />
        )}
      </ChartCard>

      <ChartCard title="Energy balance vs weight" question="Bars are your average daily deficit each week; the line is your weight trend; the dashed line is where the deficit says you should be.">
        {q.isError && !t ? (
          <InlineError onRetry={() => q.refetch()} />
        ) : (
          <EnergyBalanceChart
            days={(t?.days ?? []).map((d) => ({ date: d.date, ...(d.trendKg != null ? { trendKg: d.trendKg } : {}), ...(d.predictedTrendKg != null ? { predictedKg: d.predictedTrendKg } : {}) }))}
            weeks={weeks}
            formatKg={w.fmt}
            toDisplay={w.toDisplay}
            unit={w.imperial ? 'lb' : 'kg'}
            sync={sync as HoverSync<LocalDate>}
            loading={!t}
          />
        )}
        {t && (
          <ChartNote>
            {verdict
              ? `${VERDICT_COPY[verdict]}${eb?.expectedChangeKg != null && eb.actualChangeKg != null ? ` Predicted ${w.signed(eb.expectedChangeKg)}, actual ${w.signed(eb.actualChangeKg)}.` : ''}`
              : `Needs at least 2 weeks with most days logged and weigh-ins in the first and last week (${eb?.sufficiency.countedDays ?? 0} complete days, ${eb?.sufficiency.weighIns ?? 0} weigh-ins so far).`}
          </ChartNote>
        )}
      </ChartCard>

      <ChartCard
        title="Macro split"
        question={macroMode === 'pct' ? 'Share of calories from protein, carbs and fat, averaged per week.' : 'Average grams per day each week; dashed lines are your targets.'}
        actions={<Segmented aria-label="Macro units" size="sm" value={macroMode} onValueChange={setMacroMode} options={[{ value: 'pct', label: '% of calories' }, { value: 'grams', label: 'Grams' }]} />}
      >
        <MacroSplitChart weeks={weeks} mode={macroMode} loading={!t} targets={t?.targets ? { proteinG: t.targets.proteinG, carbsG: t.targets.carbsG, fatG: t.targets.fatG } : undefined} />
        {proteinLine && <ChartNote>{proteinLine}</ChartNote>}
      </ChartCard>

      <ChartCard title="Adherence" question="Complete days only. On target means within 10% of the day's budget, exercise included.">
        <StatRow columns={4}>
          <StatTile label="On target" value={adh?.onTargetDays ?? null} format={(v) => String(v)} unit={adh ? `of ${adh.countedDays}` : undefined} hint={adh?.onTargetPct != null ? `${Math.round(adh.onTargetPct)}% of days` : 'no target set'} size="sm" />
          <StatTile label="Over budget" value={adh?.overBudgetDays ?? null} format={(v) => String(v)} unit={adh ? `of ${adh.countedDays}` : undefined} hint={adh ? `${adh.underBudgetDays} under` : undefined} size="sm" />
          <StatTile label="Protein target" value={adh?.proteinHitDays ?? null} format={(v) => String(v)} unit={adh?.proteinHitDays != null ? `of ${adh.countedDays}` : undefined} hint={adh?.proteinHitDays != null ? 'days at 90% or more' : 'no protein target'} size="sm" />
          <StatTile
            label="Observed maintenance"
            value={ok && eb?.observedTdeeKcal != null ? eb.observedTdeeKcal : null}
            format={fmtKcal}
            unit="kcal"
            hint={ok && eb?.observedTdeeKcal != null ? `before exercise${eb.maintenanceKcal != null ? ` · estimate ${fmtKcal(eb.maintenanceKcal)}` : ''}` : 'Needs 2 weeks of logs and weigh-ins'}
            size="sm"
          />
        </StatRow>
      </ChartCard>
    </NutritionFrame>
  );
}
