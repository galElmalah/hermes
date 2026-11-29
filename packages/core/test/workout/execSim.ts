/**
 * Synthetic recordings for the execution tests: a list of blocks (seconds at a speed / power / HR)
 * rendered to 1 Hz streams with deterministic noise, optional laps (one per block, as a
 * watch-guided workout records them), and a one-call runner around analyzeExecution.
 */
import type { ActivityStreams, Lap, PlannedWorkout, Sport, ThresholdSnapshot, WorkoutStructure } from '../../src/domain';
import { analyzeExecution, computeCompliance, derivePlannedTotals, type ExecutionInput } from '../../src/workout';
import { activity, planned } from './fixtures';

/** Deterministic noise in [-1, 1]. */
export function noise(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  };
}

export interface Block {
  sec: number;
  speed?: number; // m/s
  /** Linear change of speed over the block (ramps, a fading rep): end value. */
  speedEnd?: number;
  power?: number; // W
  powerEnd?: number;
  hr?: number; // bpm
  /** Seconds of pause (timer stopped) before this block: a gap in t. */
  pauseBefore?: number;
}

export function record(blocks: Block[], opts: { seed?: number; noisePct?: number; hrLag?: boolean } = {}): ActivityStreams {
  const rnd = noise(opts.seed ?? 7);
  const pct = opts.noisePct ?? 0.015;
  const t: number[] = [];
  const speed: (number | null)[] = [];
  const power: (number | null)[] = [];
  const hr: (number | null)[] = [];
  const distance: (number | null)[] = [];
  let clock = 0;
  let d = 0;
  let h = blocks[0]?.hr ?? 100;
  for (const b of blocks) {
    clock += b.pauseBefore ?? 0;
    for (let i = 0; i < b.sec; i++) {
      const f = b.sec > 1 ? i / (b.sec - 1) : 0;
      t.push(clock++);
      const sp = b.speed !== undefined ? b.speed + ((b.speedEnd ?? b.speed) - b.speed) * f : undefined;
      const v = sp !== undefined ? Math.max(0, sp * (1 + pct * rnd())) : null;
      speed.push(v);
      d += v ?? 0;
      distance.push(d);
      const pw = b.power !== undefined ? b.power + ((b.powerEnd ?? b.power) - b.power) * f : undefined;
      power.push(pw !== undefined ? Math.max(0, Math.round(pw * (1 + 2 * pct * rnd()))) : null);
      if (b.hr !== undefined) {
        h = opts.hrLag ? h + (b.hr - h) * 0.05 : b.hr;
        hr.push(Math.round(h + 2 * rnd()));
      } else hr.push(null);
    }
  }
  const out: ActivityStreams = { t, distance, hr };
  if (speed.some((v) => v !== null)) out.speed = speed;
  if (power.some((v) => v !== null)) out.power = power;
  return out;
}

const avgOf = (b: Block, k: 'speed' | 'power') => {
  const a = b[k];
  if (a === undefined) return undefined;
  const e = b[k === 'speed' ? 'speedEnd' : 'powerEnd'] ?? a;
  return (a + e) / 2;
};

/** One lap per block (as a watch-guided workout records them). */
export function lapsOf(blocks: Block[]): Lap[] {
  const laps: Lap[] = [];
  let clock = 0;
  blocks.forEach((b, index) => {
    clock += b.pauseBefore ?? 0;
    const v = avgOf(b, 'speed');
    laps.push({ index, startSec: clock, durationSec: b.sec, movingSec: b.sec, distanceM: (v ?? 0) * b.sec, avgSpeedMps: v, avgHr: b.hr, avgPower: avgOf(b, 'power') });
    clock += b.sec;
  });
  return laps;
}

export const TH: ThresholdSnapshot = { runThresholdMps: 2.66, lthr: 181, hrMax: 203, hrRest: 43, ftp: 250, swimCssMps: 1.25 };

export interface SimOpts {
  sport?: Sport;
  structure?: WorkoutStructure | null;
  /** 'blocks' = one lap per block; an array = these laps; omitted = none. */
  laps?: Lap[] | 'blocks';
  /** null = no 1 Hz recording. */
  streams?: ActivityStreams | null;
  seed?: number;
  noisePct?: number;
  hrLag?: boolean;
  thresholds?: ThresholdSnapshot;
  /** Planned totals override (default: derived from the structure). */
  plannedDurationSec?: number;
  plannedDistanceM?: number;
  plannedLoad?: number;
  /** Activity load override (default: planned load × time ratio). */
  load?: number;
  loadSource?: 'pace' | 'power' | 'hr';
  units?: 'metric' | 'imperial';
}

/** Analyse a synthetic recording against a plan. */
export function simulate(blocks: Block[] | null, o: SimOpts = {}, analyze: (i: ExecutionInput) => ReturnType<typeof analyzeExecution> = analyzeExecution) {
  const sport = o.sport ?? 'run';
  const th = o.thresholds ?? TH;
  const structure = o.structure === null ? undefined : o.structure;
  const totals = structure ? derivePlannedTotals({ sport, intensity: 'endurance', structure }, th) : { plannedDurationSec: undefined, plannedDistanceM: undefined, plannedLoad: undefined };
  const w: PlannedWorkout = planned({
    id: 'wk',
    date: '2026-11-23',
    sport,
    structure,
    plannedDurationSec: o.plannedDurationSec ?? totals.plannedDurationSec,
    plannedDistanceM: o.plannedDistanceM ?? totals.plannedDistanceM,
    plannedLoad: o.plannedLoad ?? totals.plannedLoad,
  });
  const streams = o.streams !== undefined ? o.streams : blocks ? record(blocks, { seed: o.seed, noisePct: o.noisePct, hrLag: o.hrLag }) : null;
  const sec = blocks ? blocks.reduce((s, b) => s + b.sec, 0) : (w.plannedDurationSec ?? 3600);
  const dist = blocks ? blocks.reduce((s, b) => s + (avgOf(b, 'speed') ?? 0) * b.sec, 0) : w.plannedDistanceM;
  const load = o.load ?? Math.round((w.plannedLoad ?? 50) * (sec / (w.plannedDurationSec ?? sec)));
  const a = activity({ id: 'act', localDate: '2026-11-23', sport, durationSec: sec, movingSec: sec, distanceM: dist, load, loadSource: o.loadSource ?? (sport === 'bike' ? 'power' : 'pace') });
  const laps = o.laps === 'blocks' ? (blocks ? lapsOf(blocks) : []) : (o.laps ?? []);
  const input: ExecutionInput = {
    workout: w,
    activity: a,
    laps,
    streams,
    thresholds: th,
    units: o.units ?? 'metric',
    compliance: computeCompliance(w, a, { today: '2026-11-24' }),
  };
  return analyze(input);
}
