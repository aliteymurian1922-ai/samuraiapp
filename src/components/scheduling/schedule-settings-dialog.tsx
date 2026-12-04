"use client";

import { useState } from "react";
import { toast } from "sonner";
import { api, ClientApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  DEFAULT_SCHEDULING_SETTINGS,
  WEEKDAY_LABELS_FA,
  minutesToTime,
  timeToMinutes,
  type SchedulingSettings,
  type WorkingDay,
} from "@/lib/scheduling/calendar";

type WindowDraft = { start: string; end: string };
type DayDraft = { weekday: number; enabled: boolean; windows: WindowDraft[] };

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: SchedulingSettings;
  onSaved: (settings: SchedulingSettings) => void;
};

const TIMEZONE_OPTIONS = [
  { value: "Asia/Tehran", label: "تهران (Asia/Tehran)" },
  { value: "Europe/Istanbul", label: "استانبول (Europe/Istanbul)" },
  { value: "Europe/London", label: "لندن (Europe/London)" },
  { value: "Europe/Berlin", label: "برلین (Europe/Berlin)" },
  { value: "America/New_York", label: "نیویورک (America/New_York)" },
  { value: "America/Los_Angeles", label: "لس‌آنجلس (America/Los_Angeles)" },
  { value: "Asia/Dubai", label: "دبی (Asia/Dubai)" },
  { value: "Asia/Tokyo", label: "توکیو (Asia/Tokyo)" },
  { value: "UTC", label: "جهانی (UTC)" },
];

/** 15-minute steps from 00:00 to 24:00. */
const TIME_OPTIONS = Array.from({ length: 97 }, (_, index) => minutesToTime(index * 15));

/** Persian week order: Saturday … Friday. */
const WEEKDAY_ORDER = [6, 0, 1, 2, 3, 4, 5];

function toDraft(settings: SchedulingSettings): DayDraft[] {
  const byWeekday = new Map(settings.workingDays.map((day) => [day.weekday, day]));
  return WEEKDAY_ORDER.map((weekday) => {
    const day = byWeekday.get(weekday);
    return {
      weekday,
      enabled: Boolean(day && day.windows.length > 0),
      windows: (day?.windows ?? []).map((window) => ({
        start: minutesToTime(window.startMinute),
        end: minutesToTime(window.endMinute),
      })),
    };
  });
}

export function ScheduleSettingsDialog({ open, onOpenChange, settings, onSaved }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl"
        title="تنظیمات تقویم کاری"
        description="این تقویم مشخص می‌کند موتور زمان‌بندی چه روزها و ساعاتی را برای انجام وظایف در نظر بگیرد."
      >
        {/* Mounted only while the dialog is open, so the draft always starts from the latest settings. */}
        <SettingsForm settings={settings} onSaved={onSaved} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function SettingsForm({
  settings,
  onSaved,
  onClose,
}: {
  settings: SchedulingSettings;
  onSaved: (settings: SchedulingSettings) => void;
  onClose: () => void;
}) {
  const [timezone, setTimezone] = useState(settings.timezone);
  const [days, setDays] = useState<DayDraft[]>(() => toDraft(settings));
  const [holidaysText, setHolidaysText] = useState(settings.holidays.join("\n"));
  const [defaultTaskMinutes, setDefaultTaskMinutes] = useState(settings.defaultTaskMinutes);
  const [horizonDays, setHorizonDays] = useState(settings.horizonDays);
  const [autoAssign, setAutoAssign] = useState(settings.autoAssign);
  const [allowOvertime, setAllowOvertime] = useState(settings.allowOvertime);
  const [saving, setSaving] = useState(false);

  const updateDay = (weekday: number, updater: (day: DayDraft) => DayDraft) => {
    setDays((current) => current.map((day) => (day.weekday === weekday ? updater(day) : day)));
  };

  const toggleDay = (weekday: number) => {
    updateDay(weekday, (day) => {
      const enabled = !day.enabled;
      return {
        ...day,
        enabled,
        windows: enabled && day.windows.length === 0 ? [{ start: "09:00", end: "13:00" }] : day.windows,
      };
    });
  };

  const updateWindow = (weekday: number, index: number, field: "start" | "end", value: string) => {
    updateDay(weekday, (day) => ({
      ...day,
      windows: day.windows.map((window, windowIndex) =>
        windowIndex === index ? { ...window, [field]: value } : window,
      ),
    }));
  };

  const addWindow = (weekday: number) => {
    updateDay(weekday, (day) => ({
      ...day,
      enabled: true,
      windows: [...day.windows, { start: "09:00", end: "13:00" }],
    }));
  };

  const removeWindow = (weekday: number, index: number) => {
    updateDay(weekday, (day) => {
      const windows = day.windows.filter((_, windowIndex) => windowIndex !== index);
      return { ...day, windows, enabled: windows.length > 0 };
    });
  };

  const resetToDefaults = () => {
    setTimezone(DEFAULT_SCHEDULING_SETTINGS.timezone);
    setDays(toDraft(DEFAULT_SCHEDULING_SETTINGS));
    setHolidaysText("");
    setDefaultTaskMinutes(DEFAULT_SCHEDULING_SETTINGS.defaultTaskMinutes);
    setHorizonDays(DEFAULT_SCHEDULING_SETTINGS.horizonDays);
    setAutoAssign(DEFAULT_SCHEDULING_SETTINGS.autoAssign);
    setAllowOvertime(DEFAULT_SCHEDULING_SETTINGS.allowOvertime);
  };

  const save = async () => {
    const workingDays: WorkingDay[] = [];

    for (const day of days) {
      if (!day.enabled) continue;
      if (day.windows.length === 0) {
        toast.error(`${WEEKDAY_LABELS_FA[day.weekday]} فعال است اما هیچ بازه‌ای ندارد.`);
        return;
      }

      const windows = [];
      for (const window of day.windows) {
        const startMinute = timeToMinutes(window.start);
        const endMinute = timeToMinutes(window.end);
        if (startMinute === null || endMinute === null || endMinute <= startMinute) {
          toast.error(`بازه‌های ${WEEKDAY_LABELS_FA[day.weekday]} معتبر نیستند.`);
          return;
        }
        windows.push({ startMinute, endMinute });
      }

      workingDays.push({ weekday: day.weekday, windows });
    }

    if (workingDays.length === 0) {
      toast.error("حداقل یک روز کاری باید فعال باشد.");
      return;
    }

    const holidays = [
      ...new Set(
        holidaysText
          .split(/[\n,،]+/)
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ].sort();

    setSaving(true);
    try {
      const response = await api.patch<{ settings: SchedulingSettings }>("/api/scheduling/settings", {
        timezone,
        workingDays,
        holidays,
        defaultTaskMinutes,
        autoAssign,
        allowOvertime,
        horizonDays,
      });
      toast.success("تنظیمات زمان‌بندی ذخیره شد.");
      onSaved(response.settings);
      onClose();
    } catch (error) {
      toast.error(error instanceof ClientApiError ? error.message : "ذخیره تنظیمات ناموفق بود.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block text-xs font-semibold text-(--color-text)">
          منطقه زمانی
          <select
            className="mt-1.5 h-10 w-full rounded-xl border border-(--color-border) bg-white px-3 text-sm"
            value={timezone}
            onChange={(event) => setTimezone(event.target.value)}
          >
            {TIMEZONE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
            {!TIMEZONE_OPTIONS.some((option) => option.value === timezone) && (
              <option value={timezone}>{timezone}</option>
            )}
          </select>
        </label>

        <label className="block text-xs font-semibold text-(--color-text)">
          مدت پیش‌فرض هر وظیفه (دقیقه)
          <Input
            className="mt-1.5"
            type="number"
            min={5}
            max={2400}
            value={defaultTaskMinutes}
            onChange={(event) => setDefaultTaskMinutes(Number(event.target.value) || 0)}
          />
        </label>

        <label className="block text-xs font-semibold text-(--color-text)">
          افق زمان‌بندی (روز)
          <Input
            className="mt-1.5"
            type="number"
            min={7}
            max={365}
            value={horizonDays}
            onChange={(event) => setHorizonDays(Number(event.target.value) || 0)}
          />
        </label>
      </div>

      <div className="space-y-2">
        <p className="text-xs font-semibold text-(--color-text)">روزها و ساعات کاری</p>
        <div className="divide-y divide-(--color-border) rounded-xl border border-(--color-border)">
          {days.map((day) => (
            <div key={day.weekday} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center">
              <label className="flex w-28 shrink-0 items-center gap-2 text-xs font-medium text-(--color-text)">
                <input
                  type="checkbox"
                  className="size-4 rounded border-slate-300"
                  checked={day.enabled}
                  onChange={() => toggleDay(day.weekday)}
                />
                {WEEKDAY_LABELS_FA[day.weekday]}
              </label>

              <div className="flex flex-1 flex-wrap items-center gap-2">
                {day.enabled ? (
                  day.windows.length === 0 ? (
                    <span className="text-[11px] text-(--color-danger)">بدون بازه — یک بازه اضافه کنید</span>
                  ) : (
                    day.windows.map((window, index) => (
                      <div key={index} className="flex items-center gap-1">
                        <select
                          className="h-8 rounded-lg border border-(--color-border) bg-white px-2 text-xs"
                          value={window.start}
                          onChange={(event) => updateWindow(day.weekday, index, "start", event.target.value)}
                        >
                          {TIME_OPTIONS.slice(0, -1).map((time) => (
                            <option key={time} value={time}>
                              {time}
                            </option>
                          ))}
                          {!TIME_OPTIONS.includes(window.start) && (
                            <option value={window.start}>{window.start}</option>
                          )}
                        </select>
                        <span className="text-xs text-slate-400">تا</span>
                        <select
                          className="h-8 rounded-lg border border-(--color-border) bg-white px-2 text-xs"
                          value={window.end}
                          onChange={(event) => updateWindow(day.weekday, index, "end", event.target.value)}
                        >
                          {TIME_OPTIONS.slice(1).map((time) => (
                            <option key={time} value={time}>
                              {time}
                            </option>
                          ))}
                          {!TIME_OPTIONS.includes(window.end) && <option value={window.end}>{window.end}</option>}
                        </select>
                        <button
                          type="button"
                          className="rounded-lg px-1.5 py-1 text-slate-400 hover:bg-slate-100 hover:text-(--color-danger)"
                          onClick={() => removeWindow(day.weekday, index)}
                          aria-label="حذف بازه"
                        >
                          ×
                        </button>
                      </div>
                    ))
                  )
                ) : (
                  <span className="text-[11px] text-slate-400">تعطیل</span>
                )}

                {day.enabled && day.windows.length < 4 && (
                  <button
                    type="button"
                    className="rounded-lg border border-dashed border-slate-300 px-2 py-1 text-[11px] text-(--color-muted) hover:border-(--color-primary) hover:text-(--color-primary)"
                    onClick={() => addWindow(day.weekday)}
                  >
                    + بازه
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      <label className="block text-xs font-semibold text-(--color-text)">
        روزهای تعطیل (هر خط یک تاریخ میلادی به شکل YYYY-MM-DD)
        <textarea
          className="mt-1.5 h-20 w-full rounded-xl border border-(--color-border) px-3 py-2 text-xs"
          dir="ltr"
          placeholder="2027-03-21"
          value={holidaysText}
          onChange={(event) => setHolidaysText(event.target.value)}
        />
      </label>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex items-start gap-2 rounded-xl border border-(--color-border) p-3 text-xs">
          <input
            type="checkbox"
            className="mt-0.5 size-4 rounded border-slate-300"
            checked={autoAssign}
            onChange={(event) => setAutoAssign(event.target.checked)}
          />
          <span>
            <span className="block font-semibold text-(--color-text)">تخصیص خودکار مسئول</span>
            <span className="text-[11px] text-(--color-muted)">
              وظایف بدون مسئول به کم‌بارترین عضوی که زودتر می‌تواند انجام دهد سپرده می‌شود.
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2 rounded-xl border border-(--color-border) p-3 text-xs">
          <input
            type="checkbox"
            className="mt-0.5 size-4 rounded border-slate-300"
            checked={allowOvertime}
            onChange={(event) => setAllowOvertime(event.target.checked)}
          />
          <span>
            <span className="block font-semibold text-(--color-text)">اجازه اضافه‌کاری</span>
            <span className="text-[11px] text-(--color-muted)">
              سقف هفتگی اعضا نادیده گرفته می‌شود، اما ساعات کاری روزانه حفظ می‌شود.
            </span>
          </span>
        </label>
      </div>

      <div className="flex items-center justify-between gap-2 pt-1">
        <button
          type="button"
          className="text-[11px] text-(--color-muted) underline-offset-4 hover:underline"
          onClick={resetToDefaults}
        >
          بازگردانی به حالت پیش‌فرض
        </button>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            انصراف
          </Button>
          <Button onClick={save} loading={saving}>
            ذخیره تنظیمات
          </Button>
        </div>
      </div>
    </div>
  );
}
