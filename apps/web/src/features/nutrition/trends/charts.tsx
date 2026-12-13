/**
 * Nutrition charts (UX spec §6.2, §6.3, §6.5, §7), built on the chart kit's core (ChartFrame,
 * hover sync, pointer, tooltip, end labels) so they read like the rest of Hermes:
 *  - DailyBarsChart: daily bars (neutral) + a 7-day average line (accent, the hero series) +
 *    dashed reference step lines (target, budget, upper limit). Intake vs target, nutrient detail.
 *  - MacroSplitChart: weekly macro energy share (100 % stacked) or grouped grams with target ticks.
 *  - EnergyBalanceChart: two panels on one time axis (never two y-scales on one plot): the weight
 *    trend vs the weight the logged balance predicts, and the weekly average daily balance bars.
 */
import type { LocalDate } from '@cadence/core';
import { scaleLinear } from 'd3-scale';
import { curveMonotoneX, line } from 'd3-shape';
import { useCallback, useId, useMemo, useRef, type ReactNode } from 'react';
import {
  ChartDefs,
  ChartFrame,
  ChartTooltip,
  CrosshairDot,
  CrosshairRule,
  EndLabelRow,
  EndLabels,
  Reveal,
  T,
  TooltipBody,
  dateMs,
  dateTicks,
  fmtDayLong,
  fmtMonthDay,
  thinTicks,
  useChartDefs,
  useChartPointer,
  useChartSize,
  useHoverSync,
  useHoverValue,
  type HoverSync,
} from '@/charts';
import { TXT } from '@/charts/core/tokens';
import type { TooltipRow } from '@/charts/core/Tooltip';
import { fmtKcalAxis, weightAxis, type WeekBucket } from './logic';

type Tone = 'fg2' | 'fg3' | 'fg4';
const toneVar: Record<Tone, string> = { fg2: T.fg2, fg3: T.fg3, fg4: T.fg4 };

/** A bar anchored at the baseline with 4px (or narrower) rounded data-end. Negative bars round the bottom. */
function barPath(x: number, w: number, base: number, end: number, rMax = 4): string {
  const h = Math.abs(end - base);
  if (h < 0.5 || w <= 0) return '';
  const r = Math.max(0, Math.min(rMax, w / 2, h));
  if (end < base) {
    // grows up
    return `M${x},${base}V${end + r}Q${x},${end} ${x + r},${end}H${x + w - r}Q${x + w},${end} ${x + w},${end + r}V${base}Z`;
  }
  return `M${x},${base}V${end - r}Q${x},${end} ${x + r},${end}H${x + w - r}Q${x + w},${end} ${x + w},${end - r}V${base}Z`;
}

function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const t = scaleLinear().domain([0, v]).nice(4).domain()[1]!;
  return t;
}

// ═════════════════════════ daily bars + average + reference lines ═════════════════════════

export interface DailyPoint {
  date: LocalDate;
  /** null = nothing logged (no bar, a gap in the average). */
  value: number | null;
  /** Logged but not counted (marked incomplete / today in progress): hollow bar. */
  hollow?: boolean;
  avg?: number;
  refs?: Record<string, number | undefined>;
}

export interface RefLine {
  id: string;
  name: string;
  tone: Tone;
  dash?: string;
  /** 'step' (default): a dashed step line · 'ticks': a short tick over each day (for noisy per-day values). */
  kind?: 'step' | 'ticks';
  /** Let this line stretch the y-scale (default true). Ticks beyond the top are clipped. */
  inDomain?: boolean;
}

export interface DailyBarsChartProps {
  points: DailyPoint[];
  refs?: RefLine[];
  /** End-label name of the average line. */
  avgName?: string;
  format: (v: number) => string;
  /** Tooltip rows for a day (the title is the date). */
  tooltip: (p: DailyPoint) => TooltipRow[];
  ariaLabel: string;
  summary: string;
  tableColumns: string[];
  tableRow: (p: DailyPoint) => (string | number)[];
  onDayClick?: (date: LocalDate) => void;
  sync?: HoverSync<LocalDate>;
  height?: number;
  loading?: boolean;
  emptyHint?: string;
}

export function DailyBarsChart(props: DailyBarsChartProps) {
  const { points, loading, height = 240, summary, emptyHint } = props;
  const [ref, size] = useChartSize<HTMLDivElement>();
  return (
    <ChartFrame
      summary={summary}
      loading={loading}
      empty={!points.some((p) => p.value != null)}
      emptyTitle="Nothing logged in this range"
      emptyHint={emptyHint}
      height={height}
      table={{ caption: props.ariaLabel, columns: props.tableColumns, rows: points.filter((p) => p.value != null).map(props.tableRow) }}
    >
      <div ref={ref} className="w-full">
        {size.width > 0 && <DailyInner {...props} height={height} width={size.width} />}
      </div>
    </ChartFrame>
  );
}

function stepPath(points: DailyPoint[], id: string, X: (i: number) => number, half: number, Y: (v: number) => number): string {
  let d = '';
  let prev: number | undefined;
  points.forEach((p, i) => {
    const v = p.refs?.[id];
    if (v == null) {
      prev = undefined;
      return;
    }
    const x0 = X(i) - half;
    const x1 = X(i) + half;
    if (prev == null) d += `M${x0},${Y(v)}`;
    else if (prev !== v) d += `V${Y(v)}`;
    d += `H${x1}`;
    prev = v;
  });
  return d;
}

function DailyInner({ points, refs = [], avgName = '7-day avg', format, tooltip, ariaLabel, onDayClick, sync: ext, height = 240, width }: DailyBarsChartProps & { width: number }) {
  const defs = useChartDefs();
  const id = useId();
  const sync = useHoverSync<LocalDate>(ext);
  const compact = width < 520;
  const L = { left: 44, right: compact ? 8 : 128, top: 12, bottom: 28 };
  const plotW = Math.max(10, width - L.left - L.right);
  const plotH = Math.max(40, height - L.top - L.bottom);
  const n = points.length;
  const step = plotW / Math.max(1, n);
  const X = useCallback((i: number) => L.left + step * (i + 0.5), [L.left, step]);
  const barW = Math.max(1, Math.min(18, step * (step > 6 ? 0.66 : 0.8)));

  let max = 0;
  for (const p of points) {
    max = Math.max(max, p.value ?? 0, p.avg ?? 0);
    for (const r of refs) if (r.inDomain !== false) max = Math.max(max, p.refs?.[r.id] ?? 0);
  }
  const hi = niceMax(max * 1.06);
  const bot = L.top + plotH;
  const Y = (v: number) => bot - (v / hi) * plotH;
  const ticks = scaleLinear().domain([0, hi]).ticks(3).filter((v) => v > 0 && Y(v) > L.top - 1);

  const avgPath =
    line<DailyPoint>()
      .defined((p) => p.avg != null)
      .x((_, i) => X(i))
      .y((p) => Y(p.avg!))
      .curve(curveMonotoneX)(points) ?? '';

  const keys = useMemo(() => points.map((p) => p.date), [points]);
  const keyAt = useCallback(
    (x: number) => {
      if (x < L.left - 4 || x > L.left + plotW + 4) return null;
      const i = Math.max(0, Math.min(n - 1, Math.floor((x - L.left) / step)));
      return keys[i] ?? null;
    },
    [L.left, plotW, n, step, keys],
  );
  const svgRef = useRef<SVGSVGElement>(null);
  const { handlers, live, anchor } = useChartPointer<LocalDate>({
    keys,
    keyAt,
    sync,
    id,
    initialKey: keys[keys.length - 1],
    onActivate: onDayClick,
    describe: (k) => {
      const p = points[keys.indexOf(k)]!;
      return `${fmtDayLong(k)}: ${p.value != null ? format(p.value) : 'nothing logged'}`;
    },
  });

  const ms = useMemo(() => points.map((p) => dateMs(p.date)), [points]);
  const xFromMs = useCallback((t: number) => (ms.length ? X(Math.round((t - ms[0]!) / 86_400_000)) : 0), [ms, X]);
  // short ranges: a label per day (thinned); longer: the kit's weekly / monthly ticks
  const xTicks = !ms.length
    ? []
    : n <= 16
      ? thinTicks(points.map((p, i) => ({ key: p.date, pos: X(i), label: fmtMonthDay(p.date) })), 12)
      : thinTicks(dateTicks(xFromMs, ms[0]!, ms[ms.length - 1]!, plotW));

  const lastAvgIdx = points.map((p) => p.avg != null).lastIndexOf(true);
  const ends = [
    ...(lastAvgIdx >= 0 ? [{ id: 'avg', y: Y(points[lastAvgIdx]!.avg!), value: format(points[lastAvgIdx]!.avg!), name: avgName, tone: 'accent' as const }] : []),
    ...refs.filter((r) => r.kind !== 'ticks').flatMap((r) => {
      const last = [...points].reverse().find((p) => p.refs?.[r.id] != null);
      return last && last.refs![r.id]! <= hi ? [{ id: r.id, y: Y(last.refs![r.id]!), value: format(last.refs![r.id]!), name: r.name, tone: r.tone, dashed: true }] : [];
    }),
  ];

  return (
    <div className="relative">
      {compact && ends.length > 0 && (
        <div className="mb-2">
          <EndLabelRow labels={ends} />
        </div>
      )}
      <svg
        ref={svgRef}
        width={width}
        height={height}
        className="block touch-pan-y select-none overflow-visible rounded-xs focus-visible:outline-offset-4"
        style={{ cursor: onDayClick ? 'pointer' : undefined }}
        role="group"
        aria-roledescription="chart"
        aria-label={ariaLabel}
        tabIndex={0}
        {...handlers}
      >
        <ChartDefs ids={defs} />
        {ticks.map((v) => (
          <g key={v} aria-hidden>
            <line x1={L.left} x2={L.left + plotW} y1={Y(v)} y2={Y(v)} style={{ stroke: T.line1 }} shapeRendering="crispEdges" />
            <text x={L.left - 10} y={Y(v)} textAnchor="end" dominantBaseline="central" style={{ ...TXT, fill: T.fg3 }}>
              {format(v).replace(/\s.*$/, '')}
            </text>
          </g>
        ))}
        <line x1={L.left} x2={L.left + plotW} y1={bot} y2={bot} style={{ stroke: T.line2 }} shapeRendering="crispEdges" aria-hidden />
        <g aria-hidden>
          {points.map((p, i) =>
            p.value == null || p.value <= 0 ? null : p.hollow ? (
              <path key={p.date} d={barPath(X(i) - barW / 2 + 0.5, barW - 1, bot, Y(p.value) + 0.5, 3)} style={{ fill: 'none', stroke: T.fg3, strokeWidth: 1 }} />
            ) : (
              <path key={p.date} d={barPath(X(i) - barW / 2, barW, bot, Y(p.value), 3)} style={{ fill: T.fg4 }} />
            ),
          )}
        </g>
        {refs.map((r) =>
          r.kind === 'ticks' ? (
            <g key={r.id} aria-hidden>
              {points.map((p, i) => {
                const v = p.refs?.[r.id];
                if (v == null || Y(v) < L.top) return null;
                return <line key={p.date} x1={X(i) - barW / 2 - 1} x2={X(i) + barW / 2 + 1} y1={Y(v)} y2={Y(v)} strokeLinecap="round" style={{ stroke: toneVar[r.tone], strokeWidth: 1.5 }} />;
              })}
            </g>
          ) : (
            <path key={r.id} d={stepPath(points.map((p) => ((p.refs?.[r.id] ?? 0) > hi ? { ...p, refs: { ...p.refs, [r.id]: undefined } } : p)), r.id, X, step / 2, Y)} fill="none" strokeLinecap="round" aria-hidden style={{ stroke: toneVar[r.tone], strokeWidth: 1.25, strokeDasharray: r.dash ?? '4 4' }} />
          ),
        )}
        <Reveal id={defs.id('avg')} x={L.left} y={L.top - 4} width={plotW} height={plotH + 8}>
          <path d={avgPath} fill="none" strokeLinecap="round" strokeLinejoin="round" style={{ stroke: T.accent, strokeWidth: 2 }} />
        </Reveal>
        {!compact && <EndLabels labels={ends} x={L.left + plotW + 8} top={L.top} bottom={bot} />}
        <g aria-hidden>
          {xTicks.map((t) => (
            <text key={t.key} x={t.pos} y={height - 14} textAnchor="middle" dominantBaseline="hanging" style={{ ...TXT, fill: t.strong ? T.fg2 : T.fg3 }}>
              {t.label}
            </text>
          ))}
        </g>
        <DailyOverlay sync={sync} keys={keys} points={points} X={X} Y={Y} barW={barW} top={L.top} bot={bot} />
      </svg>
      <DailyTip sync={sync} keys={keys} points={points} X={X} width={width} anchor={anchor} boundsRef={svgRef} tooltip={tooltip} />
      <span className="sr-only" aria-live="polite">
        {live}
      </span>
    </div>
  );
}

function DailyOverlay({ sync, keys, points, X, Y, barW, top, bot }: { sync: HoverSync<LocalDate>; keys: LocalDate[]; points: DailyPoint[]; X: (i: number) => number; Y: (v: number) => number; barW: number; top: number; bot: number }) {
  const k = useHoverValue(sync);
  const i = k == null ? -1 : keys.indexOf(k);
  if (i < 0) return null;
  const p = points[i]!;
  const x = X(i);
  return (
    <g pointerEvents="none">
      <CrosshairRule x={Math.round(x) + 0.5} y0={top} y1={bot} />
      {p.value != null && p.value > 0 && !p.hollow && <path d={barPath(x - barW / 2, barW, bot, Y(p.value), 3)} style={{ fill: T.fg2 }} />}
      {p.avg != null && <CrosshairDot x={x} y={Y(p.avg)} tone="accent" />}
    </g>
  );
}

function DailyTip({ sync, keys, points, X, width, anchor, boundsRef, tooltip }: { sync: HoverSync<LocalDate>; keys: LocalDate[]; points: DailyPoint[]; X: (i: number) => number; width: number; anchor: ReturnType<typeof useChartPointer>['anchor']; boundsRef: React.RefObject<SVGSVGElement | null>; tooltip: (p: DailyPoint) => TooltipRow[] }) {
  const k = useHoverValue(sync);
  const i = k == null ? -1 : keys.indexOf(k);
  const p = points[Math.max(0, i)];
  return (
    <ChartTooltip x={X(Math.max(0, i))} y={8} containerWidth={width} visible={i >= 0} anchor={anchor} boundsRef={boundsRef}>
      <TooltipBody title={k ? fmtDayLong(k) : ''} rows={p ? tooltip(p) : []} />
    </ChartTooltip>
  );
}

// ═════════════════════════ macro split (weekly) ═════════════════════════

export type MacroMode = 'pct' | 'grams';
export const MACROS = [
  { key: 'protein', label: 'Protein', color: 'var(--color-macro-protein)', g: 'proteinG' },
  { key: 'carbs', label: 'Carbs', color: 'var(--color-macro-carbs)', g: 'carbsG' },
  { key: 'fat', label: 'Fat', color: 'var(--color-macro-fat)', g: 'fatG' },
] as const;

export function MacroLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1" aria-hidden>
      {MACROS.map((m) => (
        <span key={m.key} className="inline-flex items-center gap-1.5 text-label text-fg-2">
          <span className="size-2 rounded-[2px]" style={{ background: m.color }} />
          {m.label}
        </span>
      ))}
    </div>
  );
}

export interface MacroSplitChartProps {
  weeks: WeekBucket[];
  mode: MacroMode;
  targets?: { proteinG?: number; carbsG?: number; fatG?: number };
  height?: number;
  loading?: boolean;
}

export function MacroSplitChart(props: MacroSplitChartProps) {
  const { weeks, loading, height = 200, mode } = props;
  const [ref, size] = useChartSize<HTMLDivElement>();
  const withData = weeks.filter((w) => w.pct);
  const last = withData.at(-1);
  return (
    <ChartFrame
      summary={last?.pct ? `Macro split by week. Latest week: protein ${Math.round(last.pct.protein * 100)}%, carbs ${Math.round(last.pct.carbs * 100)}%, fat ${Math.round(last.pct.fat * 100)}% of calories.` : 'Macro split: no data'}
      loading={loading}
      empty={!withData.length}
      emptyTitle="No macros logged in this range"
      height={height}
      table={{
        caption: mode === 'pct' ? 'Share of calories by week' : 'Average grams per day by week',
        columns: ['Week of', 'Protein', 'Carbs', 'Fat'],
        rows: withData.map((w) => (mode === 'pct' ? [w.start, `${Math.round(w.pct!.protein * 100)}%`, `${Math.round(w.pct!.carbs * 100)}%`, `${Math.round(w.pct!.fat * 100)}%`] : [w.start, `${Math.round(w.proteinG)} g`, `${Math.round(w.carbsG)} g`, `${Math.round(w.fatG)} g`])),
      }}
    >
      <div ref={ref} className="w-full">
        {size.width > 0 && <MacroInner {...props} height={height} width={size.width} />}
      </div>
    </ChartFrame>
  );
}

function MacroInner({ weeks, mode, targets, height = 200, width }: MacroSplitChartProps & { width: number }) {
  const id = useId();
  const sync = useHoverSync<LocalDate>();
  const compact = width < 520;
  const L = { left: 44, right: compact || mode === 'grams' ? 8 : 104, top: 10, bottom: 28 };
  const plotW = Math.max(10, width - L.left - L.right);
  const plotH = Math.max(40, height - L.top - L.bottom);
  const n = weeks.length;
  const step = plotW / Math.max(1, n);
  const bot = L.top + plotH;
  const X = (i: number) => L.left + step * i;
  const groupW = Math.min(56, step * 0.7);
  const gx = (i: number) => X(i) + (step - groupW) / 2;

  const gMax = mode === 'grams' ? niceMax(Math.max(1, ...weeks.flatMap((w) => [w.proteinG, w.carbsG, w.fatG]), targets?.proteinG ?? 0, targets?.carbsG ?? 0, targets?.fatG ?? 0) * 1.05) : 1;
  const Y = (v: number) => bot - (v / gMax) * plotH;
  const ticks = mode === 'pct' ? [0.5, 1] : scaleLinear().domain([0, gMax]).ticks(3).filter((v) => v > 0);

  const keys = useMemo(() => weeks.map((w) => w.start), [weeks]);
  const keyAt = useCallback((x: number) => (x < L.left || x > L.left + plotW ? null : (keys[Math.max(0, Math.min(n - 1, Math.floor((x - L.left) / step)))] ?? null)), [L.left, plotW, keys, n, step]);
  const svgRef = useRef<SVGSVGElement>(null);
  const { handlers, live, anchor } = useChartPointer<LocalDate>({
    keys,
    keyAt,
    sync,
    id,
    initialKey: keys[keys.length - 1],
    describe: (k) => {
      const w = weeks[keys.indexOf(k)]!;
      return w.pct ? `Week of ${fmtMonthDay(k)}: protein ${Math.round(w.proteinG)} grams, carbs ${Math.round(w.carbsG)} grams, fat ${Math.round(w.fatG)} grams` : `Week of ${fmtMonthDay(k)}: nothing logged`;
    },
  });

  const GAP = 2;
  const lastIdx = weeks.map((w) => !!w.pct).lastIndexOf(true);
  const lastW = lastIdx >= 0 ? weeks[lastIdx]! : null;
  const ends =
    mode === 'pct' && lastW?.pct
      ? (() => {
          let acc = 0;
          return MACROS.map((m) => {
            const v = lastW.pct![m.key];
            const mid = acc + v / 2;
            acc += v;
            return { id: m.key, y: Y(mid), value: `${Math.round(v * 100)}%`, name: m.label, tone: 'fg2' as const, color: m.color };
          });
        })()
      : [];

  return (
    <div className="relative">
      <div className="mb-3">
        <MacroLegend />
      </div>
      <svg ref={svgRef} width={width} height={height} className="block touch-pan-y select-none overflow-visible rounded-xs focus-visible:outline-offset-4" role="group" aria-roledescription="chart" aria-label={mode === 'pct' ? 'Macro share of calories by week' : 'Average daily grams of each macro by week'} tabIndex={0} {...handlers}>
        {ticks.map((v) => (
          <g key={v} aria-hidden>
            <line x1={L.left} x2={L.left + plotW} y1={Y(v)} y2={Y(v)} style={{ stroke: T.line1 }} shapeRendering="crispEdges" />
            <text x={L.left - 10} y={Y(v)} textAnchor="end" dominantBaseline="central" style={{ ...TXT, fill: T.fg3 }}>
              {mode === 'pct' ? `${Math.round(v * 100)}%` : `${v} g`}
            </text>
          </g>
        ))}
        <line x1={L.left} x2={L.left + plotW} y1={bot} y2={bot} style={{ stroke: T.line2 }} shapeRendering="crispEdges" aria-hidden />
        <g aria-hidden>
          {weeks.map((w, i) => {
            if (!w.pct) return null;
            if (mode === 'pct') {
              let acc = 0;
              return (
                <g key={w.start}>
                  {MACROS.map((m, j) => {
                    const v = w.pct![m.key];
                    const y0 = Y(acc);
                    acc += v;
                    const y1 = Y(acc);
                    const top = j === MACROS.length - 1;
                    const h = Math.max(0, y0 - y1 - (top ? 0 : GAP));
                    if (h < 0.5) return null;
                    return top ? <path key={m.key} d={barPath(gx(i), groupW, y0, y0 - h, 4)} style={{ fill: m.color }} /> : <rect key={m.key} x={gx(i)} y={y0 - h} width={groupW} height={h} style={{ fill: m.color }} />;
                  })}
                </g>
              );
            }
            const bw = Math.max(2, (groupW - GAP * 2) / 3);
            return (
              <g key={w.start}>
                {MACROS.map((m, j) => (
                  <path key={m.key} d={barPath(gx(i) + j * (bw + GAP), bw, bot, Y(w[m.g]), 3)} style={{ fill: m.color }} />
                ))}
              </g>
            );
          })}
        </g>
        {mode === 'grams' &&
          targets &&
          MACROS.map((m) => {
            const t = targets[m.g];
            if (t == null) return null;
            return <line key={m.key} x1={L.left} x2={L.left + plotW} y1={Y(t)} y2={Y(t)} aria-hidden style={{ stroke: m.color, strokeDasharray: '2 4', strokeWidth: 1.25, opacity: 0.9 }} />;
          })}
        {!compact && ends.length > 0 && <EndLabels labels={ends} x={L.left + plotW + 8} top={L.top} bottom={bot} />}
        <g aria-hidden>
          {weeks.map((w, i) =>
            n <= 14 || i % Math.ceil(n / 12) === 0 ? (
              <text key={w.start} x={gx(i) + groupW / 2} y={height - 14} textAnchor="middle" dominantBaseline="hanging" style={{ ...TXT, fill: T.fg3 }}>
                {fmtMonthDay(w.start)}
              </text>
            ) : null,
          )}
        </g>
        <WeekHighlight sync={sync} keys={keys} x={(i) => gx(i)} w={groupW} top={L.top} bot={bot} />
      </svg>
      <MacroTip sync={sync} keys={keys} weeks={weeks} x={(i) => gx(i) + groupW / 2} width={width} anchor={anchor} boundsRef={svgRef} targets={targets} />
      <span className="sr-only" aria-live="polite">
        {live}
      </span>
    </div>
  );
}

function WeekHighlight({ sync, keys, x, w, top, bot }: { sync: HoverSync<LocalDate>; keys: LocalDate[]; x: (i: number) => number; w: number; top: number; bot: number }) {
  const k = useHoverValue(sync);
  const i = k == null ? -1 : keys.indexOf(k);
  if (i < 0) return null;
  return <rect x={x(i) - 4} y={top} width={w + 8} height={bot - top} rx={4} pointerEvents="none" style={{ fill: T.fg1, opacity: 0.05 }} />;
}

function MacroTip({ sync, keys, weeks, x, width, anchor, boundsRef, targets }: { sync: HoverSync<LocalDate>; keys: LocalDate[]; weeks: WeekBucket[]; x: (i: number) => number; width: number; anchor: ReturnType<typeof useChartPointer>['anchor']; boundsRef: React.RefObject<SVGSVGElement | null>; targets?: MacroSplitChartProps['targets'] }) {
  const k = useHoverValue(sync);
  const i = k == null ? -1 : keys.indexOf(k);
  const w = weeks[Math.max(0, i)];
  const rows: TooltipRow[] = w?.pct
    ? MACROS.map((m) => ({
        label: m.label,
        value: `${Math.round(w[m.g])} g`,
        hint: `${Math.round(w.pct![m.key] * 100)}%${targets?.[m.g] != null ? ` · target ${Math.round(targets[m.g]!)} g` : ''}`,
        swatch: { tone: 'fg2', kind: 'bar', fill: m.color },
      }))
    : [{ label: 'Nothing logged', value: '', muted: true }];
  return (
    <ChartTooltip x={x(Math.max(0, i))} y={8} containerWidth={width} visible={i >= 0} anchor={anchor} boundsRef={boundsRef}>
      <TooltipBody title={w ? `Week of ${fmtMonthDay(w.start)}${w.days ? ` · ${w.days} day${w.days === 1 ? '' : 's'}` : ''}` : ''} rows={rows} />
    </ChartTooltip>
  );
}

// ═════════════════════════ energy balance vs weight ═════════════════════════

export interface BalanceDay {
  date: LocalDate;
  trendKg?: number;
  predictedKg?: number;
}

export interface EnergyBalanceChartProps {
  days: BalanceDay[];
  weeks: WeekBucket[];
  formatKg: (kg: number) => string;
  /** kg → display unit number for the axis. */
  toDisplay: (kg: number) => number;
  /** Display unit for the panel title ("kg" / "lb"). */
  unit?: string;
  sync?: HoverSync<LocalDate>;
  loading?: boolean;
  weightHeight?: number;
  balanceHeight?: number;
}

export function EnergyBalanceChart(props: EnergyBalanceChartProps) {
  const { days, weeks, loading, weightHeight = 180, balanceHeight = 120, formatKg } = props;
  const [ref, size] = useChartSize<HTMLDivElement>();
  const hasWeight = days.filter((d) => d.trendKg != null).length >= 2;
  const hasBalance = weeks.some((w) => w.balanceKcal != null);
  const last = [...days].reverse().find((d) => d.trendKg != null);
  return (
    <ChartFrame
      summary={last?.trendKg != null ? `Weight trend ${formatKg(last.trendKg)}${last.predictedKg != null ? `, predicted from logged intake ${formatKg(last.predictedKg)}` : ''}.` : 'Energy balance: not enough data'}
      loading={loading}
      empty={!hasWeight && !hasBalance}
      emptyTitle="Not enough data yet"
      emptyHint="Log food and weigh in for two weeks to compare your deficit with the scale."
      height={weightHeight + balanceHeight + 52}
      table={{
        caption: 'Weekly energy balance and weight trend',
        columns: ['Week of', 'Avg daily balance kcal', 'Trend weight', 'Predicted weight'],
        rows: weeks.map((w) => {
          const end = [...days].reverse().find((d) => d.date <= w.end && d.date >= w.start);
          return [w.start, w.balanceKcal != null ? Math.round(w.balanceKcal) : '—', end?.trendKg != null ? formatKg(end.trendKg) : '—', end?.predictedKg != null ? formatKg(end.predictedKg) : '—'];
        }),
      }}
    >
      <div ref={ref} className="w-full">
        {size.width > 0 && <BalanceInner {...props} weightHeight={weightHeight} balanceHeight={balanceHeight} width={size.width} />}
      </div>
    </ChartFrame>
  );
}

function BalanceInner({ days, weeks, formatKg, toDisplay, unit, sync: ext, weightHeight = 180, balanceHeight = 120, width }: EnergyBalanceChartProps & { width: number }) {
  const defs = useChartDefs();
  const id = useId();
  const sync = useHoverSync<LocalDate>(ext);
  const compact = width < 520;
  const L = { left: 44, right: compact ? 8 : 128, top: 10 };
  const plotW = Math.max(10, width - L.left - L.right);
  const n = days.length;
  const step = plotW / Math.max(1, n);
  const X = useCallback((i: number) => L.left + step * (i + 0.5), [L.left, step]);
  const idx = useMemo(() => new Map(days.map((d, i) => [d.date, i])), [days]);

  // ── weight panel ── (title row above the plot, so the top of the domain is never under the label)
  const wTop = L.top + 22;
  const wBot = wTop + weightHeight - 32;
  const kgVals = days.flatMap((d) => [d.trendKg, d.predictedKg]).filter((v): v is number => v != null);
  const axis = weightAxis(kgVals, toDisplay);
  const WY = (kg: number) => wBot - ((toDisplay(kg) - axis.lo) / (axis.hi - axis.lo || 1)) * (wBot - wTop);
  const WYd = (v: number) => wBot - ((v - axis.lo) / (axis.hi - axis.lo || 1)) * (wBot - wTop);
  const trendPath = line<BalanceDay>().defined((d) => d.trendKg != null).x((_, i) => X(i)).y((d) => WY(d.trendKg!)).curve(curveMonotoneX)(days) ?? '';
  const predPath = line<BalanceDay>().defined((d) => d.predictedKg != null).x((_, i) => X(i)).y((d) => WY(d.predictedKg!)).curve(curveMonotoneX)(days) ?? '';
  const lastT = [...days].reverse().find((d) => d.trendKg != null);
  const lastP = [...days].reverse().find((d) => d.predictedKg != null);
  const wEnds = [
    ...(lastT ? [{ id: 'trend', y: WY(lastT.trendKg!), value: formatKg(lastT.trendKg!), name: 'trend', tone: 'accent' as const }] : []),
    ...(lastP ? [{ id: 'pred', y: WY(lastP.predictedKg!), value: formatKg(lastP.predictedKg!), name: 'predicted', tone: 'fg2' as const, dashed: true }] : []),
  ];

  // ── balance panel ──
  const bTop = wBot + 52;
  const bBot = bTop + balanceHeight - 28;
  const bVals = weeks.map((w) => w.balanceKcal ?? 0);
  const bMax = niceMax(Math.max(100, ...bVals.map(Math.abs)) * 1.05);
  const bLo = Math.min(0, ...bVals) < 0 ? -bMax : 0;
  const bHi = Math.max(0, ...bVals) > 0 ? bMax : 0;
  const span = bHi - bLo || 1;
  const BY = (v: number) => bTop + ((bHi - v) / span) * (bBot - bTop);
  const zero = BY(0);
  const bTicks = [bLo, bHi].filter((v) => v !== 0);
  const weekX = (w: WeekBucket) => {
    const a = idx.get(w.start) ?? (w.start < days[0]!.date ? 0 : null);
    const b = idx.get(w.end) ?? (w.end > days[n - 1]!.date ? n - 1 : null);
    if (a == null || b == null) return null;
    const x0 = X(a) - step / 2;
    const x1 = X(b) + step / 2;
    const w2 = Math.max(2, (x1 - x0) * 0.62);
    return { x: (x0 + x1) / 2 - w2 / 2, w: w2 };
  };
  const height = bBot + 28;

  const keys = useMemo(() => days.map((d) => d.date), [days]);
  const keyAt = useCallback(
    (x: number) => {
      if (x < L.left - 4 || x > L.left + plotW + 4) return null;
      return keys[Math.max(0, Math.min(n - 1, Math.floor((x - L.left) / step)))] ?? null;
    },
    [L.left, plotW, keys, n, step],
  );
  const svgRef = useRef<SVGSVGElement>(null);
  const { handlers, live, anchor } = useChartPointer<LocalDate>({
    keys,
    keyAt,
    sync,
    id,
    initialKey: keys[keys.length - 1],
    describe: (k) => {
      const d = days[idx.get(k)!]!;
      return `${fmtDayLong(k)}: ${d.trendKg != null ? `trend ${formatKg(d.trendKg)}` : 'no weight trend'}${d.predictedKg != null ? `, predicted ${formatKg(d.predictedKg)}` : ''}`;
    },
  });
  const ms = useMemo(() => days.map((d) => dateMs(d.date)), [days]);
  const xFromMs = useCallback((t: number) => (ms.length ? X(Math.round((t - ms[0]!) / 86_400_000)) : 0), [ms, X]);
  const xTicks = ms.length ? thinTicks(dateTicks(xFromMs, ms[0]!, ms[ms.length - 1]!, plotW)) : [];

  return (
    <div className="relative">
      {compact && wEnds.length > 0 && (
        <div className="mb-2">
          <EndLabelRow labels={wEnds} />
        </div>
      )}
      <svg ref={svgRef} width={width} height={height} className="block touch-pan-y select-none overflow-visible rounded-xs focus-visible:outline-offset-4" role="group" aria-roledescription="chart" aria-label="Weight trend, predicted weight and weekly energy balance" tabIndex={0} {...handlers}>
        <ChartDefs ids={defs} />
        {/* weight panel */}
        <text x={L.left} y={L.top} dominantBaseline="hanging" style={{ ...TXT, fill: T.fg3 }} aria-hidden>
          {unit ? `Weight, ${unit}` : 'Weight'}
        </text>
        {axis.ticks.map((v) => {
          const y = WYd(v);
          return (
            <g key={v} aria-hidden>
              <line x1={L.left} x2={L.left + plotW} y1={y} y2={y} style={{ stroke: T.line1 }} shapeRendering="crispEdges" />
              <text x={L.left - 10} y={y} textAnchor="end" dominantBaseline="central" style={{ ...TXT, fill: T.fg3 }}>
                {v}
              </text>
            </g>
          );
        })}
        <path d={predPath} fill="none" strokeLinecap="round" aria-hidden style={{ stroke: T.fg2, strokeWidth: 1.5, strokeDasharray: '2 4' }} />
        <Reveal id={defs.id('trend')} x={L.left} y={wTop - 4} width={plotW} height={wBot - wTop + 8}>
          <path d={trendPath} fill="none" strokeLinecap="round" strokeLinejoin="round" style={{ stroke: T.accent, strokeWidth: 2 }} />
        </Reveal>
        {!compact && <EndLabels labels={wEnds} x={L.left + plotW + 8} top={wTop} bottom={wBot} />}

        {/* balance panel */}
        <text x={L.left} y={bTop - 12} style={{ ...TXT, fill: T.fg3 }} aria-hidden>
          Average daily balance, kcal
        </text>
        {bTicks.map((v) => (
          <g key={v} aria-hidden>
            <line x1={L.left} x2={L.left + plotW} y1={BY(v)} y2={BY(v)} style={{ stroke: T.line1 }} shapeRendering="crispEdges" />
            <text x={L.left - 10} y={BY(v)} textAnchor="end" dominantBaseline="central" style={{ ...TXT, fill: T.fg3 }}>
              {fmtKcalAxis(v)}
            </text>
          </g>
        ))}
        <line x1={L.left} x2={L.left + plotW} y1={zero} y2={zero} style={{ stroke: T.line2 }} shapeRendering="crispEdges" aria-hidden />
        <text x={L.left - 10} y={zero} textAnchor="end" dominantBaseline="central" style={{ ...TXT, fill: T.fg3 }} aria-hidden>
          0
        </text>
        <g aria-hidden>
          {weeks.map((w) => {
            if (w.balanceKcal == null) return null;
            const g = weekX(w);
            if (!g) return null;
            return <path key={w.start} d={barPath(g.x, g.w, zero, BY(w.balanceKcal), 4)} style={{ fill: T.fg4 }} />;
          })}
        </g>
        {!compact && (
          <g aria-hidden>
            <text x={L.left + plotW + 12} y={BY(bLo || bHi) + (bLo ? -6 : 6)} dominantBaseline="central" style={{ ...TXT, fill: T.fg3 }}>
              {bLo ? 'deficit' : 'surplus'}
            </text>
          </g>
        )}
        <g aria-hidden>
          {xTicks.map((t) => (
            <text key={t.key} x={t.pos} y={height - 14} textAnchor="middle" dominantBaseline="hanging" style={{ ...TXT, fill: t.strong ? T.fg2 : T.fg3 }}>
              {t.label}
            </text>
          ))}
        </g>
        <BalanceOverlay sync={sync} days={days} idx={idx} weeks={weeks} X={X} WY={WY} BY={BY} weekX={weekX} zero={zero} wTop={wTop} bBot={bBot} />
      </svg>
      <BalanceTip sync={sync} days={days} idx={idx} weeks={weeks} X={X} width={width} anchor={anchor} boundsRef={svgRef} formatKg={formatKg} />
      <span className="sr-only" aria-live="polite">
        {live}
      </span>
    </div>
  );
}

const weekOf = (weeks: WeekBucket[], d: LocalDate) => weeks.find((w) => w.start <= d && d <= w.end);

function BalanceOverlay({ sync, days, idx, weeks, X, WY, BY, weekX, zero, wTop, bBot }: { sync: HoverSync<LocalDate>; days: BalanceDay[]; idx: Map<LocalDate, number>; weeks: WeekBucket[]; X: (i: number) => number; WY: (v: number) => number; BY: (v: number) => number; weekX: (w: WeekBucket) => { x: number; w: number } | null; zero: number; wTop: number; bBot: number }) {
  const k = useHoverValue(sync);
  const i = k == null ? undefined : idx.get(k);
  if (i == null || k == null) return null;
  const d = days[i]!;
  const x = X(i);
  const w = weekOf(weeks, k);
  const g = w ? weekX(w) : null;
  return (
    <g pointerEvents="none">
      <CrosshairRule x={Math.round(x) + 0.5} y0={wTop} y1={bBot} />
      {w?.balanceKcal != null && g && <path d={barPath(g.x, g.w, zero, BY(w.balanceKcal), 4)} style={{ fill: T.fg2 }} />}
      {d.predictedKg != null && <CrosshairDot x={x} y={WY(d.predictedKg)} tone="fg2" />}
      {d.trendKg != null && <CrosshairDot x={x} y={WY(d.trendKg)} tone="accent" />}
    </g>
  );
}

function BalanceTip({ sync, days, idx, weeks, X, width, anchor, boundsRef, formatKg }: { sync: HoverSync<LocalDate>; days: BalanceDay[]; idx: Map<LocalDate, number>; weeks: WeekBucket[]; X: (i: number) => number; width: number; anchor: ReturnType<typeof useChartPointer>['anchor']; boundsRef: React.RefObject<SVGSVGElement | null>; formatKg: (kg: number) => string }) {
  const k = useHoverValue(sync);
  const i = k == null ? undefined : idx.get(k);
  const d = days[i ?? 0];
  const w = k ? weekOf(weeks, k) : undefined;
  const rows: TooltipRow[] = d
    ? [
        { label: 'Trend', value: d.trendKg != null ? formatKg(d.trendKg) : '—', swatch: { tone: 'accent' }, muted: d.trendKg == null },
        { label: 'Predicted', value: d.predictedKg != null ? formatKg(d.predictedKg) : '—', swatch: { tone: 'fg2', dash: '2 3', width: 1.5 }, muted: d.predictedKg == null },
        ...(w?.balanceKcal != null ? [{ label: 'Week avg balance', value: `${w.balanceKcal > 0 ? '+' : w.balanceKcal < 0 ? '−' : ''}${Math.abs(Math.round(w.balanceKcal)).toLocaleString('en-US')} kcal/day`, swatch: { tone: 'fg4' as const, kind: 'bar' as const } }] : []),
      ]
    : [];
  return (
    <ChartTooltip x={X(i ?? 0)} y={8} containerWidth={width} visible={i != null} anchor={anchor} boundsRef={boundsRef}>
      <TooltipBody title={k ? fmtDayLong(k) : ''} rows={rows} />
    </ChartTooltip>
  );
}

/** Small helper so pages can render a quiet chart caption line. */
export function ChartNote({ children }: { children: ReactNode }) {
  return <p className="mt-3 max-w-[65ch] text-body-sm text-fg-2">{children}</p>;
}

