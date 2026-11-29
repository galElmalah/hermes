/**
 * IntensityProfile — structured-workout block profile (design.md §6.2 "Intensity profile").
 * Width ∝ duration, height ∝ intensity (fraction of threshold, 0–1.5), fill = zone ladder,
 * ramps as trapezoids, repeat brackets, FTP line. Full variant animates add / remove /
 * reorder by morphing each block's path (same command structure, so Motion interpolates it);
 * the compact variant is static and cheap for cards.
 *
 * Read as data, not as a banner: each block is a soft vertical gradient from its zone colour
 * (slightly below full strength) to ~60 % of it, with rounded top corners and 2px gaps of the
 * surface between steps. No edge lines (DESIGN_V2 rule 5). `ZoneFillDefs` + `zoneGradient` give
 * other step profiles (library cards) the same fill.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ChartDefs, useChartDefs } from './core/ChartDefs';
import { ChartFrame } from './core/ChartFrame';
import { T, TXT } from './core/tokens';
import { useChartSize } from './core/useChartSize';
import { fmtDurShort, fmtHMS } from './format';
import { spring } from './motion';

export interface ProfileBlock {
  id: string;
  startSec: number;
  durationSec: number;
  /** Fraction of threshold (1 = 100 %). */
  intensity: number;
  /** For ramps: intensity at the end of the block. */
  intensityEnd?: number;
  /** Zone 1–7 (derived from intensity when omitted). */
  level?: number;
  role: 'warmup' | 'active' | 'recovery' | 'rest' | 'cooldown' | 'other';
  label?: string;
  /** Optional group key (e.g. the step id shared by every repeat iteration): hover / selection
   *  highlight every block of the group, and `selectedId` / `hoveredId` may name the group. */
  group?: string;
  /** Extra line for the hover details (e.g. "8:00 @ 100–104% threshold · 4:05–4:10 /km"). */
  detail?: string;
  /** Position inside its repeat (1-based) — "Rep 2 of 4" in the hover details. */
  rep?: { n: number; of: number };
}
export interface ProfileRepeat {
  id: string;
  startSec: number;
  endSec: number;
  count: number;
}

export function levelFor(intensity: number): number {
  const b = [0.55, 0.75, 0.9, 1.05, 1.2, 1.5];
  let z = 1;
  for (const x of b) if (intensity >= x) z++;
  return Math.min(7, z);
}

export interface IntensityProfileProps {
  blocks: ProfileBlock[];
  repeats?: ProfileRepeat[];
  /** 'full' (interactive, animated) or 'compact' (static, for cards). */
  variant?: 'full' | 'compact';
  /** 24 (week card), 48 (day/detail), 160 (builder). */
  height?: number;
  maxIntensity?: number;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  hoveredId?: string | null;
  onHover?: (id: string | null) => void;
  showAxis?: boolean;
  /** Y-axis caption (default "%FTP"). */
  axisLabel?: string;
  loading?: boolean;
  className?: string;
}

/** Opacity of a profile block at its top and bottom edge (gradient between). */
export const ZONE_FILL = { top: 0.82, bottom: 0.5 } as const;
/** Gap between steps, px. */
export const STEP_GAP = 2;

/** One vertical gradient per zone; reference with `zoneGradient(uid, level)`. Place inside an <svg>. */
export function ZoneFillDefs({ uid }: { uid: string }) {
  return (
    <defs>
      {[1, 2, 3, 4, 5, 6, 7].map((z) => (
        <linearGradient key={z} id={`${uid}-z${z}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: T.zone(z), stopOpacity: ZONE_FILL.top }} />
          <stop offset="1" style={{ stopColor: T.zone(z), stopOpacity: ZONE_FILL.bottom }} />
        </linearGradient>
      ))}
    </defs>
  );
}
export const zoneGradient = (uid: string, level: number) => `url(#${uid}-z${Math.max(1, Math.min(7, Math.round(level)))})`;
/** A `useId()` value usable inside url(#…). */
export const useSvgId = () => useId().replace(/[^a-zA-Z0-9_-]/g, '');

/** Path for one block: rect (or trapezoid for ramps) with 2px rounded top corners. Same commands for both. */
function blockPath(x: number, w: number, yA: number, yB: number, base: number, r = 2) {
  const rr = Math.min(r, w / 2, (base - Math.min(yA, yB)) / 2);
  return `M${x} ${base}L${x} ${yA + rr}Q${x} ${yA} ${x + rr} ${yA}L${x + w - rr} ${yB}Q${x + w} ${yB} ${x + w} ${yB + rr}L${x + w} ${base}Z`;
}

export function IntensityProfile(props: IntensityProfileProps) {
  const { blocks, variant = 'full', height = variant === 'compact' ? 24 : 160, loading, className } = props;
  const [ref, size] = useChartSize<HTMLDivElement>();
  const total = blocks.reduce((a, b) => Math.max(a, b.startSec + b.durationSec), 0);
  const summary = `Workout profile, ${fmtHMS(total)}, ${blocks.filter((b) => b.role === 'active').length} work blocks, peak ${Math.round(Math.max(0, ...blocks.map((b) => Math.max(b.intensity, b.intensityEnd ?? 0))) * 100)}% of threshold.`;
  if (variant === 'compact') {
    return (
      <div ref={ref} className={`w-full min-w-0 ${className ?? ''}`} style={{ height }} role="img" aria-label={summary}>
        {size.width > 0 && <CompactProfile {...props} width={size.width} height={height} />}
      </div>
    );
  }
  const axisH = props.showAxis === false ? 0 : 20;
  return (
    <div className={`min-w-0 ${className ?? ''}`}>
      <ChartFrame
        summary={summary}
        loading={loading}
        empty={!blocks.length}
        emptyTitle="No steps"
        emptyHint="Add a step to see the profile."
        height={height + axisH + 18}
        table={{ caption: 'Workout steps', columns: ['Step', 'Start', 'Duration', 'Intensity'], rows: blocks.map((b, i) => [`${i + 1} ${b.label ?? b.role}`, fmtHMS(b.startSec), fmtHMS(b.durationSec), `${Math.round(b.intensity * 100)}%${b.intensityEnd != null ? `–${Math.round(b.intensityEnd * 100)}%` : ''}`]) }}
      >
        <div ref={ref} className="w-full">
          {size.width > 0 && <FullProfile {...props} width={size.width} height={height} />}
        </div>
      </ChartFrame>
    </div>
  );
}

function CompactProfile({ blocks, width, height, maxIntensity = 1.4 }: IntensityProfileProps & { width: number; height: number }) {
  const total = blocks.reduce((a, b) => Math.max(a, b.startSec + b.durationSec), 0) || 1;
  const k = width / total;
  const y = (v: number) => height - Math.max(0.12, Math.min(1, v / maxIntensity)) * height;
  const uid = useSvgId();
  return (
    <svg width={width} height={height} className="block" aria-hidden>
      <ZoneFillDefs uid={uid} />
      {blocks.map((b) => {
        const x = b.startSec * k;
        const full = b.durationSec * k;
        const w = Math.max(0.5, full - (full > STEP_GAP * 2 ? STEP_GAP : full > 2 ? 1 : 0));
        return <path key={b.id} d={blockPath(x, w, y(b.intensity), y(b.intensityEnd ?? b.intensity), height, 1.5)} style={{ fill: zoneGradient(uid, b.level ?? levelFor(Math.max(b.intensity, b.intensityEnd ?? 0))) }} />;
      })}
    </svg>
  );
}

function FullProfile({ blocks, repeats = [], width, height, maxIntensity = 1.5, selectedId, onSelect, hoveredId: ctlHover, onHover, showAxis = true, axisLabel = '%FTP' }: IntensityProfileProps & { width: number; height: number }) {
  const defs = useChartDefs();
  const reduce = useReducedMotion();
  const gid = useSvgId();
  const [hoverS, setHoverS] = useState<string | null>(null);
  // Stagger only the first draw; later updates (hover dim, edits) must respond immediately.
  const firstDraw = useRef(true);
  useEffect(() => {
    const t = setTimeout(() => (firstDraw.current = false), 400);
    return () => clearTimeout(t);
  }, []);
  const hovered = ctlHover !== undefined ? ctlHover : hoverS;
  const setHover = (id: string | null) => {
    setHoverS(id);
    onHover?.(id);
  };
  // Touch has no hover: a tap pins a block's details until the next tap elsewhere.
  const rootRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(false);
  useEffect(() => {
    if (!hoverS) return;
    const off = (e: PointerEvent) => {
      if (!pinned.current || rootRef.current?.contains(e.target as Node)) return;
      pinned.current = false;
      setHover(null);
    };
    document.addEventListener('pointerdown', off, true);
    return () => document.removeEventListener('pointerdown', off, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoverS]);
  const L = { left: 36, right: 8, top: 18 };
  const plotW = Math.max(10, width - L.left - L.right);
  const base = L.top + height;
  const total = useMemo(() => blocks.reduce((a, b) => Math.max(a, b.startSec + b.durationSec), 0) || 1, [blocks]);
  const k = plotW / total;
  const y = (v: number) => base - (Math.min(maxIntensity, v) / maxIntensity) * height;
  const bracketsH = repeats.length ? 18 : 0;
  const axisY = base + bracketsH + 6;
  const ticks = [0.5, 1].filter((t) => t < maxIntensity);
  const timeStep = [60, 300, 600, 900, 1200, 1800, 3600].find((s) => (plotW / total) * s >= 84) ?? 3600;
  const focusId = hovered ?? null;
  /** The block whose details show and which lifts: the one under the pointer, else (hover from
   *  outside, e.g. a step list) the first block of the hovered group. */
  const tipBlock = (hoverS && blocks.find((b) => b.id === hoverS)) || (focusId ? blocks.find((b) => b.id === focusId) ?? blocks.find((b) => b.group === focusId) : undefined);
  const keyOf = (b: ProfileBlock) => b.group ?? b.id;
  const focusKey = focusId == null ? null : (blocks.find((b) => b.id === focusId) ? keyOf(blocks.find((b) => b.id === focusId)!) : focusId);
  const selKey = selectedId == null ? null : (blocks.find((b) => b.id === selectedId) ? keyOf(blocks.find((b) => b.id === selectedId)!) : selectedId);
  return (
    <div ref={rootRef} className="relative">
      <svg width={width} height={axisY + (showAxis ? 16 : 0)} className="block select-none overflow-visible" role="list" aria-label="Workout steps">
        <ChartDefs ids={defs} />
        <ZoneFillDefs uid={gid} />
        {ticks.map((t) => (
          <g key={t} aria-hidden>
            <line x1={L.left} x2={L.left + plotW} y1={y(t)} y2={y(t)} strokeLinecap="round" style={{ stroke: t === 1 ? T.fg4 : T.line1, strokeDasharray: t === 1 ? '1 3' : undefined }} />
            <text x={L.left - 8} y={y(t)} textAnchor="end" dominantBaseline="central" style={{ ...TXT, fill: T.fg3 }}>
              {Math.round(t * 100)}
            </text>
          </g>
        ))}
        <AnimatePresence initial={false}>
          {blocks.map((b, i) => {
            const x = L.left + b.startSec * k;
            const full = b.durationSec * k;
            const w = Math.max(1, full - (full > STEP_GAP * 2 ? STEP_GAP : 1));
            const lvl = b.level ?? levelFor(Math.max(b.intensity, b.intensityEnd ?? 0));
            const d = blockPath(x, w, y(b.intensity), y(b.intensityEnd ?? b.intensity), base, 3);
            const dim = focusKey != null && focusKey !== keyOf(b);
            const sel = selKey != null && selKey === keyOf(b);
            // the hovered block lifts; when the hover comes from outside, its whole group does
            const lifted = hoverS ? b.id === hoverS : focusKey != null && focusKey === keyOf(b);
            return (
              <motion.g
                key={b.id}
                role="listitem"
                aria-label={`${b.label ?? b.role}, ${fmtHMS(b.durationSec)} at ${Math.round(b.intensity * 100)}%${b.intensityEnd != null ? ` to ${Math.round(b.intensityEnd * 100)}%` : ''}`}
                tabIndex={onSelect ? 0 : -1}
                initial={reduce ? { opacity: 0 } : { opacity: 0, scaleY: 0 }}
                animate={{ opacity: dim ? 0.4 : 1, scaleY: 1, y: lifted && !reduce ? -LIFT : 0 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, scaleY: 0, transition: { duration: 0.16, ease: [0.55, 0, 1, 0.45] } }}
                transition={{ ...spring.smooth, delay: reduce || !firstDraw.current ? 0 : Math.min(i * 0.02, 0.24) }}
                style={{ originY: 1, transformBox: 'fill-box', cursor: onSelect ? 'pointer' : 'default', filter: lifted ? 'drop-shadow(0 4px 6px rgb(0 0 0 / 0.28))' : undefined }}
                onPointerEnter={(e) => e.pointerType !== 'touch' && setHover(b.id)}
                onPointerLeave={(e) => e.pointerType !== 'touch' && !pinned.current && setHover(null)}
                onPointerDown={(e) => {
                  if (e.pointerType !== 'touch') return;
                  const again = pinned.current && hoverS === b.id;
                  pinned.current = !again;
                  setHover(again ? null : b.id);
                }}
                onFocus={() => setHover(b.id)}
                onBlur={() => !pinned.current && setHover(null)}
                onClick={() => onSelect?.(b.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect?.(b.id);
                  }
                }}
                className="outline-none"
              >
                <motion.path initial={false} animate={{ d }} transition={spring.smooth} style={{ fill: zoneGradient(gid, lvl) }} />
                {sel && <motion.path initial={false} animate={{ d }} transition={spring.smooth} style={{ fill: 'none', stroke: T.fg1, strokeWidth: 1.25 }} />}
              </motion.g>
            );
          })}
        </AnimatePresence>
        {repeats.map((r) => {
          const x0 = L.left + r.startSec * k + 1;
          const x1 = L.left + r.endSec * k - 2;
          const yb = base + 8;
          return (
            <motion.g key={r.id} initial={false} animate={{ opacity: 1 }} aria-hidden>
              <motion.path initial={false} animate={{ d: `M${x0} ${yb - 3}V${yb}H${x1}V${yb - 3}` }} transition={spring.smooth} fill="none" style={{ stroke: T.fg4 }} />
              <motion.text initial={false} animate={{ x: (x0 + x1) / 2 }} transition={spring.smooth} y={yb + 4} textAnchor="middle" dominantBaseline="hanging" style={{ ...TXT, fill: T.fg3 }}>
                {r.count}×
              </motion.text>
            </motion.g>
          );
        })}
        {showAxis && (
          <g aria-hidden>
            {Array.from({ length: Math.floor(total / timeStep) + 1 }, (_, i) => i * timeStep).map((s) => (
              <text key={s} x={L.left + s * k} y={axisY} textAnchor={s === 0 ? 'start' : 'middle'} dominantBaseline="hanging" style={{ ...TXT, fill: T.fg3 }}>
                {s === 0 ? '0' : fmtDurShort(s)}
              </text>
            ))}
          </g>
        )}
        <text x={0} y={L.top - 8} textAnchor="start" style={{ ...TXT, fill: T.fg3 }} aria-hidden>
          {axisLabel}
        </text>
      </svg>
      <ProfileTip b={tipBlock} k={k} left={L.left} width={width} y={y} axisLabel={axisLabel} lifted={!reduce} />
    </div>
  );
}

/** How far a hovered block rises, px. */
const LIFT = 5;
/** How far above the chart's own box the hover details may float, px. */
const TIP_OVERHANG = 56;

/** Details of the hovered block, just above it (it may float over the space above the chart; only a
 *  very tall block drops the tip below its top edge). */
function ProfileTip({ b, k, left, width, y, axisLabel, lifted }: { b: ProfileBlock | undefined; k: number; left: number; width: number; y: (v: number) => number; axisLabel: string; lifted: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const cx = b ? left + (b.startSec + b.durationSec / 2) * k : 0;
  const topY = b ? y(Math.max(b.intensity, b.intensityEnd ?? 0)) - (lifted ? LIFT : 0) : 0;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !b) return setPos(null);
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const above = topY - h - 8;
    setPos({ x: Math.max(0, Math.min(width - w, cx - w / 2)), y: above >= -TIP_OVERHANG ? above : topY + 10 });
  }, [b, cx, topY, width]);
  if (!b) return null;
  const pct = (v: number) => Math.round(v * 100);
  const unit = axisLabel.replace(/^%\s*/, '');
  return (
    <div
      ref={ref}
      role="status"
      aria-live="polite"
      data-profile-tip
      className="pointer-events-none absolute left-0 top-0 z-(--z-popover) flex flex-col gap-0.5 rounded-md bg-surface-3 px-2.5 py-1.5 text-body-sm"
      style={{ transform: pos ? `translate(${Math.round(pos.x)}px, ${Math.round(pos.y)}px)` : undefined, visibility: pos ? 'visible' : 'hidden', maxWidth: Math.max(180, width - 8), width: 'max-content' }}
    >
      <span className="flex items-baseline gap-2 whitespace-nowrap">
        <span className="font-medium text-fg-1">{b.label ?? b.role}</span>
        {b.rep && b.rep.of > 1 && <span className="text-fg-3">Rep {b.rep.n} of {b.rep.of}</span>}
      </span>
      {b.detail && <span className="text-fg-1">{b.detail}</span>}
      <span className={`num whitespace-nowrap ${b.detail ? 'text-fg-2' : 'text-fg-1'}`}>
        {!b.detail && (
          <>
            {fmtHMS(b.durationSec)}
            <span className="text-fg-3"> · </span>
          </>
        )}
        {pct(b.intensity)}
        {b.intensityEnd != null ? `→${pct(b.intensityEnd)}` : ''}%<span className="text-fg-3"> {unit}</span>
        <span className="text-fg-3"> · {fmtHMS(b.startSec)}–{fmtHMS(b.startSec + b.durationSec)}</span>
      </span>
    </div>
  );
}
