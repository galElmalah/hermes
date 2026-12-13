/** Events (races / goals) as a full entity: every field, PATCH null-clears, the detail endpoint. */
import { describe, expect, it } from 'vitest';
import type { Event, EventDetail } from '@cadence/core/domain';
import { api, json } from './helpers';

describe('events', () => {
  it('stores every field and clears optional ones with null', async () => {
    const created = await json<Event>('/events', {
      method: 'POST',
      body: {
        date: '2031-05-04', name: 'Test half', sport: 'run', distanceM: 21097.5, goal: 'sub 1:30', goalTimeSec: 5400, startTime: '09:15',
        location: 'Somewhere', url: 'https://example.com', description: '## Course\nTwo laps', note: 'Pacing plan', status: 'planned',
      },
    });
    expect(created).toMatchObject({ priority: 'B', goalTimeSec: 5400, startTime: '09:15', description: '## Course\nTwo laps', url: 'https://example.com', status: 'planned' });
    const got = await json<Event>(`/events/${created.id}`);
    expect(got).toEqual(created);

    const patched = await json<Event>(`/events/${created.id}`, { method: 'PATCH', body: { goalTimeSec: null, url: null, status: 'dns', resultTimeSec: 5300 } });
    expect(patched.goalTimeSec).toBeUndefined();
    expect(patched.url).toBeUndefined();
    expect(patched).toMatchObject({ status: 'dns', resultTimeSec: 5300, goal: 'sub 1:30' });

    expect((await api(`/events/${created.id}`, { method: 'PATCH', body: { startTime: '9am' } })).status).toBe(400);
    expect((await api(`/events/${created.id}`, { method: 'PATCH', body: { status: 'won' } })).status).toBe(400);
    // the url is opened as a link by the apps: script-capable schemes are refused
    expect((await api(`/events/${created.id}`, { method: 'PATCH', body: { url: 'javascript:alert(1)' } })).status).toBe(400);
    expect((await api('/events', { method: 'POST', body: { date: '2031-05-05', name: 'Bad link', url: ' JavaScript:void(0)' } })).status).toBe(400);
    expect((await json<Event>(`/events/${created.id}`, { method: 'PATCH', body: { url: 'www.example.com/race' } })).url).toBe('www.example.com/race');
  });

  it('old rows without the new columns still read (status absent = planned)', async () => {
    const e = await json<Event>('/events', { method: 'POST', body: { date: '2031-06-01', name: 'Minimal', priority: 'C' } });
    expect(Object.keys(e).sort()).toEqual(['date', 'id', 'name', 'priority']);
  });

  it('serves the detail: countdown, phase, goal pace, result vs goal', async () => {
    const today = (await json<{ date: string }>('/today')).date;
    const d0 = new Date(`${today}T00:00:00Z`);
    const dow = (d0.getUTCDay() + 6) % 7; // Monday = 0
    const monday = new Date(d0.getTime() - dow * 86_400_000);
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const start = iso(monday);
    const end = iso(new Date(monday.getTime() + (3 * 7 - 1) * 86_400_000));
    const raceDay = iso(new Date(monday.getTime() + 15 * 86_400_000)); // week 3 of the phase
    await json('/phases', { method: 'POST', body: { type: 'build', label: 'Build 1', startDate: start, endDate: end } });
    const ev = await json<Event>('/events', { method: 'POST', body: { date: raceDay, name: 'Detail 10K', priority: 'A', sport: 'run', distanceM: 10000, goalTimeSec: 2400 } });

    const d = await json<EventDetail>(`/events/${ev.id}/detail`);
    expect(d.event.id).toBe(ev.id);
    expect(d.today).toBe(today);
    expect(d.daysUntil).toBeGreaterThan(0);
    expect(d.phase?.label).toBe('Build 1');
    expect(d.phaseWeek).toEqual({ index: 3, count: 3 });
    expect(d.goalSpeedMps).toBeCloseTo(10000 / 2400, 5);
    expect(d.fitnessNow?.date).toBe(today);
    expect(d.eventDay).toMatchObject({ date: raceDay, projected: true });
    expect(d.result).toBeNull();
    expect(d.candidates).toEqual([]);

    // past event with an official time: delta to the goal
    const past = await json<Event>('/events', { method: 'POST', body: { date: '2020-01-05', name: 'Old race', priority: 'B', distanceM: 5000, goalTimeSec: 1200, resultTimeSec: 1185 } });
    const pd = await json<EventDetail>(`/events/${past.id}/detail`);
    expect(pd.daysUntil).toBeLessThan(0);
    expect(pd.resultTimeSec).toBe(1185);
    expect(pd.goalDeltaSec).toBe(-15);
    expect(pd.phase).toBeNull();

    expect((await api('/events/evt_missing/detail')).status).toBe(404);
  });
});
