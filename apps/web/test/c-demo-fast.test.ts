import { describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { json } from './helpers';

vi.setConfig({ testTimeout: 300_000 });

describe('demo seed, fast mode', () => {
  it('imports older activities from summaries only (no FIT/streams), recent ones in full', async () => {
    let p = await json('/demo/seed', { method: 'POST', body: { months: 3, seed: 9, fast: true, today: '2026-11-21', now: '2026-11-21T19:00:00Z' } });
    expect(p.fast).toBe(true);
    for (let i = 0; !p.finished && i < 40; i++) p = await json('/demo/seed/step', { method: 'POST', body: { maxActivities: 40 } });
    expect(p.finished).toBe(true);
    const counts = await env.DB.prepare(
      `SELECT count(*) AS total, sum(has_streams) AS streams, sum(CASE WHEN local_date < '2026-09-26' THEN has_streams ELSE 0 END) AS oldStreams FROM activities`,
    ).first<{ total: number; streams: number; oldStreams: number }>();
    expect(counts!.total).toBe(p.total);
    expect(counts!.oldStreams).toBe(0);
    expect(counts!.streams).toBeGreaterThan(0);
    expect(counts!.streams).toBeLessThan(counts!.total);
  });

  it('seeds ~3 weeks of food diary from the offline catalog', async () => {
    const today = '2026-11-21';
    const trend = await json(`/nutrition/trend?from=2026-11-01&to=${today}`);
    expect(trend.adherence.loggedDays).toBe(21);
    expect(trend.adherence.countedDays).toBeGreaterThanOrEqual(18); // half-logged day marked incomplete, today in progress
    expect(trend.days.find((d: any) => d.date === '2026-11-12')).toMatchObject({ complete: false, counted: false });
    expect(trend.days.find((d: any) => d.date === '2026-11-17').complete).toBeNull();
    expect(trend.average.kcal).toBeGreaterThan(1600);
    expect(trend.average.kcal).toBeLessThan(3600);
    expect(trend.average.waterMl).toBeGreaterThan(1200);
    expect(trend.targets.maintenance.method).toBe('mifflin_st_jeor');
    expect(trend.days.some((d: any) => d.exerciseKcal > 0)).toBe(true);

    const targets = await json('/nutrition/targets');
    expect(targets.history.map((h: any) => h.effectiveFrom)).toEqual(['2026-11-01', '2026-11-14']);
    expect(targets.resolved.kcal).toBeGreaterThan(1500);

    const day = await json(`/nutrition/day/${today}`);
    expect(day.entryCount).toBeGreaterThan(2);
    expect(day.unreviewedCount).toBeGreaterThan(0);
    expect(day.water.totalMl).toBeGreaterThan(0);
    const agent = day.meals.flatMap((m: any) => m.entries).filter((e: any) => e.source === 'agent');
    expect(agent.every((e: any) => e.reviewedAt === null && e.sourceName)).toBe(true);
    const old = await json('/nutrition/day/2026-11-05');
    expect(old.unreviewedCount).toBe(0);
    expect(old.complete).toBe(true);

    const meals = await json('/nutrition/meals');
    expect(meals.meals.map((m: any) => m.name)).toEqual(['Recovery shake', 'Usual oats']);
    expect((await json('/nutrition/foods')).foods.map((f: any) => f.name)).toEqual(['Homemade lentil soup']);
    const recent = await json('/nutrition/foods/recent');
    expect(recent.frequent.length).toBeGreaterThan(5);
    expect((await json('/today')).nutrition).toMatchObject({ date: today });
  });
});
