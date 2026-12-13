/** GET /api/weeks/progress (docs/MOBILE_API.md §5) and its copies in /today and the widget snapshot. */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { MobileSnapshot, WeekProgress, type Sport } from '@cadence/core/domain';
import { ingestActivity } from '../worker/services/ingest';
import { api, json } from './helpers';

async function act(date: string, time: string, sport: Sport, km: number, load: number, movingSec = 3000): Promise<string> {
  const res = await ingestActivity(env, {
    source: 'demo',
    summary: {
      startedAt: `${date}T${time}:00.000Z`,
      utcOffsetMin: 0,
      localDate: date,
      sport,
      title: `${sport} ${date} ${time}`,
      durationSec: movingSec + 300,
      movingSec,
      distanceM: km * 1000,
      elevationGainM: 50,
    },
    user: { loadManual: load },
  });
  expect(res.outcome).toBe('created');
  return res.activityId;
}

// Week of Mon 2025-06-02 … Sun 2025-06-08; last week Mon 2025-05-26 … Sun 2025-06-01.
beforeAll(async () => {
  await act('2025-05-26', '08:00', 'run', 10, 40); // last Mon
  await act('2025-05-28', '07:00', 'bike', 30, 60, 3600); // last Wed, before noon
  await act('2025-05-28', '19:00', 'run', 5, 20); // last Wed, after noon → full week only
  await act('2025-06-02', '08:00', 'run', 12, 45); // this Mon
  await act('2025-06-04', '06:30', 'run', 8, 30); // this Wed 06:30
  const gone = await act('2025-06-03', '08:00', 'run', 50, 99); // deleted below
  expect((await api(`/activities/${gone}`, { method: 'DELETE' })).ok).toBe(true);
  await json('/workouts', { method: 'POST', body: { date: '2025-06-06', sport: 'run', title: 'Fri run', plannedDurationSec: 3600, plannedDistanceM: 10_000 } });
});

describe('GET /weeks/progress', () => {
  it('compares this week so far with last week at the same weekday and time', async () => {
    const p = await json<WeekProgress>('/weeks/progress?at=2025-06-04T12:00:00');
    expect(WeekProgress.parse(p)).toEqual(p);
    expect(p).toMatchObject({ asOf: '2025-06-04T12:00:00', weekStart: '2025-06-02', weekEnd: '2025-06-08', dayIndex: 2 });
    expect(p.current).toEqual({ distanceM: 20_000, movingSec: 6000, elevationGainM: 100, load: 75, sessions: 2 }); // deleted one excluded
    expect(p.previousToDate).toEqual({ distanceM: 40_000, movingSec: 6600, elevationGainM: 100, load: 100, sessions: 2 });
    expect(p.previousFull).toMatchObject({ distanceM: 45_000, sessions: 3, load: 120 });
    expect(p.change).toMatchObject({ distancePct: -50, loadPct: -25, sessionsDelta: 0 });
    expect(p.days.map((d) => d.sessions)).toEqual([1, 0, 1, 0, 0, 0, 0]);
    expect(p.previousDays.map((d) => d.sessions)).toEqual([1, 0, 2, 0, 0, 0, 0]);
    expect(p.planned).toEqual({ remainingSec: 3600, remainingDistanceM: 10_000, remainingSessions: 1 });
    expect(p.bySport.map((s) => s.sport)).toEqual(['run', 'bike']);
    expect(p.bySport[0].change.distancePct).toBe(100);
    expect(p.bySport[1].current.sessions).toBe(0);
  });

  it('cuts at the time of day (06:00 is before the Wednesday run)', async () => {
    const p = await json<WeekProgress>('/weeks/progress?at=2025-06-04T06:00');
    expect(p.current.sessions).toBe(1);
    expect(p.previousToDate.sessions).toBe(1); // last Wed 07:00 not yet
    expect(p.days[2].sessions).toBe(0);
  });

  it('converts an instant to the athlete time zone', async () => {
    await json('/settings', { method: 'PATCH', body: { timezone: 'Asia/Jerusalem' } }); // UTC+3 in June
    try {
      const p = await json<WeekProgress>('/weeks/progress?at=2025-06-04T04:00:00Z');
      expect(p.asOf).toBe('2025-06-04T07:00:00');
      expect(p.current.sessions).toBe(2);
      const late = await json<WeekProgress>(`/weeks/progress?at=${encodeURIComponent('2025-06-08T23:30:00-02:00')}`);
      expect(late.asOf).toBe('2025-06-09T04:30:00'); // already Monday of the next week there
      expect(late.weekStart).toBe('2025-06-09');
      expect(late.previousFull.sessions).toBe(2);
    } finally {
      await json('/settings', { method: 'PATCH', body: { timezone: 'UTC' } });
    }
  });

  it('follows a Sunday week start', async () => {
    await json('/settings', { method: 'PATCH', body: { weekStart: 'sunday' } });
    try {
      const p = await json<WeekProgress>('/weeks/progress?at=2025-06-04T12:00:00');
      expect(p.weekStart).toBe('2025-06-01');
      expect(p.weekEnd).toBe('2025-06-07');
      expect(p.dayIndex).toBe(3);
      expect(p.previousDays[0].date).toBe('2025-05-25');
    } finally {
      await json('/settings', { method: 'PATCH', body: { weekStart: 'monday' } });
    }
  });

  it('rejects a bad `at`', async () => {
    const res = await api('/weeks/progress?at=yesterday');
    expect(res.status).toBe(400);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe('bad_request');
  });

  it('defaults to now and is embedded in /today and the widget snapshot', async () => {
    const now = await json<WeekProgress>('/weeks/progress');
    expect(WeekProgress.parse(now)).toEqual(now);
    const t = await json<{ date: string; weekProgress: WeekProgress | null }>('/today');
    expect(t.weekProgress).not.toBeNull();
    expect(t.weekProgress!.weekStart).toBe(now.weekStart);
    expect(t.weekProgress!.asOf.slice(0, 10)).toBe(t.date);
    const snap = MobileSnapshot.parse(await json('/mobile/snapshot'));
    expect(snap.weekProgress?.weekStart).toBe(now.weekStart);
    expect(snap.weekProgress?.days).toHaveLength(7);
  });
});
