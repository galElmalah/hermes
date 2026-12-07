/**
 * Week over week (web): last week → this week rows with absolute and percentage change, steep rises
 * flagged, runs shown when they differ from all sessions, and the previous-summary fallback.
 */
import { describe, expect, it } from 'vitest';
import type { WeekSummary } from '@cadence/core/domain';
import { weekCompare, weekCompareText } from '../src/lib/weekCompare';

const NNB = ' ';
const week = (p: Partial<WeekSummary>): WeekSummary =>
  ({
    isoWeek: '2026-W50',
    startDate: '2026-12-07',
    endDate: '2026-12-13',
    plannedSec: 0,
    doneSec: 0,
    plannedLoad: 0,
    doneLoad: 0,
    plannedDistanceM: 0,
    doneDistanceM: 0,
    projectedSec: 0,
    projectedLoad: 0,
    isProjected: false,
    ...p,
  }) as WeekSummary;

describe('weekCompare', () => {
  const s = week({
    doneSec: 9000,
    projectedSec: 16500, // 4h 35m
    projectedDistanceM: 34200,
    projectedLoad: 344,
    doneSessions: 3,
    remainingSessions: 2,
    projectedSessions: 5,
    projectedRuns: 4,
    prevProjectedSec: 11400, // 3h 10m
    prevProjectedDistanceM: 28800,
    prevProjectedLoad: 310,
    prevSessions: 4,
    prevRuns: 3,
    isProjected: true,
  });

  it('from → to with the absolute change and percentage', () => {
    const c = weekCompare(s)!;
    expect(c.includesPlanned).toBe(true);
    expect(c.remaining).toBe(2);
    expect(c.rows.map((r) => r.key)).toEqual(['time', 'distance', 'sessions', 'load']);
    const [time, dist, sessions, load] = c.rows;
    expect(time).toMatchObject({ from: `3h${NNB}10m`, to: `4h${NNB}35m`, delta: `+1h${NNB}25m`, direction: 'up', steep: true });
    expect(time!.pct).toBeCloseTo(5100 / 11400);
    expect(dist).toMatchObject({ from: '28.8', to: `34.2${NNB}km`, delta: `+5.4${NNB}km`, steep: true });
    expect(sessions).toMatchObject({ from: '4', to: '5', delta: '+1', steep: false, note: 'runs 3 → 4' });
    expect(load).toMatchObject({ from: '310', to: '344', delta: '+34', steep: false });
    expect(weekCompareText(c)).toBe(
      `Time 3h${NNB}10m → 4h${NNB}35m (+1h${NNB}25m, +45%) · Distance 28.8 → 34.2${NNB}km (+5.4${NNB}km, +19%) · Sessions 4 → 5 (+1) · runs 3 → 4 · Load 310 → 344 (+34, +11%)`,
    );
  });

  it('drops in volume, no runs note when every session is a run', () => {
    const c = weekCompare(week({ projectedSec: 3600, projectedLoad: 50, projectedDistanceM: 10000, projectedSessions: 2, projectedRuns: 2, prevProjectedSec: 7200, prevProjectedLoad: 100, prevProjectedDistanceM: 20000, prevSessions: 3, prevRuns: 3 }))!;
    expect(c.rows.map((r) => [r.delta, r.direction, r.steep])).toEqual([
      [`−1h`, 'down', false],
      [`−10${NNB}km`, 'down', false],
      ['−1', 'down', false],
      ['−50', 'down', false],
    ]);
    expect(c.rows[2]!.note).toBeUndefined();
    expect(c.includesPlanned).toBe(false);
  });

  it('falls back to the previous summary; null without anything to compare', () => {
    const prev = week({ projectedSec: 3600, projectedLoad: 40, doneDistanceM: 8000, projectedSessions: 1 });
    const c = weekCompare(week({ projectedSec: 3600, projectedLoad: 40, doneDistanceM: 8000, projectedSessions: 1 }), undefined, prev)!;
    expect(c.rows.map((r) => r.delta)).toEqual(['±0m', `±0${NNB}km`, '±0', '±0']);
    expect(c.rows[0]!.pct).toBe(0);
    expect(weekCompare(week({ projectedSec: 3600, projectedLoad: 40 }))).toBeNull();
    expect(weekCompare(week({ prevProjectedSec: 0, prevProjectedLoad: 0 }))).toBeNull();
    // last week empty: no percentage
    expect(weekCompare(week({ projectedSec: 3600, projectedLoad: 40, prevProjectedSec: 0, prevProjectedLoad: 0 }))!.rows[0]!.pct).toBeNull();
  });
});
