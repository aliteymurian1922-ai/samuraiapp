"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ClientApiError } from "@/lib/api-client";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useForm } from "react-hook-form";
import * as z from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Save, Mail, Globe, User, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";

const LOCALES = [
  { value: "fa", label: "فارسی" },
  { value: "en", label: "English" },
] as const;

const TIMEZONES = [
  { value: "Asia/Tehran", label: "تهران (GMT+3:30)" },
  { value: "UTC", label: "UTC" },
] as const;

const AVATAR_COLORS = [
  "#4f46e5",
  "#ec4899",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#06b6d4",
  "#84cc16",
] as const;

const profileSchema = z.object({
  name: z.string().trim().min(2, "نام باید حداقل ۲ کاراکتر باشد.").max(120),
  locale: z.enum(["fa", "en"]),
  timezone: z.enum(["Asia/Tehran", "UTC"]),
  avatarColor: z.string(),
});

type ProfileFormValues = z.infer<typeof profileSchema>;

type UserProfile = {
  id: string;
  name: string;
  email: string;
  locale: string;
  timezone: string;
  avatarColor: string | null;
};

type WorkspaceSummary = {
  id: string;
  name: string;
  slug: string;
  role: string;
  logoColor: string | null;
};

type MeResponse = {
  user: UserProfile | null;
  workspaces: WorkspaceSummary[];
};

type EmailConfigStatus = {
  configured: boolean;
};

export default function SettingsPage() {
  const [isSaving, setIsSaving] = useState(false);
  const [emailConfigured, setEmailConfigured] = useState<boolean | null>(null);

  const {
    data: me,
    isLoading,
    refetch,
  } = useQuery<MeResponse>({
    queryKey: ["me"],
    queryFn: async () => {
      const res = await api.get<MeResponse>("/api/auth/me");
      return res;
    },
  });

  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
    reset,
    setValue,
    watch,
  } = useForm<ProfileFormValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      name: "",
      locale: "fa",
      timezone: "Asia/Tehran",
      avatarColor: "#4f46e5",
    },
  });

  const user = me?.user;
  const activeWorkspace = me?.workspaces?.[0];

  useEffect(() => {
    if (user) {
      reset({
        name: user.name,
        locale: (user.locale as "fa" | "en") ?? "fa",
        timezone: (user.timezone as "Asia/Tehran" | "UTC") ?? "Asia/Tehran",
        avatarColor: user.avatarColor ?? "#4f46e5",
      });
    }
  }, [user, reset]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/settings/email-status", {
          headers: { Accept: "application/json" },
        });
        if (res.ok) {
          const data = (await res.json()) as EmailConfigStatus;
          setEmailConfigured(data.configured ?? false);
        } else {
          setEmailConfigured(false);
        }
      } catch {
        setEmailConfigured(false);
      }
    })();
  }, []);

  async function onSubmit(values: ProfileFormValues) {
    setIsSaving(true);
    try {
      await api.patch<{ user: UserProfile }>("/api/auth/me", {
        name: values.name,
        locale: values.locale,
        timezone: values.timezone,
        avatarColor: values.avatarColor,
      });
      toast.success("پروفایل با موفقیت به‌روزرسانی شد.");
      await refetch();
    } catch (error) {
      toast.error(
        error instanceof ClientApiError
          ? error.message
          : "خطا در به‌روزرسانی پروفایل.",
      );
    } finally {
      setIsSaving(false);
    }
  }

  if (isLoading || !user) {
    return (
      <div className="mx-auto max-w-2xl space-y-6 py-8">
        <div className="flex flex-col items-center justify-center min-h-[300px]">
          <div className="animate-pulse flex size-12 items-center justify-center rounded-full bg-(--color-primary-soft) text-(--color-primary)">
            <User className="size-6" />
          </div>
          <p className="mt-4 text-sm text-(--color-muted)">بارگذاری تنظیمات...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6 py-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold">تنظیمات</h1>
          <p className="text-xs text-(--color-muted)">
            شخصی‌سازی حساب کاربری و ترجیحات شما
          </p>
        </div>
      </div>

      {/* Account */}
      <Card>
        <div className="flex items-center gap-2 mb-4">
          <User className="size-4 text-(--color-primary)" />
          <h2 className="text-sm font-semibold">حساب کاربری</h2>
        </div>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="name">نام کامل</Label>
              <Input
                id="name"
                {...register("name")}
                placeholder="نام و نام خانوادگی"
                autoComplete="name"
              />
              {errors.name && (
                <p className="mt-1 text-xs text-(--color-danger)">
                  {errors.name.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label>زبان</Label>
              <Select {...register("locale")} onValueChange={(value) => undefined}>
                <SelectTrigger className="w-40">
                  <SelectValue placeholder="انتخاب زبان" />
                </SelectTrigger>
                <SelectContent>
                  {LOCALES.map((l) => (
                    <SelectItem key={l.value} value={l.value}>
                      {l.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.locale && (
                <p className="mt-1 text-xs text-(--color-danger)">
                  {errors.locale.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label>منطقه زمانی</Label>
              <Select {...register("timezone")} onValueChange={(value) => undefined}>
                <SelectTrigger className="w-48">
                  <SelectValue placeholder="انتخاب منطقه زمانی" />
                </SelectTrigger>
                <SelectContent>
                  {TIMEZONES.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.timezone && (
                <p className="mt-1 text-xs text-(--color-danger)">
                  {errors.timezone.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label>رنگ نماد کاربر</Label>
              <div className="flex flex-wrap gap-2">
                {AVATAR_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => {
                      setValue("avatarColor", color);
                    }}
                    className={cn(
                      "size-8 rounded-full border ring-offset-2 focus:outline-none focus:ring-2 focus:ring-(--color-ring) transition-all",
                      watch("avatarColor") === color
                        ? "ring-(--color-primary) scale-110"
                        : "border-(--color-border) hover:bg-slate-100",
                    )}
                    style={{ backgroundColor: color }}
                    aria-label={color}
                  />
                ))}
              </div>
              {errors.avatarColor && (
                <p className="mt-1 text-xs text-(--color-danger)">
                  {errors.avatarColor.message}
                </p>
              )}
            </div>
          </div>
          <Button
            type="submit"
            className="w-full"
            loading={isSaving}
            disabled={!isDirty}
          >
            <Save className="mr-2 size-4" /> ذخیره تغییرات
          </Button>
        </form>
      </Card>

      {/* Workspace info (read-only) */}
      <Card>
        <div className="flex items-center gap-2 mb-4">
          <ShieldCheck className="size-4 text-(--color-primary)" />
          <h2 className="text-sm font-semibold">اطلاعات Workspace</h2>
        </div>
        <div className="space-y-3">
          {activeWorkspace ? (
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-(--color-muted)">نام Workspace</span>
                <span className="font-medium">{activeWorkspace.name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-(--color-muted)">نقش شما</span>
                <span className="font-medium capitalize text-(--color-primary)">
                  {activeWorkspace.role}
                </span>
              </div>
            </div>
          ) : (
            <p className="text-xs text-(--color-muted)">Workspace یافت نشد.</p>
          )}
          <p className="text-xs text-(--color-muted)">
            تغییر نام Workspace و تنظیمات تیمی در نسخه آتی اضافه می‌شود.
          </p>
        </div>
      </Card>

      {/* Notifications */}
      <Card>
        <div className="flex items-center gap-2 mb-4">
          <Mail className="size-4 text-(--color-primary)" />
          <h2 className="text-sm font-semibold">ترجیحات اعلان</h2>
        </div>
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-medium">اعلان ایمیلی</h3>
              <p className="text-xs text-(--color-muted)">
                دریافت اعلان‌های مهم از طریق ایمیل
              </p>
            </div>
            <Switch
              checked={emailConfigured === true}
              onCheckedChange={() => {}}
              disabled={emailConfigured === false}
            />
          </div>
          {emailConfigured === null ? (
            <p className="text-xs text-(--color-muted) italic">
              بررسی تنظیمات ایمیل…
            </p>
          ) : emailConfigured === false ? (
            <p className="text-xs text-(--color-danger)">
              سرویس ایمیل تراکنشی تنظیم نشده است. اعلان ایمیلی غیرفعال است.
            </p>
          ) : (
            <p className="text-xs text-(--color-success)">
              اعلان ایمیلی فعال است.
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}
