import { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { acceptInvitation } from "@/server/invitations";
import { ok, handleApiError } from "@/lib/api-response";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await params;

    // Optional: user can be logged in or not. If not logged in, invitation
    // is marked as used and they must register first.
    const user = await getCurrentUser();
    const userId = user?.id ?? null;

    const result = await acceptInvitation(token, userId);

    return ok(result);
  } catch (error) {
    return handleApiError(error);
  }
}
