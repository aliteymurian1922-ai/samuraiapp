import {
  buildWorkingWindows,
  endOfLocalDay,
  normalizeWorkingDays,
  splitByLocalDay,
  workingDaysPerWeek,
  type SchedulingSettings,
  type WorkingWindow,
} from "./calendar";

/**
 * Samurai auto-scheduling engine.
 *
 * Pure and deterministic: it receives tasks, dependencies, members, busy
 * blocks and settings, and returns a schedule proposal. It never touches the
 * database, so it is fully unit-testable and safe to run for previews.
 *
 * Rules applied, in order:
 *  1. A task cannot start before every task that blocks it has finished.
 *  2. Work only happens inside the workspace working windows (local time).
 *  3. Meetings and pinned tasks are treated as busy time for their assignee.
 *  4. Each member has a daily and a weekly capacity derived from their
 *     weekly capacity (unless overtime is allowed).
 *  5. Ready tasks are scheduled by priority first, then by deadline.
 */

export const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
export const UNASSIGNED_LANE_ID = "__unassigned__";
const MIN_TASK_MINUTES = 15;
const UNASSIGNED_DAILY_MINUTES = 480;
export const MAX_SCHEDULE_TASKS = 500;

export type SchedulePriority = "critical" | "high" | "medium" | "low";

export type ScheduleTaskInput = {
  id: string;
  title: string;
  projectId: string;
  assigneeId: string | null;
  estimatedMinutes: number | null;
  actualMinutes?: number;
  priority: SchedulePriority;
  /** Earliest allowed start (ms). */
  startDate?: number | null;
  /** Hard deadline used for ordering and late warnings (ms). */
  deadline?: number | null;
  scheduledStart?: number | null;
  scheduledEnd?: number | null;
  /** Pinned tasks keep their current slot and block the assignee. */
  pinned?: boolean;
  isDone?: boolean;
  completedAt?: number | null;
};

export type ScheduleDependencyInput = {
  taskId: string;
  dependsOnTaskId: string;
  type: "blocks" | "blocked_by";
};

export type ScheduleMemberInput = {
  userId: string;
  name: string;
  weeklyCapacityMinutes: number;
};

export type BusyBlock = {
  userId: string;
  start: number;
  end: number;
};

export type ScheduleProjectInput = {
  id: string;
  name: string;
  deadline?: number | null;
};

export type ScheduleOrdering = "priority" | "deadline" | "shortest";

export type ScheduleOptions = {
  /** Earliest instant work may be scheduled (ms). */
  startFrom: number;
  horizonDays: number;
  autoAssign: boolean;
  allowOvertime: boolean;
  defaultTaskMinutes: number;
  ordering?: ScheduleOrdering;
  /** Eligible assignees per project; falls back to every member. */
  projectMemberIds?: Record<string, string[]>;
};

export type ScheduleWarningCode =
  | "no_estimate"
  | "unassigned"
  | "auto_assigned"
  | "assignee_not_member"
  | "deadline_missed"
  | "project_deadline_missed"
  | "cycle"
  | "horizon_exceeded"
  | "pinned_conflict"
  | "missing_blocker"
  | "no_working_days";

export type ScheduleWarning = {
  code: ScheduleWarningCode;
  message: string;
  taskId?: string;
  projectId?: string;
};

export type ScheduleChunk = { start: number; end: number };

export type ScheduledItemStatus = "scheduled" | "pinned" | "skipped" | "unscheduled";

export type ScheduledItem = {
  taskId: string;
  title: string;
  projectId: string;
  assigneeId: string | null;
  autoAssigned: boolean;
  status: ScheduledItemStatus;
  start: number | null;
  end: number | null;
  durationMinutes: number;
  deadline: number | null;
  /** Minutes past the deadline; 0 when on time or without a deadline. */
  lateByMinutes: number;
  chunks: ScheduleChunk[];
  warnings: ScheduleWarning[];
  reason: string | null;
};

export type MemberUtilization = {
  userId: string;
  name: string;
  allocatedMinutes: number;
  weeklyCapacityMinutes: number;
  peakWeeklyMinutes: number;
  /** Peak weekly load divided by weekly capacity (0–1+). */
  utilization: number;
};

export type ScheduleSummary = {
  totalTasks: number;
  scheduled: number;
  pinned: number;
  skipped: number;
  unscheduled: number;
  lateTasks: number;
  autoAssigned: number;
  totalMinutes: number;
  startFrom: number;
  horizonEnd: number;
  horizonDays: number;
  makespanDays: number;
  utilization: MemberUtilization[];
};

export type ScheduleResult = {
  items: ScheduledItem[];
  warnings: ScheduleWarning[];
  summary: ScheduleSummary;
};

export type ScheduleInput = {
  tasks: ScheduleTaskInput[];
  dependencies: ScheduleDependencyInput[];
  members: ScheduleMemberInput[];
  busyBlocks?: BusyBlock[];
  projects?: ScheduleProjectInput[];
  settings: SchedulingSettings;
  options: ScheduleOptions;
};

const PRIORITY_RANK: Record<SchedulePriority, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

type Interval = { start: number; end: number };

type InternalTask = ScheduleTaskInput & {
  remainingMinutes: number;
  usedDefaultEstimate: boolean;
  blockers: string[];
  dependents: string[];
  externalBlockerEnds: number[];
  warnings: ScheduleWarning[];
};

type Lane = {
  id: string;
  name: string;
  weeklyCapacityMinutes: number;
  dailyCapMinutes: number;
  busy: Interval[];
  maxBusyDuration: number;
  dailyUsed: Map<string, number>;
  weeklyUsed: Map<string, number>;
  allocatedMinutes: number;
};

type Allocation = { chunks: Interval[]; remainingMs: number };

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function remainingMinutes(
  task: ScheduleTaskInput,
  defaultTaskMinutes: number,
): { minutes: number; usedDefault: boolean } {
  const estimate = task.estimatedMinutes && task.estimatedMinutes > 0 ? task.estimatedMinutes : null;
  const actual = Math.max(0, task.actualMinutes ?? 0);
  if (estimate === null) {
    return { minutes: Math.max(MIN_TASK_MINUTES, defaultTaskMinutes - actual), usedDefault: true };
  }
  return { minutes: Math.max(MIN_TASK_MINUTES, estimate - actual), usedDefault: false };
}

function compareTasks(a: InternalTask, b: InternalTask, ordering: ScheduleOrdering): number {
  const deadlineA = a.deadline ?? Number.POSITIVE_INFINITY;
  const deadlineB = b.deadline ?? Number.POSITIVE_INFINITY;
  const priorityDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  const deadlineDiff = deadlineA - deadlineB;

  if (ordering === "deadline") {
    if (deadlineDiff !== 0) return deadlineDiff;
    if (priorityDiff !== 0) return priorityDiff;
  } else if (ordering === "shortest") {
    if (a.remainingMinutes !== b.remainingMinutes) return a.remainingMinutes - b.remainingMinutes;
    if (priorityDiff !== 0) return priorityDiff;
    if (deadlineDiff !== 0) return deadlineDiff;
  } else {
    if (priorityDiff !== 0) return priorityDiff;
    if (deadlineDiff !== 0) return deadlineDiff;
    if (a.remainingMinutes !== b.remainingMinutes) return b.remainingMinutes - a.remainingMinutes;
  }

  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function createLane(id: string, name: string, weeklyCapacityMinutes: number, workingDays: number): Lane {
  const capacity = Math.max(0, weeklyCapacityMinutes);
  return {
    id,
    name,
    weeklyCapacityMinutes: capacity,
    dailyCapMinutes: Math.ceil(capacity / Math.max(1, workingDays)),
    busy: [],
    maxBusyDuration: 0,
    dailyUsed: new Map(),
    weeklyUsed: new Map(),
    allocatedMinutes: 0,
  };
}

function addBusy(lane: Lane, interval: Interval): void {
  if (interval.end <= interval.start) return;
  let index = lane.busy.length;
  while (index > 0 && lane.busy[index - 1].start > interval.start) index -= 1;
  lane.busy.splice(index, 0, { start: interval.start, end: interval.end });
  lane.maxBusyDuration = Math.max(lane.maxBusyDuration, interval.end - interval.start);
}

function addLoad(lane: Lane, dayKey: string, weekKey: string, minutes: number): void {
  lane.dailyUsed.set(dayKey, (lane.dailyUsed.get(dayKey) ?? 0) + minutes);
  lane.weeklyUsed.set(weekKey, (lane.weeklyUsed.get(weekKey) ?? 0) + minutes);
  lane.allocatedMinutes += minutes;
}

function firstIndexAtOrAfter(blocks: Interval[], start: number): number {
  let low = 0;
  let high = blocks.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (blocks[mid].start < start) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Free (not busy) parts of `[windowStart, windowEnd)` for a lane. */
function freeSegments(lane: Lane, windowStart: number, windowEnd: number): Interval[] {
  const segments: Interval[] = [];
  let cursor = windowStart;

  // Blocks are sorted by start; anything starting before `windowStart − maxDuration`
  // has already ended and can be skipped.
  let index = firstIndexAtOrAfter(lane.busy, windowStart - lane.maxBusyDuration);
  for (; index < lane.busy.length; index += 1) {
    const block = lane.busy[index];
    if (block.start >= windowEnd) break;
    if (block.end <= cursor) continue;
    if (block.start > cursor) segments.push({ start: cursor, end: Math.min(block.start, windowEnd) });
    cursor = Math.max(cursor, block.end);
    if (cursor >= windowEnd) break;
  }

  if (cursor < windowEnd) segments.push({ start: cursor, end: windowEnd });
  return segments;
}

/**
 * Places `minutes` of work for a lane into the first available working
 * windows. In dry-run mode nothing is mutated, which is how auto-assignment
 * compares candidates.
 */
function allocate(
  lane: Lane,
  windows: WorkingWindow[],
  earliest: number,
  minutes: number,
  options: { allowOvertime: boolean; dryRun: boolean },
): Allocation {
  let remainingMs = minutes * MINUTE_MS;
  const chunks: Interval[] = [];
  const localDaily = new Map<string, number>();
  const localWeekly = new Map<string, number>();

  for (const window of windows) {
    if (remainingMs <= 0) break;
    if (window.end <= earliest) continue;

    const dayUsed = (lane.dailyUsed.get(window.dayKey) ?? 0) + (localDaily.get(window.dayKey) ?? 0);
    const weekUsed = (lane.weeklyUsed.get(window.weekKey) ?? 0) + (localWeekly.get(window.weekKey) ?? 0);
    const capMs = options.allowOvertime
      ? Number.POSITIVE_INFINITY
      : Math.min(lane.dailyCapMinutes - dayUsed, lane.weeklyCapacityMinutes - weekUsed) * MINUTE_MS;
    if (capMs <= 0) continue;

    let budget = Math.min(capMs, remainingMs);
    const segments = freeSegments(lane, Math.max(window.start, earliest), window.end);

    for (const segment of segments) {
      if (budget <= 0) break;
      const take = Math.min(segment.end - segment.start, budget);
      if (take <= 0) continue;
      chunks.push({ start: segment.start, end: segment.start + take });
      budget -= take;
      remainingMs -= take;
      // Capacities are tracked in minutes, chunk sizes in milliseconds.
      localDaily.set(window.dayKey, (localDaily.get(window.dayKey) ?? 0) + take / MINUTE_MS);
      localWeekly.set(window.weekKey, (localWeekly.get(window.weekKey) ?? 0) + take / MINUTE_MS);
    }
  }

  if (!options.dryRun && chunks.length > 0) {
    for (const chunk of chunks) addBusy(lane, chunk);
    for (const [dayKey, minutes] of localDaily) {
      lane.dailyUsed.set(dayKey, (lane.dailyUsed.get(dayKey) ?? 0) + minutes);
    }
    for (const [weekKey, minutes] of localWeekly) {
      lane.weeklyUsed.set(weekKey, (lane.weeklyUsed.get(weekKey) ?? 0) + minutes);
    }
    lane.allocatedMinutes += chunks.reduce((sum, chunk) => sum + (chunk.end - chunk.start), 0) / MINUTE_MS;
  }

  return { chunks, remainingMs };
}

type CandidateRank = {
  /** 0 when the task fits completely inside the horizon, 1 otherwise. */
  incomplete: number;
  end: number;
  allocatedMinutes: number;
  name: string;
};

function isBetterCandidate(candidate: CandidateRank, current: CandidateRank): boolean {
  if (candidate.incomplete !== current.incomplete) return candidate.incomplete < current.incomplete;
  if (candidate.end !== current.end) return candidate.end < current.end;
  if (candidate.allocatedMinutes !== current.allocatedMinutes) {
    return candidate.allocatedMinutes < current.allocatedMinutes;
  }
  return candidate.name < current.name;
}

/** Picks the member who can finish the task earliest, then the least loaded one. */
function chooseAutoAssignee(
  candidates: Lane[],
  windows: WorkingWindow[],
  earliest: number,
  minutes: number,
  allowOvertime: boolean,
): Lane | null {
  let best: Lane | null = null;
  let bestRank: CandidateRank | null = null;

  for (const lane of candidates) {
    const simulation = allocate(lane, windows, earliest, minutes, { allowOvertime, dryRun: true });
    const completes = simulation.remainingMs <= 0 && simulation.chunks.length > 0;
    const rank: CandidateRank = {
      incomplete: completes ? 0 : 1,
      end: completes ? simulation.chunks[simulation.chunks.length - 1].end : Number.POSITIVE_INFINITY,
      allocatedMinutes: lane.allocatedMinutes,
      name: lane.name,
    };

    if (!bestRank || isBetterCandidate(rank, bestRank)) {
      best = lane;
      bestRank = rank;
    }
  }

  return best;
}

/** Tasks that can reach themselves by following blockers (i.e. are on a cycle). */
function findCycleMembers(tasks: Map<string, InternalTask>, candidates: Set<string>): Set<string> {
  const inCycle = new Set<string>();

  for (const id of candidates) {
    const visited = new Set<string>();
    const stack = [...(tasks.get(id)?.blockers ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (next === id) {
        inCycle.add(id);
        break;
      }
      if (visited.has(next) || !candidates.has(next)) continue;
      visited.add(next);
      stack.push(...(tasks.get(next)?.blockers ?? []));
    }
  }

  return inCycle;
}

function lateMinutes(end: number, deadline: number | null | undefined): number {
  if (deadline == null) return 0;
  return Math.max(0, Math.round((end - deadline) / MINUTE_MS));
}

function lateMessage(lateByMinutes: number): string {
  const days = Math.ceil(lateByMinutes / (24 * 60));
  if (days <= 1) return "پایان برنامه کمتر از یک روز بعد از مهلت تعیین‌شده است.";
  return `پایان برنامه ${days} روز بعد از مهلت تعیین‌شده است.`;
}

function pinnedSlot(task: InternalTask): Interval | null {
  if (!task.pinned || task.scheduledStart == null || task.scheduledEnd == null) return null;
  if (task.scheduledEnd <= task.scheduledStart) return null;
  return { start: task.scheduledStart, end: task.scheduledEnd };
}

function baseItem(task: InternalTask): ScheduledItem {
  return {
    taskId: task.id,
    title: task.title,
    projectId: task.projectId,
    assigneeId: task.assigneeId,
    autoAssigned: false,
    status: "unscheduled",
    start: null,
    end: null,
    durationMinutes: task.remainingMinutes,
    deadline: task.deadline ?? null,
    lateByMinutes: 0,
    chunks: [],
    warnings: [],
    reason: null,
  };
}

export function buildSchedule(input: ScheduleInput): ScheduleResult {
  const { tasks, dependencies, members, settings, options } = input;
  const busyBlocks = input.busyBlocks ?? [];
  const projects = input.projects ?? [];

  const startFrom = Math.max(0, Math.floor(options.startFrom));
  const horizonDays = clampInt(options.horizonDays, 1, 365);
  const horizonEnd = endOfLocalDay(startFrom + horizonDays * DAY_MS, settings.timezone);
  const defaultTaskMinutes = clampInt(options.defaultTaskMinutes || settings.defaultTaskMinutes || 60, 5, 2400);
  const ordering = options.ordering ?? "priority";
  const allowOvertime = Boolean(options.allowOvertime);

  const warnings: ScheduleWarning[] = [];
  const items: ScheduledItem[] = [];

  const normalizedSettings: SchedulingSettings = {
    ...settings,
    workingDays: normalizeWorkingDays(settings.workingDays),
  };
  const workingDays = workingDaysPerWeek(normalizedSettings);
  const windows = buildWorkingWindows(normalizedSettings, startFrom, horizonEnd);

  const lanes = new Map<string, Lane>();
  for (const member of members) {
    lanes.set(member.userId, createLane(member.userId, member.name, member.weeklyCapacityMinutes, workingDays));
  }
  const unassignedLane = createLane(
    UNASSIGNED_LANE_ID,
    "بدون مسئول",
    workingDays * UNASSIGNED_DAILY_MINUTES,
    workingDays,
  );

  for (const block of busyBlocks) {
    const lane = lanes.get(block.userId);
    if (lane) addBusy(lane, { start: block.start, end: block.end });
  }

  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const openTasks = new Map<string, InternalTask>();

  for (const task of tasks) {
    if (task.isDone) {
      items.push({
        taskId: task.id,
        title: task.title,
        projectId: task.projectId,
        assigneeId: task.assigneeId,
        autoAssigned: false,
        status: "skipped",
        start: task.scheduledStart ?? null,
        end: task.scheduledEnd ?? null,
        durationMinutes: 0,
        deadline: task.deadline ?? null,
        lateByMinutes: 0,
        chunks: [],
        warnings: [],
        reason: "تکمیل‌شده",
      });
      continue;
    }

    const remaining = remainingMinutes(task, defaultTaskMinutes);
    openTasks.set(task.id, {
      ...task,
      remainingMinutes: remaining.minutes,
      usedDefaultEstimate: remaining.usedDefault,
      blockers: [],
      dependents: [],
      externalBlockerEnds: [],
      warnings: [],
    });
  }

  // --- Dependency graph ----------------------------------------------------
  for (const dependency of dependencies) {
    // "blocked_by": taskId waits for dependsOnTaskId. "blocks": dependsOnTaskId waits for taskId.
    const dependentId = dependency.type === "blocks" ? dependency.dependsOnTaskId : dependency.taskId;
    const blockerId = dependency.type === "blocks" ? dependency.taskId : dependency.dependsOnTaskId;

    const dependent = openTasks.get(dependentId);
    if (!dependent) continue;

    const blocker = openTasks.get(blockerId);
    if (blocker) {
      if (!dependent.blockers.includes(blockerId)) dependent.blockers.push(blockerId);
      if (!blocker.dependents.includes(dependentId)) blocker.dependents.push(dependentId);
      continue;
    }

    const external = taskById.get(blockerId);
    if (external) {
      // Completed (or otherwise out of scope) blocker: it only constrains the start.
      dependent.externalBlockerEnds.push(external.completedAt ?? external.scheduledEnd ?? startFrom);
    } else {
      dependent.warnings.push({
        code: "missing_blocker",
        message: "یکی از وظایف مسدودکننده خارج از محدوده زمان‌بندی است.",
      });
    }
  }

  // --- Topological order with priority tie-breaking ------------------------
  const inDegree = new Map<string, number>();
  for (const task of openTasks.values()) inDegree.set(task.id, task.blockers.length);

  const ready = new Set<string>();
  for (const task of openTasks.values()) {
    if (task.blockers.length === 0) ready.add(task.id);
  }

  const ordered: InternalTask[] = [];
  while (ready.size > 0) {
    let best: InternalTask | null = null;
    for (const id of ready) {
      const candidate = openTasks.get(id)!;
      if (!best || compareTasks(candidate, best, ordering) < 0) best = candidate;
    }
    if (!best) break;

    ready.delete(best.id);
    ordered.push(best);

    for (const dependentId of best.dependents) {
      const next = (inDegree.get(dependentId) ?? 0) - 1;
      inDegree.set(dependentId, next);
      if (next <= 0) ready.add(dependentId);
    }
  }

  const orderedIds = new Set(ordered.map((task) => task.id));
  const leftover = new Set<string>();
  for (const id of openTasks.keys()) {
    if (!orderedIds.has(id)) leftover.add(id);
  }
  const cycleMembers = findCycleMembers(openTasks, leftover);

  for (const id of leftover) {
    const task = openTasks.get(id)!;
    const item = baseItem(task);
    const onCycle = cycleMembers.has(id);
    item.status = "unscheduled";
    item.reason = onCycle ? "حلقه وابستگی" : "وابسته به حلقه وابستگی";
    item.warnings.push({
      code: "cycle",
      message: onCycle
        ? "این وظیفه در یک حلقه وابستگی قرار دارد و قابل زمان‌بندی نیست."
        : "یکی از وظایف مسدودکننده این وظیفه در حلقه وابستگی قرار دارد.",
    });
    items.push(item);
  }

  // --- Scheduling ----------------------------------------------------------
  const endById = new Map<string, number>();

  // Pinned slots are fixed commitments: reserve them before anything else is placed,
  // no matter where they sit in the topological order.
  for (const task of ordered) {
    const slot = pinnedSlot(task);
    if (!slot) continue;
    const lane = task.assigneeId ? lanes.get(task.assigneeId) : null;
    if (!lane) continue;
    addBusy(lane, slot);
    for (const piece of splitByLocalDay(slot.start, slot.end, settings.timezone)) {
      addLoad(lane, piece.dayKey, piece.weekKey, (piece.end - piece.start) / MINUTE_MS);
    }
  }

  for (const task of ordered) {
    const item = baseItem(task);
    item.warnings.push(...task.warnings);

    if (task.usedDefaultEstimate) {
      item.warnings.push({
        code: "no_estimate",
        message: "تخمین زمان ثبت نشده است؛ زمان پیش‌فرض در نظر گرفته شد.",
      });
    }

    let earliest = Math.max(startFrom, task.startDate ?? 0);
    for (const blockerId of task.blockers) earliest = Math.max(earliest, endById.get(blockerId) ?? startFrom);
    for (const externalEnd of task.externalBlockerEnds) earliest = Math.max(earliest, externalEnd);

    // Pinned tasks keep their (already reserved) slot.
    const slot = pinnedSlot(task);
    if (slot) {
      if (slot.start < earliest) {
        item.warnings.push({
          code: "pinned_conflict",
          message: "زمان‌بندی تثبیت‌شده این وظیفه پیش از پایان وابستگی‌های آن است.",
        });
      }

      item.status = "pinned";
      item.start = slot.start;
      item.end = slot.end;
      item.durationMinutes = Math.round((slot.end - slot.start) / MINUTE_MS);
      item.chunks = [{ start: slot.start, end: slot.end }];
      item.lateByMinutes = lateMinutes(slot.end, task.deadline);
      if (item.lateByMinutes > 0) {
        item.warnings.push({ code: "deadline_missed", message: lateMessage(item.lateByMinutes) });
      }
      endById.set(task.id, slot.end);
      items.push(item);
      continue;
    }

    if (windows.length === 0) {
      item.status = "unscheduled";
      item.reason = "بدون روز کاری";
      item.warnings.push({
        code: "no_working_days",
        message: "هیچ روز کاری فعالی در تنظیمات زمان‌بندی وجود ندارد.",
      });
      items.push(item);
      continue;
    }

    // Pick the lane (assignee) this task is scheduled on.
    let lane: Lane | null = null;
    if (task.assigneeId) {
      lane = lanes.get(task.assigneeId) ?? null;
      if (!lane) {
        item.warnings.push({
          code: "assignee_not_member",
          message: "مسئول وظیفه دیگر عضو این Workspace نیست.",
        });
      }
    }

    if (!lane && options.autoAssign) {
      const projectCandidates = (options.projectMemberIds?.[task.projectId] ?? [])
        .map((id) => lanes.get(id))
        .filter((candidate): candidate is Lane => Boolean(candidate));
      const candidates = projectCandidates.length > 0 ? projectCandidates : [...lanes.values()];
      lane = chooseAutoAssignee(candidates, windows, earliest, task.remainingMinutes, allowOvertime);
      if (lane) {
        item.autoAssigned = true;
        item.assigneeId = lane.id;
        item.warnings.push({
          code: "auto_assigned",
          message: `مسئول «${lane.name}» به‌صورت خودکار پیشنهاد شد.`,
        });
      }
    }

    if (!lane) {
      lane = unassignedLane;
      item.warnings.push({
        code: "unassigned",
        message: "وظیفه بدون مسئول است و در ستون «بدون مسئول» زمان‌بندی شد.",
      });
    }

    const allocation = allocate(lane, windows, earliest, task.remainingMinutes, {
      allowOvertime,
      dryRun: false,
    });

    if (allocation.remainingMs > 0 || allocation.chunks.length === 0) {
      item.status = "unscheduled";
      item.reason = "ظرفیت ناکافی در افق زمانی";
      item.warnings.push({
        code: "horizon_exceeded",
        message: `در افق زمانی ${horizonDays} روزه ظرفیت کافی برای این وظیفه وجود ندارد.`,
      });
      // Partially scheduled work still occupies the lane; keep the booked chunks visible.
      item.chunks = allocation.chunks.map((chunk) => ({ ...chunk }));
      items.push(item);
      continue;
    }

    const start = allocation.chunks[0].start;
    const end = allocation.chunks[allocation.chunks.length - 1].end;
    item.status = "scheduled";
    item.start = start;
    item.end = end;
    item.chunks = allocation.chunks.map((chunk) => ({ ...chunk }));
    item.lateByMinutes = lateMinutes(end, task.deadline);
    if (item.lateByMinutes > 0) {
      item.warnings.push({ code: "deadline_missed", message: lateMessage(item.lateByMinutes) });
    }
    endById.set(task.id, end);
    items.push(item);
  }

  // --- Project deadlines ---------------------------------------------------
  for (const project of projects) {
    if (!project.deadline) continue;
    let latestEnd = 0;
    for (const item of items) {
      if (item.projectId !== project.id || item.end == null) continue;
      if (item.status !== "scheduled" && item.status !== "pinned") continue;
      latestEnd = Math.max(latestEnd, item.end);
    }
    if (latestEnd > project.deadline) {
      const lateByMinutes = (latestEnd - project.deadline) / MINUTE_MS;
      warnings.push({
        code: "project_deadline_missed",
        projectId: project.id,
        message: `پایان برنامه پروژه «${project.name}» ${Math.max(1, Math.ceil(lateByMinutes / (24 * 60)))} روز بعد از موعد پروژه است.`,
      });
    }
  }

  // --- Summary -------------------------------------------------------------
  let maxEnd = 0;
  let totalMinutes = 0;
  const counts: Record<ScheduledItemStatus, number> = { scheduled: 0, pinned: 0, skipped: 0, unscheduled: 0 };
  let lateTasks = 0;
  let autoAssigned = 0;

  for (const item of items) {
    counts[item.status] += 1;
    if (item.end != null) maxEnd = Math.max(maxEnd, item.end);
    if (item.status === "scheduled" || item.status === "pinned") totalMinutes += item.durationMinutes;
    if (item.lateByMinutes > 0) lateTasks += 1;
    if (item.autoAssigned) autoAssigned += 1;
  }

  const utilization: MemberUtilization[] = [...lanes.values()].map((lane) => {
    const peakWeeklyMinutes = Math.round(Math.max(0, ...lane.weeklyUsed.values()));
    return {
      userId: lane.id,
      name: lane.name,
      allocatedMinutes: Math.round(lane.allocatedMinutes),
      weeklyCapacityMinutes: lane.weeklyCapacityMinutes,
      peakWeeklyMinutes,
      utilization: lane.weeklyCapacityMinutes > 0 ? peakWeeklyMinutes / lane.weeklyCapacityMinutes : 0,
    };
  });

  if (windows.length === 0 && openTasks.size > 0) {
    warnings.push({
      code: "no_working_days",
      message: "هیچ روز کاری فعالی در تنظیمات زمان‌بندی وجود ندارد.",
    });
  }

  return {
    items,
    warnings,
    summary: {
      totalTasks: tasks.length,
      scheduled: counts.scheduled,
      pinned: counts.pinned,
      skipped: counts.skipped,
      unscheduled: counts.unscheduled,
      lateTasks,
      autoAssigned,
      totalMinutes: Math.round(totalMinutes),
      startFrom,
      horizonEnd,
      horizonDays,
      makespanDays: maxEnd > startFrom ? Math.ceil((maxEnd - startFrom) / DAY_MS) : 0,
      utilization,
    },
  };
}
