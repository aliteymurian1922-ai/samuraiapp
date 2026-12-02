import { NextRequest } from "next/server";
import { requireWorkspaceContext } from "@/lib/auth/context";
import { assertCan } from "@/lib/permissions";
import { ok, handleApiError } from "@/lib/api-response";
import { schedulePreviewSchema } from "@/lib/validation/scheduling";
import { createScheduleProposal } from "@/server/scheduling";

export async function POST(req: NextRequest) {
  try {
    const { workspace, role, user } = await requireWorkspaceContext();
    assertCan(role, "schedule.manage");

    const input = schedulePreviewSchema.parse(await req.json());
    const run = await createScheduleProposal(workspace.id, user.id, input);

    return ok({ run }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
