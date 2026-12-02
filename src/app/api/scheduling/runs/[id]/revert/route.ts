import { NextRequest } from "next/server";
import { requireWorkspaceContext } from "@/lib/auth/context";
import { assertCan } from "@/lib/permissions";
import { ok, handleApiError } from "@/lib/api-response";
import { revertScheduleRun } from "@/server/scheduling";

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { workspace, role, user } = await requireWorkspaceContext();
    assertCan(role, "schedule.manage");

    const result = await revertScheduleRun(workspace.id, id, user.id, user.name);
    return ok(result);
  } catch (error) {
    return handleApiError(error);
  }
}
