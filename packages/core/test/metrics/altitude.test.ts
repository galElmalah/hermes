import { describe, expect, it } from 'vitest';
import { cleanAltitude, plausibleElevationGain, prepareStreams } from '../../src/metrics/streams';
import { computeActivityMetrics } from '../../src/metrics';

describe('altitude sanity', () => {
  it('drops a broken barometer (junk around the FIT no-data value) entirely', () => {
    // the shape of a real recording: −500 (raw 0) interleaved with 4–7 km readings on a flat road run
    const n = 2600;
    const t = Array.from({ length: n }, (_, i) => i);
    const altitude = t.map((i) => (i % 400 < 200 ? -500 : 4000 + ((i * 37) % 3200)));
    const prep = prepareStreams({ t, altitude, speed: t.map(() => 2.8), distance: t.map((i) => i * 2.8) }, { sport: 'run' });
    expect(prep.elapsed.altitude).toBeUndefined();
  });

  it('keeps a real hilly recording and only removes isolated spikes', () => {
    const px = Array.from({ length: 600 }, (_, i) => i);
    const py = px.map((i) => 100 + i * 0.1); // 10 % climb at 1 m/s
    py[300] = 900; // one spike
    const out = cleanAltitude(px, py, 'run')!;
    expect(out).not.toBeNull();
    expect(out.px).toHaveLength(599);
    expect(out.py).not.toContain(900);
  });

  it('grade-adjusted pace ignores a broken altitude channel', () => {
    const n = 1800;
    const t = Array.from({ length: n }, (_, i) => i);
    const altitude = t.map((i) => (i % 300 < 150 ? -500 : 5000 + ((i * 53) % 2500)));
    const m = computeActivityMetrics({
      sport: 'run',
      subSport: 'road_run',
      streams: { t, altitude, speed: t.map(() => 2.8), distance: t.map((i) => i * 2.8) },
      thresholds: { runThresholdMps: 3.03 },
      summary: { durationSec: n },
    } as Parameters<typeof computeActivityMetrics>[0]);
    expect(m.adjustedSpeedMps).toBeLessThan(3.1);
    expect(m.intensityFactor!).toBeLessThan(1);
  });

  it('rejects an impossible device ascent', () => {
    expect(plausibleElevationGain(13811, 7311)).toBeUndefined();
    expect(plausibleElevationGain(1000, 5000)).toBe(1000); // a vertical-km race
    expect(plausibleElevationGain(40, 300)).toBe(40); // too short to judge
  });
});
