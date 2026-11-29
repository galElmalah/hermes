/**
 * Activity header: the gear this activity used, as one quiet item in the meta row ("Pegasus 41 +1"),
 * with a small popover to tick items on or off. Hidden entirely until the athlete has gear, and for
 * sports without distance unless something is already assigned. An item past its retire-at distance
 * carries the small warn mark here and in the popover (with words).
 */
import { SPORT_META, type ActivityDetail, type GearKind, type GearSummary, type Sport } from '@cadence/core/domain';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Check } from 'lucide-react';
import { cn } from '@/lib/cn';
import { distanceParts } from '@/lib/format';
import { useActivityGear, useGear, useToggleActivityGear } from '@/lib/queries/gear';
import { useUnits } from '@/lib/units';
import { links } from '@/shell/links';
import { GearDueMark, GearGlyph, Popover } from '@/ui';

/** The kind that naturally goes with a sport (listed first in the picker). */
const NATURAL: Partial<Record<Sport, GearKind>> = { run: 'shoes', walk: 'shoes', hike: 'shoes', bike: 'bike' };

function rank(g: GearSummary, sport: Sport, on: Set<string>): number {
  if (on.has(g.id)) return 0;
  if (g.defaultSports.includes(sport)) return 1;
  if (NATURAL[sport] === g.kind) return 2;
  return 3;
}

export function GearMeta({ a }: { a: Pick<ActivityDetail, 'id' | 'sport'> }) {
  const units = useUnits();
  const list = useGear();
  const mine = useActivityGear(a.id);
  const toggle = useToggleActivityGear(a.id);
  const assigned = mine.data ?? [];
  const all = list.data ?? [];
  const hasActive = all.some((g) => !g.retired);
  if (mine.isPending || (!assigned.length && !(hasActive && SPORT_META[a.sport].hasDistance))) return null;

  const on = new Set(assigned.map((g) => g.id));
  // Freshest numbers come from the list (it refetches after every toggle); fall back to the activity's copy.
  const byId = new Map(all.map((g) => [g.id, g]));
  const current = assigned.map((g) => byId.get(g.id) ?? g);
  const due = current.some((g) => g.wear === 'due');
  const options = [...all.filter((g) => !g.retired || on.has(g.id)), ...current.filter((g) => !byId.has(g.id))].sort(
    (x, y) => rank(x, a.sport, on) - rank(y, a.sport, on) || x.name.localeCompare(y.name),
  );
  const label = current.length ? `${current[0].name}${current.length > 1 ? ` +${current.length - 1}` : ''}` : 'Add gear';
  const dist = (m: number) => {
    const p = distanceParts(m, 'run', units);
    return `${p.value} ${p.unit}`;
  };

  return (
    <>
      <span className="text-fg-4" aria-hidden>
        ·
      </span>
      <Popover
        title="Gear"
        showTitle
        trigger={
          <button
            type="button"
            className="-mx-1.5 flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 transition-colors duration-(--dur-fast) hover:bg-surface-2"
            aria-label={current.length ? `Gear: ${current.map((g) => g.name).join(', ')}${due ? ' (due for retirement)' : ''}. Change gear` : 'Add gear'}
          >
            <GearGlyph kind={current[0]?.kind ?? NATURAL[a.sport] ?? 'other'} size={14} className="text-fg-3" />
            <span className={cn('max-w-[14rem] truncate text-body-sm', current.length ? 'text-fg-1' : 'text-fg-3')}>{label}</span>
            {due && <GearDueMark />}
          </button>
        }
      >
        <div className="flex w-72 max-w-full flex-col">
          {options.length === 0 ? (
            <p className="px-2 py-2 text-body-sm text-fg-3">No gear yet. Add shoes or a bike to track their mileage.</p>
          ) : (
            <ul className="flex flex-col">
              {options.map((g) => {
                const checked = on.has(g.id);
                return (
                  <li key={g.id}>
                    <button
                      type="button"
                      aria-pressed={checked}
                      onClick={() => toggle.mutate({ gear: g, on: !checked })}
                      className="flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left transition-colors duration-(--dur-fast) hover:bg-surface-2"
                    >
                      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-fg-1">{checked && <Check className="size-4" aria-hidden />}</span>
                      <GearGlyph kind={g.kind} size={16} className="mt-0.5 text-fg-3" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className={cn('truncate text-body-sm', checked ? 'font-medium text-fg-1' : 'text-fg-2')}>{g.name}</span>
                        {g.wear === 'due' ? (
                          <span className="flex items-center gap-1 text-label font-normal text-fg-1">
                            <GearDueMark className="size-3" />
                            Due for retirement
                          </span>
                        ) : g.retired ? (
                          <span className="text-label font-normal text-fg-3">Retired</span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 shrink-0 text-label font-normal text-fg-3">{dist(g.totals.distanceM)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mt-1 border-t border-line-1 pt-1">
            <Link {...links.settingsGear()} className="group flex items-center justify-between rounded-md px-2 py-2 text-body-sm text-fg-2 transition-colors hover:bg-surface-2 hover:text-fg-1">
              Manage gear
              <ArrowRight className="size-3.5 transition-transform duration-(--dur-fast) group-hover:translate-x-0.5" aria-hidden />
            </Link>
          </div>
        </div>
      </Popover>
    </>
  );
}
