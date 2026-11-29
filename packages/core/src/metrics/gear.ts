/**
 * Gear wear and default assignment — pure rules shared by the Worker (ingest, backfill, PATCH) and the
 * web app (warnings).
 *
 *  - Wear: an item with a retire-at distance is `soon` from 90 % of it and `due` once its total distance
 *    (start distance + linked activities) reaches it. Retired items and items without a limit are `ok`.
 *  - In use on a date: on or after `startDate` (when set) and, once retired, before `retiredOn` (the day
 *    it was retired belongs to its replacement).
 *    Retired items keep their default sports so a late history sync still lands on the right pair.
 *  - Defaults: shoes and bikes are worn one at a time, so for a sport and date at most one item of each
 *    of those kinds is picked (the one put into use most recently). Other kit (power meter, HR strap)
 *    stacks: every matching item is picked.
 */
import type { Gear, GearKind, GearWear, LocalDate, Sport } from '../domain';

export const GEAR_SOON_FRACTION = 0.9;

/** Kinds where only one item is the default per sport (one pair of shoes, one bike at a time). */
export const EXCLUSIVE_GEAR_KINDS: readonly GearKind[] = ['shoes', 'bike'];

export function gearWear(g: Pick<Gear, 'retireAtM' | 'retired'>, distanceM: number): GearWear {
  if (g.retired || !g.retireAtM || !(g.retireAtM > 0)) return 'ok';
  if (distanceM >= g.retireAtM) return 'due';
  if (distanceM >= g.retireAtM * GEAR_SOON_FRACTION) return 'soon';
  return 'ok';
}

/** Fraction of the retire-at distance used (may exceed 1); undefined without a limit. */
export function gearWearFraction(g: Pick<Gear, 'retireAtM'>, distanceM: number): number | undefined {
  return g.retireAtM && g.retireAtM > 0 ? distanceM / g.retireAtM : undefined;
}

export function gearInUseOn(g: Pick<Gear, 'startDate' | 'retired' | 'retiredOn'>, date: LocalDate): boolean {
  if (g.startDate && date < g.startDate) return false;
  if (g.retired && (!g.retiredOn || date >= g.retiredOn)) return false;
  return true;
}

type DefaultCandidate = Pick<Gear, 'id' | 'kind' | 'defaultSports' | 'startDate' | 'retired' | 'retiredOn' | 'createdAt'>;

/** The gear a new activity of `sport` on `date` gets automatically. */
export function defaultGearFor<T extends DefaultCandidate>(gear: readonly T[], sport: Sport, date: LocalDate): T[] {
  const matching = gear.filter((g) => g.defaultSports.includes(sport) && gearInUseOn(g, date));
  const out: T[] = [];
  for (const g of matching) {
    if (!EXCLUSIVE_GEAR_KINDS.includes(g.kind)) {
      out.push(g);
      continue;
    }
    const i = out.findIndex((o) => o.kind === g.kind);
    if (i < 0) out.push(g);
    else if (newerInUse(g, out[i])) out[i] = g;
  }
  return out;
}

/**
 * Most recently put into use wins (an item with a start date beats one without: its window is the more
 * specific claim); then an active item over a retired one; then the newer record.
 */
function newerInUse(a: DefaultCandidate, b: DefaultCandidate): boolean {
  const sa = a.startDate ?? '';
  const sb = b.startDate ?? '';
  if (sa !== sb) return sa > sb;
  if (a.retired !== b.retired) return !a.retired;
  return a.createdAt > b.createdAt;
}

/**
 * Keep "one default per sport" for shoes and bikes: when `owner` (not retired) takes `sports`, other
 * active items of the same kind give those sports up. Returns the items whose defaults change, with
 * their new lists. Retired items keep theirs (they only apply up to their retirement date).
 */
export function releasedDefaults<T extends Pick<Gear, 'id' | 'kind' | 'defaultSports' | 'retired'>>(
  gear: readonly T[],
  owner: Pick<Gear, 'id' | 'kind' | 'retired'>,
  sports: readonly Sport[],
): { id: string; defaultSports: Sport[] }[] {
  if (owner.retired || !EXCLUSIVE_GEAR_KINDS.includes(owner.kind) || !sports.length) return [];
  const out: { id: string; defaultSports: Sport[] }[] = [];
  for (const g of gear) {
    if (g.id === owner.id || g.kind !== owner.kind || g.retired) continue;
    const next = g.defaultSports.filter((s) => !sports.includes(s));
    if (next.length !== g.defaultSports.length) out.push({ id: g.id, defaultSports: next });
  }
  return out;
}
