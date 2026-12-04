import { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { getUserWorkspaces } from "@/lib/auth/context";
import { ok, handleApiError, ApiError } from "@/lib/api-response";
import { updateUserProfile } from "@/server/users";
import { z } from "zod";

const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    locale: z.string().trim().min(2).max(10).optional(),
    timezone: z.string().trim().min(1).max(60).optional(),
    avatarColor: z.string().trim().max(20).optional(),
  })
  .refine(
    (data) => Object.keys(data).length > 0,
    "هیچ فیلدی برای به‌روزرسانی ارسال نشده است.",
  );

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return ok({ user: null, workspaces: [] });
    const workspaces = await getUserWorkspaces(user.id);
    return ok({ user, workspaces });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) throw new ApiError("لطفاً ابتدا وارد حساب کاربری خود شوید.", 401);

    const input = updateProfileSchema.parse(await req.json());

    const updated = await updateUserProfile(user.id, {
      name: input.name,
      locale: input.locale,
      timezone: input.timezone,
      avatarColor: input.avatarColor,
    });

    return ok({ user: updated });
  } catch (error) {
    return handleApiError(error);
  }
}
