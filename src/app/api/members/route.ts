import { NextRequest } from "next/server";
import { requireWorkspaceContext } from "@/lib/auth/context";
import { listWorkspaceMembers } from "@/server/members";
import { createInvitation } from "@/server/invitations";
import { getApplicationUrl, sendInvitationEmail } from "@/server/email";
import { inviteMemberSchema } from "@/lib/validation/workspace";
import { assertCan } from "@/lib/permissions";
import { ok, handleApiError } from "@/lib/api-response";

export async function GET() {
  try {
    const { workspace } = await requireWorkspaceContext();
    const members = await listWorkspaceMembers(workspace.id);
    return ok({ members });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { workspace, role, user } = await requireWorkspaceContext();
    assertCan(role, "members.invite");

    const input = inviteMemberSchema.parse(await req.json());

    const { rawToken, ...invitation } = await createInvitation({
      workspaceId: workspace.id,
      email: input.email,
      role: input.role,
      inviterId: user.id,
      inviterName: user.name,
      workspaceName: workspace.name,
    });

    // Send invitation email if transactional email is configured.
    // Never reveal whether the email exists in the system.
    const appUrl = getApplicationUrl(req.nextUrl.origin);
    const acceptUrl = appUrl ? `${appUrl}/accept-invitation?token=${rawToken}` : null;

    if (acceptUrl) {
      await sendInvitationEmail({
        to: input.email,
        name: input.email, // use email as fallback name since we don't know if user exists
        workspaceName: workspace.name,
        inviterName: user.name,
        role: input.role,
        acceptUrl,
      });
    }

    return ok({ invitation }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
