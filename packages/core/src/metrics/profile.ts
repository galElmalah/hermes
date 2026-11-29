/**
 * Athlete profiles: what kind of rider / runner the numbers describe, and the decay calculators.
 *
 * - powerProfile: 5 s / 1 min / 5 min / functional threshold in W/kg, each scored 0–100 between
 *   the bottom ("untrained") and top ("world class") of the Allen & Coggan power-profile table
 *   (approximate, by sex), plus a rider type from the shape (sprinter · puncheur · climber · time
 *   trialist · all-rounder).
 * - runProfile: Daniels' VDOT of each best effort — the same fitness scale at every distance, so a
 *   higher VDOT over short distances than long ones means speed-leaning, and the reverse endurance.
 * - fatigueFit: your own Riegel exponent, t = a·d^b fitted on your best efforts (log–log OLS):
 *   b ≈ 1.06 is typical; higher means you fade more as races get longer.
 * - cpPower / timeToExhaustion: the critical-power model P = CP + W′/t and its inverse.
 */
import { curveAt } from './power';
import { vdot } from './pace';

type Pt = { durationSec: number; value: number };

export type PowerAxisKey = 'sprint' | 'anaerobic' | 'vo2' | 'threshold';
export interface PowerAxis {
  key: PowerAxisKey;
  label: string;
  /** The duration it stands for (threshold: from 20 min × 0.95 or 60 min). */
  durationSec: number;
  watts: number;
  wkg: number;
  /** 0–100 between the table's bottom and top for that duration. */
  score: number;
  /** Coggan class for the score ("Good", "Very good", …). */
  klass: string;
}

export type RiderType = 'sprinter' | 'puncheur' | 'climber' | 'time_trialist' | 'all_rounder';
export const RIDER_TYPE: Record<RiderType, { label: string; blurb: string }> = {
  sprinter: { label: 'Sprinter', blurb: 'Your short, explosive power stands out against your endurance.' },
  puncheur: { label: 'Puncheur', blurb: 'Strongest over 1–5 minutes: short climbs, attacks and repeated surges.' },
  climber: { label: 'Climber', blurb: 'Your 5-minute power leads — strong on sustained climbs relative to your sprint.' },
  time_trialist: { label: 'Time trialist', blurb: 'Threshold is your strength: long, steady efforts at high power.' },
  all_rounder: { label: 'All-rounder', blurb: 'No duration dominates — a balanced profile from sprint to threshold.' },
};

/** [bottom, top] W/kg of the Coggan table per axis (approximate). */
const TABLE: Record<'male' | 'female', Record<PowerAxisKey, [number, number]>> = {
  male: { sprint: [10.17, 24.04], anaerobic: [5.64, 11.5], vo2: [2.33, 7.6], threshold: [1.86, 6.4] },
  female: { sprint: [8.4, 19.42], anaerobic: [4.4, 9.29], vo2: [2.0, 6.61], threshold: [1.6, 5.69] },
};
const CLASSES = ['Untrained', 'Fair', 'Moderate', 'Good', 'Very good', 'Excellent', 'Exceptional', 'World class'];
/** Coggan class for a 0–100 profile score. */
export const powerClassOf = (score: number) => CLASSES[Math.min(CLASSES.length - 1, Math.max(0, Math.floor(score / (100 / CLASSES.length))))]!;
const klassOf = powerClassOf;

const AXES: { key: PowerAxisKey; label: string; durationSec: number }[] = [
  { key: 'sprint', label: 'Sprint · 5 s', durationSec: 5 },
  { key: 'anaerobic', label: 'Anaerobic · 1 min', durationSec: 60 },
  { key: 'vo2', label: 'VO₂max · 5 min', durationSec: 300 },
  { key: 'threshold', label: 'Threshold', durationSec: 3600 },
];

export function powerProfile(curve: readonly Pt[], weightKg: number, sex: 'male' | 'female' | 'unspecified' = 'unspecified'): { axes: PowerAxis[]; type: RiderType } | null {
  if (!(weightKg > 0) || !curve.length) return null;
  const table = TABLE[sex === 'female' ? 'female' : 'male'];
  const axes: PowerAxis[] = [];
  for (const ax of AXES) {
    let watts: number | null;
    if (ax.key === 'threshold') {
      const p20 = curveAt(curve, 1200);
      const p60 = curveAt(curve, 3600);
      watts = Math.max(p20 != null ? 0.95 * p20 : 0, p60 ?? 0) || null;
    } else watts = curveAt(curve, ax.durationSec);
    if (watts == null || !(watts > 0)) return null;
    const wkg = watts / weightKg;
    const [lo, hi] = table[ax.key];
    const score = Math.max(0, Math.min(100, ((wkg - lo) / (hi - lo)) * 100));
    axes.push({ ...ax, watts, wkg, score, klass: klassOf(score) });
  }
  return { axes, type: riderType(axes.map((a) => a.score) as [number, number, number, number]) };
}

function riderType([s5, s60, s300, sFt]: [number, number, number, number]): RiderType {
  const all = [s5, s60, s300, sFt];
  if (Math.max(...all) - Math.min(...all) < 10) return 'all_rounder';
  const top = all.indexOf(Math.max(...all));
  if (top === 0) return s5 - (s300 + sFt) / 2 > 10 ? 'sprinter' : 'puncheur';
  if (top === 1) return 'puncheur';
  if (top === 2) return 'climber';
  return 'time_trialist';
}

// ───────────────────────────── running ─────────────────────────────

export interface RunAxis {
  distanceM: number;
  timeSec: number;
  vdot: number;
}
export type RunnerType = 'speed' | 'endurance' | 'balanced';
export const RUNNER_TYPE: Record<RunnerType, { label: string; blurb: string }> = {
  speed: { label: 'Speed-leaning', blurb: 'You are relatively faster over short distances — more endurance work would lift your long races.' },
  endurance: { label: 'Endurance-leaning', blurb: 'You hold pace well as races get longer — speed work is where the easy gains are.' },
  balanced: { label: 'Balanced', blurb: 'Your short and long efforts sit on the same fitness level.' },
};

/** VDOT per best effort (≥ 400 m), shortest first, and the profile's lean. */
export function runProfile(efforts: ReadonlyArray<{ distanceM: number; timeSec: number }>): { axes: RunAxis[]; type: RunnerType } | null {
  const axes = efforts
    .filter((e) => e.distanceM >= 400 && e.timeSec > 0)
    .map((e) => ({ distanceM: e.distanceM, timeSec: e.timeSec, vdot: vdot(e.distanceM, e.timeSec)?.vdot ?? 0 }))
    .filter((a) => a.vdot > 10)
    .sort((a, b) => a.distanceM - b.distanceM);
  if (axes.length < 3) return null;
  const mean = (xs: RunAxis[]) => xs.reduce((s, x) => s + x.vdot, 0) / Math.max(1, xs.length);
  const short = mean(axes.filter((a) => a.distanceM <= 1609.4));
  const long = mean(axes.filter((a) => a.distanceM >= 5000));
  const hasBoth = axes.some((a) => a.distanceM <= 1609.4) && axes.some((a) => a.distanceM >= 5000);
  const type: RunnerType = !hasBoth || Math.abs(short - long) < 2 ? 'balanced' : short > long ? 'speed' : 'endurance';
  return { axes, type };
}

/** Personal Riegel fit t = a·d^b on best efforts of `minM`+ (log–log OLS). Null with < 2 distances. */
export function fatigueFit(efforts: ReadonlyArray<{ distanceM: number; timeSec: number }>, minM = 1000): { a: number; exponent: number; n: number } | null {
  const pts = efforts.filter((e) => e.distanceM >= minM && e.timeSec > 0).map((e) => [Math.log(e.distanceM), Math.log(e.timeSec)] as const);
  if (pts.length < 2) return null;
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  let sxy = 0;
  let sxx = 0;
  for (const [x, y] of pts) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
  }
  if (sxx <= 0) return null;
  const b = sxy / sxx;
  // a physical exponent: you can't get faster per metre as races get longer, nor slow absurdly
  const exponent = Math.max(1.0, Math.min(1.25, b));
  const a = Math.exp(my - exponent * mx);
  return { a, exponent, n: pts.length };
}

export const fatiguePredict = (fit: { a: number; exponent: number }, distanceM: number) => fit.a * distanceM ** fit.exponent;
/** How much slower per metre each time the distance doubles (0.042 = 4.2 %). */
export const slowdownPerDoubling = (exponent: number) => 2 ** (exponent - 1) - 1;

// ───────────────────────────── power decay ─────────────────────────────

/** Power you can hold for `durationSec` (CP model; meaningful ~2–30 min). */
export const cpPower = (cp: number, wPrime: number, durationSec: number) => cp + wPrime / durationSec;
/** How long you can hold `watts` above CP (Infinity at or below CP). */
export const timeToExhaustion = (cp: number, wPrime: number, watts: number) => (watts > cp ? wPrime / (watts - cp) : Infinity);
