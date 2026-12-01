import { describe, expect, it } from 'vitest';
import type { Activity } from '../src/domain';
import { buildWeekSummaries } from '../src/metrics';
import { addWeeks, eachWeek, isoWeekOf, isoWeekStart, weekdayIndex, weekEnd, weekStart } from '../src/time';

describe('week helpers', () => {
  it('defaults to ISO (Monday) weeks', () => {
    // 2026-12-01 is a Tuesday.
    expect(weekStart('2026-12-01')).toBe('2026-11-30');
    expect(weekEnd('2026-12-01')).toBe('2026-12-06');
    expect(weekStart('2026-12-06')).toBe('2026-11-30'); // Sunday closes the ISO week
    expect(isoWeekOf('2026-12-06')).toBe('2026-W49');
    expect(isoWeekStart('2026-W49')).toBe('2026-11-30');
    expect(weekdayIndex('2026-11-30')).toBe(1);
    expect(weekdayIndex('2026-12-06')).toBe(7);
  });

  it('supports Sunday-start weeks identified by the ISO week of their Monday', () => {
    expect(weekStart('2026-12-01', 'sunday')).toBe('2026-11-29');
    expect(weekEnd('2026-12-01', 'sunday')).toBe('2026-12-05');
    expect(weekStart('2026-12-06', 'sunday')).toBe('2026-12-06'); // Sunday opens the week
    expect(weekStart('2026-12-05', 'sunday')).toBe('2026-11-29'); // Saturday closes it
    expect(weekdayIndex('2026-12-06', 'sunday')).toBe(1);
    expect(weekdayIndex('2026-12-05', 'sunday')).toBe(7);
    expect(isoWeekOf('2026-12-06', 'sunday')).toBe('2026-W50');
    expect(isoWeekOf('2026-12-05', 'sunday')).toBe('2026-W49');
    expect(isoWeekStart('2026-W49', 'sunday')).toBe('2026-11-29');
    for (const d of ['2026-11-29', '2026-12-01', '2026-12-05']) {
      expect(isoWeekStart(isoWeekOf(d, 'sunday'), 'sunday')).toBe('2026-11-29');
    }
  });

  it('handles year boundaries for both week starts', () => {
    // 2026-12-27 (Sun) … 2027-01-02 (Sat); ISO 2026-W53 runs Mon 2026-12-28 … Sun 2027-01-03.
    expect(isoWeekOf('2027-01-03')).toBe('2026-W53');
    expect(isoWeekOf('2027-01-03', 'sunday')).toBe('2027-W01');
    expect(isoWeekOf('2026-12-27', 'sunday')).toBe('2026-W53');
    expect(isoWeekOf('2027-01-02', 'sunday')).toBe('2026-W53');
    expect(isoWeekStart('2026-W53', 'sunday')).toBe('2026-12-27');
    expect(isoWeekStart('2027-W01', 'sunday')).toBe('2027-01-03');
    expect(weekStart('2027-01-01', 'sunday')).toBe('2026-12-27');
    expect(weekStart('2027-01-01')).toBe('2026-12-28');
    // ISO week 1 starting in the previous calendar year.
    expect(isoWeekOf('2024-12-30')).toBe('2025-W01');
    expect(isoWeekOf('2024-12-29', 'sunday')).toBe('2025-W01');
    expect(isoWeekStart('2025-W01', 'sunday')).toBe('2024-12-29');
    expect(addWeeks('2026-W53', 1)).toBe('2027-W01');
  });

  it('is DST-proof (pure calendar arithmetic)', () => {
    // US DST starts Sun 2026-03-08, EU DST ends Sun 2026-10-25.
    expect(weekStart('2026-03-08', 'sunday')).toBe('2026-03-08');
    expect(weekStart('2026-03-14', 'sunday')).toBe('2026-03-08');
    expect(weekStart('2026-03-08')).toBe('2026-03-02');
    expect(weekEnd('2026-10-25', 'sunday')).toBe('2026-10-31');
    expect(weekStart('2026-10-25')).toBe('2026-10-19');
    expect(eachWeek('2026-03-01', '2026-03-21', 'sunday').map((w) => isoWeekStart(w, 'sunday'))).toEqual([
      '2026-03-01',
      '2026-03-08',
      '2026-03-15',
    ]);
  });

  it('eachWeek covers every week touching the range', () => {
    expect(eachWeek('2026-11-29', '2026-12-06')).toEqual(['2026-W48', '2026-W49']);
    expect(eachWeek('2026-11-29', '2026-12-06', 'sunday')).toEqual(['2026-W49', '2026-W50']);
  });
});

describe('buildWeekSummaries with weekStart', () => {
  const act = (id: string, localDate: string, movingSec: number): Activity =>
    ({
      id,
      localDate,
      sport: 'run',
      source: 'manual',
      startedAt: `${localDate}T07:00:00Z`,
      utcOffsetMin: 0,
      title: id,
      durationSec: movingSec,
      movingSec,
      load: 10,
      loadSource: 'duration',
    }) as unknown as Activity;

  it('buckets Sunday activities into the following week for Sunday starts', () => {
    const activities = [act('sun', '2026-11-29', 3600), act('sat', '2026-12-05', 1800), act('sun2', '2026-12-06', 600)];
    const base = { workouts: [], activities, fitness: [], from: '2026-11-29', to: '2026-12-05', today: '2026-12-10' };
    const iso = buildWeekSummaries(base);
    expect(iso.map((w) => w.startDate)).toEqual(['2026-11-23', '2026-11-30']);
    expect(iso[1].doneSec).toBe(1800 + 600);

    const sun = buildWeekSummaries({ ...base, weekStart: 'sunday' });
    expect(sun.map((w) => [w.isoWeek, w.startDate, w.endDate])).toEqual([['2026-W49', '2026-11-29', '2026-12-05']]);
    expect(sun[0].doneSec).toBe(3600 + 1800);
    expect(sun[0].dailyLoad).toEqual([10, 0, 0, 0, 0, 0, 10]);
  });
});
