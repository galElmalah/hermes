import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { GearSummary } from '@cadence/core/domain';
import { addDays } from '@cadence/core/time';
import { ingestActivity } from '../worker/services/ingest';
import { api, json } from './helpers';

/** Manual entry runs the real ingest pipeline; returns the new activity id. */
const manual = async (body: Record<string, unknown>): Promise<string> => (await json('/activities/manual', { method: 'POST', body: { title: 'Session', ...body } })).id;
const gearOf = async (activityId: string) => (await json<GearSummary[]>(`/activities/${activityId}/gear`)).map((g) => g.name).sort();
const byName = async (name: string) => (await json<GearSummary[]>('/gear')).find((g) => g.name === name)!;

describe('gear', () => {
  let today = '';
  const ids: Record<string, string> = {};

  it('creates, lists and validates gear', async () => {
    today = (await json('/thresholds/current')).date;
    expect(await json('/gear')).toEqual([]);

    const pegasus = GearSummary.parse(
      await json('/gear', {
        method: 'POST',
        body: { name: ' Pegasus 41 ', kind: 'shoes', brand: 'Nike', defaultSports: ['run', 'run'], startDistanceM: 50_000, retireAtM: 700_000, startDate: addDays(today, -60) },
      }),
    );
    expect(pegasus).toMatchObject({ id: expect.stringMatching(/^gear_/), name: 'Pegasus 41', brand: 'Nike', defaultSports: ['run'], retired: false, wear: 'ok' });
    expect(pegasus.totals).toEqual({ distanceM: 50_000, movingSec: 0, activityCount: 0 });
    ids.pegasus = pegasus.id;

    ids.bike = (await json('/gear', { method: 'POST', body: { name: 'Canyon Ultimate', kind: 'bike', defaultSports: ['bike'], startDistanceM: 4_200_000 } })).id;
    ids.pm = (await json('/gear', { method: 'POST', body: { name: 'Power pedals', kind: 'other', defaultSports: ['bike'] } })).id;
    ids.hrm = (await json('/gear', { method: 'POST', body: { name: 'HR strap', kind: 'other', defaultSports: ['bike', 'run'] } })).id;

    expect((await api('/gear', { method: 'POST', body: { name: '', kind: 'shoes' } })).status).toBe(400);
    expect((await api('/gear', { method: 'POST', body: { name: 'X', kind: 'skis' } })).status).toBe(400);
    expect((await api('/gear', { method: 'POST', body: { name: 'X', kind: 'shoes', retireAtM: -1 } })).status).toBe(400);
    expect((await api('/gear/gear_nope')).status).toBe(404);

    const list = await json<GearSummary[]>('/gear');
    expect(list.map((g) => g.name)).toEqual(['Pegasus 41', 'Canyon Ultimate', 'HR strap', 'Power pedals']);
  });

  it('assigns the default gear of the sport to newly ingested activities', async () => {
    const run = await manual({ localDate: addDays(today, -1), sport: 'run', durationSec: 3000, distanceM: 10_000 });
    ids.run = run;
    expect(await gearOf(run)).toEqual(['HR strap', 'Pegasus 41']);

    const ride = await manual({ localDate: addDays(today, -2), sport: 'bike', durationSec: 7200, distanceM: 60_000 });
    ids.ride = ride;
    expect(await gearOf(ride)).toEqual(['Canyon Ultimate', 'HR strap', 'Power pedals']);

    // before the shoes' start date: only the undated strap
    const oldRun = await manual({ localDate: addDays(today, -90), sport: 'run', durationSec: 1800, distanceM: 5000 });
    expect(await gearOf(oldRun)).toEqual(['HR strap']);

    // no defaults for swims
    const swim = await manual({ localDate: addDays(today, -1), sport: 'swim', durationSec: 1800, distanceM: 2000 });
    expect(await gearOf(swim)).toEqual([]);

    // re-ingest of an existing activity never touches its gear
    await api(`/activities/${ids.run}/gear/${ids.hrm}`, { method: 'DELETE' });
    const fitless = await ingestActivity(env, {
      source: 'upload',
      summary: { startedAt: `${addDays(today, -3)}T07:00:00Z`, utcOffsetMin: 0, localDate: addDays(today, -3), sport: 'run', title: 'Upload', durationSec: 2400, movingSec: 2400, distanceM: 8000 },
    });
    expect(fitless.outcome).toBe('created');
    expect(await gearOf(fitless.activityId)).toEqual(['HR strap', 'Pegasus 41']);
    await api(`/activities/${fitless.activityId}/gear/${ids.hrm}`, { method: 'DELETE' });
    const again = await ingestActivity(env, {
      source: 'upload',
      force: true,
      summary: { startedAt: `${addDays(today, -3)}T07:00:00Z`, utcOffsetMin: 0, localDate: addDays(today, -3), sport: 'run', title: 'Upload', durationSec: 2400, movingSec: 2400, distanceM: 8000 },
    });
    expect(again).toMatchObject({ outcome: 'updated', activityId: fitless.activityId });
    expect(await gearOf(fitless.activityId)).toEqual(['Pegasus 41']);
    ids.upload = fitless.activityId;
  });

  it('sums distance, moving time, count and last use (deleted activities drop out)', async () => {
    const p = await json<GearSummary>(`/gear/${ids.pegasus}`);
    expect(p.totals).toEqual({ distanceM: 50_000 + 10_000 + 8000, movingSec: 3000 + 2400, activityCount: 2, lastUsed: addDays(today, -1) });
    const bike = await byName('Canyon Ultimate');
    expect(bike.totals).toMatchObject({ distanceM: 4_260_000, movingSec: 7200, activityCount: 1 });

    await json(`/activities/${ids.upload}`, { method: 'DELETE' });
    expect((await json<GearSummary>(`/gear/${ids.pegasus}`)).totals).toMatchObject({ distanceM: 60_000, activityCount: 1 });
  });

  it('assigns and unassigns gear on an activity', async () => {
    const afterAdd = await json<GearSummary[]>(`/activities/${ids.ride}/gear/${ids.pegasus}`, { method: 'POST' });
    expect(afterAdd.map((g) => g.name)).toContain('Pegasus 41');
    // idempotent
    await json(`/activities/${ids.ride}/gear/${ids.pegasus}`, { method: 'POST' });
    expect((await json<GearSummary>(`/gear/${ids.pegasus}`)).totals.activityCount).toBe(2);
    const afterRemove = await json<GearSummary[]>(`/activities/${ids.ride}/gear/${ids.pegasus}`, { method: 'DELETE' });
    expect(afterRemove.map((g) => g.name)).not.toContain('Pegasus 41');
    expect((await api(`/activities/act_nope/gear/${ids.pegasus}`, { method: 'POST' })).status).toBe(404);
    expect((await api(`/activities/${ids.ride}/gear/gear_nope`, { method: 'POST' })).status).toBe(404);
  });

  it('keeps one default per sport for shoes and bikes, but lets other kit stack', async () => {
    const endorphin = await json<GearSummary>('/gear', { method: 'POST', body: { name: 'Endorphin Speed', kind: 'shoes', defaultSports: ['run'], startDate: addDays(today, -10) } });
    ids.endorphin = endorphin.id;
    expect((await json<GearSummary>(`/gear/${ids.pegasus}`)).defaultSports).toEqual([]);
    const run = await manual({ localDate: today, sport: 'run', durationSec: 1800, distanceM: 6000 });
    expect(await gearOf(run)).toEqual(['Endorphin Speed', 'HR strap']);

    // PATCH moves it back
    await json(`/gear/${ids.pegasus}`, { method: 'PATCH', body: { defaultSports: ['run', 'walk'] } });
    expect((await json<GearSummary>(`/gear/${ids.endorphin}`)).defaultSports).toEqual([]);
    // two "other" items keep the same sport
    expect((await byName('Power pedals')).defaultSports).toEqual(['bike']);
    expect((await byName('HR strap')).defaultSports).toEqual(['bike', 'run']);
  });

  it('patches fields, clears with null, warns when due and retires', async () => {
    const p = await json<GearSummary>(`/gear/${ids.pegasus}`, { method: 'PATCH', body: { model: 'Pegasus', brand: null, notes: 'Wide toe box', retireAtM: 62_000 } });
    expect(p).toMatchObject({ model: 'Pegasus', notes: 'Wide toe box', retireAtM: 62_000, wear: 'soon' });
    expect(p.brand).toBeUndefined();
    expect((await json<GearSummary>(`/gear/${ids.pegasus}`, { method: 'PATCH', body: { retireAtM: 60_000 } })).wear).toBe('due');
    expect((await api(`/gear/${ids.pegasus}`, { method: 'PATCH', body: { name: '  ' } })).status).toBe(400);

    const retired = await json<GearSummary>(`/gear/${ids.pegasus}`, { method: 'PATCH', body: { retired: true } });
    expect(retired).toMatchObject({ retired: true, retiredOn: today, wear: 'ok', defaultSports: ['run', 'walk'] });
    // retired pairs no longer get new activities from their retirement day on…
    const run = await manual({ localDate: today, sport: 'run', durationSec: 1800, distanceM: 5000 });
    expect(await gearOf(run)).toEqual(['HR strap']);
    // …but still cover their own window when older history arrives
    const older = await manual({ localDate: addDays(today, -5), sport: 'run', durationSec: 1800, distanceM: 5000 });
    expect(await gearOf(older)).toEqual(['HR strap', 'Pegasus 41']);
    // retired items sort last
    expect((await json<GearSummary[]>('/gear')).at(-1)!.name).toBe('Pegasus 41');

    // back in use: does not take "run" from a pair that has it by then
    await json(`/gear/${ids.endorphin}`, { method: 'PATCH', body: { defaultSports: ['run'] } });
    const back = await json<GearSummary>(`/gear/${ids.pegasus}`, { method: 'PATCH', body: { retired: false } });
    expect(back).toMatchObject({ retired: false, defaultSports: ['walk'] });
    expect(back.retiredOn).toBeUndefined();
  });

  it('backfills past activities of its default sports inside its window', async () => {
    const shoes = await json<GearSummary>('/gear', { method: 'POST', body: { name: 'Trail shoes', kind: 'shoes', startDate: addDays(today, -120) } });
    expect((await api(`/gear/${shoes.id}/backfill`, { method: 'POST' })).status).toBe(400);
    await json(`/gear/${shoes.id}`, { method: 'PATCH', body: { defaultSports: ['hike'] } });
    const hikes = await Promise.all([-100, -50, -200].map((d) => manual({ localDate: addDays(today, d), sport: 'hike', durationSec: 7200, distanceM: 12_000 })));
    // ingest already linked the two inside the window
    const first = await json(`/gear/${shoes.id}/backfill`, { method: 'POST' });
    expect(first.linked).toBe(0);
    for (const h of hikes) await api(`/activities/${h}/gear/${shoes.id}`, { method: 'DELETE' });
    const res = await json(`/gear/${shoes.id}/backfill`, { method: 'POST', body: { from: addDays(today, -60) } });
    expect(res.linked).toBe(1);
    expect(res.gear.totals.activityCount).toBe(1);
    expect((await json(`/gear/${shoes.id}/backfill`, { method: 'POST' })).linked).toBe(1);
    expect(await gearOf(hikes[2])).toEqual([]);
  });

  it('deletes with links and restores them (undo)', async () => {
    const before = await json<GearSummary>(`/gear/${ids.bike}`);
    const del = await json(`/gear/${ids.bike}`, { method: 'DELETE' });
    expect(del.gear.id).toBe(ids.bike);
    expect(del.activityIds).toEqual([ids.ride]);
    expect((await api(`/gear/${ids.bike}`)).status).toBe(404);
    expect(await gearOf(ids.ride)).toEqual(['HR strap', 'Power pedals']);

    const restored = await json<GearSummary>('/gear/restore', { method: 'POST', body: { ...del, gear: { ...del.gear, totals: before.totals, wear: 'ok' } } });
    expect(restored).toEqual(before);
    expect(await gearOf(ids.ride)).toEqual(['Canyon Ultimate', 'HR strap', 'Power pedals']);
  });

  it('is part of the JSON backup', async () => {
    const backup = await json('/export/json');
    expect(backup.tables.gear.length).toBeGreaterThanOrEqual(5);
    expect(backup.tables.activity_gear.length).toBeGreaterThan(3);
  });
});
