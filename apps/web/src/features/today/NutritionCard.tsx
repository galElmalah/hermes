/**
 * Today aside: the Nutrition block (UX spec §10.1), directly above Weight and built the same way —
 * label link, one value, a thin neutral meter, one context line, one control row. Not a card.
 *   Nutrition
 *   1,240 kcal left
 *   ▬▬▬▬▬▬▬▬▬▬▬▬──────
 *   Protein 92 of 166 g · 3 to review
 *   [Add food]  [Quick add kcal] [Log]
 * The meter is neutral: the ring and the accent belong to the Nutrition page.
 */
import type { LocalDate, NutritionSnapshot } from '@cadence/core';
import { Link } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { openAddFood } from '@/features/nutrition/addStore';
import { mealNow } from '@/features/nutrition/model';
import { useDiaryActions } from '@/features/nutrition/queries';
import { caloriesLeftText, fmtKcal } from '@/features/nutrition/trends/logic';
import { links } from '@/shell/links';
import { Button, Meter, NumberField } from '@/ui';

export function NutritionCard({ today, snapshot }: { today: LocalDate; snapshot: NutritionSnapshot | null | undefined }) {
  const actions = useDiaryActions();
  const [kcal, setKcal] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  if (snapshot === undefined) return null;
  const s = snapshot;
  const empty = !s || s.entryCount === 0;
  const left = s ? caloriesLeftText(s) : null;
  const submit = async () => {
    if (kcal == null || kcal <= 0) return;
    setBusy(true);
    try {
      await actions.addQuick({ date: today, meal: mealNow() }, { name: 'Quick add', nutrients: { kcal: Math.round(kcal) } });
      setKcal(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3" aria-label="Nutrition">
      <Link {...links.nutrition()} className="text-label text-fg-3 hover:text-fg-1">
        Nutrition
      </Link>
      {empty ? (
        <p className="text-body-sm text-fg-2">Nothing logged yet{s?.targetKcal != null ? ` · target ${fmtKcal(s.budgetKcal ?? s.targetKcal)} kcal` : ''}.</p>
      ) : (
        <div className="flex flex-col gap-2">
          <Link {...links.nutrition()} className="w-fit rounded-xs text-stat-sm text-fg-1 num outline-none hover:underline focus-visible:outline-offset-2">
            {left!.value}
          </Link>
          {left!.hasTarget && s!.budgetKcal != null && (
            <Meter
              value={s!.kcal}
              max={s!.budgetKcal}
              target={s!.budgetKcal}
              size="sm"
              aria-label={`${fmtKcal(s!.kcal)} of ${fmtKcal(s!.budgetKcal)} calories eaten${left!.over ? ', over budget' : ''}`}
            />
          )}
          <p className="text-body-sm text-fg-3 num">
            {s!.targetProteinG != null ? `Protein ${Math.round(s!.proteinG)} of ${Math.round(s!.targetProteinG)} g` : `Protein ${Math.round(s!.proteinG)} g`}
            {s!.unreviewedCount > 0 && (
              <>
                {' · '}
                <Link {...links.nutrition()} className="text-fg-2 underline-offset-2 hover:text-fg-1 hover:underline">
                  {s!.unreviewedCount} to review
                </Link>
              </>
            )}
            {!left!.hasTarget && (
              <>
                {' · '}
                <Link {...links.nutritionTargets()} className="text-fg-2 underline-offset-2 hover:text-fg-1 hover:underline">
                  Set a target
                </Link>
              </>
            )}
          </p>
        </div>
      )}
      <Button size="sm" variant="secondary" icon={<Plus />} className="w-fit" onClick={() => openAddFood({ date: today, meal: mealNow() })}>
        Add food
      </Button>
      {/* a form so Enter in the field logs it */}
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <NumberField label="Quick add" value={kcal} unit="kcal" min={1} max={5000} step={50} scrub={false} onValueChange={setKcal} />
        <Button type="submit" variant="secondary" loading={busy} disabled={kcal == null || kcal <= 0}>
          Log
        </Button>
      </form>
    </section>
  );
}
