/**
 * MCP parity with the apps (docs/MCP.md → Tools): every tool in worker/mcp/tools-parity.ts, plus a
 * guard that enumerates every REST route and fails when one has neither an MCP tool nor a documented
 * exclusion — so a new app feature cannot ship without the agent being able to use it.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { addDays } from '@cadence/core/time';
import { encodeFit, generateActivityDetail, generateAthlete } from '@cadence/garmin/synth';
import { TOOLS } from '../worker/mcp/tools';
import { PARITY_TOOLS } from '../worker/mcp/tools-parity';
import { ingestActivity } from '../worker/services/ingest';
import { getToday } from '../worker/services/context';
import { BASE, TEST_PASSPHRASE, anon } from './helpers';

vi.setConfig({ testTimeout: 60_000 });

declare global {
  interface ImportMeta {
    glob<T = unknown>(pattern: string, opts: { eager: true }): Record<string, T>;
  }
}

// ───────────────────────────── route ↔ tool guard ─────────────────────────────

/** Every REST route an agent can use, and the MCP tool(s) that cover it. */
const COVERED: Record<string, string[]> = {
  // nutrition (docs/NUTRITION.md §6; tools in worker/mcp/nutrition.ts)
  'GET /nutrition/day/:date': ['get_nutrition_day'],
  'GET /nutrition/diary': ['get_nutrition_day', 'get_nutrition_trend'],
  'PUT /nutrition/day/:date/complete': ['set_nutrition_day_complete'],
  'POST /nutrition/entries': ['log_food'],
  'PATCH /nutrition/entries/:id': ['update_food_entry'],
  'DELETE /nutrition/entries/:id': ['delete_food_entries'],
  'POST /nutrition/entries/delete': ['delete_food_entries'],
  'POST /nutrition/entries/restore': ['restore_food_entries'],
  'POST /nutrition/entries/move': ['move_food_entries'],
  'POST /nutrition/entries/copy': ['copy_food_entries'],
  'POST /nutrition/entries/review': ['review_food_entries'],
  'GET /nutrition/foods/search': ['search_foods'],
  'GET /nutrition/foods/recent': ['get_recent_foods'],
  'GET /nutrition/foods/barcode/:code': ['lookup_barcode'],
  'GET /nutrition/foods': ['list_custom_foods'],
  'POST /nutrition/foods': ['create_custom_food'],
  'GET /nutrition/foods/:id': ['get_food'],
  'PATCH /nutrition/foods/:id': ['update_custom_food'],
  'DELETE /nutrition/foods/:id': ['delete_custom_food'],
  'GET /nutrition/meals': ['list_meals'],
  'POST /nutrition/meals': ['create_meal'],
  'POST /nutrition/meals/from-entries': ['create_meal'],
  'GET /nutrition/meals/:id': ['list_meals'],
  'PATCH /nutrition/meals/:id': ['update_meal'],
  'DELETE /nutrition/meals/:id': ['delete_meal'],
  'POST /nutrition/meals/:id/log': ['log_meal'],
  'GET /nutrition/targets': ['get_nutrition_targets'],
  'PUT /nutrition/targets': ['set_nutrition_targets'],
  'PATCH /nutrition/targets': ['set_nutrition_targets'],
  'DELETE /nutrition/targets': ['clear_nutrition_targets'],
  'GET /nutrition/water/:date': ['get_nutrition_day', 'log_water'],
  'POST /nutrition/water': ['log_water'],
  'PUT /nutrition/water/:date': ['log_water'],
  'DELETE /nutrition/water/:id': ['delete_water_log'],
  'GET /nutrition/trend': ['get_nutrition_trend'],
  'GET /nutrition/snapshot': ['get_athlete_context'],
  // calendar + planned workouts
  'GET /calendar': ['get_calendar'],
  'GET /workouts': ['get_calendar'],
  'POST /workouts': ['create_workout'],
  'POST /workouts/quick': ['create_workout'],
  'POST /workouts/estimate': ['preview_workout'],
  'POST /workouts/parse': ['preview_workout', 'create_workout'],
  'POST /workouts/format': ['preview_workout'],
  'GET /workouts/:id': ['get_workout'],
  'PATCH /workouts/:id': ['update_workout', 'move_workout'],
  'DELETE /workouts/:id': ['delete_workout'],
  'POST /workouts/:id/duplicate': ['duplicate_workout'],
  'POST /workouts/:id/repeat': ['repeat_workout'],
  'POST /workouts/:id/skip': ['skip_workout'],
  'DELETE /workouts/:id/skip': ['skip_workout'],
  'POST /workouts/:id/pair': ['pair_workout'],
  'DELETE /workouts/:id/pair': ['pair_workout'],
  'POST /calendar/copy-week': ['copy_week'],
  'POST /calendar/shift': ['shift_plan'],
  'POST /calendar/delete': ['delete_workouts'],
  // library
  'GET /templates': ['list_templates'],
  'POST /templates': ['create_template'],
  'POST /templates/seed-starter': ['install_starter_templates'],
  'POST /templates/from-workout/:id': ['save_workout_as_template'],
  'GET /templates/:id': ['get_template'],
  'PATCH /templates/:id': ['update_template'],
  'DELETE /templates/:id': ['delete_template'],
  'POST /templates/:id/schedule': ['schedule_template', 'create_workout'],
  // activities + gear
  'GET /activities': ['list_activities'],
  'POST /activities/manual': ['log_activity'],
  'GET /activities/:id': ['get_activity'],
  'GET /activities/:id/streams': ['get_activity'],
  'GET /activities/:id/selection': ['get_activity_segment'],
  'PATCH /activities/:id': ['update_activity'],
  'DELETE /activities/:id': ['delete_activity'],
  'POST /activities/:id/restore': ['delete_activity'],
  'GET /gear': ['list_gear'],
  'POST /gear': ['create_gear'],
  'GET /gear/:id': ['list_gear'],
  'PATCH /gear/:id': ['update_gear'],
  'DELETE /gear/:id': ['delete_gear'],
  'POST /gear/:id/backfill': ['backfill_gear'],
  'GET /activities/:id/gear': ['list_gear'],
  'POST /activities/:id/gear/:gearId': ['set_activity_gear'],
  'DELETE /activities/:id/gear/:gearId': ['set_activity_gear'],
  // calendar furniture (events and phases belong to the calendar tools)
  'GET /events': ['list_events'],
  'POST /events': ['create_event'],
  'GET /events/:id': ['get_event'],
  'GET /events/:id/detail': ['get_event'],
  'PATCH /events/:id': ['update_event'],
  'DELETE /events/:id': ['delete_event'],
  'GET /phases': ['get_calendar'],
  'POST /phases': ['create_phase'],
  'GET /phases/:id': ['get_calendar'],
  'PATCH /phases/:id': ['update_phase'],
  'DELETE /phases/:id': ['delete_phase'],
  'GET /markers': ['list_day_markers'],
  'POST /markers': ['set_day_marker'],
  'GET /markers/:id': ['list_day_markers'],
  'PATCH /markers/:id': ['set_day_marker'],
  'DELETE /markers/:id': ['delete_day_marker'],
  'GET /day-notes': ['get_calendar', 'search_journal'],
  'GET /day-notes/:date': ['get_calendar', 'get_today'],
  'PUT /day-notes/:date': ['set_day_note'],
  'DELETE /day-notes/:date': ['set_day_note'],
  'GET /week-notes/:isoWeek': ['get_calendar', 'get_week_review'],
  'PUT /week-notes/:isoWeek': ['set_week_note'],
  'GET /wellness/:date': ['get_wellness'],
  'PUT /wellness/:date': ['set_wellness'],
  // today, trends, weeks, journal
  'GET /today': ['get_today'],
  'GET /trends/fitness': ['get_fitness_trend'],
  'GET /trends/weekly': ['get_weekly_summary'],
  'GET /trends/peaks': ['get_bests'],
  'GET /trends/intensity': ['get_intensity_distribution'],
  'GET /trends/wellness': ['get_wellness'],
  'GET /trends/consistency': ['get_consistency'],
  'GET /trends/thresholds': ['get_threshold_suggestions', 'get_thresholds'],
  'GET /trends/compare': ['compare_periods'],
  'GET /trends/sport/:sport': ['get_sport_trend'],
  'GET /weeks/progress': ['get_week_progress'],
  'GET /weeks/:isoWeek': ['get_week_review'],
  'GET /journal': ['search_journal'],
  // settings, thresholds, weight
  'GET /settings': ['get_athlete_context'],
  'PATCH /settings': ['update_profile', 'set_athlete_goals'],
  'GET /thresholds': ['get_thresholds'],
  'GET /thresholds/current': ['get_thresholds'],
  'POST /thresholds': ['set_threshold'],
  'DELETE /thresholds/:id': ['delete_threshold'],
  'GET /zones': ['get_thresholds', 'get_athlete_context'],
  'GET /weight': ['get_weight'],
  'PUT /weight/goal': ['set_weight_goal'],
  'DELETE /weight/goal': ['set_weight_goal'],
  'PUT /weight/:date': ['log_weight'],
  // garmin
  'GET /garmin/status': ['get_athlete_context'],
  'POST /garmin/sync': ['sync_now'],
  'POST /garmin/push-upcoming': ['sync_now'],
  'POST /garmin/push/:workoutId': ['push_workout_to_watch'],
  'DELETE /garmin/push/:workoutId': ['remove_workout_from_watch'],
  'GET /sync/log': ['get_sync_log'],
};

/** Routes deliberately without a tool, each with the reason. Adding to this list needs a real reason. */
const EXCLUDED: Record<string, string> = {
  // auth / device plumbing: an agent already holds a token; passphrases never go through MCP
  'GET /auth/status': 'auth plumbing (web login state)',
  'POST /auth/setup': 'auth plumbing (first-run passphrase)',
  'POST /auth/login': 'auth plumbing (passphrase login)',
  'POST /auth/logout': 'auth plumbing (web session)',
  'POST /auth/change': 'auth plumbing (passphrase change)',
  'POST /auth/devices': 'device registration needs the passphrase (agents connect via OAuth / Settings → Agents)',
  'GET /auth/devices': 'device/agent token management stays with the owner (Settings → Agents)',
  'DELETE /auth/devices/current': 'device sign-out plumbing',
  'DELETE /auth/devices/:id': 'token revocation stays with the owner (Settings → Agents)',
  // Garmin credentials and long-running imports
  'POST /garmin/connect': 'Garmin credentials (owner only)',
  'DELETE /garmin/connect': 'Garmin credentials (owner only)',
  'POST /garmin/backfill': 'multi-month history import driven by the Settings UI (rate-limited, stepwise)',
  'POST /garmin/backfill/step': 'history import plumbing (UI-driven steps)',
  'GET /garmin/backfill': 'history import progress for the Settings UI',
  'DELETE /garmin/backfill': 'history import plumbing (cancel)',
  // files and bulk data: binary or whole-database payloads, not useful as tool I/O
  'POST /activities/upload': 'binary FIT upload (no file transport in MCP tools)',
  'GET /activities/:id/export.csv': 'file download (per-second data is available through get_activity streams)',
  'GET /activities/:id/export.gpx': 'file download (GPS track)',
  'GET /activities/:id/original': 'file download (original FIT)',
  'GET /export/json': 'whole-database export file',
  'POST /import/json': 'whole-database import (destructive, owner only)',
  'GET /export/workouts.csv': 'file download',
  // undo buffers: they take back the full objects a client kept from the delete it just did
  'POST /calendar/restore': 'undo of a bulk delete: takes the full workout snapshots from the client undo buffer',
  'POST /templates/restore': 'undo of a template delete: takes the full template snapshots from the client undo buffer',
  'POST /gear/restore': 'undo of a gear delete: takes the full gear + link snapshot from the client undo buffer',
  // client-specific aggregates
  'GET /mobile/snapshot': 'iPhone offline/widget bundle; the same data is in get_today + get_calendar',
  'GET /search': 'command-palette search (jump targets, top 8 per type); agents use search_journal, list_activities q, list_templates q and list_events',
  // demo mode only
  'POST /demo/seed': 'demo mode plumbing',
  'POST /demo/seed/step': 'demo mode plumbing',
  'GET /demo/status': 'demo mode plumbing',
  'POST /demo/reset': 'demo mode plumbing',
  'POST /demo/advance': 'demo mode plumbing',
};


interface HonoLike {
  routes: { method: string; path: string }[];
  fetch: unknown;
}
const isHono = (v: unknown): v is HonoLike => !!v && typeof v === 'object' && Array.isArray((v as HonoLike).routes) && typeof (v as HonoLike).fetch === 'function';

function apiRoutes(): string[] {
  const mods = import.meta.glob<Record<string, unknown>>('../worker/routes/*.ts', { eager: true });
  const out = new Set<string>();
  for (const mod of Object.values(mods)) {
    for (const v of Object.values(mod)) {
      if (!isHono(v)) continue;
      for (const r of v.routes) if (r.method !== 'ALL') out.add(`${r.method} ${r.path}`);
    }
  }
  return [...out].sort();
}

describe('MCP covers the REST API', () => {
  const routes = apiRoutes();
  const toolNames = new Set(TOOLS.map((t) => t.name));

  it('finds the routes', () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(routes).toContain('PATCH /activities/:id');
  });

  it('every route has an MCP tool or a documented exclusion', () => {
    const missing = routes.filter((r) => !COVERED[r] && !EXCLUDED[r]);
    expect(missing, `Routes without an MCP tool: add a tool (worker/mcp) and map it in COVERED, or add an EXCLUDED entry with the reason:\n${missing.join('\n')}`).toEqual([]);
  });

  it('maps only to tools that exist, with no stale or double entries', () => {
    for (const [route, tools] of Object.entries(COVERED)) for (const t of tools) expect(toolNames.has(t), `${route} → ${t}`).toBe(true);
    const known = new Set(routes);
    const stale = [...Object.keys(COVERED), ...Object.keys(EXCLUDED)].filter((r) => !known.has(r));
    expect(stale, 'entries for routes that no longer exist').toEqual([]);
    expect(Object.keys(COVERED).filter((r) => r in EXCLUDED)).toEqual([]);
    for (const reason of Object.values(EXCLUDED)) expect(reason.length).toBeGreaterThan(10);
  });

  it('registers every parity tool exactly once', () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of PARITY_TOOLS) expect(names.filter((n) => n === t.name).length, t.name).toBe(1);
  });
});

// ───────────────────────────── tool calls ─────────────────────────────

let token = '';
let nextId = 1;
let today = '';
let runIds: string[] = [];

async function rpc(method: string, params: Record<string, unknown> = {}) {
  const res = await exports.default.fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    return JSON.parse(text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean).at(-1)!);
  }
  return JSON.parse(text);
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const m = await rpc('tools/call', { name, arguments: args });
  expect(m.error, JSON.stringify(m.error)).toBeUndefined();
  const r = m.result as { content: { text: string }[]; isError?: boolean };
  return { isError: !!r.isError, text: r.content[0]?.text ?? '', json: () => JSON.parse(r.content[0].text) };
}

async function ok(name: string, args: Record<string, unknown> = {}) {
  const r = await call(name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return r.json();
}

async function fails(name: string, args: Record<string, unknown>, match?: RegExp) {
  const r = await call(name, args);
  expect(r.isError, `${name} should fail`).toBe(true);
  if (match) expect(r.text).toMatch(match);
  return r.text;
}

beforeAll(async () => {
  await anon('/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: TEST_PASSPHRASE }) });
  const res = await anon('/auth/devices', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase: TEST_PASSPHRASE, name: 'Parity agent', platform: 'agent' }),
  });
  token = (await res.json<{ token: string }>()).token;
  today = await getToday(env);
  // A few recent runs with full FIT files: best efforts, streams, efficiency.
  const athlete = generateAthlete({ seed: 11, today, months: 2 });
  const runs = athlete.activities.filter((a) => a.sport === 'run' && (a.distanceM ?? 0) >= 5000).slice(-3);
  for (const a of runs) {
    const r = await ingestActivity(env, {
      source: 'demo',
      fit: encodeFit(generateActivityDetail(athlete, a.garminActivityId)),
      summary: {
        garminActivityId: String(a.garminActivityId),
        startedAt: a.startedAt,
        utcOffsetMin: a.utcOffsetMin,
        localDate: a.localDate,
        sport: a.sport,
        title: a.title,
        durationSec: a.durationSec,
        movingSec: a.movingSec,
        distanceM: a.distanceM,
        avgHr: a.avgHr,
        maxHr: a.maxHr,
        avgSpeedMps: a.avgSpeedMps,
      },
    });
    if (r.activityId) runIds.push(r.activityId);
  }
  runIds = runIds.filter(Boolean);
}, 120_000);

describe('MCP parity tools', () => {
  it('lists every parity tool with a schema, a useful description and annotations', async () => {
    const m = await rpc('tools/list');
    const byName = new Map((m.result.tools as { name: string; description: string; inputSchema: { type: string }; annotations: Record<string, boolean> }[]).map((t) => [t.name, t]));
    for (const t of PARITY_TOOLS) {
      const listed = byName.get(t.name);
      expect(listed, t.name).toBeDefined();
      expect(listed!.inputSchema.type).toBe('object');
      expect(listed!.description.length, t.name).toBeGreaterThan(80);
    }
    expect(byName.get('get_bests')!.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get('delete_activity')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.get('log_activity')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.get('remove_workout_from_watch')!.annotations).toMatchObject({ openWorldHint: true });
  });

  it('logs, edits, deletes and restores an activity', async () => {
    const logged = await ok('log_activity', { date: today, startTime: '18:00', sport: 'walk', title: 'Evening walk', durationSec: 3600, distanceM: 5500, avgHrBpm: 105, rpe: 2, feel: 4, postNote: 'Easy walk with the dog' });
    const a = logged.created;
    expect(a).toMatchObject({ date: today, startTime: '18:00', sport: 'walk', title: 'Evening walk', durationSec: 3600, distanceM: 5500, avgHrBpm: 105, rpe: 2, feel: 4, source: 'manual' });
    expect(a.load).toBeGreaterThan(0);

    const upd = await ok('update_activity', { id: a.id, rpe: 6, feel: 2, postNote: 'Hard after all, left calf tight', title: 'Hilly walk', isKey: true, tags: ['hills'], loadManual: 55 });
    expect(upd.updated).toMatchObject({ rpe: 6, feel: 2, postNote: 'Hard after all, left calf tight', title: 'Hilly walk', isKey: true, tags: ['hills'], load: 55, loadSource: 'manual' });
    const sport = await ok('update_activity', { id: a.id, sport: 'hike', intensityOverride: 'tempo', loadManual: null, feel: null });
    expect(sport.updated).toMatchObject({ sport: 'hike', intensityOverride: 'tempo' });
    expect(sport.updated.feel).toBeUndefined();
    expect(sport.updated.loadSource).not.toBe('manual');
    await fails('update_activity', { id: a.id }, /Nothing to change/);
    await fails('update_activity', { id: a.id, rpe: 11 });

    const del = await ok('delete_activity', { id: a.id });
    expect(del.deleted).toMatchObject({ id: a.id, date: today });
    expect((await ok('list_activities', { from: today, to: today })).activities.some((x: { id: string }) => x.id === a.id)).toBe(false);
    const back = await ok('delete_activity', { id: a.id, restore: true });
    expect(back.restored).toMatchObject({ id: a.id, title: 'Hilly walk' });
    expect((await ok('list_activities', { from: today, to: today })).activities.some((x: { id: string }) => x.id === a.id)).toBe(true);
  });

  it('pairs a workout with an activity done on another day, and unpairs it', async () => {
    const act = (await ok('log_activity', { date: addDays(today, -1), sport: 'run', title: 'Moved run', durationSec: 2400, distanceM: 6000 })).created;
    const w = (await ok('create_workout', { date: addDays(today, -2), sport: 'run', title: 'Easy 40', plannedDurationSec: 2400 })).created;
    const paired = await ok('pair_workout', { workoutId: w.id, activityId: act.id });
    expect(paired.workout).toMatchObject({ id: w.id, pairedActivityId: act.id });
    expect(paired.workout.compliance.state).not.toBe('missed');
    expect((await ok('get_activity', { id: act.id })).pairedWorkoutId ?? (await ok('get_activity', { id: act.id })).plannedWorkout?.id).toBe(w.id);
    const unpaired = await ok('pair_workout', { workoutId: w.id, activityId: null });
    expect(unpaired.workout.pairedActivityId).toBeUndefined();
    await fails('pair_workout', { workoutId: w.id, activityId: 'act_nope' }, /not_found/);
  });

  it('records the morning check-in', async () => {
    const r = await ok('set_wellness', { feel: 2, soreness: 4, note: 'Slept badly' });
    expect(r.wellness).toMatchObject({ date: today, feel: 2, soreness: 4, note: 'Slept badly' });
    const cleared = await ok('set_wellness', { date: today, soreness: null });
    expect(cleared.wellness).toMatchObject({ feel: 2, note: 'Slept badly' });
    expect(cleared.wellness.soreness).toBeUndefined();
    const well = await ok('get_wellness', { from: today, to: today });
    expect(well.days[0]).toMatchObject({ feel: 2 });
    await fails('set_wellness', {}, /at least one/);
    await fails('set_wellness', { feel: 7 });
  });

  it('creates, lists, updates and deletes day markers', async () => {
    const end = addDays(today, 3);
    const m = (await ok('set_day_marker', { type: 'sick', date: today, endDate: end, label: 'Flu' })).created;
    expect(m).toMatchObject({ type: 'sick', date: today, endDate: end, label: 'Flu' });
    expect(m.id).toMatch(/^mk_/);
    const list = await ok('list_day_markers', {});
    expect(list.markers.find((x: { id: string }) => x.id === m.id)).toMatchObject({ type: 'sick' });
    expect((await ok('get_today')).markers.some((x: { id: string }) => x.id === m.id)).toBe(true);
    const upd = await ok('set_day_marker', { id: m.id, endDate: null, label: 'Cold' });
    expect(upd.updated).toMatchObject({ id: m.id, label: 'Cold', date: today });
    expect(upd.updated.endDate).toBeUndefined();
    await fails('set_day_marker', { type: 'sick' }, /type and date/);
    expect((await ok('delete_day_marker', { id: m.id })).deleted.id).toBe(m.id);
    await fails('delete_day_marker', { id: m.id }, /not_found/);
  });

  it('duplicates, repeats, copies weeks, shifts and bulk-deletes workouts', async () => {
    // a far-future Monday keeps these clear of the other tests
    const mon = '2031-03-03';
    const w = (await ok('create_workout', { date: mon, sport: 'run', text: '- wu 10m easy\n4x\n  - 4m 4:10/km\n  - r 2m easy\n- cd 10m easy', isKey: true, preNote: 'Stay relaxed' })).created;

    const dup = await ok('duplicate_workout', { id: w.id, dates: ['2031-03-05', '2031-03-07'] });
    expect(dup.created.map((x: { date: string }) => x.date)).toEqual(['2031-03-05', '2031-03-07']);
    expect(dup.created[0]).toMatchObject({ sport: 'run', structured: true, isKey: true });

    const rep = await ok('repeat_workout', { id: w.id, weeks: 3, progressionPct: 5 });
    expect(rep.seriesId).toBeTruthy();
    const repDates = rep.workouts.map((x: { date: string }) => x.date);
    expect(repDates).toContain('2031-03-10');
    expect(repDates).toContain('2031-03-17');

    const copied = await ok('copy_week', { fromDate: '2031-03-05', toDate: '2031-04-02', progressionPct: -20, includeKey: false });
    expect(copied.created.length).toBeGreaterThanOrEqual(3);
    expect(copied.created.every((x: { date: string }) => x.date >= '2031-03-31' && x.date <= '2031-04-06')).toBe(true);
    expect(copied.created.some((x: { isKey?: boolean }) => x.isKey)).toBe(false);
    await fails('copy_week', { fromDate: mon, toDate: '2031-03-09' }, /different target week/);

    const shifted = await ok('shift_plan', { fromDate: '2031-03-31', days: 2 });
    expect(shifted.moved.length).toBe(copied.created.length);
    expect(shifted.moved.every((x: { date: string }) => x.date >= '2031-04-02')).toBe(true);
    expect(shifted.eventsMoved).toBe(0);
    await fails('shift_plan', { fromDate: mon, days: 0 });

    const cal = await ok('get_calendar', { from: mon, to: '2031-04-30' });
    const ids = cal.days.flatMap((d: { workouts?: { id: string }[] }) => (d.workouts ?? []).map((x) => x.id));
    expect(ids.length).toBeGreaterThanOrEqual(8);
    const del = await ok('delete_workouts', { ids });
    expect(del.deleted.length).toBe(ids.length);
    expect((await ok('get_calendar', { from: mon, to: '2031-04-30' })).days).toEqual([]);
  });

  it('previews workout text without saving', async () => {
    const p = await ok('preview_workout', { sport: 'run', text: '- wu 2km easy\n6x\n  - 800m 4:05/km\n  - r 400m easy\n- cd 2km easy' });
    expect(p.valid).toBe(true);
    expect(p.plannedDistanceM).toBeGreaterThan(10_000);
    expect(p.plannedDurationSec).toBeGreaterThan(0);
    expect(p.plannedLoad).toBeGreaterThan(0);
    expect(p.normalizedText).toContain('6x');
    const plain = await ok('preview_workout', { sport: 'run', plannedDurationSec: 2700, intensity: 'endurance' });
    expect(plain).toMatchObject({ valid: true, plannedDurationSec: 2700 });
    const bad = await ok('preview_workout', { sport: 'bike', text: '- banana' });
    expect(bad.valid).toBe(false);
    expect(bad.issues.length).toBeGreaterThan(0);
    await fails('preview_workout', { sport: 'run' }, /Give text/);
    expect((await ok('get_calendar', { from: today, to: addDays(today, 1) })).days.flatMap((d: { workouts?: unknown[] }) => d.workouts ?? []).length).toBe(0);
  });

  it('manages library templates', async () => {
    const t = (await ok('create_template', { sport: 'run', title: '5k session: 6×800', text: '- wu 2km easy\n6x\n  - 800m 4:05/km\n  - r 400m easy\n- cd 10m easy\n@key', folder: 'Run · 5k', description: 'Even splits' })).created;
    expect(t.id).toMatch(/^tpl_/);
    expect(t).toMatchObject({ sport: 'run', title: '5k session: 6×800', folder: 'Run · 5k', description: 'Even splits' });
    expect(t.tags).toContain('key');
    expect(t.plannedDistanceM).toBeGreaterThan(8000);

    const got = await ok('get_template', { id: t.id, includeStructureJson: true });
    expect(got.structure.steps.length).toBe(3);
    expect(got.structureText).toContain('6x');

    const upd = await ok('update_template', { id: t.id, title: '5k session: 5×1000', text: '- wu 2km easy\n5x\n  - 1000m 4:05/km\n  - r 400m easy\n- cd 10m easy', folder: null });
    expect(upd.updated.title).toBe('5k session: 5×1000');
    expect(upd.updated.folder).toBeUndefined();
    expect(upd.updated.structureText).toContain('5x');
    await fails('update_template', { id: t.id }, /Nothing to change/);

    const sched = await ok('schedule_template', { id: t.id, dates: ['2031-05-06', '2031-05-13'], startTime: '07:00' });
    expect(sched.created.map((w: { date: string }) => w.date)).toEqual(['2031-05-06', '2031-05-13']);
    expect(sched.created[0]).toMatchObject({ startTime: '07:00', isKey: true });
    expect((await ok('get_workout', { id: sched.created[0].id })).templateId).toBe(t.id);

    const saved = await ok('save_workout_as_template', { workoutId: sched.created[0].id, title: 'Copy of 5k session', folder: 'Mine' });
    expect(saved.created).toMatchObject({ title: 'Copy of 5k session', folder: 'Mine', sport: 'run' });

    const starter = await ok('install_starter_templates');
    expect(starter.libraryCount).toBeGreaterThan(2);
    expect((await ok('install_starter_templates')).installed).toBe(0);

    expect((await ok('delete_template', { id: t.id })).deleted.id).toBe(t.id);
    expect((await ok('delete_template', { id: saved.created.id })).deleted.id).toBe(saved.created.id);
    await fails('get_template', { id: t.id }, /not_found/);
    await ok('delete_workouts', { ids: sched.created.map((w: { id: string }) => w.id) });
  });

  it('reports bests, race predictions and segment stats from recorded runs', async () => {
    expect(runIds.length).toBeGreaterThan(0);
    const b = await ok('get_bests', { sport: 'run', ranges: ['90d', 'all'] });
    expect(b.ranges.map((r: { range: string }) => r.range)).toEqual(['90d', 'all']);
    const all = b.ranges[1];
    expect(all.activities).toBeGreaterThan(0);
    expect(all.bestEfforts.length).toBeGreaterThan(0);
    expect(all.bestEfforts[0]).toMatchObject({ distanceM: expect.any(Number), time: expect.any(String), pace: expect.stringContaining('/km'), activityId: expect.any(String) });
    if (all.racePredictions) {
      expect(all.racePredictions.vdot).toBeGreaterThan(20);
      expect(all.racePredictions.predictions[0]).toMatchObject({ race: expect.any(String), time: expect.any(String), pace: expect.stringContaining('/km') });
    }
    const curves = await ok('get_bests', { sport: 'run', ranges: ['all'], curves: true });
    expect(curves.ranges[0].hrCurve?.length ?? 0).toBeGreaterThan(0);
    await fails('get_bests', { sport: 'run', ranges: ['forever'] });

    const seg = await ok('get_activity_segment', { id: runIds[0], startSec: 0, endSec: 600 });
    expect(seg).toMatchObject({ activityId: runIds[0], sport: 'run', startSec: 0, endSec: 600 });
    expect(seg.durationSec).toBeGreaterThan(500);
    expect(seg.avgPace).toContain('/km');
    await fails('get_activity_segment', { id: runIds[0], startSec: 600, endSec: 100 }, /endSec/);
  });

  it('returns per-sport trend, week review, intensity, consistency and comparisons', async () => {
    const trend = await ok('get_sport_trend', { sport: 'run', weeks: 10, refHrBpm: 145, includeActivities: true });
    expect(trend).toMatchObject({ sport: 'run', refHrBpm: 145 });
    expect(trend.weeks.length).toBe(10);
    expect(trend.activities.length).toBeGreaterThan(0);
    expect(trend.weeks.some((w: { paceAtRefHr?: string }) => w.paceAtRefHr?.endsWith('/km'))).toBe(true);

    const review = await ok('get_week_review', {});
    expect(review.isoWeek).toMatch(/^\d{4}-W\d{2}$/);
    expect(review.startDate <= today).toBe(true);
    expect(review.summary).toBeDefined();
    expect(review.previousWeek).toBeDefined();
    expect(review.nextWeek).toMatchObject({ workoutCount: expect.any(Number), keyCount: expect.any(Number) });
    expect(review.days.some((d: { date: string }) => d.date === today)).toBe(true);
    const old = await ok('get_week_review', { date: addDays(today, -7) });
    expect(old.startDate < review.startDate).toBe(true);

    const progress = await ok('get_week_progress', {});
    expect(progress.summary).toMatch(/^Week so far/);
    expect(progress.days).toHaveLength(7);
    expect(progress.weekStart <= today && progress.weekEnd >= today).toBe(true);
    const lastWeekEnd = await ok('get_week_progress', { at: `${addDays(progress.weekStart, -1)}T23:59:59` });
    expect(lastWeekEnd.weekEnd).toBe(addDays(progress.weekStart, -1));
    await fails('get_week_progress', { at: 'yesterday' }, /at/);

    const intensity = await ok('get_intensity_distribution', { weeks: 4 });
    expect(intensity.weeks.length).toBe(4);
    expect(intensity.total).toBeDefined();

    const cons = await ok('get_consistency', { days: 60, includeDays: true });
    expect(cons.activeDays).toBeGreaterThan(0);
    expect(cons.streaks).toHaveProperty('longestDays');
    expect(cons.days.length).toBe(cons.activeDays);

    const cmp = await ok('compare_periods', { preset: '4w' });
    expect(cmp.a.totals.count).toBeGreaterThanOrEqual(0);
    const explicit = await ok('compare_periods', { a: { from: addDays(today, -6), to: today }, b: { from: addDays(today, -13), to: addDays(today, -7) } });
    expect(explicit.a).toMatchObject({ from: addDays(today, -6), to: today });
    await fails('compare_periods', { a: { from: today, to: today } }, /both a and b/);
  });

  it('suggests thresholds and deletes a wrong threshold entry', async () => {
    const s = await ok('get_threshold_suggestions');
    expect(Array.isArray(s.suggestions)).toBe(true);
    const saved = (await ok('set_threshold', { kind: 'ftp', value: 999, effectiveFrom: '2020-06-01' })).saved;
    const del = await ok('delete_threshold', { id: saved.id });
    expect(del.deleted).toMatchObject({ id: saved.id, kind: 'ftp', value: 999 });
    expect((await ok('get_thresholds')).history.some((h: { id: string }) => h.id === saved.id)).toBe(false);
    await fails('delete_threshold', { id: saved.id }, /not_found/);
  });

  it('searches the journal', async () => {
    await ok('log_activity', { date: addDays(today, -3), sport: 'run', title: 'Tempo', durationSec: 2000, postNote: 'Achilles niggle again on the hills', rpe: 7 });
    await ok('set_day_note', { date: addDays(today, -2), body: 'Achilles feels better after massage' });
    const all = await ok('search_journal', { q: 'achilles' });
    expect(all.entries.length).toBe(2);
    expect(all.entries[0]).toMatchObject({ type: 'day', date: addDays(today, -2) });
    expect(all.entries[1]).toMatchObject({ type: 'activity_post', rpe: 7, activityId: expect.stringMatching(/^act_/) });
    const posts = await ok('search_journal', { q: 'achilles', types: ['activity_post'] });
    expect(posts.entries.length).toBe(1);
    const page = await ok('search_journal', { limit: 1 });
    expect(page.entries.length).toBe(1);
    expect(page.nextCursor).toBeTruthy();
    const next = await ok('search_journal', { limit: 1, cursor: page.nextCursor });
    expect(next.entries[0]).not.toEqual(page.entries[0]);
  });

  it('updates the profile', async () => {
    const r = await ok('update_profile', { name: 'Sam', birthYear: 1988, garminAutoPushDays: 10, timezone: 'Europe/Berlin' });
    expect(r.profile).toMatchObject({ name: 'Sam', birthYear: 1988, garminAutoPushDays: 10, timezone: 'Europe/Berlin' });
    expect((await ok('get_athlete_context')).profile).toMatchObject({ name: 'Sam', timezone: 'Europe/Berlin' });
    await fails('update_profile', {}, /Nothing to change/);
    await fails('update_profile', { timezone: 'Mars/Olympus' }, /timezone/i);
    await ok('update_profile', { timezone: 'UTC' });
  });

  it('tracks gear and shoe mileage', async () => {
    const g = (await ok('create_gear', { name: 'Pegasus', kind: 'shoes', brand: 'Nike', defaultSports: ['run'], startDistanceM: 50_000, startDate: addDays(today, -90), retireAtM: 700_000 })).created;
    expect(g).toMatchObject({ name: 'Pegasus', kind: 'shoes', brand: 'Nike', defaultSports: ['run'], retireAtM: 700_000, wear: 'ok' });
    const bf = await ok('backfill_gear', { id: g.id });
    expect(bf.linked).toBeGreaterThan(0);
    expect(bf.gear.distanceM).toBeGreaterThan(50_000);
    expect(bf.gear.remainingM).toBe(700_000 - bf.gear.distanceM);

    const on = await ok('list_gear', { activityId: runIds[0] });
    expect(on.gear.map((x: { id: string }) => x.id)).toContain(g.id);
    const removed = await ok('set_activity_gear', { activityId: runIds[0], gearId: g.id, remove: true });
    expect(removed.gear).toEqual([]);
    const added = await ok('set_activity_gear', { activityId: runIds[0], gearId: g.id });
    expect(added.gear[0].id).toBe(g.id);

    const retired = await ok('update_gear', { id: g.id, retired: true, brand: null });
    expect(retired.updated).toMatchObject({ retired: true, retiredOn: today });
    expect(retired.updated.brand).toBeUndefined();
    expect((await ok('list_gear', { includeRetired: false })).gear.some((x: { id: string }) => x.id === g.id)).toBe(false);
    expect((await ok('list_gear', {})).gear.some((x: { id: string }) => x.id === g.id)).toBe(true);
    await fails('update_gear', { id: g.id }, /Nothing to change/);

    const del = await ok('delete_gear', { id: g.id });
    expect(del.deleted.id).toBe(g.id);
    expect(del.unlinkedActivities).toBeGreaterThan(0);
  });

  it('reads the sync log and handles watch removal without Garmin', async () => {
    const log = await ok('get_sync_log', { limit: 5 });
    expect(Array.isArray(log.entries)).toBe(true);
    await fails('get_sync_log', { status: 'weird' });
    const w = (await ok('create_workout', { date: addDays(today, 1), sport: 'run', plannedDurationSec: 1800 })).created;
    const r = await ok('remove_workout_from_watch', { workoutId: w.id });
    expect(r).toMatchObject({ workoutId: w.id, removedFromWatch: false });
    await fails('remove_workout_from_watch', { workoutId: 'wk_nope' }, /not_found/);
    await ok('delete_workout', { id: w.id });
  });
});
