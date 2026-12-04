import "server-only";

import { randomBytes, createHash } from "crypto";
import { db } from "@/db";
import {
  invitationTokens,
  memberships,
  users,
  workspaces,
} from "@/db/schema";
import { and, eq, gt, isNull } from "drizzle-orm";
import { ApiError } from "@/lib/api-response";
import { logAudit } from "@/server/activity";
import { enforceRateLimit, getRequestIp } from "@/lib/security/rate-limit";
import type { NextRequest } from "next/server";

export type InvitationRole = "owner" | "admin" | "manager" | "member" | "viewer";

export type CreateInvitationInput = {
  workspaceId: string;
  email: string;
  role: InvitationRole;
  inviterId: string;
  inviterName: string;
  workspaceName: string;
};

export type InvitationRecord = {
  id: string;
  email: string;
  role: InvitationRole;
  expiresAt: Date;
  createdAt: Date;
};

/**
 * Generates a secure, single-use invitation token.
 */
function generateInvitationToken(): { raw: string; hash: string } {
  const raw = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(raw).digest("hex");
  return { raw, hash };
}

/**
 * Minimum role required to invite at a given target role.
 * Inviter cannot invite someone with a role higher than or equal to their own
 * (except owner can invite anyone, and no one can invite/modify owner).
 */
const INVITER_MIN_ROLE_FOR_TARGET: Record<InvitationRole, InvitationRole> = {
  owner: "owner", // only owner can invite owner (but owner membership is not changeable)
  admin: "admin",
  manager: "manager",
  member: "member",
  viewer: "member",
};

const ROLE_RANK: Record<InvitationRole, number> = {
  owner: 5,
  admin: 4,
  manager: 3,
  member: 2,
  viewer: 1,
};

/**
 * Rate limit key for invitation endpoints.
 */
async function rateLimitInvite(req: NextRequest | undefined, scope: string) {
  if (!req) return;
  const ip = getRequestIp(req);
  if (ip) {
    await enforceRateLimit({
      scope,
      identifier: ip,
      maxAttempts: 10,
      windowMs: 60 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
  }
}

/**
 * Creates a new team invitation. Idempotent: revokes any existing
 * unexpired, unused invitations for the same workspace+email+role.
 */
export async function createInvitation(
  input: CreateInvitationInput,
  req?: NextRequest,
) {
  await rateLimitInvite(req, "invite.create");

  const { raw, hash } = generateInvitationToken();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

  // Revoke any existing unexpired, unused invitations for same workspace+email+role
  await db
    .update(invitationTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(invitationTokens.workspaceId, input.workspaceId),
        eq(invitationTokens.email, input.email.toLowerCase()),
        eq(invitationTokens.role, input.role),
        isNull(invitationTokens.usedAt),
        isNull(invitationTokens.revokedAt),
        gt(invitationTokens.expiresAt, new Date()),
      ),
    );

  const [invitation] = await db
    .insert(invitationTokens)
    .values({
      workspaceId: input.workspaceId,
      email: input.email.toLowerCase(),
      role: input.role,
      tokenHash: hash,
      inviterId: input.inviterId,
      expiresAt,
    })
    .returning({
      id: invitationTokens.id,
      email: invitationTokens.email,
      role: invitationTokens.role,
      expiresAt: invitationTokens.expiresAt,
      createdAt: invitationTokens.createdAt,
    });

  await logAudit({
    workspaceId: input.workspaceId,
    actorId: input.inviterId,
    action: "member.invite.created",
    entityType: "invitation",
    entityId: invitation.id,
    metadata: { email: input.email, role: input.role },
  });

  return { ...invitation, rawToken: raw };
}

/**
 * Lists pending (unexpired, unused, unrevoked) invitations for a workspace.
 */
export async function listPendingInvitations(workspaceId: string) {
  return db
    .select({
      id: invitationTokens.id,
      email: invitationTokens.email,
      role: invitationTokens.role,
      expiresAt: invitationTokens.expiresAt,
      createdAt: invitationTokens.createdAt,
    })
    .from(invitationTokens)
    .where(
      and(
        eq(invitationTokens.workspaceId, workspaceId),
        isNull(invitationTokens.usedAt),
        isNull(invitationTokens.revokedAt),
        gt(invitationTokens.expiresAt, new Date()),
      ),
    )
    .orderBy(invitationTokens.createdAt);
}

/**
 * Revokes a pending invitation.
 */
export async function revokeInvitation(
  workspaceId: string,
  invitationId: string,
  actorId: string,
  req?: NextRequest,
) {
  await rateLimitInvite(req, "invite.revoke");

  const rows = await db
    .select()
    .from(invitationTokens)
    .where(
      and(
        eq(invitationTokens.id, invitationId),
        eq(invitationTokens.workspaceId, workspaceId),
        isNull(invitationTokens.usedAt),
        isNull(invitationTokens.revokedAt),
      ),
    )
    .limit(1);

  const invitation = rows[0];
  if (!invitation) {
    throw new ApiError("دعوت یافت نشد یا قبلاً استفاده/لغو شده است.", 404);
  }

  await db
    .update(invitationTokens)
    .set({ revokedAt: new Date() })
    .where(eq(invitationTokens.id, invitationId));

  await logAudit({
    workspaceId,
    actorId,
    action: "member.invite.revoked",
    entityType: "invitation",
    entityId: invitationId,
    metadata: { email: invitation.email },
  });

  return { success: true };
}

/**
 * Validates an invitation token and returns the invitation record if valid.
 * Does NOT mark the token as used. Does NOT reveal whether the email exists.
 */
export async function validateInvitationToken(token: string) {
  const tokenHash = createHash("sha256").update(token).digest("hex");

  const rows = await db
    .select({
      id: invitationTokens.id,
      email: invitationTokens.email,
      role: invitationTokens.role,
      workspaceId: invitationTokens.workspaceId,
      expiresAt: invitationTokens.expiresAt,
      usedAt: invitationTokens.usedAt,
      revokedAt: invitationTokens.revokedAt,
    })
    .from(invitationTokens)
    .where(
      and(
        eq(invitationTokens.tokenHash, tokenHash),
        isNull(invitationTokens.usedAt),
        isNull(invitationTokens.revokedAt),
        gt(invitationTokens.expiresAt, new Date()),
      ),
    )
    .limit(1);

  const invitation = rows[0];
  if (!invitation) {
    throw new ApiError("لینک دعوت نامعتبر یا منقضی شده است.", 400);
  }

  return invitation;
}

/**
 * Accepts an invitation atomically.
 *
 * - If userId is provided (logged in): marks token as used and adds user to
 *   workspace in a single transaction. Fails if user is already a member.
 * - If userId is null (anonymous): validates the token but does NOT consume it.
 *   Returns { added: false, requiresRegistration: true } so the client knows
 *   the user must register first, then call accept again with their userId.
 */
export async function acceptInvitation(
  token: string,
  userId: string | null,
  req?: NextRequest,
) {
  await rateLimitInvite(req, "invite.accept");

  const invitation = await validateInvitationToken(token);

  const workspace = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, invitation.workspaceId))
    .limit(1);

  if (!workspace[0]) {
    throw new ApiError("Workspace مورد نظر یافت نشد.", 404);
  }

  // If no user is logged in, do NOT consume the token. The user must register
  // first, then call accept again with their userId to claim the invitation.
  if (!userId) {
    return {
      added: false,
      requiresRegistration: true,
      email: invitation.email,
      role: invitation.role,
      workspace: workspace[0],
    };
  }

  // Existing user: add to workspace atomically
  const result = await db.transaction(async (tx) => {
    // Re-check token validity inside transaction (prevents race conditions)
    const tokenRows = await tx
      .select()
      .from(invitationTokens)
      .where(
        and(
          eq(invitationTokens.id, invitation.id),
          isNull(invitationTokens.usedAt),
          isNull(invitationTokens.revokedAt),
          gt(invitationTokens.expiresAt, new Date()),
        ),
      )
      .limit(1);

    if (!tokenRows[0]) {
      throw new ApiError("لینک دعوت نامaterials یا قبلاً استفاده شده است.", 400);
    }

    // Check if user is already a member of this workspace
    const existing = await tx
      .select()
      .from(memberships)
      .where(
        and(
          eq(memberships.workspaceId, invitation.workspaceId),
          eq(memberships.userId, userId),
        ),
      )
      .limit(1);

    if (existing[0]) {
      throw new ApiError("شما قبلاً عضو این Workspace هستید.", 409);
    }

    // Mark token as used
    await tx
      .update(invitationTokens)
      .set({ usedAt: new Date() })
      .where(eq(invitationTokens.id, invitation.id));

    // Add membership
    await tx.insert(memberships).values({
      workspaceId: invitation.workspaceId,
      userId,
      role: invitation.role,
    });

    return { success: true as const };
  });

  await logAudit({
    workspaceId: invitation.workspaceId,
    actorId: userId,
    action: "member.invite.accepted",
    entityType: "membership",
    metadata: { email: invitation.email, role: invitation.role },
  });

  return { added: true, workspace: workspace[0] };
}
