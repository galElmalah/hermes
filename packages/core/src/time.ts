/**
 * Calendar-date helpers. All dates are LocalDate strings ('YYYY-MM-DD') and all
 * arithmetic is done in UTC so it is DST-proof. Weeks are ISO weeks (Mon–Sun) unless a
 * WeekStartDay of 'sunday' is passed (Sun–Sat weeks, still identified by ISO week strings).
 */
import type { IsoWeek, LocalDate } from './domain';

const DAY_MS = 86_400_000;

export function parseDate(d: LocalDate): number {
  const y = Number(d.slice(0, 4));
  const m = Number(d.slice(5, 7));
  const day = Number(d.slice(8, 10));
  return Date.UTC(y, m - 1, day);
}

export function formatDate(ms: number): LocalDate {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(d: LocalDate, n: number): LocalDate {
  return formatDate(parseDate(d) + n * DAY_MS);
}

/** b − a in whole days. */
export function diffDays(a: LocalDate, b: LocalDate): number {
  return Math.round((parseDate(b) - parseDate(a)) / DAY_MS);
}

/** 1 = Monday … 7 = Sunday. */
export function isoWeekday(d: LocalDate): number {
  const wd = new Date(parseDate(d)).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/**
 * First day of the athlete's week (Settings.weekStart). Every week helper takes it explicitly and
 * defaults to 'monday' (ISO), so callers that don't care keep ISO behaviour.
 *
 * Week identifiers stay ISO week strings ('YYYY-Www') for both settings: a Sunday-start week
 * (Sun…Sat) is identified by the ISO week of the Monday inside it, i.e. the Sunday-start week is the
 * ISO week shifted one day earlier. That keeps URLs, week notes and API `isoWeek` fields stable.
 */
export type WeekStartDay = 'monday' | 'sunday';

const shiftOf = (ws: WeekStartDay | undefined) => (ws === 'sunday' ? 1 : 0);

/** 1 … 7 position of d inside its week (1 = the week's first day). */
export function weekdayIndex(d: LocalDate, ws: WeekStartDay = 'monday'): number {
  return ((isoWeekday(d) - 1 + shiftOf(ws)) % 7) + 1;
}

/** First day of the week containing d (Monday for ISO, Sunday for ws = 'sunday'). */
export function weekStart(d: LocalDate, ws: WeekStartDay = 'monday'): LocalDate {
  return addDays(d, 1 - weekdayIndex(d, ws));
}

/** Last day of the week containing d (Sunday for ISO, Saturday for ws = 'sunday'). */
export function weekEnd(d: LocalDate, ws: WeekStartDay = 'monday'): LocalDate {
  return addDays(weekStart(d, ws), 6);
}

/**
 * Identifier of the week containing d. ISO week for 'monday'; for 'sunday' the ISO week of the
 * Monday inside the Sun…Sat week (see WeekStartDay).
 */
export function isoWeekOf(d: LocalDate, ws: WeekStartDay = 'monday'): IsoWeek {
  // Sunday-start weeks: Sunday belongs with the following Monday's ISO week.
  const m = addDays(weekStart(d, ws), shiftOf(ws));
  // The ISO year is the year of the week's Thursday.
  const thursday = addDays(m, 3);
  const year = Number(thursday.slice(0, 4));
  const week1Start = weekStart(`${year}-01-04`);
  const week = Math.floor(diffDays(week1Start, m) / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** First day of the given week (Monday of the ISO week; the Sunday before it for ws = 'sunday'). */
export function isoWeekStart(w: IsoWeek, ws: WeekStartDay = 'monday'): LocalDate {
  const year = Number(w.slice(0, 4));
  const week = Number(w.slice(6, 8));
  return addDays(weekStart(`${year}-01-04`), (week - 1) * 7 - shiftOf(ws));
}

/** Week identifier n weeks after w (independent of the week start). */
export function addWeeks(w: IsoWeek, n: number): IsoWeek {
  return isoWeekOf(addDays(isoWeekStart(w), n * 7));
}

/** Inclusive list of dates from a to b. */
export function eachDay(a: LocalDate, b: LocalDate): LocalDate[] {
  const out: LocalDate[] = [];
  for (let t = parseDate(a), end = parseDate(b); t <= end; t += DAY_MS) out.push(formatDate(t));
  return out;
}

/** Inclusive list of week identifiers touching [a, b] for the given week start. */
export function eachWeek(a: LocalDate, b: LocalDate, ws: WeekStartDay = 'monday'): IsoWeek[] {
  const out: IsoWeek[] = [];
  for (let d = weekStart(a, ws); d <= b; d = addDays(d, 7)) out.push(isoWeekOf(d, ws));
  return out;
}

export function compareDates(a: LocalDate, b: LocalDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Local calendar date of an instant given a UTC offset in minutes. */
export function localDateOf(instantIso: string, utcOffsetMin: number): LocalDate {
  return formatDate(Date.parse(instantIso) + utcOffsetMin * 60_000);
}

/** Today's local date in an IANA timezone. */
export function todayIn(timezone: string, now: Date = new Date()): LocalDate {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    return parts.slice(0, 10);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/**
 * Local date-time ("YYYY-MM-DDTHH:MM:SS", no offset) of an instant in an IANA timezone
 * (UTC when the zone is unknown).
 */
export function localDateTimeIn(timezone: string, now: Date = new Date()): string {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(now)
        .map((p) => [p.type, p.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
  } catch {
    return now.toISOString().slice(0, 19);
  }
}
