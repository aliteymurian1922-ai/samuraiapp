import "server-only";

import { db } from "@/db";
import { users } from "@/db/schema";
import { eq } from "drizzle-orm";
import { hashPassword } from "@/lib/auth/password";
import { ApiError } from "@/lib/api-response";

export type UserProfileInput = {
  name?: string;
  locale?: string;
  timezone?: string;
  avatarColor?: string;
};

export async function updateUserProfile(
  userId: string,
  input: UserProfileInput,
) {
  const updateFields: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length < 2 || name.length > 120) {
      throw new ApiError("نام باید بین ۲ تا ۱۲۰ کاراکتر باشد.", 422);
    }
    updateFields.name = name;
  }
  if (input.locale !== undefined) {
    updateFields.locale = input.locale;
  }
  if (input.timezone !== undefined) {
    updateFields.timezone = input.timezone;
  }
  if (input.avatarColor !== undefined) {
    updateFields.avatarColor = input.avatarColor;
  }

  if (Object.keys(updateFields).length === 0) {
    throw new ApiError("هیچ فیلدی برای به‌روزرسانی ارسال نشده است.", 422);
  }

  updateFields.updatedAt = new Date();

  const [updated] = await db
    .update(users)
    .set(updateFields)
    .where(eq(users.id, userId))
    .returning({ id: users.id, name: users.name, email: users.email, locale: users.locale, timezone: users.timezone, avatarColor: users.avatarColor });

  if (!updated) {
    throw new ApiError("کاربر یافت نشد.", 404);
  }

  return updated;
}

export type UserProfileOutput = Awaited<ReturnType<typeof updateUserProfile>>;
