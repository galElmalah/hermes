/**
 * Default palette commands (Navigate / Create / Actions) + a natural date source
 * ("dec 24", "next tue", "w48", "+2w", "2026-12-24"). Features add their own sources with
 * `usePaletteSource` (see src/ui/palette/registry.ts).
 */
import { addDays, isoWeekOf, isoWeekStart, isoWeekday, type WeekStartDay } from '@cadence/core/time';
import { getWeekStartPref } from '@/lib/weekStart';
import { SPORT_META, type Sport } from '@cadence/core';
import type { AnyRouter } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import {
  Apple,
  Backpack,
  BookCopy,
  CalendarCheck,
  Bot,
  CalendarDays,
  CalendarRange,
  ChartSpline,
  Gauge,
  History,
  Keyboard,
  LayoutGrid,
  Flag,
  Moon,
  NotebookPen,
  PanelLeft,
  Plus,
  RefreshCw,
  Settings,
  Smartphone,
  Sparkle,
  Scale,
  Sunrise, CircleUserRound } from 'lucide-react';
import { api, call } from '@/lib/api';
import { formatDateMedium, formatIsoWeekRange } from '@/lib/format';
import { localToday } from '@/lib/hooks/useToday';
import { setMotionPref, isReducedMotion } from '@/motion/prefs';
import { SportGlyph } from '@/ui/domain/SportGlyph';
import { registerPaletteSource, type PaletteCommand } from '@/ui/palette/registry';
import { toggleTheme } from './theme';
import { mealNow } from '@/features/nutrition/model';
import { nutritionToday } from '@/features/nutrition/today';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/** Parses a natural date query relative to today. Returns a LocalDate, an IsoWeek, or null. */
export function parseDateQuery(q: string, today: string, ws: WeekStartDay = 'monday'): { date?: string; week?: string } | null {
  const t = q.trim().toLowerCase();
  if (!t) return null;
  if (t === 'today' || t === 'tod') return { date: today };
  if (t === 'tomorrow' || t === 'tmr' || t === 'tom') return { date: addDays(today, 1) };
  if (t === 'yesterday') return { date: addDays(today, -1) };
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) return { date: t };
  m = /^([+-])(\d{1,3})\s*([dw])$/.exec(t);
  if (m) {
    const n = Number(m[2]) * (m[3] === 'w' ? 7 : 1) * (m[1] === '-' ? -1 : 1);
    return m[3] === 'w' ? { week: isoWeekOf(addDays(today, n), ws) } : { date: addDays(today, n) };
  }
  m = /^(?:w|wk|week)\s*(\d{1,2})$/.exec(t);
  if (m) {
    const n = Number(m[1]);
    if (n < 1 || n > 53) return null;
    const year = Number(isoWeekOf(today, ws).slice(0, 4));
    return { week: `${year}-W${String(n).padStart(2, '0')}` };
  }
  m = /^(?:(next|this)\s+)?(mon|tue|wed|thu|fri|sat|sun)[a-z]*$/.exec(t);
  if (m) {
    const target = DAYS.indexOf(m[2]!) + 1;
    // The next upcoming occurrence ("tue" and "next tue" both mean the coming Tuesday).
    let delta = (target - isoWeekday(today) + 7) % 7;
    if (delta === 0 && m[1] !== 'this') delta = 7;
    return { date: addDays(today, delta) };
  }
  m = /^(\d{1,2})\s+([a-z]{3})[a-z]*$/.exec(t) ?? null;
  const m2 = /^([a-z]{3})[a-z]*\s+(\d{1,2})$/.exec(t);
  const day = m ? Number(m[1]) : m2 ? Number(m2[2]) : NaN;
  const mon = m ? MONTHS.indexOf(m[2]!) : m2 ? MONTHS.indexOf(m2[1]!) : -1;
  if (mon >= 0 && day >= 1 && day <= 31) {
    let year = Number(today.slice(0, 4));
    let d = `${year}-${String(mon + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    // choose the nearest occurrence (within ±6 months)
    if (d < addDays(today, -183)) d = `${++year}${d.slice(4)}`;
    else if (d > addDays(today, 183)) d = `${--year}${d.slice(4)}`;
    return { date: d };
  }
  return null;
}

const SEARCH_ICON: Record<string, ReactNode> = {
  date: <CalendarDays />,
  week: <CalendarRange />,
  month: <CalendarDays />,
  workout: <CalendarCheck />,
  activity: <History />,
  template: <BookCopy />,
  event: <Flag />,
};

let installed = false;

export function installDefaultCommands(router: AnyRouter, opts: { toggleRail: () => void }) {
  if (installed) return;
  installed = true;
  const go = (to: string, search?: Record<string, unknown>) => () => void router.navigate({ to, search } as never);

  const nav: PaletteCommand[] = [
    { id: 'nav.today', group: 'Navigate', title: 'Today', icon: <Sunrise />, kbd: 'g t', perform: go('/today') },
    { id: 'nav.calendar', group: 'Navigate', title: 'Calendar', icon: <CalendarDays />, kbd: 'g c', perform: go('/calendar') },
    { id: 'nav.agenda', group: 'Navigate', title: 'Agenda', icon: <CalendarRange />, perform: go('/calendar/agenda') },
    { id: 'nav.thisweek', group: 'Navigate', title: 'This week', subtitle: 'Weekly review', icon: <CalendarRange />, keywords: ['review', 'week'], perform: () => void router.navigate({ to: '/week/$isoWeek', params: { isoWeek: isoWeekOf(localToday(), getWeekStartPref()) } } as never) },
    { id: 'nav.nutrition', group: 'Navigate', title: 'Nutrition', icon: <Apple />, kbd: 'g n', keywords: ['food', 'diary', 'calories', 'macros', 'kcal', 'eat', 'log'], perform: go('/nutrition') },
    { id: 'nav.nutrition.targets', group: 'Navigate', title: 'Nutrition targets', subtitle: 'Nutrition', icon: <Apple />, keywords: ['calories', 'macros', 'protein', 'tdee', 'deficit', 'goal'], perform: go('/nutrition/targets') },
    { id: 'nav.nutrition.foods', group: 'Navigate', title: 'My foods', subtitle: 'Nutrition', icon: <Apple />, keywords: ['custom food', 'saved meals', 'recipes'], perform: go('/nutrition/foods') },
    { id: 'nav.trends', group: 'Navigate', title: 'Trends', icon: <ChartSpline />, kbd: 'g r', perform: go('/trends') },
    { id: 'nav.fitness', group: 'Navigate', title: 'Fitness, Fatigue & Form', subtitle: 'Trends', icon: <Gauge />, keywords: ['pmc', 'ctl', 'form'], perform: go('/trends/fitness') },
    { id: 'nav.volume', group: 'Navigate', title: 'Volume & load', subtitle: 'Trends', icon: <ChartSpline />, perform: go('/trends/volume') },
    { id: 'nav.intensity', group: 'Navigate', title: 'Intensity distribution', subtitle: 'Trends', icon: <ChartSpline />, perform: go('/trends/intensity') },
    { id: 'nav.peaks', group: 'Navigate', title: 'Peaks & bests', subtitle: 'Trends', icon: <ChartSpline />, keywords: ['power curve', 'records', 'pr'], perform: go('/trends/peaks') },
    { id: 'nav.wellness', group: 'Navigate', title: 'Wellness', subtitle: 'Trends', icon: <ChartSpline />, keywords: ['hrv', 'sleep'], perform: go('/trends/wellness') },
    { id: 'nav.weight', group: 'Navigate', title: 'Weight', subtitle: 'Nutrition', icon: <Scale />, keywords: ['weight', 'body', 'kg', 'goal', 'scale'], perform: go('/nutrition/weight') },
    { id: 'nav.nutrition.trends', group: 'Navigate', title: 'Nutrition trends', subtitle: 'Nutrition', icon: <Apple />, keywords: ['intake', 'calories', 'deficit', 'energy balance', 'macros', 'maintenance', 'tdee', 'adherence'], perform: go('/nutrition/trends') },
    { id: 'nav.nutrition.nutrients', group: 'Navigate', title: 'Nutrients', subtitle: 'Nutrition', icon: <Apple />, keywords: ['vitamins', 'minerals', 'micronutrients', 'iron', 'fiber', 'sodium', 'rda'], perform: go('/nutrition/nutrients') },
    { id: 'nav.activities', group: 'Navigate', title: 'Activities', icon: <History />, kbd: 'g a', perform: go('/activities') },
    { id: 'nav.athlete', group: 'Navigate', title: 'Athlete', icon: <CircleUserRound />, kbd: 'g p', keywords: ['profile', 'me', 'gear', 'shoes', 'bike', 'records', 'thresholds'], perform: go('/athlete') },
    { id: 'nav.library', group: 'Navigate', title: 'Library', icon: <BookCopy />, kbd: 'g l', keywords: ['templates'], perform: go('/library') },
    { id: 'nav.journal', group: 'Navigate', title: 'Journal', icon: <NotebookPen />, kbd: 'g j', keywords: ['notes'], perform: go('/journal') },
    { id: 'nav.settings', group: 'Navigate', title: 'Settings', icon: <Settings />, kbd: 'g s', perform: go('/settings/profile') },
    { id: 'nav.zones', group: 'Navigate', title: 'Zones & thresholds', subtitle: 'Settings', icon: <Settings />, keywords: ['ftp', 'lthr', 'css'], perform: go('/settings/zones') },
    { id: 'nav.gear', group: 'Navigate', title: 'Gear', subtitle: 'Settings', icon: <Backpack />, keywords: ['shoes', 'bike', 'kit', 'mileage', 'retire'], perform: go('/settings/gear') },
    { id: 'nav.garmin', group: 'Navigate', title: 'Garmin connection', subtitle: 'Settings', icon: <RefreshCw />, perform: go('/settings/garmin') },
    { id: 'nav.synclog', group: 'Navigate', title: 'Sync log', subtitle: 'Settings', icon: <RefreshCw />, perform: go('/settings/sync') },
    { id: 'nav.devices', group: 'Navigate', title: 'Devices', subtitle: 'Settings', icon: <Smartphone />, keywords: ['iphone', 'ios', 'app', 'mobile', 'phone', 'token', 'revoke'], perform: go('/settings/devices') },
    { id: 'nav.agents', group: 'Navigate', title: 'Agents', subtitle: 'Settings', icon: <Bot />, keywords: ['agent', 'mcp', 'claude', 'codex', 'ai', 'token', 'oauth', 'revoke'], perform: go('/settings/agents') },
    { id: 'nav.appearance', group: 'Navigate', title: 'Appearance', subtitle: 'Settings', icon: <Settings />, keywords: ['theme', 'dark', 'light'], perform: go('/settings/appearance') },
  ];

  const sports: Sport[] = ['run', 'bike', 'swim', 'row', 'strength'];
  const create: PaletteCommand[] = [
    { id: 'create.workout', group: 'Create', title: 'New workout', icon: <Plus />, kbd: 'n', perform: go('/workouts/new') },
    {
      id: 'nutrition.add',
      group: 'Create',
      title: 'Add food',
      icon: <Apple />,
      keywords: ['log', 'food', 'meal', 'eat', 'quick add', 'calories'],
      perform: () => void router.navigate({ to: '/nutrition/day/$date', params: { date: nutritionToday() }, search: { add: mealNow() } } as never),
    },
    {
      id: 'nutrition.quick',
      group: 'Create',
      title: 'Quick add calories',
      icon: <Apple />,
      keywords: ['log', 'kcal', 'snack'],
      perform: () => void router.navigate({ to: '/nutrition/day/$date', params: { date: nutritionToday() }, search: { add: mealNow(), panel: 'quick' } } as never),
    },
    ...sports.map<PaletteCommand>((sp) => ({
      id: `create.${sp}`,
      group: 'Create',
      title: `New ${SPORT_META[sp].label.toLowerCase()}`,
      icon: <SportGlyph sport={sp} />,
      keywords: [sp],
      perform: go('/workouts/new', { sport: sp }),
    })),
  ];

  const actions: PaletteCommand[] = [
    { id: 'act.theme', group: 'Actions', title: 'Toggle light / dark', icon: <Moon />, kbd: 'shift+t', keywords: ['theme', 'dark mode'], perform: toggleTheme, keepOpen: true },
    { id: 'act.rail', group: 'Actions', title: 'Toggle sidebar', icon: <PanelLeft />, kbd: '[', perform: opts.toggleRail },
    { id: 'act.motion', group: 'Actions', title: 'Toggle reduced motion', icon: <Sparkle />, keywords: ['animation', 'accessibility'], perform: () => setMotionPref(isReducedMotion() ? 'full' : 'reduced'), keepOpen: true },
    { id: 'act.shortcuts', group: 'Actions', title: 'Keyboard shortcuts', icon: <Keyboard />, kbd: '?', perform: go('/settings/shortcuts') },
    { id: 'act.gallery', group: 'Actions', title: 'Design system gallery', subtitle: '/dev/gallery', icon: <LayoutGrid />, keywords: ['components', 'ui'], perform: go('/dev/gallery') },
  ];

  registerPaletteSource({ id: 'shell.static', commands: [...nav, ...create, ...actions] });

  // Server search (GET /api/search): workouts, activities, templates, events and jump targets the
  // client parser does not know ("next race", "december 2026"). Results arrive pre-filtered.
  registerPaletteSource({
    id: 'shell.search',
    minQuery: 2,
    search: async (q, signal) => {
      const res = await call(api.search.$get({ query: { q } }, { init: { signal } }));
      const localDate = parseDateQuery(q, localToday()) != null;
      const out: PaletteCommand[] = [];
      for (const g of res.groups) {
        for (const it of g.items) {
          // The client date source already offers day/week jumps for this query.
          if (g.type === 'jump' && localDate && (it.type === 'date' || it.type === 'week')) continue;
          out.push({
            id: `search.${it.type}.${it.id}`,
            group: g.type === 'jump' ? 'Go to' : g.label,
            title: it.title,
            subtitle: it.subtitle,
            icon: SEARCH_ICON[it.type] ?? <CalendarDays />,
            perform: () => void router.navigate({ to: it.href } as never),
          });
        }
      }
      return out;
    },
  });

  registerPaletteSource({
    id: 'shell.dates',
    group: 'Jump to date',
    minQuery: 2,
    search: (q) => {
      const today = localToday();
      const ws = getWeekStartPref();
      const r = parseDateQuery(q, today, ws);
      if (!r) return [];
      if (r.week) {
        const start = isoWeekStart(r.week, ws);
        return [
          { id: `date.week.${r.week}`, group: 'Jump to date', title: `Week ${Number(r.week.slice(6))}`, subtitle: formatIsoWeekRange(r.week, true, ws), icon: <CalendarRange />, perform: () => void router.navigate({ to: '/calendar/week/$isoWeek', params: { isoWeek: r.week } } as never) },
          { id: `date.review.${r.week}`, group: 'Jump to date', title: `Review week ${Number(r.week.slice(6))}`, subtitle: formatDateMedium(start), icon: <CalendarRange />, perform: () => void router.navigate({ to: '/week/$isoWeek', params: { isoWeek: r.week } } as never) },
        ];
      }
      const d = r.date!;
      return [
        { id: `date.day.${d}`, group: 'Jump to date', title: formatDateMedium(d, true), subtitle: 'Open day', icon: <CalendarDays />, perform: () => void router.navigate({ to: '/calendar/day/$date', params: { date: d } } as never) },
        { id: `date.new.${d}`, group: 'Jump to date', title: `New workout on ${formatDateMedium(d)}`, icon: <Plus />, perform: go('/workouts/new', { date: d }) },
      ];
    },
  });
}
