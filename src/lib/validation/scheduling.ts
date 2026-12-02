import { z } from "zod";
import { isValidTimeZone } from "@/lib/scheduling/timezone";

const timeWindowSchema = z
  .object({
    startMinute: z.number().int().min(0).max(1440),
    endMinute: z.number().int().min(0).max(1440),
  })
  .refine((window) => window.endMinute > window.startMinute, {
    message: "پایان بازه کاری باید بعد از شروع آن باشد.",
  });

const workingDaySchema = z.object({
  weekday: z.number().int().min(0).max(6),
  windows: z.array(timeWindowSchema).max(6),
});

export const schedulingSettingsSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .refine((value) => isValidTimeZone(value), "منطقه زمانی معتبر نیست."),
  workingDays: z.array(workingDaySchema).max(7),
  holidays: z
    .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "تاریخ تعطیلی باید به فرمت YYYY-MM-DD باشد."))
    .max(365),
  defaultTaskMinutes: z.number().int().min(5).max(2400),
  autoAssign: z.boolean(),
  allowOvertime: z.boolean(),
  horizonDays: z.number().int().min(7).max(365),
});

export type SchedulingSettingsInput = z.infer<typeof schedulingSettingsSchema>;

export const schedulePreviewSchema = z.object({
  projectId: z.string().uuid().optional().nullable(),
  autoAssign: z.boolean().optional(),
  allowOvertime: z.boolean().optional(),
  ordering: z.enum(["priority", "deadline", "shortest"]).optional(),
  horizonDays: z.number().int().min(7).max(365).optional(),
  startFrom: z.string().datetime().optional(),
});

export type SchedulePreviewInput = z.infer<typeof schedulePreviewSchema>;
