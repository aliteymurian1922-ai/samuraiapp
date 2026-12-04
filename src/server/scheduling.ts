import "server-only";

import { db } from "@/db";
import {
  meetingParticipants,
  meetings,
  memberships,
  projectMembers,
  projects,
  scheduleRunItems,
  scheduleRuns,
  taskDependencies,
  taskStatuses,
  tasks,
  users,
  workspaceSchedulingSettings,
} from "@/db/schema";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, notInArray, or } from "drizzle-orm";
import {
  DEFAULT_SCHEDULING_SETTINGS,
  normalizeWorkingDays,
  type SchedulingSettings,
} from "@/lib/scheduling/calendar";
import {
  MAX_SCHEDULE_TASKS,
  buildSchedule,
  type BusyBlock,
  type ScheduleDependencyInput,
  type ScheduleMemberInput,
  type ScheduleProjectInput,
  type ScheduleTaskInput,
} from "@/lib/scheduling/engine";
import { ApiError, NotFoundError } from "@/lib/api-response";
import { createNotification, logActivity, logAudit } from "@/server/activity";
import type { SchedulePreviewInput, SchedulingSettingsInput } from "@/lib/validation/scheduling";

const DAY_MS = 24 * 60 * 60 * 1000;

function cloneDefaultSettings(): SchedulingSettings {
  return {
    ...DEFAULT_SCHEDULING_SETTINGS,
    workingDays: DEFAULT_SCHEDULING_SETTINGS.workingDays.map((day) => ({
      weekday: day.weekday,
      windows: day.windows.map((window) => ({ ...window })),
    })),
    holidays: [],
  };
}

function sameInstant(a: Date | null | undefined, b: Date | null | undefined): boolean {
  return (a ? a.getTime() : null) === (b ? b.getTime() : null);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
export async function getSchedulingSettings(workspaceId: string): Promise<SchedulingSettings> {
  const rows = await db
    .select()
    .from(workspaceSchedulingSettings)
    .where(eq(workspaceSchedulingSettings.workspaceId, workspaceId))
    .limit(1);

  const row = rows[0];
  if (!row) return cloneDefaultSettings();

  return {
    timezone: row.timezone,
    workingDays: normalizeWorkingDays(row.workingDays),
    holidays: row.holidays ?? [],
    defaultTaskMinutes: row.defaultTaskMinutes,
    autoAssign: row.autoAssign,
    allowOvertime: row.allowOvertime,
    horizonDays: row.horizonDays,
  };
}

export async function upsertSchedulingSettings(workspaceId: string, input: SchedulingSettingsInput) {
  const workingDays = normalizeWorkingDays(input.workingDays);
  if (workingDays.length === 0) {
    throw new ApiError("حداقل یک روز کاری باید فعال باشد.", 422);
  }

  const values = {
    timezone: input.timezone,
    workingDays,
    holidays: [...new Set(input.holidays)].sort(),
    defaultTaskMinutes: input.defaultTaskMinutes,
    autoAssign: input.autoAssign,
    allowOvertime: input.allowOvertime,
    horizonDays: input.horizonDays,
    updatedAt: new Date(),
  };

  await db
    .insert(workspaceSchedulingSettings)
    .values({ workspaceId, ...values })
    .onConflictDoUpdate({ target: workspaceSchedulingSettings.workspaceId, set: values });

  return getSchedulingSettings(workspaceId);
}

// ---------------------------------------------------------------------------
// Proposals
// ---------------------------------------------------------------------------
export async function createScheduleProposal(workspaceId: string, userId: string, input: SchedulePreviewInput) {
  const settings = await getSchedulingSettings(workspaceId);

  const startFrom = input.startFrom ? new Date(input.startFrom).getTime() : Date.now();
  if (!Number.isFinite(startFrom)) throw new ApiError("تاریخ شروع نامعتبر است.", 422);

  const horizonDays = input.horizonDays ?? settings.horizonDays;
  const horizonEnd = startFrom + horizonDays * DAY_MS;
  const autoAssign = input.autoAssign ?? settings.autoAssign;
  const allowOvertime = input.allowOvertime ?? settings.allowOvertime;
  const ordering = input.ordering ?? "priority";

  const taskConditions = [
    eq(tasks.workspaceId, workspaceId),
    isNull(tasks.deletedAt),
    eq(taskStatuses.isDone, false),
  ];
  if (input.projectId) taskConditions.push(eq(tasks.projectId, input.projectId));

  const openTaskRows = await db
    .select({
      id: tasks.id,
      title: tasks.title,
      projectId: tasks.projectId,
      assigneeId: tasks.assigneeId,
      estimatedMinutes: tasks.estimatedMinutes,
      actualMinutes: tasks.actualMinutes,
      priority: tasks.priority,
      startDate: tasks.startDate,
      dueDate: tasks.dueDate,
      scheduledStart: tasks.scheduledStart,
      scheduledEnd: tasks.scheduledEnd,
      schedulePinned: tasks.schedulePinned,
    })
    .from(tasks)
    .innerJoin(taskStatuses, eq(taskStatuses.id, tasks.statusId))
    .where(and(...taskConditions))
    .limit(MAX_SCHEDULE_TASKS + 1);

  if (openTaskRows.length === 0) {
    throw new ApiError("وظیفه بازی برای زمان‌بندی در این محدوده وجود ندارد.", 404);
  }
  if (openTaskRows.length > MAX_SCHEDULE_TASKS) {
    throw new ApiError(
      `حداکثر ${MAX_SCHEDULE_TASKS} وظیفه در هر زمان‌بندی پشتیبانی می‌شود. لطفاً یک پروژه را انتخاب کنید.`,
      409,
    );
  }

  const openIds = openTaskRows.map((row) => row.id);
  const openIdSet = new Set(openIds);

  const dependencyRows = await db
    .select({
      taskId: taskDependencies.taskId,
      dependsOnTaskId: taskDependencies.dependsOnTaskId,
      type: taskDependencies.type,
    })
    .from(taskDependencies)
    .where(or(inArray(taskDependencies.taskId, openIds), inArray(taskDependencies.dependsOnTaskId, openIds)));

  const dependencies: ScheduleDependencyInput[] = dependencyRows.map((row) => ({
    taskId: row.taskId,
    dependsOnTaskId: row.dependsOnTaskId,
    type: row.type,
  }));

  // Blockers that are not open (completed, or simply outside this scope) only constrain the start.
  const externalIds = [
    ...new Set(
      dependencies
        .flatMap((dependency) => [dependency.taskId, dependency.dependsOnTaskId])
        .filter((id) => !openIdSet.has(id)),
    ),
  ];
  const externalRows = externalIds.length
    ? await db
        .select({
          id: tasks.id,
          title: tasks.title,
          projectId: tasks.projectId,
          assigneeId: tasks.assigneeId,
          scheduledStart: tasks.scheduledStart,
          scheduledEnd: tasks.scheduledEnd,
          completedAt: tasks.completedAt,
        })
        .from(tasks)
        .where(inArray(tasks.id, externalIds))
    : [];

  const engineTasks: ScheduleTaskInput[] = [
    ...openTaskRows.map((row) => ({
      id: row.id,
      title: row.title,
      projectId: row.projectId,
      assigneeId: row.assigneeId,
      estimatedMinutes: row.estimatedMinutes,
      actualMinutes: row.actualMinutes,
      priority: row.priority,
      startDate: row.startDate ? row.startDate.getTime() : null,
      deadline: row.dueDate ? row.dueDate.getTime() : null,
      scheduledStart: row.scheduledStart ? row.scheduledStart.getTime() : null,
      scheduledEnd: row.scheduledEnd ? row.scheduledEnd.getTime() : null,
      pinned: row.schedulePinned,
      isDone: false,
    })),
    ...externalRows.map((row) => ({
      id: row.id,
      title: row.title,
      projectId: row.projectId,
      assigneeId: row.assigneeId,
      estimatedMinutes: null,
      priority: "medium" as const,
      scheduledStart: row.scheduledStart ? row.scheduledStart.getTime() : null,
      scheduledEnd: row.scheduledEnd ? row.scheduledEnd.getTime() : null,
      isDone: true,
      completedAt: row.completedAt ? row.completedAt.getTime() : null,
    })),
  ];

  const memberRows = await db
    .select({
      userId: memberships.userId,
      name: users.name,
      role: memberships.role,
      weeklyCapacityMinutes: memberships.weeklyCapacityMinutes,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.workspaceId, workspaceId));

  const members: ScheduleMemberInput[] = memberRows.map((row) => ({
    userId: row.userId,
    name: row.name,
    weeklyCapacityMinutes: row.weeklyCapacityMinutes,
  }));

  const eligibleIds = memberRows.filter((row) => row.role !== "viewer").map((row) => row.userId);
  const eligibleSet = new Set(eligibleIds);

  const projectIds = [...new Set(openTaskRows.map((row) => row.projectId))];

  const [projectMemberRows, projectRows, meetingRows] = await Promise.all([
    projectIds.length
      ? db
          .select({ projectId: projectMembers.projectId, userId: projectMembers.userId })
          .from(projectMembers)
          .where(inArray(projectMembers.projectId, projectIds))
      : Promise.resolve([]),
    projectIds.length
      ? db
          .select({ id: projects.id, name: projects.name, dueDate: projects.dueDate })
          .from(projects)
          .where(and(eq(projects.workspaceId, workspaceId), inArray(projects.id, projectIds)))
      : Promise.resolve([]),
    db
      .select({ id: meetings.id, startTime: meetings.startTime, endTime: meetings.endTime })
      .from(meetings)
      .where(
        and(
          eq(meetings.workspaceId, workspaceId),
          lte(meetings.startTime, new Date(horizonEnd)),
          gte(meetings.endTime, new Date(startFrom)),
        ),
      ),
  ]);

  const projectMemberIds: Record<string, string[]> = {};
  for (const projectId of projectIds) {
    const ids = projectMemberRows
      .filter((row) => row.projectId === projectId && eligibleSet.has(row.userId))
      .map((row) => row.userId);
    projectMemberIds[projectId] = ids.length > 0 ? ids : eligibleIds;
  }

  const scheduleProjects: ScheduleProjectInput[] = projectRows.map((row) => ({
    id: row.id,
    name: row.name,
    deadline: row.dueDate ? row.dueDate.getTime() : null,
  }));

  const participantRows = meetingRows.length
    ? await db
        .select({ meetingId: meetingParticipants.meetingId, userId: meetingParticipants.userId })
        .from(meetingParticipants)
        .where(inArray(meetingParticipants.meetingId, meetingRows.map((row) => row.id)))
    : [];

  const busyBlocks: BusyBlock[] = [];
  for (const meeting of meetingRows) {
    for (const participant of participantRows) {
      if (participant.meetingId !== meeting.id) continue;
      busyBlocks.push({
        userId: participant.userId,
        start: meeting.startTime.getTime(),
        end: meeting.endTime.getTime(),
      });
    }
  }

  // Work already scheduled outside this scope still occupies its assignee.
  const otherScheduledRows = await db
    .select({
      assigneeId: tasks.assigneeId,
      scheduledStart: tasks.scheduledStart,
      scheduledEnd: tasks.scheduledEnd,
    })
    .from(tasks)
    .innerJoin(taskStatuses, eq(taskStatuses.id, tasks.statusId))
    .where(
      and(
        eq(tasks.workspaceId, workspaceId),
        isNull(tasks.deletedAt),
        eq(taskStatuses.isDone, false),
        isNotNull(tasks.scheduledStart),
        isNotNull(tasks.scheduledEnd),
        lte(tasks.scheduledStart, new Date(horizonEnd)),
        gte(tasks.scheduledEnd, new Date(startFrom)),
        notInArray(tasks.id, openIds),
      ),
    );

  for (const row of otherScheduledRows) {
    if (!row.assigneeId || !row.scheduledStart || !row.scheduledEnd) continue;
    busyBlocks.push({
      userId: row.assigneeId,
      start: row.scheduledStart.getTime(),
      end: row.scheduledEnd.getTime(),
    });
  }

  const result = buildSchedule({
    tasks: engineTasks,
    dependencies,
    members,
    busyBlocks,
    projects: scheduleProjects,
    settings,
    options: {
      startFrom,
      horizonDays,
      autoAssign,
      allowOvertime,
      defaultTaskMinutes: settings.defaultTaskMinutes,
      ordering,
      projectMemberIds,
    },
  });

  const sourceById = new Map(engineTasks.map((task) => [task.id, task]));

  const runId = await db.transaction(async (tx) => {
    const [run] = await tx
      .insert(scheduleRuns)
      .values({
        workspaceId,
        projectId: input.projectId ?? null,
        createdBy: userId,
        status: "proposed",
        options: {
          projectId: input.projectId ?? null,
          autoAssign,
          allowOvertime,
          ordering,
          horizonDays,
          defaultTaskMinutes: settings.defaultTaskMinutes,
          startFrom: new Date(startFrom).toISOString(),
        },
        summary: result.summary,
        warnings: result.warnings,
      })
      .returning({ id: scheduleRuns.id });

    if (result.items.length > 0) {
      await tx.insert(scheduleRunItems).values(
        result.items.map((item) => {
          const source = sourceById.get(item.taskId);
          return {
            runId: run.id,
            taskId: item.taskId,
            taskTitle: item.title,
            status: item.status,
            previousStart: source?.scheduledStart != null ? new Date(source.scheduledStart) : null,
            previousEnd: source?.scheduledEnd != null ? new Date(source.scheduledEnd) : null,
            previousAssigneeId: source?.assigneeId ?? null,
            scheduledStart: item.start != null ? new Date(item.start) : null,
            scheduledEnd: item.end != null ? new Date(item.end) : null,
            assigneeId: item.assigneeId,
            autoAssigned: item.autoAssigned,
            durationMinutes: Math.round(item.durationMinutes),
            deadline: item.deadline != null ? new Date(item.deadline) : null,
            lateByMinutes: Math.round(item.lateByMinutes),
            warnings: item.warnings,
            reason: item.reason,
          };
        }),
      );
    }

    return run.id;
  });

  return getScheduleRun(workspaceId, runId);
}

export async function getScheduleRun(workspaceId: string, runId: string) {
  const rows = await db
    .select()
    .from(scheduleRuns)
    .where(and(eq(scheduleRuns.id, runId), eq(scheduleRuns.workspaceId, workspaceId)))
    .limit(1);

  const run = rows[0];
  if (!run) return null;

  const items = await db
    .select()
    .from(scheduleRunItems)
    .where(eq(scheduleRunItems.runId, runId))
    .orderBy(asc(scheduleRunItems.scheduledStart), asc(scheduleRunItems.taskTitle));

  const userIds = [
    ...new Set(items.flatMap((item) => [item.assigneeId, item.previousAssigneeId]).filter((id): id is string => Boolean(id))),
  ];
  const userRows = userIds.length
    ? await db.select({ id: users.id, name: users.name, avatarColor: users.avatarColor }).from(users).where(inArray(users.id, userIds))
    : [];
  const userById = new Map(userRows.map((user) => [user.id, user]));

  const projectRows = run.projectId
    ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.id, run.projectId)).limit(1)
    : [];

  const creatorRows = run.createdBy
    ? await db.select({ name: users.name }).from(users).where(eq(users.id, run.createdBy)).limit(1)
    : [];

  return {
    ...run,
    projectName: projectRows[0]?.name ?? null,
    creatorName: creatorRows[0]?.name ?? null,
    items: items.map((item) => ({
      ...item,
      assigneeName: item.assigneeId ? (userById.get(item.assigneeId)?.name ?? null) : null,
      assigneeColor: item.assigneeId ? (userById.get(item.assigneeId)?.avatarColor ?? null) : null,
      previousAssigneeName: item.previousAssigneeId ? (userById.get(item.previousAssigneeId)?.name ?? null) : null,
    })),
  };
}

export async function listScheduleRuns(workspaceId: string, limit = 20) {
  return db
    .select({
      id: scheduleRuns.id,
      projectId: scheduleRuns.projectId,
      status: scheduleRuns.status,
      options: scheduleRuns.options,
      summary: scheduleRuns.summary,
      warnings: scheduleRuns.warnings,
      appliedAt: scheduleRuns.appliedAt,
      revertedAt: scheduleRuns.revertedAt,
      createdAt: scheduleRuns.createdAt,
      projectName: projects.name,
      creatorName: users.name,
    })
    .from(scheduleRuns)
    .leftJoin(projects, eq(projects.id, scheduleRuns.projectId))
    .leftJoin(users, eq(users.id, scheduleRuns.createdBy))
    .where(eq(scheduleRuns.workspaceId, workspaceId))
    .orderBy(desc(scheduleRuns.createdAt))
    .limit(limit);
}

export async function discardScheduleRun(workspaceId: string, runId: string) {
  const rows = await db
    .select({ id: scheduleRuns.id, status: scheduleRuns.status })
    .from(scheduleRuns)
    .where(and(eq(scheduleRuns.id, runId), eq(scheduleRuns.workspaceId, workspaceId)))
    .limit(1);

  const run = rows[0];
  if (!run) throw new NotFoundError("پیشنهاد زمان‌بندی یافت نشد.");
  if (run.status !== "proposed") {
    throw new ApiError("فقط پیشنهادهای اعمال‌نشده قابل حذف هستند.", 409);
  }

  await db.delete(scheduleRuns).where(eq(scheduleRuns.id, runId));
  return { success: true };
}

// ---------------------------------------------------------------------------
// Apply / revert
// ---------------------------------------------------------------------------
export async function applyScheduleRun(workspaceId: string, runId: string, userId: string, actorName: string) {
  const result = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(scheduleRuns)
      .where(and(eq(scheduleRuns.id, runId), eq(scheduleRuns.workspaceId, workspaceId)))
      .limit(1);

    const run = rows[0];
    if (!run) throw new NotFoundError("پیشنهاد زمان‌بندی یافت نشد.");
    if (run.status !== "proposed") {
      throw new ApiError("این پیشنهاد قبلاً اعمال یا بازگردانی شده است.", 409);
    }

    const items = await tx.select().from(scheduleRunItems).where(eq(scheduleRunItems.runId, runId));
    const applicable = items.filter(
      (item) => item.status === "scheduled" && item.scheduledStart && item.scheduledEnd,
    );
    const taskIds = applicable.map((item) => item.taskId);

    const currentRows = taskIds.length
      ? await tx
          .select({
            id: tasks.id,
            scheduledStart: tasks.scheduledStart,
            scheduledEnd: tasks.scheduledEnd,
            deletedAt: tasks.deletedAt,
          })
          .from(tasks)
          .where(inArray(tasks.id, taskIds))
      : [];
    const currentById = new Map(currentRows.map((row) => [row.id, row]));

    let applied = 0;
    const conflicts: { taskId: string; title: string; reason: string }[] = [];
    const autoAssigned: { taskId: string; title: string; assigneeId: string }[] = [];

    for (const item of applicable) {
      const current = currentById.get(item.taskId);
      if (!current || current.deletedAt) {
        conflicts.push({ taskId: item.taskId, title: item.taskTitle, reason: "وظیفه حذف شده است." });
        continue;
      }
      if (!sameInstant(current.scheduledStart, item.previousStart) || !sameInstant(current.scheduledEnd, item.previousEnd)) {
        conflicts.push({
          taskId: item.taskId,
          title: item.taskTitle,
          reason: "زمان‌بندی وظیفه پس از ساخت این پیشنهاد تغییر کرده است.",
        });
        continue;
      }

      const patch: Partial<typeof tasks.$inferInsert> = {
        scheduledStart: item.scheduledStart,
        scheduledEnd: item.scheduledEnd,
        updatedAt: new Date(),
      };
      if (item.autoAssigned && item.assigneeId) {
        patch.assigneeId = item.assigneeId;
        autoAssigned.push({ taskId: item.taskId, title: item.taskTitle, assigneeId: item.assigneeId });
      }

      await tx.update(tasks).set(patch).where(eq(tasks.id, item.taskId));
      applied += 1;
    }

    await tx
      .update(scheduleRuns)
      .set({ status: "applied", appliedAt: new Date() })
      .where(eq(scheduleRuns.id, runId));

    return { applied, conflicts, autoAssigned, total: applicable.length, projectId: run.projectId };
  });

  await logActivity({
    workspaceId,
    actorId: userId,
    type: "schedule.applied",
    entityType: "schedule_run",
    entityId: runId,
    projectId: result.projectId,
    message: `${actorName} زمان‌بندی خودکار را برای ${result.applied} وظیفه اعمال کرد.`,
    metadata: { runId, applied: result.applied, conflicts: result.conflicts.length },
  });

  await logAudit({
    workspaceId,
    actorId: userId,
    action: "schedule.applied",
    entityType: "schedule_run",
    entityId: runId,
    metadata: { applied: result.applied, total: result.total, conflicts: result.conflicts.length },
  });

  for (const assignment of result.autoAssigned) {
    if (assignment.assigneeId === userId) continue;
    await createNotification({
      workspaceId,
      userId: assignment.assigneeId,
      type: "assignment",
      title: "وظیفه‌ای به شما اختصاص یافت",
      body: assignment.title,
      priority: "important",
      link: `/app/tasks?taskId=${assignment.taskId}`,
    });
  }

  return { applied: result.applied, total: result.total, conflicts: result.conflicts };
}

export async function revertScheduleRun(workspaceId: string, runId: string, userId: string, actorName: string) {
  const result = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(scheduleRuns)
      .where(and(eq(scheduleRuns.id, runId), eq(scheduleRuns.workspaceId, workspaceId)))
      .limit(1);

    const run = rows[0];
    if (!run) throw new NotFoundError("پیشنهاد زمان‌بندی یافت نشد.");
    if (run.status !== "applied") {
      throw new ApiError("فقط زمان‌بندی‌های اعمال‌شده قابل بازگردانی هستند.", 409);
    }

    const items = await tx.select().from(scheduleRunItems).where(eq(scheduleRunItems.runId, runId));
    const applicable = items.filter(
      (item) => item.status === "scheduled" && item.scheduledStart && item.scheduledEnd,
    );
    const taskIds = applicable.map((item) => item.taskId);

    const currentRows = taskIds.length
      ? await tx
          .select({
            id: tasks.id,
            scheduledStart: tasks.scheduledStart,
            scheduledEnd: tasks.scheduledEnd,
            deletedAt: tasks.deletedAt,
          })
          .from(tasks)
          .where(inArray(tasks.id, taskIds))
      : [];
    const currentById = new Map(currentRows.map((row) => [row.id, row]));

    let reverted = 0;
    const conflicts: { taskId: string; title: string; reason: string }[] = [];

    for (const item of applicable) {
      const current = currentById.get(item.taskId);
      if (!current || current.deletedAt) {
        conflicts.push({ taskId: item.taskId, title: item.taskTitle, reason: "وظیفه حذف شده است." });
        continue;
      }
      if (!sameInstant(current.scheduledStart, item.scheduledStart) || !sameInstant(current.scheduledEnd, item.scheduledEnd)) {
        conflicts.push({
          taskId: item.taskId,
          title: item.taskTitle,
          reason: "زمان‌بندی وظیفه پس از اعمال این پیشنهاد تغییر کرده است.",
        });
        continue;
      }

      const patch: Partial<typeof tasks.$inferInsert> = {
        scheduledStart: item.previousStart,
        scheduledEnd: item.previousEnd,
        updatedAt: new Date(),
      };
      if (item.autoAssigned) patch.assigneeId = item.previousAssigneeId;

      await tx.update(tasks).set(patch).where(eq(tasks.id, item.taskId));
      reverted += 1;
    }

    await tx
      .update(scheduleRuns)
      .set({ status: "reverted", revertedAt: new Date() })
      .where(eq(scheduleRuns.id, runId));

    return { reverted, conflicts, total: applicable.length, projectId: run.projectId };
  });

  await logActivity({
    workspaceId,
    actorId: userId,
    type: "schedule.reverted",
    entityType: "schedule_run",
    entityId: runId,
    projectId: result.projectId,
    message: `${actorName} زمان‌بندی خودکار اعمال‌شده را برای ${result.reverted} وظیفه بازگردانی کرد.`,
    metadata: { runId, reverted: result.reverted, conflicts: result.conflicts.length },
  });

  await logAudit({
    workspaceId,
    actorId: userId,
    action: "schedule.reverted",
    entityType: "schedule_run",
    entityId: runId,
    metadata: { reverted: result.reverted, total: result.total, conflicts: result.conflicts.length },
  });

  return { reverted: result.reverted, total: result.total, conflicts: result.conflicts };
}
