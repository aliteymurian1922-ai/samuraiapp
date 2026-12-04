import { requireWorkspaceContext } from "@/lib/auth/context";
import { assertCan } from "@/lib/permissions";
import { ok, handleApiError } from "@/lib/api-response";
import { listScheduleRuns } from "@/server/scheduling";

export async function GET() {
  try {
    const { workspace, role } = await requireWorkspaceContext();
    assertCan(role, "schedule.view");

    const runs = await listScheduleRuns(workspace.id);
    return ok({ runs });
  } catch (error) {
    return handleApiError(error);
  }
}
