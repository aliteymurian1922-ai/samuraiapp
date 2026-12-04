import { getZonedParts, zonedTimeToUtc } from "./timezone";

/**
 * Working calendar for the auto-scheduling engine.
 *
 * A working day is described by one or more windows expressed in minutes from
 * local midnight (e.g. 09:00–12:30 → 540–750). The calendar turns those local
 * windows into absolute UTC intervals for a requested horizon.
 */

export type TimeWindow = {
  /** Minutes from local midnight, 0–1440. */
  startMinute: number;
  /** Minutes from local midnight, 0–1440. Must be greater than startMinute. */
  endMinute: number;
};

export type WorkingDay = {
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
  windows: TimeWindow[];
};

export type SchedulingSettings = {
  timezone: string;
  workingDays: WorkingDay[];
  /** "YYYY-MM-DD" dates (in `timezone`) that are not working days. */
  holidays: string[];
  defaultTaskMinutes: number;
  autoAssign: boolean;
  allowOvertime: boolean;
  horizonDays: number;
};

export type WorkingWindow = {
  start: number;
  end: number;
  /** Local calendar day, "YYYY-MM-DD". */
  dayKey: string;
  /** Local Saturday that starts the week, "YYYY-MM-DD". */
  weekKey: string;
  weekday: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SCAN_DAYS = 1500;

const FULL_DAY: TimeWindow[] = [
  { startMinute: 9 * 60, endMinute: 12 * 60 + 30 },
  { startMinute: 13 * 60 + 30, endMinute: 17 * 60 + 30 },
];

const HALF_DAY: TimeWindow[] = [{ startMinute: 9 * 60, endMinute: 13 * 60 }];

/** Saturday–Wednesday full days, Thursday half day, Friday off. */
export const DEFAULT_WORKING_DAYS: WorkingDay[] = [
  { weekday: 6, windows: FULL_DAY },
  { weekday: 0, windows: FULL_DAY },
  { weekday: 1, windows: FULL_DAY },
  { weekday: 2, windows: FULL_DAY },
  { weekday: 3, windows: FULL_DAY },
  { weekday: 4, windows: HALF_DAY },
];

export const DEFAULT_SCHEDULING_SETTINGS: SchedulingSettings = {
  timezone: "Asia/Tehran",
  workingDays: DEFAULT_WORKING_DAYS,
  holidays: [],
  defaultTaskMinutes: 60,
  autoAssign: false,
  allowOvertime: false,
  horizonDays: 120,
};

export const WEEKDAY_LABELS_FA = [
  "یکشنبه",
  "دوشنبه",
  "سه‌شنبه",
  "چهارشنبه",
  "پنجشنبه",
  "جمعه",
  "شنبه",
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Sorts, clamps and merges overlapping windows; drops empty days. */
export function normalizeWorkingDays(days: WorkingDay[] | null | undefined): WorkingDay[] {
  const byWeekday = new Map<number, TimeWindow[]>();

  for (const day of days ?? []) {
    if (!day || day.weekday < 0 || day.weekday > 6) continue;
    const windows = (day.windows ?? [])
      .map((window) => ({
        startMinute: clamp(Math.round(window.startMinute), 0, 1440),
        endMinute: clamp(Math.round(window.endMinute), 0, 1440),
      }))
      .filter((window) => window.endMinute > window.startMinute);

    if (windows.length === 0) continue;
    byWeekday.set(day.weekday, [...(byWeekday.get(day.weekday) ?? []), ...windows]);
  }

  return [...byWeekday.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([weekday, windows]) => ({ weekday, windows: mergeWindows(windows) }));
}

function mergeWindows(windows: TimeWindow[]): TimeWindow[] {
  const sorted = [...windows].sort((a, b) => a.startMinute - b.startMinute);
  const merged: TimeWindow[] = [];
  for (const window of sorted) {
    const last = merged[merged.length - 1];
    if (last && window.startMinute <= last.endMinute) {
      last.endMinute = Math.max(last.endMinute, window.endMinute);
    } else {
      merged.push({ ...window });
    }
  }
  return merged;
}

export function workingDaysPerWeek(settings: SchedulingSettings): number {
  return Math.max(1, normalizeWorkingDays(settings.workingDays).length);
}

export function weeklyWindowMinutes(settings: SchedulingSettings): number {
  return normalizeWorkingDays(settings.workingDays).reduce(
    (total, day) => total + day.windows.reduce((sum, window) => sum + (window.endMinute - window.startMinute), 0),
    0,
  );
}

export function minutesToTime(minutes: number): string {
  const safe = clamp(Math.round(minutes), 0, 1440);
  const hour = Math.floor(safe / 60);
  const minute = safe % 60;
  return `${pad(hour)}:${pad(minute)}`;
}

export function timeToMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 24 || minute > 59) return null;
  const total = hour * 60 + minute;
  return total > 1440 ? null : total;
}

/**
 * Expands the working calendar into absolute windows between `fromMs` and
 * `toMs` (both inclusive of overlap). Windows are returned in chronological
 * order and never overlap.
 */
export function buildWorkingWindows(
  settings: SchedulingSettings,
  fromMs: number,
  toMs: number,
): WorkingWindow[] {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return [];

  const timezone = settings.timezone;
  const byWeekday = new Map<number, TimeWindow[]>();
  for (const day of normalizeWorkingDays(settings.workingDays)) {
    byWeekday.set(day.weekday, day.windows);
  }
  if (byWeekday.size === 0) return [];

  const holidays = new Set(settings.holidays ?? []);
  const first = getZonedParts(new Date(fromMs), timezone);
  const result: WorkingWindow[] = [];

  for (let offset = 0; offset < MAX_SCAN_DAYS; offset += 1) {
    // Treat the local date as a pure calendar date; Date.UTC normalises overflow.
    const calendarDate = new Date(Date.UTC(first.year, first.month - 1, first.day + offset));
    const year = calendarDate.getUTCFullYear();
    const month = calendarDate.getUTCMonth() + 1;
    const day = calendarDate.getUTCDate();
    const weekday = calendarDate.getUTCDay();
    const dayKey = `${year}-${pad(month)}-${pad(day)}`;

    const dayWindows = byWeekday.get(weekday);
    if (!dayWindows || holidays.has(dayKey)) continue;

    const firstStart = zonedTimeToUtc(
      { year, month, day, hour: Math.floor(dayWindows[0].startMinute / 60), minute: dayWindows[0].startMinute % 60 },
      timezone,
    ).getTime();

    // Days are visited in order, so once a day starts past the horizon we are done.
    if (firstStart >= toMs) break;

    for (const window of dayWindows) {
      const start = zonedTimeToUtc(
        { year, month, day, hour: Math.floor(window.startMinute / 60), minute: window.startMinute % 60 },
        timezone,
      ).getTime();
      const end = zonedTimeToUtc(
        { year, month, day, hour: Math.floor(window.endMinute / 60), minute: window.endMinute % 60 },
        timezone,
      ).getTime();

      const clampedStart = Math.max(start, fromMs);
      const clampedEnd = Math.min(end, toMs);
      if (clampedEnd <= clampedStart) continue;

      result.push({
        start: clampedStart,
        end: clampedEnd,
        dayKey,
        weekKey: weekKeyFor(year, month, day, weekday),
        weekday,
      });
    }
  }

  return result;
}

/** Saturday that starts the week containing the given local calendar date. */
function weekKeyFor(year: number, month: number, day: number, weekday: number): string {
  const dayNumber = Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
  const saturday = new Date((dayNumber - ((weekday + 1) % 7)) * DAY_MS);
  return `${saturday.getUTCFullYear()}-${pad(saturday.getUTCMonth() + 1)}-${pad(saturday.getUTCDate())}`;
}

/** Local calendar day, week and weekday for an instant. */
export function getLocalDayInfo(date: Date, timeZone: string): { dayKey: string; weekKey: string; weekday: number } {
  const parts = getZonedParts(date, timeZone);
  return {
    dayKey: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    weekKey: weekKeyFor(parts.year, parts.month, parts.day, parts.weekday),
    weekday: parts.weekday,
  };
}

/** Start of the next local day after the day containing `ms`. */
export function endOfLocalDay(ms: number, timeZone: string): number {
  const parts = getZonedParts(new Date(ms), timeZone);
  return zonedTimeToUtc({ year: parts.year, month: parts.month, day: parts.day + 1 }, timeZone).getTime();
}

/** Splits an interval at local midnight so load can be attributed per day. */
export function splitByLocalDay(
  startMs: number,
  endMs: number,
  timeZone: string,
): { dayKey: string; weekKey: string; start: number; end: number }[] {
  const pieces: { dayKey: string; weekKey: string; start: number; end: number }[] = [];
  let cursor = startMs;
  let guard = 0;

  while (cursor < endMs && guard < MAX_SCAN_DAYS) {
    const parts = getZonedParts(new Date(cursor), timeZone);
    const nextMidnight = zonedTimeToUtc({ year: parts.year, month: parts.month, day: parts.day + 1 }, timeZone).getTime();
    const pieceEnd = Math.min(endMs, nextMidnight);
    pieces.push({
      dayKey: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
      weekKey: weekKeyFor(parts.year, parts.month, parts.day, parts.weekday),
      start: cursor,
      end: pieceEnd,
    });
    cursor = pieceEnd;
    guard += 1;
  }

  return pieces;
}
