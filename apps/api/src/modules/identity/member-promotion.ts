import { Prisma, User, UserRole as PrismaUserRole } from "@prisma/client";
import { UserRole } from "@daih/types";
import { Sentry } from "../../config/observability.js";
import { sessionService } from "./session.service.js";
import { UserSummaryDTO } from "./identity.types.js";

/** Staff setup links live one hour, the same as staff invites. */
export const SETUP_LINK_TTL_MS = 60 * 60 * 1000;

export const MEMBER_PROMOTED_AUDIT_ACTION = "MEMBER_PROMOTED_TO_STAFF";

type PromotionCandidate = Pick<
  User,
  "id" | "role" | "deactivatedAt" | "isVerified"
>;

export interface PromotionInput {
  memberId: string;
  role: UserRole;
  actorId: string;
  setupUrl: string;
  setupTokenHash: string;
}

export interface PromotionResult {
  user: User;
  revokedSessionIds: string[];
}

class PromotionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

/**
 * Fast, friendly refusal before any write. The transaction re-checks the
 * same conditions atomically, so this is for clear messages, not safety.
 */
export function assertPromotableMember(
  user: PromotionCandidate | null,
): asserts user is PromotionCandidate {
  if (!user) {
    throw new PromotionError("USER_NOT_FOUND", "User not found", 404);
  }
  if (user.role !== PrismaUserRole.CUSTOMER) {
    throw new PromotionError(
      "NOT_A_MEMBER",
      "This account is already a staff account; change its role on the Staff page instead",
      409,
    );
  }
  if (user.deactivatedAt) {
    throw new PromotionError(
      "ACCOUNT_DEACTIVATED",
      "This member account is deactivated; reactivate it before giving it staff access",
      409,
    );
  }
  if (!user.isVerified) {
    throw new PromotionError(
      "EMAIL_NOT_VERIFIED",
      "This member has not verified their email yet; the staff setup link would go to an unconfirmed address",
      409,
    );
  }
}

/**
 * Every write of a promotion, for use inside one prisma transaction.
 * The role change only applies if the account is still an active, verified
 * member, so a concurrent promotion or deactivation makes it fail (409)
 * and the whole transaction rolls back.
 */
export async function applyPromotion(
  tx: Prisma.TransactionClient,
  input: PromotionInput,
): Promise<PromotionResult> {
  const user = await switchRoleIfStillMember(tx, input);
  await issueSetupLink(tx, user, input);
  const revokedSessionIds = await revokeSessions(tx, user.id);
  await tx.auditLog.create({
    data: {
      userId: input.actorId,
      action: MEMBER_PROMOTED_AUDIT_ACTION,
      entityType: "User",
      entityId: user.id,
      metadata: {
        fromRole: UserRole.CUSTOMER,
        toRole: input.role,
        sessionsRevoked: revokedSessionIds.length,
      },
    },
  });
  return { user, revokedSessionIds };
}

async function switchRoleIfStillMember(
  tx: Prisma.TransactionClient,
  input: PromotionInput,
): Promise<User> {
  const { count } = await tx.user.updateMany({
    where: {
      id: input.memberId,
      role: PrismaUserRole.CUSTOMER,
      deactivatedAt: null,
      isVerified: true,
    },
    // Member MFA is cleared so the person enrols fresh at first staff sign-in.
    data: {
      role: input.role as PrismaUserRole,
      mfaEnabled: false,
      mfaMethod: null,
      mfaSecret: null,
    },
  });
  if (count !== 1) {
    throw new PromotionError(
      "PROMOTION_CONFLICT",
      "This account changed while you were promoting it. Reload and try again.",
      409,
    );
  }
  const user = await tx.user.findUnique({ where: { id: input.memberId } });
  if (!user) {
    throw new PromotionError("USER_NOT_FOUND", "User not found", 404);
  }
  return user;
}

async function issueSetupLink(
  tx: Prisma.TransactionClient,
  user: User,
  input: PromotionInput,
): Promise<void> {
  await tx.passwordResetToken.updateMany({
    where: { userId: user.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  await tx.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash: input.setupTokenHash,
      expiresAt: new Date(Date.now() + SETUP_LINK_TTL_MS),
    },
  });
  await tx.outboxEvent.create({
    data: {
      eventType: "identity.staff_user_created",
      aggregateType: "User",
      aggregateId: user.id,
      payload: {
        userId: user.id,
        email: user.email,
        firstName: user.firstName,
        role: user.role,
        clientId: user.clientId,
        setupUrl: input.setupUrl,
      },
    },
  });
}

export async function revokeSessions(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<string[]> {
  const active = await tx.authSession.findMany({
    where: { userId, isRevoked: false },
    select: { id: true },
  });
  await tx.authSession.updateMany({
    where: { userId, isRevoked: false },
    data: { isRevoked: true, lastUsedAt: new Date() },
  });
  return active.map((session) => session.id);
}

/**
 * Marks the already-revoked sessions as revoked in the Redis cache. The
 * database is the source of truth (revoked in the transaction), so a cache
 * failure is reported but does not undo or fail the promotion.
 */
export async function evictRevokedSessions(
  userId: string,
  sessionIds: readonly string[],
): Promise<void> {
  for (const sessionId of sessionIds) {
    try {
      await sessionService.markSessionRevokedInCache(sessionId);
    } catch (error) {
      console.error(
        `[member-promotion] cache eviction failed for session ${sessionId} of user ${userId}`,
        error,
      );
      Sentry.captureException(error, {
        tags: { area: "member-promotion" },
        extra: { userId, sessionId },
      });
    }
  }
}

export function toUserSummary(user: User): UserSummaryDTO {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    phoneNumber: user.phoneNumber ?? undefined,
    avatarUrl: user.avatarUrl ?? null,
    birthday: user.birthday ? String(user.birthday) : null,
    clientId: user.clientId,
    role: user.role as UserRole,
    isVerified: user.isVerified,
    createdAt: user.createdAt,
    referralCode: user.referralCode ?? null,
  };
}
