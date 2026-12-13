/**
 * Nutrition section chrome (UX spec §1.1): the page frame with the section's sub-nav pill row
 * `Diary · Trends · Nutrients · Weight · Foods` (same look and sliding pill as TrendsNav), keeping
 * `range` in the URL across the analytics tabs. Every Nutrition page renders inside
 * <NutritionFrame>; Targets is not a tab (it opens from the Diary header gear).
 *
 *   <NutritionFrame title="Trends" toolbar={<RangeControl … />}>…sections…</NutritionFrame>
 */
import { Link, useRouterState, useSearch } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { spring } from '@/motion/tokens';
import { useReducedMotionPref } from '@/motion/prefs';
import { Page, PageHeader, type Crumb } from '@/ui';

export const NUTRITION_TABS = [
  { to: '/nutrition', label: 'Diary', match: ['/nutrition', '/nutrition/day'] },
  { to: '/nutrition/trends', label: 'Trends', match: ['/nutrition/trends'] },
  { to: '/nutrition/nutrients', label: 'Nutrients', match: ['/nutrition/nutrients'] },
  { to: '/nutrition/weight', label: 'Weight', match: ['/nutrition/weight'] },
  { to: '/nutrition/foods', label: 'Foods', match: ['/nutrition/foods', '/nutrition/meals'] },
] as const;

/** Which tab a pathname belongs to (longest match; Targets and unknown paths → none). */
export function activeNutritionTab(pathname: string): string | null {
  let best: { to: string; len: number } | null = null;
  for (const t of NUTRITION_TABS) {
    for (const m of t.match) {
      const hit = m === '/nutrition' ? pathname === '/nutrition' || pathname === '/nutrition/' : pathname === m || pathname.startsWith(`${m}/`);
      if (hit && (!best || m.length > best.len)) best = { to: t.to, len: m.length };
    }
  }
  return best?.to ?? null;
}

let lastRect: { x: number; width: number } | null = null;

export function NutritionNav() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search = useSearch({ strict: false }) as { range?: string };
  const reduce = useReducedMotionPref();
  const active = activeNutritionTab(pathname);
  const refs = useRef<Record<string, HTMLAnchorElement | null>>({});
  const [rect, setRect] = useState<{ x: number; width: number } | null>(null);
  const [from] = useState(lastRect);
  useLayoutEffect(() => {
    const measure = () => {
      const el = active ? refs.current[active] : null;
      if (!el) return setRect(null);
      const r = { x: el.offsetLeft, width: el.offsetWidth };
      setRect(r);
      lastRect = r;
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [active]);
  const keepRange = (to: string) => (search.range && ['/nutrition/trends', '/nutrition/nutrients', '/nutrition/weight'].includes(to) ? { range: search.range } : {});
  return (
    <nav aria-label="Nutrition sections" className="relative -mx-4 overflow-x-auto px-4 scrollbar-none md:mx-0 md:px-0">
      <div className="relative flex w-max items-center gap-1 md:-ml-3">
        {rect && (
          <motion.span
            aria-hidden
            className="absolute top-0 left-0 h-8 rounded-md bg-surface-2"
            initial={from && !reduce ? { x: from.x, width: from.width } : false}
            animate={{ x: rect.x, width: rect.width }}
            transition={spring.snappy}
          />
        )}
        {NUTRITION_TABS.map((it) => (
          <Link
            key={it.to}
            to={it.to}
            search={keepRange(it.to) as never}
            activeOptions={{ exact: true, includeSearch: false }}
            ref={(el) => {
              refs.current[it.to] = el;
            }}
            aria-current={active === it.to ? 'page' : undefined}
            className="relative inline-flex h-8 shrink-0 select-none items-center rounded-md px-3 text-body-sm text-fg-3 transition-colors duration-(--dur-fast) hover:text-fg-1 focus-visible:outline-offset-0 aria-[current=page]:font-medium aria-[current=page]:text-fg-1"
          >
            {it.label}
          </Link>
        ))}
      </div>
    </nav>
  );
}

export interface NutritionFrameProps {
  /** Page title (h1). Defaults to "Nutrition". */
  title?: ReactNode;
  titleText?: string;
  eyebrow?: ReactNode;
  /** The page's one control row (shown in the sticky bar; under the title on phones). */
  toolbar?: ReactNode;
  actions?: ReactNode;
  breadcrumb?: Crumb[];
  back?: boolean | { to: string };
  /** Hide the tab row (sub-pages such as a food form or Targets). */
  tabs?: boolean;
  width?: 'page' | 'prose';
  children: ReactNode;
}

export function NutritionFrame({ title = 'Nutrition', titleText, eyebrow, toolbar, actions, breadcrumb, back, tabs = true, width = 'page', children }: NutritionFrameProps) {
  return (
    <Page
      width={width}
      header={
        <PageHeader
          title={title}
          titleText={titleText}
          eyebrow={eyebrow}
          toolbar={toolbar}
          actions={actions}
          breadcrumb={breadcrumb}
          back={back === true ? { to: '/nutrition' } : back ? (back as never) : undefined}
        />
      }
    >
      {tabs && (
        <div className="-mt-4 md:-mt-6">
          <NutritionNav />
        </div>
      )}
      {children}
    </Page>
  );
}
