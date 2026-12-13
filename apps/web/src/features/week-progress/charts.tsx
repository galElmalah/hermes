/**
 * Week-progress marks (dataviz rules: thin marks, one accent hero series, the comparison neutral,
 * ≤ 3 gridlines, no axis lines, hover/keyboard layer, labels in text tokens).
 *
 *  - WeekBars: the 7-day sparkline in the header trigger. This week's days (accent, narrow) in front
 *    of last week's same days (neutral ghost, wide) up to today; later days are a faint baseline
 *    tick so the seven slots still read as a week. Decorative (the trigger's aria-label carries it).
 *  - CumulativeChart: Strava-style running distance, this week (accent, 2px, end dot at today) vs
 *    last week (neutral dashed, whole week). A readout line above the plot shows the hovered /
 *    focused day (default: today); arrow keys move it. The numbers are also in the popover table.
 */
import { curveMonotoneX, line } from 'd3-shape';
import { motion } from 'motion/react';
import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { T, TXT } from '@/charts/core/tokens';
import { cn } from '@/lib/cn';
import type { UnitPrefs } from '@/lib/units';
import { useReducedMotionPref } from '@/motion/prefs';
import type { WeekProgress } from '@cadence/core/domain';
import { cumulative, distanceOf, distanceText, timeText } from './model';

// ───────────────────────── sparkline ─────────────────────────

export function WeekBars({ wp, className }: { wp: WeekProgress; className?: string }) {
  const byDistance = wp.days.some((d) => d.distanceM > 0) || wp.previousDays.some((d) => d.distanceM > 0);
  const v = (d: WeekProgress['days'][number]) => (byDistance ? d.distanceM : d.movingSec);
  const H = 20;
  const SLOT = 6;
  const GAP = 2;
  const W = 7 * SLOT + 6 * GAP;
  const max = Math.max(1, ...wp.days.slice(0, wp.dayIndex + 1).map(v), ...wp.previousDays.slice(0, wp.dayIndex + 1).map(v));
  const h = (x: number) => (x > 0 ? Math.max(2, (x / max) * (H - 1)) : 0);
  return (
    <svg width={W} height={H} className={cn('block shrink-0 overflow-visible', className)} aria-hidden>
      {wp.days.map((d, i) => {
        const x = i * (SLOT + GAP);
        if (i > wp.dayIndex) return <rect key={d.date} x={x} y={H - 1} width={SLOT} height={1} rx={0.5} style={{ fill: T.line2 }} />;
        const g = h(v(wp.previousDays[i]!));
        const c = h(v(d));
        return (
          <g key={d.date}>
            {g > 0 ? <rect x={x} y={H - g} width={SLOT} height={g} rx={1.5} style={{ fill: T.fg4, opacity: 0.45 }} /> : <rect x={x} y={H - 1} width={SLOT} height={1} rx={0.5} style={{ fill: T.line2 }} />}
            {c > 0 && <rect x={x + 1.25} y={H - c} width={SLOT - 2.5} height={c} rx={1.25} style={{ fill: T.accent }} />}
          </g>
        );
      })}
    </svg>
  );
}

// ───────────────────────── cumulative distance ─────────────────────────

const H = 120;
const PAD = { left: 36, right: 8, top: 8, bottom: 20 };

/** A round axis top that is ≥ the data and a labelled tick (so the plot never ends on an unlabelled band). */
function niceTop(v: number): number {
  if (v <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * mag >= v) return m * mag;
  return 10 * mag;
}

export function CumulativeChart({ wp, units, width }: { wp: WeekProgress; units: UnitPrefs; width: number }) {
  const reduced = useReducedMotionPref();
  const clip = useId();
  const pts = useMemo(() => cumulative(wp.days, wp.previousDays, wp.dayIndex), [wp]);
  const [focus, setFocus] = useState<number | null>(null);
  const at = focus ?? wp.dayIndex;

  // Axis in display units, top on a labelled tick: 0 · mid · top (3 gridlines).
  const mPer = distanceOf(1000, units).unit === 'mi' ? 1609.344 : 1000;
  const maxM = Math.max(...pts.map((p) => Math.max(p.current ?? 0, p.previous)));
  const top = niceTop(maxM / mPer);
  const ticks = [0, top / 2, top];
  const plotW = Math.max(40, width - PAD.left - PAD.right);
  const plotH = H - PAD.top - PAD.bottom;
  const X = (i: number) => PAD.left + (i / 6) * plotW;
  const Y = (m: number) => PAD.top + plotH - (m / mPer / top) * plotH;

  const prevPath = line<(typeof pts)[number]>().x((_, i) => X(i)).y((p) => Y(p.previous)).curve(curveMonotoneX)(pts) ?? '';
  const curPts = pts.slice(0, wp.dayIndex + 1);
  const curPath = line<(typeof pts)[number]>().x((_, i) => X(i)).y((p) => Y(p.current ?? 0)).curve(curveMonotoneX)(curPts) ?? '';
  const today = curPts[curPts.length - 1];
  const sel = pts[at]!;

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      setFocus(Math.max(0, Math.min(6, at + (e.key === 'ArrowRight' ? 1 : -1))));
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setFocus(e.key === 'Home' ? 0 : 6);
    }
  };
  const tickLabel = (v: number) => (v === 0 ? '0' : `${Number.isInteger(v) ? v : v.toFixed(1)}`);
  const unit = distanceOf(1000, units).unit;
  const readout = `${sel.day}: this week ${sel.current != null ? distanceText(sel.current, units) : 'not yet'} · last week ${distanceText(sel.previous, units)}`;

  return (
    <div className="flex flex-col gap-2">
      {/* Readout (the hovered / focused day; today by default). Legend by sample, never colour alone. */}
      <div className="flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1 text-label text-fg-3" aria-hidden>
        <span className="font-medium text-fg-2">{sel.day}</span>
        <span className="flex items-center gap-1.5">
          <svg width="14" height="6" aria-hidden className="shrink-0">
            <line x1="1" x2="13" y1="3" y2="3" strokeLinecap="round" style={{ stroke: T.accent, strokeWidth: 2 }} />
          </svg>
          This week <span className="num text-fg-1">{sel.current != null ? distanceText(sel.current, units) : '—'}</span>
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="14" height="6" aria-hidden className="shrink-0">
            <line x1="1" x2="13" y1="3" y2="3" strokeLinecap="round" style={{ stroke: T.fg3, strokeWidth: 1.5, strokeDasharray: '2 3' }} />
          </svg>
          Last week <span className="num text-fg-1">{distanceText(sel.previous, units)}</span>
        </span>
      </div>
      <svg
        width={width}
        height={H}
        role="group"
        aria-roledescription="chart"
        tabIndex={0}
        aria-label={`Cumulative distance, ${unit}, this week against last week. ${readout}. Use the arrow keys to move between days.`}
        onKeyDown={onKey}
        onPointerLeave={() => setFocus(null)}
        onBlur={() => setFocus(null)}
        className="block touch-pan-y select-none overflow-visible rounded-xs outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus"
      >
        <defs>
          <clipPath id={clip}>
            <motion.rect x={0} y={0} height={H} initial={reduced ? false : { width: 0 }} animate={{ width }} transition={reduced ? { duration: 0 } : { duration: 0.6, ease: [0.22, 1, 0.36, 1] }} />
          </clipPath>
        </defs>
        {ticks.map((t) => (
          <g key={t} aria-hidden>
            <line x1={PAD.left} x2={PAD.left + plotW} y1={Y(t * mPer)} y2={Y(t * mPer)} shapeRendering="crispEdges" style={{ stroke: t === 0 ? T.line2 : T.line1 }} />
            <text x={PAD.left - 8} y={Y(t * mPer)} textAnchor="end" dominantBaseline="central" style={{ ...TXT, fill: T.fg3 }}>
              {tickLabel(t)}
            </text>
          </g>
        ))}
        <text x={PAD.left - 8} y={PAD.top - 2} textAnchor="end" style={{ ...TXT, fill: T.fg3 }} dy="-0.4em" aria-hidden>
          {unit}
        </text>
        {pts.map((p, i) => (
          <text key={p.date} x={X(i)} y={H - 4} textAnchor={i === 0 ? 'start' : i === 6 ? 'end' : 'middle'} style={{ ...TXT, fill: i === at ? T.fg1 : T.fg3, fontWeight: i === wp.dayIndex ? 500 : 400 }} aria-hidden>
            {p.day}
          </text>
        ))}
        {/* crosshair */}
        <line x1={X(at)} x2={X(at)} y1={PAD.top} y2={PAD.top + plotH} style={{ stroke: T.line2 }} shapeRendering="crispEdges" aria-hidden />
        <path d={prevPath} fill="none" strokeLinecap="round" style={{ stroke: T.fg3, strokeWidth: 1.5, strokeDasharray: '2 4' }} aria-hidden />
        <g clipPath={`url(#${clip})`} aria-hidden>
          <path d={curPath} fill="none" strokeLinecap="round" strokeLinejoin="round" style={{ stroke: T.accent, strokeWidth: 2 }} />
        </g>
        {/* markers at the selected day (2px surface ring), today's end dot otherwise */}
        <circle cx={X(at)} cy={Y(sel.previous)} r={3} style={{ fill: T.fg3, stroke: T.bg, strokeWidth: 2 }} aria-hidden />
        {sel.current != null && <circle cx={X(at)} cy={Y(sel.current)} r={4} style={{ fill: T.accent, stroke: T.bg, strokeWidth: 2 }} aria-hidden />}
        {today && at !== wp.dayIndex && <circle cx={X(wp.dayIndex)} cy={Y(today.current ?? 0)} r={3} style={{ fill: T.accent, stroke: T.bg, strokeWidth: 2 }} aria-hidden />}
        {/* hit targets: one column per day, wider than the marks */}
        {pts.map((p, i) => (
          <rect
            key={p.date}
            x={i === 0 ? 0 : X(i) - plotW / 12}
            width={i === 0 ? PAD.left + plotW / 12 : i === 6 ? plotW / 12 + PAD.right : plotW / 6}
            y={0}
            height={H}
            fill="transparent"
            onPointerEnter={() => setFocus(i)}
            onPointerDown={() => setFocus(i)}
            aria-hidden
          />
        ))}
      </svg>
      <span className="sr-only" aria-live="polite">
        {focus != null ? readout : ''}
      </span>
      {wp.current.movingSec > 0 && wp.current.distanceM === 0 && <p className="text-label text-fg-3">No distance this week yet · {timeText(wp.current.movingSec)} moving.</p>}
    </div>
  );
}
