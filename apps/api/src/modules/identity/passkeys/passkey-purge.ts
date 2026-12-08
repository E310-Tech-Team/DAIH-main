import type { Prisma } from "@prisma/client";
import { UserRole } from "@daih/types";

/**
 * ADR 0002 follow-up: passkeys go when staff access goes. Sign-in already
 * refuses deactivated, unverified and member accounts, but a passkey left
 * behind would come back to life the moment the account was reactivated or
 * promoted again; deleting it makes the loss of access final.
 */

export const PASSKEYS_PURGED_AUDIT_ACTION = "PASSKEYS_PURGED";

export type PasskeyPurgeReason =
  "ACCOUNT_DEACTIVATED" | "STAFF_ACCESS_DISABLED" | "DEMOTED_TO_MEMBER";

export interface StaffAccessChange {
  role?: UserRole;
  isVerified?: boolean;
}

/**
 * Which staff edits remove access. A move between staff roles keeps the
 * passkeys: a passkey proves who the person is, and their role is read
 * fresh at every sign-in.
 */
export function passkeyPurgeReason(
  change: StaffAccessChange,
): PasskeyPurgeReason | null {
  if (change.role === UserRole.CUSTOMER) return "DEMOTED_TO_MEMBER";
  if (change.isVerified === false) return "STAFF_ACCESS_DISABLED";
  return null;
}

/**
 * Deletes every passkey of `userId`. Pass the transaction that removes the
 * access, so the two never disagree. Audits only when something was removed.
 */
export async function purgePasskeys(
  db: Prisma.TransactionClient,
  userId: string,
  reason: PasskeyPurgeReason,
  actorId: string,
): Promise<number> {
  const { count } = await db.staffPasskey.deleteMany({ where: { userId } });
  if (count > 0) {
    await db.auditLog.create({
      data: {
        userId: actorId,
        action: PASSKEYS_PURGED_AUDIT_ACTION,
        entityType: "User",
        entityId: userId,
        metadata: { removed: count, reason },
      },
    });
  }
  return count;
}
