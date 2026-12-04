import { describe, expect, it } from "vitest";
import { DEFAULT_SCHEDULING_SETTINGS, type SchedulingSettings, type WorkingDay } from "@/lib/scheduling/calendar";
import {
  buildSchedule,
  type ScheduleDependencyInput,
  type ScheduleMemberInput,
  type ScheduleOptions,
  type ScheduleResult,
  type ScheduleTaskInput,
} from "@/lib/scheduling/engine";

const TZ = "Asia/Tehran";
const SATURDAY_9AM = Date.parse("2026-12-05T09:00:00+03:30");
const SUNDAY_9AM = Date.parse("2026-12-06T09:00:00+03:30");
const MONDAY_9AM = Date.parse("2026-12-07T09:00:00+03:30");
const THURSDAY_9AM = Date.parse("2026-12-10T09:00:00+03:30");

const fullWeek: WorkingDay[] = [6, 0, 1, 2, 3, 4].map((weekday) => ({
  weekday,
  windows: [{ startMinute: 9 * 60, endMinute: 17 * 60 }],
}));

function settings(overrides: Partial<SchedulingSettings> = {}): SchedulingSettings {
  return { ...DEFAULT_SCHEDULING_SETTINGS, timezone: TZ, workingDays: fullWeek, holidays: [], ...overrides };
}

function task(id: string, overrides: Partial<ScheduleTaskInput> = {}): ScheduleTaskInput {
  return {
    id,
    title: id,
    projectId: "p1",
    assigneeId: "u1",
    estimatedMinutes: 60,
    priority: "medium",
    ...overrides,
  };
}

function member(userId: string, weeklyCapacityMinutes = 2880): ScheduleMemberInput {
  return { userId, name: userId, weeklyCapacityMinutes };
}

function options(overrides: Partial<ScheduleOptions> = {}): ScheduleOptions {
  return {
    startFrom: SATURDAY_9AM,
    horizonDays: 30,
    autoAssign: false,
    allowOvertime: false,
    defaultTaskMinutes: 60,
    ...overrides,
  };
}

function run(partial: {
  tasks: ScheduleTaskInput[];
  dependencies?: ScheduleDependencyInput[];
  members?: ScheduleMemberInput[];
  busyBlocks?: { userId: string; start: number; end: number }[];
  projects?: { id: string; name: string; deadline?: number | null }[];
  settings?: SchedulingSettings;
  options?: ScheduleOptions;
}): ScheduleResult {
  return buildSchedule({
    tasks: partial.tasks,
    dependencies: partial.dependencies ?? [],
    members: partial.members ?? [member("u1")],
    busyBlocks: partial.busyBlocks ?? [],
    projects: partial.projects ?? [],
    settings: partial.settings ?? settings(),
    options: partial.options ?? options(),
  });
}

function itemOf(result: ScheduleResult, id: string) {
  const item = result.items.find((candidate) => candidate.taskId === id);
  if (!item) throw new Error(`item ${id} not found`);
  return item;
}

describe("buildSchedule — basics", () => {
  it("schedules a single task inside the first working window", () => {
    const result = run({ tasks: [task("a")] });
    const item = itemOf(result, "a");

    expect(item.status).toBe("scheduled");
    expect(item.start).toBe(SATURDAY_9AM);
    expect(item.end).toBe(SATURDAY_9AM + 60 * 60_000);
    expect(item.chunks).toEqual([{ start: SATURDAY_9AM, end: SATURDAY_9AM + 60 * 60_000 }]);
    expect(item.durationMinutes).toBe(60);
    expect(result.summary).toMatchObject({ totalTasks: 1, scheduled: 1, unscheduled: 0, lateTasks: 0 });
  });

  it("returns an empty proposal when there are no tasks", () => {
    const result = run({ tasks: [] });
    expect(result.items).toEqual([]);
    expect(result.summary.totalTasks).toBe(0);
    expect(result.summary.makespanDays).toBe(0);
  });

  it("never overlaps two tasks of the same assignee", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: 180 }), task("b", { estimatedMinutes: 180 }), task("c", { estimatedMinutes: 90 })],
    });

    const chunks = result.items.flatMap((item) => item.chunks).sort((x, y) => x.start - y.start);
    for (let i = 1; i < chunks.length; i += 1) {
      expect(chunks[i].start).toBeGreaterThanOrEqual(chunks[i - 1].end);
    }
  });

  it("uses the default estimate and warns when no estimate exists", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: null })],
      options: options({ defaultTaskMinutes: 90 }),
    });
    const item = itemOf(result, "a");

    expect(item.durationMinutes).toBe(90);
    expect(item.warnings.map((warning) => warning.code)).toContain("no_estimate");
  });

  it("subtracts time already spent from the estimate", () => {
    const result = run({ tasks: [task("a", { estimatedMinutes: 120, actualMinutes: 60 })] });
    expect(itemOf(result, "a").durationMinutes).toBe(60);
  });

  it("respects a task start date", () => {
    const result = run({ tasks: [task("a", { startDate: MONDAY_9AM })] });
    expect(itemOf(result, "a").start).toBe(MONDAY_9AM);
  });

  it("skips holidays", () => {
    const result = run({
      tasks: [task("a")],
      settings: settings({ holidays: ["2026-12-05"] }),
    });
    expect(itemOf(result, "a").start).toBe(SUNDAY_9AM);
  });
});

describe("buildSchedule — working calendar and capacity", () => {
  it("skips Friday when a day is full", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: 480 }), task("b", { estimatedMinutes: 60 })],
      options: options({ startFrom: THURSDAY_9AM }),
    });

    expect(itemOf(result, "a").start).toBe(THURSDAY_9AM);
    expect(itemOf(result, "b").start).toBe(Date.parse("2026-12-12T09:00:00+03:30"));
  });

  it("splits work across days when the daily cap is reached", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: 480 })],
      members: [member("u1", 1200)],
    });
    const item = itemOf(result, "a");

    // 1200 / 6 working days = 200 minutes per day.
    expect(item.status).toBe("scheduled");
    expect(item.chunks).toHaveLength(3);
    expect(item.chunks.map((chunk) => (chunk.end - chunk.start) / 60_000)).toEqual([200, 200, 80]);
    expect(item.end).toBe(Date.parse("2026-12-07T10:20:00+03:30"));
  });

  it("ignores capacity when overtime is allowed", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: 480 })],
      members: [member("u1", 600)],
      options: options({ allowOvertime: true }),
    });
    const item = itemOf(result, "a");

    expect(item.chunks).toHaveLength(1);
    expect(item.end).toBe(SATURDAY_9AM + 480 * 60_000);
  });

  it("keeps scheduling inside the same week while weekly capacity remains", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: 480 }), task("b", { estimatedMinutes: 480 })],
      members: [member("u1", 1200)],
    });

    const days = (id: string) =>
      itemOf(result, id).chunks.map((chunk) => [
        new Date(chunk.start).toISOString().slice(0, 10),
        (chunk.end - chunk.start) / 60_000,
      ]);

    // 200 minutes per day, 1200 per week: both tasks fit in the first week and
    // the second task fills the rest of Monday before moving on.
    expect(days("a")).toEqual([
      ["2026-12-05", 200],
      ["2026-12-06", 200],
      ["2026-12-07", 80],
    ]);
    expect(days("b")).toEqual([
      ["2026-12-07", 120],
      ["2026-12-08", 200],
      ["2026-12-09", 160],
    ]);
    expect(result.summary.utilization[0]).toMatchObject({ allocatedMinutes: 960, peakWeeklyMinutes: 960 });
  });

  it("treats meetings as busy time", () => {
    const result = run({
      tasks: [task("a")],
      busyBlocks: [{ userId: "u1", start: SATURDAY_9AM, end: SATURDAY_9AM + 120 * 60_000 }],
    });
    expect(itemOf(result, "a").start).toBe(SATURDAY_9AM + 120 * 60_000);
  });

  it("marks work that does not fit the horizon as unscheduled", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: 100_000 })],
      options: options({ horizonDays: 7 }),
    });
    const item = itemOf(result, "a");

    expect(item.status).toBe("unscheduled");
    expect(item.warnings.map((warning) => warning.code)).toContain("horizon_exceeded");
    expect(item.chunks.length).toBeGreaterThan(0);
    expect(result.summary.unscheduled).toBe(1);
  });

  it("reports when no working day is configured", () => {
    const result = run({ tasks: [task("a")], settings: settings({ workingDays: [] }) });
    const item = itemOf(result, "a");

    expect(item.status).toBe("unscheduled");
    expect(item.warnings.map((warning) => warning.code)).toContain("no_working_days");
    expect(result.warnings.map((warning) => warning.code)).toContain("no_working_days");
  });

  it("summarises member utilization by peak week", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: 480 }), task("b", { estimatedMinutes: 480 })],
    });
    const [utilization] = result.summary.utilization;

    expect(utilization.userId).toBe("u1");
    expect(utilization.allocatedMinutes).toBe(960);
    expect(utilization.peakWeeklyMinutes).toBe(960);
    expect(utilization.utilization).toBeCloseTo(960 / 2880, 5);
    expect(result.summary.totalMinutes).toBe(960);
  });
});

describe("buildSchedule — dependencies", () => {
  it("starts a task after its blocker even when it has a higher priority", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: 120, priority: "low" }), task("b", { priority: "critical" })],
      dependencies: [{ taskId: "b", dependsOnTaskId: "a", type: "blocked_by" }],
    });

    expect(itemOf(result, "a").start).toBe(SATURDAY_9AM);
    expect(itemOf(result, "b").start).toBe(SATURDAY_9AM + 120 * 60_000);
  });

  it("understands the blocks dependency type", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: 90 }), task("b")],
      dependencies: [{ taskId: "a", dependsOnTaskId: "b", type: "blocks" }],
    });

    expect(itemOf(result, "a").start).toBe(SATURDAY_9AM);
    expect(itemOf(result, "b").start).toBe(SATURDAY_9AM + 90 * 60_000);
  });

  it("chains dependencies in order", () => {
    const result = run({
      tasks: [task("c"), task("b"), task("a")],
      dependencies: [
        { taskId: "b", dependsOnTaskId: "a", type: "blocked_by" },
        { taskId: "c", dependsOnTaskId: "b", type: "blocked_by" },
      ],
    });

    expect(itemOf(result, "a").start).toBe(SATURDAY_9AM);
    expect(itemOf(result, "b").start).toBe(SATURDAY_9AM + 60 * 60_000);
    expect(itemOf(result, "c").start).toBe(SATURDAY_9AM + 120 * 60_000);
  });

  it("detects dependency cycles and leaves those tasks unscheduled", () => {
    const result = run({
      tasks: [task("a"), task("b"), task("c")],
      dependencies: [
        { taskId: "a", dependsOnTaskId: "b", type: "blocked_by" },
        { taskId: "b", dependsOnTaskId: "a", type: "blocked_by" },
        { taskId: "c", dependsOnTaskId: "a", type: "blocked_by" },
      ],
    });

    expect(itemOf(result, "a").status).toBe("unscheduled");
    expect(itemOf(result, "a").reason).toBe("حلقه وابستگی");
    expect(itemOf(result, "b").status).toBe("unscheduled");
    expect(itemOf(result, "c").status).toBe("unscheduled");
    expect(itemOf(result, "c").reason).toBe("وابسته به حلقه وابستگی");
    expect(result.summary.unscheduled).toBe(3);
  });

  it("detects cycles created through the blocks type", () => {
    const result = run({
      tasks: [task("a"), task("b")],
      dependencies: [
        { taskId: "a", dependsOnTaskId: "b", type: "blocks" },
        { taskId: "b", dependsOnTaskId: "a", type: "blocks" },
      ],
    });

    expect(result.summary.unscheduled).toBe(2);
  });

  it("does not let a completed blocker delay its dependents", () => {
    const result = run({
      tasks: [
        task("a", { isDone: true, completedAt: SATURDAY_9AM - 86_400_000 }),
        task("b"),
      ],
      dependencies: [{ taskId: "b", dependsOnTaskId: "a", type: "blocked_by" }],
    });

    expect(itemOf(result, "a").status).toBe("skipped");
    expect(itemOf(result, "b").start).toBe(SATURDAY_9AM);
    expect(result.summary.skipped).toBe(1);
  });

  it("warns when a blocker is outside the scheduling scope", () => {
    const result = run({
      tasks: [task("b")],
      dependencies: [{ taskId: "b", dependsOnTaskId: "missing", type: "blocked_by" }],
    });
    const item = itemOf(result, "b");

    expect(item.status).toBe("scheduled");
    expect(item.warnings.map((warning) => warning.code)).toContain("missing_blocker");
  });
});

describe("buildSchedule — ordering", () => {
  it("orders by priority, then deadline", () => {
    const result = run({
      tasks: [
        task("low", { priority: "low" }),
        task("critical", { priority: "critical" }),
        task("high-early", { priority: "high", deadline: SATURDAY_9AM + 3 * 3_600_000 }),
        task("high-late", { priority: "high", deadline: SATURDAY_9AM + 5 * 3_600_000 }),
      ],
    });

    expect(result.items.map((item) => item.taskId)).toEqual(["critical", "high-early", "high-late", "low"]);
  });

  it("can order by deadline first", () => {
    const tasks = [
      task("low-urgent", { priority: "low", deadline: SATURDAY_9AM + 3_600_000 }),
      task("critical-later", { priority: "critical", deadline: SATURDAY_9AM + 7 * 86_400_000 }),
    ];

    expect(run({ tasks }).items[0].taskId).toBe("critical-later");
    expect(run({ tasks, options: options({ ordering: "deadline" }) }).items[0].taskId).toBe("low-urgent");
  });

  it("can order by shortest job first", () => {
    const tasks = [task("long", { estimatedMinutes: 240 }), task("short", { estimatedMinutes: 30 })];
    expect(run({ tasks, options: options({ ordering: "shortest" }) }).items[0].taskId).toBe("short");
  });
});

describe("buildSchedule — assignment", () => {
  it("keeps unassigned tasks on the unassigned lane", () => {
    const result = run({ tasks: [task("a", { assigneeId: null })] });
    const item = itemOf(result, "a");

    expect(item.status).toBe("scheduled");
    expect(item.assigneeId).toBeNull();
    expect(item.warnings.map((warning) => warning.code)).toContain("unassigned");
  });

  it("auto-assigns to the member who can finish earliest", () => {
    const result = run({
      tasks: [task("a", { assigneeId: null })],
      members: [member("u1"), member("u2")],
      busyBlocks: [{ userId: "u1", start: SATURDAY_9AM, end: SATURDAY_9AM + 480 * 60_000 }],
      options: options({ autoAssign: true }),
    });
    const item = itemOf(result, "a");

    expect(item.assigneeId).toBe("u2");
    expect(item.autoAssigned).toBe(true);
    expect(item.start).toBe(SATURDAY_9AM);
    expect(item.warnings.map((warning) => warning.code)).toContain("auto_assigned");
    expect(result.summary.autoAssigned).toBe(1);
  });

  it("limits auto-assignment to project members", () => {
    const result = run({
      tasks: [task("a", { assigneeId: null })],
      members: [member("u1"), member("u2")],
      options: options({ autoAssign: true, projectMemberIds: { p1: ["u1"] } }),
    });

    expect(itemOf(result, "a").assigneeId).toBe("u1");
  });

  it("balances load between equally available members", () => {
    const result = run({
      tasks: [
        task("a", { assigneeId: null, estimatedMinutes: 240 }),
        task("b", { assigneeId: null, estimatedMinutes: 240 }),
      ],
      members: [member("u1"), member("u2")],
      options: options({ autoAssign: true }),
    });

    expect(itemOf(result, "a").assigneeId).toBe("u1");
    expect(itemOf(result, "b").assigneeId).toBe("u2");
  });

  it("falls back to the unassigned lane when the assignee left the workspace", () => {
    const result = run({ tasks: [task("a", { assigneeId: "ghost" })] });
    const item = itemOf(result, "a");

    expect(item.status).toBe("scheduled");
    expect(item.assigneeId).toBe("ghost");
    expect(item.warnings.map((warning) => warning.code)).toContain("assignee_not_member");
  });
});

describe("buildSchedule — pinned tasks and deadlines", () => {
  it("keeps pinned tasks in place and schedules around them", () => {
    const result = run({
      tasks: [
        task("pinned", {
          pinned: true,
          scheduledStart: SUNDAY_9AM,
          scheduledEnd: SUNDAY_9AM + 180 * 60_000,
        }),
        task("a"),
      ],
      options: options({ startFrom: SUNDAY_9AM }),
    });

    const pinned = itemOf(result, "pinned");
    expect(pinned.status).toBe("pinned");
    expect(pinned.start).toBe(SUNDAY_9AM);
    expect(itemOf(result, "a").start).toBe(SUNDAY_9AM + 180 * 60_000);
    expect(result.summary.pinned).toBe(1);
  });

  it("warns when a pinned slot starts before its blocker ends", () => {
    const result = run({
      tasks: [
        task("blocker", { estimatedMinutes: 480 }),
        task("pinned", {
          pinned: true,
          scheduledStart: SATURDAY_9AM + 60 * 60_000,
          scheduledEnd: SATURDAY_9AM + 120 * 60_000,
        }),
      ],
      dependencies: [{ taskId: "pinned", dependsOnTaskId: "blocker", type: "blocked_by" }],
    });

    // The blocker occupies Saturday 09:00–17:00, so a pinned 10:00 start is impossible.
    expect(itemOf(result, "pinned").warnings.map((warning) => warning.code)).toContain("pinned_conflict");
  });

  it("flags tasks that finish after their deadline", () => {
    const result = run({
      tasks: [task("a", { deadline: SATURDAY_9AM + 30 * 60_000 })],
    });
    const item = itemOf(result, "a");

    expect(item.lateByMinutes).toBe(30);
    expect(item.warnings.map((warning) => warning.code)).toContain("deadline_missed");
    expect(result.summary.lateTasks).toBe(1);
  });

  it("flags projects that finish after their deadline", () => {
    const result = run({
      tasks: [task("a", { estimatedMinutes: 480 })],
      projects: [{ id: "p1", name: "پروژه تست", deadline: SATURDAY_9AM + 120 * 60_000 }],
    });

    expect(result.warnings.map((warning) => warning.code)).toContain("project_deadline_missed");
  });

  it("does not flag on-time work", () => {
    const result = run({
      tasks: [task("a", { deadline: SATURDAY_9AM + 120 * 60_000 })],
      projects: [{ id: "p1", name: "پروژه تست", deadline: SATURDAY_9AM + 480 * 60_000 }],
    });

    expect(itemOf(result, "a").lateByMinutes).toBe(0);
    expect(result.warnings).toEqual([]);
  });
});
