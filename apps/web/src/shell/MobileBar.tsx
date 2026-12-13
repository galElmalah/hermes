/**
 * Mobile (< 768px) bottom bar: Today · Calendar · ＋ · Nutrition · More (nutrition UX spec §1.1;
 * Trends is the first entry of More). On /nutrition* the ＋ reads "Add food" and opens the add-food
 * sheet for the shown day and the meal that fits the time; elsewhere it is "New workout".
 * Fully opaque chrome surface (never see-through) with a neutral line-1 hairline on top; pages
 * reserve `--bottom-bar-h` (bar + safe-area inset) at their end so nothing sits under it. Active = surface pill + fg-1; ＋ is NEUTRAL (the accent
 * belongs to each page's own primary action).
 * ＋ opens the create page (a route, so Back closes it). More = a small menu with the rest.
 * The active item carries `nav-pill` (the rail is not rendered on mobile, so names stay unique).
 */
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { Apple, BookCopy, CalendarDays, ChartSpline, CircleUserRound, Ellipsis, History, Moon, NotebookPen, Plus, Settings, Sun, Sunrise } from 'lucide-react';
import { openAddFood } from '@/features/nutrition/addStore';
import { mealNow } from '@/features/nutrition/model';
import { nutritionToday } from '@/features/nutrition/today';
import { motion } from 'motion/react';
import { cn } from '@/lib/cn';
import { spring } from '@/motion/tokens';
import { Menu } from '@/ui/Menu';
import { activeNav, NAV, SETTINGS_NAV } from './nav';
import { toggleTheme, useTheme } from './theme';

const plusCls =
  'flex size-11 items-center justify-center rounded-full bg-surface-active text-fg-1 outline-none active:bg-gray-6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus light:bg-surface-3';

const tabCls =
  'relative flex h-full flex-1 flex-col items-center justify-center gap-1 text-[0.6875rem] font-medium outline-none transition-colors duration-(--dur-fast) focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-focus';

export function MobileBar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const active = activeNav(pathname);
  const router = useRouter();
  const { resolved } = useTheme();
  const BAR = ['/today', '/calendar', '/nutrition'];
  const moreActive = !!active && !BAR.includes(active.to);
  const onNutrition = pathname === '/nutrition' || pathname.startsWith('/nutrition/');
  const addFood = () => {
    const m = /^\/nutrition\/day\/(\d{4}-\d{2}-\d{2})/.exec(pathname);
    const meal = mealNow();
    if (m || pathname === '/nutrition' || pathname === '/nutrition/') {
      // diary: mirror into ?add= so Back closes the sheet
      void router.navigate({ to: '.', search: (p: Record<string, unknown>) => ({ ...p, add: meal }) } as never);
    } else {
      openAddFood({ date: nutritionToday(), meal });
    }
  };

  const Tab = ({ to, label, Icon }: { to: '/today' | '/calendar' | '/nutrition'; label: string; Icon: typeof Sunrise }) => {
    const on = active?.to === to;
    return (
      <Link to={to} className={cn(tabCls, on ? 'text-fg-1' : 'text-fg-3')} aria-current={on ? 'page' : undefined}>
        {on && <span className="absolute top-1.5 h-8 w-14 rounded-full bg-surface-3" style={{ viewTransitionName: 'nav-pill' }} aria-hidden />}
        <Icon className="relative size-5" strokeWidth={on ? 2 : 1.75} />
        <span className="relative">{label}</span>
      </Link>
    );
  };

  return (
    <nav
      aria-label="Primary"
      className="glass fixed inset-x-0 bottom-0 z-(--z-rail) border-t border-line-1 pb-safe"
    >
      <div className="mx-auto flex h-16 max-w-lg items-stretch px-2">
        <Tab to="/today" label="Today" Icon={Sunrise} />
        <Tab to="/calendar" label="Calendar" Icon={CalendarDays} />
        <div className="flex flex-1 items-center justify-center">
          <motion.span whileTap={{ scale: 0.92 }} transition={spring.snappy} className="block">
            {onNutrition ? (
              <button type="button" onClick={addFood} aria-label="Add food" className={plusCls}>
                <Plus className="size-5" strokeWidth={2} />
              </button>
            ) : (
              <Link to="/workouts/new" aria-label="New workout" className={plusCls}>
                <Plus className="size-5" strokeWidth={2} />
              </Link>
            )}
          </motion.span>
        </div>
        <Tab to="/nutrition" label="Nutrition" Icon={Apple} />
        <Menu
          side="top"
          align="end"
          trigger={
            <button type="button" className={cn(tabCls, moreActive ? 'text-fg-1' : 'text-fg-3')} aria-label="More">
              {moreActive && <span className="absolute top-1.5 h-8 w-14 rounded-full bg-surface-3" style={{ viewTransitionName: 'nav-pill' }} aria-hidden />}
              <Ellipsis className="relative size-5" />
              <span className="relative">More</span>
            </button>
          }
          items={[
            ...NAV.filter((n) => !BAR.includes(n.to)).map((n) => ({
              label: n.label,
              icon: n.to === '/trends' ? <ChartSpline /> : n.to === '/activities' ? <History /> : n.to === '/athlete' ? <CircleUserRound /> : n.to === '/library' ? <BookCopy /> : <NotebookPen />,
              onSelect: () => void router.navigate({ to: n.to }),
            })),
            { label: SETTINGS_NAV.label, icon: <Settings />, onSelect: () => void router.navigate({ to: SETTINGS_NAV.to }) },
            { type: 'separator' as const },
            { label: resolved === 'dark' ? 'Light theme' : 'Dark theme', icon: resolved === 'dark' ? <Sun /> : <Moon />, onSelect: toggleTheme },
          ]}
        />
      </div>
    </nav>
  );
}
