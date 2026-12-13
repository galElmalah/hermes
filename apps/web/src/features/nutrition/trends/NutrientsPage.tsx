/**
 * /nutrition/nutrients — vitamins, minerals and the "other" nutrients (fiber, sugar, fats,
 * cholesterol, caffeine) averaged per complete day over a range, against the athlete's targets
 * (FDA Daily Values by default) and upper limits (UX spec §6.4). Row → nutrient detail.
 *
 * /nutrition/nutrients/$key — one nutrient: daily bars + 7-day average vs target/limit, days at
 * target, best day, the foods that supplied it and foods from the athlete's own history that are
 * rich in it, each one tap from today's diary (UX spec §7).
 */
import { NUTRIENT_KEYS, NUTRIENT_META, type LocalDate, type NutrientKey } from '@cadence/core';
import { addDays } from '@cadence/core/time';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, ChevronRight, Plus, TriangleAlert } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { ChartCard, InlineError } from '@/features/trends/shared';
import { useApiToday } from '@/features/trends/data';
import { cn } from '@/lib/cn';
import { formatDateMedium } from '@/lib/format';
import { Banner, EmptyState, IconButton, Meter, Segmented, Skeleton, StatRow, StatTile, TableScroll, Tooltip } from '@/ui';
import { NutritionFrame } from '../layout';
import { defaultAmount, formatNutrient, mealNow, MEAL_LABEL } from '../model';
import { useDiaryActions } from '../queries';
import { useNutritionDiary, useNutritionTrend } from '../trendQueries';
import { DailyBarsChart, type DailyPoint, type RefLine } from './charts';
import {
  coveragePct,
  goalFor,
  NUTRIENT_GROUPS,
  NUTRIENT_RANGES,
  nutrientRangeDays,
  nutrientRows,
  nutrientSeries,
  richFoods,
  sortNutrientRows,
  statusCounts,
  topSources,
  type NutrientRow,
  type NutrientSort,
  type NutrientStatus,
} from './logic';

const listApi = getRouteApi('/_app/nutrition/nutrients');
const detailApi = getRouteApi('/_app/nutrition/nutrients/$key');

function useRange(search: { range?: string; date?: string }, minDays = 1) {
  const { today } = useApiToday();
  let { range, days } = nutrientRangeDays(search.range);
  if (days < minDays) ({ range, days } = nutrientRangeDays('7d'));
  const to = (search.date && today && search.date <= today ? search.date : today) as LocalDate | undefined;
  const from = to ? addDays(to, -(days - 1)) : undefined;
  return { today, range, days, from, to };
}

function rangeText(from?: LocalDate, to?: LocalDate, today?: LocalDate) {
  if (!from || !to) return ' ';
  if (from === to) return to === today ? 'Today' : formatDateMedium(to, true);
  return `${formatDateMedium(from)} – ${to === today ? 'today' : formatDateMedium(to)}`;
}

function StatusMark({ status }: { status: NutrientStatus }) {
  if (!status) return null;
  return (
    <span className="inline-flex items-center gap-1 text-body-sm text-fg-1">
      <TriangleAlert className={cn('size-3.5', status === 'low' ? 'text-warn' : 'text-serious')} aria-hidden />
      {status === 'low' ? 'Low' : 'High'}
    </span>
  );
}

const fmtGoal = (r: Pick<NutrientRow, 'key' | 'target' | 'max' | 'limitOnly'>) => (r.limitOnly ? `≤ ${formatNutrient(r.key, r.max)}` : r.target != null ? formatNutrient(r.key, r.target) : '—');

// ═════════════════════════ list ═════════════════════════

export function NutrientsPage() {
  const search = listApi.useSearch() as { range?: string; date?: string };
  const navigate = useNavigate();
  const { today, range, from, to } = useRange(search);
  const diary = useNutritionDiary(from, to);
  const trend = useNutritionTrend(to, to);
  const targets = trend.data?.targets ?? diary.days?.at(-1)?.targets ?? null;
  const rows = useMemo(() => (diary.days && today ? nutrientRows(diary.days, targets, today) : []), [diary.days, targets, today]);
  const coverage = diary.days && today ? coveragePct(diary.days, today) : null;
  const counts = statusCounts(rows);
  const [sort, setSort] = useState<{ by: NutrientSort; dir: 'asc' | 'desc' }>({ by: 'group', dir: 'asc' });
  const sorted = sort.by === 'group' ? rows : sortNutrientRows(rows, sort.by, sort.dir);
  const logged = diary.days?.some((d) => d.entryCount > 0);
  const set = (patch: { range?: string }) => void navigate({ to: '.', search: (p: Record<string, unknown>) => ({ ...p, ...patch }), replace: true, resetScroll: false } as never);
  const toggle = (by: NutrientSort) => setSort((s) => (s.by === by ? (s.dir === 'asc' ? { by, dir: 'desc' } : { by: 'group', dir: 'asc' }) : { by, dir: 'asc' }));

  return (
    <NutritionFrame
      title="Nutrients"
      eyebrow={rangeText(from, to, today)}
      toolbar={<Segmented aria-label="Range" size="sm" value={range} onValueChange={(r) => set({ range: r })} options={NUTRIENT_RANGES.map((r) => ({ value: r.value, label: r.label }))} />}
    >
      {diary.isError && !diary.days ? (
        <InlineError onRetry={() => diary.refetch()} />
      ) : !diary.days ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-5 w-72" />
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-11 w-full" />
          ))}
        </div>
      ) : !logged ? (
        <EmptyState title="Nothing logged in this range">Vitamins and minerals add up here as you log foods with nutrient data.</EmptyState>
      ) : (
        <section className="flex flex-col gap-4" aria-label="Micronutrients vs targets">
          <div className="flex flex-col gap-1">
            <p className="text-body text-fg-1 num">{counts.low || counts.high ? [counts.low ? `${counts.low} low` : '', counts.high ? `${counts.high} high` : ''].filter(Boolean).join(' · ') : 'All on track'}</p>
            {coverage != null && coverage >= 60 && <p className="text-body-sm text-fg-3 num">Average per complete day. Based on foods with nutrient data: {Math.round(coverage)}% of calories in this range.</p>}
          </div>
          {coverage != null && coverage < 60 && (
            <Banner tone="info" title={`Only ${Math.round(coverage)}% of calories come from foods with nutrient data`}>
              Many logged foods have no micronutrient data, so these numbers run low. Database foods marked Verified have the most complete data.
            </Banner>
          )}
          <NutrientList rows={sorted} grouped={sort.by === 'group'} onOpen={(k) => void navigate({ to: '/nutrition/nutrients/$key', params: { key: k }, search: { range: range === '1d' ? '7d' : range, ...(search.date ? { date: search.date } : {}) } } as never)} />
          <TableScroll bleed className="max-md:hidden">
            <table className="w-full min-w-[560px] text-left">
              <thead className="sticky top-0 z-10 bg-canvas">
                <tr className="border-b border-line-1">
                  {(
                    [
                      ['name', 'Nutrient', false],
                      ['avg', 'Avg/day', true],
                      [null, 'Target', true],
                      ['pct', '% of target', false],
                    ] as const
                  ).map(([by, label, numeric], i) => (
                    <th key={label} scope="col" className={cn('h-9 pr-4 text-label font-medium whitespace-nowrap text-fg-3 last:pr-0', numeric && 'text-right', i === 0 && 'sticky left-0 bg-canvas', i === 3 && 'w-[40%]')} aria-sort={by && sort.by === by ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                      {by ? (
                        <button type="button" onClick={() => toggle(by)} className={cn('inline-flex items-center gap-1 rounded-xs hover:text-fg-1', sort.by === by && 'text-fg-1')}>
                          {label}
                          {sort.by === by && (sort.dir === 'asc' ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
                        </button>
                      ) : (
                        label
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="num text-body">
                {(sort.by === 'group' ? NUTRIENT_GROUPS : [null]).map((g) => {
                  const list = g ? sorted.filter((r) => r.group === g) : sorted;
                  if (!list.length) return null;
                  return (
                    <Fragment key={g ?? 'all'}>
                      {g && (
                        <tr>
                          <th colSpan={4} scope="colgroup" className="sticky left-0 h-11 pt-4 text-left align-bottom text-body-sm font-medium text-fg-2">
                            {g}
                          </th>
                        </tr>
                      )}
                      {list.map((r) => (
                        <NutrientTableRow key={r.key} r={r} onOpen={() => void navigate({ to: '/nutrition/nutrients/$key', params: { key: r.key }, search: { range: range === '1d' ? '7d' : range, ...(search.date ? { date: search.date } : {}) } } as never)} />
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </TableScroll>
        </section>
      )}
    </NutritionFrame>
  );
}

/** Phones: name, amount of target, thin bar and status word per row (a 4-column table doesn't fit). */
function NutrientList({ rows, grouped, onOpen }: { rows: NutrientRow[]; grouped: boolean; onOpen: (key: string) => void }) {
  return (
    <div className="flex flex-col gap-6 md:hidden">
      {(grouped ? NUTRIENT_GROUPS : [null]).map((g) => {
        const list = g ? rows.filter((r) => r.group === g) : rows;
        if (!list.length) return null;
        return (
          <section key={g ?? 'all'} aria-label={g ?? 'Nutrients'} className="flex flex-col">
            {g && <h3 className="pb-1 text-body-sm font-medium text-fg-2">{g}</h3>}
            <ul className="flex flex-col">
              {list.map((r) => {
                const pct = r.pct != null ? Math.round(r.pct * 100) : null;
                return (
                  <li key={r.key}>
                    <button type="button" onClick={() => onOpen(r.key)} className="flex w-full flex-col gap-1.5 border-b border-line-1 py-2.5 text-left">
                      <span className="flex w-full items-baseline justify-between gap-3">
                        <span className="text-body text-fg-1">{r.label}</span>
                        <span className="flex items-baseline gap-2 text-body-sm text-fg-2 num">
                          <span>
                            <span className="text-fg-1">{r.avg != null ? formatNutrient(r.key, r.avg) : '—'}</span>
                            {(r.target != null || r.max != null) && <span className="text-fg-3"> / {fmtGoal(r)}</span>}
                          </span>
                          <StatusMark status={r.status} />
                        </span>
                      </span>
                      {pct != null && <Meter value={Math.min(pct, 200)} max={100} target={100} size="xs" aria-label={`${r.label}: ${pct}% of ${r.limitOnly ? 'limit' : 'target'}`} />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function NutrientTableRow({ r, onOpen }: { r: NutrientRow; onOpen: () => void }) {
  const pct = r.pct != null ? Math.round(r.pct * 100) : null;
  return (
    <tr className="group h-11 cursor-pointer border-b border-line-1 transition-colors hover:bg-surface-1" onClick={onOpen}>
      <th scope="row" className="sticky left-0 bg-canvas pr-4 text-left font-normal group-hover:bg-surface-1">
        <Link to="/nutrition/nutrients/$key" params={{ key: r.key } as never} search={((p: Record<string, unknown>) => p) as never} onClick={(e) => { e.preventDefault(); onOpen(); }} className="inline-flex items-center gap-1 rounded-xs text-fg-1 hover:underline">
          {r.label}
        </Link>
      </th>
      <td className="pr-4 text-right whitespace-nowrap text-fg-1">{r.avg != null ? formatNutrient(r.key, r.avg) : <span className="text-fg-4">—</span>}</td>
      <td className="pr-4 text-right whitespace-nowrap text-fg-3">{fmtGoal(r)}</td>
      <td className="py-2 pr-1">
        <div className="flex items-center gap-3">
          {pct != null ? (
            <>
              <Meter value={Math.min(pct, 200)} max={100} target={100} className="min-w-16 flex-1" aria-label={`${r.label}: ${pct}% of ${r.limitOnly ? 'limit' : 'target'}`} />
              <span className="w-11 shrink-0 text-right text-body-sm text-fg-2">{pct}%</span>
              <span className="w-14 shrink-0">
                <StatusMark status={r.status} />
              </span>
            </>
          ) : (
            <span className="text-body-sm text-fg-4">{r.avg == null ? 'no data' : 'no target'}</span>
          )}
          <ChevronRight className="size-4 shrink-0 text-fg-4 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
        </div>
      </td>
    </tr>
  );
}

// ═════════════════════════ detail ═════════════════════════

const DETAIL_RANGES = NUTRIENT_RANGES.filter((r) => r.value !== '1d');

export function NutrientDetailPage() {
  const { key: rawKey } = detailApi.useParams() as { key: string };
  const search = detailApi.useSearch() as { range?: string; date?: string };
  const navigate = useNavigate();
  const key = (NUTRIENT_KEYS as readonly string[]).includes(rawKey) && rawKey !== 'kcal' ? (rawKey as NutrientKey) : null;
  const { today, range, days: span, from, to } = useRange(search, 7);
  const diary = useNutritionDiary(key ? from : undefined, to);
  const trend = useNutritionTrend(to, to);
  const actions = useDiaryActions();
  const [adding, setAdding] = useState<string | null>(null);

  const meta = key ? NUTRIENT_META[key] : null;
  const targets = trend.data?.targets ?? diary.days?.at(-1)?.targets ?? null;
  const goal = key ? goalFor(key, targets) : {};
  const custom = key ? !!targets?.micros?.[key]?.custom : false;
  const series = useMemo(() => (diary.days && today && key ? nutrientSeries(diary.days, key, today) : []), [diary.days, today, key]);
  const sources = useMemo(() => (diary.days && today && key ? topSources(diary.days, key, today) : []), [diary.days, today, key]);
  const rich = useMemo(() => (diary.days && key ? richFoods(diary.days, key) : []), [diary.days, key]);
  const counted = series.filter((p) => p.counted && p.value != null);
  const avg = counted.length ? counted.reduce((s, p) => s + p.value!, 0) / counted.length : null;
  const best = counted.reduce<(typeof counted)[number] | null>((b, p) => (!b || p.value! > b.value! ? p : b), null);
  const atTarget = goal.target != null ? counted.filter((p) => p.value! >= goal.target!).length : null;
  const underMax = goal.target == null && goal.max != null ? counted.filter((p) => p.value! <= goal.max!).length : null;

  if (!key || !meta) {
    return (
      <NutritionFrame title="Nutrient" back={{ to: '/nutrition/nutrients' }}>
        <EmptyState title="Unknown nutrient">That nutrient isn't tracked. Pick one from the list.</EmptyState>
      </NutritionFrame>
    );
  }

  const fmt = (v: number) => formatNutrient(key, v);
  const refs: RefLine[] = [
    ...(goal.target != null ? [{ id: 'target', name: 'target', tone: 'fg2' as const, dash: '4 4' }] : []),
    ...(goal.max != null ? [{ id: 'max', name: goal.target != null ? 'upper limit' : 'limit', tone: (goal.target != null ? 'fg4' : 'fg2') as 'fg4' | 'fg2', dash: '2 4', inDomain: goal.target == null }] : []),
  ];
  const points: DailyPoint[] = series.map((p) => ({ date: p.date, value: p.value, hollow: p.value != null && !p.counted, ...(p.avg7 != null ? { avg: p.avg7 } : {}), refs: { target: goal.target, max: goal.max } }));
  const eyebrow = [goal.target != null ? `Target ${fmt(goal.target)}/day` : null, goal.max != null ? `${goal.target != null ? 'upper limit' : 'stay under'} ${fmt(goal.max)}` : null].filter(Boolean).join(' · ') || 'No target set';
  const set = (patch: { range?: string }) => void navigate({ to: '.', search: (p: Record<string, unknown>) => ({ ...p, ...patch }), replace: true, resetScroll: false } as never);

  const relog = async (f: (typeof rich)[number]) => {
    if (!today) return;
    setAdding(f.foodId);
    try {
      await actions.addFood(f.food, { date: today, meal: mealNow(), ...defaultAmount({ ...f.food, lastUsed: undefined }) });
    } finally {
      setAdding(null);
    }
  };

  return (
    <NutritionFrame
      title={meta.label}
      eyebrow={
        <Tooltip content={custom ? 'Your own target (Targets)' : 'Default: US FDA Daily Value for adults; limits are the tolerable upper intake level or the FDA limit.'}>
          <span tabIndex={0} className="outline-none">
            {eyebrow}
          </span>
        </Tooltip>
      }
      breadcrumb={[{ label: 'Nutrients', link: { to: '/nutrition/nutrients', search: { range } } as never }]}
      back={{ to: '/nutrition/nutrients' }}
      toolbar={<Segmented aria-label="Range" size="sm" value={range} onValueChange={(r) => set({ range: r })} options={DETAIL_RANGES.map((r) => ({ value: r.value, label: r.label }))} />}
    >
      <ChartCard title="Daily intake" question={`Bars are each day's ${meta.label.toLowerCase()}; the line is your 7-day average over complete days.`}>
        {diary.isError && !diary.days ? (
          <InlineError onRetry={() => diary.refetch()} />
        ) : (
          <DailyBarsChart
            points={points}
            refs={refs}
            format={fmt}
            loading={!diary.days}
            height={240}
            ariaLabel={`${meta.label} per day, last ${span} days.${avg != null ? ` Average ${fmt(avg)}` : ''}${goal.target != null ? `, target ${fmt(goal.target)}` : ''}.`}
            summary={`${meta.label} per day over ${span} days.`}
            emptyHint="Log foods with nutrient data to see this nutrient over time."
            onDayClick={(date) => void navigate({ to: `/nutrition/day/${date}` } as never)}
            tableColumns={['Date', `${meta.label} ${meta.unit}`]}
            tableRow={(p) => [p.date, p.value != null ? fmt(p.value) : '—']}
            tooltip={(p) =>
              p.value == null
                ? [{ label: 'Nothing logged', value: '', muted: true }]
                : [
                    { label: meta.label, value: fmt(p.value), strong: true, hint: p.hollow ? 'in progress' : undefined },
                    ...(p.avg != null ? [{ label: '7-day avg', value: fmt(p.avg), swatch: { tone: 'accent' as const } }] : []),
                    ...(goal.target != null ? [{ label: 'Target', value: fmt(goal.target), hint: `${Math.round((p.value / goal.target) * 100)}%` }] : []),
                    ...(goal.max != null ? [{ label: goal.target != null ? 'Upper limit' : 'Limit', value: fmt(goal.max) }] : []),
                  ]
            }
          />
        )}
      </ChartCard>

      <StatRow columns={3}>
        <StatTile label="Avg/day" value={avg} format={fmt} hint={goal.target != null && avg != null ? `${Math.round((avg / goal.target) * 100)}% of target` : goal.max != null && avg != null ? `${Math.round((avg / goal.max) * 100)}% of limit` : 'complete days'} size="sm" />
        {atTarget != null ? (
          <StatTile label="Days at target" value={atTarget} format={(v) => String(v)} unit={`of ${counted.length}`} hint="complete days" size="sm" />
        ) : (
          <StatTile label="Days under limit" value={underMax} format={(v) => String(v)} unit={underMax != null ? `of ${counted.length}` : undefined} hint={underMax != null ? 'complete days' : 'no target set'} size="sm" />
        )}
        <StatTile label="Best day" value={best?.value ?? null} format={fmt} hint={best ? formatDateMedium(best.date) : 'no complete days'} size="sm" />
      </StatRow>

      <div className="grid gap-14 md:grid-cols-2 md:gap-10">
        <ChartCard title="Top sources" question={`Foods that supplied the most ${meta.label.toLowerCase()} in this range.`}>
          {!diary.days ? (
            <Skeleton className="h-40 w-full" />
          ) : sources.length === 0 ? (
            <p className="text-body-sm text-fg-3">No logged food in this range reports {meta.label.toLowerCase()}.</p>
          ) : (
            <ul className="flex flex-col">
              {sources.map((s) => (
                <li key={s.id} className="flex flex-col gap-1.5 py-2">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-body text-fg-1">
                      {s.name}
                      {s.brand && <span className="text-fg-3"> · {s.brand}</span>}
                    </span>
                    <span className="shrink-0 text-body-sm text-fg-2 num">
                      {fmt(s.perDay)}/day <span className="text-fg-3">· {Math.round(s.share * 100)}%</span>
                    </span>
                  </div>
                  <Meter value={s.share} max={1} size="xs" aria-label={`${s.name}: ${Math.round(s.share * 100)}% of ${meta.label.toLowerCase()}`} />
                </li>
              ))}
            </ul>
          )}
        </ChartCard>

        <ChartCard title={`Foods high in ${meta.label.toLowerCase()}`} question={`From foods you've logged before, by amount per serving. Add one to ${today ? MEAL_LABEL[mealNow()].toLowerCase() : 'today'} in one tap.`}>
          {!diary.days ? (
            <Skeleton className="h-40 w-full" />
          ) : rich.length === 0 ? (
            <p className="text-body-sm text-fg-3">None of your logged foods carry {meta.label.toLowerCase()} data yet.</p>
          ) : (
            <ul className="flex flex-col">
              {rich.map((f) => (
                <li key={f.foodId} className="flex items-center gap-3 border-b border-line-1 py-1.5 last:border-0">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body text-fg-1">{f.name}</span>
                    <span className="truncate text-body-sm text-fg-3 num">
                      {fmt(f.perServing)} per {f.servingLabel}
                    </span>
                  </div>
                  <IconButton label={`Add ${f.name} to today`} icon={<Plus />} size="sm" variant="ghost" disabled={adding === f.foodId} onClick={() => void relog(f)} />
                </li>
              ))}
            </ul>
          )}
        </ChartCard>
      </div>
    </NutritionFrame>
  );
}
