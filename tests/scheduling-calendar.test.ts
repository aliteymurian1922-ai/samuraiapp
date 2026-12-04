import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCHEDULING_SETTINGS,
  buildWorkingWindows,
  endOfLocalDay,
  getLocalDayInfo,
  minutesToTime,
  normalizeWorkingDays,
  splitByLocalDay,
  timeToMinutes,
  weeklyWindowMinutes,
  workingDaysPerWeek,
  type SchedulingSettings,
  type WorkingDay,
} from "@/lib/scheduling/calendar";
import { formatDateKey, getWeekday, getZonedParts, isValidTimeZone, zonedTimeToUtc } from "@/lib/scheduling/timezone";

const TZ = "Asia/Tehran";
const SATURDAY_9AM = Date.parse("2026-12-05T09:00:00+03:30");

const fullWeek: WorkingDay[] = [6, 0, 1, 2, 3, 4].map((weekday) => ({
  weekday,
  windows: [{ startMinute: 9 * 60, endMinute: 17 * 60 }],
}));

function settings(overrides: Partial<SchedulingSettings> = {}): SchedulingSettings {
  return { ...DEFAULT_SCHEDULING_SETTINGS, timezone: TZ, workingDays: fullWeek, holidays: [], ...overrides };
}

describe("timezone helpers", () => {
  it("converts local wall-clock time to UTC", () => {
    expect(zonedTimeToUtc({ year: 2026, month: 12, day: 5, hour: 9, minute: 0 }, TZ).toISOString()).toBe(
      "2026-12-05T05:30:00.000Z",
    );
    expect(zonedTimeToUtc({ year: 2026, month: 12, day: 5 }, "UTC").toISOString()).toBe("2026-12-05T00:00:00.000Z");
  });

  it("reads local parts and weekday", () => {
    const parts = getZonedParts(new Date(SATURDAY_9AM), TZ);
    expect(parts).toMatchObject({ year: 2026, month: 12, day: 5, hour: 9, minute: 0, weekday: 6 });
    expect(getWeekday(new Date(SATURDAY_9AM), TZ)).toBe(6);
    expect(formatDateKey(new Date(SATURDAY_9AM), TZ)).toBe("2026-12-05");
  });

  it("validates time zone identifiers", () => {
    expect(isValidTimeZone("Asia/Tehran")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
  });
});

describe("normalizeWorkingDays", () => {
  it("sorts days, merges overlapping windows and drops invalid ones", () => {
    const result = normalizeWorkingDays([
      { weekday: 1, windows: [{ startMinute: 600, endMinute: 700 }, { startMinute: 540, endMinute: 630 }] },
      { weekday: 0, windows: [{ startMinute: 540, endMinute: 540 }] },
      { weekday: 9, windows: [{ startMinute: 540, endMinute: 600 }] },
      { weekday: 6, windows: [{ startMinute: -30, endMinute: 2000 }] },
    ]);

    expect(result.map((day) => day.weekday)).toEqual([1, 6]);
    expect(result[0].windows).toEqual([{ startMinute: 540, endMinute: 700 }]);
    expect(result[1].windows).toEqual([{ startMinute: 0, endMinute: 1440 }]);
  });

  it("returns an empty list for missing input", () => {
    expect(normalizeWorkingDays(null)).toEqual([]);
    expect(normalizeWorkingDays(undefined)).toEqual([]);
  });
});

describe("time helpers", () => {
  it("converts between minutes and HH:MM", () => {
    expect(minutesToTime(540)).toBe("09:00");
    expect(minutesToTime(1020)).toBe("17:00");
    expect(minutesToTime(1440)).toBe("24:00");
    expect(timeToMinutes("09:30")).toBe(570);
    expect(timeToMinutes("24:00")).toBe(1440);
    expect(timeToMinutes("9:5")).toBeNull();
    expect(timeToMinutes("25:00")).toBeNull();
  });
});

describe("working calendar", () => {
  it("expands working days into ordered, non-overlapping windows", () => {
    const windows = buildWorkingWindows(settings(), SATURDAY_9AM, SATURDAY_9AM + 7 * 24 * 60 * 60 * 1000);

    // Six working days in a Sat–Thu week; Friday is off.
    expect(windows).toHaveLength(6);
    expect(windows[0]).toMatchObject({ dayKey: "2026-12-05", weekKey: "2026-12-05", weekday: 6 });
    expect(new Date(windows[0].start).toISOString()).toBe("2026-12-05T05:30:00.000Z");
    expect(new Date(windows[0].end).toISOString()).toBe("2026-12-05T13:30:00.000Z");
    expect(windows.map((window) => window.dayKey)).not.toContain("2026-12-11");

    for (let i = 1; i < windows.length; i += 1) {
      expect(windows[i].start).toBeGreaterThanOrEqual(windows[i - 1].end);
    }
  });

  it("keeps every day of a week under the same week key", () => {
    const windows = buildWorkingWindows(settings(), SATURDAY_9AM, SATURDAY_9AM + 14 * 24 * 60 * 60 * 1000);
    const firstWeek = windows.filter((window) => window.dayKey < "2026-12-12");
    const secondWeek = windows.filter((window) => window.dayKey >= "2026-12-12");

    expect(new Set(firstWeek.map((window) => window.weekKey))).toEqual(new Set(["2026-12-05"]));
    expect(new Set(secondWeek.map((window) => window.weekKey))).toEqual(new Set(["2026-12-12"]));
  });

  it("clamps windows to the requested range", () => {
    const from = Date.parse("2026-12-05T12:00:00+03:30");
    const to = Date.parse("2026-12-05T14:00:00+03:30");
    const windows = buildWorkingWindows(settings(), from, to);

    expect(windows).toHaveLength(1);
    expect(windows[0].start).toBe(from);
    expect(windows[0].end).toBe(to);
  });

  it("skips holidays", () => {
    const windows = buildWorkingWindows(
      settings({ holidays: ["2026-12-05", "2026-12-07"] }),
      SATURDAY_9AM,
      SATURDAY_9AM + 3 * 24 * 60 * 60 * 1000,
    );

    expect(windows.map((window) => window.dayKey)).toEqual(["2026-12-06"]);
  });

  it("returns nothing when no working day is configured", () => {
    expect(buildWorkingWindows(settings({ workingDays: [] }), SATURDAY_9AM, SATURDAY_9AM + 86_400_000)).toEqual([]);
    expect(buildWorkingWindows(settings(), SATURDAY_9AM, SATURDAY_9AM)).toEqual([]);
  });

  it("reports weekly capacity of the calendar", () => {
    expect(workingDaysPerWeek(settings())).toBe(6);
    expect(weeklyWindowMinutes(settings())).toBe(6 * 480);
  });
});

describe("local day helpers", () => {
  it("finds the end of the local day", () => {
    expect(new Date(endOfLocalDay(SATURDAY_9AM, TZ)).toISOString()).toBe("2026-12-05T20:30:00.000Z");
  });

  it("splits intervals at local midnight", () => {
    const start = Date.parse("2026-12-05T22:00:00+03:30");
    const end = Date.parse("2026-12-06T02:00:00+03:30");
    const pieces = splitByLocalDay(start, end, TZ);

    expect(pieces).toHaveLength(2);
    expect(pieces[0]).toMatchObject({ dayKey: "2026-12-05", weekKey: "2026-12-05" });
    expect(pieces[1]).toMatchObject({ dayKey: "2026-12-06", weekKey: "2026-12-05" });
    expect(pieces[0].end).toBe(pieces[1].start);
    expect(pieces[1].end).toBe(end);
  });

  it("describes the local day of an instant", () => {
    expect(getLocalDayInfo(new Date(SATURDAY_9AM), TZ)).toEqual({
      dayKey: "2026-12-05",
      weekKey: "2026-12-05",
      weekday: 6,
    });
  });
});
