/**
 * Custom food form (UX spec §3.6): name / brand / barcode, a serving (amount + unit + weight) plus
 * extra servings, nutrition per serving or per 100 g, and a "More nutrients" disclosure where blank
 * means unknown. Used by /nutrition/foods/new, /nutrition/foods/$id and inside the add sheet.
 */
import { NUTRIENT_KEYS, NUTRIENT_META, type CustomFoodInput, type Food, type NutrientKey, type Nutrients } from '@cadence/core';
import { ChevronRight, CircleAlert, Plus, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Button, IconButton, Input, NumberField, Segmented } from '@/ui';

const MAIN = ['kcal', 'proteinG', 'carbsG', 'fatG'] as const;
const MORE: NutrientKey[] = ['fiberG', 'sugarG', 'saturatedFatG', 'transFatG', 'cholesterolMg', 'sodiumMg', 'potassiumMg', 'calciumMg', 'ironMg', 'vitaminDUg'];
const REST = NUTRIENT_KEYS.filter((k) => !(MAIN as readonly string[]).includes(k) && !MORE.includes(k));

type Basis = 'perServing' | 'per100g';
interface Draft {
  name: string;
  brand: string;
  barcode: string;
  servingAmount: string;
  servingUnit: string;
  servingGrams: number | null;
  extra: { label: string; grams: number | null }[];
  basis: Basis;
  values: Partial<Record<NutrientKey, number | null>>;
}

const r1 = (x: number) => Math.round(x * 10) / 10;

function draftOf(food?: Food, name?: string, barcode?: string): Draft {
  const empty: Draft = { name: name ?? '', brand: '', barcode: barcode ?? '', servingAmount: '1', servingUnit: 'serving', servingGrams: null, extra: [], basis: 'perServing', values: {} };
  if (!food) return empty;
  const first = food.servings[0];
  const split = (label: string) => {
    const m = /^(\d+(?:[.,]\d+)?(?:\/\d+)?)\s+(.+)$/.exec(label.trim());
    return m ? { amount: m[1]!, unit: m[2]! } : { amount: '1', unit: label };
  };
  const base = { ...empty, name: food.name, brand: food.brand ?? '', barcode: food.barcode ?? '' };
  if (food.servingOnly || first) {
    const s = split(first?.label ?? '1 serving');
    const factor = food.servingOnly ? 1 : (first!.grams / 100);
    const values: Draft['values'] = {};
    for (const k of NUTRIENT_KEYS) if (typeof food.per100g[k] === 'number') values[k] = k === 'kcal' ? Math.round(food.per100g[k]! * factor) : r1(food.per100g[k]! * factor);
    return {
      ...base,
      servingAmount: s.amount,
      servingUnit: s.unit,
      servingGrams: food.servingOnly ? null : (first?.grams ?? null),
      extra: food.servings.slice(1).map((x) => ({ label: x.label, grams: x.grams })),
      basis: 'perServing',
      values,
    };
  }
  const values: Draft['values'] = {};
  for (const k of NUTRIENT_KEYS) if (typeof food.per100g[k] === 'number') values[k] = food.per100g[k]!;
  return { ...base, basis: 'per100g', values };
}

/** Pure: the draft as an API input, or field errors. Exported for tests. */
export function toFoodInput(d: Draft): { input?: CustomFoodInput; errors: Partial<Record<'name' | 'kcal' | 'serving' | 'barcode', string>> } {
  const errors: Partial<Record<'name' | 'kcal' | 'serving' | 'barcode', string>> = {};
  if (!d.name.trim()) errors.name = 'Enter a name';
  if (d.values.kcal == null) errors.kcal = 'Enter calories';
  const label = `${d.servingAmount.trim()} ${d.servingUnit.trim()}`.trim();
  if (d.basis === 'perServing' && (!d.servingAmount.trim() || !d.servingUnit.trim())) errors.serving = 'Enter a serving size';
  if (d.basis === 'per100g' && d.servingUnit.trim() && d.servingAmount.trim() && d.servingUnit.trim() !== 'serving' && d.servingGrams == null) {
    // a named portion without a weight can't be used with per-100 g data; ignore it rather than block
  }
  if (d.barcode.trim() && !/^\d{6,14}$/.test(d.barcode.trim())) errors.barcode = 'Use 6–14 digits';
  if (Object.keys(errors).length) return { errors };
  const nutrients: Nutrients = {};
  for (const [k, v] of Object.entries(d.values)) if (typeof v === 'number') nutrients[k as NutrientKey] = v;
  const extra = d.extra.filter((x) => x.label.trim() && x.grams != null && x.grams > 0).map((x) => ({ label: x.label.trim(), grams: x.grams! }));
  const input: CustomFoodInput = {
    name: d.name.trim(),
    ...(d.brand.trim() ? { brand: d.brand.trim() } : {}),
    ...(d.barcode.trim() ? { barcode: d.barcode.trim() } : {}),
    basis: d.basis,
    nutrients,
  };
  if (d.basis === 'perServing') input.serving = { label, ...(d.servingGrams ? { grams: d.servingGrams } : {}) };
  else if (d.servingGrams) input.serving = { label, grams: d.servingGrams };
  if (extra.length) input.servings = extra;
  return { input, errors };
}

function FieldError({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <span className="flex items-center gap-1.5 text-body-sm text-fg-1">
      <CircleAlert className="size-3 shrink-0" aria-hidden />
      {children}
    </span>
  );
}

function Labeled({ label, children, error, className }: { label: ReactNode; children: ReactNode; error?: string; className?: string }) {
  return (
    <label className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <span className="text-label text-fg-2">{label}</span>
      {children}
      <FieldError>{error}</FieldError>
    </label>
  );
}

export interface FoodFormProps {
  food?: Food;
  initialName?: string;
  initialBarcode?: string;
  submitLabel: string;
  onSubmit: (input: CustomFoodInput) => Promise<unknown> | void;
  onCancel?: () => void;
  busy?: boolean;
  /** Extra controls on the left of the footer (Delete, Duplicate). */
  footerStart?: ReactNode;
}

export function FoodForm({ food, initialName, initialBarcode, submitLabel, onSubmit, onCancel, busy, footerStart }: FoodFormProps) {
  const [d, setD] = useState<Draft>(() => draftOf(food, initialName, initialBarcode));
  const [tried, setTried] = useState(false);
  const [more, setMore] = useState(() => MORE.some((k) => d.values[k] != null) || REST.some((k) => d.values[k] != null));
  const [all, setAll] = useState(() => REST.some((k) => d.values[k] != null));
  const { input, errors } = toFoodInput(d);
  const shown = tried ? errors : {};
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const setV = (k: NutrientKey, v: number | null) => setD((x) => ({ ...x, values: { ...x.values, [k]: v } }));
  const per = d.basis === 'perServing' ? `per ${`${d.servingAmount} ${d.servingUnit}`.trim() || 'serving'}` : 'per 100 g';

  const nf = (k: NutrientKey, label?: string) => (
    <NumberField
      key={k}
      label={label ?? NUTRIENT_META[k].label}
      value={d.values[k] ?? null}
      onValueChange={(v) => setV(k, v)}
      unit={NUTRIENT_META[k].unit}
      min={0}
      step={NUTRIENT_META[k].unit === 'kcal' ? 1 : 0.1}
      format={{ maximumFractionDigits: NUTRIENT_META[k].unit === 'kcal' ? 0 : 1 }}
      scrub={false}
      error={k === 'kcal' ? shown.kcal && <FieldError>{shown.kcal}</FieldError> : undefined}
    />
  );

  return (
    <form
      className="flex flex-col gap-8"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (input) void onSubmit(input);
      }}
    >
      <fieldset className="flex flex-col gap-4">
        <legend className="sr-only">Food</legend>
        <Labeled label="Name" error={shown.name}>
          <Input value={d.name} onChange={(e) => set({ name: e.currentTarget.value })} placeholder="e.g. Sourdough toast" autoFocus={!food} aria-invalid={!!shown.name} maxLength={200} />
        </Labeled>
        <div className="grid gap-4 sm:grid-cols-2">
          <Labeled label="Brand (optional)">
            <Input value={d.brand} onChange={(e) => set({ brand: e.currentTarget.value })} maxLength={120} />
          </Labeled>
          <Labeled label="Barcode (optional)" error={shown.barcode}>
            <Input value={d.barcode} inputMode="numeric" onChange={(e) => set({ barcode: e.currentTarget.value.replace(/\s/g, '') })} aria-invalid={!!shown.barcode} />
          </Labeled>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="mb-4 text-title-3 text-fg-1">Serving</legend>
        <div className="grid grid-cols-[5rem_minmax(0,1fr)_7.5rem] gap-3">
          <Labeled label="Amount">
            <Input value={d.servingAmount} inputMode="decimal" onChange={(e) => set({ servingAmount: e.currentTarget.value })} className="num text-right" aria-invalid={!!shown.serving} />
          </Labeled>
          <Labeled label="Unit">
            <Input value={d.servingUnit} onChange={(e) => set({ servingUnit: e.currentTarget.value })} placeholder="slice" aria-invalid={!!shown.serving} />
          </Labeled>
          <NumberField label="Weighs" value={d.servingGrams} onValueChange={(v) => set({ servingGrams: v })} unit="g" min={0} scrub={false} />
        </div>
        <FieldError>{shown.serving}</FieldError>
        {d.extra.map((x, i) => (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_7.5rem_auto] items-end gap-3">
            <Labeled label="Serving">
              <Input value={x.label} placeholder="1 cup" onChange={(e) => set({ extra: d.extra.map((y, j) => (j === i ? { ...y, label: e.currentTarget.value } : y)) })} />
            </Labeled>
            <NumberField label="Weighs" value={x.grams} onValueChange={(v) => set({ extra: d.extra.map((y, j) => (j === i ? { ...y, grams: v } : y)) })} unit="g" min={0} scrub={false} />
            <IconButton label="Remove serving" icon={<X />} variant="ghost" onClick={() => set({ extra: d.extra.filter((_, j) => j !== i) })} />
          </div>
        ))}
        <Button type="button" variant="ghost" size="sm" icon={<Plus />} className="-ml-2.5 self-start" onClick={() => set({ extra: [...d.extra, { label: '', grams: null }] })}>
          Add another serving
        </Button>
        {d.servingGrams == null && d.basis === 'perServing' && <p className="text-body-sm text-fg-3">Without a weight the food can only be logged by serving, not in grams.</p>}
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <legend className="text-title-3 text-fg-1">Nutrition</legend>
          <Segmented
            aria-label="Values are"
            size="sm"
            value={d.basis}
            onValueChange={(b) => set({ basis: b })}
            options={[
              { value: 'perServing', label: 'Per serving' },
              { value: 'per100g', label: 'Per 100 g' },
            ]}
          />
        </div>
        <p className="-mt-2 text-body-sm text-fg-3">Values {per}.</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {nf('kcal', 'Calories')}
          {nf('proteinG')}
          {nf('carbsG')}
          {nf('fatG')}
        </div>
        <button
          type="button"
          onClick={() => setMore((v) => !v)}
          aria-expanded={more}
          className="flex items-center gap-1 self-start rounded-xs text-body-sm text-fg-2 outline-none hover:text-fg-1 focus-visible:outline-2 focus-visible:outline-focus"
        >
          <ChevronRight className={cn('size-3.5 transition-transform duration-(--dur-fast)', more && 'rotate-90')} aria-hidden />
          More nutrients
        </button>
        {more && (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{MORE.map((k) => nf(k))}</div>
            {all ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{REST.map((k) => nf(k))}</div>
            ) : (
              <Button type="button" variant="ghost" size="sm" className="-ml-2.5 self-start" onClick={() => setAll(true)}>
                Show all nutrients
              </Button>
            )}
            <p className="text-body-sm text-fg-3">Leave blank if the label doesn't list it. Blank is treated as unknown, not zero.</p>
          </div>
        )}
      </fieldset>

      <div className="flex flex-wrap items-center gap-2">
        {footerStart}
        <span className="flex-1" />
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" variant="primary" loading={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export type { Draft as FoodDraft };
export { draftOf as foodDraftOf };
