"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CalendarClock,
  Check,
  ListChecks,
  Lock,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  TriangleAlert,
  Wand2,
} from "lucide-react";
import { api, ClientApiError } from "@/lib/api-client";
import { useWorkspace } from "@/lib/workspace-context";
import { can } from "@/lib/permissions";
import { formatJalaliDate, formatJalaliDateTime } from "@/lib/date";
import { toPersianDigits } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { ScheduleTimeline } from "@/components/scheduling/schedule-timeline";
import { ScheduleSettingsDialog } from "@/components/scheduling/schedule-settings-dialog";
import type { SchedulingSettings } from "@/lib/scheduling/calendar";
import type { ScheduleSummary, ScheduleWarning, ScheduledItemStatus } from "@/lib/scheduling/engine";

type ProjectOption = { id: string; name: string };

type ScheduleItem = {
  id: string;
  taskId: string;
  taskTitle: string;
  status: ScheduledItemStatus;
  previousStart: string | null;
  previousEnd: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  previousAssigneeName: string | null;
  autoAssigned: boolean;
  durationMinutes: number;
  deadline: string | null;
  lateByMinutes: number;
  warnings: ScheduleWarning[];
  reason: string | null;
};

type ScheduleRun = {
  id: string;
  projectId: string | null;
  projectName: string | null;
  status: "proposed" | "applied" | "reverted";
  summary: ScheduleSummary;
  warnings: ScheduleWarning[];
  creatorName: string | null;
  appliedAt: string | null;
  revertedAt: string | null;
  createdAt: string;
  items?: ScheduleItem[];
};

type PreviewInput = {
  projectId: string | null;
  autoAssign: boolean;
  allowOvertime: boolean;
  ordering: "priority" | "deadline" | "shortest";
};

type RunActionResult = {
  applied?: number;
  reverted?: number;
  total: number;
  conflicts: { taskId: string; title: string; reason: string }[];
};

const ORDERING_OPTIONS: { value: PreviewInput["ordering"]; label: string }[] = [
  { value: "priority", label: "اولویت" },
  { value: "deadline", label: "نزدیک‌ترین مهلت" },
  { value: "shortest", label: "کوتاه‌ترین کار" },
];

const STATUS_LABELS: Record<ScheduledItemStatus, string> = {
  scheduled: "زمان‌بندی‌شده",
  pinned: "تثبیت‌شده",
  unscheduled: "بدون زمان",
  skipped: "رد شده",
};

const RUN_STATUS_LABELS: Record<ScheduleRun["status"], string> = {
  proposed: "پیشنهاد",
  applied: "اعمال‌شده",
  reverted: "بازگردانده‌شده",
};

function runStatusVariant(status: ScheduleRun["status"]) {
  if (status === "applied") return "success" as const;
  if (status === "reverted") return "default" as const;
  return "primary" as const;
}

function itemStatusVariant(status: ScheduledItemStatus) {
  if (status === "scheduled") return "success" as const;
  if (status === "pinned") return "outline" as const;
  if (status === "unscheduled") return "warning" as const;
  return "danger" as const;
}

function getErrorMessage(error: unknown) {
  return error instanceof ClientApiError ? error.message : "مشکلی پیش آمد. دوباره تلاش کنید.";
}

function formatMinutes(minutes: number) {
  if (minutes <= 0) return "۰ دقیقه";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${toPersianDigits(rest)} دقیقه`;
  if (rest === 0) return `${toPersianDigits(hours)} ساعت`;
  return `${toPersianDigits(hours)} ساعت و ${toPersianDigits(rest)} دقیقه`;
}

export function SchedulingWorkspace() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { role } = useWorkspace();
  const canManage = can(role, "schedule.manage");

  const [projectId, setProjectId] = useState<string>("all");
  const [ordering, setOrdering] = useState<PreviewInput["ordering"]>("priority");
  // null = follow the saved workspace default until the user overrides it.
  const [autoAssignOverride, setAutoAssignOverride] = useState<boolean | null>(null);
  const [allowOvertimeOverride, setAllowOvertimeOverride] = useState<boolean | null>(null);
  // undefined = nothing chosen yet (fall back to the newest run); null = nothing selected.
  const [selectedRunId, setSelectedRunId] = useState<string | null | undefined>(undefined);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const settingsQuery = useQuery({
    queryKey: ["scheduling-settings"],
    queryFn: () => api.get<{ settings: SchedulingSettings }>("/api/scheduling/settings"),
  });

  const projectsQuery = useQuery({
    queryKey: ["projects", "scheduling"],
    queryFn: () => api.get<{ projects: ProjectOption[] }>("/api/projects"),
  });

  const runsQuery = useQuery({
    queryKey: ["schedule-runs"],
    queryFn: () => api.get<{ runs: ScheduleRun[] }>("/api/scheduling/runs"),
  });

  const settings = settingsQuery.data?.settings;
  const autoAssign = autoAssignOverride ?? settings?.autoAssign ?? false;
  const allowOvertime = allowOvertimeOverride ?? settings?.allowOvertime ?? false;

  const runs = runsQuery.data?.runs ?? [];
  const activeRunId = selectedRunId === undefined ? (runs[0]?.id ?? null) : selectedRunId;

  const runQuery = useQuery({
    queryKey: ["schedule-run", activeRunId],
    queryFn: () => api.get<{ run: ScheduleRun }>(`/api/scheduling/runs/${activeRunId}`),
    enabled: Boolean(activeRunId),
  });

  const run = runQuery.data?.run;

  const invalidateSchedule = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["schedule-runs"] }),
      queryClient.invalidateQueries({ queryKey: ["schedule-run"] }),
    ]);
  };

  const invalidateTasks = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["tasks"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
      queryClient.invalidateQueries({ queryKey: ["projects"] }),
      queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      queryClient.invalidateQueries({ queryKey: ["workload"] }),
    ]);
  };

  const preview = useMutation({
    mutationFn: (input: PreviewInput) => api.post<{ run: ScheduleRun }>("/api/scheduling/preview", input),
    onSuccess: async (response) => {
      setSelectedRunId(response.run.id);
      await invalidateSchedule();
      toast.success("پیشنهاد زمان‌بندی آماده شد.");
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  const apply = useMutation({
    mutationFn: (id: string) => api.post<RunActionResult>(`/api/scheduling/runs/${id}/apply`),
    onSuccess: async (result) => {
      await Promise.all([invalidateSchedule(), invalidateTasks()]);
      toast.success(`${toPersianDigits(result.applied ?? 0)} وظیفه زمان‌بندی شد.`);
      if (result.conflicts.length > 0) {
        toast.warning(`${toPersianDigits(result.conflicts.length)} وظیفه به دلیل تغییر هم‌زمان رد شد.`);
      }
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  const revert = useMutation({
    mutationFn: (id: string) => api.post<RunActionResult>(`/api/scheduling/runs/${id}/revert`),
    onSuccess: async (result) => {
      await Promise.all([invalidateSchedule(), invalidateTasks()]);
      toast.success(`زمان‌بندی ${toPersianDigits(result.reverted ?? 0)} وظیفه به حالت قبل برگشت.`);
      if (result.conflicts.length > 0) {
        toast.warning(`${toPersianDigits(result.conflicts.length)} وظیفه به دلیل تغییر دستی رد شد.`);
      }
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  const discard = useMutation({
    mutationFn: (id: string) => api.delete<{ success: boolean }>(`/api/scheduling/runs/${id}`),
    onSuccess: async (_result, id) => {
      const cached = queryClient.getQueryData<{ runs: ScheduleRun[] }>(["schedule-runs"]);
      setSelectedRunId(cached?.runs.find((item) => item.id !== id)?.id ?? null);
      await queryClient.invalidateQueries({ queryKey: ["schedule-runs"] });
      toast.success("پیشنهاد زمان‌بندی حذف شد.");
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  const projects = projectsQuery.data?.projects ?? [];
  const summary = run?.summary;

  const items = useMemo(() => run?.items ?? [], [run]);

  if (settingsQuery.isLoading) {
    return (
      <div className="mx-auto max-w-6xl space-y-4">
        <Skeleton className="h-28" />
        <Skeleton className="h-72" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <p className="text-xs font-semibold text-(--color-primary)">زمان‌بندی خودکار</p>
          <h1 className="mt-1 text-xl font-extrabold text-(--color-text)">
            برنامه‌ریزی هوشمند وظایف بر اساس ظرفیت تیم
          </h1>
          <p className="mt-1 text-xs text-(--color-muted)">
            موتور زمان‌بندی وابستگی‌ها، زمان تخمینی، ظرفیت اعضا و تقویم کاری را در نظر می‌گیرد و یک پیشنهاد قابل
            بازبینی می‌سازد.
          </p>
        </div>
        {canManage && settings && (
          <Button variant="secondary" onClick={() => setSettingsOpen(true)}>
            <Settings2 className="size-4" />
            تنظیمات تقویم
          </Button>
        )}
      </div>

      {!canManage && (
        <Card className="flex items-start gap-2 border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900">
          <Lock className="mt-0.5 size-4 shrink-0" />
          <span>شما فقط می‌توانید پیشنهادهای زمان‌بندی را ببینید. ساخت و اعمال پیشنهاد نیازمند نقش مدیر است.</span>
        </Card>
      )}

      {canManage && (
        <Card className="p-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block text-xs font-semibold text-(--color-text)">
              پروژه
              <select
                className="mt-1.5 h-10 w-full rounded-xl border border-(--color-border) bg-white px-3 text-sm"
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                <option value="all">همهٔ پروژه‌ها</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs font-semibold text-(--color-text)">
              ترتیب انجام
              <select
                className="mt-1.5 h-10 w-full rounded-xl border border-(--color-border) bg-white px-3 text-sm"
                value={ordering}
                onChange={(event) => setOrdering(event.target.value as PreviewInput["ordering"])}
              >
                {ORDERING_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 rounded-xl border border-(--color-border) px-3 py-2 text-xs sm:mt-5">
              <input
                type="checkbox"
                className="size-4 rounded border-slate-300"
                checked={autoAssign}
                onChange={(event) => setAutoAssignOverride(event.target.checked)}
              />
              <span className="font-medium text-(--color-text)">تخصیص خودکار مسئول</span>
            </label>

            <label className="flex items-center gap-2 rounded-xl border border-(--color-border) px-3 py-2 text-xs sm:mt-5">
              <input
                type="checkbox"
                className="size-4 rounded border-slate-300"
                checked={allowOvertime}
                onChange={(event) => setAllowOvertimeOverride(event.target.checked)}
              />
              <span className="font-medium text-(--color-text)">اجازه اضافه‌کاری</span>
            </label>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              onClick={() =>
                preview.mutate({
                  projectId: projectId === "all" ? null : projectId,
                  autoAssign,
                  allowOvertime,
                  ordering,
                })
              }
              loading={preview.isPending}
            >
              <Wand2 className="size-4" />
              ساخت پیشنهاد زمان‌بندی
            </Button>
            <span className="text-[11px] text-(--color-muted)">
              پیشنهاد فقط شامل وظایف باز است و تا زمانی که اعمال نکنید چیزی تغییر نمی‌کند.
            </span>
          </div>
        </Card>
      )}

      {runsQuery.isLoading ? (
        <Skeleton className="h-40" />
      ) : runs.length === 0 ? (
        <EmptyState
          title="هنوز پیشنهادی ساخته نشده است"
          description="با ساخت اولین پیشنهاد، برنامهٔ پیشنهادی وظایف را بر اساس ظرفیت تیم ببینید."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
          <Card className="h-fit p-3">
            <p className="px-2 pb-2 text-xs font-bold text-(--color-text)">پیشنهادهای اخیر</p>
            <div className="space-y-1">
              {runs.map((item) => {
                const active = item.id === activeRunId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedRunId(item.id)}
                    className={`w-full rounded-xl px-3 py-2 text-right transition ${
                      active ? "bg-(--color-primary-soft) text-(--color-primary)" : "hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold">{item.projectName || "همهٔ پروژه‌ها"}</span>
                      <Badge variant={runStatusVariant(item.status)}>{RUN_STATUS_LABELS[item.status]}</Badge>
                    </div>
                    <p className="mt-1 text-[11px] text-(--color-muted)">
                      {toPersianDigits(item.summary?.totalTasks ?? 0)} وظیفه ·{" "}
                      {formatJalaliDateTime(item.createdAt)}
                    </p>
                  </button>
                );
              })}
            </div>
          </Card>

          <div className="space-y-4">
            {runQuery.isLoading || !run || !summary ? (
              <Skeleton className="h-72" />
            ) : (
              <>
                <Card className="p-4">
                  <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-bold text-(--color-text)">
                          {run.projectName || "همهٔ پروژه‌ها"}
                        </h2>
                        <Badge variant={runStatusVariant(run.status)}>{RUN_STATUS_LABELS[run.status]}</Badge>
                        {run.creatorName && (
                          <span className="text-[11px] text-(--color-muted)">توسط {run.creatorName}</span>
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-(--color-muted)">
                        ساخته‌شده در {formatJalaliDateTime(run.createdAt)} · افق {toPersianDigits(summary.horizonDays)}{" "}
                        روز · طول برنامه {toPersianDigits(summary.makespanDays)} روز
                      </p>
                    </div>

                    {canManage && (
                      <div className="flex flex-wrap items-center gap-2">
                        {run.status === "proposed" && (
                          <>
                            <Button size="sm" onClick={() => apply.mutate(run.id)} loading={apply.isPending}>
                              <Check className="size-4" />
                              اعمال زمان‌بندی
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => discard.mutate(run.id)}
                              loading={discard.isPending}
                            >
                              <Trash2 className="size-4" />
                              حذف پیشنهاد
                            </Button>
                          </>
                        )}
                        {run.status === "applied" && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => revert.mutate(run.id)}
                            loading={revert.isPending}
                          >
                            <RotateCcw className="size-4" />
                            بازگردانی به حالت قبل
                          </Button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                    <Metric label="زمان‌بندی‌شده" value={toPersianDigits(summary.scheduled)} tone="primary" />
                    <Metric label="تثبیت‌شده" value={toPersianDigits(summary.pinned)} />
                    <Metric label="تخصیص خودکار" value={toPersianDigits(summary.autoAssigned)} />
                    <Metric label="بعد از مهلت" value={toPersianDigits(summary.lateTasks)} tone="danger" />
                    <Metric label="بدون زمان" value={toPersianDigits(summary.unscheduled + summary.skipped)} />
                    <Metric label="مجموع زمان" value={formatMinutes(summary.totalMinutes)} />
                  </div>

                  {run.warnings.length > 0 && (
                    <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                        <TriangleAlert className="size-4" />
                        هشدارهای موتور زمان‌بندی
                      </div>
                      <ul className="mt-1.5 space-y-1 text-[11px] text-amber-900/90">
                        {run.warnings.map((warning, index) => (
                          <li key={index}>• {warning.message}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </Card>

                <Card className="p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <CalendarClock className="size-4 text-(--color-primary)" />
                    <p className="text-xs font-bold text-(--color-text)">خط زمانی پیشنهادی</p>
                  </div>
                  <ScheduleTimeline
                    items={items}
                    timeZone={settings?.timezone ?? "Asia/Tehran"}
                    onTaskClick={(taskId) => router.push(`/app/tasks?taskId=${taskId}`)}
                  />
                </Card>

                {summary.utilization.length > 0 && (
                  <Card className="p-4">
                    <p className="text-xs font-bold text-(--color-text)">بار کاری اعضا در این پیشنهاد</p>
                    <div className="mt-3 space-y-2.5">
                      {summary.utilization.map((member) => {
                        const percent = Math.round(member.utilization * 100);
                        return (
                          <div key={member.userId}>
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-medium text-(--color-text)">{member.name}</span>
                              <span className="text-(--color-muted)">
                                {formatMinutes(member.allocatedMinutes)} · اوج هفتگی {toPersianDigits(percent)}٪
                              </span>
                            </div>
                            <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                              <div
                                className={`h-full rounded-full ${
                                  percent > 100 ? "bg-(--color-danger)" : percent > 85 ? "bg-amber-500" : "bg-(--color-primary)"
                                }`}
                                style={{ width: `${Math.min(100, percent)}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                )}

                <Card className="overflow-hidden">
                  <div className="flex items-center gap-2 border-b border-(--color-border) px-4 py-3">
                    <ListChecks className="size-4 text-(--color-primary)" />
                    <p className="text-xs font-bold text-(--color-text)">جزئیات وظایف</p>
                  </div>
                  <div className="divide-y divide-(--color-border)">
                    {items.map((item) => (
                      <div key={item.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => router.push(`/app/tasks?taskId=${item.taskId}`)}
                              className="truncate text-[13px] font-semibold text-(--color-text) hover:text-(--color-primary)"
                            >
                              {item.taskTitle}
                            </button>
                            <Badge variant={itemStatusVariant(item.status)}>{STATUS_LABELS[item.status]}</Badge>
                            {item.autoAssigned && (
                              <Badge variant="outline">
                                <Sparkles className="size-3" /> تخصیص خودکار
                              </Badge>
                            )}
                            {item.lateByMinutes > 0 && (
                              <Badge variant="danger">{formatMinutes(item.lateByMinutes)} تأخیر</Badge>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] text-(--color-muted)">
                            {item.assigneeName || "بدون مسئول"} · {formatMinutes(item.durationMinutes)}
                            {item.deadline ? ` · مهلت: ${formatJalaliDate(item.deadline)}` : ""}
                          </p>
                          {item.warnings.length > 0 && (
                            <p className="mt-1 text-[11px] text-amber-700">
                              {item.warnings.map((warning) => warning.message).join(" · ")}
                            </p>
                          )}
                        </div>

                        <div className="text-[11px] text-(--color-muted) sm:text-left">
                          <p className="font-medium text-(--color-text)">
                            {item.scheduledStart && item.scheduledEnd
                              ? `${formatJalaliDateTime(item.scheduledStart)} تا ${formatJalaliDateTime(item.scheduledEnd)}`
                              : item.reason || "—"}
                          </p>
                          {item.previousStart && (
                            <p className="mt-0.5 text-slate-400">قبل: {formatJalaliDateTime(item.previousStart)}</p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </Card>
              </>
            )}
          </div>
        </div>
      )}

      {settings && (
        <ScheduleSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          settings={settings}
          onSaved={(updated) => {
            queryClient.setQueryData(["scheduling-settings"], { settings: updated });
            setAutoAssignOverride(null);
            setAllowOvertimeOverride(null);
          }}
        />
      )}
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: "primary" | "danger" }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3">
      <p className="text-[10px] text-slate-400">{label}</p>
      <p
        className={`mt-1 text-sm font-extrabold ${
          tone === "primary"
            ? "text-(--color-primary)"
            : tone === "danger"
              ? "text-(--color-danger)"
              : "text-(--color-text)"
        }`}
      >
        {value}
      </p>
    </div>
  );
}
