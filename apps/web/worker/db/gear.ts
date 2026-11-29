/**
 * Gear repository: `gear` rows ↔ domain Gear, activity links (`activity_gear`) and totals derived on
 * read from the linked, not-deleted activities (a few hundred rows at most — never stored).
 */
import type { Gear, GearKind, GearSummary, GearTotals, LocalDate, Sport } from '@cadence/core/domain';
import { EXCLUSIVE_GEAR_KINDS, defaultGearFor, gearWear } from '@cadence/core/metrics';
import { addDays } from '@cadence/core/time';
import { nowIso } from '../lib/ids';
import { all, bindValue, chunk, compact, first, parseJson, placeholders, run } from './sql';

interface GearRow {
  id: string;
  name: string;
  kind: string;
  brand: string | null;
  model: string | null;
  default_sports: string;
  start_distance_m: number;
  start_date: string | null;
  retire_at_m: number | null;
  retired: number;
  retired_on: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export function gearFromRow(r: GearRow): Gear {
  return compact({
    id: r.id,
    name: r.name,
    kind: r.kind as GearKind,
    brand: r.brand ?? undefined,
    model: r.model ?? undefined,
    defaultSports: parseJson<Sport[]>(r.default_sports, []),
    startDistanceM: r.start_distance_m ?? 0,
    startDate: r.start_date ?? undefined,
    retireAtM: r.retire_at_m ?? undefined,
    retired: r.retired === 1,
    retiredOn: r.retired_on ?? undefined,
    notes: r.notes ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  } as Record<string, unknown>) as unknown as Gear;
}

const COLS = [
  'id',
  'name',
  'kind',
  'brand',
  'model',
  'default_sports',
  'start_distance_m',
  'start_date',
  'retire_at_m',
  'retired',
  'retired_on',
  'notes',
  'created_at',
  'updated_at',
] as const;

function values(g: Gear): unknown[] {
  const v: Record<(typeof COLS)[number], unknown> = {
    id: g.id,
    name: g.name,
    kind: g.kind,
    brand: g.brand,
    model: g.model,
    default_sports: g.defaultSports ?? [],
    start_distance_m: g.startDistanceM ?? 0,
    start_date: g.startDate,
    retire_at_m: g.retireAtM,
    retired: g.retired,
    retired_on: g.retiredOn,
    notes: g.notes,
    created_at: g.createdAt,
    updated_at: g.updatedAt,
  };
  return COLS.map((c) => bindValue(v[c]));
}

/** An upsert, never INSERT OR REPLACE: a REPLACE deletes the row first and would cascade to activity_gear. */
const UPSERT_SQL = `INSERT INTO gear (${COLS.join(', ')}) VALUES (${placeholders(COLS.length)})
  ON CONFLICT(id) DO UPDATE SET ${COLS.filter((c) => c !== 'id' && c !== 'created_at').map((c) => `${c} = excluded.${c}`).join(', ')}`;

export const putGearStmt = (db: D1Database, g: Gear): D1PreparedStatement => db.prepare(UPSERT_SQL).bind(...values(g));

/** Insert or update verbatim (ids included); activity links are kept. */
export async function putGear(db: D1Database, items: Gear[]): Promise<void> {
  for (const part of chunk(items, 50)) if (part.length) await db.batch(part.map((g) => putGearStmt(db, g)));
}

/** Active items first (shoes, bikes, other; then name), retired ones after (most recently retired first). */
export async function listGear(db: D1Database, q: { ids?: string[] } = {}): Promise<Gear[]> {
  if (q.ids && !q.ids.length) return [];
  const ids = q.ids?.slice(0, 90);
  const rows = await all<GearRow>(
    db,
    `SELECT * FROM gear${ids ? ` WHERE id IN (${placeholders(ids.length)})` : ''}
     ORDER BY retired, CASE WHEN retired = 1 THEN coalesce(retired_on, '') END DESC,
              CASE kind WHEN 'shoes' THEN 0 WHEN 'bike' THEN 1 ELSE 2 END, lower(name), id`,
    ...(ids ?? []),
  );
  return rows.map(gearFromRow);
}

export async function getGear(db: D1Database, id: string): Promise<Gear | null> {
  const r = await first<GearRow>(db, 'SELECT * FROM gear WHERE id = ?', id);
  return r ? gearFromRow(r) : null;
}

/** Deletes the item and its activity links; returns the ids of the activities it was linked to (for undo). */
export async function deleteGear(db: D1Database, id: string): Promise<string[]> {
  const links = await all<{ activity_id: string }>(db, 'SELECT activity_id FROM activity_gear WHERE gear_id = ? ORDER BY activity_id', id);
  await db.batch([db.prepare('DELETE FROM activity_gear WHERE gear_id = ?').bind(id), db.prepare('DELETE FROM gear WHERE id = ?').bind(id)]);
  return links.map((l) => l.activity_id);
}

// ───────────────────────────── totals ─────────────────────────────

interface TotalsRow {
  gear_id: string;
  n: number;
  distance_m: number | null;
  moving_sec: number | null;
  last_used: string | null;
}

const TOTALS_SQL = `SELECT ag.gear_id AS gear_id, COUNT(a.id) AS n, SUM(coalesce(a.distance_m, 0)) AS distance_m,
  SUM(CASE WHEN a.moving_sec > 0 THEN a.moving_sec ELSE a.duration_sec END) AS moving_sec, MAX(a.local_date) AS last_used
  FROM activity_gear ag JOIN activities a ON a.id = ag.activity_id AND a.deleted_at IS NULL`;

export async function gearTotals(db: D1Database, ids?: string[]): Promise<Map<string, Omit<GearTotals, 'distanceM'> & { activityDistanceM: number }>> {
  const out = new Map<string, Omit<GearTotals, 'distanceM'> & { activityDistanceM: number }>();
  const parts = ids ? chunk(ids, 90) : [undefined];
  for (const part of parts) {
    if (part && !part.length) continue;
    const rows = await all<TotalsRow>(
      db,
      `${TOTALS_SQL}${part ? ` WHERE ag.gear_id IN (${placeholders(part.length)})` : ''} GROUP BY ag.gear_id`,
      ...(part ?? []),
    );
    for (const r of rows) {
      out.set(
        r.gear_id,
        compact({ activityCount: r.n, activityDistanceM: r.distance_m ?? 0, movingSec: Math.round(r.moving_sec ?? 0), lastUsed: r.last_used ?? undefined }) as Omit<GearTotals, 'distanceM'> & {
          activityDistanceM: number;
        },
      );
    }
  }
  return out;
}

/** Gear with totals and wear. */
export async function summarize(db: D1Database, items: Gear[]): Promise<GearSummary[]> {
  if (!items.length) return [];
  const totals = await gearTotals(
    db,
    items.map((g) => g.id),
  );
  return items.map((g) => {
    const t = totals.get(g.id);
    const distanceM = Math.round((g.startDistanceM ?? 0) + (t?.activityDistanceM ?? 0));
    const out: GearSummary = {
      ...g,
      totals: { distanceM, movingSec: t?.movingSec ?? 0, activityCount: t?.activityCount ?? 0, ...(t?.lastUsed ? { lastUsed: t.lastUsed } : {}) },
      wear: gearWear(g, distanceM),
    };
    return out;
  });
}

// ───────────────────────────── activity links ─────────────────────────────

export async function gearIdsForActivity(db: D1Database, activityId: string): Promise<string[]> {
  const rows = await all<{ gear_id: string }>(db, 'SELECT gear_id FROM activity_gear WHERE activity_id = ? ORDER BY created_at, gear_id', activityId);
  return rows.map((r) => r.gear_id);
}

export const linkStmt = (db: D1Database, activityId: string, gearId: string, source: 'manual' | 'default', at = nowIso()): D1PreparedStatement =>
  db.prepare('INSERT OR IGNORE INTO activity_gear (activity_id, gear_id, source, created_at) VALUES (?, ?, ?, ?)').bind(activityId, gearId, source, at);

export async function linkGear(db: D1Database, activityId: string, gearId: string): Promise<void> {
  await linkStmt(db, activityId, gearId, 'manual').run();
}

export async function unlinkGear(db: D1Database, activityId: string, gearId: string): Promise<void> {
  await run(db, 'DELETE FROM activity_gear WHERE activity_id = ? AND gear_id = ?', activityId, gearId);
}

/** Re-link a deleted item to activities that still exist (undo of a delete). */
export async function relinkGear(db: D1Database, gearId: string, activityIds: string[]): Promise<number> {
  let n = 0;
  for (const part of chunk([...new Set(activityIds)], 90)) {
    const existing = await all<{ id: string }>(db, `SELECT id FROM activities WHERE id IN (${placeholders(part.length)})`, ...part);
    if (!existing.length) continue;
    const at = nowIso();
    for (const b of chunk(existing, 50)) await db.batch(b.map((a) => linkStmt(db, a.id, gearId, 'manual', at)));
    n += existing.length;
  }
  return n;
}

/**
 * Statements that link the default gear for `sport` on `date` to a newly ingested activity
 * (run in the same batch as the activity insert). Empty when no gear defaults to the sport.
 */
export async function defaultGearStmts(db: D1Database, activityId: string, sport: Sport, date: LocalDate): Promise<D1PreparedStatement[]> {
  const rows = await all<GearRow>(db, `SELECT * FROM gear WHERE default_sports LIKE ?`, `%"${sport}"%`);
  if (!rows.length) return [];
  const at = nowIso();
  return defaultGearFor(rows.map(gearFromRow), sport, date).map((g) => linkStmt(db, activityId, g.id, 'default', at));
}

/**
 * Link `g` to past activities of its default sports inside its use window (start date → the day before
 * its retirement, or `to`). Shoes and bikes skip activities that already have an item of the same kind; other kit skips
 * activities that already have it. Returns how many activities were linked.
 */
export async function backfillGear(db: D1Database, g: Gear, q: { from?: LocalDate; to: LocalDate }): Promise<number> {
  if (!g.defaultSports.length) return 0;
  const from = [q.from, g.startDate].filter(Boolean).sort().at(-1) ?? '0000-01-01';
  const lastDay = g.retired && g.retiredOn ? addDays(g.retiredOn, -1) : undefined; // retiredOn belongs to the replacement
  const to = lastDay && lastDay < q.to ? lastDay : q.to;
  if (from > to) return 0;
  const exclusive = EXCLUSIVE_GEAR_KINDS.includes(g.kind);
  const rows = await all<{ id: string }>(
    db,
    `SELECT a.id FROM activities a
     WHERE a.deleted_at IS NULL AND a.local_date >= ? AND a.local_date <= ? AND a.sport IN (${placeholders(g.defaultSports.length)})
       AND NOT EXISTS (SELECT 1 FROM activity_gear ag JOIN gear o ON o.id = ag.gear_id
                       WHERE ag.activity_id = a.id AND ${exclusive ? 'o.kind = ?' : 'o.id = ?'})
     ORDER BY a.local_date`,
    from,
    to,
    ...g.defaultSports,
    exclusive ? g.kind : g.id,
  );
  const at = nowIso();
  for (const part of chunk(rows, 50)) await db.batch(part.map((r) => linkStmt(db, r.id, g.id, 'default', at)));
  return rows.length;
}
