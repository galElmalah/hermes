/** Race (event) finish times typed by the athlete. Pure; shared by the event page and tests. */
import { parseDuration } from './format';

/**
 * "39:30" / "3:15" / "1:28:30" / "3h15" → seconds (null when unparseable). Two-part clock times
 * read as m:ss for races under 15 km and h:mm for longer ones (a 10K in "39:30", a marathon in
 * "3:15"); without a distance, a single leading digit means h:mm ("1:30") and two mean m:ss ("19:45").
 */
export function parseRaceTime(text: string, distanceM?: number): number | null {
  const twoPart = distanceM != null && distanceM > 0 ? (distanceM < 15_000 ? 'm:ss' : 'h:mm') : /^\s*\d:/.test(text) ? 'h:mm' : 'm:ss';
  const sec = parseDuration(text, { twoPart });
  return sec != null && sec > 0 ? sec : null;
}
