import { NextRequest } from "next/server";
import { requireWorkspaceContext } from "@/lib/auth/context";
import { assertCan } from "@/lib/permissions";
import { ok, handleApiError } from "@/lib/api-response";
import { schedulingSettingsSchema } from "@/lib/validation/scheduling";
import { getSchedulingSettings, upsertSchedulingSettings } from "@/server/scheduling";
import { logAudit } from "@/server/activity";

export async function GET() {
  try {
    const { workspace, role } = await requireWorkspaceContext();
    assertCan(role, "schedule.view");

    const settings = await getSchedulingSettings(workspace.id);
    return ok({ settings });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { workspace, role, user } = await requireWorkspaceContext();
    assertCan(role, "schedule.manage");

    const input = schedulingSettingsSchema.parse(await req.json());
    const settings = await upsertSchedulingSettings(workspace.id, input);

    await logAudit({
      workspaceId: workspace.id,
      actorId: user.id,
      action: "scheduling.settings.updated",
      entityType: "workspace",
      entityId: workspace.id,
    });

    return ok({ settings });
  } catch (error) {
    return handleApiError(error);
  }
}
