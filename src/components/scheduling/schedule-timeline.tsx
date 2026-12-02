"use client";

import { useMemo } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { getLocalDayInfo } from "@/lib/scheduling/calendar";
import { toPersianDigits } from "@/lib/utils";

export type ScheduleTimelineItem = {
  taskId: string;
  taskTitle: string;
  status: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  assigneeName: string | null;
  lateByMinutes: number;
};

type Props = {
  items: ScheduleTimelineItem[];
  timeZone: string;
  onTaskClick: (taskId: string) => void;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const CELL_WIDTH = 34;
const LABEL_WIDTH = 220;

function dayNumber(date: Date, timeZone: string): number {
  const [year, month, day] = getLocalDayInfo(date, timeZone).dayKey.split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
}

function dayDate(dayNumber: number): Date {
  return new Date(dayNumber * DAY_MS);
}

export function ScheduleTimeline({ items, timeZone, onTaskClick }: Props) {
  const model = useMemo(() => {
    const dated = items
      .filter(
        (item) =>
          (item.status === "scheduled" || item.status === "pinned") &&
          item.scheduledStart &&
          item.scheduledEnd,
      )
      .map((item) => {
        const start = new Date(item.scheduledStart!);
        // A slot that ends exactly at midnight belongs to the previous day.
        const end = new Date(new Date(item.scheduledEnd!).getTime() - 1);
        return { item, startDay: dayNumber(start, timeZone), endDay: dayNumber(end, timeZone) };
      });

    if (dated.length === 0) return null;

    const today = dayNumber(new Date(), timeZone);
    const start = Math.min(today, ...dated.map((entry) => entry.startDay)) - 1;
    const end = Math.max(today, ...dated.map((entry) => entry.endDay)) + 2;
    const days = Array.from({ length: end - start + 1 }, (_, index) => start + index);

    return { dated, start, end, days, today };
  }, [items, timeZone]);

  if (!model) {
    return (
      <EmptyState
        title="خط زمانی خالی است"
        description="هیچ وظیفه‌ای در این پیشنهاد زمان‌بندی نشده است."
      />
    );
  }

  const timelineWidth = model.days.length * CELL_WIDTH;
  const todayIndex = model.today - model.start;

  return (
    <div className="overflow-hidden rounded-2xl border border-(--color-border) bg-white">
      <div className="overflow-x-auto">
        <div style={{ minWidth: LABEL_WIDTH + timelineWidth }}>
          <div className="sticky top-0 z-10 flex border-b border-(--color-border) bg-white">
            <div
              className="sticky right-0 z-20 shrink-0 border-l border-(--color-border) bg-white px-4 py-3"
              style={{ width: LABEL_WIDTH }}
            >
              <p className="text-xs font-bold text-(--color-text)">وظیفه</p>
              <p className="mt-0.5 text-[10px] text-(--color-muted)">بازه زمانی پیشنهادی</p>
            </div>

            <div className="relative flex shrink-0" style={{ width: timelineWidth }}>
              {model.days.map((day, index) => {
                const date = dayDate(day);
                const isToday = index === todayIndex;
                const isFriday = date.getUTCDay() === 5;
                return (
                  <div
                    key={day}
                    className={`shrink-0 border-l border-slate-100 px-1 py-2 text-center ${
                      isToday ? "bg-indigo-50" : isFriday ? "bg-slate-50" : ""
                    }`}
                    style={{ width: CELL_WIDTH }}
                  >
                    <p className={`text-[9px] ${isToday ? "font-bold text-(--color-primary)" : "text-slate-400"}`}>
                      {toPersianDigits(date.getUTCDate())}
                    </p>
                    <p className="text-[8px] text-slate-300">
                      {date.toLocaleDateString("fa-IR", { month: "short", timeZone: "UTC" })}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="relative">
            {todayIndex >= 0 && todayIndex < model.days.length && (
              <div
                className="pointer-events-none absolute bottom-0 top-0 z-[5] w-px bg-(--color-danger)/45"
                style={{ right: LABEL_WIDTH + todayIndex * CELL_WIDTH + CELL_WIDTH / 2 }}
                aria-hidden="true"
              />
            )}

            {model.dated.map(({ item, startDay, endDay }) => {
              const startIndex = Math.max(0, startDay - model.start);
              const endIndex = Math.min(model.days.length - 1, endDay - model.start);
              const span = Math.max(1, endIndex - startIndex + 1);
              const isLate = item.lateByMinutes > 0;
              const barColor =
                item.status === "pinned"
                  ? "bg-slate-500"
                  : isLate
                    ? "bg-(--color-danger)"
                    : "bg-(--color-primary)";

              return (
                <div key={item.taskId} className="flex min-h-14 border-b border-slate-100 last:border-b-0">
                  <button
                    type="button"
                    onClick={() => onTaskClick(item.taskId)}
                    className="sticky right-0 z-10 flex shrink-0 items-center gap-2 border-l border-(--color-border) bg-white px-4 py-2.5 text-right transition hover:bg-slate-50"
                    style={{ width: LABEL_WIDTH }}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] font-semibold text-(--color-text)">
                        {item.taskTitle}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-(--color-muted)">
                        {item.assigneeName || "بدون مسئول"}
                        {item.status === "pinned" ? " · تثبیت‌شده" : ""}
                      </span>
                    </span>
                  </button>

                  <div
                    className="relative shrink-0"
                    style={{
                      width: timelineWidth,
                      backgroundImage:
                        "repeating-linear-gradient(to left, transparent 0, transparent 33px, rgba(226,232,240,.65) 33px, rgba(226,232,240,.65) 34px)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onTaskClick(item.taskId)}
                      className={`absolute top-1/2 flex h-6 -translate-y-1/2 items-center overflow-hidden rounded-lg px-2 text-[10px] font-semibold text-white shadow-sm transition hover:brightness-95 ${barColor}`}
                      style={{
                        right: startIndex * CELL_WIDTH + 3,
                        width: Math.max(28, span * CELL_WIDTH - 6),
                      }}
                      title={item.taskTitle}
                    >
                      <span className="truncate">{item.taskTitle}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-(--color-border) bg-slate-50 px-4 py-2 text-[10px] text-(--color-muted)">
        <span className="flex items-center gap-1.5">
          <i className="size-2 rounded-full bg-(--color-primary)" /> زمان‌بندی‌شده
        </span>
        <span className="flex items-center gap-1.5">
          <i className="size-2 rounded-full bg-slate-500" /> تثبیت‌شده
        </span>
        <span className="flex items-center gap-1.5">
          <i className="size-2 rounded-full bg-(--color-danger)" /> بعد از مهلت
        </span>
        <span className="mr-auto">خط قرمز باریک: امروز</span>
      </div>
    </div>
  );
}
