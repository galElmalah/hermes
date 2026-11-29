/**
 * Distance splits from the recorded streams (km / mile for runs and walks, 5 km / 5 mi for rides,
 * 1 km rows), shaped as `Lap`s so the lap strip, lap bar and laps table show them like device laps.
 * For sessions without useful laps (no auto-lap) and as a "Splits" view alongside device laps.
 */
import type { ActivityDetail, ActivityStreams, Lap, Sport } from '@cadence/core/domain';
import { detectIntervals, type IntervalKind } from '@cadence/core/metrics';
import { streamStats } from '@/charts';
import type { UnitPrefs } from '@/lib/units';

const MILE = 1609.344;

/** Split length (m) and its name, or null when splits don't apply (pool swims, no distance). */
export function splitUnit(sport: Sport, units: UnitPrefs): { meters: number; noun: string; title: string } | null {
  const imperial = units.system === 'imperial';
  if (sport === 'run' || sport === 'walk' || sport === 'hike' || sport === 'ski') return imperial ? { meters: MILE, noun: 'Mile', title: 'Mile splits' } : { meters: 1000, noun: 'Km', title: 'Km splits' };
  if (sport === 'bike') return imperial ? { meters: 5 * MILE, noun: 'Split', title: '5 mi splits' } : { meters: 5000, noun: 'Split', title: '5 km splits' };
  if (sport === 'row') return { meters: 1000, noun: 'Km', title: 'Km splits' };
  return null;
}

/** Splits are offered when the activity has streams and covers at least two split lengths. */
export function canSplit(a: ActivityDetail, units: UnitPrefs): boolean {
  const u = splitUnit(a.sport, units);
  return !!u && a.hasStreams && (a.distanceM ?? 0) >= u.meters * 2 && !(a.sport === 'swim');
}

/** Detected work / recovery intervals (power for bikes and rows with power, else speed), as laps. */
export function computeIntervals(a: ActivityDetail, s: ActivityStreams): { laps: Lap[]; kinds: IntervalKind[] } {
  if (a.sport === 'swim' || a.sport === 'strength' || a.sport === 'yoga') return { laps: [], kinds: [] };
  const usePower = (a.sport === 'bike' || a.sport === 'row') && !!s.power?.some((v) => v != null && v > 0);
  const series = usePower ? s.power : s.speed;
  if (!series) return { laps: [], kinds: [] };
  const th = a.thresholdsUsed;
  const threshold = usePower ? (a.sport === 'row' ? th.rowThresholdW : th.ftp) : a.sport === 'run' ? th.runThresholdMps : undefined;
  const found = detectIntervals(s.t, series, { threshold, thresholdFraction: usePower ? 0.75 : 0.88 });
  const laps = found.map((f, i) => rangeLap(s, i, f.startSec, f.endSec));
  return { laps, kinds: found.map((f) => f.kind) };
}

/** One Lap-shaped summary of the streams over [a, b). */
function rangeLap(s: ActivityStreams, index: number, a: number, b: number): Lap {
  const st = streamStats(s, a, b);
  const r = (v: number | null) => (v == null ? undefined : Math.round(v));
  return {
    index,
    startSec: a,
    durationSec: b - a,
    distanceM: st.distanceM ?? undefined,
    avgSpeedMps: st.distanceM && b > a ? st.distanceM / (b - a) : (st.avgSpeed ?? undefined),
    maxSpeedMps: st.maxSpeed ?? undefined,
    avgHr: r(st.avgHr),
    maxHr: r(st.maxHr),
    avgPower: r(st.avgPower),
    maxPower: r(st.maxPower),
    weightedPower: r(st.weightedPower),
    avgCadence: r(st.avgCadence),
    maxCadence: r(st.maxCadence),
    elevationGainM: st.elevationGain ?? undefined,
    elevationLossM: st.elevationLoss ?? undefined,
  };
}

export function computeSplits(s: ActivityStreams, meters: number): Lap[] {
  const d = s.distance;
  const t = s.t;
  if (!d || t.length < 2) return [];
  // sample index where the distance first reaches each split boundary
  const cuts: number[] = [0];
  let next = meters;
  for (let i = 0; i < t.length; i++) {
    const v = d[i];
    if (v == null) continue;
    while (v >= next) {
      cuts.push(i);
      next += meters;
    }
  }
  const last = t.length - 1;
  const lastD = d.reduce<number>((m, v) => (v != null && v > m ? v : m), 0);
  // keep the trailing partial split (so the splits add up to the activity); skip only a few metres
  if (cuts[cuts.length - 1]! < last && lastD - (cuts.length - 1) * meters >= 20) cuts.push(last);
  const out: Lap[] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = t[cuts[k]!]!;
    const b = t[cuts[k + 1]!]!;
    if (b - a < 1) continue;
    out.push(rangeLap(s, out.length, a, b));
  }
  return out;
}
