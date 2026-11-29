import { describe, expect, it } from 'vitest';
import { cpPower, fatigueFit, fatiguePredict, powerProfile, runProfile, slowdownPerDoubling, timeToExhaustion } from '../../src/metrics/profile';
import { riegelTime } from '../../src/metrics/pace';

const curve = (p5: number, p60: number, p300: number, p1200: number, p3600: number) => [
  { durationSec: 5, value: p5 },
  { durationSec: 60, value: p60 },
  { durationSec: 300, value: p300 },
  { durationSec: 1200, value: p1200 },
  { durationSec: 3600, value: p3600 },
];

describe('powerProfile', () => {
  it('scores each duration between the table bottom and top, with a class', () => {
    const p = powerProfile(curve(1100, 520, 360, 300, 280), 72, 'male')!;
    expect(p.axes.map((a) => a.key)).toEqual(['sprint', 'anaerobic', 'vo2', 'threshold']);
    for (const a of p.axes) {
      expect(a.score).toBeGreaterThanOrEqual(0);
      expect(a.score).toBeLessThanOrEqual(100);
      expect(a.klass).toBeTruthy();
    }
    // threshold = max(0.95 × 20 min, 60 min)
    expect(p.axes[3]!.watts).toBeCloseTo(285, 0);
  });
  it('reads a big sprint over modest endurance as a sprinter', () => {
    expect(powerProfile(curve(1500, 600, 330, 270, 250), 75, 'male')!.type).toBe('sprinter');
  });
  it('reads strong threshold over a weak sprint as a time trialist', () => {
    expect(powerProfile(curve(800, 420, 380, 360, 345), 70, 'male')!.type).toBe('time_trialist');
  });
  it('needs a weight and every duration', () => {
    expect(powerProfile(curve(1000, 500, 350, 300, 280), 0)).toBeNull();
    expect(powerProfile([{ durationSec: 5, value: 900 }], 70)).toBeNull();
  });
});

describe('runProfile', () => {
  it('a runner faster over short distances than long ones is speed-leaning', () => {
    const r = runProfile([
      { distanceM: 400, timeSec: 62 },
      { distanceM: 1609.344, timeSec: 290 },
      { distanceM: 5000, timeSec: 1260 },
      { distanceM: 10000, timeSec: 2700 },
    ])!;
    expect(r.axes[0]!.vdot).toBeGreaterThan(r.axes[3]!.vdot);
    expect(r.type).toBe('speed');
  });
  it('even VDOTs are balanced', () => {
    // times from one VDOT-ish Riegel curve
    const base = 1260;
    const efforts = [1609.344, 5000, 10000, 21097.5].map((d) => ({ distanceM: d, timeSec: riegelTime(base, 5000, d, 1.06) }));
    expect(runProfile(efforts)!.type).toBe('balanced');
  });
});

describe('fatigueFit', () => {
  it('recovers the exponent of Riegel-shaped bests and predicts with it', () => {
    const efforts = [1000, 5000, 10000, 21097.5].map((d) => ({ distanceM: d, timeSec: riegelTime(1200, 5000, d, 1.08) }));
    const f = fatigueFit(efforts)!;
    expect(f.exponent).toBeCloseTo(1.08, 3);
    expect(fatiguePredict(f, 42195)).toBeCloseTo(riegelTime(1200, 5000, 42195, 1.08), -1);
    expect(slowdownPerDoubling(1.08)).toBeCloseTo(0.057, 3);
  });
  it('clamps to physical exponents and needs two distances', () => {
    expect(fatigueFit([{ distanceM: 5000, timeSec: 1200 }])).toBeNull();
    expect(fatigueFit([{ distanceM: 5000, timeSec: 1200 }, { distanceM: 10000, timeSec: 2300 }])!.exponent).toBe(1.0);
  });
});

describe('CP calculators', () => {
  it('power for a duration and time to exhaustion are inverses above CP', () => {
    const p = cpPower(280, 20000, 600);
    expect(p).toBeCloseTo(313.3, 1);
    expect(timeToExhaustion(280, 20000, p)).toBeCloseTo(600, 6);
    expect(timeToExhaustion(280, 20000, 250)).toBe(Infinity);
  });
});
