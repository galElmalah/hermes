/**
 * The execution score read the way a coach would read a session: one case per situation, named
 * by the expectation. Recordings are synthetic (execSim.ts): blocks of steady speed / power / HR
 * with ±1.5 % noise, aligned on the stream unless a case says laps.
 */
import { describe, expect, it } from 'vitest';
import type { Lap, WorkoutStructure } from '../../src/domain';
import { fitCurve, makeRepeat, makeStep, sessionScore, volumeFit } from '../../src/workout';
import { lapsOf, simulate, TH, type Block, type SimOpts } from './execSim';

// ───────────── plans and recordings ─────────────

const T = 2.66; // threshold speed (m/s), 6:16/km
const WU = 1000 / 360; // 6:00/km
const REP = 1000 / 300; // 5:00/km
const EASY = T * 0.74; // middle of 70–78 % threshold pace
const WALK = 1.3;

/** 10′ warm-up @ 6:00/km, 5 × (4′ @ 5:00/km + 3′ @ 70–78 %), 10′ cool-down @ 70–78 %. */
function intervals(): WorkoutStructure {
  return {
    steps: [
      makeStep({ id: 'wu', role: 'warmup', measure: { type: 'time', sec: 600 }, target: { type: 'pace', lowMps: WU, highMps: WU } }),
      makeRepeat(5, [
        makeStep({ id: 'rep', role: 'active', measure: { type: 'time', sec: 240 }, target: { type: 'pace', lowMps: REP, highMps: REP } }),
        makeStep({ id: 'rec', role: 'recovery', measure: { type: 'time', sec: 180 }, target: { type: 'pace_pct', low: 70, high: 78 } }),
      ]),
      makeStep({ id: 'cd', role: 'cooldown', measure: { type: 'time', sec: 600 }, target: { type: 'pace_pct', low: 70, high: 78 } }),
    ],
  };
}

interface IO {
  /** Rep speed as a factor of 5:00/km, per rep (1-based). */
  rep?: (k: number) => number;
  repSec?: number;
  skip?: number[];
  stopAfterRep?: number;
  wuSpeed?: number;
  recSpeed?: number;
  cdSec?: number;
  extraEnd?: Block;
}

function intervalBlocks(o: IO = {}): Block[] {
  const b: Block[] = [{ sec: 600, speed: o.wuSpeed ?? WU, hr: 130 }];
  for (let k = 1; k <= 5; k++) {
    if (o.skip?.includes(k)) b[b.length - 1].sec += o.repSec ?? 240; // jogged through
    else b.push({ sec: o.repSec ?? 240, speed: REP * (o.rep?.(k) ?? 1), hr: 165 });
    if (o.stopAfterRep !== undefined && k === o.stopAfterRep) return b;
    b.push({ sec: 180, speed: o.recSpeed ?? EASY, hr: 135 });
  }
  b.push({ sec: o.cdSec ?? 600, speed: EASY, hr: 130 });
  if (o.extraEnd) b.push(o.extraEnd);
  return b;
}

const iv = (o: IO = {}, opts: SimOpts = {}) => simulate(intervalBlocks(o), { structure: intervals(), ...opts });

const easyRun = (sec = 2700): WorkoutStructure => ({ steps: [makeStep({ role: 'active', measure: { type: 'time', sec }, target: { type: 'pace_pct', low: 70, high: 78 } })] });
const easy = (speed: number, sec = 2700, hr = 145) => simulate([{ sec, speed, hr }], { structure: easyRun() });

/** "35m 130-150bpm // conversational" (LTHR 177), HR lag on. */
const easyHrPlan: WorkoutStructure = { steps: [makeStep({ role: 'active', measure: { type: 'time', sec: 2100 }, target: { type: 'hr_bpm', low: 130, high: 150 } })] };
const easyHr = (b: Block[], o: SimOpts = {}) => simulate(b, { structure: easyHrPlan, thresholds: { ...TH, lthr: 177 }, hrLag: true, ...o });
/** Norwegian singles instead: 15′ @ ~130 bpm, 5 × (3′ @ 5:14/km, HR climbing toward 160–182 + 1′ jog), 9′ cool-down: 42:47. */
function singles(): Block[] {
  const b: Block[] = [{ sec: 900, speed: 2.6, hr: 129 }];
  for (let k = 0; k < 5; k++) b.push({ sec: 180, speed: 1000 / 314, hr: 160 + k * 5.5 }, { sec: 60, speed: 2.3, hr: 158 });
  b.push({ sec: 300, speed: 2.5, hr: 156 }, { sec: 167, speed: 2.4, hr: 150 });
  return b;
}

const tempoPlan: WorkoutStructure = {
  steps: [
    makeStep({ role: 'warmup', measure: { type: 'time', sec: 900 }, target: { type: 'pace_pct', low: 70, high: 80 } }),
    makeStep({ role: 'active', label: 'Tempo', measure: { type: 'time', sec: 1200 }, target: { type: 'pace_pct', low: 95, high: 100 } }),
    makeStep({ role: 'cooldown', measure: { type: 'time', sec: 600 }, target: { type: 'pace_pct', low: 70, high: 80 } }),
  ],
};
const tempo = (main: Block[]) => simulate([{ sec: 900, speed: T * 0.75, hr: 130 }, ...main, { sec: 600, speed: T * 0.75, hr: 140 }], { structure: tempoPlan });

/** Bike: 10′ ramp 50→75 % FTP, 3 × (10′ @ 95–100 % + 5′ @ 45–55 %), 10′ @ 40–55 %. FTP 250 W. */
const bikePlan: WorkoutStructure = {
  steps: [
    makeStep({ role: 'warmup', measure: { type: 'time', sec: 600 }, target: { type: 'ramp', basis: 'power_pct', from: 50, to: 75 } }),
    makeRepeat(3, [
      makeStep({ id: 'b', role: 'active', measure: { type: 'time', sec: 600 }, target: { type: 'power_pct', low: 95, high: 100 } }),
      makeStep({ id: 'r', role: 'recovery', measure: { type: 'time', sec: 300 }, target: { type: 'power_pct', low: 45, high: 55 } }),
    ]),
    makeStep({ role: 'cooldown', measure: { type: 'time', sec: 600 }, target: { type: 'power_pct', low: 40, high: 55 } }),
  ],
};
const bike = (o: { p?: (k: number) => number; skip?: number[]; wu?: [number, number] } = {}) => {
  const b: Block[] = [{ sec: 600, power: o.wu?.[0] ?? 125, powerEnd: o.wu?.[1] ?? 187.5, hr: 120 }];
  for (let k = 1; k <= 3; k++) {
    if (o.skip?.includes(k)) b[b.length - 1].sec += 600;
    else b.push({ sec: 600, power: o.p?.(k) ?? 243, hr: 160 });
    b.push({ sec: 300, power: 125, hr: 125 });
  }
  b.push({ sec: 600, power: 120, hr: 115 });
  return simulate(b, { sport: 'bike', structure: bikePlan });
};

/** 10′ easy, 6 × (800 m @ 3:50/km + 2′ jog), 10′ easy — distance steps, open warm-up/cool-down. */
const trackPlan: WorkoutStructure = {
  steps: [
    makeStep({ role: 'warmup', measure: { type: 'time', sec: 600 } }),
    makeRepeat(6, [
      makeStep({ id: 'd', role: 'active', measure: { type: 'distance', m: 800 }, target: { type: 'pace', lowMps: 800 / 184, highMps: 800 / 184 } }),
      makeStep({ id: 'j', role: 'recovery', measure: { type: 'time', sec: 120 } }),
    ]),
    makeStep({ role: 'cooldown', measure: { type: 'time', sec: 600 } }),
  ],
};
const track = (f: (k: number) => number, n = 6) => {
  const b: Block[] = [{ sec: 600, speed: 2.4, hr: 130 }];
  for (let k = 1; k <= n; k++) {
    const v = (800 / 184) * f(k);
    b.push({ sec: Math.round(800 / v), speed: v, hr: 170 }, { sec: 120, speed: 1.8, hr: 140 });
  }
  b.push({ sec: 600, speed: 2.3, hr: 135 });
  return simulate(b, { structure: trackPlan });
};

/** Pool: 400 easy, 3 × 400 @ 98–102 % CSS (r20, one rest lap each), 200 easy. CSS 1.25 m/s. */
const swimPlan: WorkoutStructure = {
  steps: [
    makeStep({ role: 'warmup', measure: { type: 'distance', m: 400 } }),
    makeRepeat(3, [makeStep({ id: 's', role: 'active', measure: { type: 'distance', m: 400 }, target: { type: 'pace_pct', low: 98, high: 102 }, swim: { restSec: 20 } })]),
    makeStep({ role: 'cooldown', measure: { type: 'distance', m: 200 } }),
  ],
};
function swim(f: number) {
  const b: Block[] = [{ sec: 380, speed: 400 / 380, hr: 120 }];
  for (let k = 0; k < 3; k++) b.push({ sec: Math.round(400 / (1.25 * f)), speed: 1.25 * f, hr: 150 }, { sec: 20, speed: 0, hr: 130 });
  b.push({ sec: 200, speed: 1.0, hr: 120 });
  // The watch records a rest lap for every wall rest: 8 laps for a 5-step plan.
  const laps: Lap[] = lapsOf(b).map((l) => (l.distanceM === 0 ? { ...l, isRest: true } : l));
  return simulate(b, { sport: 'swim', structure: swimPlan, laps });
}

// ───────────── the curves ─────────────

describe('scoring curves', () => {
  it('fitCurve: full credit inside the band, half at h, smooth (no cliff) beyond', () => {
    expect(fitCurve(0, 0.05)).toBe(1);
    expect(fitCurve(0.05, 0.05)).toBeCloseTo(0.5, 6);
    for (let d = 0; d < 0.2; d += 0.002) expect(fitCurve(d, 0.05) - fitCurve(d + 0.002, 0.05)).toBeLessThan(0.03);
  });
  it('volumeFit: flat within tolerance, doing 60 % of key work is worth about half, long costs less than short', () => {
    expect(volumeFit(0.95, 0.08, true)).toBe(1);
    expect(volumeFit(1.07, 0.08, true)).toBe(1);
    expect(volumeFit(0.6, 0.08, true)).toBeGreaterThan(0.5);
    expect(volumeFit(0.6, 0.08, true)).toBeLessThan(0.6);
    expect(volumeFit(1.4, 0.08, true)).toBeGreaterThan(volumeFit(0.6, 0.08, true));
    expect(volumeFit(1.5, 0.08, false)).toBeGreaterThan(volumeFit(1.5, 0.08, true)); // a long warm-up costs little
  });
  it('sessionScore: 100 within ±8 %, ~75 at three quarters, ~40 at half, no cliff', () => {
    expect(sessionScore(1)).toBe(100);
    expect(sessionScore(1.08)).toBe(100);
    expect(sessionScore(0.75)).toBeGreaterThanOrEqual(70);
    expect(sessionScore(0.75)).toBeLessThanOrEqual(80);
    expect(sessionScore(0.5)).toBeGreaterThanOrEqual(35);
    expect(sessionScore(0.5)).toBeLessThanOrEqual(50);
    expect(sessionScore(0.49)).toBeGreaterThan(30);
  });
});

// ───────────── intervals ─────────────

describe('intervals — reps dominate', () => {
  it('perfect intervals ≥ 95 (streams and laps), all sub-scores 100', () => {
    const r = iv();
    expect(r.score).toBeGreaterThanOrEqual(95);
    expect(r.subScores).toEqual({ completion: 100, intensity: 100, volume: 100 });
    expect(r.summary).toBe('Hit all 5 reps');
    expect(iv({}, { laps: 'blocks' }).score).toBeGreaterThanOrEqual(95);
  });

  it('realistic noise (first rep 2 % hot, slight fade, ±1 %) ≥ 95', () => {
    const f = [1.026, 0.988, 1.0, 0.985, 0.993];
    expect(iv({ rep: (k) => f[k - 1] }).score).toBeGreaterThanOrEqual(95);
  });

  it('reps get slower → the score falls smoothly: no cliff at the tolerance edge', () => {
    const scores = [1, 0.98, 0.97, 0.96, 0.95, 0.94, 0.93].map((x) => iv({ rep: () => x }).score);
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i]).toBeLessThanOrEqual(scores[i - 1]);
      expect(scores[i - 1] - scores[i]).toBeLessThanOrEqual(12);
    }
  });

  it('all reps 4 % fast (11 s/km on 5:00) ≈ 90: still on target, but said', () => {
    const r = iv({ rep: () => 1.04 });
    expect(r.score).toBeGreaterThanOrEqual(85);
    expect(r.score).toBeLessThanOrEqual(95);
    expect(r.state).toBe('on_target');
    expect(r.summary).toMatch(/^All 5 reps fast: 4:4\d(–4:4\d)?\/km vs 5:00\/km$/);
  });

  it('all reps 7 % fast (4:40 for 5:00) ≈ 65–75: overcooked, partial_long', () => {
    const r = iv({ rep: () => 1.07 });
    expect(r.score).toBeGreaterThanOrEqual(60);
    expect(r.score).toBeLessThanOrEqual(78);
    expect(r.state).toBe('partial_long');
  });

  it('reps 3–4 faded 5 % ≈ 90, and the summary says which reps and by how much', () => {
    const r = iv({ rep: (k) => (k === 3 || k === 4 ? 0.95 : 1) });
    expect(r.score).toBeGreaterThanOrEqual(85);
    expect(r.score).toBeLessThan(96);
    expect(r.summary).toMatch(/^Hit 3 of 5 reps; reps 3–4 faded: 5:1\d(–5:1\d)?\/km vs 5:00\/km$/);
  });

  it('skipped 1 of 5 reps ≈ 78: below a 4 % pace miss on every rep', () => {
    const r = iv({ skip: [3] });
    expect(r.score).toBeGreaterThanOrEqual(70);
    expect(r.score).toBeLessThanOrEqual(84);
    expect(r.score).toBeLessThan(iv({ rep: () => 1.04 }).score);
    expect(r.summary).toBe('Did 4 of 5 reps (skipped rep 3)');
  });

  it('skipped 2 of 5 reps ≤ 60', () => {
    const r = iv({ skip: [2, 4] });
    expect(r.score).toBeLessThanOrEqual(60);
    expect(r.summary).toBe('Did 3 of 5 reps (skipped reps 2 and 4)');
    expect(r.state).toBe('partial_short');
  });

  it('stopped after rep 1 ≤ 30', () => {
    expect(iv({ stopAfterRep: 1 }).score).toBeLessThanOrEqual(30);
  });

  it('reps jogged at warm-up pace (whole session easy) ≤ 35 although the totals match', () => {
    const r = iv({ rep: () => 0.85 });
    expect(r.score).toBeLessThanOrEqual(35);
    expect(r.state).toBe('off_short');
    expect(r.summary).toMatch(/of the planned 20:00 at 5:00\/km or faster$/);
    const jog = simulate([{ sec: 3300, speed: EASY * 1.05, hr: 140 }], { structure: intervals() });
    expect(jog.score).toBeLessThanOrEqual(35);
    expect(jog.summary).toMatch(/; none of the planned 20:00 at 5:00\/km or faster$/);
  });

  it('warm-up / cool-down / recoveries weigh little: cool-down cut to 3′, warm-up 8 % fast, walked recoveries all ≥ 90', () => {
    const cd = iv({ cdSec: 180 });
    expect(cd.score).toBeGreaterThanOrEqual(90);
    expect(cd.summary).toMatch(/^Hit all 5 reps; cut the cool-down short \(\d:\d\d of 10:00\)$/);
    expect(iv({ wuSpeed: WU * 1.08 }).score).toBeGreaterThanOrEqual(90);
    expect(iv({ recSpeed: WALK }).score).toBeGreaterThanOrEqual(95);
    expect(cd.score).toBeGreaterThan(iv({ skip: [3] }).score);
  });

  it('recoveries run too hard are said, and cost a little', () => {
    const r = iv({ recSpeed: T * 0.92 });
    expect(r.score).toBeLessThan(100);
    expect(r.score).toBeGreaterThanOrEqual(85);
    expect(r.summary).toMatch(/recoveries too hard: 6:4\d(–6:4\d)?\/km vs 8:02–8:57\/km/);
  });

  it('extra easy time after the session is free; an extra hard block costs a little', () => {
    expect(iv({ extraEnd: { sec: 900, speed: EASY * 1.1, hr: 140 } }).score).toBeGreaterThanOrEqual(95);
    const hard = iv({ extraEnd: { sec: 600, speed: REP, hr: 170 } });
    expect(hard.score).toBeGreaterThanOrEqual(85);
    expect(hard.score).toBeLessThan(100);
  });

  it('reps on pace but 20 % short ≈ 85: duration (volume) separate from intensity', () => {
    const r = iv({ repSec: 192 });
    expect(r.score).toBeGreaterThanOrEqual(80);
    expect(r.score).toBeLessThanOrEqual(92);
    expect(r.subScores!.intensity).toBe(100);
    expect(r.subScores!.volume).toBeLessThan(90);
    expect(r.summary).toMatch(/^All 5 reps on pace; reps cut short: 3:1\d(–3:1\d)? of 4:00$/);
  });
});

// ───────────── steady sessions ─────────────

describe('steady sessions', () => {
  it('easy run on target ≥ 95, executed as planned', () => {
    const r = easy(T * 0.74);
    expect(r.score).toBeGreaterThanOrEqual(95);
    expect(r.summary).toBe('Executed as planned');
  });

  it('easy run 10 % fast ≈ 85; 5 % fast ≥ 90; 20 % fast ≈ 60', () => {
    const r = easy(T * 0.78 * 1.1);
    expect(r.score).toBeGreaterThanOrEqual(80);
    expect(r.score).toBeLessThanOrEqual(90);
    expect(r.summary).toMatch(/^Main set: 7:1\d\/km vs 8:02–8:57\/km \(\d\d s\/km fast\)$/);
    expect(easy(T * 0.78 * 1.05).score).toBeGreaterThanOrEqual(90);
    const hot = easy(T * 0.78 * 1.2).score;
    expect(hot).toBeGreaterThanOrEqual(55);
    expect(hot).toBeLessThanOrEqual(70);
  });

  it('easy run 10 % slower than the range ≥ 90 (easier than planned is fine)', () => {
    expect(easy(T * 0.7 * 0.9).score).toBeGreaterThanOrEqual(90);
  });

  it('easy run 30 of 45 min ≈ 70; 60 of 45 min ≈ 78; 50 of 45 min ≥ 95', () => {
    const short = easy(T * 0.74, 1800).score;
    expect(short).toBeGreaterThanOrEqual(65);
    expect(short).toBeLessThanOrEqual(78);
    // An easy day run a third long is not "on target": the session was meant to be short.
    const long = easy(T * 0.74, 3600).score;
    expect(long).toBeGreaterThanOrEqual(72);
    expect(long).toBeLessThanOrEqual(84);
    expect(easy(T * 0.74, 3000).score).toBeGreaterThanOrEqual(95);
  });

  it('HR Z2 run 6 bpm above the zone ≈ 85', () => {
    const plan: WorkoutStructure = { steps: [makeStep({ role: 'active', measure: { type: 'time', sec: 2700 }, target: { type: 'hr_zone', zone: 2 } })] };
    const r = simulate([{ sec: 2700, speed: 2.5, hr: 167 }], { structure: plan, hrLag: true });
    expect(r.score).toBeGreaterThanOrEqual(78);
    expect(r.score).toBeLessThanOrEqual(92);
    expect(r.summary).toMatch(/\(6 bpm high\)$/);
  });

  it('Norwegian singles on an easy day ≤ 40: the average hides the reps, the distribution does not', () => {
    // Planned "35m 130-150bpm // conversational"; ran 15′ warm-up, 5 × (3′ hard + 1′ jog), 9′ cool-down.
    const r = easyHr(singles());
    const main = r.steps.find((s) => s.label === 'Main set')!;
    expect(r.method).toBe('streams');
    expect(main.intensity!.actual).toBeGreaterThanOrEqual(150); // the average is barely over the band
    expect(main.intensity!.inTargetPct).toBeLessThan(40);
    expect(main.verdict).toBe('over');
    expect(main.deviation).toMatch(/^intervals on an easy day: 5 surges, \d+:\d\d hard · /);
    expect(r.subScores!.intensity).toBeLessThan(40);
    expect(r.subScores!.volume).toBeLessThan(92); // 22 % long
    expect(r.score).toBeLessThanOrEqual(40);
    expect(r.state).toBe('off_long');
    expect(r.summary).toMatch(/^Main set: intervals on an easy day/);
    // Laps only (no 1 Hz recording): the alignment gives up, the session fallback still sees the reps.
    const laps = easyHr(singles(), { streams: null, laps: 'blocks' });
    expect(laps.method).toBe('session');
    expect(laps.score).toBeLessThanOrEqual(40);
    expect(laps.summary).toMatch(/intervals on an easy day/);
  });

  it('a good easy HR run (90 % in range, a hill a few bpm over, strides) ≥ 85', () => {
    const hill = easyHr([{ sec: 900, speed: 2.6, hr: 138 }, { sec: 240, speed: 2.4, hr: 154 }, { sec: 1000, speed: 2.6, hr: 144 }]);
    expect(hill.steps[0].intensity!.inTargetPct).toBeGreaterThanOrEqual(85);
    expect(hill.score).toBeGreaterThanOrEqual(85);
    const rolling: Block[] = [{ sec: 600, speed: 2.6, hr: 135 }];
    for (let k = 0; k < 4; k++) rolling.push({ sec: 90, speed: 2.3, hr: 156 }, { sec: 300, speed: 2.7, hr: 142 });
    expect(easyHr(rolling).score).toBeGreaterThanOrEqual(85);
    const strides: Block[] = [{ sec: 1800, speed: 2.6, hr: 140 }];
    for (let k = 0; k < 6; k++) strides.push({ sec: 20, speed: 4.5, hr: 150 }, { sec: 60, speed: 2.2, hr: 140 });
    expect(easyHr(strides).score).toBeGreaterThanOrEqual(85);
  });

  it('tempo that faded over the last 8′ ≈ 85: the average hides it, the samples do not', () => {
    const r = tempo([{ sec: 720, speed: T * 0.975, hr: 170 }, { sec: 480, speed: T * 0.95 * 0.94, hr: 168 }]);
    const main = r.steps.find((s) => s.label === 'Tempo')!;
    expect(main.intensity!.verdict).toBe('on');
    expect(main.verdict).toBe('under');
    expect(main.deviation).toMatch(/^faded to 7:0\d\/km over the last \d:\d\d$/);
    expect(r.score).toBeGreaterThanOrEqual(78);
    expect(r.score).toBeLessThanOrEqual(92);
  });

  it('tempo stopped at 12 of 20 min ≈ 65', () => {
    const r = tempo([{ sec: 720, speed: T * 0.975, hr: 170 }]);
    expect(r.score).toBeGreaterThanOrEqual(55);
    expect(r.score).toBeLessThanOrEqual(72);
    expect(r.summary).toMatch(/^Tempo: 12:0\d of 20:00/);
  });
});

// ───────────── other sports and measures ─────────────

describe('bike, distance steps, swims, ramps', () => {
  it('bike 3 × 10′ perfect ≥ 95; all reps 5 % under ≈ 75', () => {
    expect(bike().score).toBeGreaterThanOrEqual(95);
    const r = bike({ p: () => 237.5 * 0.95 });
    expect(r.score).toBeGreaterThanOrEqual(68);
    expect(r.score).toBeLessThanOrEqual(85);
    expect(r.summary).toMatch(/^All 3 reps low: 22\d(–22\d)? W vs 238–250 W$/);
  });

  it('bike: skipped the last rep ≈ 60', () => {
    const r = bike({ skip: [3] });
    expect(r.score).toBeGreaterThanOrEqual(50);
    expect(r.score).toBeLessThanOrEqual(70);
  });

  it('a ramp is judged against the ramp: ridden flat it reads "too easy" without sinking the session', () => {
    const r = bike({ wu: [125, 125] });
    const wu = r.steps.find((s) => s.role === 'warmup')!;
    expect(wu.verdict).toBe('under');
    expect(wu.deviation).toMatch(/^ramped 12\d→12\d W vs 125→188 W \(too easy\)$/);
    expect(wu.score!).toBeLessThan(100);
    expect(r.score).toBeGreaterThanOrEqual(95);
    expect(bike().steps.find((s) => s.role === 'warmup')!.verdict).toBe('on_target');
  });

  it('distance reps (6 × 800 m): perfect ≥ 95; 4 % slow ≈ 88; only 4 done ≈ 60', () => {
    expect(track(() => 1).score).toBeGreaterThanOrEqual(95);
    const slow = track(() => 0.96);
    expect(slow.score).toBeGreaterThanOrEqual(80);
    expect(slow.score).toBeLessThanOrEqual(93);
    expect(slow.summary).toMatch(/^All 6 reps slow: 4:00\/km vs 3:50\/km$/);
    const four = track(() => 1, 4).score;
    expect(four).toBeGreaterThanOrEqual(50);
    expect(four).toBeLessThanOrEqual(70);
  });

  it('pool swim with a rest lap per wall rest still matches lap by lap (rest laps dropped), pace on swimming time', () => {
    const r = swim(1);
    expect(r.method).toBe('laps');
    expect(r.note).toBe("Laps match the plan's 5 steps");
    expect(r.score).toBeGreaterThanOrEqual(95);
    expect(r.summary).toBe('Hit all 3 reps');
    const rep = r.steps.find((s) => s.label === 'Rep 1 of 3')!;
    expect(rep.actual!.durationSec).toBeLessThan(330); // the 20″ wall rest is not in the rep
    const slow = swim(0.95);
    expect(slow.score).toBeGreaterThanOrEqual(70);
    expect(slow.score).toBeLessThanOrEqual(88);
    expect(slow.summary).toMatch(/^All 3 reps slow: 1:24\/100m vs 1:18–1:22\/100m$/);
  });

  it('open targets and lap-button steps: judged on what is measurable only', () => {
    const open: WorkoutStructure = {
      steps: [
        makeStep({ role: 'warmup', measure: { type: 'lap_button' } }),
        makeRepeat(5, [makeStep({ id: 'o', role: 'active', measure: { type: 'time', sec: 240 }, target: { type: 'rpe', low: 8, high: 8 } }), makeStep({ id: 'p', role: 'recovery', measure: { type: 'time', sec: 180 } })]),
        makeStep({ role: 'cooldown', measure: { type: 'time', sec: 600 } }),
      ],
    };
    const r = simulate(intervalBlocks(), { structure: open });
    expect(r.score).toBeGreaterThanOrEqual(95);
    expect(r.subScores!.intensity).toBeNull();
    const skipped = simulate(intervalBlocks({ skip: [4] }), { structure: open });
    expect(skipped.score).toBeLessThanOrEqual(84);
    expect(skipped.summary).toBe('Did 4 of 5 reps (skipped rep 4)');
  });
});

// ───────────── no steps ─────────────

describe('sessions without steps (totals only)', () => {
  const totals = (sec: number, load: number, loadSource: 'hr' | 'pace' = 'pace') =>
    simulate([{ sec, speed: 2.4, hr: 140 }], { structure: null, plannedDurationSec: 3600, plannedLoad: 50, load, loadSource });

  it('done as planned = 100; 110 % ≥ 95; 75 % ≈ 75; half ≈ 45', () => {
    expect(totals(3600, 50).score).toBe(100);
    expect(totals(3960, 55).score).toBeGreaterThanOrEqual(95);
    const tq = totals(2700, 37).score;
    expect(tq).toBeGreaterThanOrEqual(70);
    expect(tq).toBeLessThanOrEqual(80);
    const half = totals(1800, 25).score;
    expect(half).toBeGreaterThanOrEqual(35);
    expect(half).toBeLessThanOrEqual(50);
  });

  it('a yoga hour / hike done for the planned time is 100 even when its HR load is a third of the estimate', () => {
    const r = totals(3600, 16, 'hr');
    expect(r.score).toBe(100);
    expect(r.state).toBe('on_target');
    expect(r.summary).toBe('Did 100% of the planned time');
  });
});
