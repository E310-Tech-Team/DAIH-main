import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import { UserRole } from "@daih/types";
import { app } from "../../app.js";
import { prisma } from "../../db/client.js";
import { sessionService } from "./session.service.js";

/**
 * In-memory prisma double. `$transaction` snapshots the store and restores
 * it if the callback throws, so atomicity is really exercised. Models the
 * test does not name fall back to no-op async functions so app start-up
 * code never crashes.
 */
vi.mock("../../db/client.js", () => {
  const store = {
    users: [] as any[],
    resetTokens: [] as any[],
    sessions: [] as any[],
    outboxEvents: [] as any[],
    auditLogs: [] as any[],
  };

  const matches = (row: any, where: any) =>
    Object.entries(where).every(([key, value]) => row[key] === value);

  const tx = {
    user: {
      findUnique: vi.fn(
        async ({ where }: any) =>
          store.users.find((u) => u.id === where.id) ?? null,
      ),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        store.users = store.users.map((u) => {
          if (!matches(u, where)) return u;
          count += 1;
          return { ...u, ...data, updatedAt: new Date() };
        });
        return { count };
      }),
    },
    passwordResetToken: {
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        store.resetTokens = store.resetTokens.map((t) => {
          if (!matches(t, where)) return t;
          count += 1;
          return { ...t, ...data };
        });
        return { count };
      }),
      create: vi.fn(async ({ data }: any) => {
        const row = { usedAt: null, ...data };
        store.resetTokens = [...store.resetTokens, row];
        return row;
      }),
    },
    authSession: {
      findMany: vi.fn(async ({ where }: any) =>
        store.sessions.filter((s) => matches(s, where)),
      ),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        store.sessions = store.sessions.map((s) => {
          if (!matches(s, where)) return s;
          count += 1;
          return { ...s, ...data };
        });
        return { count };
      }),
    },
    outboxEvent: {
      create: vi.fn(async ({ data }: any) => {
        store.outboxEvents = [...store.outboxEvents, data];
        return data;
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }: any) => {
        store.auditLogs = [...store.auditLogs, data];
        return data;
      }),
    },
  };

  const $transaction = vi.fn(async (fn: any) => {
    const snapshot = structuredClone(store);
    try {
      return await fn(tx);
    } catch (error) {
      Object.assign(store, snapshot);
      throw error;
    }
  });

  const fallbackModel = new Proxy({}, { get: () => vi.fn(async () => null) });

  const client = new Proxy({ ...tx, __store: store, $transaction } as any, {
    get: (target, prop) => (prop in target ? target[prop] : fallbackModel),
  });

  return { prisma: client };
});

const store = (prisma as any).__store;
const memberRow = () => store.users.find((u: any) => u.id === "usr_member");

const tokenFor = (id: string, role: UserRole) =>
  sessionService.generateAccessToken({
    id,
    email: `${id}@daih.ng`,
    role,
    clientId: `DAIH-2026-${id}`,
  });

const superAdminToken = tokenFor("usr_super", UserRole.SUPER_ADMIN);
const opsToken = tokenFor("usr_ops", UserRole.OPERATIONS_ADMIN);

const member = (overrides: Record<string, unknown> = {}) => ({
  id: "usr_member",
  email: "treasure@example.com",
  firstName: "Treasure",
  lastName: "Olatoye",
  clientId: "DAIH-2026-000042",
  role: UserRole.CUSTOMER,
  isVerified: true,
  passwordHash: null,
  mfaEnabled: false,
  mfaMethod: null,
  mfaSecret: null,
  deactivatedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

const promote = (userId: string, token: string, body: object) =>
  request(app)
    .post(`/api/v1/identity/admin/customers/${userId}/promote`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);

const expectNothingWritten = () => {
  expect(memberRow().role).toBe(UserRole.CUSTOMER);
  expect(store.outboxEvents).toHaveLength(0);
  expect(store.auditLogs).toHaveLength(0);
  expect(store.sessions.every((s: any) => !s.isRevoked)).toBe(true);
};

describe("POST /identity/admin/customers/:userId/promote", () => {
  beforeEach(() => {
    store.users = [member()];
    store.resetTokens = [
      { userId: "usr_member", tokenHash: "old-hash", usedAt: null },
    ];
    store.sessions = [
      { id: "sess_1", userId: "usr_member", isRevoked: false },
      { id: "sess_2", userId: "usr_member", isRevoked: false },
    ];
    store.outboxEvents = [];
    store.auditLogs = [];
    vi.restoreAllMocks();
    vi.spyOn(sessionService, "markSessionRevokedInCache").mockResolvedValue(
      undefined,
    );
  });

  describe("refusals", () => {
    it("refuses staff who are not super admins with 403", async () => {
      const res = await promote("usr_member", opsToken, {
        role: UserRole.SUPER_ADMIN,
      });

      expect(res.status).toBe(403);
      expectNothingWritten();
    });

    it("refuses an unauthenticated request with 401", async () => {
      const res = await request(app)
        .post("/api/v1/identity/admin/customers/usr_member/promote")
        .send({ role: UserRole.SUPER_ADMIN });

      expect(res.status).toBe(401);
      expectNothingWritten();
    });

    it("rejects CUSTOMER as the target role with 400", async () => {
      const res = await promote("usr_member", superAdminToken, {
        role: UserRole.CUSTOMER,
      });

      expect(res.status).toBe(400);
      expectNothingWritten();
    });

    it("rejects an unknown role with 400", async () => {
      const res = await promote("usr_member", superAdminToken, {
        role: "OWNER",
      });

      expect(res.status).toBe(400);
      expectNothingWritten();
    });

    it("returns 404 for a user that does not exist", async () => {
      const res = await promote("usr_missing", superAdminToken, {
        role: UserRole.SUPER_ADMIN,
      });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe("USER_NOT_FOUND");
      expectNothingWritten();
    });

    it("returns 409 NOT_A_MEMBER when the account is already staff", async () => {
      store.users = [member({ role: UserRole.FINANCE_OFFICER })];

      const res = await promote("usr_member", superAdminToken, {
        role: UserRole.SUPER_ADMIN,
      });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("NOT_A_MEMBER");
      expect(memberRow().role).toBe(UserRole.FINANCE_OFFICER);
      expect(store.auditLogs).toHaveLength(0);
    });

    it("returns 409 ACCOUNT_DEACTIVATED for a deactivated member", async () => {
      store.users = [member({ deactivatedAt: new Date() })];

      const res = await promote("usr_member", superAdminToken, {
        role: UserRole.SUPER_ADMIN,
      });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("ACCOUNT_DEACTIVATED");
      expectNothingWritten();
    });

    it("returns 409 EMAIL_NOT_VERIFIED when the member never verified their email", async () => {
      store.users = [member({ isVerified: false })];

      const res = await promote("usr_member", superAdminToken, {
        role: UserRole.SUPER_ADMIN,
      });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("EMAIL_NOT_VERIFIED");
      expectNothingWritten();
    });
  });

  describe("successful promotion", () => {
    it("sets the role, sends a setup link and audits it", async () => {
      const res = await promote("usr_member", superAdminToken, {
        role: UserRole.SUPER_ADMIN,
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.role).toBe(UserRole.SUPER_ADMIN);
      expect(memberRow().role).toBe(UserRole.SUPER_ADMIN);

      expect(store.outboxEvents).toHaveLength(1);
      expect(store.outboxEvents[0].eventType).toBe(
        "identity.staff_user_created",
      );
      expect(store.outboxEvents[0].payload.setupUrl).toMatch(
        /\/setup-account\?token=/,
      );
      expect(store.outboxEvents[0].payload.role).toBe(UserRole.SUPER_ADMIN);

      expect(store.auditLogs).toEqual([
        expect.objectContaining({
          userId: "usr_super",
          action: "MEMBER_PROMOTED_TO_STAFF",
          entityType: "User",
          entityId: "usr_member",
          metadata: expect.objectContaining({
            fromRole: UserRole.CUSTOMER,
            toRole: UserRole.SUPER_ADMIN,
          }),
        }),
      ]);
    });

    it("ends every member session in the same transaction and evicts them from the cache", async () => {
      await promote("usr_member", superAdminToken, {
        role: UserRole.OPERATIONS_ADMIN,
      });

      expect(store.sessions.every((s: any) => s.isRevoked)).toBe(true);
      expect(sessionService.markSessionRevokedInCache).toHaveBeenCalledWith(
        "sess_1",
      );
      expect(sessionService.markSessionRevokedInCache).toHaveBeenCalledWith(
        "sess_2",
      );
    });

    it("still succeeds, with sessions revoked in the database, if the cache eviction fails", async () => {
      vi.spyOn(sessionService, "markSessionRevokedInCache").mockRejectedValue(
        new Error("redis down"),
      );
      vi.spyOn(console, "error").mockImplementation(() => {});

      const res = await promote("usr_member", superAdminToken, {
        role: UserRole.SUPER_ADMIN,
      });

      expect(res.status).toBe(200);
      expect(store.sessions.every((s: any) => s.isRevoked)).toBe(true);
    });

    it("retires old setup links and stores only the hash of the new one", async () => {
      await promote("usr_member", superAdminToken, {
        role: UserRole.OPERATIONS_ADMIN,
      });

      const old = store.resetTokens.find(
        (t: any) => t.tokenHash === "old-hash",
      );
      expect(old.usedAt).toBeInstanceOf(Date);

      const rawToken = new URL(
        store.outboxEvents[0].payload.setupUrl,
      ).searchParams.get("token");
      const fresh = store.resetTokens.filter((t: any) => t.usedAt === null);
      expect(rawToken).toBeTruthy();
      expect(fresh).toHaveLength(1);
      expect(fresh[0].tokenHash).not.toBe(rawToken);
    });

    it("clears any member MFA so they enrol fresh as staff", async () => {
      store.users = [
        member({ mfaEnabled: true, mfaMethod: "EMAIL", mfaSecret: "enc" }),
      ];

      await promote("usr_member", superAdminToken, {
        role: UserRole.SUPER_ADMIN,
      });

      expect(memberRow()).toMatchObject({
        mfaEnabled: false,
        mfaMethod: null,
        mfaSecret: null,
      });
    });
  });

  describe("races", () => {
    it("returns 409 and writes nothing if the account stopped being a promotable member after the check", async () => {
      // The pre-check sees a member, but by the time the transaction runs
      // another super admin has already promoted the account.
      store.users = [member({ role: UserRole.FINANCE_OFFICER })];
      const findUnique = (prisma as any).user.findUnique;
      findUnique
        // 1st call: auth middleware's deactivation check on the actor.
        .mockResolvedValueOnce({ deactivatedAt: null })
        // 2nd call: the service pre-check still sees a plain member.
        .mockResolvedValueOnce(member());

      const res = await promote("usr_member", superAdminToken, {
        role: UserRole.SUPER_ADMIN,
      });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PROMOTION_CONFLICT");
      expect(memberRow().role).toBe(UserRole.FINANCE_OFFICER);
      expect(store.outboxEvents).toHaveLength(0);
      expect(store.auditLogs).toHaveLength(0);
      expect(store.sessions.every((s: any) => !s.isRevoked)).toBe(true);
    });
  });
});
