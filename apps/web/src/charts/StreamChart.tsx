/**
 * StreamChart — synced multi-track 1 Hz activity streams on Canvas 2D.
 *
 * - One main canvas (tracks, laps, axes, overview) redrawn only when the view/data/theme
 *   changes; one overlay canvas (crosshair, dots, selection, brush) redrawn per pointer frame.
 * - LTTB per track to 2 × plot width over the visible window (gap aware).
 * - Shared cursor = MotionValue<number> of seconds (no React renders while scrubbing), so a
 *   RouteMap or anything else can follow it at 60 fps.
 * - Drag = select (→ onSelect), ⌘/Ctrl+wheel or pinch = zoom, Shift+wheel / overview drag = pan,
 *   double-click = reset, keyboard: ←/→ cursor, +/− zoom, Z zoom to selection, 0 reset, Esc clear.
 * - Touch (`touch-action: pan-y`): vertical drags scroll the page (the browser sends
 *   pointercancel → cursor cleared), a sideways drag scrubs, a tap inspects, long-press then drag
 *   selects, two fingers pinch-zoom. The inspected value stays after lifting.
 * - Besides the readout row above the plot, every track shows an opaque in-plot value label at
 *   the cursor (the touched track's label also carries the time / distance), written
 *   imperatively from the overlay pass and placed with `placeLabel` (beside the rule, flipped at
 *   the plot edges, clamped to the track) — so it stays readable when the readout row has
 *   scrolled off-screen on a phone.
 * v2.1 look (DESIGN_V2 §8): every metric keeps one colour (METRIC_COLOR in core/tokens.ts —
 * power blue, heart rate red, pace/speed aqua, cadence violet, elevation a neutral area); the
 * primary track (power when present) gets a ≤ 12% fade; labels and readouts stay ink beside a
 * coloured mark; zone shading uses z1..z7; one quiet gridline per track, sentence-case labels, faint lap rules, a
 * neutral selection wash without edge lines.
 * product.md §5.1 item 6.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { animate, useMotionValue, useReducedMotion, type MotionValue } from 'motion/react';
import type { ActivityStreams, Lap, Sport } from '@cadence/core';
import { decoupling as coreDecoupling, wPrimeBalance } from '@cadence/core/metrics';
import { ChartFrame } from './core/ChartFrame';
import { ChartSegmented } from './core/controls';
import { useCanvasTokens, type CanvasTokens, type StreamMetric } from './core/tokens';
import { fitCanvas, useChartSize, useRafCallback } from './core/useChartSize';
import { placeLabel } from './core/placeLabel';
import { lowerBound, lttbIndices, rollingMeanF64, toF64 } from './core/lttb';
import { useStreamCursor } from './core/hover';
import { fmtHMS, fmtNum, fmtPace } from './format';
import { spring } from './motion';
import { levelFor } from './IntensityProfile';
import { cn } from '@/lib/cn';

export type LapKind = 'work' | 'rest' | 'steady';
/** A planned target band over a span (e.g. an executed workout step): drawn on its metric's track. */
export interface StreamTarget {
  startSec: number;
  endSec: number;
  metric: 'speed' | 'power' | 'hr' | 'cadence';
  /** Band in the track's native units (m/s, W, bpm, rpm). */
  low: number;
  high: number;
  /** Ramp endpoints (native units): the band slopes from → to. */
  from?: number;
  to?: number;
}
export type StreamTrack = 'power' | 'hr' | 'speed' | 'cadence' | 'altitude' | 'grade' | 'temp' | 'wbal';
export interface StreamSelection {
  startSec: number;
  endSec: number;
}
export type StreamXAxis = 'time' | 'distance';
export type StreamSmoothing = 0 | 5 | 30;

export interface StreamChartProps {
  streams: ActivityStreams;
  laps?: Lap[];
  /** Per-lap kind, indexed by `lap.index` (named in the lap bar: work / easy). */
  lapKinds?: LapKind[];
  /** What a lap is called in the lap bar, tip and scrub label ("Lap", "Km", "Mile", "Split"). */
  lapNoun?: string;
  /** Planned targets to draw as bands on their tracks (toggle "Plan"). */
  targets?: StreamTarget[];
  /** Threshold to colour the lap strip by zone: power (W) for power laps, speed (m/s) for speed laps. */
  lapThreshold?: { power?: number; speedMps?: number };
  /** Tracks to show, in order (default: every available of power, hr, speed, cadence, altitude). */
  tracks?: StreamTrack[];
  /** Tracks that start hidden (the viewer can switch any track on or off under "Tracks"). */
  defaultHiddenTracks?: StreamTrack[];
  /** Remembers the viewer's track choice under this key (per-browser). */
  tracksStorageKey?: string;
  /** run / swim / row / walk / hike show speed as pace. */
  sport?: Sport;
  /** Averages for the selection (whole activity without one) to show in the readout while no
   *  point is inspected — e.g. the page's summary figures, so the readout and the page agree. */
  averages?: Partial<Record<StreamTrack, number | null>>;
  /** Critical-power model: enables the W′ balance track ('wbal'). */
  cpModel?: { cp: number; wPrime: number } | null;
  /** Display units (default metric). */
  units?: 'metric' | 'imperial';
  /** Threshold power for zone-density shading of the power track. */
  ftp?: number;
  /** Zone upper bounds as fractions of ftp (Coggan default). */
  zoneBounds?: number[];
  xAxis?: StreamXAxis;
  defaultXAxis?: StreamXAxis;
  onXAxisChange?: (x: StreamXAxis) => void;
  smoothing?: StreamSmoothing;
  defaultSmoothing?: StreamSmoothing;
  onSmoothingChange?: (s: StreamSmoothing) => void;
  zoneShading?: boolean;
  /** Zone upper bounds per track in native units (bpm, m/s, W), ascending — e.g. the activity's HR
   *  and pace zones. "Zones" shades every track that has them (power also from `ftp`). */
  trackZones?: Partial<Record<StreamTrack, number[]>>;
  defaultZoneShading?: boolean;
  /** Shared cursor (seconds; NaN = none). Create with `useStreamCursor()`. */
  cursor?: MotionValue<number>;
  /** Controlled selection (e.g. a lap row click). */
  selection?: StreamSelection | null;
  onSelect?: (s: StreamSelection | null) => void;
  /** Height of the secondary tracks (power gets 1.33×). */
  trackHeight?: number;
  showControls?: boolean;
  loading?: boolean;
  className?: string;
}

interface Track {
  key: StreamTrack;
  label: string;
  unit: string;
  y: Float64Array;
  raw: Float64Array;
  lo: number;
  hi: number;
  h: number;
  top: number;
  fmt: (v: number) => string;
  ticks: number[];
}

const ZONES_DEFAULT = [0.55, 0.75, 0.9, 1.05, 1.2, 1.5];
const GUTTER = 48;
const RIGHT = 12;
const GAP = 14;
const AXIS_H = 24;
const OVERVIEW_H = 28;
/** Lap ribbon above the tracks: one pill per lap (label, hover details, tap / click selects it). */
/** Lap strip above the tracks: a mini profile of the laps (width = duration, height = output,
 *  fill = zone). The whole strip height is the hit area; phones get a taller one. */
const STRIP = { h: 26, bar: 18 };
const STRIP_TOUCH = { h: 34, bar: 24 };
/** Sideways movement (px) before a touch counts as a scrub; hold time (ms) for touch-select. */
const TOUCH_SLOP = 4;
const LONG_PRESS_MS = 450;

function quantile(a: Float64Array, q: number) {
  const v = Array.from(a).filter((x) => x === x).sort((x, y) => x - y);
  return v.length ? v[Math.min(v.length - 1, Math.floor(q * (v.length - 1)))] : 0;
}

/** Summary statistics for a time range of a stream (for selection panels). */
export function streamStats(s: ActivityStreams, startSec: number, endSec: number) {
  const t = s.t;
  const a = lowerBound(t, startSec);
  const b = Math.min(t.length, lowerBound(t, endSec) + 1);
  const avg = (arr?: (number | null)[]) => {
    if (!arr) return null;
    let sum = 0;
    let c = 0;
    for (let i = a; i < b; i++) {
      const v = arr[i];
      if (v != null) {
        sum += v;
        c++;
      }
    }
    return c ? sum / c : null;
  };
  const max = (arr?: (number | null)[]) => {
    if (!arr) return null;
    let m = -Infinity;
    for (let i = a; i < b; i++) if (arr[i] != null && arr[i]! > m) m = arr[i]!;
    return Number.isFinite(m) ? m : null;
  };
  let np: number | null = null;
  if (s.power && b - a >= 30) {
    const p = toF64(s.power.slice(a, b));
    const r = rollingMeanF64(p, 30);
    let s4 = 0;
    let c = 0;
    for (const v of r) if (v === v) {
      s4 += v ** 4;
      c++;
    }
    np = c ? (s4 / c) ** 0.25 : null;
  }
  const d0 = s.distance?.[a] ?? null;
  const d1 = s.distance?.[b - 1] ?? null;
  return {
    durationSec: (t[b - 1] ?? endSec) - (t[a] ?? startSec),
    distanceM: d0 != null && d1 != null ? d1 - d0 : null,
    avgPower: avg(s.power),
    maxPower: max(s.power),
    weightedPower: np,
    avgHr: avg(s.hr),
    maxHr: max(s.hr),
    avgSpeed: avg(s.speed),
    maxSpeed: max(s.speed),
    avgCadence: avg(s.cadence),
    maxCadence: max(s.cadence),
    /** Mechanical work, kJ (power × time). */
    workKj: (() => {
      if (!s.power) return null;
      let j = 0;
      let any = false;
      for (let i = a + 1; i < b; i++) {
        const p = s.power[i];
        if (p == null) continue;
        j += p * Math.min(5, Math.max(0, t[i]! - t[i - 1]!));
        any = true;
      }
      return any ? j / 1000 : null;
    })(),
    elevationGain: (() => {
      if (!s.altitude) return null;
      let g = 0;
      for (let i = a + 1; i < b; i++) {
        const d = (s.altitude[i] ?? 0) - (s.altitude[i - 1] ?? 0);
        if (d > 0) g += d;
      }
      return g;
    })(),
    elevationLoss: (() => {
      if (!s.altitude) return null;
      let l = 0;
      for (let i = a + 1; i < b; i++) {
        const d = (s.altitude[i] ?? 0) - (s.altitude[i - 1] ?? 0);
        if (d < 0) l -= d;
      }
      return l;
    })(),
    decouplingPct: rangeDecoupling(s, a, b),
  };
}

/**
 * Aerobic decoupling (Pw:HR / Pa:HR, %) over samples [a, b), the same formula as the activity-level
 * figure (`decoupling` in @cadence/core/metrics): positive = output per heartbeat dropped in the
 * second half (under ~5 % reads as aerobically steady). Power when present, else speed. Null for
 * ranges under 10 minutes or without heart rate.
 */
export function rangeDecoupling(s: ActivityStreams, a: number, b: number): number | null {
  const out = s.power?.some((v) => v != null && v > 0) ? s.power : s.speed;
  if (!out || !s.hr || b - a < 2) return null;
  if ((s.t[b - 1] ?? 0) - (s.t[a] ?? 0) < 600) return null;
  return coreDecoupling(out.slice(a, b), s.hr.slice(a, b));
}

export function StreamChart(props: StreamChartProps) {
  const { streams, loading, className, trackHeight = 72 } = props;
  const n = streams.t?.length ?? 0;
  const [ref, size] = useChartSize<HTMLDivElement>();
  const h = trackHeight * 5 + 120;
  const dur = n ? streams.t[n - 1] - streams.t[0] : 0;
  const avgP = streams.power ? fmtNum(streams.power.reduce<number>((a, v) => a + (v ?? 0), 0) / Math.max(1, streams.power.filter((v) => v != null).length)) : null;
  return (
    <div className={`min-w-0 ${className ?? ''}`}>
      <ChartFrame
        summary={n ? `Activity streams, ${fmtHMS(dur)}${avgP ? `, average power ${avgP} W` : ''}. Use arrow keys to scrub, plus and minus to zoom.` : 'Activity streams: none recorded'}
        loading={loading}
        empty={n < 2}
        emptyTitle="No streams"
        emptyHint="This activity has no recorded samples (manual entry or summary-only sync)."
        height={h}
        table={
          n
            ? {
                caption: 'Stream samples every 5 minutes',
                columns: ['Time', 'Power W', 'Heart rate bpm', 'Speed m/s', 'Cadence', 'Altitude m'],
                rows: streams.t.filter((_, i) => i % 300 === 0).map((tt, k) => {
                  const i = k * 300;
                  return [fmtHMS(tt), streams.power?.[i] ?? '', streams.hr?.[i] ?? '', streams.speed?.[i] ?? '', streams.cadence?.[i] ?? '', streams.altitude?.[i] ?? ''];
                }),
              }
            : undefined
        }
      >
        <div ref={ref} className="w-full">
          {size.width > 0 && <StreamInner {...props} width={size.width} trackHeight={trackHeight} />}
        </div>
      </ChartFrame>
    </div>
  );
}

const NO_LAPS: Lap[] = [];

const MILE = 1609.344;
/** Display units of a stream chart: pace or speed, distance, elevation, temperature, cadence. */
export interface StreamUnits {
  paceSport: boolean;
  /** Pace basis in metres (1000 / mile / 100 / 500). */
  pacePer: number;
  paceUnit: string;
  speedK: number;
  speedUnit: string;
  distM: number;
  distUnit: string;
  elevK: number;
  elevUnit: string;
  tempF: boolean;
  cadUnit: string;
}
export function streamUnits(sport: Sport, imperial: boolean): StreamUnits {
  const paceSport = sport === 'run' || sport === 'swim' || sport === 'row' || sport === 'walk' || sport === 'hike';
  const pacePer = sport === 'swim' ? 100 : sport === 'row' ? 500 : imperial ? MILE : 1000;
  return {
    paceSport,
    pacePer,
    paceUnit: sport === 'swim' ? '/100m' : sport === 'row' ? '/500m' : imperial ? '/mi' : '/km',
    speedK: imperial ? 2.23694 : 3.6,
    speedUnit: imperial ? 'mph' : 'km/h',
    distM: imperial ? MILE : 1000,
    distUnit: imperial ? 'mi' : 'km',
    elevK: imperial ? 3.28084 : 1,
    elevUnit: imperial ? 'ft' : 'm',
    tempF: imperial,
    cadUnit: sport === 'bike' ? 'rpm' : 'spm',
  };
}
const fmtDistU = (m: number, U: StreamUnits, digits: number) => (Number.isFinite(m) ? (m / U.distM).toFixed(digits) : '—');
/** Pace (pace sports) or speed of `mps`, with its unit. */
const fmtSpeedU = (mps: number, U: StreamUnits) => (U.paceSport ? { v: fmtPace(mps, U.pacePer), u: U.paceUnit } : { v: fmtNum(mps * U.speedK, 1), u: U.speedUnit });

function StreamInner({
  streams,
  laps: lapsIn = NO_LAPS,
  lapKinds,
  lapThreshold,
  lapNoun = 'Lap',
  targets,
  tracks: trackKeys,
  defaultHiddenTracks,
  tracksStorageKey,
  sport = 'bike',
  ftp,
  zoneBounds = ZONES_DEFAULT,
  width,
  trackHeight,
  showControls = true,
  cursor: extCursor,
  selection: ctlSel,
  onSelect,
  ...p
}: StreamChartProps & { width: number; trackHeight: number }) {
  const tk = useCanvasTokens();
  const reduce = useReducedMotion();
  const ownCursor = useStreamCursor();
  const cursor = extCursor ?? ownCursor;
  const [xAxisS, setXAxisS] = useState<StreamXAxis>(p.defaultXAxis ?? 'time');
  const xAxis = p.xAxis ?? xAxisS;
  const [smoothS, setSmoothS] = useState<StreamSmoothing>(p.defaultSmoothing ?? 0);
  const smoothing = p.smoothing ?? smoothS;
  const [zonesS, setZonesS] = useState<boolean>(p.defaultZoneShading ?? false);
  const [showTargets, setShowTargets] = useState(true);
  const planOn = showTargets && !!targets?.length;
  const zoneTracks = useMemo(() => {
    const z: Partial<Record<StreamTrack, number[]>> = { ...(p.trackZones ?? {}) };
    if (ftp && !z.power) z.power = zoneBounds.map((b) => b * ftp);
    return z;
  }, [p.trackZones, ftp, zoneBounds]);
  const hasZones = Object.values(zoneTracks).some((b) => b && b.length);
  const zoneShading = (p.zoneShading ?? zonesS) && hasZones;
  const [selS, setSelS] = useState<StreamSelection | null>(null);
  const selection = ctlSel !== undefined ? ctlSel : selS;
  const [zoomed, setZoomed] = useState(false);
  const U = useMemo(() => streamUnits(sport, p.units === 'imperial'), [sport, p.units]);
  const { paceSport, pacePer } = U;
  const laps = useMemo(() => [...lapsIn].sort((x, y) => x.startSec - y.startSec), [lapsIn]);
  const rib = width < 640 ? STRIP_TOUCH : STRIP;
  const ribbonH = laps.length > 1 ? rib.h : 0;
  /** Per lap: bar height (0.28–1 of the strip) and zone level (null = no threshold → neutral). */
  const lapBars = useMemo(() => {
    const usePower = laps.some((l) => (l.avgPower ?? 0) > 0);
    const useSpeed = !usePower && laps.some((l) => (l.avgSpeedMps ?? 0) > 0);
    const val = (l: Lap) => (usePower ? l.avgPower : useSpeed ? l.avgSpeedMps : l.avgHr) ?? null;
    const vs = laps.map(val).filter((v): v is number => v != null && v > 0);
    const lo = vs.length ? Math.min(...vs) : 0;
    const hi = vs.length ? Math.max(...vs) : 1;
    const ref = usePower ? lapThreshold?.power : useSpeed ? lapThreshold?.speedMps : undefined;
    return laps.map((l) => {
      const v = val(l);
      const f = v == null || v <= 0 ? 0 : hi > lo ? (v - lo) / (hi - lo) : 1;
      return { h: v == null || v <= 0 ? 0.18 : 0.28 + 0.72 * f, level: v != null && v > 0 && ref ? levelFor(v / ref) : null };
    });
  }, [laps, lapThreshold?.power, lapThreshold?.speedMps]);
  /** Lap (position in `laps`) containing `sec`, or -1. */
  const lapAt = useCallback(
    (sec: number) => {
      let lo = 0;
      let hi = laps.length - 1;
      let hit = -1;
      while (lo <= hi) {
        const m = (lo + hi) >> 1;
        if (laps[m].startSec <= sec) {
          hit = m;
          lo = m + 1;
        } else hi = m - 1;
      }
      if (hit < 0) return -1;
      const l = laps[hit];
      return sec <= l.startSec + l.durationSec + 1 ? hit : -1;
    },
    [laps],
  );
  const lapKind = (i: number): LapKind => lapKinds?.[laps[i].index] ?? (laps[i].isRest ? 'rest' : 'steady');

  // ── data ──
  const base = useMemo(() => {
    const n = streams.t.length;
    const t = toF64(streams.t);
    const dist = toF64(streams.distance, n);
    let last = 0;
    for (let i = 0; i < n; i++) {
      if (dist[i] !== dist[i]) dist[i] = last;
      else last = dist[i];
    }
    return {
      n,
      t,
      dist,
      power: streams.power ? toF64(streams.power) : null,
      hr: streams.hr ? toF64(streams.hr) : null,
      speed: streams.speed ? toF64(streams.speed) : null,
      cadence: streams.cadence ? toF64(streams.cadence) : null,
      altitude: streams.altitude ? toF64(streams.altitude) : null,
      grade: streams.grade ? toF64(streams.grade.map((g) => (g == null ? null : g * 100))) : null,
      temp: streams.temp ? toF64(streams.temp) : null,
      // W′ balance in kJ (Skiba), from power and the athlete's CP model
      wbal: streams.power && p.cpModel ? Float64Array.from(wPrimeBalance(streams.power, p.cpModel.cp, p.cpModel.wPrime), (j) => j / 1000) : null,
      hasDist: !!streams.distance,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streams, p.cpModel?.cp, p.cpModel?.wPrime]);

  /** Tracks with data, in order — the "Tracks" picker lists these. */
  const available = useMemo(() => {
    const want = trackKeys ?? (['power', 'hr', 'speed', 'cadence', 'altitude'] as StreamTrack[]);
    return want.filter((k) => {
      const raw = base[k];
      if (!raw) return false;
      let finite = 0;
      for (let i = 0; i < raw.length; i += 10) if (raw[i] === raw[i]) finite++;
      return finite >= 3;
    });
  }, [trackKeys, base]);
  const [hidden, setHiddenS] = useState<StreamTrack[]>(() => {
    try {
      const v = tracksStorageKey ? localStorage.getItem(tracksStorageKey) : null;
      if (v) return JSON.parse(v) as StreamTrack[];
    } catch {
      /* storage unavailable */
    }
    return defaultHiddenTracks ?? [];
  });
  const setHidden = (h: StreamTrack[]) => {
    setHiddenS(h);
    try {
      if (tracksStorageKey) localStorage.setItem(tracksStorageKey, JSON.stringify(h));
    } catch {
      /* storage unavailable */
    }
  };
  const tracks: Track[] = useMemo(() => {
    let want = available.filter((k) => !hidden.includes(k));
    if (!want.length) want = available.slice(0, 1);
    const out: Track[] = [];
    let top = 6 + ribbonH;
    for (const k of want) {
      const raw = base[k];
      if (!raw) continue;
      let finite = 0;
      for (let i = 0; i < raw.length; i += 10) if (raw[i] === raw[i]) finite++;
      if (finite < 3) continue;
      const y = k === 'altitude' || k === 'temp' || k === 'wbal' ? raw : rollingMeanF64(raw, k === 'grade' ? Math.max(5, smoothing) : smoothing);
      let lo = 0;
      let hi = 1;
      let fmt = (v: number) => fmtNum(v);
      let label: string = k;
      let unit = '';
      if (k === 'power') {
        hi = quantile(raw, 0.997) * 1.1;
        label = 'Power';
        unit = 'W';
      } else if (k === 'hr') {
        lo = Math.floor(quantile(raw, 0.01) * 0.92);
        hi = quantile(raw, 0.999) * 1.03;
        label = 'Heart rate';
        unit = 'bpm';
      } else if (k === 'speed') {
        lo = paceSport ? quantile(raw, 0.05) * 0.8 : 0;
        hi = quantile(raw, 0.995) * 1.08;
        label = paceSport ? 'Pace' : 'Speed';
        unit = paceSport ? U.paceUnit : U.speedUnit;
        fmt = paceSport ? (v) => fmtPace(v, pacePer) : (v) => fmtNum(v * U.speedK, 1);
      } else if (k === 'cadence') {
        // from the data: stroke rates (swim / row, ~20–35) sit far below pedalling or running cadence
        lo = Math.max(0, Math.floor(quantile(raw, 0.02) * 0.85));
        hi = Math.max(lo + 10, quantile(raw, 0.995) * 1.08);
        label = 'Cadence';
        unit = U.cadUnit;
      } else if (k === 'altitude') {
        const a = quantile(raw, 0);
        const b = quantile(raw, 1);
        lo = a - (b - a) * 0.15;
        hi = b + (b - a) * 0.12;
        label = 'Elevation';
        unit = U.elevUnit;
        fmt = (v) => fmtNum(v * U.elevK);
      } else if (k === 'grade') {
        const a = Math.min(-2, quantile(raw, 0.01));
        const b = Math.max(2, quantile(raw, 0.99));
        const m = Math.max(Math.abs(a), Math.abs(b)) * 1.15;
        lo = -m;
        hi = m;
        label = 'Grade';
        unit = '%';
        fmt = (v) => fmtNum(v, 1);
      } else if (k === 'wbal') {
        const w = (p.cpModel?.wPrime ?? 20000) / 1000;
        lo = Math.min(0, quantile(raw, 0)) - w * 0.05;
        hi = w * 1.05;
        label = 'W′ balance';
        unit = 'kJ';
        fmt = (v) => fmtNum(v, 1);
      } else if (k === 'temp') {
        const a = quantile(raw, 0);
        const b = quantile(raw, 1);
        lo = a - Math.max(1, (b - a) * 0.2);
        hi = b + Math.max(1, (b - a) * 0.2);
        label = 'Temperature';
        unit = U.tempF ? '°F' : '°C';
        fmt = (v) => fmtNum(U.tempF ? (v * 9) / 5 + 32 : v);
      }
      const h = k === 'power' ? Math.round(trackHeight * 1.33) : k === 'altitude' || k === 'wbal' ? Math.round(trackHeight * 0.8) : k === 'grade' || k === 'temp' ? Math.round(trackHeight * 0.7) : trackHeight;
      // One or two quiet reference values per track (DESIGN_V2: few gridlines).
      let ticks: number[] = [];
      for (const div of [1.6, 2.6, 3.6]) {
        const tickStep = niceStep((hi - lo) / div);
        ticks = [];
        for (let v = Math.ceil((lo + (hi - lo) * 0.2) / tickStep) * tickStep; v < hi - (hi - lo) * 0.12; v += tickStep) ticks.push(v);
        if (ticks.length) break;
      }
      if (ticks.length > 2) ticks.splice(0, ticks.length - 2);
      out.push({ key: k, label, unit, y, raw, lo, hi, h, top, fmt, ticks });
      top += h + GAP;
    }
    return out;
  }, [base, available, hidden, smoothing, trackHeight, paceSport, pacePer, ribbonH, U]);

  /** The one accent track: power when present, else the first track (DESIGN_V2: one accent series). */
  const primaryKey: StreamTrack | undefined = tracks.find((t) => t.key === 'power')?.key ?? tracks.find((t) => t.key !== 'altitude')?.key ?? tracks[0]?.key;
  const xs = xAxis === 'distance' && base.hasDist ? base.dist : base.t;
  const xMin = xs[0];
  const xMax = xs[base.n - 1];
  const tracksH = tracks.length ? tracks[tracks.length - 1].top + tracks[tracks.length - 1].h : 0;
  const axisTop = tracksH + 4;
  const ovTop = axisTop + AXIS_H + 6;
  const H = ovTop + OVERVIEW_H + 2;
  const plotW = Math.max(10, width - GUTTER - RIGHT);

  // ── view (animated domain in x units) ──
  const v0 = useMotionValue(xMin);
  const v1 = useMotionValue(xMax);
  const secToX = useCallback((sec: number) => {
    if (xs === base.t) return sec;
    const i = Math.min(base.n - 1, lowerBound(base.t, sec));
    return xs[i];
  }, [xs, base]);
  const xToSec = useCallback((x: number) => {
    if (xs === base.t) return x;
    const i = Math.min(base.n - 1, lowerBound(xs, x));
    return base.t[i];
  }, [xs, base]);
  // Re-map the view when the x-axis kind changes.
  const prevXs = useRef(xs);
  useEffect(() => {
    if (prevXs.current === xs) return;
    const old = prevXs.current;
    const ia = Math.min(base.n - 1, lowerBound(old, v0.get()));
    const ib = Math.min(base.n - 1, lowerBound(old, v1.get()));
    prevXs.current = xs;
    v0.jump(xs[ia]);
    v1.jump(xs[ib]);
    requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [xs]);

  const minSpan = xs === base.t ? 30 : 100;
  const setView = useCallback(
    (a: number, b: number, how: 'animate' | 'jump' = 'animate') => {
      let span = Math.max(minSpan, b - a);
      span = Math.min(span, xMax - xMin);
      let s = Math.max(xMin, Math.min(a, xMax - span));
      if (b - a < minSpan) s = Math.max(xMin, Math.min((a + b) / 2 - span / 2, xMax - span));
      const e = s + span;
      setZoomed(span < (xMax - xMin) * 0.999);
      if (how === 'jump' || reduce) {
        v0.jump(s);
        v1.jump(e);
      } else {
        animate(v0, s, spring.gentle);
        animate(v1, e, spring.gentle);
      }
    },
    [minSpan, xMax, xMin, reduce, v0, v1],
  );
  useEffect(() => {
    v0.jump(xMin);
    v1.jump(xMax);
    setZoomed(false);
  }, [streams, v0, v1, xMin, xMax]);

  // ── canvases ──
  const mainRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const readoutRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const timeRef = useRef<HTMLSpanElement>(null);
  const chipRef = useRef<HTMLDivElement>(null);
  /** In-plot value labels, one per track (written imperatively, like the readouts). */
  const labelRefs = useRef<Record<string, HTMLDivElement | null>>({});
  /** The pointer driving the cursor (surface px y; null = keyboard / external cursor). */
  const ptr = useRef<{ y: number; touch: boolean } | null>(null);
  const brush = useRef<{ a: number; b: number } | null>(null);

  const xPx = (x: number, a: number, b: number) => GUTTER + ((x - a) / (b - a)) * plotW;

  const drawMain = useCallback(() => {
    const c = mainRef.current;
    if (!c) return;
    const ctx = fitCanvas(c, width, H);
    ctx.clearRect(0, 0, width, H);
    const a = v0.get();
    const b = v1.get();
    const X = (x: number) => xPx(x, a, b);
    const i0 = Math.max(0, lowerBound(xs, a) - 1);
    const i1 = Math.min(base.n, lowerBound(xs, b) + 2);
    const nPts = Math.max(16, Math.round(plotW * 2));

    // laps (behind tracks): faint hairlines
    ctx.strokeStyle = tk.line1;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const lap of laps) {
      if (lap.index === 0) continue;
      const lx = Math.round(X(secToX(lap.startSec))) + 0.5;
      if (lx < GUTTER || lx > GUTTER + plotW) continue;
      ctx.moveTo(lx, ribbonH + 2);
      ctx.lineTo(lx, tracksH);
    }
    ctx.stroke();

    for (const tr of tracks) {
      const top = tr.top;
      const bot = top + tr.h;
      const Y = (v: number) => bot - ((v - tr.lo) / (tr.hi - tr.lo)) * tr.h;
      // grid + y ticks
      ctx.font = `400 12px ${tk.sans}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const v of tr.ticks) {
        const yy = Math.round(Y(v)) + 0.5;
        ctx.strokeStyle = tk.line1;
        ctx.beginPath();
        ctx.moveTo(GUTTER, yy);
        ctx.lineTo(GUTTER + plotW, yy);
        ctx.stroke();
        ctx.fillStyle = tk.fg3;
        ctx.fillText(tr.key === 'speed' && paceSport ? fmtPace(v, pacePer) : tr.key === 'speed' ? fmtNum(v * U.speedK) : tr.key === 'grade' ? fmtNum(v) : tr.fmt(v), GUTTER - 8, yy);
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER, top - 2, plotW, tr.h + 2);
      ctx.clip();
      // planned target bands: a soft wash behind the line, dashed band edges over it (drawn after
      // the line below), so plan vs actual reads at a glance even when the line sits in the band
      const bands: [number, number, number, number, number, number][] = [];
      if (planOn) {
        for (const tg of targets!) {
          if (tg.metric !== tr.key) continue;
          const xa = X(secToX(tg.startSec));
          const xb = X(secToX(tg.endSec));
          if (xb < GUTTER || xa > GUTTER + plotW) continue;
          const ramp = tg.from != null && tg.to != null;
          const half = (tg.high - tg.low) / 2;
          const ya0 = Y(ramp ? tg.from! + half : tg.high);
          const ya1 = Y(ramp ? tg.to! + half : tg.high);
          const yb0 = Y(ramp ? tg.from! - half : tg.low);
          const yb1 = Y(ramp ? tg.to! - half : tg.low);
          bands.push([xa, xb, Math.min(ya0, yb0 - 2), Math.min(ya1, yb1 - 2), yb0, yb1]);
          ctx.beginPath();
          ctx.moveTo(xa, Math.min(ya0, yb0 - 2));
          ctx.lineTo(xb, Math.min(ya1, yb1 - 2));
          ctx.lineTo(xb, yb1);
          ctx.lineTo(xa, yb0);
          ctx.closePath();
          ctx.fillStyle = tk.fg1;
          ctx.globalAlpha = tk.theme === 'light' ? 0.08 : 0.1;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }
      const idx = lttbIndices(xs, tr.y, i0, i1, nPts);
      // path
      const path = new Path2D();
      const fillPath = new Path2D();
      let open = false;
      let firstX = 0;
      let lastX = 0;
      const closeFill = () => {
        if (open) {
          fillPath.lineTo(lastX, bot);
          fillPath.lineTo(firstX, bot);
          fillPath.closePath();
        }
      };
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k];
        if (i < 0) {
          closeFill();
          open = false;
          continue;
        }
        const px = X(xs[i]);
        const py = Y(tr.y[i]);
        if (!open) {
          path.moveTo(px, py);
          fillPath.moveTo(px, bot);
          fillPath.lineTo(px, py);
          firstX = px;
          open = true;
        } else {
          path.lineTo(px, py);
          fillPath.lineTo(px, py);
        }
        lastX = px;
      }
      closeFill();
      const zb = zoneShading ? zoneTracks[tr.key] : undefined;
      if (zb?.length && tr.key !== primaryKey) drawZoneDensity(ctx, idx, xs, tr, X, Y, bot, 1, zb, tk);
      if (tr.key === primaryKey) {
        if (zb?.length) {
          drawZoneDensity(ctx, idx, xs, tr, X, Y, bot, 1, zb, tk);
        } else {
          // soft vertical fade of the metric colour (≤ 12 %)
          const fade = tk.metricFade[tr.key as StreamMetric] ?? [tk.a3, tk.a1];
          const g = ctx.createLinearGradient(0, top, 0, bot);
          g.addColorStop(0, fade[0]);
          g.addColorStop(1, fade[1]);
          ctx.fillStyle = g;
          ctx.fill(fillPath);
        }
        ctx.strokeStyle = tk.metrics[tr.key as StreamMetric] ?? tk.accent;
        ctx.lineWidth = 1.25;
      } else if (tr.key === 'altitude' || tr.key === 'wbal') {
        ctx.fillStyle = tk.s2;
        ctx.fill(fillPath);
        ctx.strokeStyle = tk.fg4;
        ctx.lineWidth = 1;
      } else {
        ctx.strokeStyle = tk.metrics[tr.key as StreamMetric] ?? tk.fg3;
        ctx.lineWidth = tr.key === 'hr' ? 1.25 : 1;
        if (tr.key === 'cadence') ctx.globalAlpha = 0.85;
      }
      ctx.lineJoin = 'round';
      ctx.stroke(path);
      ctx.globalAlpha = 1;
      if (bands.length) {
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = tk.fg1;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        for (const [xa, xb, ya0, ya1, yb0, yb1] of bands) {
          ctx.moveTo(xa, ya0);
          ctx.lineTo(xb, ya1);
          ctx.moveTo(xa, yb0);
          ctx.lineTo(xb, yb1);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
      ctx.restore();

      // label (top-left, inside): sentence case, 12px sans, fg-3 on a soft halo so the line can pass under it
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = `400 12px ${tk.sans}`;
      ctx.lineJoin = 'round';
      ctx.lineWidth = 4;
      ctx.strokeStyle = bgRef.current || tk.canvas;
      ctx.strokeText(tr.label, GUTTER + 8, top + 2);
      ctx.fillStyle = tk.fg3;
      ctx.fillText(tr.label, GUTTER + 8, top + 2);
    }

    // x axis
    ctx.font = `400 12px ${tk.sans}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    ctx.fillStyle = tk.fg3;
    const span = b - a;
    const isTime = xs === base.t;
    const steps = isTime ? [10, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600, 7200] : [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20].map((k) => k * U.distM);
    const step = steps.find((s) => (plotW / (span / s)) >= 96) ?? steps[steps.length - 1];
    for (let v = Math.ceil(a / step) * step; v <= b; v += step) {
      const px = X(v);
      if (px < GUTTER + 12 || px > GUTTER + plotW - 12) continue;
      const lbl = isTime ? (span > 3600 || v >= 3600 ? fmtHM2(v) : fmtHMS(v)) : fmtDistU(v, U, step < U.distM * 0.1 ? 2 : step < U.distM ? 1 : 0);
      ctx.fillText(lbl, px, axisTop + 6);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = tk.fg4;
    ctx.fillText(isTime ? 'h:mm' : U.distUnit, GUTTER - 10, axisTop + 6);

    // overview
    const ovX = (x: number) => GUTTER + ((x - xMin) / (xMax - xMin)) * plotW;
    const ovTr = tracks.find((t) => t.key === 'altitude') ?? tracks[0];
    if (ovTr) {
      const oIdx = lttbIndices(xs, ovTr.y, 0, base.n, Math.round(plotW));
      const Y = (v: number) => ovTop + OVERVIEW_H - 2 - ((v - ovTr.lo) / (ovTr.hi - ovTr.lo)) * (OVERVIEW_H - 6);
      ctx.beginPath();
      ctx.moveTo(GUTTER, ovTop + OVERVIEW_H);
      for (const i of oIdx) if (i >= 0) ctx.lineTo(ovX(xs[i]), Y(ovTr.y[i]));
      ctx.lineTo(GUTTER + plotW, ovTop + OVERVIEW_H);
      ctx.closePath();
      ctx.fillStyle = tk.s2;
      ctx.fill();
      // window: the visible range reads brighter; outside is dimmed. Quiet grips only when zoomed.
      const wa = ovX(a);
      const wb = ovX(b);
      if (zoomedRef.current) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(wa, ovTop, Math.max(0, wb - wa), OVERVIEW_H);
        ctx.clip();
        ctx.beginPath();
        ctx.moveTo(GUTTER, ovTop + OVERVIEW_H);
        for (const i of oIdx) if (i >= 0) ctx.lineTo(ovX(xs[i]), Y(ovTr.y[i]));
        ctx.lineTo(GUTTER + plotW, ovTop + OVERVIEW_H);
        ctx.closePath();
        ctx.fillStyle = tk.fg4;
        ctx.globalAlpha = 0.45;
        ctx.fill();
        ctx.restore();
        ctx.globalAlpha = 1;
        ctx.fillStyle = tk.fg3;
        for (const hx of [wa + 2, wb - 2]) {
          roundRect(ctx, hx - 1, ovTop + OVERVIEW_H / 2 - 6, 2, 12, 1);
          ctx.fill();
        }
      }
    }
    positionChip();
    positionLapTip();
    drawOverlay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, H, tracks, xs, base, laps, tk, plotW, zoneShading, zoneTracks, secToX, tracksH, axisTop, ovTop, xMin, xMax, paceSport, pacePer, primaryKey, ribbonH, planOn, targets, U]);

  const zoomedRef = useRef(false);
  // Background of the card the chart sits on (for the cursor-dot rings).
  const bgRef = useRef('');
  zoomedRef.current = zoomed;
  const selRef = useRef(selection);
  selRef.current = selection;
  const averagesRef = useRef(p.averages);
  averagesRef.current = p.averages;
  /** Lap (position in `laps`) under the pointer in the ribbon — drawn by the overlay, detailed by the tip. */
  const lapHoverRef = useRef<number | null>(null);
  const [lapTip, setLapTip] = useState<number | null>(null);
  const lapTipRef = useRef<HTMLDivElement>(null);
  const setLapHover = (i: number | null) => {
    if (lapHoverRef.current === i) return;
    lapHoverRef.current = i;
    setLapTip(i);
    requestOverlayRef.current?.();
  };
  const requestOverlayRef = useRef<(() => void) | null>(null);

  const drawOverlay = useCallback(() => {
    const c = overRef.current;
    if (!c) return;
    const ctx = fitCanvas(c, width, H);
    ctx.clearRect(0, 0, width, H);
    const a = v0.get();
    const b = v1.get();
    const X = (x: number) => xPx(x, a, b);
    // selection
    const sel = selRef.current;
    const drawBand = (xa: number, xb: number, handles: boolean, strength = 1) => {
      const l = Math.max(GUTTER, Math.min(xa, xb));
      const r = Math.min(GUTTER + plotW, Math.max(xa, xb));
      if (r <= l) return;
      // soft neutral wash, no edge lines (DESIGN_V2 rule 5)
      ctx.fillStyle = tk.fg1;
      ctx.globalAlpha = (tk.theme === 'light' ? 0.05 : 0.06) * strength;
      roundRect(ctx, l, ribbonH, r - l, tracksH - ribbonH, 4);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (handles) {
        const mid = (ribbonH + tracksH) / 2;
        ctx.fillStyle = tk.fg3;
        for (const hx of [l, r]) {
          roundRect(ctx, hx - 1.5, mid - 10, 3, 20, 1.5);
          ctx.fill();
        }
      }
    };
    const selLap = sel ? laps.findIndex((l) => Math.abs(l.startSec - sel.startSec) < 1.5 && Math.abs(l.startSec + l.durationSec - sel.endSec) < 1.5) : -1;
    const hovLap = lapHoverRef.current;
    if (sel) drawBand(X(secToX(sel.startSec)), X(secToX(sel.endSec)), true);
    if (hovLap != null && hovLap !== selLap && laps[hovLap]) drawBand(X(secToX(laps[hovLap].startSec)), X(secToX(laps[hovLap].startSec + laps[hovLap].durationSec)), false, 0.8);
    if (brush.current) drawBand(X(brush.current.a), X(brush.current.b), false);

    // lap strip: a mini profile of the laps — width = duration, height = the lap's output, fill =
    // its zone (neutral without a threshold). The hovered / selected lap lifts and the rest dim.
    if (ribbonH) {
      const floor = rib.h - 3;
      const focus = hovLap ?? (selLap >= 0 ? selLap : null);
      for (let i = 0; i < laps.length; i++) {
        const lap = laps[i];
        const la = X(secToX(lap.startSec));
        const lb = X(secToX(lap.startSec + lap.durationSec));
        const l = Math.max(GUTTER, la);
        const r = Math.min(GUTTER + plotW, lb);
        if (r - l < 0.5) continue;
        const gap = r - l > 4 ? 1 : 0;
        const x0 = l + (la >= GUTTER ? gap : 0);
        const w = Math.max(1, r - x0 - (lb <= GUTTER + plotW ? gap : 0));
        const bar = lapBars[i];
        const lift = i === focus ? 2 : 0;
        const bh = Math.max(3, bar.h * rib.bar);
        const top = floor - bh - lift;
        const col = bar.level ? tk.zones[bar.level - 1] : tk.fg3;
        ctx.fillStyle = col;
        ctx.globalAlpha = (focus != null && i !== focus ? 0.32 : 1) * (bar.level ? 0.85 : 0.55);
        roundRect(ctx, x0, top, w, bh, Math.min(2.5, w / 2));
        ctx.fill();
        if (i === selLap) {
          // a short ink tick under the selected lap
          ctx.globalAlpha = 1;
          ctx.fillStyle = tk.fg1;
          roundRect(ctx, x0, floor + 1, w, 1.5, 0.75);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }

    // cursor
    const sec = cursor.get();
    const readouts = readoutRefs.current;
    if (Number.isFinite(sec)) {
      const i = Math.min(base.n - 1, lowerBound(base.t, sec));
      const xv = xs[i];
      const px = X(xv);
      if (px >= GUTTER - 0.5 && px <= GUTTER + plotW + 0.5) {
        const rx = Math.round(px) + 0.5;
        ctx.strokeStyle = tk.fg4;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(rx, ribbonH);
        ctx.lineTo(rx, tracksH);
        ctx.stroke();
        // overview tick
        const ox = GUTTER + ((xv - xMin) / (xMax - xMin)) * plotW;
        ctx.beginPath();
        ctx.moveTo(Math.round(ox) + 0.5, ovTop);
        ctx.lineTo(Math.round(ox) + 0.5, ovTop + OVERVIEW_H);
        ctx.stroke();
        for (const tr of tracks) {
          const v = tr.y[i];
          if (v !== v) continue;
          const py = tr.top + tr.h - ((v - tr.lo) / (tr.hi - tr.lo)) * tr.h;
          ctx.beginPath();
          ctx.arc(px, Math.max(tr.top, Math.min(tr.top + tr.h, py)), 3, 0, Math.PI * 2);
          ctx.fillStyle = tk.metrics[tr.key as StreamMetric] ?? tk.fg3;
          ctx.strokeStyle = bgRef.current || tk.canvas;
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.fill();
        }
      }
      for (const tr of tracks) {
        const el = readouts[tr.key];
        if (el) el.textContent = tr.y[i] === tr.y[i] ? tr.fmt(tr.y[i]) : '—';
      }
      const li = ribbonH ? lapAt(base.t[i]) : -1;
      const where = `${fmtHMS(base.t[i])}${base.hasDist ? ` · ${fmtDistU(base.dist[i], U, 2)} ${U.distUnit}` : ''}${li >= 0 ? ` · ${lapNoun} ${laps[li].index + 1}` : ''}`;
      if (timeRef.current) timeRef.current.textContent = where;
      placeLabels(i, px, where);
    } else {
      placeLabels(-1, 0, '');
      // no cursor: show averages over selection or whole activity
      const s = sel;
      const ia = s ? lowerBound(base.t, s.startSec) : 0;
      const ib = s ? Math.min(base.n, lowerBound(base.t, s.endSec) + 1) : base.n;
      for (const tr of tracks) {
        const el = readouts[tr.key];
        if (!el) continue;
        const given = averagesRef.current?.[tr.key];
        if (given != null) {
          el.textContent = tr.fmt(given);
          continue;
        }
        let sum = 0;
        let cnt = 0;
        for (let i = ia; i < ib; i++) {
          const v = tr.raw[i];
          if (v === v) {
            sum += v;
            cnt++;
          }
        }
        el.textContent = cnt ? tr.fmt(sum / cnt) : '—';
      }
      if (timeRef.current) timeRef.current.textContent = s ? `Average · ${fmtHMS(s.endSec - s.startSec)}` : 'Average · whole activity';
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, H, tk, tracks, xs, base, plotW, tracksH, secToX, cursor, xMin, xMax, ovTop, primaryKey, laps, lapAt, ribbonH, rib, lapBars, lapNoun, U]);

  /** In-plot labels at the cursor: write all, measure all, then position (one layout per frame). */
  const placeLabels = (i: number, px: number, where: string) => {
    const els = labelRefs.current;
    const inView = i >= 0 && px >= GUTTER - 0.5 && px <= GUTTER + plotW + 0.5;
    const p = ptr.current;
    const active = p ? tracks.find((tr) => p.y >= tr.top - GAP / 2 && p.y <= tr.top + tr.h + GAP / 2) : undefined;
    const timeOn = active ?? tracks[0];
    const shown: { tr: Track; el: HTMLDivElement }[] = [];
    for (const tr of tracks) {
      const el = els[tr.key];
      if (!el) continue;
      const v = inView ? tr.y[i] : NaN;
      if (v !== v) {
        el.style.visibility = 'hidden';
        continue;
      }
      (el.firstElementChild as HTMLElement).textContent = tr.fmt(v);
      const t = el.lastElementChild as HTMLElement;
      t.textContent = tr === timeOn ? where : '';
      t.style.display = tr === timeOn ? 'block' : 'none';
      shown.push({ tr, el });
    }
    const sizes = shown.map(({ el }) => [el.offsetWidth, el.offsetHeight] as const);
    const touch = !!p?.touch;
    shown.forEach(({ tr, el }, k) => {
      const [w, h] = sizes[k];
      const dotY = tr.top + tr.h - ((tr.y[i] - tr.lo) / (tr.hi - tr.lo)) * tr.h;
      const onFinger = tr === active && p;
      const pos = placeLabel({
        x: px,
        y: onFinger ? p.y : Math.max(tr.top, Math.min(tr.top + tr.h, dotY)),
        w,
        h,
        bounds: { left: GUTTER, right: GUTTER + plotW, top: tr.top, bottom: tr.top + tr.h },
        gap: touch ? 20 : 10,
        prefer: touch ? 'left' : 'right',
        align: onFinger && touch ? 'above' : 'center',
      });
      el.style.transform = `translate(${Math.round(pos.x)}px, ${Math.round(pos.y)}px)`;
      el.style.visibility = 'visible';
    });
  };

  const requestDraw = useRafCallback(drawMain);
  const requestOverlay = useRafCallback(drawOverlay);
  requestOverlayRef.current = requestOverlay;

  /** Lap tip: under the ribbon, centred on the visible part of the lap, kept inside the chart. */
  const positionLapTip = () => {
    const el = lapTipRef.current;
    const i = lapHoverRef.current;
    if (!el || i == null || !laps[i]) return;
    const a = v0.get();
    const b = v1.get();
    const lap = laps[i];
    const l = Math.max(GUTTER, xPx(secToX(lap.startSec), a, b));
    const r = Math.min(GUTTER + plotW, xPx(secToX(lap.startSec + lap.durationSec), a, b));
    const w = el.offsetWidth;
    const x = Math.max(0, Math.min(width - w, (l + r) / 2 - w / 2));
    el.style.transform = `translate(${Math.round(x)}px, ${ribbonH + 2}px)`;
    el.style.opacity = r > l ? '1' : '0';
  };
  useLayoutEffect(positionLapTip);

  const positionChip = () => {
    const el = chipRef.current;
    const s = selRef.current;
    if (!el || !s) return;
    const a = v0.get();
    const b = v1.get();
    const l = Math.max(GUTTER, xPx(secToX(s.startSec), a, b));
    const r = Math.min(GUTTER + plotW, xPx(secToX(s.endSec), a, b));
    const mid = (l + r) / 2;
    const w = el.offsetWidth;
    el.style.transform = `translateX(${Math.max(0, Math.min(width - w, mid - w / 2))}px)`;
    el.style.opacity = r > l ? '1' : '0';
  };

  useEffect(() => {
    const el = surfRef.current;
    const v = el ? getComputedStyle(el).getPropertyValue('--chart-bg').trim() : '';
    bgRef.current = v && !v.startsWith('var(') ? v : '';
    requestDraw();
  }, [requestDraw, drawMain, tk]);
  useEffect(() => {
    requestOverlay();
  }, [selection, requestOverlay, p.averages]);
  useEffect(() => {
    const u0 = v0.on('change', requestDraw);
    const u1 = v1.on('change', requestDraw);
    const uc = cursor.on('change', requestOverlay);
    document.fonts?.ready.then(requestDraw);
    return () => {
      u0();
      u1();
      uc();
    };
  }, [v0, v1, cursor, requestDraw, requestOverlay]);

  // ── interaction ──
  const surfRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: 'brush' | 'pan' | 'ov' | 'pending' | 'scrub' | 'lap'; startX: number; startY: number; a0: number; b0: number; moved: boolean } | null>(null);
  const longPress = useRef<number | undefined>(undefined);
  const lastType = useRef('mouse');
  const cancelLongPress = () => {
    window.clearTimeout(longPress.current);
    longPress.current = undefined;
  };
  useEffect(() => cancelLongPress, []);
  const pointers = useRef(new Map<number, number>());
  const pinch = useRef<{ d: number; a: number; b: number; mid: number } | null>(null);

  const relX = (e: { clientX: number }) => e.clientX - (surfRef.current?.getBoundingClientRect().left ?? 0);
  const relY = (e: { clientY: number }) => e.clientY - (surfRef.current?.getBoundingClientRect().top ?? 0);
  const pxToX = (px: number) => {
    const a = v0.get();
    const b = v1.get();
    return a + ((Math.max(GUTTER, Math.min(GUTTER + plotW, px)) - GUTTER) / plotW) * (b - a);
  };
  /** Stop inspecting a point (touch has no hover-out): the readout returns to the range averages. */
  const clearCursor = useCallback(() => {
    ptr.current = null;
    cursor.set(Number.NaN);
  }, [cursor]);
  const commitSel = useCallback(
    (s: StreamSelection | null) => {
      setSelS(s);
      onSelect?.(s);
      clearCursor();
    },
    [onSelect, clearCursor],
  );
  // touch: a tap outside the chart ends the inspection
  useEffect(() => {
    const off = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || surfRef.current?.contains(e.target as Node)) return;
      if (Number.isFinite(cursor.get())) clearCursor();
    };
    document.addEventListener('pointerdown', off, true);
    return () => document.removeEventListener('pointerdown', off, true);
  }, [cursor, clearCursor]);
  const lapAtPx = (px: number) => (ribbonH ? lapAt(xToSec(pxToX(px))) : -1);
  const lapSpan = (l: Lap): StreamSelection => ({ startSec: l.startSec, endSec: l.startSec + l.durationSec });
  const isLapSelected = (l: Lap) => {
    const s = selRef.current;
    return !!s && Math.abs(s.startSec - l.startSec) < 1.5 && Math.abs(s.endSec - (l.startSec + l.durationSec)) < 1.5;
  };
  /** Select lap `i` (clamped) and pan a zoomed view so it is in sight. */
  const goLap = (i: number) => {
    const l = laps[Math.max(0, Math.min(laps.length - 1, i))];
    if (!l) return;
    commitSel(lapSpan(l));
    const a = v0.get();
    const b = v1.get();
    const la = secToX(l.startSec);
    const lb = secToX(l.startSec + l.durationSec);
    if (la < a || lb > b) setView(Math.min(a, la), Math.max(b, lb));
  };
  /** Click / tap a lap bar: select that lap (again = clear). */
  const toggleLap = (i: number) => {
    const l = laps[i];
    if (!l) return;
    commitSel(isLapSelected(l) ? null : lapSpan(l));
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const x = relX(e);
    const y = relY(e);
    lastType.current = e.pointerType;
    pointers.current.set(e.pointerId, x);
    surfRef.current?.setPointerCapture(e.pointerId);
    cancelLongPress();
    if (pointers.current.size === 2) {
      const [p1, p2] = [...pointers.current.values()];
      pinch.current = { d: Math.abs(p1 - p2), a: v0.get(), b: v1.get(), mid: pxToX((p1 + p2) / 2) };
      drag.current = null;
      brush.current = null;
      return;
    }
    if (y >= ovTop) {
      const ovToX = (px: number) => xMin + ((px - GUTTER) / plotW) * (xMax - xMin);
      const a = v0.get();
      const b = v1.get();
      const xv = ovToX(x);
      if (xv < a || xv > b) setView(xv - (b - a) / 2, xv + (b - a) / 2, 'animate');
      drag.current = { mode: 'ov', startX: x, startY: y, a0: xv < a || xv > b ? xv - (b - a) / 2 : a, b0: xv < a || xv > b ? xv + (b - a) / 2 : b, moved: false };
      return;
    }
    if (y > tracksH) return;
    if (ribbonH && y < ribbonH) {
      // lap strip: tap / click selects the lap; on touch, sliding along it steps through laps
      drag.current = { mode: 'lap', startX: x, startY: y, a0: v0.get(), b0: v1.get(), moved: false };
      return;
    }
    if (e.pointerType === 'touch') {
      // Undecided until the finger moves: sideways = scrub; vertical = the browser scrolls
      // (pointercancel); held still = long-press, then drag selects.
      drag.current = { mode: 'pending', startX: x, startY: y, a0: v0.get(), b0: v1.get(), moved: false };
      longPress.current = window.setTimeout(() => {
        const d = drag.current;
        if (d?.mode !== 'pending') return;
        d.mode = 'brush';
        ptr.current = { y: d.startY, touch: true };
        cursor.set(xToSec(pxToX(d.startX)));
        navigator.vibrate?.(8);
        requestOverlay();
      }, LONG_PRESS_MS);
      return;
    }
    drag.current = { mode: 'brush', startX: x, startY: y, a0: v0.get(), b0: v1.get(), moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const x = relX(e);
    const y = relY(e);
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, x);
    if (pinch.current && pointers.current.size === 2) {
      const [p1, p2] = [...pointers.current.values()];
      const d = Math.max(10, Math.abs(p1 - p2));
      const k = pinch.current.d / d;
      const span = (pinch.current.b - pinch.current.a) * k;
      const f = (pinch.current.mid - pinch.current.a) / (pinch.current.b - pinch.current.a);
      setView(pinch.current.mid - span * f, pinch.current.mid + span * (1 - f), 'jump');
      return;
    }
    const d = drag.current;
    if (d?.mode === 'lap') {
      const dx = Math.abs(x - d.startX);
      if (!d.moved && dx > TOUCH_SLOP && dx >= Math.abs(y - d.startY)) d.moved = true;
      if (d.moved && e.pointerType !== 'touch') {
        // a mouse drag that starts on the strip selects a range like anywhere else
        d.mode = 'brush';
        setLapHover(null);
      } else {
        if (d.moved) {
          // touch slide along the strip: the lap under the finger becomes the selection
          const li = lapAtPx(x);
          if (li >= 0 && !isLapSelected(laps[li])) {
            commitSel(lapSpan(laps[li]));
            navigator.vibrate?.(4);
          }
        }
        return;
      }
    }
    if (!d && e.pointerType !== 'touch' && ribbonH) {
      const li = y < ribbonH ? lapAtPx(x) : -1;
      setLapHover(li >= 0 ? li : null);
    }
    if (d?.mode === 'pending') {
      const dx = Math.abs(x - d.startX);
      if (dx < TOUCH_SLOP || dx < Math.abs(y - d.startY)) return; // vertical: leave it to the browser
      cancelLongPress();
      d.mode = 'scrub';
    }
    ptr.current = { y, touch: e.pointerType === 'touch' };
    if (d) {
      if (Math.abs(x - d.startX) > 4) d.moved = true;
      if (d.mode === 'ov') {
        const dx = ((x - d.startX) / plotW) * (xMax - xMin);
        setView(d.a0 + dx, d.b0 + dx, 'jump');
        return;
      }
      if (d.mode === 'brush' && d.moved) {
        brush.current = { a: pxToX(d.startX), b: pxToX(x) };
      }
    }
    if (d?.mode === 'brush' || d?.mode === 'scrub' || (y <= tracksH + 2 && y >= ribbonH)) {
      cursor.set(xToSec(pxToX(x)));
    } else if (ribbonH && y < ribbonH && !d) {
      // the lap ribbon shows the lap's details instead of a scrub cursor
      ptr.current = null;
      cursor.set(Number.NaN);
    }
    requestOverlay();
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    cancelLongPress();
    const d = drag.current;
    drag.current = null;
    if (d?.mode === 'lap') {
      if (!d.moved) {
        const li = lapAtPx(relX(e));
        if (li >= 0) toggleLap(li);
      }
      requestOverlay();
      return;
    }
    if (d?.mode === 'pending') {
      // tap: inspect this point (kept after lifting; there is no hover on touch)
      ptr.current = { y: relY(e), touch: true };
      cursor.set(xToSec(pxToX(relX(e))));
    }
    if (d?.mode === 'brush' && d.moved && brush.current) {
      const a = Math.min(brush.current.a, brush.current.b);
      const b = Math.max(brush.current.a, brush.current.b);
      brush.current = null;
      commitSel({ startSec: xToSec(a), endSec: xToSec(b) });
    }
    requestOverlay();
  };
  /** The browser took the gesture (a vertical drag became a page scroll): clear cleanly. */
  const onPointerCancel = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    cancelLongPress();
    drag.current = null;
    brush.current = null;
    ptr.current = null;
    setLapHover(null);
    cursor.set(Number.NaN);
    requestOverlay();
  };
  const onPointerLeave = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch' || drag.current) return;
    setLapHover(null);
    ptr.current = null;
    cursor.set(Number.NaN);
  };
  const resetZoom = useCallback(() => setView(xMin, xMax), [setView, xMin, xMax]);
  const zoomToSel = useCallback(() => {
    const s = selRef.current;
    if (!s) return;
    const a = secToX(s.startSec);
    const b = secToX(s.endSec);
    const pad = (b - a) * 0.06;
    setView(a - pad, b + pad);
  }, [secToX, setView]);
  const onDoubleClick = () => {
    commitSel(null);
    resetZoom();
  };

  useEffect(() => {
    const el = surfRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const a = v0.get();
      const b = v1.get();
      const span = b - a;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const k = Math.exp(Math.max(-0.5, Math.min(0.5, e.deltaY * 0.01)));
        const mx = pxToX(relX(e));
        const f = (mx - a) / span;
        const ns = span * k;
        setView(mx - ns * f, mx + ns * (1 - f), 'jump');
      } else if ((e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) && zoomedRef.current) {
        e.preventDefault();
        const dx = ((e.shiftKey ? e.deltaY : e.deltaX) / plotW) * span;
        setView(a + dx, b + dx, 'jump');
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plotW, setView]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const a = v0.get();
    const b = v1.get();
    const span = b - a;
    const cur = cursor.get();
    const cx = Number.isFinite(cur) ? secToX(cur) : (a + b) / 2;
    let handled = true;
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowLeft': {
        const step = span * (e.shiftKey ? 0.1 : 0.01) * (e.key === 'ArrowRight' ? 1 : -1);
        const nx = Math.max(xMin, Math.min(xMax, cx + step));
        cursor.set(xToSec(nx));
        if (nx > b || nx < a) setView(nx - span / 2, nx + span / 2);
        break;
      }
      case '+':
      case '=':
        setView(cx - span * 0.35, cx + span * 0.35);
        break;
      case '-':
      case '_':
        setView(cx - span * 0.75, cx + span * 0.75);
        break;
      case '0':
        resetZoom();
        break;
      case 'z':
      case 'Z':
        zoomToSel();
        break;
      case '[':
      case ']': {
        if (!ribbonH) {
          handled = false;
          break;
        }
        const s0 = selRef.current;
        const at = s0 ? laps.findIndex(isLapSelected) : Number.isFinite(cur) ? lapAt(cur) : -1;
        goLap(at < 0 ? (e.key === ']' ? 0 : laps.length - 1) : at + (e.key === ']' ? 1 : -1));
        break;
      }
      case 'Escape':
        setLapHover(null);
        if (selRef.current) commitSel(null);
        else cursor.set(Number.NaN);
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  };

  const selLapIdx = selection ? laps.findIndex((l) => Math.abs(l.startSec - selection.startSec) < 1.5 && Math.abs(l.startSec + l.durationSec - selection.endSec) < 1.5) : -1;
  const selStats = useMemo(() => (selection ? streamStats(streams, selection.startSec, selection.endSec) : null), [selection, streams]);
  useEffect(() => {
    requestAnimationFrame(positionChip);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, selStats]);

  return (
    <div className="relative">
      {showControls && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {base.hasDist && (
              <ChartSegmented
                size="xs"
                ariaLabel="X axis"
                value={xAxis}
                options={[
                  { value: 'time', label: 'Time' },
                  { value: 'distance', label: 'Distance' },
                ]}
                onChange={(v) => {
                  setXAxisS(v);
                  p.onXAxisChange?.(v);
                }}
              />
            )}
            <ChartSegmented
              size="xs"
              ariaLabel="Smoothing"
              value={String(smoothing) as '0' | '5' | '30'}
              options={[
                { value: '0', label: 'Raw' },
                { value: '5', label: '5s' },
                { value: '30', label: '30s' },
              ]}
              onChange={(v) => {
                const s = Number(v) as StreamSmoothing;
                setSmoothS(s);
                p.onSmoothingChange?.(s);
              }}
            />
            {available.length > 1 && <TrackPicker available={available} hidden={hidden} onChange={setHidden} />}
            {!!targets?.length && (
              <button
                type="button"
                aria-pressed={showTargets}
                title="Planned targets as bands on the chart"
                onClick={() => setShowTargets((v) => !v)}
                className={`h-6 rounded-md px-2.5 text-label transition-colors duration-(--dur-fast) max-sm:h-9 max-sm:px-3 ${showTargets ? 'bg-surface-active text-fg-1' : 'bg-surface-2 text-fg-2 hover:text-fg-1'}`}
              >
                Plan
              </button>
            )}
            {hasZones && (
              <button
                type="button"
                title="Shade each track by training zone"
                aria-pressed={zoneShading}
                onClick={() => setZonesS((z) => !z)}
                className={`h-6 rounded-md px-2.5 text-label transition-colors duration-(--dur-fast) max-sm:h-9 max-sm:px-3 ${zoneShading ? 'bg-surface-active text-fg-1' : 'bg-surface-2 text-fg-2 hover:text-fg-1'}`}
              >
                Zones
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden text-label text-fg-3 lg:inline">Drag to select · {typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform) ? '⌘' : 'Ctrl'} scroll to zoom</span>
            <button
              type="button"
              onClick={resetZoom}
              disabled={!zoomed}
              className={`${zoomed ? '' : 'max-sm:hidden '}h-6 max-sm:h-9 rounded-md px-2.5 text-label text-fg-2 transition-colors duration-(--dur-fast) enabled:hover:bg-surface-2 enabled:hover:text-fg-1 disabled:opacity-40`}
            >
              Reset zoom
            </button>
          </div>
        </div>
      )}
      {/* readout row: phones get one tight line of metrics under a small caption */}
      <div className={cn('mb-3', width < 640 ? 'flex flex-col gap-1' : 'flex flex-wrap items-end gap-x-7 gap-y-2')} aria-hidden>
        <div className={cn('flex gap-0.5', width < 640 ? 'items-baseline gap-1.5' : 'min-w-36 flex-col')}>
          <span className="text-label text-fg-3">Cursor</span>
          <span ref={timeRef} className={cn('num text-fg-2', width < 640 ? 'text-label' : 'text-body-sm')}>
            Average · whole activity
          </span>
        </div>
        <div className={cn(width < 640 ? 'grid gap-x-3' : 'contents')} style={width < 640 ? { gridTemplateColumns: `repeat(${Math.min(3, tracks.length)}, minmax(0, 1fr))`, rowGap: 6 } : undefined}>
          {tracks.map((tr) => (
            <div key={tr.key} className="flex min-w-0 flex-col gap-0.5">
              <span className="flex items-center gap-1.5 truncate text-label text-fg-3">
                <span className="h-0.5 w-2.5 shrink-0 rounded-full" style={{ background: tk.metrics[tr.key as StreamMetric] ?? tk.fg4 }} />
                {tr.label}
              </span>
              <span className="flex items-baseline gap-1 whitespace-nowrap">
                <span ref={(el) => void (readoutRefs.current[tr.key] = el)} className={cn('num', width < 640 ? (tr.key === primaryKey ? 'text-body-lg text-fg-1' : 'text-body text-fg-2') : cn('min-w-[4ch]', tr.key === primaryKey ? 'text-stat-sm text-fg-1' : 'text-body-lg text-fg-2'))}>
                  —
                </span>
                <span className="text-label text-fg-3">{tr.unit}</span>
              </span>
            </div>
          ))}
        </div>
      </div>
      {ribbonH > 0 && (
        <LapBar
          laps={laps}
          sel={selLapIdx}
          kind={lapKind}
          noun={lapNoun}
          U={U}
          touch={width < 640}
          onStep={(dir) => goLap(selLapIdx < 0 ? (dir > 0 ? 0 : laps.length - 1) : selLapIdx + dir)}
          onClear={() => commitSel(null)}
        />
      )}
      <div
        ref={surfRef}
        className="relative touch-pan-y select-none rounded-xs focus-visible:outline-offset-4"
        style={{ height: H, cursor: 'crosshair' }}
        tabIndex={0}
        role="application"
        aria-roledescription="activity streams"
        aria-label={`Activity streams. Left and right arrows move the cursor, plus and minus zoom, Z zooms to the selection, 0 resets.${ribbonH ? ' Square brackets select the previous or next lap.' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
        onContextMenu={(e) => lastType.current === 'touch' && e.preventDefault()}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
      >
        <canvas ref={mainRef} className="absolute inset-0" aria-hidden />
        <canvas ref={overRef} className="absolute inset-0" aria-hidden />
        {tracks.map((tr) => (
          <div
            key={tr.key}
            ref={(el) => void (labelRefs.current[tr.key] = el)}
            data-chart-label={tr.key}
            aria-hidden
            className="pointer-events-none absolute left-0 top-0 whitespace-nowrap rounded-sm bg-surface-3 px-2 py-1 text-label text-fg-3"
            style={{ visibility: 'hidden' }}
          >
            <span className="num text-fg-1">—</span>
            {tr.unit && <span>{`\u2009${tr.unit}`}</span>}
            <span className="num block font-normal" />
          </div>
        ))}
        {lapTip != null && laps[lapTip] && (
          <LapTip
            ref={lapTipRef}
            lap={laps[lapTip]}
            kind={lapKind(lapTip)}
            noun={lapNoun}
            U={U}
            maxWidth={width}
          />
        )}
        {selection && selStats && width >= 640 && (
          <div ref={chipRef} className="absolute left-0 z-(--z-popover) flex items-center gap-2 rounded-md bg-surface-3 py-1 pl-3 pr-1 opacity-0" style={{ top: ribbonH + 6, visibility: lapTip != null || selLapIdx >= 0 ? 'hidden' : undefined }} onPointerDown={(e) => e.stopPropagation()}>
            <span className="num whitespace-nowrap text-label text-fg-1">
              {fmtHMS(selStats.durationSec)}
              {selStats.avgPower != null && <span> · {fmtNum(selStats.avgPower)} W</span>}
              {selStats.avgHr != null && <span className="text-fg-2"> · {fmtNum(selStats.avgHr)} bpm</span>}
            </span>
            <button type="button" onClick={zoomToSel} className="h-6 rounded-sm px-2 text-label text-fg-1 hover:bg-surface-active">
              Zoom
            </button>
            <button type="button" aria-label="Clear selection" onClick={() => commitSel(null)} className="grid size-6 place-items-center rounded-sm text-fg-2 hover:bg-surface-active hover:text-fg-1">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                <path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const TRACK_LABEL: Record<StreamTrack, string> = { power: 'Power', hr: 'Heart rate', speed: 'Pace / speed', cadence: 'Cadence', altitude: 'Elevation', grade: 'Grade', temp: 'Temperature', wbal: 'W′ balance' };

/** "Tracks ▾": switch any available track on or off (at least one stays on). */
function TrackPicker({ available, hidden, onChange }: { available: StreamTrack[]; hidden: StreamTrack[]; onChange: (h: StreamTrack[]) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', off, true);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', off, true);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const shown = available.filter((k) => !hidden.includes(k)).length;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
        className="flex h-6 items-center gap-1 rounded-md bg-surface-2 px-2.5 text-label text-fg-2 transition-colors duration-(--dur-fast) hover:text-fg-1 max-sm:h-9 max-sm:px-3"
      >
        Tracks <span className="text-fg-3 tabular-nums">{shown}</span>
        <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden className={cn('transition-transform', open && 'rotate-180')}>
          <path d="M1.5 3 4 5.5 6.5 3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div role="group" aria-label="Tracks" className="absolute right-0 top-7 z-(--z-popover) flex min-w-44 flex-col gap-0.5 rounded-md bg-surface-3 p-1 shadow-lg">
          {available.map((k) => {
            const on = !hidden.includes(k);
            return (
              <button
                key={k}
                type="button"
                role="checkbox"
                aria-checked={on}
                disabled={on && shown === 1}
                onClick={() => onChange(on ? [...hidden, k] : hidden.filter((h) => h !== k))}
                className="flex h-9 items-center gap-2.5 rounded-sm px-2 text-left text-body-sm text-fg-1 transition-colors hover:bg-surface-active disabled:opacity-50 sm:h-8"
              >
                <span className={cn('grid size-4 place-items-center rounded-xs border', on ? 'border-fg-2 bg-fg-2 text-canvas' : 'border-line-3')} aria-hidden>
                  {on && (
                    <svg width="10" height="10" viewBox="0 0 10 10">
                      <path d="M2 5.2 4.2 7.4 8 3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </span>
                {TRACK_LABEL[k]}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const LAP_KIND_LABEL: Record<LapKind, string | null> = { work: 'Work', rest: 'Easy', steady: null };

/** A lap's figures, most telling first: time, distance, pace / speed, power (max), HR (max). */
function lapFigures(lap: Lap, U: StreamUnits): { v: string; u?: string }[] {
  return [
    { v: fmtHMS(lap.durationSec) },
    ...(lap.distanceM ? [U.paceUnit === '/100m' || U.paceUnit === '/500m' ? { v: fmtNum(lap.distanceM), u: 'm' } : { v: fmtDistU(lap.distanceM, U, 2), u: U.distUnit }] : []),
    ...(lap.avgSpeedMps ? [fmtSpeedU(lap.avgSpeedMps, U)] : []),
    ...(lap.avgPower != null ? [{ v: fmtNum(lap.avgPower), u: lap.maxPower != null ? `W (max ${fmtNum(lap.maxPower)})` : 'W' }] : []),
    ...(lap.avgHr != null ? [{ v: fmtNum(lap.avgHr), u: lap.maxHr != null ? `bpm (max ${fmtNum(lap.maxHr)})` : 'bpm' }] : []),
  ];
}

/** Inline figures: `dots` joins them with " · " (one line), otherwise they space out and wrap. */
function Figures({ items, className, dots = true }: { items: { v: string; u?: string }[]; className?: string; dots?: boolean }) {
  return (
    <span className={className}>
      {items.map((x, i) => (
        <span key={i} className="num whitespace-nowrap">
          {dots && i > 0 && <span className="text-fg-4">{' · '}</span>}
          <span className="text-fg-1">{x.v}</span>
          {x.u && <span className="text-fg-3">{` ${x.u}`}</span>}
        </span>
      ))}
    </span>
  );
}

/** Mouse hover on the lap strip: a compact tip under it with the lap's figures. */
function LapTip({ ref, lap, kind, noun, U, maxWidth }: { ref: React.Ref<HTMLDivElement>; lap: Lap; kind: LapKind; noun: string; U: StreamUnits; maxWidth: number }) {
  const k = LAP_KIND_LABEL[kind];
  return (
    <div
      ref={ref}
      data-chart-lap-tip
      aria-hidden
      className="pointer-events-none absolute left-0 top-0 z-(--z-popover) flex flex-col gap-0.5 rounded-md bg-surface-3 px-2.5 py-1.5 text-label opacity-0"
      style={{ maxWidth: Math.max(160, maxWidth - 8), width: 'max-content' }}
    >
      <span className="flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="font-medium text-fg-1">
          {noun} {lap.index + 1}
        </span>
        {k && <span className="text-fg-3">{k}</span>}
        <span className="num text-fg-3">
          {fmtHMS(lap.startSec)}–{fmtHMS(lap.startSec + lap.durationSec)}
        </span>
      </span>
      <Figures items={lapFigures(lap, U)} dots={false} className="flex flex-wrap gap-x-2.5 gap-y-0.5" />
    </div>
  );
}

/**
 * The lap bar above the chart: the selected lap's figures between ‹ › steppers (thumb-sized on
 * phones), or how to pick one. Never covers the plot.
 */
function LapBar({ laps, sel, kind, noun, U, touch, onStep, onClear }: { laps: Lap[]; sel: number; kind: (i: number) => LapKind; noun: string; U: StreamUnits; touch: boolean; onStep: (dir: -1 | 1) => void; onClear: () => void }) {
  const lap = sel >= 0 ? laps[sel] : undefined;
  const k = lap ? LAP_KIND_LABEL[kind(sel)] : null;
  const btn = cn('grid shrink-0 place-items-center rounded-md text-fg-2 transition-colors duration-(--dur-fast) hover:bg-surface-2 hover:text-fg-1 disabled:opacity-30 disabled:hover:bg-transparent', touch ? 'size-10' : 'size-8');
  const chevron = (d: string) => (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  return (
    <div className={cn('mb-1 flex items-center gap-1', touch ? 'min-h-12' : 'min-h-9')} data-lap-bar>
      <button type="button" className={btn} aria-label={`Previous ${noun === 'Lap' ? 'lap' : noun === 'Interval' ? 'interval' : 'split'}`} disabled={sel === 0} onClick={() => onStep(-1)}>
        {chevron('M8.5 3 4.5 7l4 4')}
      </button>
      <div className="min-w-0 flex-1 text-center" aria-live="polite">
        {lap ? (
          <div className={cn('flex min-w-0 justify-center gap-x-2 text-body-sm', touch ? 'flex-col items-center gap-y-0.5' : 'items-baseline')}>
            <span className="shrink-0 whitespace-nowrap">
              <span className="font-medium text-fg-1">
                {noun} {lap.index + 1}
              </span>
              <span className="text-fg-3"> of {laps.length}</span>
              {k && <span className="text-fg-3"> · {k}</span>}
            </span>
            <Figures items={lapFigures(lap, U)} dots={!touch} className={cn('min-w-0 text-label', touch ? 'flex max-w-full flex-wrap justify-center gap-x-2.5' : 'truncate')} />
          </div>
        ) : (
          <span className="text-body-sm text-fg-3">
            {laps.length} {noun === 'Lap' ? 'laps' : noun === 'Interval' ? 'intervals' : 'splits'} · {touch ? 'tap or slide along the bars' : 'hover or click a bar · [ ] to step'}
          </span>
        )}
      </div>
      <button type="button" className={btn} aria-label={`Next ${noun === 'Lap' ? 'lap' : noun === 'Interval' ? 'interval' : 'split'}`} disabled={sel === laps.length - 1} onClick={() => onStep(1)}>
        {chevron('M5.5 3l4 4-4 4')}
      </button>
      {lap && (
        <button type="button" className={btn} aria-label={`Clear ${noun === 'Lap' ? 'lap' : noun === 'Interval' ? 'interval' : 'split'} selection`} onClick={onClear}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      )}
    </div>
  );
}

function drawZoneDensity(ctx: CanvasRenderingContext2D, idx: Int32Array, xs: Float64Array, tr: Track, X: (x: number) => number, Y: (v: number) => number, bot: number, ftp: number, bounds: number[], tk: CanvasTokens) {
  const paths = tk.zones.map(() => new Path2D());
  let prev = -1;
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    if (i < 0) {
      prev = -1;
      continue;
    }
    if (prev >= 0) {
      const v = (tr.y[prev] + tr.y[i]) / 2;
      const f = v / ftp;
      let z = 0;
      while (z < bounds.length && f >= bounds[z]) z++;
      const x0 = X(xs[prev]);
      const x1 = X(xs[i]);
      const p = paths[Math.min(6, z)];
      p.moveTo(x0, bot);
      p.lineTo(x0, Y(tr.y[prev]));
      p.lineTo(x1, Y(tr.y[i]));
      p.lineTo(x1, bot);
      p.closePath();
    }
    prev = i;
  }
  // softened so the line and the plan bands stay the first read
  ctx.globalAlpha = 0.6;
  paths.forEach((p, z) => {
    ctx.fillStyle = tk.zones[z];
    ctx.fill(p);
  });
  ctx.globalAlpha = 1;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function niceStep(raw: number) {
  const p = 10 ** Math.floor(Math.log10(Math.max(1e-9, raw)));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

function fmtHM2(sec: number) {
  const m = Math.round(sec / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}
