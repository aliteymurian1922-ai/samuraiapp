import { NextRequest } from "next/server";
import { requireWorkspaceContext } from "@/lib/auth/context";
import { assertCan } from "@/lib/permissions";
import { ok, handleApiError, NotFoundError } from "@/lib/api-response";
import { discardScheduleRun, getScheduleRun } from "@/server/scheduling";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { workspace, role } = await requireWorkspaceContext();
    assertCan(role, "schedule.view");

    const run = await getScheduleRun(workspace.id, id);
    if (!run) throw new NotFoundError("پیشنهاد زمان‌بندی یافت نشد.");

    return ok({ run });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { workspace, role } = await requireWorkspaceContext();
    assertCan(role, "schedule.manage");

    const result = await discardScheduleRun(workspace.id, id);
    return ok(result);
  } catch (error) {
    return handleApiError(error);
  }
}
