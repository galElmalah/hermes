/**
 * "This week" — the persistent progress widget in every page bar (rendered by PageHeader through
 * the shell's header accessory slot). Strava-style: this week so far vs last week UP TO THE SAME DAY
 * AND TIME, from GET /api/weeks/progress (`WeekProgress`; seeded from GET /today's `weekProgress`).
 *
 *   bar, ≥ 1400px   This week  32.4 km [▲ 12%]  4h 5m [▲ 8%]  5 sessions [+1]  ▁▃▅█
 *   bar, ≥ lg       This week  32.4 km [▲ 12%]  4h 5m [▲ 8%]
 *   bar, < lg       hidden — the page bars are full there (calendar paging, editor actions)
 *   hero (< lg)     Today's header shows it as a full-width strip under the status line
 *                   (`placement="hero"`): distance + time, sessions and the sparkline from 640px.
 *
 * Delta chips: arrow + number (sign carried by ▲ / ▼ or +/−), a ≤ 12 % status tint behind them
 * (good = up, serious = down), neutral "—" when last week had nothing yet; never colour alone.
 * Click / tap / Enter opens a popover with the cumulative chart, the full comparison table, the
 * per-sport block (opens on the athlete's main sport) and what is still planned. Esc closes.
 * Refreshes with every training invalidation (sync, activity and workout changes: key under
 * ['weeks']) and every 5 minutes (the "same time last week" cut-off moves with the clock).
 */
import { Popover as BasePopover } from '@base-ui/react/popover';
import { Link } from '@tanstack/react-router';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isoWeekOf } from '@cadence/core/time';
import type { Sport, WeekProgress } from '@cadence/core/domain';
import { useChartSize } from '@/charts/core/useChartSize';
import { api, ApiError, call } from '@/lib/api';
import { cn } from '@/lib/cn';
import { qk, queryClient } from '@/lib/query';
import { useWeekStart } from '@/lib/queries/shared';
import { useUnits, type UnitPrefs } from '@/lib/units';
import { links } from '@/shell/links';
import { SportGlyph } from '@/ui/domain/SportGlyph';
import { Segmented } from '@/ui/Segmented';
import { Skeleton } from '@/ui/Skeleton';
import { Tooltip } from '@/ui/Tooltip';
import { CumulativeChart, WeekBars } from './charts';
import {
  compareHint,
  COMPARE_HINT,
  countDelta,
  distanceOf,
  dominantSport,
  emptyText,
  isEmptyWeek,
  metricRows,
  pctDelta,
  plannedText,
  sportOrder,
  summaryLabel,
  timeText,
  weekRangeText,
  type DeltaView,
  type MetricRow,
} from './model';

export const weekProgressQuery = queryOptions({
  queryKey: qk.weeks.progress,
  queryFn: () => call(api.weeks.progress.$get({ query: {} })) as Promise<WeekProgress>,
  staleTime: 60_000,
  refetchInterval: 5 * 60_000,
  // GET /today carries the same object; use it while the dedicated request is in flight.
  placeholderData: () => queryClient.getQueryData<{ weekProgress?: WeekProgress | null }>(qk.today)?.weekProgress ?? undefined,
  retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2,
});

// ───────────────────────── delta chip ─────────────────────────

export function DeltaChip({ d, className }: { d: DeltaView; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded-xs px-1 text-label whitespace-nowrap num',
        d.tone === 'up' && 'bg-good/12 font-medium text-fg-1',
        d.tone === 'down' && 'bg-serious/12 text-fg-1',
        (d.tone === 'flat' || d.tone === 'none') && 'bg-surface-2 text-fg-3',
        className,
      )}
    >
      {d.arrow && (
        <span aria-hidden className={cn('text-[9px] leading-none', d.tone === 'up' ? 'text-good' : 'text-serious')}>
          {d.arrow}
        </span>
      )}
      <span aria-hidden>{d.value}</span>
      <span className="sr-only">{d.spoken}</span>
    </span>
  );
}

function Value({ value, unit }: { value: string; unit?: string }) {
  return (
    <span className="whitespace-nowrap num">
      <span className="text-body-sm font-medium text-fg-1">{value}</span>
      {unit && <span className="text-body-sm text-fg-3">{` ${unit}`}</span>}
    </span>
  );
}

// ───────────────────────── trigger ─────────────────────────

type Placement = 'bar' | 'hero';
/** Breakpoints of the optional parts per placement (the bar shares its row with page controls). */
const PART: Record<Placement, { sessions: string; spark: string }> = {
  bar: { sessions: 'max-[1400px]:hidden', spark: 'max-[1400px]:hidden' },
  hero: { sessions: 'max-sm:hidden', spark: 'max-sm:hidden ml-auto' },
};

function TriggerContent({ wp, units, placement }: { wp: WeekProgress; units: UnitPrefs; placement: Placement }) {
  if (isEmptyWeek(wp))
    return (
      <>
        <span className="text-label text-fg-3">This week</span>
        <span className="truncate text-body-sm text-fg-2">No activities yet</span>
      </>
    );
  const d = distanceOf(wp.current.distanceM, units);
  const hasDistance = wp.current.distanceM > 0 || wp.previousToDate.distanceM > 0;
  return (
    <>
      <span className="text-label text-fg-3">This week</span>
      {hasDistance ? (
        <span className="flex items-center gap-1.5">
          <Value value={d.value} unit={d.unit} />
          <DeltaChip d={pctDelta(wp.change.distancePct)} />
        </span>
      ) : (
        <span className="flex items-center gap-1.5">
          <Value value={timeText(wp.current.movingSec)} />
          <DeltaChip d={pctDelta(wp.change.movingPct)} />
        </span>
      )}
      {hasDistance && (
        <span className="flex items-center gap-1.5">
          <Value value={timeText(wp.current.movingSec)} />
          <DeltaChip d={pctDelta(wp.change.movingPct)} />
        </span>
      )}
      <span className={cn('flex items-center gap-1.5', PART[placement].sessions)}>
        <Value value={String(wp.current.sessions)} unit={wp.current.sessions === 1 ? 'session' : 'sessions'} />
        <DeltaChip d={countDelta(wp.change.sessionsDelta)} />
      </span>
      <WeekBars wp={wp} className={PART[placement].spark} />
    </>
  );
}

const triggerCls =
  'group/wp flex h-8 min-w-0 shrink items-center gap-2.5 rounded-md bg-surface-1 px-2.5 outline-none transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-[popup-open]:bg-surface-2';

const heroCls = '!h-10 w-full !rounded-lg !px-3';

export function WeekProgressWidget({ className, placement = 'bar' }: { className?: string; placement?: Placement }) {
  const units = useUnits();
  const q = useQuery(weekProgressQuery);
  const [open, setOpen] = useState(false);
  const wp = q.data;

  if (q.isPending && !wp)
    return (
      <div className={cn(triggerCls, placement === 'hero' && heroCls, 'pointer-events-none', className)} aria-hidden>
        <Skeleton className="h-3 w-14" />
        <Skeleton className="h-3.5 w-20" />
        <Skeleton className="h-3.5 w-16" />
        <Skeleton className={cn('h-3.5 w-20', PART[placement].sessions)} />
      </div>
    );
  // Quiet on failure: the header is not the place for an error (the pages show their own).
  if (!wp) return null;

  return (
    <BasePopover.Root open={open} onOpenChange={setOpen}>
      <Tooltip content={COMPARE_HINT} side="bottom" disabled={open}>
        <BasePopover.Trigger className={cn(triggerCls, placement === 'hero' && heroCls, className)} aria-label={summaryLabel(wp, units)} data-week-progress>
          <TriggerContent wp={wp} units={units} placement={placement} />
        </BasePopover.Trigger>
      </Tooltip>
      <BasePopover.Portal>
        <BasePopover.Positioner side="bottom" align={placement === 'hero' ? 'start' : 'end'} sideOffset={8} collisionPadding={12} className="z-(--z-popover)">
          <BasePopover.Popup className="ui-popup max-h-(--available-height) w-[26rem] max-w-[calc(var(--available-width))] overflow-y-auto overscroll-contain rounded-lg p-4 outline-none max-sm:p-3.5">
            <WeekProgressDetails wp={wp} units={units} />
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

// ───────────────────────── popover ─────────────────────────

function Table({ rows, full, caption }: { rows: MetricRow[]; full: boolean; caption: string }) {
  return (
    <table className="w-full table-fixed border-collapse text-body-sm num">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="text-left text-label text-fg-3 [&>th]:pb-1.5 [&>th]:align-bottom [&>th]:font-normal">
          <th scope="col" className="w-[30%]">
            <span className="sr-only">Metric</span>
          </th>
          <th scope="col" className="text-right">
            This week
          </th>
          <th scope="col" className="w-[19%] text-right">
            Change
          </th>
          <th scope="col" className="text-right">
            Last week by now
          </th>
          {full && (
            <th scope="col" className="text-right max-sm:hidden">
              Last week total
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="border-t border-line-1 [&>td]:py-1.5">
            <th scope="row" className="text-left font-normal text-fg-2">
              {r.label}
            </th>
            <td className="text-right font-medium whitespace-nowrap text-fg-1">{r.current}</td>
            <td className="text-right">
              <DeltaChip d={r.delta} />
            </td>
            <td className="text-right whitespace-nowrap text-fg-2">{r.previousToDate}</td>
            {full && <td className="text-right whitespace-nowrap text-fg-3 max-sm:hidden">{r.previousFull}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SportBlock({ wp, units }: { wp: WeekProgress; units: UnitPrefs }) {
  const order = sportOrder(wp.bySport);
  const [sport, setSport] = useState<Sport | null>(() => dominantSport(wp.bySport));
  useEffect(() => {
    if (!sport || !wp.bySport.some((s) => s.sport === sport)) setSport(dominantSport(wp.bySport));
  }, [wp.bySport, sport]);
  if (order.length < 2 || !sport) return null;
  const s = wp.bySport.find((x) => x.sport === sport) ?? wp.bySport[0]!;
  return (
    <section className="flex flex-col gap-2" aria-label="By sport">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 className="text-label font-medium text-fg-2">By sport</h3>
        <Segmented
          aria-label="Sport"
          size="sm"
          value={sport}
          onValueChange={setSport}
          options={order.map((o) => ({ value: o.sport, label: o.label, icon: <SportGlyph sport={o.sport} size={14} /> }))}
        />
      </div>
      <Table rows={metricRows(s.current, s.previousToDate, s.change, units, null, s.sport)} full={false} caption={`${s.sport}: this week against last week by now`} />
    </section>
  );
}

export function WeekProgressDetails({ wp, units }: { wp: WeekProgress; units: UnitPrefs }) {
  const ws = useWeekStart();
  const [chartRef, size] = useChartSize();
  const empty = isEmptyWeek(wp);
  const hasDistance = wp.days.some((d) => d.distanceM > 0) || wp.previousDays.some((d) => d.distanceM > 0);
  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-1">
        <BasePopover.Title className="flex items-baseline gap-2 text-title-3 text-fg-1">
          This week <span className="text-body-sm font-normal text-fg-3">{weekRangeText(wp)}</span>
        </BasePopover.Title>
        <BasePopover.Description className="text-label text-fg-3">{compareHint(wp)}</BasePopover.Description>
      </header>

      {empty && <p className="text-body-sm text-fg-2">{emptyText(wp, units)}</p>}

      {hasDistance && (
        <section className="flex flex-col gap-1" aria-label="Cumulative distance">
          <h3 className="text-label font-medium text-fg-2">Distance so far</h3>
          <div ref={chartRef} className="min-h-[148px]">
            {size.width > 0 && <CumulativeChart wp={wp} units={units} width={size.width} />}
          </div>
        </section>
      )}

      <section aria-label="All sports">
        <Table rows={metricRows(wp.current, wp.previousToDate, wp.change, units, wp.previousFull)} full caption="All sports: this week against last week by now and last week's total" />
      </section>

      <SportBlock wp={wp} units={units} />

      <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line-1 pt-3 text-label">
        <span className="text-fg-2">{plannedText(wp.planned, units)}</span>
        <Link {...links.week(isoWeekOf(wp.weekStart, ws))} className="inline-flex items-center gap-1 rounded-xs text-fg-2 outline-none transition-colors hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-focus">
          Weekly review <ArrowRight className="size-3" aria-hidden />
        </Link>
      </footer>
    </div>
  );
}
