/**
 * Radar — a profile on N axes (power profile, running profile). Values are 0–1 along each spoke.
 * Quiet chrome per DESIGN_V2: 4 faint rings, faint spokes, sentence-case axis labels in fg-3 with
 * an optional value line in fg-1. Primary series: series-1 stroke + ≤ 12 % fill; comparison:
 * neutral dashed, no fill. Draws in with a scale-up (reduced motion: fade). Responsive: the chart
 * fills its container up to `maxSize`, labels move inside the padding so it fits a phone.
 */
import { motion, useReducedMotion } from 'motion/react';
import { ChartFrame } from './core/ChartFrame';
import { T, TXT } from './core/tokens';
import { useChartSize } from './core/useChartSize';
import { spring } from './motion';

export interface RadarAxis {
  label: string;
  /** Value line under the label (e.g. "1,120 W"). */
  value?: string;
}
export interface RadarSeries {
  id: string;
  label: string;
  /** 0–1 per axis (clamped). */
  values: number[];
  variant: 'primary' | 'comparison';
}
export interface RadarProps {
  axes: RadarAxis[];
  series: RadarSeries[];
  maxSize?: number;
  /** Ring labels, e.g. ['Untrained', 'Good', 'Excellent', 'World class'] (outer last). */
  ringLabels?: string[];
  summary: string;
  loading?: boolean;
  className?: string;
}

export function Radar({ axes, series, maxSize = 360, ringLabels, summary, loading, className }: RadarProps) {
  const [ref, size] = useChartSize<HTMLDivElement>();
  const w = Math.min(maxSize, size.width || maxSize);
  return (
    <div className={`min-w-0 ${className ?? ''}`}>
      <ChartFrame summary={summary} loading={loading} empty={!axes.length || !series.length} emptyTitle="Not enough data" height={w} table={{ caption: summary, columns: ['Axis', ...series.map((s) => s.label)], rows: axes.map((a, i) => [a.label, ...series.map((s) => `${Math.round((s.values[i] ?? 0) * 100)}%`)]) }}>
        <div ref={ref} className="flex w-full justify-center">
          {size.width > 0 && <RadarSvg axes={axes} series={series} size={w} ringLabels={ringLabels} />}
        </div>
      </ChartFrame>
    </div>
  );
}

function RadarSvg({ axes, series, size, ringLabels }: { axes: RadarAxis[]; series: RadarSeries[]; size: number; ringLabels?: string[] }) {
  const reduce = useReducedMotion();
  const n = axes.length;
  const pad = size < 320 ? 52 : 64;
  const cx = size / 2;
  const cy = size / 2;
  const r = size / 2 - pad;
  const ang = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const pt = (i: number, f: number) => [cx + Math.cos(ang(i)) * r * f, cy + Math.sin(ang(i)) * r * f] as const;
  const poly = (vals: number[]) => vals.map((v, i) => pt(i, Math.max(0.02, Math.min(1, v)))).map(([x, y], k) => `${k ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('') + 'Z';
  const rings = [0.25, 0.5, 0.75, 1];
  const ordered = [...series].sort((a, b) => (a.variant === 'comparison' ? -1 : 1) - (b.variant === 'comparison' ? -1 : 1));
  return (
    <svg width={size} height={size} className="block overflow-visible" aria-hidden>
      {rings.map((f) => (
        <path key={f} d={poly(Array(n).fill(f))} fill="none" style={{ stroke: f === 1 ? T.line2 : T.line1 }} />
      ))}
      {axes.map((_, i) => {
        const [x, y] = pt(i, 1);
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} style={{ stroke: T.line1 }} />;
      })}
      {ringLabels?.map((l, k) => {
        const f = rings[k] ?? 1;
        return (
          <text key={l} x={cx + 4} y={cy - r * f + 3} dominantBaseline="hanging" style={{ ...TXT, fontSize: 10, fill: T.fg4 }}>
            {l}
          </text>
        );
      })}
      {ordered.map((s) => {
        const d = poly(s.values);
        const primary = s.variant === 'primary';
        return (
          <motion.path
            key={s.id}
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1, d }}
            transition={spring.smooth}
            style={{
              originX: `${cx}px`,
              originY: `${cy}px`,
              fill: primary ? T.series1 : 'none',
              fillOpacity: primary ? 0.12 : 0,
              stroke: primary ? T.series1 : T.fg3,
              strokeWidth: primary ? 2 : 1.25,
              strokeDasharray: primary ? undefined : '3 3',
              strokeLinejoin: 'round',
            }}
          />
        );
      })}
      {series
        .filter((s) => s.variant === 'primary')
        .flatMap((s) =>
          s.values.map((v, i) => {
            const [x, y] = pt(i, Math.max(0.02, Math.min(1, v)));
            return <circle key={`${s.id}-${i}`} cx={x} cy={y} r={3} style={{ fill: T.series1, stroke: 'var(--chart-bg, var(--color-canvas))', strokeWidth: 2 }} />;
          }),
        )}
      {axes.map((a, i) => {
        const [x, y] = pt(i, 1);
        const c = Math.cos(ang(i));
        const s = Math.sin(ang(i));
        const anchor = Math.abs(c) < 0.3 ? 'middle' : c > 0 ? 'start' : 'end';
        const lx = x + c * 10;
        const ly = y + s * 12 + (s < -0.3 ? -14 : s > 0.3 ? 2 : -6);
        return (
          <g key={a.label}>
            <text x={lx} y={ly} textAnchor={anchor} dominantBaseline="hanging" style={{ ...TXT, fill: T.fg3 }}>
              {a.label}
            </text>
            {a.value && (
              <text x={lx} y={ly + 15} textAnchor={anchor} dominantBaseline="hanging" style={{ ...TXT, fill: T.fg1, fontWeight: 500 }}>
                {a.value}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
