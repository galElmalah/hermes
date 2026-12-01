/**
 * Workout execution: plan vs actual, step by step.
 *
 * Given a planned workout's structure and the paired activity's laps / 1 Hz streams, find which
 * part of the recording executed which planned step, judge every step against its target (in the
 * target's own metric) and its planned duration or distance, and roll that up into an adherence
 * score, a coarse compliance state and a one-line summary. The response shape is
 * `ExecutionAnalysis` (domain.ts) and is documented for clients in docs/MOBILE_API.md §4.
 *
 * Alignment, in order of preference:
 *  1. laps — the recording has one lap per planned step (watch-guided workout or manual lap
 *     presses) and the lap durations follow the plan → 1:1, confidence high. Rest laps (a pool
 *     swim's wall rests) are dropped first when the plan has no step for them;
 *  2. streams — the recording is cut into homogeneous segments on the target metric (binary
 *     segmentation + merging, with lap marks and pauses as extra cut points) and the planned steps
 *     are aligned to runs of consecutive segments by dynamic programming. A step may span several
 *     segments, a step may be skipped, a segment may be "extra" (late start, walk before the
 *     warm-up, an added block, a stop at the end). Confidence comes from how well durations fit,
 *     whether hard steps really were harder than the recoveries next to them, and how much was
 *     skipped / extra;
 *  3. session — no structure, nothing measurable, or no trustworthy alignment: totals only, with no
 *     per-step numbers (structured plans: plus how much of the planned hard work the recording shows).
 *
 * Scoring: see "scoring model" below.
 */
import type {
  Activity,
  ActivityStreams,
  Compliance,
  ComplianceState,
  ExecutionAnalysis,
  ExecutionMetric,
  ExecutionStep,
  ExecutionTarget,
  ExecutionVerdict,
  Lap,
  PlannedWorkout,
  Sport,
  Step,
  StepRole,
  Target,
  ThresholdSnapshot,
} from '../domain';
import { stateForRatio } from './compliance';
import { estimateStep } from './estimate';
import { PACE_UNIT_M, fmtClock, fmtDistance, fmtNum, fmtPace, fmtRange, paceUnitFor, type Units } from './format';
import { flattenStructure, type FlatStep } from './structure';
import { HR_ZONE_PCT_LTHR, POWER_ZONE_PCT, rowSpeedFromPower } from './tables';
import { targetShort } from './title';

export const EXECUTION_VERSION = 3;

// ───────────────────────────── scoring model ─────────────────────────────
//
// A coach's reading of a session, in numbers (docs/MOBILE_API.md §4 "Score"):
//
//  step score   S = 100 · I · V
//    I (intensity fit, 0–1): how close to the target band the step was: the fit of its average,
//      lowered (never raised) by the fit of its smoothed samples — min(avg, 0.4·avg + 0.6·samples)
//      — so a rep that faded in its last third loses credit even when its average still scrapes
//      into the band, while normal second-to-second noise costs nothing. Credit for a relative
//      deviation d outside the band is fit(d, h) = exp(−ln2 · (d/h)^1.5): 1 at the band edge, ½ at
//      the half-credit deviation h, no cliff anywhere. h depends on the metric and on what the
//      step is for (HALF_* below): reps are judged tightly both ways, easy steps going harder
//      loosely and going easier hardly at all; short steps (strides) more loosely still.
//      The steady main set of an easy session (≥ 10′) is also judged on its distribution: I is at
//      most 0.2 + 0.8 · fit(hard share, 0.15), the hard share being the time that stood out well
//      above the step (from ½ h above max(ceiling, average)), or — with ≥ 3 surges (intervals on
//      an easy day, seen in the target metric or in pace / power) — the surge time. An average
//      that scrapes the band no longer hides 5 × 3′ near threshold (spreadOf).
//    V (volume fit, 0–1): planned vs actual time (or distance) with a tolerance of
//      ±max(10 s, 8 %) (±max(20 m, 5 %) for distance). Short: (r / (1 − tol))^1.4 for key steps,
//      linear for the others — doing 60 % of a tempo is worth ~50 %. Long: fit(ln r − ln(1 + tol), h)
//      with h = 0.3 for key steps, 0.4 for an easy main set and 0.7 for the others (a long
//      warm-up costs little).
//  weights      w = planned load of the step (≈ seconds × IF², the training stress it was meant to
//      give) × role factor (ROLE_FACTOR). Reps dominate; warm-up / cool-down / recoveries count
//      a little; accents (key steps < 1 min next to ≥ 5 min of key work: strides) count half.
//  session      score = Σ w·S / (Σ w·m + Σ w_extra)
//      m = 1.5 for a skipped key step (active / other, not an accent), else 1: missing a rep costs more than its
//      share of the plan. Extra blocks of ≥ 3 min harder than the plan's easy steps add
//      w_extra = 0.2 × their load with S = 0 (extra easy time is free).
//  sub-scores   completion = Σ_done w / Σ w·m · intensity = mean I · volume = mean V (w-weighted over
//      the steps done), so score ≈ completion × intensity × volume.
//  session method (no trustworthy alignment): the totals score (sessionScore of the compliance
//      ratio), less the share of the plan's hard work that the recording does not show at its
//      target (hardWork) — a steady jog instead of 5 × 4′ does not score on its totals — or, for
//      an easy plan, less the main set's share × (1 − its distribution fit) (easyOverload).

/** Role factor on a step's planned load for its weight in the score. */
export const ROLE_FACTOR: Record<StepRole, number> = {
  active: 1,
  other: 1,
  warmup: 0.4,
  cooldown: 0.4,
  recovery: 0.5,
  rest: 0.25,
};

const KEY_ROLES: ReadonlySet<StepRole> = new Set(['active', 'other']);
const EASY_ROLES: ReadonlySet<StepRole> = new Set(['warmup', 'cooldown', 'recovery', 'rest']);

/** Skipped key steps count this many times their weight. */
const SKIP_KEY_FACTOR = 1.5;

/** Half-credit deviation outside the band (fraction) for key work (reps, tempo, a main set). */
const HALF_KEY: Record<ExecutionMetric, number> = { speed: 0.045, power: 0.08, hr: 0.05, cadence: 0.08 };
/** Easy work (warm-up, cool-down, an easy main set) going harder than planned. */
const HALF_EASY_OVER: Record<ExecutionMetric, number> = { speed: 0.25, power: 0.3, hr: 0.09, cadence: 0.15 };
/** Recoveries / rests between reps going harder than planned (it costs the next rep). */
const HALF_RECOVERY_OVER: Record<ExecutionMetric, number> = { speed: 0.15, power: 0.2, hr: 0.07, cadence: 0.15 };
/** Any easy step going easier than planned (walking a recovery is fine). */
const HALF_EASY_UNDER: Record<ExecutionMetric, number> = { speed: 0.6, power: 0.6, hr: 0.2, cadence: 0.3 };
/** Share of the intensity fit taken from the step's samples (the rest from its average). */
const SAMPLE_SHARE = 0.6;

/** Smooth credit 0–1 for a relative deviation d ≥ 0 outside a band: 1 at 0, ½ at h, no cliff. */
export function fitCurve(d: number, h: number): number {
  if (!(d > 0)) return 1;
  return Math.exp(-Math.LN2 * Math.pow(d / h, 1.5));
}

/**
 * Volume fit 0–1 for actual ÷ planned `r`, flat within ±tol, then smooth: short → (r/(1−tol))^k
 * (k = 1.4 for key work, 1 otherwise), long → fitCurve on the log excess with half credit at h.
 */
export function volumeFit(r: number, tol: number, key: boolean, longHalf = key ? 0.3 : 0.7): number {
  if (!(r > 0)) return 0;
  if (r < 1 - tol) return Math.pow(r / (1 - tol), key ? 1.4 : 1);
  return fitCurve(Math.log(r) - Math.log(1 + tol), longHalf);
}

/** Half-credit (log) excess for going long: key work 0.3, an easy main set 0.4 (the session was
 * meant to be short), warm-up / cool-down / recoveries 0.7 (a long warm-up costs little). */
function longHalfOf(p: { key: boolean; easyTarget: boolean }): number {
  return p.key ? (p.easyTarget ? 0.4 : 0.3) : 0.7;
}

/** Point targets are widened by this tolerance (fraction, or bpm for HR). */
const POINT_TOL: Record<ExecutionMetric, number> = { speed: 0.025, power: 0.03, hr: 3, cadence: 0.025 };
/** Grace on range edges for the "on" verdict (fraction). */
const RANGE_GRACE = 0.01;
/** Minimum meaningful level change per metric (segment merging, heterogeneity). */
const DELTA_MIN: Record<ExecutionMetric, number> = { speed: 0.12, power: 15, hr: 6, cadence: 5 };

export interface ExecutionInput {
  workout: Pick<PlannedWorkout, 'id' | 'sport' | 'structure' | 'plannedDurationSec' | 'plannedDistanceM' | 'plannedLoad'>;
  activity: Pick<Activity, 'id' | 'sport' | 'durationSec' | 'movingSec' | 'distanceM' | 'load'>;
  laps?: readonly Lap[];
  streams?: ActivityStreams | null;
  /** Thresholds effective on the workout date (resolve %-targets). */
  thresholds: ThresholdSnapshot;
  units?: Units;
  /** Totals-based compliance (computeCompliance) — used for the session fallback. */
  compliance: Compliance;
}

// ───────────────────────────── planned steps ─────────────────────────────

interface PlanStep {
  index: number;
  flat: FlatStep;
  step: Step;
  role: StepRole;
  label: string;
  repeat: { iteration: number; count: number } | null;
  inRepeat: boolean;
  measure: Step['measure']['type'];
  /** Planned seconds (time steps). */
  plannedSec: number | null;
  /** Planned metres (distance steps). */
  plannedM: number | null;
  /** Estimated seconds / metres (always set; distance only for distance sports). */
  estSec: number;
  estM: number | null;
  target: ExecutionTarget | null;
  targetText: string | null;
  /** True when the planned target is a single value (widened band). */
  point: boolean;
  ramp: boolean;
  /** Easy by role (warm-up, cool-down, recovery, rest) — drives the alignment's hard/easy classes. */
  easy: boolean;
  /** Key work: active / other. */
  key: boolean;
  /** Easy by its target (endurance or easier, e.g. the main set of an easy run) or by role. */
  easyTarget: boolean;
  /** Weight in the score: planned load × role factor (× ½ for an accent). */
  weight: number;
  /** A key step under a minute in a plan with long key work (strides): half weight, no skip penalty. */
  accent: boolean;
}

const ROLE_LABEL: Record<StepRole, string> = {
  warmup: 'Warm-up',
  active: 'Rep',
  recovery: 'Recovery',
  rest: 'Rest',
  cooldown: 'Cool-down',
  other: 'Step',
};

function paceText(mps: number, sport: Sport, units: Units): string {
  return fmtPace(PACE_UNIT_M[paceUnitFor(sport, units, sport === 'swim' && units === 'imperial')] / mps);
}

function paceUnit(sport: Sport, units: Units): string {
  return paceUnitFor(sport, units, sport === 'swim' && units === 'imperial');
}

function nativeText(metric: ExecutionMetric, lo: number, hi: number, sport: Sport, units: Units): string {
  const r0 = (x: number) => fmtNum(Math.round(x));
  switch (metric) {
    case 'speed':
      return `${fmtRange(paceText(hi, sport, units), paceText(lo, sport, units))}/${paceUnit(sport, units)}`;
    case 'power':
      return `${fmtRange(r0(lo), r0(hi))} W`;
    case 'hr':
      return `${fmtRange(r0(lo), r0(hi))} bpm`;
    case 'cadence':
      return `${fmtRange(r0(lo), r0(hi))} ${sport === 'run' || sport === 'walk' || sport === 'hike' ? 'spm' : 'rpm'}`;
  }
}

function speedThreshold(sport: Sport, th: ThresholdSnapshot): number | undefined {
  if (sport === 'run' || sport === 'walk' || sport === 'hike') return th.runThresholdMps;
  if (sport === 'swim') return th.swimCssMps;
  if (sport === 'row') return th.rowThresholdW ? rowSpeedFromPower(th.rowThresholdW) : undefined;
  return undefined;
}

function powerThreshold(sport: Sport, th: ThresholdSnapshot): number | undefined {
  return sport === 'row' ? th.rowThresholdW : sport === 'bike' ? th.ftp : th.ftp;
}

function lthrOf(th: ThresholdSnapshot): number | undefined {
  return th.lthr ?? (th.hrMax ? 0.9 * th.hrMax : undefined);
}

/** A target in native units, or null when it is not measurable (open, RPE, missing threshold). */
export function resolveExecutionTarget(
  t: Target | undefined,
  sport: Sport,
  th: ThresholdSnapshot,
  units: Units = 'metric',
): { target: ExecutionTarget | null; text: string | null; point: boolean; ramp: boolean } {
  if (!t || t.type === 'open') return { target: null, text: null, point: false, ramp: false };
  const short = targetShort(t, sport, units);
  let metric: ExecutionMetric | null = null;
  let lo = 0;
  let hi = 0;
  let from: number | undefined;
  let to: number | undefined;
  let text = short;
  switch (t.type) {
    case 'rpe':
      return { target: null, text: short, point: false, ramp: false };
    case 'pace':
      metric = 'speed';
      lo = t.lowMps;
      hi = t.highMps;
      break;
    case 'pace_pct': {
      const thr = speedThreshold(sport, th);
      if (!thr) return { target: null, text: short, point: false, ramp: false };
      metric = 'speed';
      lo = (t.low / 100) * thr;
      hi = (t.high / 100) * thr;
      break;
    }
    case 'power_w':
      metric = 'power';
      lo = t.low;
      hi = t.high;
      break;
    case 'power_pct': {
      const thr = powerThreshold(sport, th);
      if (!thr) return { target: null, text: short, point: false, ramp: false };
      metric = 'power';
      lo = (t.low / 100) * thr;
      hi = (t.high / 100) * thr;
      break;
    }
    case 'hr_bpm':
      metric = 'hr';
      lo = t.low;
      hi = t.high;
      break;
    case 'hr_pct_lthr':
    case 'hr_zone': {
      const lthr = lthrOf(th);
      if (!lthr) return { target: null, text: short, point: false, ramp: false };
      const [a, b] = t.type === 'hr_zone' ? (HR_ZONE_PCT_LTHR[t.zone] ?? [0, 0]) : [t.low, t.high];
      metric = 'hr';
      lo = (a / 100) * lthr;
      hi = (b / 100) * lthr;
      break;
    }
    case 'cadence':
      metric = 'cadence';
      lo = t.low;
      hi = t.high;
      break;
    case 'ramp': {
      let k: number | undefined;
      if (t.basis === 'power_pct') {
        metric = 'power';
        k = powerThreshold(sport, th);
      } else if (t.basis === 'pace_pct') {
        metric = 'speed';
        k = speedThreshold(sport, th);
      } else {
        metric = 'hr';
        k = lthrOf(th);
      }
      if (!k) return { target: null, text: short, point: false, ramp: true };
      from = (t.from / 100) * k;
      to = (t.to / 100) * k;
      lo = Math.min(from, to);
      hi = Math.max(from, to);
      break;
    }
  }
  if (!metric || !(hi > 0)) return { target: null, text: short, point: false, ramp: false };
  if (lo > hi) [lo, hi] = [hi, lo];
  const ramp = from !== undefined && to !== undefined;
  const point = !ramp && (hi - lo) / ((hi + lo) / 2) < 0.005;
  let bandLo = lo;
  let bandHi = hi;
  if (point) {
    const tol = POINT_TOL[metric];
    bandLo = metric === 'hr' ? lo - tol : lo * (1 - tol);
    bandHi = metric === 'hr' ? hi + tol : hi * (1 + tol);
  }
  // Display text: native values, with the relative form first when the plan was relative.
  if (ramp) {
    const f = (x: number) => (metric === 'speed' ? paceText(x, sport, units) : fmtNum(Math.round(x)));
    const unit = metric === 'speed' ? `/${paceUnit(sport, units)}` : metric === 'power' ? ' W' : ' bpm';
    text = `${short} · ${f(from!)}→${f(to!)}${unit}`;
  } else {
    const native = nativeText(metric, lo, hi, sport, units);
    const relative = t.type === 'pace_pct' || t.type === 'power_pct' || t.type === 'hr_pct_lthr' || t.type === 'hr_zone';
    text = relative ? `${short} · ${native}` : native;
    if (t.type === 'power_pct' && sport === 'bike') {
      const z = Object.entries(POWER_ZONE_PCT).find(([, [a, b]]) => a === t.low && b === t.high);
      if (z) text = `Z${z[0]} · ${native}`;
    }
  }
  const target: ExecutionTarget = { metric, low: bandLo, high: bandHi, plannedLow: lo, plannedHigh: hi, text };
  if (ramp) {
    target.from = from;
    target.to = to;
  }
  return { target, text, point, ramp };
}

function buildPlan(input: ExecutionInput, units: Units): PlanStep[] {
  const { workout, thresholds } = input;
  const sport = workout.sport;
  if (!workout.structure) return [];
  const flat = flattenStructure(workout.structure);
  const occurrences = new Map<string, number>();
  for (const f of flat) occurrences.set(f.step.id, (occurrences.get(f.step.id) ?? 0) + 1);
  const seen = new Map<string, number>();
  const activeTop = flat.filter((f) => f.step.role === 'active' && f.repeatIds.length === 0).length;
  let topActive = 0;
  const secOf = (step: Step) => (step.measure.type === 'time' ? step.measure.sec : estimateStep(step, sport, thresholds).durationSec);
  // Short accents (strides, sprints < 1 min) next to long key work (≥ 5 min) are garnish.
  const longKey = flat.some((f) => KEY_ROLES.has(f.step.role) && secOf(f.step) >= 300);
  return flat.map((f, index) => {
    const step = f.step;
    const est = estimateStep(step, sport, thresholds);
    const accent = longKey && KEY_ROLES.has(step.role) && Math.max(1, est.durationSec) < 60;
    const occ = (seen.get(step.id) ?? 0) + 1;
    seen.set(step.id, occ);
    const total = occurrences.get(step.id) ?? 1;
    const inRepeat = f.repeatIds.length > 0;
    let label: string;
    const base = step.label?.trim() || ROLE_LABEL[step.role];
    if (inRepeat && total > 1) label = `${base} ${occ} of ${total}`;
    else if (step.role === 'active' && !step.label) label = activeTop > 1 ? `Block ${++topActive}` : 'Main set';
    else label = base;
    const r = resolveExecutionTarget(step.target, sport, thresholds, units);
    const m = step.measure;
    return {
      index,
      flat: f,
      step,
      role: step.role,
      label,
      repeat: inRepeat && total > 1 ? { iteration: occ, count: total } : null,
      inRepeat,
      measure: m.type,
      plannedSec: m.type === 'time' ? m.sec : null,
      plannedM: m.type === 'distance' ? m.m : null,
      estSec: Math.max(1, est.durationSec),
      estM: est.distanceM ?? null,
      target: r.target,
      targetText: r.text,
      point: r.point,
      ramp: r.ramp,
      easy: EASY_ROLES.has(step.role),
      key: KEY_ROLES.has(step.role),
      easyTarget: EASY_ROLES.has(step.role) || (est.intensity.source === 'target' && est.intensity.level <= 2),
      // Planned load (≈ h × IF² × 100), floored so an open rest still has a little weight.
      weight: (accent ? 0.5 : 1) * ROLE_FACTOR[step.role] * Math.max(est.load, (Math.max(1, est.durationSec) / 3600) * 0.25 * 100),
      accent,
    };
  });
}

// ───────────────────────────── recording ─────────────────────────────

interface Rec {
  n: number;
  t: Float64Array;
  ch: Partial<Record<ExecutionMetric, Float64Array>>;
  dist?: Float64Array;
}

function toF64(a: ReadonlyArray<number | null> | undefined, n: number): Float64Array | undefined {
  if (!a) return undefined;
  const out = new Float64Array(n);
  let any = false;
  for (let i = 0; i < n; i++) {
    const v = a[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[i] = v;
      any = true;
    } else out[i] = NaN;
  }
  return any ? out : undefined;
}

function buildRec(s: ActivityStreams | null | undefined): Rec | null {
  if (!s || !s.t?.length || s.t.length < 30) return null;
  const n = s.t.length;
  const t = Float64Array.from(s.t);
  const dist = toF64(s.distance, n);
  let speed = toF64(s.speed, n);
  if (!speed && dist) {
    // Speed from distance (centred 5 s difference).
    speed = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 2);
      const b = Math.min(n - 1, i + 2);
      const dt = t[b] - t[a];
      speed[i] = dt > 0 && Number.isFinite(dist[b]) && Number.isFinite(dist[a]) ? (dist[b] - dist[a]) / dt : NaN;
    }
  }
  const ch: Rec['ch'] = {};
  if (speed) ch.speed = speed;
  const power = toF64(s.power, n);
  if (power) ch.power = power;
  const hr = toF64(s.hr, n);
  if (hr) ch.hr = hr;
  const cad = toF64(s.cadence, n);
  if (cad) ch.cadence = cad;
  return { n, t, ch, dist };
}

function coverage(x: Float64Array | undefined): number {
  if (!x) return 0;
  let c = 0;
  for (let i = 0; i < x.length; i++) if (Number.isFinite(x[i])) c++;
  return c / x.length;
}

/** Centred rolling mean ignoring NaN (window w). */
function smooth(x: Float64Array, w: number): Float64Array {
  if (w <= 1) return x;
  const n = x.length;
  const h = Math.floor(w / 2);
  const out = new Float64Array(n);
  let sum = 0;
  let cnt = 0;
  let lo = 0;
  let hi = -1;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - h);
    const b = Math.min(n - 1, i + h);
    while (hi < b) {
      hi++;
      if (Number.isFinite(x[hi])) (sum += x[hi]), cnt++;
    }
    while (lo < a) {
      if (Number.isFinite(x[lo])) (sum -= x[lo]), cnt--;
      lo++;
    }
    out[i] = cnt ? sum / cnt : NaN;
  }
  return out;
}

/** Fill NaN with the previous valid value (leading NaN with the first valid). */
function filled(x: Float64Array): Float64Array {
  const out = Float64Array.from(x);
  let first = NaN;
  for (let i = 0; i < out.length; i++)
    if (Number.isFinite(out[i])) {
      first = out[i];
      break;
    }
  let prev = Number.isFinite(first) ? first : 0;
  for (let i = 0; i < out.length; i++) {
    if (Number.isFinite(out[i])) prev = out[i];
    else out[i] = prev;
  }
  return out;
}

// ───────────────────────────── segments ─────────────────────────────

interface Seg {
  /** Sample range [a, b) — or, for lap segments without streams, the lap index. */
  a: number;
  b: number;
  startSec: number;
  endSec: number;
  sec: number;
  /** Seconds moving (speed above MOVING_MPS; = sec without a speed stream) — swim pace excludes wall rest. */
  movingSec: number;
  distM: number | null;
  sum: Record<ExecutionMetric, number>;
  cnt: Record<ExecutionMetric, number>;
}

const METRICS: readonly ExecutionMetric[] = ['speed', 'power', 'hr', 'cadence'];

function zeroRec(): Record<ExecutionMetric, number> {
  return { speed: 0, power: 0, hr: 0, cadence: 0 };
}

/** Below this speed (m/s) a sample is standing / resting at the wall. */
const MOVING_MPS = 0.3;

function segOf(rec: Rec, a: number, b: number): Seg {
  const sum = zeroRec();
  const cnt = zeroRec();
  let movingSec = b - a;
  if (rec.ch.speed) {
    movingSec = 0;
    for (let i = a; i < b; i++) if (rec.ch.speed[i] > MOVING_MPS) movingSec++;
  }
  for (const m of METRICS) {
    const x = rec.ch[m];
    if (!x) continue;
    for (let i = a; i < b; i++) {
      const v = x[i];
      if (Number.isFinite(v) && !(m === 'cadence' && v <= 0)) (sum[m] += v), cnt[m]++;
    }
  }
  let distM: number | null = null;
  if (rec.dist) {
    let d0 = NaN;
    let d1 = NaN;
    for (let i = a; i < b && !Number.isFinite(d0); i++) d0 = rec.dist[i];
    for (let i = b - 1; i >= a && !Number.isFinite(d1); i--) d1 = rec.dist[i];
    // Include the step into the first sample: distance at the end of the previous sample.
    if (a > 0 && Number.isFinite(rec.dist[a - 1])) d0 = rec.dist[a - 1];
    if (Number.isFinite(d0) && Number.isFinite(d1)) distM = Math.max(0, d1 - d0);
  }
  if (distM === null && cnt.speed > 0) distM = (sum.speed / cnt.speed) * (b - a);
  return { a, b, startSec: rec.t[a], endSec: rec.t[b - 1] + 1, sec: b - a, movingSec, distM, sum, cnt };
}

function segMean(s: Pick<Seg, 'sum' | 'cnt'>, m: ExecutionMetric): number {
  return s.cnt[m] > 0 ? s.sum[m] / s.cnt[m] : NaN;
}

/** Binary segmentation of x[a, b) into piecewise-constant pieces; returns cut indices. */
function binarySegment(x: Float64Array, a: number, b: number, minLen: number, penalty: number, out: number[], depth = 0): void {
  const n = b - a;
  if (n < 2 * minLen || depth > 24) return;
  let total = 0;
  for (let i = a; i < b; i++) total += x[i];
  let left = 0;
  let best = -1;
  let bestGain = 0;
  for (let k = a + 1; k < b; k++) {
    left += x[k - 1];
    const n1 = k - a;
    const n2 = b - k;
    if (n1 < minLen || n2 < minLen) continue;
    const right = total - left;
    const gain = (left * left) / n1 + (right * right) / n2 - (total * total) / n;
    if (gain > bestGain) {
      bestGain = gain;
      best = k;
    }
  }
  if (best < 0 || bestGain <= penalty) return;
  out.push(best);
  binarySegment(x, a, best, minLen, penalty, out, depth + 1);
  binarySegment(x, best, b, minLen, penalty, out, depth + 1);
}

function segmentStreams(rec: Rec, metric: ExecutionMetric, laps: readonly Lap[], deltaMin: number): Seg[] {
  const raw = rec.ch[metric]!;
  const x = filled(metric === 'hr' ? raw : smooth(raw, metric === 'power' ? 9 : 5));
  const n = rec.n;
  // Forced cut points: pauses (gaps in t) and lap starts.
  const forced = new Set<number>();
  for (let i = 1; i < n; i++) if (rec.t[i] - rec.t[i - 1] > 3) forced.add(i);
  for (const l of laps) {
    if (l.startSec <= rec.t[0]) continue;
    let k = 0;
    while (k < n && rec.t[k] < l.startSec) k++;
    if (k > 0 && k < n) forced.add(k);
  }
  const pieces = [0, ...[...forced].sort((p, q) => p - q), n];
  const cuts: number[] = [];
  const minLen = 10;
  const penalty = 5 * deltaMin * deltaMin;
  for (let i = 0; i + 1 < pieces.length; i++) {
    const a = pieces[i];
    const b = pieces[i + 1];
    if (b <= a) continue;
    if (a > 0) cuts.push(a);
    binarySegment(x, a, b, minLen, penalty, cuts);
  }
  const bounds = [...new Set([0, ...cuts, n])].sort((p, q) => p - q);
  // Mean of the boundary signal per piece (on the filled signal so every piece has a level).
  let segs = bounds.slice(0, -1).map((a, i) => ({ a, b: bounds[i + 1] }));
  const level = (s: { a: number; b: number }) => {
    let sum = 0;
    for (let i = s.a; i < s.b; i++) sum += x[i];
    return sum / Math.max(1, s.b - s.a);
  };
  // Merge: tiny pieces into the closer neighbour, then adjacent pieces closer than deltaMin.
  const merge = (thr: number) => {
    for (;;) {
      if (segs.length < 2) return;
      let bi = -1;
      let bd = Infinity;
      for (let i = 0; i + 1 < segs.length; i++) {
        const d = Math.abs(level(segs[i]) - level(segs[i + 1]));
        const tiny = segs[i].b - segs[i].a < minLen || segs[i + 1].b - segs[i + 1].a < minLen;
        const eff = tiny ? d - 1e9 : d;
        if (eff < bd) {
          bd = eff;
          bi = i;
        }
      }
      if (bd >= thr) return;
      segs = [...segs.slice(0, bi), { a: segs[bi].a, b: segs[bi + 1].b }, ...segs.slice(bi + 2)];
    }
  };
  merge(deltaMin);
  let thr = deltaMin;
  while (segs.length > 240) {
    thr *= 1.5;
    merge(thr);
  }
  return segs.map((s) => segOf(rec, s.a, s.b));
}

/**
 * One segment per lap. `ownEnd`: a lap ends at its own start + duration rather than at the next
 * lap's start (rest laps were dropped: the wall rest between two swim laps belongs to neither).
 */
function lapSegments(laps: readonly Lap[], rec: Rec | null, ownEnd = false): Seg[] {
  const out: Seg[] = [];
  laps.forEach((l, i) => {
    const next = laps[i + 1];
    if (rec) {
      const endT = next && !ownEnd ? next.startSec : l.startSec + l.durationSec;
      let a = 0;
      while (a < rec.n && rec.t[a] < l.startSec) a++;
      let b = a;
      while (b < rec.n && rec.t[b] < endT) b++;
      if (i === laps.length - 1) b = Math.max(b, rec.n);
      if (b > a) out.push(segOf(rec, a, b));
      return;
    }
    const sec = l.movingSec ?? l.durationSec;
    const sum = zeroRec();
    const cnt = zeroRec();
    const put = (m: ExecutionMetric, v: number | undefined) => {
      if (v !== undefined && Number.isFinite(v)) (sum[m] = v * sec), (cnt[m] = sec);
    };
    put('speed', l.avgSpeedMps ?? (l.distanceM !== undefined && sec > 0 ? l.distanceM / sec : undefined));
    put('power', l.avgPower);
    put('hr', l.avgHr);
    put('cadence', l.avgCadence);
    out.push({ a: i, b: i + 1, startSec: l.startSec, endSec: l.startSec + l.durationSec, sec, movingSec: sec, distM: l.distanceM ?? null, sum, cnt });
  });
  return out;
}

// ───────────────────────────── alignment ─────────────────────────────

interface Assignment {
  /** Per plan step: [first segment, end segment) or null when skipped. */
  runs: ({ j0: number; j1: number } | null)[];
  /** Segment index → true when it is extra. */
  extra: boolean[];
}

function outsideRel(v: number, lo: number, hi: number): { dev: number; under: boolean } {
  if (v < lo) return { dev: (lo - v) / lo, under: true };
  if (v > hi) return { dev: (v - hi) / hi, under: false };
  return { dev: 0, under: false };
}

interface Acc {
  conflict: number;
  below: number;
  above: number;
  devSum: number;
  devSec: number;
}

interface AlignContext {
  plan: PlanStep[];
  segs: Seg[];
  boundary: ExecutionMetric | null;
  /** Lowest band of the hard (active) steps in the boundary metric. */
  hardRef: number | null;
  /** Highest band of the easy steps in the boundary metric. */
  easyRef: number | null;
  medianSec: number;
}

function alignDP(ctx: AlignContext, opts: { allowMulti: boolean }): Assignment {
  const { plan, segs, boundary } = ctx;
  const K = plan.length;
  const M = segs.length;
  // Prefix sums over segments.
  const P = (f: (s: Seg) => number) => {
    const a = new Float64Array(M + 1);
    for (let j = 0; j < M; j++) a[j + 1] = a[j] + f(segs[j]);
    return a;
  };
  const sec = P((s) => s.sec);
  const dist = P((s) => s.distM ?? 0);
  const sums = Object.fromEntries(METRICS.map((m) => [m, P((s) => s.sum[m])])) as Record<ExecutionMetric, Float64Array>;
  const cnts = Object.fromEntries(METRICS.map((m) => [m, P((s) => s.cnt[m])])) as Record<ExecutionMetric, Float64Array>;
  const bMean = segs.map((s) => (boundary ? segMean(s, boundary) : NaN));
  const bw = P((s) => (boundary && Number.isFinite(segMean(s, boundary)) ? s.sec : 0));
  const bw1 = P((s) => (boundary && Number.isFinite(segMean(s, boundary)) ? s.sec * segMean(s, boundary) : 0));
  const bw2 = P((s) => (boundary && Number.isFinite(segMean(s, boundary)) ? s.sec * segMean(s, boundary) ** 2 : 0));
  const dMin = boundary ? DELTA_MIN[boundary] : 1;

  const segEasy = (j: number): boolean => {
    const v = bMean[j];
    if (!Number.isFinite(v)) return false;
    if (ctx.easyRef !== null) return v <= ctx.easyRef * 1.02;
    if (ctx.hardRef !== null) return v < ctx.hardRef * 0.85;
    return false;
  };
  const SKIP = 3;
  const extraCost = (j: number, edge: boolean) =>
    (0.1 + 1.5 * Math.min(1, segs[j].sec / ctx.medianSec)) * (edge ? 0.5 : 1) * (segEasy(j) ? 0.5 : 1);

  // Class levels in the boundary metric: a step's own level and the opposite class's level
  // (hard steps vs easy ones). A segment closer to the opposite level "conflicts" with the step.
  const easyLevel = ctx.easyRef ?? (ctx.hardRef !== null ? ctx.hardRef * 0.75 : null);
  const levels = plan.map((p) => {
    let own: number | null = null;
    if (p.target && p.target.metric === boundary) own = (p.target.low + p.target.high) / 2;
    else if (p.easy) own = easyLevel;
    else if (p.role === 'active') own = ctx.hardRef;
    // An easy main set (an easy run) has no easier class to be confused with.
    const opp = p.easy ? ctx.hardRef : p.role === 'active' && !p.easyTarget ? easyLevel : null;
    return own !== null && opp !== null && Math.abs(own - opp) > dMin ? { own, opp } : null;
  });
  const conflicting = (i: number, j: number): number => {
    const lv = levels[i];
    const v = bMean[j];
    if (!lv || !Number.isFinite(v) || segs[j].sec <= 15) return 0;
    return Math.abs(v - lv.opp) < Math.abs(v - lv.own) ? segs[j].sec : 0;
  };

  /** Seconds of segment j clearly below / above step i's band (boundary metric). */
  const side = (i: number, j: number): -1 | 0 | 1 => {
    const t = plan[i].target;
    const v = bMean[j];
    if (!t || t.metric !== boundary || plan[i].ramp || !Number.isFinite(v)) return 0;
    return v < t.low * 0.97 ? -1 : v > t.high * 1.03 ? 1 : 0;
  };

  /** Intensity misfit of one segment for step i (0 inside the band, 1 per 5 % outside, capped). */
  const segDev = (i: number, j: number): number => {
    const p = plan[i];
    const t = p.target!;
    const v = segMean(segs[j], t.metric);
    if (!Number.isFinite(v)) return NaN;
    const o = outsideRel(v, t.low, t.high);
    return Math.min(3, (o.dev / 0.05) * (o.under && p.easy ? 0.1 : 1)); // an easy step done easier is still the right block
  };

  const matchCost = (i: number, j: number, L: number, acc: Acc, expectSec?: number): number => {
    const p = plan[i];
    const e = j + L;
    const runSec = sec[e] - sec[j];
    let cost = 0;
    // intensity
    if (p.target) {
      // Time-weighted misfit of the segments (not of their mean: a walk plus a fast run must not
      // average into the target).
      cost += acc.devSec > 0 ? acc.devSum / acc.devSec : 1;
    } else if (p.easy && boundary && ctx.hardRef !== null) {
      const w = bw[e] - bw[j];
      if (w > 0) {
        const v = (bw1[e] - bw1[j]) / w;
        cost += Math.min(3, (Math.max(0, v - ctx.hardRef * 0.95) / (0.05 * ctx.hardRef)) * 0.5);
      }
    }
    // duration / distance
    let dD = 0;
    if (expectSec !== undefined) dD = Math.abs(Math.log(Math.max(1, runSec) / expectSec));
    else if (p.plannedSec !== null) dD = Math.abs(Math.log(Math.max(1, runSec) / p.plannedSec));
    else if (p.plannedM !== null) {
      const dm = dist[e] - dist[j];
      dD = dm > 0 ? Math.abs(Math.log(dm / p.plannedM)) : Math.abs(Math.log(Math.max(1, runSec) / p.estSec));
    } else if (p.measure === 'lap_button') dD = 0.3 * Math.abs(Math.log(Math.max(1, runSec) / p.estSec));
    cost += 1.2 * Math.min(3, dD);
    // heterogeneity (several segments merged into one step): for a targeted step, blocks on both
    // sides of its band (a walk and a run averaging to the target); otherwise the spread of levels.
    if (L > 1 && !p.ramp && boundary) {
      const targeted = !!p.target && p.target.metric === boundary;
      const w = bw[e] - bw[j];
      if (w > 0) {
        const mu = (bw1[e] - bw1[j]) / w;
        const sd = Math.sqrt(Math.max(0, (bw2[e] - bw2[j]) / w - mu * mu));
        cost += Math.min(3, (sd / dMin) * (targeted ? 0.1 : 0.5));
      }
      if (targeted) cost += (boundary === 'hr' || boundary === 'cadence' ? 3 : 10) * (Math.min(acc.below, acc.above) / Math.max(1, runSec));
    }
    // part of a hard block inside an easy step (or the reverse)
    if (acc.conflict > 0) cost += 4 * Math.min(1, acc.conflict / Math.max(1, runSec));
    return cost;
  };

  const W = M + 1;
  const dp = new Float64Array((K + 1) * W).fill(Infinity);
  const from = new Int32Array((K + 1) * W).fill(-1);
  const kind = new Int8Array((K + 1) * W); // 1 skip, 2 extra, 3 match, 4 jog-through (easy, hard skipped, easy)
  // "Jogged through" a hard step: easy i, hard i+1 (skipped), easy i+2 share one easy block.
  const between = (p: PlanStep) => p.role === 'recovery' || p.role === 'rest';
  const jogThrough = plan.map((p, i) => i + 2 < K && between(p) && between(plan[i + 2]) && !plan[i + 1].easy && p.target?.metric === plan[i + 2].target?.metric);
  const secOf = (p: PlanStep) => p.plannedSec ?? p.estSec;
  dp[0] = 0;
  for (let i = 0; i <= K; i++) {
    for (let j = 0; j <= M; j++) {
      const cur = dp[i * W + j];
      if (!Number.isFinite(cur)) continue;
      const relax = (ni: number, nj: number, c: number, k: number) => {
        const idx = ni * W + nj;
        if (cur + c < dp[idx] - 1e-12) {
          dp[idx] = cur + c;
          from[idx] = i * W + j;
          kind[idx] = k;
        }
      };
      // Skipping late steps (cut short) is more plausible than skipping early ones.
      if (i < K) relax(i + 1, j, SKIP + 0.2 * (1 - i / K), 1);
      if (j < M) relax(i, j + 1, extraCost(j, i === 0 || i === K), 2);
      if (i < K) {
        const p = plan[i];
        const cap = (p.plannedSec ?? p.estSec) * 3 + 180;
        const maxL = opts.allowMulti ? 60 : 1;
        const acc: Acc = { conflict: 0, below: 0, above: 0, devSum: 0, devSec: 0 };
        for (let L = 1; L <= maxL && j + L <= M; L++) {
          const jj = j + L - 1;
          if (p.target) {
            const d = segDev(i, jj);
            if (Number.isFinite(d)) (acc.devSum += d * segs[jj].sec), (acc.devSec += segs[jj].sec);
          }
          acc.conflict += conflicting(i, jj);
          const sd = side(i, jj);
          if (sd < 0) acc.below += segs[jj].sec;
          else if (sd > 0) acc.above += segs[jj].sec;
          relax(i + 1, j + L, matchCost(i, j, L, acc), 3);
          if (jogThrough[i]) {
            // Only when the easy block plausibly covers all three steps.
            const expect = secOf(p) + secOf(plan[i + 1]) + secOf(plan[i + 2]);
            const r = (sec[j + L] - sec[j]) / expect;
            if (r >= 0.7 && r <= 1.5) relax(i + 3, j + L, matchCost(i, j, L, acc, expect) + SKIP, 4);
          }
          if (sec[j + L] - sec[j] > (jogThrough[i] ? cap * 3 : cap) && p.measure !== 'lap_button') break;
        }
      }
    }
  }
  // Backtrack.
  const runs: Assignment['runs'] = new Array(K).fill(null);
  const extra = new Array<boolean>(M).fill(false);
  let idx = K * W + M;
  while (idx > 0) {
    const prev = from[idx];
    if (prev < 0) break;
    const i = Math.floor(idx / W);
    const j = idx % W;
    const pi = Math.floor(prev / W);
    const pj = prev % W;
    if (kind[idx] === 2) extra[pj] = true;
    else if (kind[idx] === 3 || kind[idx] === 4) runs[pi] = { j0: pj, j1: j }; // 4: i+1, i+2 stay null; splitShared shares the block
    void i;
    idx = prev;
  }
  return { runs, extra };
}

// ───────────────────────────── measuring a step ─────────────────────────────

interface Window {
  /** Sample range when streams exist. */
  a?: number;
  b?: number;
  seg: Seg; // aggregate (union of segments)
  /** The segments (laps) making up the window, when there is no 1 Hz recording. */
  parts?: Seg[];
}

function unionSeg(segs: Seg[], j0: number, j1: number): Seg {
  const sum = zeroRec();
  const cnt = zeroRec();
  let secs = 0;
  let moving = 0;
  let distM: number | null = 0;
  for (let j = j0; j < j1; j++) {
    const s = segs[j];
    for (const m of METRICS) (sum[m] += s.sum[m]), (cnt[m] += s.cnt[m]);
    secs += s.sec;
    moving += s.movingSec;
    distM = distM !== null && s.distM !== null ? distM + s.distM : null;
  }
  return { a: segs[j0].a, b: segs[j1 - 1].b, startSec: segs[j0].startSec, endSec: segs[j1 - 1].endSec, sec: secs, movingSec: moving, distM, sum, cnt };
}

/** Rolling mean of x[a, b) over a centred window w, restricted to the window (NaN-aware). */
function windowSmooth(x: Float64Array, a: number, b: number, w: number): Float64Array {
  const n = b - a;
  const out = new Float64Array(n);
  const h = Math.floor(w / 2);
  let sum = 0;
  let cnt = 0;
  let lo = a;
  let hi = a - 1;
  for (let i = a; i < b; i++) {
    const l = Math.max(a, i - h);
    const r = Math.min(b - 1, i + h);
    while (hi < r) {
      hi++;
      if (Number.isFinite(x[hi])) (sum += x[hi]), cnt++;
    }
    while (lo < l) {
      if (Number.isFinite(x[lo])) (sum -= x[lo]), cnt--;
      lo++;
    }
    out[i - a] = cnt ? sum / cnt : NaN;
  }
  return out;
}

/** Smoothing window (s) for judging samples, and the extra width of the band for them (normal
 * second-to-second variability: terrain, gusts, gears — not an execution error). */
const SAMPLE_SMOOTH: Record<ExecutionMetric, number> = { speed: 31, power: 61, hr: 15, cadence: 15 };
const SAMPLE_TOL: Record<ExecutionMetric, number> = { speed: 0.01, power: 0.04, hr: 0.005, cadence: 0.02 };

/** Samples ignored at the start of a step while the effort (or, much slower, HR) settles. */
function settleSamples(m: ExecutionMetric, n: number): number {
  return m === 'hr' ? Math.min(45, Math.floor(n * 0.25)) : Math.min(10, Math.floor(n * 0.1));
}

/** Seconds over which a short step's average is unreliable (GPS lag, getting up to speed, HR lag). */
const SHORT_STEP_SEC: Record<ExecutionMetric, number> = { speed: 20, power: 10, hr: 60, cadence: 15 };

/** Half-credit deviation for a step going over (harder) / under (easier) its band. */
function halfFor(p: PlanStep, m: ExecutionMetric, over: boolean): number {
  // Short steps are judged more loosely: × (1 + k / seconds), e.g. ×2 for a 20″ stride on pace.
  const short = 1 + SHORT_STEP_SEC[m] / Math.max(10, p.plannedSec ?? p.estSec);
  if (!over) return short * (p.easyTarget ? HALF_EASY_UNDER[m] : HALF_KEY[m]);
  if (p.role === 'recovery' || p.role === 'rest') return short * HALF_RECOVERY_OVER[m];
  return short * (p.easyTarget ? HALF_EASY_OVER[m] : HALF_KEY[m]);
}

/** Credit for a value against a band [lo, hi]. */
function bandFit(p: PlanStep, m: ExecutionMetric, v: number, lo: number, hi: number): number {
  if (v < lo) return fitCurve((lo - v) / lo, halfFor(p, m, false));
  if (v > hi) return fitCurve((v - hi) / hi, halfFor(p, m, true));
  return 1;
}

/** A hard step whose last third dropped below its band and clearly below its first two thirds. */
interface Fade {
  /** Average of the last third (native units). */
  value: number;
  sec: number;
}

/** Minimum drop (fraction) of the last third vs the first two thirds to call a fade. */
const FADE_MIN: Record<ExecutionMetric, number> = { speed: 0.02, power: 0.04, hr: Infinity, cadence: 0.04 };

// ── easy main sets: the distribution, not just the mean
//
// An easy run's average hides what happened inside it: 15′ easy + 5 × 3′ near threshold averages
// a couple of bpm over the ceiling. For the main set of an easy session (key step, easy target,
// steady, ≥ 10′) the time spent well above the step's own level counts on its own, and repeated
// surges (intervals on an easy day) are recognised as such.

/** An easy main set is judged on its distribution from this planned length (s). */
const SPREAD_MIN_SEC = 600;
/** Half-credit share of an easy main set spent hard (well above its ceiling / in surges). */
const HARD_SHARE_HALF = 0.15;
/** Floor of the distribution fit: a different session was still a session. */
const SPREAD_FLOOR = 0.2;
/** A surge: ≥ this long above the surge line, gaps shorter than SURGE_GAP_SEC bridged. */
const SURGE_MIN_SEC = 40;
const SURGE_GAP_SEC = 30;
/** This many surges in an easy main set are intervals. */
const SURGES_INTERVALS = 3;
/** Pace / power surges (when the target is another metric): this much above the step's median. */
const SURGE_REL: Record<ExecutionMetric, number> = { speed: 0.1, power: 0.25, hr: 0.08, cadence: 0.1 };
/** Minimum share of time well above the target metric's ceiling before pace surges count as intervals. */
const SURGE_TARGET_EVIDENCE = 0.03;

interface Piece {
  v: number;
  sec: number;
}

interface Spread {
  /** Share of the step spent hard (0–1). */
  hardShare: number;
  /** Seconds well above the ceiling (or, for intervals, in the surges). */
  hardSec: number;
  surges: number;
  intervals: boolean;
  /** Distribution fit 0–1 (SPREAD_FLOOR…1). */
  fit: number;
}

/** Surges in time-ordered pieces: runs above `line` of ≥ SURGE_MIN_SEC (short dips bridged). */
function surgesOf(pieces: Piece[], line: number): { count: number; sec: number } {
  let count = 0;
  let sec = 0;
  let run = 0;
  let gap = 0;
  const close = () => {
    if (run >= SURGE_MIN_SEC) (count++, (sec += run));
    run = 0;
    gap = 0;
  };
  for (const x of pieces) {
    if (Number.isFinite(x.v) && x.v > line) {
      run += x.sec;
      gap = 0;
    } else if (run > 0) {
      gap += x.sec;
      if (gap >= SURGE_GAP_SEC) close();
    }
  }
  close();
  return { count, sec };
}

function median(pieces: Piece[]): number {
  const xs = pieces.filter((x) => Number.isFinite(x.v)).sort((a, b) => a.v - b.v);
  if (!xs.length) return NaN;
  const total = xs.reduce((s, x) => s + x.sec, 0);
  let acc = 0;
  for (const x of xs) if ((acc += x.sec) >= total / 2) return x.v;
  return xs[xs.length - 1].v;
}

/**
 * The distribution of an easy main set: `pieces` = the target metric over time (smoothed samples
 * or laps), `alt` = pace / power when the target is another metric (HR lags; reps show in pace).
 * A piece is hard in proportion to how far it sits above max(ceiling, the step's average) — from
 * ½ h to 1½ h, h the half-credit deviation — so a run uniformly a little fast is left to the
 * average's fit and only what stands out of the step counts. Intervals (≥ 3 surges with some time
 * well above the ceiling) count their surge time as hard.
 */
function spreadOf(p: PlanStep, m: ExecutionMetric, pieces: Piece[], alt: { m: ExecutionMetric; pieces: Piece[] } | null, avg: number, hi: number): Spread | null {
  const total = pieces.reduce((s, x) => s + (Number.isFinite(x.v) ? x.sec : 0), 0);
  if (total < 120) return null;
  const h = halfFor(p, m, true);
  const ref = Math.max(hi * (1 + SAMPLE_TOL[m]), avg);
  let hard = 0;
  let hardSec = 0;
  for (const x of pieces) {
    if (!Number.isFinite(x.v)) continue;
    const k = (x.v - ref) / ref / h;
    hard += Math.min(1, Math.max(0, k - 0.5)) * x.sec;
    if (k >= 0.5) hardSec += x.sec;
  }
  let hardShare = hard / total;
  const own = surgesOf(pieces, ref * (1 + 0.5 * h));
  let surges = own.count;
  let surgeSec = own.sec;
  if (alt && hardSec / total >= SURGE_TARGET_EVIDENCE) {
    const med = median(alt.pieces);
    const s = Number.isFinite(med) ? surgesOf(alt.pieces, med * (1 + SURGE_REL[alt.m])) : { count: 0, sec: 0 };
    if (s.count > surges) (surges = s.count), (surgeSec = s.sec);
  }
  const intervals = surges >= SURGES_INTERVALS;
  if (intervals) {
    hardShare = Math.max(hardShare, surgeSec / total);
    hardSec = Math.max(hardSec, surgeSec);
  }
  return { hardShare, hardSec, surges, intervals, fit: SPREAD_FLOOR + (1 - SPREAD_FLOOR) * fitCurve(hardShare, HARD_SHARE_HALF) };
}

/** Is this step judged on its distribution (the steady main set of an easy session)? */
function spreadStep(p: PlanStep): boolean {
  return p.key && p.easyTarget && !p.ramp && p.target !== null && (p.plannedSec ?? p.estSec) >= SPREAD_MIN_SEC;
}

/**
 * The distribution of an easy main set over a window: smoothed, settled 1 Hz samples, or each
 * lap's average when there is no recording. `avg` = the window's average in the target metric
 * (NaN: computed from the pieces).
 */
function stepSpread(p: PlanStep, sport: Sport, rec: Rec | null, w: Pick<Window, 'a' | 'b' | 'parts'>, avg: number): Spread | null {
  if (!spreadStep(p)) return null;
  const t = p.target!;
  const m = t.metric;
  const altM: ExecutionMetric | null = m !== 'power' && sport === 'bike' && rec?.ch.power ? 'power' : m !== 'speed' && sport !== 'swim' ? 'speed' : null;
  let pieces: Piece[];
  let alt: { m: ExecutionMetric; pieces: Piece[] } | null = null;
  const series = rec && w.a !== undefined && w.b !== undefined ? rec.ch[m] : undefined;
  if (series) {
    const a = w.a!;
    const b = w.b!;
    const settle = settleSamples(m, b - a);
    const of = (x: Float64Array, mm: ExecutionMetric): Piece[] => Array.from(windowSmooth(x, a, b, SAMPLE_SMOOTH[mm]).subarray(settle), (v) => ({ v, sec: 1 }));
    pieces = of(series, m);
    const altSeries = altM ? rec!.ch[altM] : undefined;
    if (altM && altSeries) alt = { m: altM, pieces: of(altSeries, altM) };
  } else if (!rec && w.parts && w.parts.length > 1) {
    const of = (mm: ExecutionMetric): Piece[] => w.parts!.map((g) => ({ v: segMean(g, mm), sec: g.sec }));
    pieces = of(m);
    if (altM && w.parts.some((g) => g.cnt[altM] > 0)) alt = { m: altM, pieces: of(altM) };
  } else return null;
  if (!Number.isFinite(avg)) {
    let sum = 0;
    let sec = 0;
    for (const x of pieces) if (Number.isFinite(x.v)) (sum += x.v * x.sec), (sec += x.sec);
    avg = sec > 0 ? sum / sec : NaN;
    if (!Number.isFinite(avg)) return null;
  }
  return spreadOf(p, m, pieces, alt, avg, t.high);
}

function round(x: number, dp = 0): number {
  const f = 10 ** dp;
  return Math.round(x * f) / f;
}

interface Measured {
  actual: NonNullable<ExecutionStep['actual']>;
  intensity: ExecutionStep['intensity'];
  duration: ExecutionStep['duration'];
  /** Intensity fit 0–1 (null: no measurable target or no data). */
  fI: number | null;
  /** Volume fit 0–1 (null: lap-button / reps step, or no distance for a distance step). */
  fV: number | null;
  fade: Fade | null;
  /** Easy main sets: time spent hard inside the step (null: not judged on its distribution). */
  spread: Spread | null;
}

function measure(p: PlanStep | null, w: Window, rec: Rec | null, sport: Sport, units: Units): Measured {
  const s = w.seg;
  const avg = (m: ExecutionMetric) => {
    const v = segMean(s, m);
    return Number.isFinite(v) ? v : null;
  };
  // Swim pace is over the time swimming (wall rest inside a rep's window is not pace).
  const paceSec = sport === 'swim' && s.movingSec > 0.5 * s.sec ? s.movingSec : s.sec;
  const avgSpeed = s.distM !== null && paceSec > 0 && s.distM > 0 ? s.distM / paceSec : avg('speed');
  const actual: NonNullable<ExecutionStep['actual']> = {
    startSec: round(s.startSec, 1),
    endSec: round(s.endSec, 1),
    durationSec: round(s.sec),
    distanceM: s.distM !== null ? round(s.distM, 1) : null,
    avgSpeedMps: avgSpeed !== null ? round(avgSpeed, 3) : null,
    avgHr: avg('hr') !== null ? round(avg('hr')!) : null,
    avgPower: avg('power') !== null ? round(avg('power')!) : null,
    avgCadence: avg('cadence') !== null ? round(avg('cadence')!) : null,
  };
  if (!p) return { actual, intensity: null, duration: null, fI: null, fV: null, fade: null, spread: null };

  // ── intensity
  let intensity: ExecutionStep['intensity'] = null;
  let fI: number | null = null;
  let fade: Fade | null = null;
  let spread: Spread | null = null;
  const t = p.target;
  if (t) {
    const m = t.metric;
    const v = m === 'speed' ? avgSpeed : avg(m);
    if (v !== null && Number.isFinite(v)) {
      let delta: number;
      let deltaPct: number;
      let verdict: 'on' | 'over' | 'under';
      let fAvg: number;
      let actualStart: number | undefined;
      let actualEnd: number | undefined;
      let ref: number;
      const series = rec && w.a !== undefined && w.b !== undefined ? rec.ch[m] : undefined;
      const isRamp = p.ramp && t.from !== undefined && t.to !== undefined;
      // Ramps are judged against their line ± twice the point tolerance (nobody holds a ramp exactly).
      const rampTol = (mid: number) => 2 * (m === 'hr' ? POINT_TOL.hr : mid * POINT_TOL[m]);
      if (isRamp) {
        if (series) {
          const n = w.b! - w.a!;
          const k = Math.max(1, Math.round(n * 0.2));
          const mean = (a: number, b: number) => {
            let sum = 0;
            let c = 0;
            for (let i = a; i < b; i++) if (Number.isFinite(series[i])) (sum += series[i]), c++;
            return c ? sum / c : v;
          };
          actualStart = mean(w.a!, w.a! + k);
          actualEnd = mean(w.b! - k, w.b!);
        } else {
          actualStart = v;
          actualEnd = v;
        }
        // Start and end, each against its own end of the ramp (± tolerance; the first / last 20 %
        // average sits 10 % into the ramp, so that end's target moves accordingly).
        const at = (f: number) => t.from! + (t.to! - t.from!) * f;
        const devOf = (x: number, target: number) => {
          const tol = rampTol(target);
          return x < target - tol ? (x - (target - tol)) / target : x > target + tol ? (x - (target + tol)) / target : 0;
        };
        const ds = devOf(actualStart, at(0.1));
        const de = devOf(actualEnd, at(0.9));
        const avgDev = (ds + de) / 2;
        ref = (t.from! + t.to!) / 2;
        deltaPct = avgDev;
        delta = deltaPct * ref;
        verdict = Math.abs(deltaPct) < 1e-9 ? 'on' : deltaPct > 0 ? 'over' : 'under';
        const fs = (d: number) => fitCurve(Math.abs(d), halfFor(p, m, d > 0));
        fAvg = (fs(ds) + fs(de)) / 2;
      } else {
        const loG = t.low * (1 - RANGE_GRACE);
        const hiG = t.high * (1 + RANGE_GRACE);
        if (v >= loG && v <= hiG) {
          verdict = 'on';
          delta = 0;
          deltaPct = 0;
          ref = v;
        } else {
          const over = v > hiG;
          verdict = over ? 'over' : 'under';
          // Point targets: measured from the planned point; ranges: from the nearest edge.
          ref = p.point ? t.plannedLow : over ? t.plannedHigh : t.plannedLow;
          delta = v - ref;
          deltaPct = delta / ref;
        }
        fAvg = bandFit(p, m, v, t.low, t.high);
      }
      // Samples: time in target (raw band, as reported) and the sample fit (smoothed, settled).
      let inTargetPct: number | null = null;
      let fSamples: number | null = null;
      if (series) {
        const a = w.a!;
        const b = w.b!;
        const n = b - a;
        const raw = m === 'hr' ? series : smooth(series, 5);
        // Swims: judge the swimming, not the wall (resting samples are left out of the smoothing).
        const src = sport === 'swim' && m === 'speed' ? series.map((x) => (x > MOVING_MPS ? x : NaN)) : series;
        const sm = windowSmooth(src, a, b, SAMPLE_SMOOTH[m]);
        const settle = settleSamples(m, n);
        let inside = 0;
        let c = 0;
        let fitSum = 0;
        let fitN = 0;
        for (let i = a; i < b; i++) {
          let lo = t.low;
          let hi = t.high;
          if (isRamp) {
            const f = n > 1 ? (i - a) / (n - 1) : 0.5;
            const mid = t.from! + (t.to! - t.from!) * f;
            lo = mid - rampTol(mid) / 2;
            hi = mid + rampTol(mid) / 2;
          }
          const xv = raw[i];
          if (Number.isFinite(xv)) {
            c++;
            if (xv >= lo * (1 - RANGE_GRACE) && xv <= hi * (1 + RANGE_GRACE)) inside++;
          }
          const sv = sm[i - a];
          const resting = sport === 'swim' && m === 'speed' && !(series[i] > MOVING_MPS);
          if (i - a >= settle && Number.isFinite(sv) && !resting) {
            // Ramps: the sample band is the line ± the full ramp tolerance.
            fitSum += isRamp ? bandFit(p, m, sv, 2 * lo - (lo + hi) / 2, 2 * hi - (lo + hi) / 2) : bandFit(p, m, sv, lo * (1 - SAMPLE_TOL[m]), hi * (1 + SAMPLE_TOL[m]));
            fitN++;
          }
        }
        inTargetPct = c ? round((100 * inside) / c) : null;
        fSamples = fitN >= 10 ? fitSum / fitN : null;
        // Fade: the last third of a hard step (≥ 2:30) below its band and below the rest of it.
        if (!p.easyTarget && !isRamp && n >= 150 && FADE_MIN[m] < Infinity) {
          const cut = a + Math.floor((2 * n) / 3);
          let s1 = 0;
          let c1 = 0;
          let s2 = 0;
          let c2 = 0;
          for (let i = a + settle; i < b; i++) {
            const x = series[i];
            if (!Number.isFinite(x)) continue;
            if (i < cut) (s1 += x), c1++;
            else (s2 += x), c2++;
          }
          if (c1 > 20 && c2 > 20) {
            const first = s1 / c1;
            const last = s2 / c2;
            if (last < t.low * (1 - RANGE_GRACE) && last < first * (1 - FADE_MIN[m])) fade = { value: last, sec: b - cut };
          }
        }
      }
      // Samples can only lower the credit (a fade, a surge, a blown half): the average decides how
      // far off the step was as a whole.
      fI = fSamples !== null ? Math.min(fAvg, (1 - SAMPLE_SHARE) * fAvg + SAMPLE_SHARE * fSamples) : fAvg;
      // Easy main sets: what stood out of the step (surges, intervals) counts on its own.
      if (!isRamp) {
        spread = stepSpread(p, sport, rec, w, v);
        if (spread) fI = Math.min(fI, spread.fit);
      }
      intensity = {
        metric: m,
        actual: round(v, m === 'speed' ? 3 : 0),
        delta: round(delta, m === 'speed' ? 3 : 0),
        deltaPct: round(deltaPct, 3),
        inTargetPct,
        verdict,
      };
      if (actualStart !== undefined && actualEnd !== undefined) {
        intensity.actualStart = round(actualStart, m === 'speed' ? 3 : 0);
        intensity.actualEnd = round(actualEnd, m === 'speed' ? 3 : 0);
      }
      if (m === 'speed' && verdict !== 'on' && v > 0 && ref > 0) {
        const unitM = PACE_UNIT_M[paceUnitFor(sport, units, sport === 'swim' && units === 'imperial')];
        intensity.deltaPaceSec = round(unitM / ref - unitM / (isRamp ? ref * (1 + deltaPct) : v));
      }
    }
  }

  // ── duration / distance
  let duration: ExecutionStep['duration'] = null;
  let fV: number | null = null;
  if (p.plannedSec !== null) {
    const a = s.sec;
    const d = a - p.plannedSec;
    const tol = Math.max(10, 0.08 * p.plannedSec);
    duration = { basis: 'time', planned: p.plannedSec, actual: round(a), delta: round(d), verdict: Math.abs(d) <= tol ? 'on' : d > 0 ? 'long' : 'short' };
    fV = volumeFit(a / p.plannedSec, tol / p.plannedSec, p.key && !p.easyTarget, longHalfOf(p));
  } else if (p.plannedM !== null && s.distM !== null) {
    const a = s.distM;
    const d = a - p.plannedM;
    const tol = Math.max(20, 0.05 * p.plannedM);
    duration = { basis: 'distance', planned: p.plannedM, actual: round(a, 1), delta: round(d, 1), verdict: Math.abs(d) <= tol ? 'on' : d > 0 ? 'long' : 'short' };
    fV = volumeFit(a / p.plannedM, tol / p.plannedM, p.key && !p.easyTarget, longHalfOf(p));
  }
  return { actual, intensity, duration, fI, fV, fade, spread };
}

// ───────────────────────────── text ─────────────────────────────

function signedPaceText(sec: number): string {
  const a = Math.abs(Math.round(sec));
  return a >= 60 ? fmtClock(a) : `${a} s`;
}

function metricUnit(m: ExecutionMetric, sport: Sport): string {
  return m === 'power' ? 'W' : m === 'hr' ? 'bpm' : sport === 'run' || sport === 'walk' || sport === 'hike' ? 'spm' : 'rpm';
}

/** One value in a metric, display-ready: "4:48/km", "226 W", "167 bpm". */
function valueText(m: ExecutionMetric, v: number, sport: Sport, units: Units): string {
  if (m === 'speed') return `${paceText(v, sport, units)}/${paceUnit(sport, units)}`;
  return `${fmtNum(Math.round(v))} ${metricUnit(m, sport)}`;
}

/** A spread of values: "4:41–4:45/km", "226–231 W". */
function valuesText(m: ExecutionMetric, vs: number[], sport: Sport, units: Units): string {
  const lo = Math.min(...vs);
  const hi = Math.max(...vs);
  if (m === 'speed') {
    const a = paceText(hi, sport, units);
    const b = paceText(lo, sport, units);
    return `${a === b ? a : fmtRange(a, b)}/${paceUnit(sport, units)}`;
  }
  const a = fmtNum(Math.round(lo));
  const b = fmtNum(Math.round(hi));
  return `${a === b ? a : fmtRange(a, b)} ${metricUnit(m, sport)}`;
}

/** The planned target in native units, without the relative prefix: "5:00/km", "238–250 W", "125→188 W". */
function targetPlain(t: ExecutionTarget, sport: Sport, units: Units): string {
  if (t.from !== undefined && t.to !== undefined) {
    const f = (x: number) => (t.metric === 'speed' ? paceText(x, sport, units) : fmtNum(Math.round(x)));
    return `${f(t.from)}→${f(t.to)}${t.metric === 'speed' ? `/${paceUnit(sport, units)}` : ` ${metricUnit(t.metric, sport)}`}`;
  }
  return nativeText(t.metric, t.plannedLow, t.plannedHigh, sport, units);
}

/** The gap to the band in words: "12 s/km fast", "1:20/km slow", "12 W low", "6 bpm high". */
function gapText(metric: ExecutionMetric, delta: number, deltaPaceSec: number | undefined, sport: Sport, units: Units): string {
  const harder = delta > 0;
  if (metric === 'speed') return `${signedPaceText(deltaPaceSec ?? 0)}/${paceUnit(sport, units)} ${harder ? 'fast' : 'slow'}`;
  return `${fmtNum(Math.abs(Math.round(delta)))} ${metricUnit(metric, sport)} ${harder ? 'high' : 'low'}`;
}

/** "4:48/km vs 5:00/km (12 s/km fast)" · ramps: "ramped 140→160 W vs 125→188 W (low)". */
function intensityText(i: NonNullable<ExecutionStep['intensity']>, p: PlanStep, sport: Sport, units: Units): string {
  const t = p.target!;
  if (p.ramp && i.actualStart !== undefined && i.actualEnd !== undefined) {
    const f = (x: number) => (i.metric === 'speed' ? paceText(x, sport, units) : fmtNum(Math.round(x)));
    const unit = i.metric === 'speed' ? `/${paceUnit(sport, units)}` : ` ${metricUnit(i.metric, sport)}`;
    return `ramped ${f(i.actualStart)}→${f(i.actualEnd)}${unit} vs ${targetPlain(t, sport, units)} (${i.delta > 0 ? 'too hard' : 'too easy'})`;
  }
  return `${valueText(i.metric, i.actual, sport, units)} vs ${targetPlain(t, sport, units)} (${gapText(i.metric, i.delta, i.deltaPaceSec, sport, units)})`;
}

/** "intervals on an easy day: 5 surges, 15:00 hard" / "6:30 well above 130–150 bpm". */
function spreadText(sp: Spread, p: PlanStep, sport: Sport, units: Units): string {
  if (sp.intervals) return `intervals on an easy day: ${sp.surges} surges, ${fmtClock(sp.hardSec)} hard`;
  return `${fmtClock(sp.hardSec)} well above ${targetPlain(p.target!, sport, units)}`;
}

function fadeText(f: Fade, m: ExecutionMetric, sport: Sport, units: Units): string {
  return `faded to ${valueText(m, f.value, sport, units)} over the last ${fmtClock(f.sec)}`;
}

/** "3:12 of 4:00" / "720 m of 800 m". */
function durationText(d: NonNullable<ExecutionStep['duration']>, sport: Sport, units: Units): string {
  if (d.basis === 'time') return `${fmtClock(d.actual)} of ${fmtClock(d.planned)}`;
  return `${fmtDistance(d.actual, sport, units)} of ${fmtDistance(d.planned, sport, units)}`;
}

// ───────────────────────────── main ─────────────────────────────

/** Totals-only score: 100 within ±8 %, then the volume curve (≈ 74 at 75 %, 40 at half, 49 at double). */
export function sessionScore(ratio: number): number {
  return Math.round(100 * volumeFit(ratio, 0.08, true, 0.6));
}

function totalsOf(input: ExecutionInput) {
  const w = input.workout;
  const a = input.activity;
  return {
    planned: { durationSec: w.plannedDurationSec ?? null, distanceM: w.plannedDistanceM ?? null, load: w.plannedLoad ?? null },
    actual: { durationSec: a.movingSec > 0 ? a.movingSec : a.durationSec, distanceM: a.distanceM ?? null, load: a.load },
  };
}

interface HardWork {
  metric: ExecutionMetric;
  /** Share of the plan's weight in that hard work (0–1). */
  share: number;
  /** Planned seconds of hard key work in that metric. */
  plannedSec: number;
  /** Recorded seconds at (or above) the easiest of those targets; seconds below it count partly. */
  actualSec: number;
  /** The easiest hard target, for the summary. */
  target: ExecutionTarget;
}

/**
 * Session fallback with a structured plan and a recording: how much of the planned hard work
 * (key steps above endurance) shows up in the recording at its intensity, whatever the order.
 * Keeps a blown session (reps jogged, a steady run instead of intervals) from scoring on its
 * totals alone.
 */
function hardWork(plan: PlanStep[], rec: Rec | null): HardWork | null {
  if (!rec) return null;
  const hard = plan.filter((p) => p.key && !p.easyTarget && p.target && !p.ramp && coverage(rec.ch[p.target.metric]) >= 0.5);
  if (!hard.length) return null;
  const secOf = (p: PlanStep) => p.plannedSec ?? p.estSec;
  const byMetric = new Map<ExecutionMetric, number>();
  for (const p of hard) byMetric.set(p.target!.metric, (byMetric.get(p.target!.metric) ?? 0) + secOf(p));
  const metric = [...byMetric.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const steps = hard.filter((p) => p.target!.metric === metric);
  const easiest = steps.reduce((a, b) => (b.target!.low < a.target!.low ? b : a));
  const lo = easiest.target!.low;
  const x = windowSmooth(rec.ch[metric]!, 0, rec.n, 9);
  // Seconds at the target count fully, seconds below it with the key-step credit (no cliff).
  let actualSec = 0;
  for (let i = 0; i < rec.n; i++) {
    if (!Number.isFinite(x[i])) continue;
    const dt = i + 1 < rec.n ? Math.min(3, Math.max(0, rec.t[i + 1] - rec.t[i])) : 1;
    actualSec += dt * (x[i] >= lo ? 1 : fitCurve((lo - x[i]) / lo, HALF_KEY[metric]));
  }
  const share = steps.reduce((s, p) => s + p.weight, 0) / Math.max(1e-9, plan.reduce((s, p) => s + p.weight, 0));
  return { metric, share, plannedSec: steps.reduce((s, p) => s + secOf(p), 0), actualSec, target: easiest.target! };
}

interface EasyOverload {
  step: PlanStep;
  spread: Spread;
  /** Share of the plan's weight in that step (0–1). */
  share: number;
}

/**
 * Session fallback for an easy plan (no hard key work): how much of the recording stood out as
 * hard — surges, intervals — judged against the plan's longest easy main set, the mirror of
 * hardWork. Keeps an interval session on an easy day from scoring on its totals alone.
 */
function easyOverload(plan: PlanStep[], rec: Rec | null, laps: readonly Lap[], sport: Sport): EasyOverload | null {
  if (plan.some((p) => p.key && !p.easyTarget)) return null;
  const step = plan.filter(spreadStep).sort((a, b) => (b.plannedSec ?? b.estSec) - (a.plannedSec ?? a.estSec))[0];
  if (!step) return null;
  const spread = rec ? stepSpread(step, sport, rec, { a: 0, b: rec.n }, NaN) : stepSpread(step, sport, null, { parts: lapSegments(laps, null) }, NaN);
  if (!spread) return null;
  return { step, spread, share: step.weight / Math.max(1e-9, plan.reduce((s, p) => s + p.weight, 0)) };
}

function sessionResult(input: ExecutionInput, note: string, plannedCount: number, hard: HardWork | null = null, easy: EasyOverload | null = null): ExecutionAnalysis {
  const c = input.compliance;
  const units = input.units ?? 'metric';
  const pct = Math.round(c.ratio * 100);
  const hasPlan = (input.workout.plannedLoad ?? 0) > 0 || (input.workout.plannedDurationSec ?? 0) > 0 || (input.workout.plannedDistanceM ?? 0) > 0;
  const word = c.metric === 'load' ? 'load' : c.metric === 'duration' ? 'time' : 'distance';
  const totals = hasPlan ? sessionScore(c.ratio) : 100;
  let summary = hasPlan ? `Did ${pct}% of the planned ${word}` : 'No planned totals to compare';
  let state: ComplianceState = ['planned', 'missed', 'excused', 'unplanned'].includes(c.state) ? stateForRatio(c.ratio) : c.state;
  let score = totals;
  let intensity: number | null = null;
  if (hard && hard.plannedSec > 0) {
    // Hard work found ÷ planned; more than planned is no penalty here (it is what the totals say).
    const fit = volumeFit(Math.min(1, hard.actualSec / hard.plannedSec), 0.15, true);
    intensity = Math.round(100 * fit);
    // The missing hard work costs its share of the plan.
    score = Math.round(totals * (1 - hard.share * (1 - fit)));
    if (fit < 0.9 && hard.share >= 0.2) {
      const tt = targetPlain(hard.target, input.workout.sport, units);
      const at = `at ${tt}${hard.target.metric === 'speed' ? ' or faster' : ' or more'}`;
      summary += hard.actualSec < 30 ? `; none of the planned ${fmtClock(hard.plannedSec)} ${at}` : `; only ${fmtClock(hard.actualSec)} of the planned ${fmtClock(hard.plannedSec)} ${at}`;
      if (score < 80) state = score >= 50 ? 'partial_short' : 'off_short';
    }
  } else if (easy && easy.spread.fit < 1) {
    // An easy plan: the hard time the recording shows costs the main set's share of the plan.
    const fit = easy.spread.fit;
    intensity = Math.round(100 * fit);
    score = Math.round(totals * (1 - easy.share * (1 - fit)));
    if (fit < MENTION_FIT) {
      summary += `; ${spreadText(easy.spread, easy.step, input.workout.sport, units)}`;
      if (score < 80) state = score >= 50 ? 'partial_long' : 'off_long';
    }
  }
  return {
    version: EXECUTION_VERSION,
    workoutId: input.workout.id,
    activityId: input.activity.id,
    method: 'session',
    confidence: 'low',
    note,
    score,
    state,
    summary,
    ...(hasPlan ? { subScores: { completion: totals, intensity, volume: null } } : {}),
    counts: { planned: plannedCount, onTarget: 0, over: 0, under: 0, skipped: 0, extra: 0 },
    ...totalsOf(input),
    steps: [],
  };
}

/** Do the laps line up 1:1 with the plan? */
function lapsMatch(plan: PlanStep[], laps: readonly Lap[]): boolean {
  if (laps.length !== plan.length || plan.length < 2) return false;
  let comparable = 0;
  let ok = 0;
  plan.forEach((p, i) => {
    const l = laps[i];
    let r: number | null = null;
    if (p.plannedSec !== null) r = (l.movingSec ?? l.durationSec) / p.plannedSec;
    else if (p.plannedM !== null && l.distanceM !== undefined) r = l.distanceM / p.plannedM;
    if (r === null) return;
    comparable++;
    if (r > 0 && Math.abs(Math.log(r)) <= 0.3) ok++;
  });
  return comparable === 0 || ok / comparable >= 0.6;
}

/** Laps without accidental trailing presses (< 15 s). */
function cleanLaps(laps: readonly Lap[]): Lap[] {
  const out = [...laps].sort((a, b) => a.startSec - b.startSec);
  while (out.length > 1 && out[out.length - 1].durationSec < 15) out.pop();
  return out;
}

function pickBoundary(plan: PlanStep[], rec: Rec): ExecutionMetric | null {
  const weight = new Map<ExecutionMetric, number>();
  for (const p of plan) if (p.target) weight.set(p.target.metric, (weight.get(p.target.metric) ?? 0) + p.estSec);
  const ranked = [...weight.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
  for (const m of [...ranked, 'power', 'speed', 'hr'] as ExecutionMetric[]) if (coverage(rec.ch[m]) >= 0.5) return m;
  return null;
}

function refs(plan: PlanStep[], boundary: ExecutionMetric | null): { hardRef: number | null; easyRef: number | null } {
  let hardRef: number | null = null;
  let easyRef: number | null = null;
  // Hard steps: active steps above endurance (all active steps when every one is easy).
  const anyHard = plan.some((p) => p.role === 'active' && !p.easyTarget && p.target?.metric === boundary);
  for (const p of plan) {
    if (!p.target || p.target.metric !== boundary) continue;
    if (p.role === 'active') {
      if (!anyHard || !p.easyTarget) hardRef = hardRef === null ? p.target.low : Math.min(hardRef, p.target.low);
    } else if (p.easy) easyRef = easyRef === null ? p.target.high : Math.max(easyRef, p.target.high);
  }
  if (hardRef !== null && easyRef !== null && easyRef >= hardRef) easyRef = null;
  return { hardRef, easyRef };
}

/** Old-style role weights (× planned seconds), used only for the alignment confidence. */
const CONF_ROLE_WEIGHT: Record<StepRole, number> = { active: 1, other: 0.75, warmup: 0.4, cooldown: 0.4, recovery: 0.4, rest: 0.25 };

/** Threshold of a metric for a sport (IF of an extra block), or undefined. */
function metricThreshold(m: ExecutionMetric, sport: Sport, th: ThresholdSnapshot): number | undefined {
  return m === 'speed' ? speedThreshold(sport, th) : m === 'power' ? powerThreshold(sport, th) : m === 'hr' ? lthrOf(th) : undefined;
}

interface Row {
  out: ExecutionStep;
  p: PlanStep | null;
  /** Weight in the score (PlanStep.weight; extras: 0.2 × their load, or 0). */
  w: number;
  /** Weight multiplier: SKIP_KEY_FACTOR for a skipped key step, else 1. */
  m: number;
  /** Step score 0–100 (null: not scored). */
  s: number | null;
  fI: number | null;
  fV: number | null;
  fade: Fade | null;
  /** Confidence weight (role × seconds). */
  cw: number;
  sortKey: number;
  dir: number; // +1 over/long, −1 under/short
  bMean: number | null;
}

/** Plan-vs-actual analysis. Pure; see the module comment and docs/MOBILE_API.md §4. */
export function analyzeExecution(input: ExecutionInput): ExecutionAnalysis {
  const units = input.units ?? 'metric';
  const sport = input.workout.sport;
  const plan = buildPlan(input, units);
  if (!plan.length) return sessionResult(input, 'This plan has no steps, so it is compared on totals only', 0);
  if (plan.every((p) => p.measure === 'reps' || p.step.strength))
    return sessionResult(input, 'Strength sets are compared on totals only', plan.length);

  const rec = buildRec(input.streams);
  let laps = cleanLaps(input.laps ?? []);
  // Rest laps (pool swims record one per wall rest) when the plan has no step for them: a swim
  // set "3 × 400 r20" is three steps, not six.
  let ownEnd = false;
  if (!lapsMatch(plan, laps)) {
    const moving = laps.filter((l) => !l.isRest && !(l.distanceM === 0 && sport === 'swim'));
    if (moving.length < laps.length && lapsMatch(plan, moving)) {
      laps = moving;
      ownEnd = true;
    }
  }
  let segs: Seg[];
  let assign: Assignment;
  let method: 'laps' | 'streams';
  let note: string;
  let boundary: ExecutionMetric | null = null;
  let capMedium = false;

  if (lapsMatch(plan, laps)) {
    segs = lapSegments(laps, rec, ownEnd);
    if (segs.length !== plan.length) return sessionResult(input, 'Laps could not be read', plan.length);
    assign = { runs: plan.map((_, i) => ({ j0: i, j1: i + 1 })), extra: segs.map(() => false) };
    method = 'laps';
    note = `Laps match the plan's ${plan.length} steps`;
  } else {
    if (rec) boundary = pickBoundary(plan, rec);
    if (rec && boundary) {
      const { hardRef } = refs(plan, boundary);
      const dMin = Math.max(DELTA_MIN[boundary], boundary === 'speed' || boundary === 'power' ? (hardRef ?? 0) * 0.04 : 0);
      segs = segmentStreams(rec, boundary, laps, dMin);
      method = 'streams';
      const what = boundary === 'speed' ? 'pace' : boundary === 'hr' ? 'heart-rate' : boundary;
      note = laps.length > 1 ? `Laps don't line up with the plan's ${plan.length} steps; aligned on the ${what} stream` : `Aligned on the ${what} stream`;
    } else if (laps.length >= 2) {
      segs = lapSegments(laps, null);
      boundary = (['power', 'speed', 'hr'] as ExecutionMetric[]).find((m) => segs.some((s) => s.cnt[m] > 0)) ?? null;
      method = 'laps';
      capMedium = true;
      note = `No 1 Hz recording; aligned on ${laps.length} laps that don't map 1:1 to the plan`;
    } else {
      return sessionResult(input, rec ? 'Nothing in the recording to compare the targets with' : 'No laps or 1 Hz recording to align with the plan', plan.length);
    }
    const r = refs(plan, boundary);
    const secs = plan.map((p) => p.plannedSec ?? p.estSec).sort((a, b) => a - b);
    assign = alignDP(
      { plan, segs, boundary, hardRef: r.hardRef, easyRef: r.easyRef, medianSec: Math.max(60, secs[Math.floor(secs.length / 2)]) },
      { allowMulti: true },
    );
    absorbShortExtras(segs, assign, boundary);
    splitShared(plan, segs, assign, rec);
  }

  // ── measure every step
  const windowOf = (j0: number, j1: number): Window => {
    const seg = unionSeg(segs, j0, j1);
    return rec ? { a: seg.a, b: seg.b, seg } : { seg, parts: segs.slice(j0, j1) };
  };
  const rows: Row[] = [];
  plan.forEach((p, i) => {
    const run = assign.runs[i];
    const base: ExecutionStep = {
      plannedIndex: p.index,
      stepId: p.step.id,
      role: p.role,
      label: p.label,
      repeat: p.repeat,
      weight: 0,
      planned: {
        measure: p.measure,
        durationSec: p.plannedSec ?? round(p.estSec),
        distanceM: p.plannedM ?? (p.estM !== null ? round(p.estM) : null),
        target: p.target,
        targetText: p.targetText,
      },
      actual: null,
      intensity: null,
      duration: null,
      verdict: 'skipped',
      deviation: 'Not done',
      score: 0,
    };
    const cw = CONF_ROLE_WEIGHT[p.role] * (p.plannedSec ?? p.estSec);
    if (!run) {
      rows.push({ out: base, p, w: p.weight, m: p.key && !p.accent ? SKIP_KEY_FACTOR : 1, s: 0, fI: null, fV: null, fade: null, cw, sortKey: Infinity, dir: -1, bMean: null });
      return;
    }
    const win = windowOf(run.j0, run.j1);
    const m = measure(p, win, rec, sport, units);
    base.actual = m.actual;
    base.intensity = m.intensity;
    base.duration = m.duration;
    const fI = m.fI ?? 1;
    const fV = m.fV ?? 1;
    const score = 100 * fI * fV;
    const iv = m.intensity?.verdict ?? 'on';
    const dv = m.duration?.verdict ?? 'on';
    let verdict: ExecutionVerdict = 'on_target';
    // An easy main set that held hard surges reads as over, whatever its average says.
    const spread = m.spread && m.spread.fit < MENTION_FIT ? m.spread : null;
    const iDir = iv === 'over' || spread ? 1 : iv === 'under' ? -1 : 0;
    const dDir = dv === 'long' ? 1 : dv === 'short' ? -1 : 0;
    // A fade on an otherwise "on" hard step that cost real credit reads as under.
    const fDir = !iDir && m.fade && fI < 0.9 ? -1 : 0;
    if (iDir && dDir && iDir !== dDir) verdict = (1 - fI >= 1 - fV ? iDir : dDir) > 0 ? 'over' : 'under';
    else if (iDir || dDir || fDir) verdict = (iDir || dDir || fDir) > 0 ? 'over' : 'under';
    base.verdict = verdict;
    const parts: string[] = [];
    if (spread) parts.push(spreadText(spread, p, sport, units));
    if (m.intensity && iv !== 'on') parts.push(intensityText(m.intensity, p, sport, units));
    else if (m.intensity && m.fade) parts.push(fadeText(m.fade, m.intensity.metric, sport, units));
    if (m.duration && dv !== 'on') parts.push(durationText(m.duration, sport, units));
    base.deviation = parts.length ? parts.join(' · ') : null;
    base.score = Math.round(score);
    base.subScores = { intensity: m.fI !== null ? Math.round(100 * m.fI) : null, volume: m.fV !== null ? Math.round(100 * m.fV) : null };
    const bm = boundary ? segMean(win.seg, boundary) : NaN;
    rows.push({
      out: base,
      p,
      w: p.weight,
      m: 1,
      s: score,
      fI: m.fI,
      fV: m.fV,
      fade: m.fade,
      cw,
      sortKey: win.seg.startSec,
      dir: verdict === 'over' ? 1 : verdict === 'under' ? -1 : 0,
      bMean: Number.isFinite(bm) ? bm : null,
    });
  });
  // Skipped steps sort right after the previous step in plan order.
  for (let i = 0; i < rows.length; i++) if (rows[i].sortKey === Infinity) rows[i].sortKey = i > 0 ? rows[i - 1].sortKey + 0.001 : -1;

  // ── extras (consecutive extra segments form one block)
  const { easyRef, hardRef } = refs(plan, boundary);
  for (let j = 0; j < segs.length; j++) {
    if (!assign.extra[j]) continue;
    let k = j;
    while (k + 1 < segs.length && assign.extra[k + 1]) k++;
    const win = windowOf(j, k + 1);
    const m = measure(null, win, rec, sport, units);
    const bm = boundary ? segMean(win.seg, boundary) : NaN;
    const easy = Number.isFinite(bm) && ((easyRef !== null && bm <= easyRef * 1.02) || (easyRef === null && hardRef !== null && bm < hardRef * 0.85));
    const counts = win.seg.sec >= 180 && !easy && Number.isFinite(bm);
    // Extra hard time costs a little: 0.2 × its load (≈ h × IF² × 100).
    const thr = boundary ? metricThreshold(boundary, sport, input.thresholds) : undefined;
    const ifx = thr && Number.isFinite(bm) ? Math.min(1.3, bm / thr) : 0.85;
    const what = boundary && Number.isFinite(bm) ? ` · ${valueText(boundary, bm, sport, units)}` : '';
    rows.push({
      out: {
        plannedIndex: null,
        stepId: null,
        role: null,
        label: 'Extra',
        repeat: null,
        weight: 0,
        planned: null,
        actual: m.actual,
        intensity: null,
        duration: null,
        verdict: 'extra',
        deviation: `${fmtClock(win.seg.sec)} not in the plan${what}`,
        score: null,
      },
      p: null,
      w: counts ? 0.2 * (win.seg.sec / 3600) * 100 * ifx * ifx : 0,
      m: 1,
      s: counts ? 0 : null,
      fI: null,
      fV: null,
      fade: null,
      cw: counts ? 0.3 * win.seg.sec : 0,
      sortKey: win.seg.startSec,
      dir: 1,
      bMean: Number.isFinite(bm) ? bm : null,
    });
    j = k;
  }
  rows.sort((a, b) => a.sortKey - b.sortKey);

  // ── confidence
  let confidence: ExecutionAnalysis['confidence'] = 'high';
  if (method === 'streams' || capMedium) {
    const planned = rows.filter((r) => r.p);
    const durDevs = planned
      .filter((r) => r.out.duration)
      .map((r) => Math.abs(Math.log(Math.max(1e-3, r.out.duration!.actual) / r.out.duration!.planned)))
      .sort((a, b) => a - b);
    const medDur = durDevs.length ? durDevs[Math.floor(durDevs.length / 2)] : 0;
    // Hard/easy contrast over the plan's (hard step, following easy step) pairs: a pair counts as
    // good only when both were found and the hard one really was harder.
    const byIndex = new Map(planned.map((r) => [r.p!.index, r] as const));
    let pairs = 0;
    let good = 0;
    for (let i = 0; i + 1 < plan.length; i++) {
      if (plan[i].role !== 'active' || !plan[i + 1].easy) continue;
      const a = byIndex.get(i)!;
      const b = byIndex.get(i + 1)!;
      if (boundary === null) continue;
      pairs++;
      if (a.bMean !== null && b.bMean !== null && a.out.actual && b.out.actual && a.bMean > b.bMean * 1.03) good++;
    }
    const contrast = pairs ? good / pairs : 1;
    const totalPlan = planned.reduce((s, r) => s + r.cw, 0);
    const skipped = planned.filter((r) => !r.out.actual).reduce((s, r) => s + r.cw, 0);
    const totalRec = segs.reduce((s, g) => s + g.sec, 0);
    const extraSec = rows.filter((r) => !r.p).reduce((s, r) => s + (r.out.actual?.durationSec ?? 0) * (r.cw > 0 ? 1 : 0.5), 0);
    const c = 1 - 0.35 * Math.min(1, medDur / 0.7) - 0.35 * (1 - contrast) - 0.3 * Math.min(1, skipped / Math.max(1, totalPlan) + extraSec / Math.max(1, totalRec));
    confidence = c >= 0.75 ? 'high' : c >= 0.5 ? 'medium' : 'low';
    if (capMedium && confidence === 'high') confidence = 'medium';
    if (confidence === 'low') return sessionResult(input, "The recording doesn't line up with the plan's steps well enough to judge them one by one", plan.length, hardWork(plan, rec), easyOverload(plan, rec, laps, sport));
  }

  // ── score, state, sub-scores
  const scored = rows.filter((r) => r.s !== null && r.w > 0);
  const D = scored.reduce((s, r) => s + r.w * r.m, 0);
  const score = D > 0 ? Math.round(scored.reduce((s, r) => s + r.w * r.s!, 0) / D) : 100;
  for (const r of rows) r.out.weight = D > 0 && r.s !== null ? round((r.w * r.m) / D, 3) : 0;
  const plannedRows = rows.filter((r) => r.p);
  const Dp = plannedRows.reduce((s, r) => s + r.w * r.m, 0);
  const done = plannedRows.filter((r) => r.out.actual);
  const mean = (list: Row[], f: (r: Row) => number | null): number | null => {
    const xs = list.filter((r) => f(r) !== null);
    const ws = xs.reduce((s, r) => s + r.w, 0);
    return ws > 0 ? Math.round((100 * xs.reduce((s, r) => s + r.w * f(r)!, 0)) / ws) : null;
  };
  const subScores = {
    completion: Dp > 0 ? Math.round((100 * done.reduce((s, r) => s + r.w, 0)) / Dp) : 100,
    intensity: mean(done, (r) => r.fI),
    volume: mean(done, (r) => r.fV),
  };
  let state: ComplianceState = 'on_target';
  if (score < 80) {
    const dir = scored.reduce((s, r) => s + r.w * r.m * (100 - r.s!) * r.dir, 0);
    const long = dir > 0;
    state = score >= 50 ? (long ? 'partial_long' : 'partial_short') : long ? 'off_long' : 'off_short';
  }

  const steps = rows.map((r) => r.out);
  const counts = {
    planned: plan.length,
    onTarget: steps.filter((s) => s.verdict === 'on_target').length,
    over: steps.filter((s) => s.verdict === 'over').length,
    under: steps.filter((s) => s.verdict === 'under').length,
    skipped: steps.filter((s) => s.verdict === 'skipped').length,
    extra: steps.filter((s) => s.verdict === 'extra').length,
  };
  return {
    version: EXECUTION_VERSION,
    workoutId: input.workout.id,
    activityId: input.activity.id,
    method,
    confidence,
    note,
    score,
    state,
    summary: summarize(rows, sport, units),
    subScores,
    counts,
    ...totalsOf(input),
    steps,
  };
}

/** Extra blocks shorter than this (s) are transitions (slowing down, a few seconds standing). */
const SHORT_EXTRA_SEC = 60;

/** Give short extra blocks to the neighbouring step whose level is closer (they are transitions). */
function absorbShortExtras(segs: Seg[], assign: Assignment, boundary: ExecutionMetric | null): void {
  const owner = new Array<number>(segs.length).fill(-1);
  assign.runs.forEach((r, i) => {
    if (r) for (let j = r.j0; j < r.j1; j++) owner[j] = i;
  });
  let j = 0;
  while (j < segs.length) {
    if (!assign.extra[j]) {
      j++;
      continue;
    }
    let k = j;
    while (k + 1 < segs.length && assign.extra[k + 1]) k++;
    const block = unionSeg(segs, j, k + 1);
    const prev = j > 0 ? owner[j - 1] : -1;
    const next = k + 1 < segs.length ? owner[k + 1] : -1;
    // Only between two steps: at the edges it is a late start / a stop after the end.
    if (block.sec < SHORT_EXTRA_SEC && prev >= 0 && next >= 0) {
      let to = prev >= 0 ? prev : next;
      if (prev >= 0 && next >= 0 && boundary) {
        const v = segMean(block, boundary);
        const pr = assign.runs[prev]!;
        const nr = assign.runs[next]!;
        const pv = segMean(unionSeg(segs, pr.j0, pr.j1), boundary);
        const nv = segMean(unionSeg(segs, nr.j0, nr.j1), boundary);
        if (Number.isFinite(v) && Number.isFinite(pv) && Number.isFinite(nv) && Math.abs(v - nv) < Math.abs(v - pv)) to = next;
      }
      const r = assign.runs[to]!;
      assign.runs[to] = to === prev ? { j0: r.j0, j1: k + 1 } : { j0: j, j1: r.j1 };
      for (let x = j; x <= k; x++) {
        assign.extra[x] = false;
        owner[x] = to;
      }
    }
    j = k + 1;
  }
}

/**
 * A skipped easy step next to a matched easy step (e.g. the last recovery and the cool-down, one
 * walk after the final rep): share that block — the earlier step gets its planned time, the later
 * one the rest.
 */
function splitShared(plan: PlanStep[], segs: Seg[], assign: Assignment, rec: Rec | null): void {
  if (!rec) return;
  // Only easy steps share a block: one hard block is never two reps.
  const compatible = (a: PlanStep, b: PlanStep) =>
    a.easy &&
    b.easy &&
    (!a.target || !b.target || (a.target.metric === b.target.metric && a.target.low <= b.target.high * 1.05 && b.target.low <= a.target.high * 1.05));
  // Nearest matched step in direction d with only skipped steps in between.
  const nearest = (i: number, d: 1 | -1): number => {
    for (let n = i + d; n >= 0 && n < plan.length; n += d) if (assign.runs[n]) return n;
    return -1;
  };
  for (let i = 0; i < plan.length; i++) {
    if (assign.runs[i]) continue;
    for (const n of [nearest(i, 1), nearest(i, -1)]) {
      const run = n >= 0 ? assign.runs[n] : null;
      if (!run || !compatible(plan[i], plan[n])) continue;
      const u = unionSeg(segs, run.j0, run.j1);
      if (u.sec < 60) continue;
      const earlier = Math.min(i, n);
      const firstSec = Math.min(plan[earlier].plannedSec ?? plan[earlier].estSec, u.sec - 30);
      const cut = u.a + Math.round(firstSec);
      const s1 = segOf(rec, u.a, cut);
      const s2 = segOf(rec, cut, u.b);
      // Replace the run's segments with the two halves.
      segs.splice(run.j0, run.j1 - run.j0, s1, s2);
      const delta = 2 - (run.j1 - run.j0);
      for (let k = 0; k < plan.length; k++) {
        const r = assign.runs[k];
        if (r && r.j0 > run.j0) assign.runs[k] = { j0: r.j0 + delta, j1: r.j1 + delta };
      }
      assign.extra.splice(run.j0, run.j1 - run.j0, false, false);
      assign.runs[earlier] = { j0: run.j0, j1: run.j0 + 1 };
      assign.runs[Math.max(i, n)] = { j0: run.j0 + 1, j1: run.j0 + 2 };
      break;
    }
  }
}

/** "rep 2", "reps 3–4", "reps 1, 3 and 5", "7 reps" (scattered and many). */
function repsLabel(iters: number[]): string {
  const v = [...iters].sort((a, b) => a - b);
  if (v.length === 1) return `rep ${v[0]}`;
  if (v.every((x, i) => i === 0 || x === v[i - 1] + 1)) return `reps ${v[0]}–${v[v.length - 1]}`;
  if (v.length > 3) return `${v.length} reps`;
  return `reps ${v.slice(0, -1).join(', ')} and ${v[v.length - 1]}`;
}

function rangeText(values: number[], unit: string): string {
  const v = values.map((x) => Math.abs(Math.round(x))).sort((a, b) => a - b);
  const lo = v[0];
  const hi = v[v.length - 1];
  const f = (x: number) => (unit.startsWith('s/') && x >= 60 ? fmtClock(x) : String(x));
  return lo === hi ? `${f(lo)} ${unit}` : `${f(lo)}–${f(hi)} ${unit}`;
}

/** Credit below which a support step (warm-up, cool-down, recoveries) is worth a mention. */
const MENTION_FIT = 0.9;

/**
 * The one-line summary, most important first (at most three phrases): the main set's reps (done,
 * hit, which ones were off and by how much, in the athlete's units), other key steps, then
 * warm-up / cool-down, recoveries and extra time.
 */
function summarize(rows: Row[], sport: Sport, units: Units): string {
  const phrases: string[] = [];
  const byPlan = rows.filter((r) => r.p);
  const keyW = byPlan.filter((r) => r.p!.key).reduce((s, r) => s + r.w, 0);
  // The main set: the repeat block with the most planned active time (accents such as strides
  // are not a main set).
  const activeInRepeat = byPlan.filter((r) => r.p!.role === 'active' && r.p!.inRepeat && r.p!.repeat && !r.p!.accent);
  const groupSec = new Map<string, number>();
  const groupW = new Map<string, number>();
  for (const r of activeInRepeat) {
    const g = r.p!.flat.repeatIds[0];
    groupSec.set(g, (groupSec.get(g) ?? 0) + (r.p!.plannedSec ?? r.p!.estSec));
    groupW.set(g, (groupW.get(g) ?? 0) + r.w);
  }
  const mainGroup = [...groupSec.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const reps = activeInRepeat.filter((r) => r.p!.flat.repeatIds[0] === mainGroup);
  const accents = byPlan.filter((r) => r.p!.accent);
  const iter = (r: Row) => r.p!.repeat!.iteration;
  const otherSkipped = byPlan.filter((r) => !r.out.actual && r.p!.key && !r.p!.accent && !reps.includes(r)).length;
  const verb = (m: ExecutionMetric, harder: boolean) => (m === 'speed' ? (harder ? 'fast' : 'slow') : harder ? 'high' : 'low');
  const all = (n: number) => (n === 2 ? 'both' : `all ${n}`);

  /** "reps 3–4 faded: 5:15–5:18/km vs 5:00/km" for one direction's reps. */
  const groupPhrase = (subject: string, list: Row[], word: string, value: (r: Row) => number): string => {
    const m = list[0].out.intensity!.metric;
    const targets = new Set(list.map((r) => targetPlain(r.p!.target!, sport, units)));
    if (targets.size === 1) return `${subject} ${word}: ${valuesText(m, list.map(value), sport, units)} vs ${[...targets][0]}`;
    const gaps = list.filter((r) => r.out.intensity!.verdict !== 'on');
    if (!gaps.length) return `${subject} ${word}`;
    return m === 'speed'
      ? `${subject} ${word} by ${rangeText(gaps.map((r) => r.out.intensity!.deltaPaceSec ?? 0), `s/${paceUnit(sport, units)}`)}`
      : `${subject} ${word} by ${rangeText(gaps.map((r) => r.out.intensity!.delta), metricUnit(m, sport))}`;
  };

  // Reps lead the summary when they carry a fair part of the key work (not 2 × 20″ in a long run).
  const mainIsReps = reps.length >= 2 && groupW.get(mainGroup!)! >= 0.25 * keyW;
  if (mainIsReps) {
    const n = reps.length;
    const done = reps.filter((r) => r.out.actual);
    const skippedIters = reps.filter((r) => !r.out.actual).map(iter);
    const withI = done.filter((r) => r.out.intensity);
    const over = withI.filter((r) => r.out.intensity!.verdict === 'over');
    const under = withI.filter((r) => r.out.intensity!.verdict === 'under');
    const faded = withI.filter((r) => r.out.intensity!.verdict === 'on' && r.fade && (r.fI ?? 1) < 0.9);
    const hit = done.filter((r) => r.out.verdict === 'on_target').length;
    const sameDir = done.length >= 2 && (over.length === done.length || under.length === done.length);
    if (!done.length) phrases.push(`skipped ${all(n)} reps`);
    else if (done.length < n) {
      const trailing = skippedIters.every((k, i, a) => k === n - a.length + 1 + i);
      phrases.push(`did ${done.length} of ${n} reps (${trailing ? `stopped after rep ${done.length}` : `skipped ${repsLabel(skippedIters)}`})`);
    } else if (hit === n) phrases.push(`hit ${all(n)} reps`);
    else if (withI.length === n && withI.every((r) => r.out.intensity!.verdict === 'on' && !faded.includes(r))) {
      const m = withI[0].out.intensity!.metric;
      phrases.push(`${all(n)} reps on ${m === 'speed' ? 'pace' : m === 'hr' ? 'heart rate' : m}`);
    } else if (!sameDir) phrases.push(`hit ${hit} of ${n} reps`);
    if (sameDir) {
      const l = over.length === done.length ? over : under;
      const subject = done.length === n ? `${all(n)} reps` : 'reps';
      phrases.push(groupPhrase(subject, l, verb(l[0].out.intensity!.metric, l === over), (r) => r.out.intensity!.actual));
    } else {
      // Slow reps all in the second half of the set, after on-target ones: a fade.
      const slow = [...under, ...faded].sort((a, b) => iter(a) - iter(b));
      const fade = slow.length > 0 && over.length === 0 && slow.every((r) => iter(r) > n / 2);
      if (slow.length) {
        const word = fade ? 'faded' : verb(slow[0].out.intensity!.metric, false);
        phrases.push(groupPhrase(repsLabel(slow.map(iter)), slow, word, (r) => (r.out.intensity!.verdict === 'on' && r.fade ? r.fade.value : r.out.intensity!.actual)));
      }
      if (over.length) phrases.push(groupPhrase(repsLabel(over.map(iter)), over, verb(over[0].out.intensity!.metric, true), (r) => r.out.intensity!.actual));
    }
    // Rep length, when most reps were off on it.
    const half = Math.max(1, Math.ceil(done.length / 2));
    for (const dv of ['short', 'long'] as const) {
      const l = done.filter((r) => r.out.duration?.verdict === dv);
      if (l.length < half) continue;
      const d = l[0].out.duration!;
      const fmt = (x: number) => (d.basis === 'time' ? fmtClock(x) : fmtDistance(x, sport, units));
      const lo = fmt(Math.min(...l.map((r) => r.out.duration!.actual)));
      const hi = fmt(Math.max(...l.map((r) => r.out.duration!.actual)));
      const planned = new Set(l.map((r) => r.out.duration!.planned)).size === 1 ? ` of ${fmt(d.planned)}` : '';
      phrases.push(`reps ${dv === 'short' ? 'cut short' : 'ran long'}: ${lo === hi ? lo : fmtRange(lo, hi)}${planned}`);
    }
  }
  // Other key steps one by one (a single main set, a tempo block, the steps of a long run).
  for (const r of byPlan.filter((x) => x.p!.key && !x.p!.accent && !(mainIsReps && reps.includes(x)))) {
    if (mainIsReps && r.p!.inRepeat) continue; // other repeat blocks: counted below
    const name = r.p!.label.toLowerCase() === 'main set' ? 'main set' : r.p!.label;
    if (!r.out.actual) phrases.push(`skipped the ${name}`);
    else if (r.out.deviation && (r.s ?? 100) < 95) phrases.push(`${name}: ${r.out.deviation}`);
  }
  if (mainIsReps && otherSkipped) {
    const k = byPlan.filter((r) => !r.out.actual && r.p!.key && !r.p!.accent && !reps.includes(r) && r.p!.inRepeat).length;
    if (k) phrases.push(`skipped ${k} other ${k === 1 ? 'step' : 'steps'}`);
  }
  // Accents (strides): only when several were missed or clearly off.
  if (accents.length) {
    const done = accents.filter((r) => r.out.actual);
    const meanFit = done.length ? done.reduce((s, r) => s + (r.fI ?? 1), 0) / done.length : 1;
    if (done.length < accents.length) phrases.push(`did ${done.length} of ${accents.length} short reps`);
    else if (meanFit < 0.75) {
      const off = done.filter((r) => r.out.intensity && r.out.intensity.verdict !== 'on');
      const under = off.filter((r) => r.out.intensity!.verdict === 'under');
      const l = under.length >= off.length / 2 ? under : off.filter((r) => r.out.intensity!.verdict === 'over');
      if (l.length) phrases.push(groupPhrase('short reps', l, verb(l[0].out.intensity!.metric, l !== under), (r) => r.out.intensity!.actual));
    }
  }
  for (const role of ['warmup', 'cooldown'] as const) {
    const list = byPlan.filter((r) => r.p!.role === role);
    if (!list.length) continue;
    const name = role === 'warmup' ? 'warm-up' : 'cool-down';
    const short = list.find((r) => r.out.duration?.verdict === 'short' && (r.fV ?? 1) < MENTION_FIT);
    const hard = list.find((r) => r.out.intensity?.verdict === 'over' && (r.fI ?? 1) < MENTION_FIT);
    const long = list.find((r) => r.out.duration?.verdict === 'long' && (r.fV ?? 1) < MENTION_FIT);
    if (list.every((r) => !r.out.actual)) phrases.push(`skipped the ${name}`);
    else if (short) phrases.push(`cut the ${name} short (${durationText(short.out.duration!, sport, units)})`);
    else if (hard) phrases.push(hard.p!.ramp ? `${name} ${hard.out.deviation}` : `${name} too hard: ${valueText(hard.out.intensity!.metric, hard.out.intensity!.actual, sport, units)} vs ${targetPlain(hard.p!.target!, sport, units)}`);
    else if (long) phrases.push(`${name} ran long (${durationText(long.out.duration!, sport, units)})`);
  }
  const recs = byPlan.filter((r) => r.p!.role === 'recovery' && r.out.actual);
  const recsOver = recs.filter((r) => r.out.intensity?.verdict === 'over' && (r.fI ?? 1) < MENTION_FIT);
  if (recs.length >= 2 && recsOver.length >= Math.ceil(recs.length / 2)) phrases.push(groupPhrase('recoveries', recsOver, 'too hard', (r) => r.out.intensity!.actual));
  const extras = rows.filter((r) => !r.p && r.w > 0);
  if (extras.length) phrases.push(`added ${fmtClock(extras.reduce((s, r) => s + (r.out.actual?.durationSec ?? 0), 0))} not in the plan`);
  if (!phrases.length) return 'Executed as planned';
  const text = phrases.slice(0, 3).join('; ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Compliance for chips when a structured analysis exists: the totals ratio stays, `state` and
 * `score` come from the execution analysis. A session-only analysis leaves compliance unchanged.
 */
export function complianceWithExecution(base: Compliance, exec: Pick<ExecutionAnalysis, 'method' | 'score' | 'state'> | null | undefined): Compliance {
  if (!exec || exec.method === 'session') return base;
  if (base.state === 'planned' || base.state === 'missed' || base.state === 'excused' || base.state === 'unplanned') return base;
  return { ...base, state: exec.state, score: exec.score };
}

