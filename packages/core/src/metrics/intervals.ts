/**
 * Automatic interval detection on a 1 Hz output stream (power, or speed for pace sports), for
 * sessions without a plan or useful laps. Smooth → binary segmentation (split where the two
 * halves' means differ most, while the gain beats a penalty) → merge neighbours whose levels are
 * close → classify: work = clearly harder than the session (≥ 75 % of threshold power / ~88 % of threshold speed when known,
 * else ≥ 10 % over the moving median) and long enough; slow blocks between work blocks are
 * recoveries; the rest is steady. Returns segments covering the whole recording, or [] when the
 * session doesn't look like intervals.
 */

export type IntervalKind = 'work' | 'rest' | 'steady';
export interface DetectedInterval {
  startSec: number;
  endSec: number;
  kind: IntervalKind;
  /** Mean of the (smoothed) output over the segment, native units. */
  mean: number;
}

export interface DetectOptions {
  /** Threshold in the stream's units (FTP W, threshold speed m/s). Improves classification. */
  threshold?: number;
  /** Work starts at this fraction of `threshold` (default 0.75: tempo and up for power; use ~0.88 for speed). */
  thresholdFraction?: number;
  /** Shortest work interval, s (default 30). */
  minWorkSec?: number;
  /** Rolling smoothing window, samples (default 10). */
  smooth?: number;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

function split(x: Float64Array, a: number, b: number, minLen: number, penalty: number, out: number[], depth = 0): void {
  const n = b - a;
  if (n < 2 * minLen || depth > 24) return;
  let total = 0;
  for (let i = a; i < b; i++) total += x[i]!;
  let left = 0;
  let best = -1;
  let bestGain = 0;
  for (let k = a + 1; k < b; k++) {
    left += x[k - 1]!;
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
  split(x, a, best, minLen, penalty, out, depth + 1);
  split(x, best, b, minLen, penalty, out, depth + 1);
}

export function detectIntervals(t: readonly number[], v: readonly (number | null | undefined)[], opts: DetectOptions = {}): DetectedInterval[] {
  const n = Math.min(t.length, v.length);
  if (n < 120) return [];
  const minWork = opts.minWorkSec ?? 30;
  const w = Math.max(1, opts.smooth ?? 10);
  // fill gaps with 0 (stopped), then a centred rolling mean
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) raw[i] = v[i] != null && Number.isFinite(v[i]!) ? Math.max(0, v[i]!) : 0;
  const x = new Float64Array(n);
  let acc = 0;
  const half = Math.floor(w / 2);
  for (let i = 0; i < Math.min(n, half + 1); i++) acc += raw[i]!;
  for (let i = 0; i < n; i++) {
    const lo = i - half;
    const hi = i + half;
    const cnt = Math.min(n - 1, hi) - Math.max(0, lo) + 1;
    x[i] = acc / cnt;
    if (hi + 1 < n) acc += raw[hi + 1]!;
    if (lo >= 0) acc -= raw[lo]!;
  }
  const moving: number[] = [];
  for (let i = 0; i < n; i += 5) if (raw[i]! > 0) moving.push(x[i]!);
  const med = median(moving);
  if (med <= 0) return [];

  // segment (minimum piece 15 s; a split must separate levels ≈ 7 % of the median apart)
  const minLen = 15;
  const cuts: number[] = [];
  split(x, 0, n, minLen, 20 * (0.07 * med) ** 2, cuts);
  const bounds = [...new Set([0, ...cuts, n])].sort((p, q) => p - q);
  type Piece = { a: number; b: number; mean: number };
  const pieceMean = (a: number, b: number) => {
    let s = 0;
    for (let i = a; i < b; i++) s += x[i]!;
    return s / Math.max(1, b - a);
  };
  let pieces: Piece[] = [];
  for (let k = 0; k + 1 < bounds.length; k++) pieces.push({ a: bounds[k]!, b: bounds[k + 1]!, mean: pieceMean(bounds[k]!, bounds[k + 1]!) });
  // merge neighbours whose levels are within 6 % of the median
  for (let changed = true; changed; ) {
    changed = false;
    let best = -1;
    let bestD = Infinity;
    for (let k = 0; k + 1 < pieces.length; k++) {
      const d = Math.abs(pieces[k]!.mean - pieces[k + 1]!.mean);
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    if (best >= 0 && bestD < 0.06 * med) {
      const p = pieces[best]!;
      const q = pieces[best + 1]!;
      pieces.splice(best, 2, { a: p.a, b: q.b, mean: pieceMean(p.a, q.b) });
      changed = true;
    }
  }

  // With a threshold: work is above its fraction AND clearly above the session's easy level (the
  // lower quartile — not the median, which rep-heavy sessions pull up to the rep level).
  const q25 = (() => {
    const s2 = [...moving].sort((p, q) => p - q);
    return s2[Math.floor(s2.length * 0.25)] ?? med;
  })();
  const cut = opts.threshold ? Math.max((opts.thresholdFraction ?? 0.75) * opts.threshold, 1.12 * q25) : 1.1 * med;
  const dur = (p: Piece) => t[Math.min(n - 1, p.b - 1)]! - t[p.a]! + 1;
  const isWork = pieces.map((p) => p.mean >= cut && dur(p) >= minWork);
  // work is relative to the session's real efforts: blocks well below the hardest ones (steady
  // riding around a few 1′ openers) are not intervals
  const top = Math.max(0, ...pieces.filter((_, k) => isWork[k]).map((p) => p.mean));
  pieces.forEach((p, k) => {
    if (isWork[k] && p.mean < 0.8 * top) isWork[k] = false;
  });
  // merge adjacent pieces of the same class
  const merged: { a: number; b: number; work: boolean }[] = [];
  pieces.forEach((p, k) => {
    const last = merged[merged.length - 1];
    if (last && last.work === isWork[k]) last.b = p.b;
    else merged.push({ a: p.a, b: p.b, work: isWork[k]! });
  });
  pieces = [];
  // snap each boundary to the sharpest step within ±30 s (segmentation lands a few seconds off)
  const W = 12;
  const winMean = (a: number, b: number) => {
    let sum = 0;
    for (let i = Math.max(0, a); i < Math.min(n, b); i++) sum += raw[i]!;
    return sum / Math.max(1, Math.min(n, b) - Math.max(0, a));
  };
  for (let k = 1; k < merged.length; k++) {
    const prev = merged[k - 1]!;
    const cur = merged[k]!;
    const lo = Math.max(prev.a + W, cur.a - 30);
    const hi = Math.min(cur.b - W, cur.a + 30);
    let best = cur.a;
    let bestD = -1;
    for (let i = lo; i <= hi; i++) {
      const d = Math.abs(winMean(i, i + W) - winMean(i - W, i));
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    prev.b = best;
    cur.a = best;
  }
  const works = merged.filter((m) => m.work);
  const workSec = works.reduce((s, m) => s + (t[m.b - 1]! - t[m.a]!), 0);
  const total = t[n - 1]! - t[0]!;
  // not intervals: no work, or one long block that is most of the session (a steady effort)
  if (!works.length || (works.length === 1 && (!opts.threshold || workSec > 0.6 * total))) return [];
  // terrain, not structure: many short irregular surges (rolling rides, hilly runs)
  const workDur = works.map((m) => t[m.b - 1]! - t[m.a]!).sort((p, q) => p - q);
  if (works.length > 12 && workDur[Math.floor(workDur.length / 2)]! < 180) return [];
  const first = merged.findIndex((m) => m.work);
  const lastW = merged.length - 1 - [...merged].reverse().findIndex((m) => m.work);
  return merged.map((m, k) => ({
    startSec: t[m.a]!,
    endSec: k + 1 < merged.length ? t[merged[k + 1]!.a]! : t[n - 1]!,
    kind: m.work ? ('work' as const) : k > first && k < lastW ? ('rest' as const) : ('steady' as const),
    mean: pieceMean(m.a, m.b),
  }));
}
