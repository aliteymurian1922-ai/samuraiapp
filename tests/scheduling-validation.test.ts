import { describe, expect, it } from "vitest";
import { schedulePreviewSchema, schedulingSettingsSchema } from "@/lib/validation/scheduling";
import { DEFAULT_SCHEDULING_SETTINGS } from "@/lib/scheduling/calendar";

const validSettings = {
  timezone: DEFAULT_SCHEDULING_SETTINGS.timezone,
  workingDays: DEFAULT_SCHEDULING_SETTINGS.workingDays,
  holidays: ["2027-03-21"],
  defaultTaskMinutes: 60,
  autoAssign: false,
  allowOvertime: false,
  horizonDays: 120,
};

describe("schedulingSettingsSchema", () => {
  it("accepts the default working calendar", () => {
    const parsed = schedulingSettingsSchema.parse(validSettings);
    expect(parsed.timezone).toBe("Asia/Tehran");
    expect(parsed.workingDays).toHaveLength(6);
  });

  it("rejects an unknown timezone", () => {
    const result = schedulingSettingsSchema.safeParse({ ...validSettings, timezone: "Mars/Olympus" });
    expect(result.success).toBe(false);
  });

  it("rejects a working window that ends before it starts", () => {
    const result = schedulingSettingsSchema.safeParse({
      ...validSettings,
      workingDays: [{ weekday: 6, windows: [{ startMinute: 600, endMinute: 540 }] }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects holidays that are not YYYY-MM-DD", () => {
    expect(schedulingSettingsSchema.safeParse({ ...validSettings, holidays: ["1405/01/01"] }).success).toBe(false);
    expect(schedulingSettingsSchema.safeParse({ ...validSettings, holidays: ["2027-3-21"] }).success).toBe(false);
  });

  it("keeps task duration and horizon inside sane bounds", () => {
    expect(schedulingSettingsSchema.safeParse({ ...validSettings, defaultTaskMinutes: 0 }).success).toBe(false);
    expect(schedulingSettingsSchema.safeParse({ ...validSettings, defaultTaskMinutes: 2401 }).success).toBe(false);
    expect(schedulingSettingsSchema.safeParse({ ...validSettings, horizonDays: 6 }).success).toBe(false);
    expect(schedulingSettingsSchema.safeParse({ ...validSettings, horizonDays: 366 }).success).toBe(false);
  });

  it("allows a weekday without windows (a non-working day)", () => {
    const parsed = schedulingSettingsSchema.parse({
      ...validSettings,
      workingDays: [...validSettings.workingDays, { weekday: 5, windows: [] }],
    });
    expect(parsed.workingDays).toHaveLength(7);
  });
});

describe("schedulePreviewSchema", () => {
  it("accepts an empty payload so workspace defaults apply", () => {
    expect(schedulePreviewSchema.parse({})).toEqual({});
  });

  it("accepts every supported ordering", () => {
    for (const ordering of ["priority", "deadline", "shortest"] as const) {
      expect(schedulePreviewSchema.parse({ ordering }).ordering).toBe(ordering);
    }
  });

  it("rejects unknown ordering values", () => {
    expect(schedulePreviewSchema.safeParse({ ordering: "random" }).success).toBe(false);
  });

  it("requires a uuid when a project filter is given", () => {
    expect(schedulePreviewSchema.safeParse({ projectId: "not-a-uuid" }).success).toBe(false);
    expect(schedulePreviewSchema.safeParse({ projectId: null }).success).toBe(true);
  });

  it("requires an ISO datetime for startFrom", () => {
    expect(schedulePreviewSchema.safeParse({ startFrom: "2027-01-01" }).success).toBe(false);
    expect(schedulePreviewSchema.safeParse({ startFrom: "2027-01-01T09:00:00.000Z" }).success).toBe(true);
  });
});
