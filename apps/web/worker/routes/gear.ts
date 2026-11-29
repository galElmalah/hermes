/**
 * Gear (shoes, bikes, other kit) and the gear an activity used.
 *
 *   GET    /gear                         → GearSummary[] (active first, then retired)
 *   POST   /gear                         → 201 GearSummary
 *   POST   /gear/restore                 → 201 GearSummary   (undo of a delete: { gear, activityIds })
 *   GET    /gear/:id                     → GearSummary
 *   PATCH  /gear/:id                     → GearSummary       (GearPatch; null clears)
 *   DELETE /gear/:id                     → { gear, activityIds }
 *   POST   /gear/:id/backfill {from?}    → { linked, gear }  (link past activities of its default sports)
 *   GET    /activities/:id/gear          → GearSummary[]
 *   POST   /activities/:id/gear/:gearId  → GearSummary[]     (the activity's gear afterwards)
 *   DELETE /activities/:id/gear/:gearId  → GearSummary[]
 *
 * Shoes and bikes have at most one active default per sport: giving one the sport takes it off the
 * previous default (core releasedDefaults). New activities get their sport's defaults on ingest
 * (services/ingest.ts → db/gear.defaultGearStmts).
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { Gear, GearInput, GearPatch, LocalDate, type GearSummary, type Sport } from '@cadence/core/domain';
import { EXCLUSIVE_GEAR_KINDS, releasedDefaults } from '@cadence/core/metrics';
import type { AppEnv } from '../env';
import { badRequest, notFound } from '../lib/http';
import { newId, nowIso } from '../lib/ids';
import { first } from '../db/sql';
import { backfillGear, deleteGear, gearIdsForActivity, getGear, linkGear, listGear, putGear, relinkGear, summarize, unlinkGear } from '../db/gear';
import { getToday, validate } from '../services/context';

const unique = (sports: readonly Sport[] | undefined): Sport[] => [...new Set(sports ?? [])];

async function mustGet(db: D1Database, id: string): Promise<Gear> {
  const g = await getGear(db, id);
  if (!g) throw notFound('Gear');
  return g;
}

async function summary(db: D1Database, g: Gear): Promise<GearSummary> {
  return (await summarize(db, [g]))[0];
}

/** Save `g` and take its default sports off the other active shoes/bikes. */
async function save(db: D1Database, g: Gear): Promise<void> {
  const others = EXCLUSIVE_GEAR_KINDS.includes(g.kind) && !g.retired && g.defaultSports.length ? await listGear(db) : [];
  const now = g.updatedAt;
  const released = releasedDefaults(others, g, g.defaultSports).map((r) => ({ ...others.find((o) => o.id === r.id)!, defaultSports: r.defaultSports, updatedAt: now }));
  await putGear(db, [g, ...released]);
}

async function activityGear(db: D1Database, activityId: string): Promise<GearSummary[]> {
  const ids = await gearIdsForActivity(db, activityId);
  const items = await listGear(db, { ids });
  const order = new Map(ids.map((id, i) => [id, i]));
  return summarize(db, items.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)));
}

async function mustHaveActivity(db: D1Database, id: string): Promise<void> {
  const a = await first(db, 'SELECT id FROM activities WHERE id = ? AND deleted_at IS NULL', id);
  if (!a) throw notFound('Activity');
}

const trimmed = (s: string | undefined | null): string | undefined => (s == null ? undefined : s.trim() || undefined);

/** Mounted at /api — define full paths here (see docs/ARCHITECTURE.md → API surface). */
export const gearRoutes = new Hono<AppEnv>()
  .get('/gear', async (c) => c.json(await summarize(c.env.DB, await listGear(c.env.DB))))
  .post('/gear', validate('json', GearInput), async (c) => {
    const input = c.req.valid('json');
    const name = input.name.trim();
    if (!name) throw badRequest('Give the gear a name', 'validation');
    const now = nowIso();
    const g: Gear = {
      id: newId('gear'),
      name,
      kind: input.kind,
      defaultSports: unique(input.defaultSports),
      startDistanceM: input.startDistanceM ?? 0,
      retired: false,
      createdAt: now,
      updatedAt: now,
    };
    const brand = trimmed(input.brand);
    const model = trimmed(input.model);
    const notes = trimmed(input.notes);
    if (brand) g.brand = brand;
    if (model) g.model = model;
    if (input.startDate) g.startDate = input.startDate;
    if (input.retireAtM) g.retireAtM = input.retireAtM;
    if (notes) g.notes = notes;
    await save(c.env.DB, g);
    return c.json(await summary(c.env.DB, g), 201);
  })
  .post('/gear/restore', validate('json', z.object({ gear: Gear, activityIds: z.array(z.string()).max(5000).default([]) })), async (c) => {
    const { gear, activityIds } = c.req.valid('json');
    await putGear(c.env.DB, [gear]);
    await relinkGear(c.env.DB, gear.id, activityIds);
    return c.json(await summary(c.env.DB, gear), 201);
  })
  .get('/gear/:id', async (c) => c.json(await summary(c.env.DB, await mustGet(c.env.DB, c.req.param('id')))))
  .patch('/gear/:id', validate('json', GearPatch), async (c) => {
    const db = c.env.DB;
    const cur = await mustGet(db, c.req.param('id'));
    const patch = c.req.valid('json');
    const next: Record<string, unknown> = { ...cur };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      if (v === null) delete next[k];
      else next[k] = typeof v === 'string' && k !== 'startDate' && k !== 'retiredOn' && k !== 'kind' ? v.trim() : v;
    }
    for (const k of ['brand', 'model', 'notes'] as const) if (next[k] === '') delete next[k];
    if (next.name === '') throw badRequest('Give the gear a name', 'validation');
    const g = next as unknown as Gear;
    g.defaultSports = unique(g.defaultSports);
    if (patch.retired === true && !cur.retired) g.retiredOn = patch.retiredOn ?? (await getToday(c.env));
    if (patch.retired === false) {
      delete g.retiredOn;
      // Back in use: it does not take its old sports back from the item that replaced it.
      if (cur.retired && patch.defaultSports === undefined && EXCLUSIVE_GEAR_KINDS.includes(g.kind)) {
        const taken = new Set((await listGear(db)).filter((o) => o.id !== g.id && o.kind === g.kind && !o.retired).flatMap((o) => o.defaultSports));
        g.defaultSports = g.defaultSports.filter((s) => !taken.has(s));
      }
    }
    if (!g.retired) delete g.retiredOn;
    g.updatedAt = nowIso();
    await save(db, g);
    return c.json(await summary(db, g));
  })
  .delete('/gear/:id', async (c) => {
    const g = await mustGet(c.env.DB, c.req.param('id'));
    const activityIds = await deleteGear(c.env.DB, g.id);
    return c.json({ gear: g, activityIds });
  })
  .post('/gear/:id/backfill', validate('json', z.object({ from: LocalDate.optional() }).optional()), async (c) => {
    const db = c.env.DB;
    const g = await mustGet(db, c.req.param('id'));
    if (!g.defaultSports.length) throw badRequest('Pick the sports this gear is the default for first', 'validation');
    const linked = await backfillGear(db, g, { from: c.req.valid('json')?.from, to: await getToday(c.env) });
    return c.json({ linked, gear: await summary(db, g) });
  })
  .get('/activities/:id/gear', async (c) => {
    await mustHaveActivity(c.env.DB, c.req.param('id'));
    return c.json(await activityGear(c.env.DB, c.req.param('id')));
  })
  .post('/activities/:id/gear/:gearId', async (c) => {
    const { id, gearId } = c.req.param();
    await mustHaveActivity(c.env.DB, id);
    await mustGet(c.env.DB, gearId);
    await linkGear(c.env.DB, id, gearId);
    return c.json(await activityGear(c.env.DB, id));
  })
  .delete('/activities/:id/gear/:gearId', async (c) => {
    const { id, gearId } = c.req.param();
    await mustHaveActivity(c.env.DB, id);
    await unlinkGear(c.env.DB, id, gearId);
    return c.json(await activityGear(c.env.DB, id));
  });
