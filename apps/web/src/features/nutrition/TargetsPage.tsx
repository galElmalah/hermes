/**
 * Targets editor (UX spec §8, contract NutritionTargetsInput): goal + rate or a fixed number,
 * maintenance from your data / the formula / a known value, exercise calories all · half · none,
 * macros in g/kg · % · grams, water and glass size, and every micronutrient's target and limit.
 * One page, autosave (fields are merged and PATCHed 600 ms after the last change).
 */
import { NUTRIENT_KEYS, NUTRIENT_META, type ExerciseAdjust, type NutrientKey, type NutritionTargets, type NutritionTargetsInput } from '@cadence/core';
import { CircleAlert, RotateCcw, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatNumber, formatWeight, MINUS } from '@/lib/format';
import { useLocalStorage } from '@/lib/hooks';
import { useWeight } from '@/lib/queries/weight';
import { KG_PER_LB, useUnits } from '@/lib/units';
import { Button, IconButton, NumberField, SaveIndicator, Section, Segmented, Select, Skeleton, TableScroll, type SaveStatus } from '@/ui';
import { NutritionFrame } from './layout';
import { formatKcal } from './model';
import { usePatchTargets, useTargets, type TargetsPatch } from './queries';

type Goal = 'lose' | 'maintain' | 'gain';
type MacroMode = 'gkg' | 'pct' | 'grams';

/** Pure: which goal / macro mode a stored input represents (exported for tests). */
export function goalOf(input: NutritionTargetsInput | null | undefined): Goal {
  const r = input?.ratePerWeekKg;
  const d = input?.deficitKcal;
  if (r != null) return r < 0 ? 'lose' : r > 0 ? 'gain' : 'maintain';
  if (d != null) return d > 0 ? 'lose' : d < 0 ? 'gain' : 'maintain';
  return 'lose';
}
export function macroModeOf(input: NutritionTargetsInput | null | undefined, fallback: MacroMode = 'gkg'): MacroMode {
  if (!input) return fallback;
  if (input.macroPct) return 'pct';
  if (input.proteinPerKg) return 'gkg';
  if (input.proteinG != null || input.carbsG != null || input.fatG != null) return 'grams';
  return fallback;
}
/** Carbs that fill the rest of the calories after protein and fat (g, never negative). */
export const carbsRemainder = (kcal: number, proteinG: number, fatG: number) => Math.max(0, Math.round((kcal - proteinG * 4 - fatG * 9) / 4));

/** Merge field edits and PATCH them after a pause; reports a SaveIndicator status. */
function useTargetsAutosave() {
  const patch = usePatchTargets();
  const pending = useRef<TargetsPatch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const p = pending.current;
    pending.current = {};
    if (!Object.keys(p).length) return;
    setStatus('saving');
    patch.mutate(p, {
      onSuccess: () => {
        setStatus('saved');
        setTimeout(() => setStatus((s) => (s === 'saved' ? 'idle' : s)), 2400);
      },
      onError: () => setStatus('error'),
    });
  };
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (p: TargetsPatch, immediate = false) => {
    pending.current = { ...pending.current, ...p };
    if (timer.current) clearTimeout(timer.current);
    if (immediate) flush();
    else timer.current = setTimeout(flush, 600);
  };
  return { save, status };
}

export function TargetsPage() {
  const q = useTargets();
  const { save, status } = useTargetsAutosave();
  return (
    <NutritionFrame title="Targets" back breadcrumb={[{ label: 'Nutrition', link: { to: '/nutrition' } }]} tabs={false} width="prose" actions={<SaveIndicator status={status} />}>
      {!q.data ? (
        <div className="flex flex-col gap-6">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : (
        <TargetsForm t={q.data} save={save} />
      )}
    </NutritionFrame>
  );
}

const ACTIVITY = [
  { value: '1.2', label: 'Mostly sitting (1.2)' },
  { value: '1.375', label: 'Lightly active (1.375)' },
  { value: '1.55', label: 'Moderately active (1.55)' },
  { value: '1.725', label: 'Very active (1.725)' },
];

function Row({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-6">
      <div className="pt-1.5 text-body text-fg-2">{label}</div>
      <div className="flex min-w-0 flex-col gap-2">
        {children}
        {hint && <p className="text-body-sm text-fg-3">{hint}</p>}
      </div>
    </div>
  );
}

function Note({ children, warn }: { children: ReactNode; warn?: boolean }) {
  return (
    <p className="flex items-start gap-2 text-body-sm text-fg-1">
      {warn ? <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-fg-2" aria-hidden /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-fg-2" aria-hidden />}
      <span>{children}</span>
    </p>
  );
}

function TargetsForm({ t, save }: { t: NutritionTargets; save: (p: TargetsPatch, immediate?: boolean) => void }) {
  const units = useUnits();
  const imperial = units.system === 'imperial';
  const weight = useWeight();
  const input: NutritionTargetsInput = t.input ?? { mode: 'tdee' };
  const r = t.resolved;
  const trendKg = weight.data?.trendKg ?? r?.maintenance?.weightKg;
  const [goal, setGoal] = useState<Goal>(() => goalOf(t.input));
  const [storedMode, setStoredMode] = useLocalStorage<MacroMode>('hermes.nutrition.macroMode', 'gkg');
  const [macroMode, setMacroModeState] = useState<MacroMode>(() => macroModeOf(t.input, storedMode));
  const setMacroMode = (m: MacroMode) => {
    setMacroModeState(m);
    setStoredMode(m);
  };
  const rateUnit = imperial ? 'lb/wk' : 'kg/wk';
  const toUser = (kg: number) => (imperial ? kg / KG_PER_LB : kg);
  const fromUser = (v: number) => (imperial ? v * KG_PER_LB : v);
  const rateOptions = imperial ? [0.5, 1, 1.5] : [0.25, 0.5, 0.75];
  const rateAbs = input.ratePerWeekKg != null ? Math.abs(toUser(input.ratePerWeekKg)) : input.deficitKcal != null ? Math.abs(toUser((input.deficitKcal * 7) / 7700)) : imperial ? 1 : 0.5;
  const rateRounded = Math.round(rateAbs * 100) / 100;
  const fixed = input.mode === 'manual';
  const source = input.tdeeSource ?? (input.tdeeKcal ? 'manual' : 'formula');
  const goalProgress = weight.data?.goal;

  const setRate = (abs: number, g: Goal = goal) => {
    const kg = g === 'maintain' ? 0 : fromUser(abs) * (g === 'lose' ? -1 : 1);
    save({ mode: 'tdee', ratePerWeekKg: Math.round(kg * 1000) / 1000, deficitKcal: null }, true);
  };
  const aggressive = trendKg != null && goal === 'lose' && fromUser(rateAbs) > trendKg * 0.01;

  // macros (g/kg mode keeps fat and the carbs remainder in grams, recomputed from the current target)
  const kcal = r?.kcal;
  const fatPerKg = input.fatG != null && trendKg ? Math.round((input.fatG / trendKg) * 10) / 10 : 0.8;
  const proteinPerKg = input.proteinPerKg ?? 2;
  const applyGkg = (p: number, f: number) => {
    if (!trendKg) return save({ proteinPerKg: p, macroPct: null, proteinG: null });
    const proteinG = Math.round(p * trendKg);
    const fatG = Math.round(f * trendKg);
    save({ proteinPerKg: p, proteinG: null, macroPct: null, fatG, carbsG: kcal ? carbsRemainder(kcal, proteinG, fatG) : null });
  };
  // keep the remainder in step when the calorie target moves (g/kg mode)
  const lastKcal = useRef(kcal);
  useEffect(() => {
    if (macroMode === 'gkg' && kcal && lastKcal.current && kcal !== lastKcal.current && input.proteinPerKg && trendKg) applyGkg(proteinPerKg, fatPerKg);
    lastKcal.current = kcal;
  }, [kcal]); // eslint-disable-line react-hooks/exhaustive-deps

  const carbsShown = r?.carbsG ?? (kcal && r?.proteinG != null && r?.fatG != null ? carbsRemainder(kcal, r.proteinG, r.fatG) : null);
  const pct = input.macroPct ?? { proteinPct: 30, carbsPct: 40, fatPct: 30 };
  const pctSum = pct.proteinPct + pct.carbsPct + pct.fatPct;

  return (
    <div className="flex flex-col gap-14">
      {/* ── calories ── */}
      <Section title="Calories">
        <div className="flex flex-col gap-6">
          {!fixed && (
            <>
              <Row label="Goal">
                <Select
                  label="Goal"
                  hideLabel
                  value={goal}
                  onValueChange={(g) => {
                    setGoal(g);
                    setRate(rateAbs || rateOptions[1]!, g);
                  }}
                  options={[
                    { value: 'lose', label: 'Lose weight' },
                    { value: 'maintain', label: 'Maintain' },
                    { value: 'gain', label: 'Gain' },
                  ]}
                  className="max-w-56"
                />
              </Row>
              {goal !== 'maintain' && (
                <Row
                  label="Rate"
                  hint={
                    goalProgress?.requiredRatePerWeekKg != null && goalProgress.targetDate ? (
                      <span className="flex flex-wrap items-center gap-x-2">
                        Your goal of {formatWeight(goalProgress.targetKg, units)} by {goalProgress.targetDate} needs {goalProgress.requiredRatePerWeekKg < 0 ? MINUS : '+'}
                        {formatNumber(Math.abs(toUser(goalProgress.requiredRatePerWeekKg)), 2, { trim: true })} {rateUnit}.
                        <Button variant="ghost" size="sm" onClick={() => setRate(Math.abs(toUser(goalProgress.requiredRatePerWeekKg!)))}>
                          Use this rate
                        </Button>
                      </span>
                    ) : undefined
                  }
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <Segmented
                      aria-label="Rate"
                      size="sm"
                      value={rateOptions.includes(rateRounded) ? String(rateRounded) : ''}
                      onValueChange={(v) => setRate(Number(v))}
                      options={rateOptions.map((o) => ({ value: String(o), label: `${o} ${rateUnit}` }))}
                    />
                    <NumberField label="Custom rate" hideLabel value={rateRounded} onValueChange={(v) => v != null && v > 0 && setRate(v)} unit={rateUnit} step={imperial ? 0.1 : 0.05} min={0.05} max={imperial ? 3 : 1.5} format={{ maximumFractionDigits: 2 }} className="w-44" scrub={false} snapOnStep />
                  </div>
                  {aggressive && <Note warn>That is faster than ~1% of body weight a week, which is hard to sustain alongside building run volume.</Note>}
                </Row>
              )}
              <Row
                label="Energy use"
                hint={
                  r?.maintenance ? (
                    <span className="num">
                      Estimated maintenance <span className="text-fg-1">{formatKcal(r.maintenance.tdeeKcal)} kcal/day</span>
                      {r.maintenance.method === 'observed'
                        ? ' · from your logged intake and weight trend (28 days)'
                        : r.maintenance.method === 'mifflin_st_jeor'
                          ? ` · Mifflin-St Jeor × ${r.maintenance.activityFactor}`
                          : ' · set by you'}
                    </span>
                  ) : undefined
                }
              >
                <Segmented
                  aria-label="Energy use"
                  size="sm"
                  value={source}
                  onValueChange={(v) => save({ tdeeSource: v }, true)}
                  options={[
                    { value: 'observed', label: 'From your data' },
                    { value: 'formula', label: 'Formula' },
                    { value: 'manual', label: 'Set manually' },
                  ]}
                />
                {source === 'observed' && r?.maintenance?.method !== 'observed' && (
                  <p className="text-body-sm text-fg-3">Estimated from your profile (Mifflin-St Jeor × activity) until there are 2 weeks of logs and weigh-ins.</p>
                )}
                {source === 'manual' && (
                  <NumberField label="Maintenance" value={input.tdeeKcal ?? null} onValueChange={(v) => v != null && v >= 1000 && save({ tdeeKcal: v })} unit="kcal" min={1000} max={8000} step={10} className="max-w-48" scrub={false} />
                )}
                {source !== 'manual' && (
                  <div className="grid max-w-md grid-cols-[9.5rem_minmax(0,1fr)] gap-3">
                    <NumberField label="Height" value={input.heightCm ?? null} onValueChange={(v) => v != null && v >= 120 && v <= 230 && save({ heightCm: v })} unit="cm" min={120} max={230} scrub={false} />
                    <Select label="Activity" value={String(input.activityFactor ?? 1.375)} onValueChange={(v) => save({ activityFactor: Number(v) }, true)} options={ACTIVITY} />
                  </div>
                )}
              </Row>
            </>
          )}

          <Row label="Daily target">
            {fixed ? (
              <div className="flex flex-col items-start gap-2">
                <NumberField label="Daily calories" hideLabel value={input.kcal ?? null} onValueChange={(v) => v != null && v >= 800 && save({ kcal: v })} unit="kcal" min={800} max={8000} step={10} className="max-w-48" scrub={false} />
                <Button variant="ghost" size="sm" onClick={() => save({ mode: 'tdee' }, true)}>
                  Use maintenance − deficit instead
                </Button>
              </div>
            ) : (
              <div className="flex flex-col items-start gap-1">
                <span className="num text-stat-lg font-semibold text-fg-1">
                  {r?.kcal != null ? formatKcal(r.kcal) : '—'} <span className="text-body text-fg-3">kcal</span>
                </span>
                {r?.maintenance && r.deficitKcal != null && (
                  <span className="num text-body-sm text-fg-3">
                    {formatKcal(r.maintenance.tdeeKcal)} maintenance {r.deficitKcal >= 0 ? '−' : '+'} {formatKcal(Math.abs(r.deficitKcal))} {r.deficitKcal >= 0 ? 'deficit' : 'surplus'}
                  </span>
                )}
                <Button variant="ghost" size="sm" className="-ml-2.5" onClick={() => save({ mode: 'manual', kcal: r?.kcal ?? 2000 }, true)}>
                  Set a fixed number instead
                </Button>
              </div>
            )}
          </Row>

          <Row label="Count exercise calories" hint="Garmin's calorie estimates often run high. Half is a safer default while cutting.">
            <Segmented
              aria-label="Count exercise calories"
              size="sm"
              value={input.exerciseAdjust ?? 'full'}
              onValueChange={(v: ExerciseAdjust) => save({ exerciseAdjust: v }, true)}
              options={[
                { value: 'full', label: 'All' },
                { value: 'half', label: 'Half' },
                { value: 'none', label: 'None' },
              ]}
            />
          </Row>
          {r?.warnings.length ? (
            <div className="flex flex-col gap-1.5">
              {r.warnings.map((w) => (
                <Note key={w} warn>
                  {w}
                </Note>
              ))}
            </div>
          ) : null}
        </div>
      </Section>

      {/* ── macros ── */}
      <Section title="Macros" description={trendKg ? `Based on your trend weight ${formatWeight(trendKg, units)}. Updates as your weight changes.` : 'Log a weight to use grams per kilogram.'}>
        <div className="flex flex-col gap-6">
          <Segmented
            aria-label="Macro targets in"
            size="sm"
            value={macroMode}
            onValueChange={(m) => {
              setMacroMode(m);
              if (m === 'gkg') applyGkg(proteinPerKg, fatPerKg);
              else if (m === 'pct') save({ macroPct: pct, proteinG: null, proteinPerKg: null, carbsG: null, fatG: null }, true);
              else save({ proteinG: r?.proteinG ?? null, carbsG: r?.carbsG ?? null, fatG: r?.fatG ?? null, proteinPerKg: null, macroPct: null }, true);
            }}
            options={[
              { value: 'gkg', label: 'Grams per kg' },
              { value: 'pct', label: 'Percent' },
              { value: 'grams', label: 'Grams' },
            ]}
          />
          {macroMode === 'gkg' && (
            <div className="grid gap-4 sm:grid-cols-3">
              <MacroField label="Protein" unit="g/kg" value={proteinPerKg} step={0.1} onChange={(v) => applyGkg(v, fatPerKg)} result={r?.proteinG != null ? `${r.proteinG} g · ${formatKcal(r.proteinG * 4)} kcal` : undefined} />
              <MacroField label="Fat" unit="g/kg" value={fatPerKg} step={0.1} onChange={(v) => applyGkg(proteinPerKg, v)} result={r?.fatG != null ? `${r.fatG} g · ${formatKcal(r.fatG * 9)} kcal` : undefined} />
              <div className="flex flex-col gap-1.5">
                <span className="text-label text-fg-2">Carbs (remainder)</span>
                <span className="num flex h-9 items-center text-body text-fg-1">{carbsShown != null ? `${carbsShown} g` : '—'}</span>
                <span className="num text-body-sm text-fg-3">{carbsShown != null ? `${formatKcal(carbsShown * 4)} kcal` : ''}</span>
              </div>
            </div>
          )}
          {macroMode === 'pct' && (
            <div className="flex flex-col gap-2">
              <div className="grid gap-4 sm:grid-cols-3">
                <MacroField label="Protein" unit="%" value={pct.proteinPct} step={1} onChange={(v) => save({ macroPct: { ...pct, proteinPct: v } })} result={r?.proteinG != null ? `${r.proteinG} g` : undefined} />
                <MacroField label="Carbs" unit="%" value={pct.carbsPct} step={1} onChange={(v) => save({ macroPct: { ...pct, carbsPct: v } })} result={r?.carbsG != null ? `${r.carbsG} g` : undefined} />
                <MacroField label="Fat" unit="%" value={pct.fatPct} step={1} onChange={(v) => save({ macroPct: { ...pct, fatPct: v } })} result={r?.fatG != null ? `${r.fatG} g` : undefined} />
              </div>
              {Math.abs(pctSum - 100) > 1 && <Note>Adds up to {pctSum}%, not 100%.</Note>}
            </div>
          )}
          {macroMode === 'grams' && (
            <div className="grid gap-4 sm:grid-cols-3">
              <MacroField label="Protein" unit="g" value={input.proteinG ?? r?.proteinG ?? null} step={1} onChange={(v) => save({ proteinG: v })} />
              <MacroField label="Carbs" unit="g" value={input.carbsG ?? r?.carbsG ?? null} step={1} onChange={(v) => save({ carbsG: v })} />
              <MacroField label="Fat" unit="g" value={input.fatG ?? r?.fatG ?? null} step={1} onChange={(v) => save({ fatG: v })} />
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <MacroField
              label="Fiber"
              unit="g"
              value={input.fiberG ?? null}
              step={1}
              onChange={(v) => save({ fiberG: v })}
              result={kcal ? `14 g per 1,000 kcal suggests ${Math.round((kcal / 1000) * 14)} g` : undefined}
            />
          </div>
        </div>
      </Section>

      {/* ── water ── */}
      <Section title="Water">
        <div className="grid max-w-md grid-cols-2 gap-4">
          <NumberField
            label="Daily water"
            value={input.waterMl != null ? (imperial ? Math.round(input.waterMl / 29.5735) : input.waterMl / 1000) : null}
            onValueChange={(v) => save({ waterMl: v == null ? null : Math.round(imperial ? v * 29.5735 : v * 1000) })}
            unit={imperial ? 'fl oz' : 'L'}
            step={imperial ? 4 : 0.25}
            min={0}
            format={{ maximumFractionDigits: 2 }}
            scrub={false}
          />
          <NumberField label="Glass size" value={input.glassMl ?? 250} onValueChange={(v) => v != null && v >= 50 && save({ glassMl: v })} unit="ml" step={50} min={50} max={2000} scrub={false} />
        </div>
      </Section>

      {/* ── micronutrients ── */}
      <MicrosTable t={t} save={save} />
    </div>
  );
}

function MacroField({ label, unit, value, step, onChange, result, onClear }: { label: string; unit: string; value: number | null; step: number; onChange: (v: number) => void; result?: string; onClear?: () => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <NumberField label={label} value={value} onValueChange={(v) => v != null && v >= 0 && onChange(v)} unit={unit} step={step} min={0} format={{ maximumFractionDigits: 2 }} scrub={false} />
      <span className="num flex items-center gap-1 text-body-sm text-fg-3">
        {result}
        {onClear && (
          <Button variant="ghost" size="sm" onClick={onClear} className="ml-auto">
            Clear
          </Button>
        )}
      </span>
    </div>
  );
}

const MICRO_KEYS = NUTRIENT_KEYS.filter((k) => !['kcal', 'proteinG', 'carbsG', 'fatG', 'fiberG'].includes(k));

function MicrosTable({ t, save }: { t: NutritionTargets; save: (p: TargetsPatch, immediate?: boolean) => void }) {
  const overrides = t.input?.micros ?? {};
  const resolved = t.resolved?.micros ?? {};
  const groups = useMemo(
    () =>
      [
        { label: 'Vitamins', keys: MICRO_KEYS.filter((k) => NUTRIENT_META[k].group === 'vitamin') },
        { label: 'Minerals', keys: MICRO_KEYS.filter((k) => NUTRIENT_META[k].group === 'mineral') },
        { label: 'Other', keys: MICRO_KEYS.filter((k) => !['vitamin', 'mineral'].includes(NUTRIENT_META[k].group)) },
      ] as const,
    [],
  );
  const set = (k: NutrientKey, field: 'target' | 'max', v: number | null) => {
    const cur = overrides[k] ?? {};
    const def = field === 'target' ? NUTRIENT_META[k].dailyValue : NUTRIENT_META[k].upperLimit;
    const next = { ...cur, [field]: v === def ? undefined : v };
    if (next.target === undefined) delete next.target;
    if (next.max === undefined) delete next.max;
    const all = { ...overrides, [k]: next };
    if (!Object.keys(next).length) delete all[k];
    save({ micros: all });
  };
  const reset = (k: NutrientKey) => {
    const all = { ...overrides };
    delete all[k];
    save({ micros: all }, true);
  };
  return (
    <Section title="Micronutrients" description="Defaults are US Daily Values for adults. Change any target or limit; blank removes it.">
      <TableScroll label="Micronutrient targets">
        <table className="w-full min-w-[30rem] text-body">
          <thead>
            <tr className="text-left text-label font-normal text-fg-3">
              <th className="h-10 pr-4 font-normal">Nutrient</th>
              <th className="h-10 w-36 pr-4 font-normal">Aim for</th>
              <th className="h-10 w-36 pr-4 font-normal">Stay under</th>
              <th className="h-10 w-10" />
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.label}>
              <tr>
                <th colSpan={4} className="pt-5 pb-1.5 text-left text-label font-normal text-fg-3">
                  {g.label}
                </th>
              </tr>
              {g.keys.map((k) => {
                const m = NUTRIENT_META[k];
                const rv = resolved[k];
                const custom = !!overrides[k];
                return (
                  <tr key={k} className="border-t border-line-1">
                    <td className="h-12 pr-4 text-fg-1">{m.label}</td>
                    <td className="pr-4">
                      <NumberField label={`${m.label} target`} hideLabel size="sm" value={rv?.target ?? null} onValueChange={(v) => set(k, 'target', v)} unit={m.unit} min={0} step={m.unit === 'g' ? 1 : m.unit === 'mg' ? 1 : 1} format={{ maximumFractionDigits: 1 }} scrub={false} />
                    </td>
                    <td className="pr-4">
                      <NumberField label={`${m.label} limit`} hideLabel size="sm" value={rv?.max ?? null} onValueChange={(v) => set(k, 'max', v)} unit={m.unit} min={0} format={{ maximumFractionDigits: 1 }} scrub={false} />
                    </td>
                    <td>{custom && <IconButton label={`Reset ${m.label}`} icon={<RotateCcw />} size="sm" variant="ghost" onClick={() => reset(k)} />}</td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </TableScroll>
    </Section>
  );
}
