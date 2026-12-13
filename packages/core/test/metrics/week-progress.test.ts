import { describe, expect, it } from 'vitest';
import { WeekProgress, type Activity, type PlannedWorkout } from '../../src/domain';
import { buildWeekSummaries, pctChange, weekProgress, weekProgressLine } from '../../src/metrics';
import { localDateTimeIn } from '../../src/time';

const NOW = '2026-12-01T00:00:00Z';
let n = 0;

/** Activity starting at local `date` `time` with the given UTC offset (minutes). */
function act(date: string, time: string, o: Partial<Activity> = {}, offsetMin = 0): Activity {
  const utc = new Date(Date.parse(`${date}T${time}:00Z`) - offsetMin * 60_000).toISOString();
  return {
    id: `act_${++n}`,
    source: 'manual',
    title: 'x',
    sport: 'run',
    localDate: date,
    startedAt: utc,
    utcOffsetMin: offsetMin,
    durationSec: 3600,
    movingSec: 3000,
    distanceM: 10_000,
    elevationGainM: 100,
    load: 50,
    loadSource: 'manual',
    intensityAuto: 'endurance',
    intensity: 'endurance',
    isKey: false,
    tags: [],
    hasStreams: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...o,
  };
}

function wo(date: string, o: Partial<PlannedWorkout> = {}): PlannedWorkout {
  return {
    id: `wk_${++n}`,
    date,
    sport: 'run',
    title: 'w',
    isKey: false,
    intensity: 'endurance',
    tags: [],
    environment: 'any',
    status: 'planned',
    garmin: { syncState: 'none' },
    createdAt: NOW,
    updatedAt: NOW,
    plannedDurationSec: 3600,
    ...o,
  };
}

// 2026-12-09 is a Wednesday; ISO week Mon 2026-12-07 … Sun 2026-12-13.
describe('weekProgress', () => {
  it('cuts both weeks at the same weekday and time of day', () => {
    const p = weekProgress({
      asOf: '2026-12-09T12:00:00',
      activities: [
        act('2026-11-30', '08:00'), // last Mon
        act('2026-12-02', '07:00'), // last Wed before noon → to date
        act('2026-12-02', '18:00', { distanceM: 5000 }), // last Wed after noon → full only
        act('2026-12-05', '09:00'), // last Sat → full only
        act('2026-12-07', '06:00', { distanceM: 12_000 }), // this Mon
        act('2026-12-09', '11:59', { distanceM: 8000 }), // this Wed before now
        act('2026-12-09', '12:00', { distanceM: 1 }), // exactly 12:00 → counts (≤ asOf)
        act('2026-12-09', '12:30', { distanceM: 999 }), // after now → excluded
        act('2026-12-11', '08:00', { distanceM: 999 }), // future → excluded
      ],
    });
    expect(WeekProgress.parse(p)).toEqual(p);
    expect(p.weekStart).toBe('2026-12-07');
    expect(p.weekEnd).toBe('2026-12-13');
    expect(p.dayIndex).toBe(2);
    expect(p.current).toEqual({ distanceM: 20_001, movingSec: 9000, elevationGainM: 300, load: 150, sessions: 3 });
    expect(p.previousToDate.sessions).toBe(2);
    expect(p.previousToDate.distanceM).toBe(20_000);
    expect(p.previousFull.sessions).toBe(4);
    expect(p.previousFull.distanceM).toBe(35_000);
    expect(p.change.distancePct).toBe(0);
    expect(p.change.sessionsDelta).toBe(1);
    expect(p.change.movingPct).toBe(50);
    expect(p.days.map((d) => d.date)).toEqual(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
    expect(p.days.map((d) => d.sessions)).toEqual([1, 0, 2, 0, 0, 0, 0]);
    expect(p.previousDays.map((d) => d.sessions)).toEqual([1, 0, 2, 0, 0, 1, 0]);
    expect(p.previousDays[2].distanceM).toBe(15_000);
  });

  it('respects the week boundary (Sunday 23:59 vs Monday 00:00)', () => {
    const acts = [act('2026-12-06', '23:59'), act('2026-12-07', '00:00', { distanceM: 3000 })];
    const mon = weekProgress({ asOf: '2026-12-07T00:00:00', activities: acts });
    expect(mon.weekStart).toBe('2026-12-07');
    expect(mon.dayIndex).toBe(0);
    expect(mon.current.distanceM).toBe(3000);
    expect(mon.previousFull.sessions).toBe(1);
    // the Sunday 23:59 run is after Monday 00:00 of last week → not to date
    expect(mon.previousToDate.sessions).toBe(0);
    const sun = weekProgress({ asOf: '2026-12-06T23:59:30', activities: acts });
    expect(sun.weekStart).toBe('2026-11-30');
    expect(sun.dayIndex).toBe(6);
    expect(sun.current.sessions).toBe(1);
    expect(sun.days[6].sessions).toBe(1);
  });

  it('follows Sunday-start weeks', () => {
    const p = weekProgress({
      asOf: '2026-12-09T20:00:00', // Wednesday
      weekStart: 'sunday',
      activities: [act('2026-12-06', '09:00'), act('2026-11-29', '09:00', { distanceM: 4000 }), act('2026-12-05', '09:00', { distanceM: 7000 })],
    });
    expect(p.weekStart).toBe('2026-12-06');
    expect(p.weekEnd).toBe('2026-12-12');
    expect(p.dayIndex).toBe(3);
    expect(p.current.distanceM).toBe(10_000);
    expect(p.previousToDate.distanceM).toBe(4000); // Sun 11-29; Sat 12-05 is after last Wednesday
    expect(p.previousFull.distanceM).toBe(11_000);
    expect(p.previousDays[0].date).toBe('2026-11-29');
    expect(p.previousDays[6].date).toBe('2026-12-05');
  });

  it('gives null percentages when the previous period is zero', () => {
    const p = weekProgress({ asOf: '2026-12-09T12:00:00', activities: [act('2026-12-08', '08:00')] });
    expect(p.change).toEqual({ distancePct: null, movingPct: null, elevationPct: null, loadPct: null, sessionsDelta: 1 });
    expect(pctChange(0, 0)).toBeNull();
    expect(pctChange(5, 4)).toBe(25);
    const empty = weekProgress({ asOf: '2026-12-09T12:00:00', activities: [] });
    expect(empty.current.sessions).toBe(0);
    expect(empty.bySport).toEqual([]);
    expect(weekProgressLine(empty)).toContain('nothing at this point last week');
  });

  it('uses moving time, falling back to elapsed', () => {
    const p = weekProgress({ asOf: '2026-12-09T12:00:00', activities: [act('2026-12-08', '08:00', { movingSec: 0, durationSec: 1800, distanceM: undefined, elevationGainM: undefined })] });
    expect(p.current).toEqual({ distanceM: 0, movingSec: 1800, elevationGainM: 0, load: 50, sessions: 1 });
  });

  it('cuts on the local time of the activity, not UTC', () => {
    // 07:00 local in UTC+3 is 04:00Z; 23:30 local in UTC−8 is 07:30Z next day.
    const p = weekProgress({
      asOf: '2026-12-09T06:00:00',
      activities: [act('2026-12-02', '07:00', {}, 180), act('2026-12-01', '23:30', { distanceM: 2000 }, -480)],
    });
    expect(p.previousToDate.distanceM).toBe(2000);
    expect(p.previousFull.distanceM).toBe(12_000);
  });

  it('localDateTimeIn converts an instant to the athlete zone (week rolls over before UTC does)', () => {
    const at = new Date('2026-12-13T23:30:00Z'); // Sunday in UTC, Monday 01:30 in Jerusalem
    expect(localDateTimeIn('Asia/Jerusalem', at)).toBe('2026-12-14T01:30:00');
    expect(localDateTimeIn('America/Los_Angeles', at)).toBe('2026-12-13T15:30:00');
    expect(localDateTimeIn('Not/AZone', at)).toBe('2026-12-13T23:30:00');
    const jlm = weekProgress({ asOf: localDateTimeIn('Asia/Jerusalem', at), activities: [act('2026-12-13', '10:00')] });
    expect(jlm.weekStart).toBe('2026-12-14');
    expect(jlm.previousToDate.sessions).toBe(0);
    expect(jlm.previousFull.sessions).toBe(1);
    const la = weekProgress({ asOf: localDateTimeIn('America/Los_Angeles', at), activities: [act('2026-12-13', '10:00')] });
    expect(la.weekStart).toBe('2026-12-07');
    expect(la.current.sessions).toBe(1);
  });

  it('sums open planned workouts from today to the week end', () => {
    const p = weekProgress({
      asOf: '2026-12-09T12:00:00',
      activities: [act('2026-12-09', '08:00', { id: 'act_early', pairedWorkoutId: 'wk_done' })],
      workouts: [
        wo('2026-12-08'), // past → not remaining
        wo('2026-12-09', { plannedDistanceM: 10_000 }), // today, still open
        wo('2026-12-10', { id: 'wk_done', pairedActivityId: 'act_early' }), // done early (cross-date pair)
        wo('2026-12-11', { status: 'skipped' }),
        wo('2026-12-13', { plannedDurationSec: 5400 }),
        wo('2026-12-14'), // next week
      ],
    });
    expect(p.planned).toEqual({ remainingSec: 9000, remainingDistanceM: 10_000, remainingSessions: 2 });
    const noDist = weekProgress({ asOf: '2026-12-09T12:00:00', activities: [], workouts: [wo('2026-12-10')] });
    expect(noDist.planned.remainingDistanceM).toBeNull();
    const none = weekProgress({ asOf: '2026-12-09T12:00:00', activities: [] });
    expect(none.planned).toEqual({ remainingSec: 0, remainingDistanceM: 0, remainingSessions: 0 });
  });

  it('is a thin layer over the week summaries (same totals and daily series)', () => {
    const activities = [act('2026-11-30', '08:00'), act('2026-12-03', '18:00', { sport: 'bike', distanceM: 30_000 }), act('2026-12-07', '09:00', { movingSec: 0 })];
    const workouts = [wo('2026-12-10', { plannedDistanceM: 8000 })];
    const p = weekProgress({ asOf: '2026-12-09T12:00:00', activities, workouts });
    const [prev, cur] = buildWeekSummaries({ workouts, activities, fitness: [], from: '2026-11-30', to: '2026-12-13', today: '2026-12-09' });
    expect(p.previousFull).toEqual({ distanceM: prev.doneDistanceM, movingSec: prev.doneSec, elevationGainM: prev.elevationGainM, load: prev.doneLoad, sessions: prev.doneSessions });
    expect(p.current).toEqual({ distanceM: cur.doneDistanceM, movingSec: cur.doneSec, elevationGainM: cur.elevationGainM, load: cur.doneLoad, sessions: cur.doneSessions });
    expect(p.days.map((d) => d.movingSec)).toEqual(cur.dailySec);
    expect(p.previousDays.map((d) => d.distanceM)).toEqual(prev.dailyDistanceM);
    expect(p.previousDays.map((d) => d.sessions)).toEqual(prev.dailySessions);
    expect(p.planned).toEqual({ remainingSec: cur.projectedSec - cur.doneSec, remainingDistanceM: 8000, remainingSessions: cur.remainingSessions });
  });

  it('breaks down by sport, most distance first, including sports only done last week', () => {
    const p = weekProgress({
      asOf: '2026-12-09T12:00:00',
      activities: [
        act('2026-12-08', '08:00', { sport: 'run', distanceM: 10_000 }),
        act('2026-12-08', '17:00', { sport: 'bike', distanceM: 40_000, load: 80 }),
        act('2026-12-01', '17:00', { sport: 'bike', distanceM: 20_000, load: 40 }),
        act('2026-12-01', '07:00', { sport: 'swim', distanceM: 2000 }),
        act('2026-12-05', '07:00', { sport: 'row', distanceM: 9000 }), // after the cutoff: not listed
      ],
    });
    expect(p.bySport.map((s) => s.sport)).toEqual(['bike', 'run', 'swim']);
    expect(p.bySport[0].change.distancePct).toBe(100);
    expect(p.bySport[0].change.loadPct).toBe(100);
    expect(p.bySport[1].change.distancePct).toBeNull();
    expect(p.bySport[2].current.sessions).toBe(0);
    expect(p.bySport[2].change.sessionsDelta).toBe(-1);
    expect(weekProgressLine(p)).toMatch(/^Week so far \(2026-12-07…2026-12-09\): 50\.0 km/);
  });
});
