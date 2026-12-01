/** Settings.weekStart = 'sunday': every "week" the API reports runs Sunday → Saturday. */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import type { LocalDate, WeekSummary } from '@cadence/core/domain';
import { addDays, isoWeekOf, isoWeekday, weekStart } from '@cadence/core/time';
import { ingestActivity } from '../worker/services/ingest';
import { getToday } from '../worker/services/context';
import { api, json } from './helpers';

const SUN = 7;
const SAT = 6;

async function act(date: LocalDate, movingSec: number, load: number) {
  const res = await ingestActivity(env, {
    source: 'demo',
    summary: { startedAt: `${date}T08:00:00.000Z`, utcOffsetMin: 0, localDate: date, sport: 'run', title: `run ${date}`, durationSec: movingSec, movingSec },
    user: { loadManual: load },
  });
  expect(res.outcome).toBe('created');
}

let today: LocalDate;
let sun: LocalDate; // Sunday that opens this (Sunday-start) week

beforeAll(async () => {
  today = await getToday(env);
  sun = weekStart(today, 'sunday');
  // Last week's Sunday and Saturday, and this week's Sunday.
  await act(addDays(sun, -7), 3600, 40);
  await act(addDays(sun, -1), 1800, 20);
  await act(sun, 1200, 15);
  await json('/settings', { method: 'PATCH', body: { weekStart: 'sunday' } });
});

describe('weekStart = sunday', () => {
  it('weekly summaries bucket Sunday → Saturday', async () => {
    const weeks = await json<WeekSummary[]>('/trends/weekly?weeks=3');
    expect(weeks).toHaveLength(3);
    for (const w of weeks) {
      expect(isoWeekday(w.startDate)).toBe(SUN);
      expect(isoWeekday(w.endDate)).toBe(SAT);
      expect(w.isoWeek).toBe(isoWeekOf(addDays(w.startDate, 1))); // ISO week of the Monday inside
    }
    const [, last, cur] = weeks;
    expect(cur.startDate).toBe(sun);
    expect(last.startDate).toBe(addDays(sun, -7));
    expect(last.doneSec).toBe(3600 + 1800);
    expect(last.doneLoad).toBe(60);
    expect(cur.doneSec).toBeGreaterThanOrEqual(1200);
    expect(cur.dailyLoad[0]).toBe(15); // the Sunday is the week's first day
  });

  it("today's week strip and thisWeek start on Sunday", async () => {
    const t = await json('/today');
    expect(t.weekStart).toBe('sunday');
    expect(t.weekStrip).toHaveLength(7);
    expect(t.weekStrip[0].date).toBe(sun);
    expect(t.weekStrip[6].date).toBe(addDays(sun, 6));
    expect(t.week.startDate).toBe(sun);
    expect(t.week.endDate).toBe(addDays(sun, 6));
  });

  it('calendar, week review and mobile snapshot follow the setting', async () => {
    const cal = await json(`/calendar?from=${today}&to=${today}`);
    expect(cal.from).toBe(sun);
    expect(cal.to).toBe(addDays(sun, 6));
    expect(cal.weeks.map((w: WeekSummary) => w.startDate)).toEqual([sun]);

    const isoWeek = isoWeekOf(today, 'sunday');
    const review = await json(`/weeks/${isoWeek}`);
    expect(review.summary.startDate).toBe(sun);
    expect(review.previous.startDate).toBe(addDays(sun, -7));
    expect(review.days[0].date).toBe(sun);

    const snap = await json('/mobile/snapshot');
    expect(snap.weekStart).toBe('sunday');
    expect(snap.week.isoWeek).toBe(isoWeek);
    expect(snap.week.days[0].date).toBe(sun);
  });

  it('phases must span Sunday → Saturday weeks', async () => {
    const mon = addDays(sun, 8);
    expect((await json('/phases', { method: 'POST', body: { type: 'base', startDate: addDays(sun, 7), endDate: addDays(sun, 13), label: 'Base' } })).id).toBeTruthy();
    const bad = await api('/phases', { method: 'POST', body: { type: 'base', startDate: mon, endDate: addDays(mon, 6), label: 'Base' } });
    expect(bad.status).toBe(400);
  });

  it('switching back to monday restores ISO weeks', async () => {
    await json('/settings', { method: 'PATCH', body: { weekStart: 'monday' } });
    const t = await json('/today');
    expect(t.weekStart).toBe('monday');
    expect(isoWeekday(t.weekStrip[0].date)).toBe(1);
    const weeks = await json<WeekSummary[]>('/trends/weekly?weeks=2');
    for (const w of weeks) expect(isoWeekday(w.startDate)).toBe(1);
  });
});
