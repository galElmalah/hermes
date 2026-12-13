/**
 * MCP tools that close the parity gap with the web and iPhone apps (docs/MCP.md → Tools): editing
 * and logging activities, morning check-ins, day markers, bulk planning, the workout library,
 * bests / race predictions and other trends, the weekly review, journal search, gear, profile and
 * the sync log. Like every tool they go through the JSON API in-process (api.ts), so validation and
 * side effects (re-pairing, recomputes, Garmin re-push) are the API's own.
 *
 * Kept in a module of its own so it can grow without touching tools.ts; tools.ts appends
 * PARITY_TOOLS to TOOLS. Import tools.ts (not this file) as the entry point: this module uses the
 * helpers it imports from tools.ts only inside `run`, never while the module is evaluated.
 */
import { z } from 'zod';
import {
  DAY_MARKER_TYPES,
  GEAR_KINDS,
  INTENSITY_CLASSES,
  SPORTS,
  SUB_SPORTS,
  SyncLogEntry,
  type Activity,
  type DayMarker,
  type DayNote,
  type Event,
  type GearSummary,
  type PlannedWorkout,
  type Settings,
  type Sport,
  type Template,
  type WeekNote,
  type WeekSummary,
  type WellnessDay,
} from '@cadence/core/domain';
import { predictRaces } from '@cadence/core/metrics';
import { addDays, isoWeekOf, isoWeekStart } from '@cadence/core/time';
import type { ApiClient } from './api';
import { activitySummary, clean, clock, compliance, eventOut, paceOf, round, templateSummary, weekSummary, wellnessDay, workoutSummary } from './format';
import { ToolError, parseText, span, today, type ToolAnnotations, type ToolContext, type ToolDef } from './tools';

function tool<S extends z.ZodObject>(def: {
  name: string;
  title: string;
  description: string;
  input: S;
  annotations: ToolAnnotations;
  run: (args: z.output<S>, ctx: ToolContext) => Promise<unknown>;
}): ToolDef {
  return { ...def, run: (args, ctx) => def.run(args as z.output<S>, ctx) };
}

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = (o: Partial<ToolAnnotations> = {}): ToolAnnotations => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...o });

// ───────────────────────────── shared input schemas ─────────────────────────────

const date = (what = 'Date') => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').describe(`${what} (YYYY-MM-DD, athlete's local calendar date)`);
const id = (what: string) => z.string().min(1).max(100).describe(what);
const sport = z.enum(SPORTS).describe('Sport');
const subSport = z.enum(SUB_SPORTS).describe('Sub-sport: bike road|indoor|virtual|gravel|mtb, run road_run|trail|treadmill|track, swim pool|open_water, row erg|on_water, strength gym|bodyweight|mobility|hiit');
const intensity = z.enum(INTENSITY_CLASSES).describe('Intensity class (recovery < endurance < tempo < threshold < high; race)');
const hhmm = z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM (24 h)').describe('Local start time HH:MM (24 h)');
const structureJson = z.object({
  steps: z.array(z.object({ kind: z.enum(['step', 'repeat']) }).catchall(z.json())).min(1),
  poolLengthM: z.number().positive().optional(),
});
const rpe = z.number().int().min(1).max(10).describe('Session RPE 1–10 (perceived exertion of the whole session)');
const feel = z.number().int().min(1).max(5).describe('How the session felt, 1 (very bad) – 5 (very good)');
const tags = z.array(z.string().max(40)).max(20);

const enc = encodeURIComponent;
/** Drop keys whose value is undefined (null is kept: the API reads it as "clear"). */
const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const weekStartOf = async (api: ApiClient) => (await api.get<Settings>('/settings')).weekStart;

const activityOut = (a: Activity) => clean({ ...activitySummary(a), tags: a.tags?.length ? a.tags : undefined, intensityOverride: a.intensityOverride, source: a.source });

const markerOut = (m: DayMarker) => clean({ id: m.id, type: m.type, date: m.date, endDate: m.endDate, label: m.label });

function gearOut(g: GearSummary) {
  return clean({
    id: g.id,
    name: g.name,
    kind: g.kind,
    brand: g.brand,
    model: g.model,
    defaultSports: g.defaultSports.length ? g.defaultSports : undefined,
    distanceM: round(g.totals.distanceM),
    distanceKm: round(g.totals.distanceM / 1000, 1),
    movingSec: round(g.totals.movingSec),
    activityCount: g.totals.activityCount,
    lastUsed: g.totals.lastUsed,
    startDistanceM: g.startDistanceM || undefined,
    startDate: g.startDate,
    retireAtM: g.retireAtM,
    remainingM: g.retireAtM && !g.retired ? round(g.retireAtM - g.totals.distanceM) : undefined,
    wear: g.wear,
    retired: g.retired || undefined,
    retiredOn: g.retiredOn,
    notes: g.notes,
  });
}

const templateOut = (t: Template) => clean({ ...templateSummary(t), description: t.description, plannedIntensityFactor: round(t.plannedIntensityFactor, 2), lastUsedAt: t.lastUsedAt });

const RACE_LABEL: Record<number, string> = { 5000: '5k', 10000: '10k', 21097.5: 'half marathon', 42195: 'marathon' };

// ───────────────────────────── API response shapes ─────────────────────────────

interface PeakPointOut {
  durationSec: number;
  value: number;
  activityId?: string;
  date?: string;
}
interface EffortOut {
  distanceM: number;
  timeSec: number;
  activityId: string;
  date: string;
}
interface PeaksResponse {
  sport: Sport;
  today: string;
  ranges: { key: string; from: string; to: string; activities: number; power?: PeakPointOut[]; speed?: PeakPointOut[]; hr?: PeakPointOut[]; efforts?: EffortOut[] }[];
  estimate: { ftp?: { value: number; basis: string }; criticalPower?: Record<string, unknown>; thresholds?: { kind: string; sport: string; value: number; basis: string }[] };
}
interface NewBest {
  activityId: string;
  date: string;
  sport: Sport;
  kind: 'power' | 'effort';
  durationSec?: number;
  distanceM?: number;
  value: number;
  previous?: number;
}
interface WellnessSummary {
  avgHrvMs: number | null;
  hrvBaselineMs: number | null;
  hrvVsBaselinePct: number | null;
  avgSleepSec: number | null;
  avgRestingHr: number | null;
  weightDeltaKg: number | null;
  avgFeel: number | null;
}
interface WeekReview {
  isoWeek: string;
  summary: WeekSummary;
  previous: WeekSummary;
  days: { date: string; workouts: PlannedWorkout[]; activities: Activity[]; markers: DayMarker[]; note: DayNote | null; wellness: WellnessDay | null }[];
  keySessions: { workout: PlannedWorkout; activity?: Activity; compliance: PlannedWorkout['compliance'] }[];
  highlights: { longest: Activity | null; biggestLoad: Activity | null; biggestLoadDay: { date: string; load: number } | null; newBests: NewBest[] };
  wellness: WellnessSummary;
  previousWellness: WellnessSummary;
  events: Event[];
  note: WeekNote | null;
  next: { summary: WeekSummary; workoutCount: number; keyCount: number };
}

const wellnessSummaryOut = (w: WellnessSummary) =>
  clean({
    avgHrvMs: w.avgHrvMs,
    hrvBaselineMs: w.hrvBaselineMs,
    hrvVsBaselinePct: w.hrvVsBaselinePct,
    avgSleepSec: round(w.avgSleepSec),
    avgRestingHrBpm: w.avgRestingHr,
    weightDeltaKg: w.weightDeltaKg,
    avgFeel: w.avgFeel,
  });

function newBestOut(b: NewBest) {
  if (b.kind === 'power') return clean({ kind: 'power', sport: b.sport, date: b.date, activityId: b.activityId, durationSec: b.durationSec, powerW: round(b.value), previousW: round(b.previous) });
  const pace = (t?: number) => (t && b.distanceM ? paceOf(b.distanceM / t, b.sport) : undefined);
  return clean({
    kind: 'effort',
    sport: b.sport,
    date: b.date,
    activityId: b.activityId,
    distanceM: b.distanceM,
    timeSec: round(b.value, 1),
    time: clock(b.value),
    pace: pace(b.value),
    previousTime: b.previous ? clock(b.previous) : undefined,
  });
}

// ───────────────────────────── tools ─────────────────────────────

export const PARITY_TOOLS: ToolDef[] = [
  // ── activities ──
  tool({
    name: 'update_activity',
    title: 'Update activity',
    description:
      'Edit a completed activity the way the athlete does on the activity page: record how it went (rpe 1–10, feel 1–5, postNote — e.g. after the athlete says "that was hard, RPE 8, left calf tight"), fix the title, a wrong sport / subSport, mark it as a key session, override the intensity class, replace tags, or override a bad training load (loadManual; null returns to the computed load). Only the fields you pass change; null clears rpe, feel, postNote, intensityOverride and loadManual. Sport, RPE, intensity and load changes re-run the analysis (load, fitness, compliance) and a sport change re-pairs the day. Returns the updated activity.',
    input: z.object({
      id: id('Activity id (act_…)'),
      rpe: rpe.nullable().optional(),
      feel: feel.nullable().optional(),
      postNote: z.string().max(10_000).nullable().optional().describe('Post-session note / reflection (Markdown); null clears'),
      title: z.string().min(1).max(200).optional(),
      sport: sport.optional(),
      subSport: subSport.optional(),
      isKey: z.boolean().optional().describe('Key session'),
      intensityOverride: intensity.nullable().optional().describe('Override the auto-detected intensity class; null = back to auto'),
      tags: tags.optional().describe('Replaces all tags'),
      loadManual: z.number().min(0).max(2000).nullable().optional().describe('Manual training load override; null = use the computed load'),
    }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id, ...patch }, { api }) => {
      const body = defined(patch);
      if (!Object.keys(body).length) throw new ToolError('Nothing to change: pass at least one field');
      return { updated: activityOut(await api.send<Activity>('PATCH', `/activities/${enc(id)}`, body)) };
    },
  }),
  tool({
    name: 'log_activity',
    title: 'Log manual activity',
    description:
      'Record a session done without the watch (treadmill run, walk, gym, class…) as a completed activity: date, sport, title and duration are required; distance, average HR / power, RPE, feel, a note, start time (default 12:00) and a manual load are optional. Load is computed from what is given (HR, power, pace or RPE) unless you pass `load`. It is paired with a matching planned workout on that day automatically, counts toward fitness and weekly totals, and can be corrected later with update_activity. Do not log sessions that were recorded on the watch — they arrive through Garmin sync (sync_now).',
    input: z.object({
      date: date('Day it was done'),
      startTime: hhmm.optional(),
      sport,
      subSport: subSport.optional(),
      title: z.string().min(1).max(200),
      durationSec: z.number().positive().max(86_400).describe('Duration in seconds'),
      distanceM: z.number().min(0).max(1_000_000).optional().describe('Distance in metres'),
      avgHrBpm: z.number().min(30).max(250).optional().describe('Average heart rate (bpm)'),
      avgPowerW: z.number().min(0).max(3000).optional().describe('Average power (W)'),
      rpe: rpe.optional(),
      feel: feel.optional(),
      postNote: z.string().max(10_000).optional().describe('Note about the session (Markdown)'),
      load: z.number().min(0).max(2000).optional().describe('Manual training load (overrides the computed one)'),
    }),
    annotations: WRITE(),
    run: async ({ date: localDate, avgHrBpm, avgPowerW, ...rest }, { api }) => {
      const a = await api.send<Activity>('POST', '/activities/manual', defined({ ...rest, localDate, avgHr: avgHrBpm, avgPower: avgPowerW }));
      return { created: activityOut(a) };
    },
  }),
  tool({
    name: 'delete_activity',
    title: 'Delete / restore activity',
    description:
      'Delete a completed activity (duplicates, junk recordings, a manual log entered twice): it disappears from the calendar, totals and fitness, and its planned workout is released and re-paired. Deleted activities can be brought back with restore: true and the same id (Garmin does not re-import a deleted one).',
    input: z.object({ id: id('Activity id (act_…)'), restore: z.boolean().default(false).describe('true = undo a previous delete') }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id, restore }, { api }) => {
      if (restore) return { restored: activityOut(await api.send<Activity>('POST', `/activities/${enc(id)}/restore`)) };
      const a = await api.send<Activity>('DELETE', `/activities/${enc(id)}`);
      return { deleted: { id: a.id, date: a.localDate, title: a.title }, note: 'Call delete_activity with restore: true to undo.' };
    },
  }),
  tool({
    name: 'get_activity_segment',
    title: 'Activity segment stats',
    description:
      'Stats for a time window of a recorded activity (seconds from the start, as in get_activity laps / streams `tSec`): duration, moving time, distance, average / max HR, average / max / normalised power and W/kg, average speed and pace, cadence, elevation gain and aerobic decoupling (≥ 10 min). Use it to inspect one rep, a climb, or the second half of a long run. Needs recorded streams.',
    input: z.object({ id: id('Activity id (act_…)'), startSec: z.number().min(0).describe('Window start (s from the activity start)'), endSec: z.number().min(0).describe('Window end (s)') }),
    annotations: READ,
    run: async ({ id, startSec, endSec }, { api }) => {
      if (endSec <= startSec) throw new ToolError('endSec must be after startSec');
      const [a, s] = await Promise.all([
        api.get<Activity>(`/activities/${enc(id)}`),
        api.get<Record<string, number | undefined>>(`/activities/${enc(id)}/selection`, { startSec, endSec }),
      ]);
      return clean({
        activityId: id,
        sport: a.sport,
        startSec: s.startSec,
        endSec: s.endSec,
        durationSec: s.durationSec,
        movingSec: s.movingSec,
        distanceM: s.distanceM,
        avgHrBpm: s.avgHr,
        maxHrBpm: s.maxHr,
        avgPowerW: s.avgPower,
        maxPowerW: s.maxPower,
        normalizedPowerW: s.weightedPower,
        wattsPerKg: s.wattsPerKg,
        avgSpeedMps: s.avgSpeedMps,
        avgPace: paceOf(s.avgSpeedMps, a.sport),
        avgCadence: s.avgCadence,
        elevationGainM: s.elevationGainM,
        decouplingPct: s.decouplingPct,
      });
    },
  }),
  tool({
    name: 'pair_workout',
    title: 'Pair / unpair workout and activity',
    description:
      'Link a planned workout to the activity that fulfilled it, or unlink it (activityId: null). Auto-pairing only matches the same day and sport, so use this when the athlete did the session on another day or as a different sport, or when the wrong activity was matched. Compliance, the execution analysis and the weekly totals follow the pairing. Returns the workout with its compliance.',
    input: z.object({
      workoutId: id('Planned workout id (wk_…)'),
      activityId: z.string().min(1).max(100).nullable().describe('Activity id (act_…) to pair with; null removes the pairing'),
    }),
    annotations: WRITE({ idempotentHint: true }),
    run: async ({ workoutId, activityId }, { api }) => {
      const path = `/workouts/${enc(workoutId)}/pair`;
      const w = activityId === null ? await api.send<PlannedWorkout>('DELETE', path) : await api.send<PlannedWorkout>('POST', path, { activityId });
      return { workout: workoutSummary(w) };
    },
  }),

  // ── wellness, markers ──
  tool({
    name: 'set_wellness',
    title: 'Morning check-in',
    description:
      "Record the athlete's subjective check-in for a day (default today): feel 1–5 (1 = awful, 5 = great), soreness 1–5 (1 = none, 5 = very sore) and a short note (sleep, stress, niggles). Only the fields you pass change; null clears one. This is the same check-in as the Today screen and feeds the readiness heuristic and the weekly review. Body weight is logged with log_weight, not here.",
    input: z.object({
      date: date('Day').optional(),
      feel: z.number().int().min(1).max(5).nullable().optional().describe('Overall feel 1–5 (5 = great); null clears'),
      soreness: z.number().int().min(1).max(5).nullable().optional().describe('Muscle soreness 1–5 (1 = none, 5 = very sore); null clears'),
      note: z.string().max(5000).nullable().optional().describe('Check-in note; null clears'),
    }),
    annotations: WRITE({ idempotentHint: true }),
    run: async ({ date: d, ...fields }, { api }) => {
      const body = defined(fields);
      if (!Object.keys(body).length) throw new ToolError('Pass at least one of feel, soreness or note');
      const day = d ?? (await today(api));
      return { wellness: wellnessDay(await api.send<WellnessDay>('PUT', `/wellness/${day}`, body)) };
    },
  }),
  tool({
    name: 'list_day_markers',
    title: 'List day markers',
    description: 'Day markers (sick, injured, travel, vacation, rest, altitude) with their ids, start date, optional inclusive end date and label, overlapping a date range (default: the last 30 days and the next 90). Use the ids with set_day_marker / delete_day_marker.',
    input: z.object({ from: date('First day').optional(), to: date('Last day').optional() }),
    annotations: READ,
    run: async ({ from, to }, { api }) => {
      const t = from && to ? undefined : await today(api);
      const f = from ?? addDays(t!, -30);
      const e = to ?? addDays(t!, 90);
      span(f, e, 3 * 366);
      const list = await api.get<DayMarker[]>('/markers', { from: f, to: e });
      return { from: f, to: e, markers: list.map(markerOut) };
    },
  }),
  tool({
    name: 'set_day_marker',
    title: 'Set day marker',
    description:
      'Mark a day or a span of days as sick, injured, travel, vacation, rest or altitude (e.g. the athlete says "I\'m sick until Thursday" → type sick, date today, endDate Thursday). Markers show on the calendar and give context to compliance and the weekly review; they do not change planned workouts — skip or move those with skip_workout / shift_plan. Without `id` a new marker is created (type and date required); with `id` the marker is updated (only the fields you pass; endDate / label null clears). endDate is inclusive.',
    input: z.object({
      id: z.string().min(1).max(100).optional().describe('Marker id (mk_…) to update; omit to create'),
      type: z.enum(DAY_MARKER_TYPES).optional().describe('sick | injured | travel | vacation | rest | altitude'),
      date: date('First day').optional(),
      endDate: date('Last day (inclusive)').nullable().optional(),
      label: z.string().max(200).nullable().optional().describe('Short label, e.g. "Flu", "Work trip Berlin"'),
    }),
    annotations: WRITE({ idempotentHint: true }),
    run: async ({ id, ...fields }, { api }) => {
      if (id) {
        const body = defined(fields);
        if (!Object.keys(body).length) throw new ToolError('Nothing to change: pass at least one field');
        return { updated: markerOut(await api.send<DayMarker>('PATCH', `/markers/${enc(id)}`, body)) };
      }
      if (!fields.type || !fields.date) throw new ToolError('To create a marker give type and date (or pass id to update one)');
      const m = await api.send<DayMarker>('POST', '/markers', clean({ type: fields.type, date: fields.date, endDate: fields.endDate, label: fields.label }));
      return { created: markerOut(m) };
    },
  }),
  tool({
    name: 'delete_day_marker',
    title: 'Delete day marker',
    description: 'Remove a day marker (ids from list_day_markers or get_today). To end a sick/injury span early, prefer set_day_marker with a new endDate.',
    input: z.object({ id: id('Marker id (mk_…)') }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id }, { api }) => ({ deleted: markerOut(await api.send<DayMarker>('DELETE', `/markers/${enc(id)}`)) }),
  }),

  // ── bulk planning ──
  tool({
    name: 'duplicate_workout',
    title: 'Duplicate workout',
    description: 'Copy a planned workout (steps, description, tags, key flag, template link) to one or more other dates. Each copy is a new, independent workout. For a weekly repeat use repeat_workout; for a whole week use copy_week.',
    input: z.object({ id: id('Workout id (wk_…) to copy'), dates: z.array(date('Target day')).min(1).max(30).describe('Dates to copy it to') }),
    annotations: WRITE(),
    run: async ({ id, dates }, { api }) => {
      const created: PlannedWorkout[] = [];
      for (const d of [...new Set(dates)].sort()) created.push(await api.send<PlannedWorkout>('POST', `/workouts/${enc(id)}/duplicate`, { date: d }));
      return { created: created.map(workoutSummary) };
    },
  }),
  tool({
    name: 'repeat_workout',
    title: 'Repeat workout weekly',
    description:
      'Turn a planned workout into a weekly series: copies it into the following weeks (weeks = total weeks including the original, 2–52), on the same weekday or on `weekdays` (1 = Monday … 7 = Sunday), optionally scaling each successive week by progressionPct (e.g. 5 = +5 % duration/distance per week, negative to taper). The copies share a seriesId, so update_workout / move_workout / delete_workout with scope "following" act on the rest of the series. Returns the seriesId and the created workouts.',
    input: z.object({
      id: id('Workout id (wk_…) to repeat'),
      weeks: z.number().int().min(2).max(52).describe('Total number of weeks, including the original'),
      weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional().describe('ISO weekdays to place it on each week (1 = Mon … 7 = Sun); default the original weekday'),
      progressionPct: z.number().min(-40).max(20).optional().describe('Per-week change in %, e.g. 5 = +5 % each week'),
    }),
    annotations: WRITE(),
    run: async ({ id, ...body }, { api }) => {
      const r = await api.send<{ seriesId: string; workouts: PlannedWorkout[] }>('POST', `/workouts/${enc(id)}/repeat`, defined(body));
      return { seriesId: r.seriesId, workouts: r.workouts.map(workoutSummary) };
    },
  }),
  tool({
    name: 'copy_week',
    title: 'Copy week',
    description:
      "Copy every planned workout of one week into another week (same weekdays), optionally scaling volume by progressionPct (e.g. 10 = +10 %, −30 = recovery week). Give any date inside each week (weeks follow the athlete's week start). Copies keep their pre-workout notes and key-session flags unless includeNotes / includeKey is false; completed sessions are copied as planned ones. Existing workouts in the target week are kept. Typical Sunday routine: review with get_week_review, then copy_week into next week and adjust.",
    input: z.object({
      fromDate: date('Any day in the source week'),
      toDate: date('Any day in the target week'),
      progressionPct: z.number().min(-40).max(20).default(0).describe('Volume change in % (duration/distance of every workout)'),
      includeNotes: z.boolean().optional().describe('Copy pre-workout notes (default true)'),
      includeKey: z.boolean().optional().describe('Keep key-session flags (default true)'),
    }),
    annotations: WRITE(),
    run: async ({ fromDate, toDate, ...rest }, { api }) => {
      const r = await api.send<{ created: PlannedWorkout[] }>('POST', '/calendar/copy-week', defined({ fromWeek: fromDate, toWeek: toDate, ...rest }));
      return { created: r.created.map(workoutSummary) };
    },
  }),
  tool({
    name: 'shift_plan',
    title: 'Shift plan',
    description:
      'Move every planned workout on or after fromDate (workouts already paired with an activity stay put) by `days` (positive = later, negative = earlier), e.g. after illness push the whole plan back 3 days. includeEvents also moves events (races) in that span — normally leave races where they are. Returns the moved workouts with their new dates.',
    input: z.object({
      fromDate: date('First day to shift'),
      days: z.number().int().min(-366).max(366).refine((n) => n !== 0, 'days must not be 0').describe('Days to shift by'),
      includeEvents: z.boolean().optional().describe('Also shift events on/after fromDate'),
    }),
    annotations: WRITE({ destructiveHint: true }),
    run: async (body, { api }) => {
      const r = await api.send<{ moved: PlannedWorkout[]; eventsMoved: number }>('POST', '/calendar/shift', defined(body));
      return { moved: r.moved.map(workoutSummary), eventsMoved: r.eventsMoved };
    },
  }),
  tool({
    name: 'delete_workouts',
    title: 'Delete several workouts',
    description: 'Permanently delete several planned workouts at once (also removed from the Garmin watch). Cannot be undone through MCP. For sessions the athlete simply will not do, prefer skip_workout so the history stays.',
    input: z.object({ ids: z.array(id('Workout id (wk_…)')).min(1).max(200) }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ ids }, { api }) => {
      const r = await api.send<{ deleted: PlannedWorkout[] }>('POST', '/calendar/delete', { ids });
      return { deleted: r.deleted.map((w) => ({ id: w.id, date: w.date, title: w.title })) };
    },
  }),
  tool({
    name: 'preview_workout',
    title: 'Preview workout (no save)',
    description:
      "Check and estimate a workout without saving it: give `text` (workout text syntax, see create_workout) or `structure`, or an unstructured plannedDurationSec / plannedDistanceM. Returns parser issues (errors and warnings with line numbers), the derived title, planned duration (s), distance (m), load and intensity factor, the intensity class and why, time per zone level, and the normalised workout text — all from the athlete's thresholds on `date` (default today). Use it to validate a session before create_workout / create_template.",
    input: z.object({
      sport,
      text: z.string().min(1).max(20_000).optional().describe('Workout steps in the text syntax'),
      structure: structureJson.optional().describe('Raw structure JSON (alternative to text)'),
      plannedDurationSec: z.number().int().positive().max(86_400).optional().describe('Unstructured: planned duration (s)'),
      plannedDistanceM: z.number().positive().max(1_000_000).optional().describe('Unstructured: planned distance (m)'),
      intensity: intensity.optional().describe('Intensity class for an unstructured session'),
      date: date('Day the thresholds are taken from').optional(),
    }),
    annotations: READ,
    run: async (a, { api }) => {
      if (a.text && a.structure) throw new ToolError('Give only one of text or structure');
      let structure: unknown = a.structure;
      let parsed: { title?: string; issues: { line: number; col: number; message: string; severity: string }[]; meta?: unknown } | undefined;
      if (a.text) {
        parsed = await api.send('POST', '/workouts/parse', clean({ sport: a.sport, text: a.text, date: a.date }));
        const errors = parsed!.issues.filter((i) => i.severity === 'error');
        structure = (parsed as { structure?: { steps: unknown[] } }).structure;
        if (errors.length || !(structure as { steps?: unknown[] } | undefined)?.steps?.length) {
          return { valid: false, issues: parsed!.issues.map((i) => `${i.severity} line ${i.line}, col ${i.col}: ${i.message}`) };
        }
      }
      if (!structure && a.plannedDurationSec === undefined && a.plannedDistanceM === undefined) throw new ToolError('Give text, structure, or plannedDurationSec / plannedDistanceM');
      const e = await api.send<Record<string, unknown> & { issues?: { message: string; severity: string }[] }>(
        'POST',
        '/workouts/estimate',
        clean({ sport: a.sport, date: a.date, structure, durationSec: a.plannedDurationSec, distanceM: a.plannedDistanceM, intensity: a.intensity }),
      );
      const text = structure ? (await api.send<{ text: string }>('POST', '/workouts/format', { sport: a.sport, structure })).text : undefined;
      const issues = [...(parsed?.issues ?? []).map((i) => `${i.severity} line ${i.line}: ${i.message}`), ...(e.issues ?? []).map((i) => `${i.severity}: ${i.message}`)];
      return clean({
        valid: true,
        date: e.date,
        title: parsed?.title ?? e.title,
        plannedDurationSec: round(e.plannedDurationSec as number | undefined),
        movingSec: round(e.movingSec as number | undefined),
        plannedDistanceM: round(e.plannedDistanceM as number | undefined),
        plannedLoad: round(e.plannedLoad as number | undefined),
        plannedIntensityFactor: round(e.plannedIntensityFactor as number | undefined, 2),
        intensity: e.intensity,
        intensityReason: e.intensityReason,
        timeByZoneLevelSec: Array.isArray(e.timeByZoneLevel) && (e.timeByZoneLevel as number[]).some((x) => x > 0) ? (e.timeByZoneLevel as number[]).map((x) => Math.round(x)) : undefined,
        estimated: e.estimated || undefined,
        assumedDefaults: Array.isArray(e.usedDefaults) && e.usedDefaults.length ? e.usedDefaults : undefined,
        meta: parsed?.meta,
        normalizedText: text,
        issues: issues.length ? issues : undefined,
      });
    },
  }),
  tool({
    name: 'remove_workout_from_watch',
    title: 'Remove workout from Garmin watch',
    description: 'Take a planned workout off Garmin Connect / the watch calendar while keeping it in Hermes (the counterpart of push_workout_to_watch). Needs a Garmin connection with write access.',
    input: z.object({ workoutId: id('Workout id (wk_…)') }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true, openWorldHint: true }),
    run: async ({ workoutId }, { api }) => {
      const w = await api.get<PlannedWorkout>(`/workouts/${enc(workoutId)}`);
      await api.send('DELETE', `/garmin/push/${enc(workoutId)}`);
      return w.garmin.syncState === 'none' && !w.garmin.workoutId ? { workoutId, removedFromWatch: false, note: 'This workout was not on the watch.' } : { workoutId, removedFromWatch: true };
    },
  }),

  // ── library ──
  tool({
    name: 'get_template',
    title: 'Get template',
    description: 'One workout template from the library: sport, title, intensity, description, folder, tags, planned totals for the current thresholds, usage count and its steps as workout text. Pass includeStructureJson for the raw steps.',
    input: z.object({ id: id('Template id (tpl_…)'), includeStructureJson: z.boolean().default(false) }),
    annotations: READ,
    run: async ({ id, includeStructureJson }, { api }) => {
      const t = await api.get<Template>(`/templates/${enc(id)}`);
      return clean({ ...templateOut(t), structure: includeStructureJson ? t.structure : undefined });
    },
  }),
  tool({
    name: 'create_template',
    title: 'Create template',
    description:
      'Add a reusable workout to the athlete\'s library, e.g. "5k session: 6×800 m @ 5k pace". Give `text` (workout text syntax, see create_workout — preferred) or `structure`, or an unstructured plannedDurationSec / plannedDistanceM. Title, intensity and planned totals are derived from the steps when omitted. Tag "key" marks it as a key session when scheduled. Schedule it later with schedule_template or create_workout { templateId }.',
    input: z.object({
      sport,
      subSport: subSport.optional(),
      title: z.string().max(200).optional().describe('Title; derived from the steps when omitted'),
      text: z.string().min(1).max(20_000).optional().describe('Steps in workout text syntax'),
      structure: structureJson.optional().describe('Raw structure JSON (alternative to text)'),
      plannedDurationSec: z.number().int().positive().max(86_400).optional().describe('Unstructured: duration (s)'),
      plannedDistanceM: z.number().positive().max(1_000_000).optional().describe('Unstructured: distance (m)'),
      intensity: intensity.optional(),
      description: z.string().max(10_000).optional().describe('Purpose and how to execute it (Markdown)'),
      folder: z.string().max(80).optional().describe('Library folder, e.g. "Run · 5k"'),
      tags: tags.optional(),
    }),
    annotations: WRITE(),
    run: async ({ text, ...a }, { api }) => {
      if (text && a.structure) throw new ToolError('Give only one of text or structure');
      let structure: unknown = a.structure;
      let title = a.title;
      let tagList = a.tags ?? [];
      let intens = a.intensity;
      let warnings: string[] | undefined;
      if (text) {
        const p = await parseText(api, a.sport, text);
        structure = p.structure;
        title ??= p.title;
        intens ??= p.meta.intensity;
        tagList = [...new Set([...tagList, ...p.meta.tags, ...(p.meta.isKey ? ['key'] : [])])];
        warnings = p.warnings.length ? p.warnings : undefined;
      }
      const t = await api.send<Template>(
        'POST',
        '/templates',
        clean({
          sport: a.sport,
          subSport: a.subSport,
          title: title ?? '',
          structure,
          plannedDurationSec: structure ? undefined : a.plannedDurationSec,
          plannedDistanceM: structure ? undefined : a.plannedDistanceM,
          intensity: intens,
          description: a.description,
          folder: a.folder,
          tags: tagList.length ? tagList : undefined,
        }),
      );
      return clean({ created: templateOut(t), warnings });
    },
  }),
  tool({
    name: 'update_template',
    title: 'Update template',
    description:
      'Change a library template; only the fields you pass change, null clears subSport, description and folder. Replace the steps with `text` (workout text syntax) or `structure`, or set clearStructure for an unstructured template. Planned totals are re-derived. Already scheduled workouts are not changed.',
    input: z.object({
      id: id('Template id (tpl_…)'),
      title: z.string().max(200).optional().describe('New title ("" = derive from the steps)'),
      sport: sport.optional(),
      subSport: subSport.nullable().optional(),
      text: z.string().min(1).max(20_000).optional().describe('New steps in workout text syntax'),
      structure: structureJson.optional(),
      clearStructure: z.boolean().optional(),
      plannedDurationSec: z.number().int().positive().max(86_400).nullable().optional(),
      plannedDistanceM: z.number().positive().max(1_000_000).nullable().optional(),
      intensity: intensity.optional(),
      description: z.string().max(10_000).nullable().optional(),
      folder: z.string().max(80).nullable().optional(),
      tags: tags.optional().describe('Replaces all tags'),
    }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id, text, clearStructure, ...rest }, { api }) => {
      if ([text, rest.structure, clearStructure || undefined].filter((x) => x !== undefined).length > 1) throw new ToolError('Give only one of text, structure or clearStructure');
      const patch = defined(rest);
      if (text) {
        const s = rest.sport ?? (await api.get<Template>(`/templates/${enc(id)}`)).sport;
        patch.structure = (await parseText(api, s, text)).structure;
      }
      if (clearStructure) patch.structure = null;
      if (!Object.keys(patch).length) throw new ToolError('Nothing to change: pass at least one field');
      return { updated: templateOut(await api.send<Template>('PATCH', `/templates/${enc(id)}`, patch)) };
    },
  }),
  tool({
    name: 'delete_template',
    title: 'Delete template',
    description: 'Remove a template from the library. Workouts already scheduled from it stay on the calendar.',
    input: z.object({ id: id('Template id (tpl_…)') }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id }, { api }) => {
      const t = await api.send<Template>('DELETE', `/templates/${enc(id)}`);
      return { deleted: { id: t.id, title: t.title } };
    },
  }),
  tool({
    name: 'save_workout_as_template',
    title: 'Save workout as template',
    description: 'Save a planned workout (steps, description, intensity, tags; key → "key" tag) into the library as a new template, optionally with a new title and a folder.',
    input: z.object({ workoutId: id('Workout id (wk_…)'), title: z.string().max(200).optional(), folder: z.string().max(80).optional() }),
    annotations: WRITE(),
    run: async ({ workoutId, ...body }, { api }) => ({ created: templateOut(await api.send<Template>('POST', `/templates/from-workout/${enc(workoutId)}`, clean(body))) }),
  }),
  tool({
    name: 'schedule_template',
    title: 'Schedule template on dates',
    description: 'Put a library template on the calendar on one or more dates (up to 60) in one call, optionally at a start time. Each becomes a planned workout linked to the template, with totals derived from the thresholds on its date.',
    input: z.object({ id: id('Template id (tpl_…)'), dates: z.array(date('Day')).min(1).max(60), startTime: hhmm.optional() }),
    annotations: WRITE(),
    run: async ({ id, dates, startTime }, { api }) => {
      const r = await api.send<{ workouts: PlannedWorkout[] }>('POST', `/templates/${enc(id)}/schedule`, clean({ dates, startTime }));
      return { created: r.workouts.map(workoutSummary) };
    },
  }),
  tool({
    name: 'install_starter_templates',
    title: 'Install starter templates',
    description: "Re-install the app's starter workout library (classic sessions per sport). Idempotent: templates that already exist are left as they are; returns how many were added.",
    input: z.object({}),
    annotations: WRITE({ idempotentHint: true }),
    run: async (_a, { api }) => {
      const r = await api.send<{ installed: number; templates: Template[] }>('POST', '/templates/seed-starter');
      return { installed: r.installed, libraryCount: r.templates.length };
    },
  }),

  // ── analysis ──
  tool({
    name: 'get_bests',
    title: 'Bests and race predictions',
    description:
      "Personal bests per time range for one sport: best efforts by distance (run / swim / row / walk / hike: 400 m, 1 km, mile, 5k, 10k … with time, pace, date and activity id), the peak power curve (bike / row), peak speed (run) and peak HR curves, plus threshold estimates from the last 90 days (FTP and critical power on the bike, threshold pace / CSS) — suggestions only, apply them with set_threshold. For running it adds race-time predictions (Riegel, from the nearest real best effort, with VDOT) for 5k, 10k, half and marathon per range. Ranges: 42d, 90d, 365d (any Nd), season (this year), last_season, all, a year (2025) or a month (2025-06). Answers \"what's my current 5k estimate?\" or \"fastest mile in 90 days\".",
    input: z.object({
      sport,
      ranges: z.array(z.string().regex(/^(\d{1,4}d|season|last_season|all|\d{4}|\d{4}-\d{2})$/, 'Use e.g. 42d, 90d, season, last_season, all, 2025, 2025-06')).min(1).max(13).default(['90d', 'season', 'all']),
      curves: z.boolean().default(false).describe('Include the full power / speed / HR curves (long); efforts and estimates are always included'),
    }),
    annotations: READ,
    run: async ({ sport: sp, ranges, curves }, { api }) => {
      const r = await api.get<PeaksResponse>('/trends/peaks', { sport: sp, ranges: ranges.join(',') });
      const effortOut = (e: EffortOut) => clean({ distanceM: e.distanceM, timeSec: round(e.timeSec, 1), time: clock(e.timeSec), pace: paceOf(e.distanceM / e.timeSec, sp), date: e.date, activityId: e.activityId });
      const curveOut = (pts: PeakPointOut[] | undefined, unit: 'W' | 'Bpm' | 'Mps') =>
        pts?.length ? pts.map((p) => clean({ durationSec: p.durationSec, [`value${unit}`]: round(p.value, unit === 'Mps' ? 3 : 0), pace: unit === 'Mps' ? paceOf(p.value, sp) : undefined, date: p.date, activityId: p.activityId })) : undefined;
      const KEY_DURATIONS = [5, 60, 300, 1200, 3600];
      return clean({
        sport: sp,
        today: r.today,
        ranges: r.ranges.map((x) => {
          const pred = sp === 'run' && x.efforts?.length ? predictRaces(x.efforts) : null;
          return clean({
            range: x.key,
            from: x.from,
            to: x.to,
            activities: x.activities,
            bestEfforts: x.efforts?.length ? x.efforts.map(effortOut) : undefined,
            keyPowersW: x.power?.length ? Object.fromEntries(x.power.filter((p) => KEY_DURATIONS.includes(p.durationSec)).map((p) => [`${p.durationSec}s`, round(p.value)])) : undefined,
            powerCurve: curves ? curveOut(x.power, 'W') : undefined,
            speedCurve: curves ? curveOut(x.speed, 'Mps') : undefined,
            hrCurve: curves ? curveOut(x.hr, 'Bpm') : undefined,
            racePredictions: pred
              ? {
                  vdot: round(pred.vdot, 1),
                  vdotBasis: effortOut(pred.vdotBasis),
                  predictions: pred.predictions.map((p) => ({
                    race: RACE_LABEL[p.distanceM] ?? `${p.distanceM} m`,
                    distanceM: p.distanceM,
                    timeSec: Math.round(p.timeSec),
                    time: clock(p.timeSec),
                    pace: paceOf(p.distanceM / p.timeSec, 'run'),
                    basedOn: `${p.basis.distanceM} m in ${clock(p.basis.timeSec)} on ${p.basis.date}`,
                  })),
                }
              : undefined,
          });
        }),
        estimates: Object.keys(r.estimate).length
          ? clean({
              ftp: r.estimate.ftp,
              criticalPower: r.estimate.criticalPower,
              thresholds: r.estimate.thresholds?.map((t) => clean({ ...t, pace: t.kind === 'run_threshold' ? paceOf(t.value, 'run') : t.kind === 'swim_css' ? paceOf(t.value, 'swim') : undefined })),
            })
          : undefined,
        note: sp === 'run' ? 'Race predictions extrapolate from real best efforts (Riegel); they assume race-specific training and a rested race day.' : undefined,
      });
    },
  }),
  tool({
    name: 'get_sport_trend',
    title: 'Per-sport trend',
    description:
      "Week-by-week development of one sport over the last `weeks` (default 26): sessions, time (s), distance (m), load, elevation, efficiency factor (output per heartbeat), aerobic decoupling % (sessions ≥ 1 h; < 5 % = good aerobic durability), output at a reference heart rate (refHrBpm, default 85 % of LTHR — power W for bike/row, speed m/s plus pace for run) and swim SWOLF / strength volume. Rising efficiency / pace-at-reference-HR with stable decoupling is the clearest \"getting fitter\" signal (e.g. while losing weight). includeActivities adds the per-activity points.",
    input: z.object({
      sport,
      weeks: z.number().int().min(1).max(104).default(26),
      refHrBpm: z.number().int().min(60).max(220).optional().describe('Reference heart rate (default 85 % of LTHR, or 140)'),
      includeActivities: z.boolean().default(false),
    }),
    annotations: READ,
    run: async ({ sport: sp, weeks, refHrBpm, includeActivities }, { api }) => {
      const r = await api.get<{
        sport: Sport;
        from: string;
        to: string;
        refHr: number;
        outputUnit: 'W' | 'm/s';
        weeks: { isoWeek: string; startDate: string; count: number; durationSec: number; distanceM: number; load: number; elevationGainM: number; efficiency: number | null; decouplingPct: number | null; outputAtRefHr: number | null; avgSwolf: number | null; volumeKg: number | null }[];
        points: { activityId: string; date: string; durationSec: number; distanceM?: number; load: number; efficiency?: number; decouplingPct?: number; outputAtRefHr?: number; avgSwolf?: number; volumeKg?: number; isKey: boolean }[];
      }>(`/trends/sport/${sp}`, clean({ weeks, refHr: refHrBpm }));
      const power = r.outputUnit === 'W';
      const atRef = (v: number | null | undefined) => (v == null ? {} : power ? { powerAtRefHrW: round(v) } : { speedAtRefHrMps: round(v, 3), paceAtRefHr: paceOf(v, sp) });
      return clean({
        sport: r.sport,
        from: r.from,
        to: r.to,
        refHrBpm: r.refHr,
        weeks: r.weeks.map((w) =>
          clean({
            startDate: w.startDate,
            isoWeek: w.isoWeek,
            count: w.count,
            durationSec: w.durationSec,
            distanceM: w.distanceM || undefined,
            load: w.load,
            elevationGainM: w.elevationGainM || undefined,
            efficiency: w.efficiency,
            decouplingPct: w.decouplingPct,
            ...atRef(w.outputAtRefHr),
            avgSwolf: w.avgSwolf,
            volumeKg: w.volumeKg || undefined,
          }),
        ),
        activities: includeActivities
          ? r.points.slice(-200).map((p) => clean({ ...p, load: round(p.load), efficiency: round(p.efficiency, 4), outputAtRefHr: undefined, ...atRef(p.outputAtRefHr), isKey: p.isKey || undefined }))
          : undefined,
      });
    },
  }),
  tool({
    name: 'get_week_review',
    title: 'Weekly review',
    description:
      "The full review of one training week (give any date in it; weeks follow the athlete's week start), as on the web week page and iPhone week review: planned vs done totals and compliance vs the previous week, every day (workouts with compliance, activities, markers, day note, check-in), key sessions and how they went, highlights (longest session, biggest load session and day, new personal bests vs all earlier history), wellness averages vs the previous week (HRV vs baseline, sleep, resting HR, weight change, feel), events that week, the week note, and a preview of next week (totals, number of sessions and key sessions). Ideal for a Sunday \"review this week and plan the next\" routine.",
    input: z.object({ date: date('Any day in the week').optional() }),
    annotations: READ,
    run: async ({ date: d }, { api }) => {
      const [ws, day] = await Promise.all([weekStartOf(api), d ? Promise.resolve(d) : today(api)]);
      const isoWeek = isoWeekOf(day, ws);
      const r = await api.get<WeekReview>(`/weeks/${isoWeek}`);
      const days = r.days
        .map((x) =>
          clean({
            date: x.date,
            workouts: x.workouts.length ? x.workouts.map(workoutSummary) : undefined,
            activities: x.activities.length ? x.activities.map(activitySummary) : undefined,
            markers: x.markers.length ? x.markers.map(markerOut) : undefined,
            note: x.note?.body,
            checkIn: x.wellness && (x.wellness.feel || x.wellness.soreness || x.wellness.note) ? clean({ feel: x.wellness.feel, soreness: x.wellness.soreness, note: x.wellness.note }) : undefined,
          }),
        )
        .filter((x) => Object.keys(x).length > 1);
      return clean({
        isoWeek: r.isoWeek,
        startDate: isoWeekStart(r.isoWeek, ws),
        summary: weekSummary(r.summary),
        previousWeek: weekSummary(r.previous),
        days,
        keySessions: r.keySessions.map((k) => clean({ workout: workoutSummary(k.workout), activity: k.activity ? activitySummary(k.activity) : undefined, compliance: compliance(k.compliance) })),
        highlights: clean({
          longest: r.highlights.longest ? activitySummary(r.highlights.longest) : undefined,
          biggestLoad: r.highlights.biggestLoad ? activitySummary(r.highlights.biggestLoad) : undefined,
          biggestLoadDay: r.highlights.biggestLoadDay ?? undefined,
          newBests: r.highlights.newBests.length ? r.highlights.newBests.map(newBestOut) : undefined,
        }),
        wellness: wellnessSummaryOut(r.wellness),
        previousWellness: wellnessSummaryOut(r.previousWellness),
        events: r.events.length ? r.events.map(eventOut) : undefined,
        note: r.note ? clean({ body: r.note.body || undefined, targetHours: r.note.targetHours, targetLoad: r.note.targetLoad }) : undefined,
        nextWeek: clean({ ...weekSummary(r.next.summary), workoutCount: r.next.workoutCount, keyCount: r.next.keyCount }),
      });
    },
  }),
  tool({
    name: 'get_intensity_distribution',
    title: 'Intensity distribution',
    description:
      'Time spent easy / moderate / hard per week over the last `weeks` (default 12) and in total, with percentages and the distribution model it resembles (polarized, pyramidal, threshold…), plus time in each HR / power / pace zone per sport. Use it to check that most running stays easy.',
    input: z.object({ weeks: z.number().int().min(1).max(104).default(12) }),
    annotations: READ,
    run: async ({ weeks }, { api }) => {
      type Split = { easy: number; moderate: number; hard: number; pct: unknown; distribution: unknown };
      const r = await api.get<{ weeks: (Split & { isoWeek: string; startDate: string })[]; total: Split; bySport: { sport: Sport; seconds: number; hr?: unknown[]; power?: unknown[]; pace?: unknown[] }[] }>('/trends/intensity', { weeks });
      const split = (s: Split) => clean({ easySec: s.easy, moderateSec: s.moderate, hardSec: s.hard, pct: s.pct, distribution: s.distribution });
      return {
        weeks: r.weeks.map((w) => clean({ startDate: w.startDate, isoWeek: w.isoWeek, ...split(w) })),
        total: split(r.total),
        bySport: r.bySport.map((s) => clean({ sport: s.sport, seconds: s.seconds, hrZones: s.hr, powerZones: s.power, paceZones: s.pace })),
      };
    },
  }),
  tool({
    name: 'get_consistency',
    title: 'Consistency and streaks',
    description: 'Training consistency over the last `days` (default 90): active days, current and longest day streak, current and longest streak of weeks with ≥ 1 and ≥ 3 sessions, days since the last rest day, and (with includeDays) every active day with its load, time and session count.',
    input: z.object({ days: z.number().int().min(7).max(1100).default(90), includeDays: z.boolean().default(false) }),
    annotations: READ,
    run: async ({ days, includeDays }, { api }) => {
      const r = await api.get<{ from: string; to: string; days: { date: string; load: number; durationSec: number; count: number; key: boolean }[]; streaks: Record<string, number> }>('/trends/consistency', { days });
      const active = r.days.filter((x) => x.count > 0);
      return clean({
        from: r.from,
        to: r.to,
        activeDays: active.length,
        sessions: active.reduce((a, x) => a + x.count, 0),
        streaks: r.streaks,
        days: includeDays ? active.map((x) => clean({ date: x.date, load: x.load, durationSec: x.durationSec, sessions: x.count, key: x.key || undefined })) : undefined,
      });
    },
  }),
  tool({
    name: 'compare_periods',
    title: 'Compare periods',
    description: 'Compare training totals (sessions, time, distance, load, elevation; overall and per sport) of two periods with the relative change (a vs b, 0.1 = +10 %). Presets: week (this week so far vs last week), 4w (last 28 days vs the 28 before), ytd (year to date vs the same span last year); or give explicit ranges a and b.',
    input: z.object({
      preset: z.enum(['week', '4w', 'ytd']).default('week'),
      a: z.object({ from: date('First day'), to: date('Last day') }).optional().describe('Period A (overrides the preset; needs b)'),
      b: z.object({ from: date('First day'), to: date('Last day') }).optional().describe('Period B to compare against'),
    }),
    annotations: READ,
    run: async ({ preset, a, b }, { api }) => {
      if (!!a !== !!b) throw new ToolError('Give both a and b, or neither (preset)');
      if (a && b) {
        span(a.from, a.to, 3 * 366);
        span(b.from, b.to, 3 * 366);
      }
      return api.get('/trends/compare', a && b ? { a: `${a.from}..${a.to}`, b: `${b.from}..${b.to}` } : { preset });
    },
  }),
  tool({
    name: 'get_threshold_suggestions',
    title: 'Threshold suggestions',
    description:
      'Thresholds estimated from recent training (last 90 days of best efforts / power and HR curves, observed max HR, resting HR from wellness): FTP, run threshold pace, swim CSS, row threshold, LTHR, max and resting HR — each with its basis and the current value for comparison. Suggestions only: confirm with the athlete, then save with set_threshold. The dated history is in get_thresholds.',
    input: z.object({}),
    annotations: READ,
    run: async (_a, { api }) => {
      const r = await api.get<{ today: string; suggestions: { kind: string; sport: string; value: number; basis: string; current?: number }[] }>('/trends/thresholds');
      const pace = (kind: string, v?: number) => (v === undefined ? undefined : kind === 'run_threshold' ? paceOf(v, 'run') : kind === 'swim_css' ? paceOf(v, 'swim') : undefined);
      return {
        today: r.today,
        suggestions: r.suggestions.map((s) => clean({ ...s, pace: pace(s.kind, s.value), currentPace: pace(s.kind, s.current) })),
      };
    },
  }),
  tool({
    name: 'delete_threshold',
    title: 'Delete threshold entry',
    description: 'Delete one dated threshold entry (ids from get_thresholds history), e.g. a wrong FTP or a bad value imported from Garmin. Metrics from its date on are recomputed in the background with the remaining entries.',
    input: z.object({ id: id('Threshold entry id') }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id }, { api }) => {
      const t = await api.send<{ id: string; kind: string; sport: string; value: number; effectiveFrom: string }>('DELETE', `/thresholds/${enc(id)}`);
      return { deleted: clean({ id: t.id, kind: t.kind, sport: t.sport, value: t.value, effectiveFrom: t.effectiveFrom }), note: 'Metrics from effectiveFrom on are being recomputed in the background.' };
    },
  }),

  // ── journal ──
  tool({
    name: 'search_journal',
    title: 'Search journal',
    description:
      "The athlete's journal, newest first: day notes, week notes / reflections, pre-workout notes and post-activity notes (with RPE and feel). Filter by words (`q`, all must match) and `types`; paginate with nextCursor. Use it to find patterns over time (\"when did the calf niggle start?\", \"how did long runs feel last month?\").",
    input: z.object({
      q: z.string().max(200).optional().describe('Words to search for (all must match)'),
      types: z.array(z.enum(['day', 'week', 'workout_pre', 'activity_post'])).min(1).max(4).optional().describe('Entry kinds (default all)'),
      limit: z.number().int().min(1).max(100).default(30),
      cursor: z.string().max(500).optional().describe('nextCursor from a previous call'),
    }),
    annotations: READ,
    run: async ({ q, types, limit, cursor }, { api }) => {
      const r = await api.get<{ items: { type: string; date: string; title: string; body: string; ref: string; sport?: Sport; rpe?: number; feel?: number }[]; nextCursor: string | null }>(
        '/journal',
        clean({ q, type: types?.join(','), limit, cursor }),
      );
      const refName: Record<string, string> = { day: 'date', week: 'isoWeek', workout_pre: 'workoutId', activity_post: 'activityId' };
      return clean({
        entries: r.items.map((i) => clean({ type: i.type, date: i.date, title: i.title, body: i.body, [refName[i.type] ?? 'ref']: i.ref, sport: i.sport, rpe: i.rpe, feel: i.feel })),
        nextCursor: r.nextCursor,
      });
    },
  }),

  // ── profile ──
  tool({
    name: 'update_profile',
    title: 'Update profile',
    description:
      "Change the athlete's profile settings: name, sex, birthYear (used for default HR zones), units preference (display only; tools stay metric), weekStart (monday | sunday — changes how every week is grouped), IANA timezone (defines \"today\"), and garminAutoPushDays (how many days ahead planned workouts are sent to the watch, 0–30). Only the fields you pass change. Goals are set with set_athlete_goals, the weight goal with set_weight_goal; app appearance is left to the athlete.",
    input: z.object({
      name: z.string().max(100).optional(),
      sex: z.enum(['male', 'female', 'unspecified']).optional(),
      birthYear: z.number().int().min(1900).max(2100).optional(),
      units: z.enum(['metric', 'imperial']).optional(),
      weekStart: z.enum(['monday', 'sunday']).optional(),
      timezone: z.string().min(1).max(64).optional().describe('IANA zone, e.g. "Europe/Berlin"'),
      garminAutoPushDays: z.number().int().min(0).max(30).optional(),
    }),
    annotations: WRITE({ idempotentHint: true }),
    run: async (patch, { api }) => {
      const body = defined(patch);
      if (!Object.keys(body).length) throw new ToolError('Nothing to change: pass at least one field');
      const s = await api.send<Settings>('PATCH', '/settings', body);
      return {
        profile: clean({ name: s.name || undefined, sex: s.sex, birthYear: s.birthYear, units: s.units, weekStart: s.weekStart, timezone: s.timezone, garminAutoPushDays: s.garminAutoPushDays }),
      };
    },
  }),

  // ── gear ──
  tool({
    name: 'list_gear',
    title: 'List gear',
    description:
      'Shoes, bikes and other kit with their mileage: total distance (m and km, including what was on it before tracking), moving time, activity count, last used, retirement distance with remaining distance and wear state (ok · soon ≥ 90 % · due), the sports it is the default for, and retired items. Running shoes are usually retired around 600–800 km. Pass activityId to get only the gear used on that activity.',
    input: z.object({ activityId: z.string().min(1).max(100).optional().describe('Only the gear of this activity (act_…)'), includeRetired: z.boolean().default(true) }),
    annotations: READ,
    run: async ({ activityId, includeRetired }, { api }) => {
      const list = await api.get<GearSummary[]>(activityId ? `/activities/${enc(activityId)}/gear` : '/gear');
      return { gear: list.filter((g) => includeRetired || !g.retired).map(gearOut) };
    },
  }),
  tool({
    name: 'create_gear',
    title: 'Add gear',
    description:
      'Add shoes, a bike or other kit. defaultSports: new activities of these sports get it automatically (for shoes and bikes one default per sport — it takes over from the previous default). startDistanceM = distance already on it; startDate = first day in use; retireAtM = distance at which it is due (e.g. 700000 for 700 km shoes). Use backfill_gear afterwards to attach past activities.',
    input: z.object({
      name: z.string().min(1).max(80),
      kind: z.enum(GEAR_KINDS).describe('shoes | bike | other'),
      brand: z.string().max(80).optional(),
      model: z.string().max(80).optional(),
      defaultSports: z.array(sport).max(SPORTS.length).optional(),
      startDistanceM: z.number().min(0).max(1e8).optional(),
      startDate: date('First day in use').optional(),
      retireAtM: z.number().positive().max(1e8).optional().describe('Retirement distance (m)'),
      notes: z.string().max(2000).optional(),
    }),
    annotations: WRITE(),
    run: async (body, { api }) => ({ created: gearOut(await api.send<GearSummary>('POST', '/gear', defined(body))) }),
  }),
  tool({
    name: 'update_gear',
    title: 'Update / retire gear',
    description: 'Change gear details, its default sports or retirement distance, or retire it (retired: true, retiredOn default today — it stops being anyone\'s default) / bring it back (retired: false). Only the fields you pass change; null clears brand, model, startDate, retireAtM and notes.',
    input: z.object({
      id: id('Gear id (gear_…)'),
      name: z.string().min(1).max(80).optional(),
      kind: z.enum(GEAR_KINDS).optional(),
      brand: z.string().max(80).nullable().optional(),
      model: z.string().max(80).nullable().optional(),
      defaultSports: z.array(sport).max(SPORTS.length).optional().describe('Replaces the default sports ([] = none)'),
      startDistanceM: z.number().min(0).max(1e8).optional(),
      startDate: date('First day in use').nullable().optional(),
      retireAtM: z.number().positive().max(1e8).nullable().optional(),
      retired: z.boolean().optional(),
      retiredOn: date('Retirement day').optional(),
      notes: z.string().max(2000).nullable().optional(),
    }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id, ...patch }, { api }) => {
      const body = defined(patch);
      if (!Object.keys(body).length) throw new ToolError('Nothing to change: pass at least one field');
      return { updated: gearOut(await api.send<GearSummary>('PATCH', `/gear/${enc(id)}`, body)) };
    },
  }),
  tool({
    name: 'delete_gear',
    title: 'Delete gear',
    description: 'Permanently delete a gear item and its links to activities. To keep its mileage history, retire it with update_gear instead.',
    input: z.object({ id: id('Gear id (gear_…)') }),
    annotations: WRITE({ destructiveHint: true, idempotentHint: true }),
    run: async ({ id }, { api }) => {
      const r = await api.send<{ gear: { id: string; name: string }; activityIds: string[] }>('DELETE', `/gear/${enc(id)}`);
      return { deleted: { id: r.gear.id, name: r.gear.name }, unlinkedActivities: r.activityIds.length };
    },
  }),
  tool({
    name: 'backfill_gear',
    title: 'Attach gear to past activities',
    description: "Link a gear item to past activities of its default sports (from its startDate, or `from`, up to today) that have no gear of that kind yet — e.g. after adding the shoes the athlete has been running in. Returns how many activities were linked and the new totals.",
    input: z.object({ id: id('Gear id (gear_…)'), from: date('Earliest activity day').optional() }),
    annotations: WRITE({ idempotentHint: true }),
    run: async ({ id, from }, { api }) => {
      const r = await api.send<{ linked: number; gear: GearSummary }>('POST', `/gear/${enc(id)}/backfill`, clean({ from }));
      return { linked: r.linked, gear: gearOut(r.gear) };
    },
  }),
  tool({
    name: 'set_activity_gear',
    title: 'Set gear on activity',
    description: 'Attach a gear item to an activity (e.g. the run was done in the race shoes, not the default pair), or detach it with remove: true. Returns the gear on the activity afterwards.',
    input: z.object({ activityId: id('Activity id (act_…)'), gearId: id('Gear id (gear_…)'), remove: z.boolean().default(false) }),
    annotations: WRITE({ idempotentHint: true }),
    run: async ({ activityId, gearId, remove }, { api }) => {
      const list = await api.send<GearSummary[]>(remove ? 'DELETE' : 'POST', `/activities/${enc(activityId)}/gear/${enc(gearId)}`);
      return { activityId, gear: list.map(gearOut) };
    },
  }),

  // ── sync ──
  tool({
    name: 'get_sync_log',
    title: 'Garmin sync log',
    description:
      'Recent Garmin sync log entries, newest first: when each pull of activities / wellness, workout push, backfill, auth check or recompute ran, its status (ok / error / running), summary, error detail and duration. Use it to answer "why didn\'t my run show up?" or "did the workout reach my watch?". Filter by kind / status; paginate with nextCursor.',
    input: z.object({
      limit: z.number().int().min(1).max(200).default(20),
      kind: SyncLogEntry.shape.kind.optional(),
      status: SyncLogEntry.shape.status.optional(),
      cursor: z.string().max(200).optional(),
    }),
    annotations: READ,
    run: async (q, { api }) => {
      const r = await api.get<{ entries: SyncLogEntry[]; nextCursor?: string }>('/sync/log', clean(q));
      return clean({ entries: r.entries.map((e) => clean({ ...e })), nextCursor: r.nextCursor });
    },
  }),
];
