/**
 * Local calendar-day helpers shared by the host ledger and the renderer charts.
 *
 * A statistics "day" is the user's local day, never a UTC day: the host buckets
 * usage and the renderer lays out heatmap cells from the same `YYYY-MM-DD` keys,
 * so a token spent late at night cannot slide into the next day's column.
 *
 * Keys are parsed component-wise (never `Date.parse`) because parsing
 * `"2026-09-24"` yields UTC midnight, which is the previous local day in UTC+8.
 */

/** Local calendar day → `YYYY-MM-DD`. */
export function dayKeyOf(at: number): string {
  return formatDayKey(new Date(at));
}

/** `YYYY-MM-DD` → local midnight of that day. */
export function dayKeyToDate(key: string): Date {
  const [year, month, day] = splitDayKey(key);
  return new Date(year, month - 1, day);
}

/** Add calendar days to a key; `Date` handles month, year and DST boundaries. */
export function addDays(key: string, delta: number): string {
  const [year, month, day] = splitDayKey(key);
  return formatDayKey(new Date(year, month - 1, day + delta));
}

/** Whole-day difference (`to - from`, negative when `to` is earlier). */
export function diffDays(from: string, to: string): number {
  // Compare local midnights: a DST day is 23 hours, so 86_400_000 would round to 0.96.
  const millis = dayKeyToDate(to).getTime() - dayKeyToDate(from).getTime();
  return Math.round(millis / 86_400_000);
}

function formatDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Malformed keys fall back to 1970-01-01 so external JSON can never throw here. */
function splitDayKey(key: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return [1970, 1, 1];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
