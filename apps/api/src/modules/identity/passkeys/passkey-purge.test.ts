import { describe, it, expect, beforeEach, vi } from "vitest";
import { UserRole } from "@daih/types";
import { prisma } from "../../../db/client.js";
import { identityRepository } from "../identity.repository.js";
import { sessionService } from "../session.service.js";
import { staffUserService } from "../staff-user.service.js";
import {
  PASSKEYS_PURGED_AUDIT_ACTION,
  passkeyPurgeReason,
  purgePasskeys,
} from "./passkey-purge.js";

/**
 * ADR 0002 follow-up: a person who loses staff access loses their passkeys
 * with it, so reactivating or re-promoting them never revives an old device.
 */

vi.mock("../../../db/client.js", () => {
  const store = { passkeys: [] as any[], auditLogs: [] as any[] };
  const tx = {
    user: {
      update: vi.fn(async ({ where, data }: any) => ({
        id: where.id,
        email: "staff@example.com",
        firstName: "Staff",
        lastName: "Member",
        phoneNumber: null,
        clientId: "DAIH-0001",
        role: data.role ?? "RECEPTIONIST",
        isVerified: data.isVerified ?? true,
        createdAt: new Date(),
        referralCode: null,
      })),
    },
    staffPasskey: {
      deleteMany: vi.fn(async ({ where }: any) => {
        const before = store.passkeys.length;
        store.passkeys = store.passkeys.filter(
          (p) => p.userId !== where.userId,
        );
        return { count: before - store.passkeys.length };
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }: any) => {
        store.auditLogs.push(data);
        return data;
      }),
    },
  };
  return {
    prisma: {
      ...tx,
      __store: store,
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    },
  };
});

const store = (prisma as any).__store as {
  passkeys: any[];
  auditLogs: any[];
};

const STAFF_ID = "staff-1";
const ADMIN = { id: "admin-1", role: UserRole.SUPER_ADMIN };

function seedPasskeys(userId: string, count: number) {
  for (let i = 0; i < count; i += 1) {
    store.passkeys.push({ id: `${userId}-pk-${i}`, userId });
  }
}

beforeEach(() => {
  store.passkeys = [];
  store.auditLogs = [];
  vi.clearAllMocks();
  vi.spyOn(identityRepository, "findById").mockResolvedValue({
    id: STAFF_ID,
  } as any);
  vi.spyOn(identityRepository, "findByClientId").mockResolvedValue(null);
  vi.spyOn(sessionService, "revokeAllUserSessions").mockResolvedValue(
    undefined as any,
  );
});

describe("passkeyPurgeReason", () => {
  it("purges when a staff member is demoted to a member", () => {
    expect(passkeyPurgeReason({ role: UserRole.CUSTOMER })).toBe(
      "DEMOTED_TO_MEMBER",
    );
  });

  it("purges when staff access is switched off", () => {
    expect(passkeyPurgeReason({ isVerified: false })).toBe(
      "STAFF_ACCESS_DISABLED",
    );
  });

  it("keeps passkeys for a move between staff roles", () => {
    expect(passkeyPurgeReason({ role: UserRole.RECEPTION_OFFICER })).toBeNull();
  });

  it("keeps passkeys for a profile edit", () => {
    expect(passkeyPurgeReason({ isVerified: true })).toBeNull();
    expect(passkeyPurgeReason({})).toBeNull();
  });
});

describe("purgePasskeys", () => {
  it("deletes every passkey of the user and audits the reason", async () => {
    seedPasskeys(STAFF_ID, 2);
    seedPasskeys("someone-else", 1);

    const removed = await purgePasskeys(
      prisma as any,
      STAFF_ID,
      "ACCOUNT_DEACTIVATED",
      ADMIN.id,
    );

    expect(removed).toBe(2);
    expect(store.passkeys).toEqual([
      { id: "someone-else-pk-0", userId: "someone-else" },
    ]);
    expect(store.auditLogs).toEqual([
      {
        userId: ADMIN.id,
        action: PASSKEYS_PURGED_AUDIT_ACTION,
        entityType: "User",
        entityId: STAFF_ID,
        metadata: { removed: 2, reason: "ACCOUNT_DEACTIVATED" },
      },
    ]);
  });

  it("writes no audit entry when there was nothing to remove", async () => {
    const removed = await purgePasskeys(
      prisma as any,
      STAFF_ID,
      "ACCOUNT_DEACTIVATED",
      STAFF_ID,
    );

    expect(removed).toBe(0);
    expect(store.auditLogs).toEqual([]);
  });
});

describe("staffUserService.updateStaffUser", () => {
  it("removes the passkeys of a staff member demoted to member", async () => {
    seedPasskeys(STAFF_ID, 2);

    await staffUserService.updateStaffUser(
      STAFF_ID,
      { role: UserRole.CUSTOMER },
      ADMIN,
    );

    expect(store.passkeys).toEqual([]);
    expect(store.auditLogs[0]).toMatchObject({
      userId: ADMIN.id,
      action: PASSKEYS_PURGED_AUDIT_ACTION,
      metadata: { removed: 2, reason: "DEMOTED_TO_MEMBER" },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("removes the passkeys when staff access is switched off", async () => {
    seedPasskeys(STAFF_ID, 1);

    await staffUserService.updateStaffUser(
      STAFF_ID,
      { isVerified: false },
      ADMIN,
    );

    expect(store.passkeys).toEqual([]);
    expect(store.auditLogs[0].metadata).toEqual({
      removed: 1,
      reason: "STAFF_ACCESS_DISABLED",
    });
  });

  it("keeps the passkeys when the role changes between staff roles", async () => {
    seedPasskeys(STAFF_ID, 1);

    await staffUserService.updateStaffUser(
      STAFF_ID,
      { role: UserRole.RECEPTION_OFFICER },
      ADMIN,
    );

    expect(store.passkeys).toHaveLength(1);
    expect(store.auditLogs).toEqual([]);
    expect(sessionService.revokeAllUserSessions).toHaveBeenCalledWith(STAFF_ID);
  });
});

describe("staffUserService.updateStaffUserRole", () => {
  it("removes the passkeys of a staff member demoted to member", async () => {
    seedPasskeys(STAFF_ID, 1);

    await staffUserService.updateStaffUserRole(
      STAFF_ID,
      UserRole.CUSTOMER,
      ADMIN,
    );

    expect(store.passkeys).toEqual([]);
    expect(store.auditLogs[0].metadata.reason).toBe("DEMOTED_TO_MEMBER");
  });
});
