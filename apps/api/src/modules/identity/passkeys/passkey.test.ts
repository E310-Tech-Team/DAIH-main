import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import { UserRole } from "@daih/types";
import {
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { app } from "../../../app.js";
import { prisma } from "../../../db/client.js";
import { sessionService } from "../session.service.js";
import { passwordService } from "../password.service.js";

/**
 * Passkey routes (ADR 0002). The WebAuthn cryptography is mocked: what is
 * under test is every decision this module makes around it (who may
 * register, which challenge counts, staff-only sign-in, counter checks,
 * audit, and the session it issues).
 */

vi.mock("@simplewebauthn/server", () => ({
  generateRegistrationOptions: vi.fn(async (opts: any) => ({
    challenge: "reg-challenge",
    rp: { id: opts.rpID, name: opts.rpName },
    excludeCredentials: opts.excludeCredentials,
    authenticatorSelection: opts.authenticatorSelection,
  })),
  verifyRegistrationResponse: vi.fn(),
  generateAuthenticationOptions: vi.fn(async (opts: any) => ({
    challenge: "auth-challenge",
    rpId: opts.rpID,
    allowCredentials: opts.allowCredentials,
    userVerification: opts.userVerification,
  })),
  verifyAuthenticationResponse: vi.fn(),
}));

vi.mock("./passkey-challenges.js", () => {
  const challenges = new Map<string, unknown>();
  let next = 0;
  return {
    saveChallenge: vi.fn(async (record: unknown) => {
      next += 1;
      const id = `ch_${next}`;
      challenges.set(id, record);
      return id;
    }),
    consumeChallenge: vi.fn(async (id: string) => {
      const record = challenges.get(id) ?? null;
      challenges.delete(id);
      return record;
    }),
  };
});

vi.mock("../../../db/client.js", () => {
  const store = {
    users: [] as any[],
    passkeys: [] as any[],
    auditLogs: [] as any[],
    sessions: [] as any[],
  };
  const matches = (row: any, where: any = {}) =>
    Object.entries(where).every(([key, value]) => row[key] === value);

  const tx = {
    user: {
      findUnique: vi.fn(
        async ({ where }: any) =>
          store.users.find((u) => u.id === where.id) ?? null,
      ),
    },
    staffPasskey: {
      findMany: vi.fn(async ({ where }: any) =>
        store.passkeys.filter((p) => matches(p, where)),
      ),
      findUnique: vi.fn(async ({ where, include }: any) => {
        const row = store.passkeys.find(
          (p) => p.credentialId === where.credentialId,
        );
        if (!row) return null;
        return include?.user
          ? { ...row, user: store.users.find((u) => u.id === row.userId) }
          : row;
      }),
      create: vi.fn(async ({ data }: any) => {
        if (store.passkeys.some((p) => p.credentialId === data.credentialId)) {
          const error: any = new Error("Unique constraint failed");
          error.code = "P2002";
          throw error;
        }
        const row = {
          id: `pk_${store.passkeys.length + 1}`,
          createdAt: new Date(),
          lastUsedAt: null,
          ...data,
        };
        store.passkeys = [...store.passkeys, row];
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        store.passkeys = store.passkeys.map((p) => {
          if (!matches(p, where)) return p;
          count += 1;
          return { ...p, ...data };
        });
        return { count };
      }),
      deleteMany: vi.fn(async ({ where }: any) => {
        const before = store.passkeys.length;
        store.passkeys = store.passkeys.filter((p) => !matches(p, where));
        return { count: before - store.passkeys.length };
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }: any) => {
        store.auditLogs = [...store.auditLogs, data];
        return data;
      }),
    },
    authSession: {
      findMany: vi.fn(async ({ where }: any) =>
        store.sessions.filter((x) => matches(x, where)),
      ),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        store.sessions = store.sessions.map((x) => {
          if (!matches(x, where)) return x;
          count += 1;
          return { ...x, ...data };
        });
        return { count };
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

const staff = (overrides: Record<string, unknown> = {}) => ({
  id: "usr_ops",
  email: "ops@daih.ng",
  firstName: "Ola",
  lastName: "Ops",
  clientId: "DAIH-STAFF-1",
  role: UserRole.OPERATIONS_ADMIN,
  isVerified: true,
  passwordHash: "hash",
  deactivatedAt: null,
  createdAt: new Date(),
  ...overrides,
});

const passkey = (overrides: Record<string, unknown> = {}) => ({
  id: "pk_existing",
  userId: "usr_ops",
  credentialId: "cred-existing",
  publicKey: new Uint8Array([1, 2, 3]),
  counter: BigInt(5),
  transports: ["internal"],
  deviceType: "multiDevice",
  backedUp: true,
  name: "MacBook Touch ID",
  createdAt: new Date(),
  lastUsedAt: null,
  ...overrides,
});

const tokenFor = (id: string, role: UserRole) =>
  sessionService.generateAccessToken({
    id,
    email: `${id}@daih.ng`,
    role,
    clientId: `DAIH-${id}`,
  });

const opsToken = tokenFor("usr_ops", UserRole.OPERATIONS_ADMIN);
const superToken = tokenFor("usr_super", UserRole.SUPER_ADMIN);
const customerToken = tokenFor("usr_member", UserRole.CUSTOMER);

const authed = (
  method: "get" | "post" | "delete",
  path: string,
  token: string,
) =>
  request(app)
    [method](`/api/v1/identity${path}`)
    .set("Authorization", `Bearer ${token}`);

const registrationResponse = {
  id: "cred-new",
  rawId: "cred-new",
  response: {},
  type: "public-key",
};
const authenticationResponse = {
  id: "cred-existing",
  rawId: "cred-existing",
  response: { userHandle: Buffer.from("usr_ops").toString("base64url") },
  type: "public-key",
};

const verifiedRegistration = (
  overrides: { id?: string; userVerified?: boolean } = {},
) => ({
  verified: true,
  registrationInfo: {
    credential: {
      id: overrides.id ?? "cred-new",
      publicKey: new Uint8Array([9, 9]),
      counter: 0,
      transports: ["internal", "hybrid"],
    },
    credentialDeviceType: "multiDevice",
    credentialBackedUp: true,
    userVerified: overrides.userVerified ?? true,
  },
});

const mockAuthenticationVerified = (newCounter = 6, userVerified = true) =>
  vi.mocked(verifyAuthenticationResponse).mockResolvedValue({
    verified: true,
    authenticationInfo: {
      credentialID: "cred-existing",
      newCounter,
      userVerified,
      credentialDeviceType: "multiDevice",
      credentialBackedUp: true,
      origin: "http://localhost:3003",
      rpID: "localhost",
    },
  } as any);

const startRegistrationRequest = (token = opsToken, password = "correct") =>
  authed("post", "/passkeys/registration/options", token).send({ password });

async function startRegistration(token = opsToken): Promise<string> {
  const res = await startRegistrationRequest(token);
  return res.body.data.challengeId;
}

async function startSignIn(): Promise<string> {
  const res = await request(app).post(
    "/api/v1/identity/passkeys/authentication/options",
  );
  return res.body.data.challengeId;
}

const finishRegistration = (body: object, token = opsToken) =>
  authed("post", "/passkeys/registration/verify", token).send(body);

const finishSignIn = (body: object) =>
  request(app)
    .post("/api/v1/identity/passkeys/authentication/verify")
    .send(body);

beforeEach(() => {
  store.users = [
    staff(),
    staff({ id: "usr_super", role: UserRole.SUPER_ADMIN }),
    staff({ id: "usr_member", role: UserRole.CUSTOMER }),
  ];
  store.passkeys = [passkey()];
  store.auditLogs = [];
  store.sessions = [
    { id: "sess_ops_1", userId: "usr_ops", isRevoked: false },
    { id: "sess_super", userId: "usr_super", isRevoked: false },
  ];
  vi.restoreAllMocks();
  vi.spyOn(passwordService, "verifyPassword").mockImplementation(
    async (_hash, plain) => plain === "correct",
  );
  vi.spyOn(sessionService, "markSessionRevokedInCache").mockResolvedValue(
    undefined,
  );
  vi.mocked(verifyRegistrationResponse).mockReset();
  vi.mocked(verifyAuthenticationResponse).mockReset();
  vi.spyOn(sessionService, "createSession").mockResolvedValue({
    accessToken: "access-token",
    rawRefreshToken: "refresh-token",
  });
});

describe("passkey registration", () => {
  it("refuses member accounts with 403", async () => {
    const res = await startRegistrationRequest(customerToken);
    expect(res.status).toBe(403);
  });

  it("requires your current password before adding a passkey", async () => {
    const res = await startRegistrationRequest(opsToken, "wrong");

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PASSWORD_INCORRECT");
  });

  it("asks staff without a password to set one first", async () => {
    store.users = [staff({ passwordHash: null })];
    const res = await startRegistrationRequest();

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PASSWORD_NOT_SET");
  });

  it("caps each account at 10 passkeys", async () => {
    store.passkeys = Array.from({ length: 10 }, (_, i) =>
      passkey({ id: `pk_${i}`, credentialId: `c${i}` }),
    );
    const res = await startRegistrationRequest();

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PASSKEY_LIMIT_REACHED");
  });

  it("refuses unauthenticated requests with 401", async () => {
    const res = await request(app).post(
      "/api/v1/identity/passkeys/registration/options",
    );
    expect(res.status).toBe(401);
  });

  it("asks for a discoverable, user-verified passkey and excludes ones already registered", async () => {
    const res = await startRegistrationRequest();

    expect(res.status).toBe(200);
    expect(res.body.data.challengeId).toBeTruthy();
    expect(res.body.data.options.authenticatorSelection).toMatchObject({
      residentKey: "required",
      userVerification: "required",
    });
    expect(res.body.data.options.excludeCredentials).toEqual([
      { id: "cred-existing", transports: ["internal"] },
    ]);
  });

  it("saves a verified passkey with its label and audits it", async () => {
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(
      verifiedRegistration() as any,
    );
    const challengeId = await startRegistration();

    const res = await finishRegistration({
      challengeId,
      name: "  Work phone  ",
      response: registrationResponse,
    });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: "Work phone" });
    expect(res.body.data.publicKey).toBeUndefined();
    const saved = store.passkeys.find(
      (p: any) => p.credentialId === "cred-new",
    );
    expect(saved).toMatchObject({
      userId: "usr_ops",
      transports: ["internal", "hybrid"],
      deviceType: "multiDevice",
      backedUp: true,
    });
    expect(verifyRegistrationResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: "reg-challenge",
        requireUserVerification: true,
      }),
    );
    expect(store.auditLogs).toEqual([
      expect.objectContaining({
        userId: "usr_ops",
        action: "PASSKEY_REGISTERED",
        entityType: "StaffPasskey",
      }),
    ]);
  });

  it("refuses a challenge that belongs to someone else", async () => {
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(
      verifiedRegistration() as any,
    );
    const challengeId = await startRegistration(superToken);

    const res = await finishRegistration({
      challengeId,
      name: "Laptop",
      response: registrationResponse,
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PASSKEY_CHALLENGE_INVALID");
    expect(store.passkeys).toHaveLength(1);
  });

  it("refuses a challenge that was already used", async () => {
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(
      verifiedRegistration() as any,
    );
    const challengeId = await startRegistration();
    await finishRegistration({
      challengeId,
      name: "Laptop",
      response: registrationResponse,
    });

    const res = await finishRegistration({
      challengeId,
      name: "Laptop again",
      response: registrationResponse,
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PASSKEY_CHALLENGE_INVALID");
  });

  it("refuses a response the library could not verify", async () => {
    vi.mocked(verifyRegistrationResponse).mockResolvedValue({
      verified: false,
    } as any);
    const challengeId = await startRegistration();

    const res = await finishRegistration({
      challengeId,
      name: "Laptop",
      response: registrationResponse,
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PASSKEY_NOT_VERIFIED");
    expect(store.auditLogs).toHaveLength(0);
  });

  it("refuses a passkey registered without user verification", async () => {
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(
      verifiedRegistration({ userVerified: false }) as any,
    );
    const challengeId = await startRegistration();

    const res = await finishRegistration({
      challengeId,
      name: "Key",
      response: registrationResponse,
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PASSKEY_NOT_VERIFIED");
  });

  it("returns 409 when the passkey is already registered", async () => {
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(
      verifiedRegistration({ id: "cred-existing" }) as any,
    );
    const challengeId = await startRegistration();

    const res = await finishRegistration({
      challengeId,
      name: "Dup",
      response: registrationResponse,
    });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PASSKEY_ALREADY_REGISTERED");
  });

  it("validates the label", async () => {
    const challengeId = await startRegistration();
    const res = await finishRegistration({
      challengeId,
      name: "   ",
      response: registrationResponse,
    });
    expect(res.status).toBe(400);
  });
});

describe("managing your own passkeys", () => {
  it("lists only your passkeys, without key material", async () => {
    store.passkeys = [
      passkey(),
      passkey({ id: "pk_other", userId: "usr_super", credentialId: "c2" }),
    ];

    const res = await authed("get", "/passkeys", opsToken);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ id: "pk_existing" });
    expect(res.body.data[0].publicKey).toBeUndefined();
    expect(res.body.data[0].credentialId).toBeUndefined();
  });

  it("removes your own passkey and audits it", async () => {
    const res = await authed("delete", "/passkeys/pk_existing", opsToken);

    expect(res.status).toBe(200);
    expect(store.passkeys).toHaveLength(0);
    expect(store.auditLogs[0]).toMatchObject({ action: "PASSKEY_REMOVED" });
  });

  it("cannot remove someone else's passkey (404)", async () => {
    const res = await authed("delete", "/passkeys/pk_existing", superToken);

    expect(res.status).toBe(404);
    expect(store.passkeys).toHaveLength(1);
  });
});

describe("super admin removing a person's passkeys", () => {
  it("removes all of them and audits the count", async () => {
    store.passkeys = [passkey(), passkey({ id: "pk_2", credentialId: "c2" })];

    const res = await authed(
      "delete",
      "/admin/users/usr_ops/passkeys",
      superToken,
    );

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ removed: 2 });
    expect(store.passkeys).toHaveLength(0);
    // A stolen device may already hold a session: end them all.
    expect(
      store.sessions.find((x: any) => x.id === "sess_ops_1").isRevoked,
    ).toBe(true);
    expect(
      store.sessions.find((x: any) => x.id === "sess_super").isRevoked,
    ).toBe(false);
    expect(sessionService.markSessionRevokedInCache).toHaveBeenCalledWith(
      "sess_ops_1",
    );
    expect(store.auditLogs[0]).toMatchObject({
      userId: "usr_super",
      action: "PASSKEYS_REMOVED_BY_ADMIN",
      entityId: "usr_ops",
      metadata: { removed: 2 },
    });
  });

  it("is super admin only", async () => {
    const res = await authed(
      "delete",
      "/admin/users/usr_ops/passkeys",
      opsToken,
    );
    expect(res.status).toBe(403);
    expect(store.passkeys).toHaveLength(1);
  });

  it("returns 404 for an unknown user", async () => {
    const res = await authed(
      "delete",
      "/admin/users/nobody/passkeys",
      superToken,
    );
    expect(res.status).toBe(404);
  });
});

describe("passkey sign-in", () => {
  it("offers discoverable credentials with user verification required", async () => {
    const res = await request(app).post(
      "/api/v1/identity/passkeys/authentication/options",
    );

    expect(res.status).toBe(200);
    expect(res.body.data.challengeId).toBeTruthy();
    expect(res.body.data.options).toMatchObject({
      allowCredentials: [],
      userVerification: "required",
    });
  });

  it("signs a staff member in, sets the refresh cookie and updates the counter", async () => {
    mockAuthenticationVerified(6);
    const challengeId = await startSignIn();

    const res = await finishSignIn({
      challengeId,
      response: authenticationResponse,
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      token: "access-token",
      user: { id: "usr_ops", role: UserRole.OPERATIONS_ADMIN },
    });
    expect(res.body.data.rawRefreshToken).toBeUndefined();
    expect(String(res.headers["set-cookie"])).toContain("refresh-token");
    expect(store.passkeys[0].counter).toBe(BigInt(6));
    expect(store.passkeys[0].lastUsedAt).toBeInstanceOf(Date);
    expect(verifyAuthenticationResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: "auth-challenge",
        requireUserVerification: true,
        credential: expect.objectContaining({
          id: "cred-existing",
          counter: 5,
        }),
      }),
    );
    expect(store.auditLogs[0]).toMatchObject({
      userId: "usr_ops",
      action: "PASSKEY_LOGIN",
    });
  });

  it("allows synced passkeys that always report a zero counter", async () => {
    store.passkeys = [passkey({ counter: BigInt(0) })];
    mockAuthenticationVerified(0);
    const challengeId = await startSignIn();

    const res = await finishSignIn({
      challengeId,
      response: authenticationResponse,
    });

    expect(res.status).toBe(200);
  });

  const expectRefused = async () => {
    const challengeId = await startSignIn();
    const res = await finishSignIn({
      challengeId,
      response: authenticationResponse,
    });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("PASSKEY_SIGN_IN_FAILED");
    expect(sessionService.createSession).not.toHaveBeenCalled();
  };

  it("refuses a counter that did not increase (possible cloned key)", async () => {
    mockAuthenticationVerified(5);
    await expectRefused();
    expect(store.passkeys[0].counter).toBe(BigInt(5));
  });

  it("refuses an unknown passkey", async () => {
    store.passkeys = [];
    mockAuthenticationVerified();
    await expectRefused();
  });

  it("refuses a passkey whose verification failed", async () => {
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue({
      verified: false,
      authenticationInfo: {} as any,
    });
    await expectRefused();
  });

  it("refuses a sign-in without user verification", async () => {
    mockAuthenticationVerified(6, false);
    await expectRefused();
  });

  it("refuses a deactivated staff account", async () => {
    store.users = [staff({ deactivatedAt: new Date() })];
    mockAuthenticationVerified();
    await expectRefused();
  });

  it("refuses an account whose email is not verified", async () => {
    store.users = [staff({ isVerified: false })];
    mockAuthenticationVerified();
    await expectRefused();
  });

  it("refuses a response whose user handle names another account", async () => {
    mockAuthenticationVerified();
    const challengeId = await startSignIn();
    const res = await finishSignIn({
      challengeId,
      response: {
        ...authenticationResponse,
        response: {
          userHandle: Buffer.from("usr_super").toString("base64url"),
        },
      },
    });

    expect(res.status).toBe(401);
    expect(sessionService.createSession).not.toHaveBeenCalled();
  });

  it("refuses an account that is no longer staff", async () => {
    store.users = [staff({ role: UserRole.CUSTOMER })];
    mockAuthenticationVerified();
    await expectRefused();
  });

  it("refuses an unknown challenge", async () => {
    mockAuthenticationVerified();
    const res = await finishSignIn({
      challengeId: "ch_never_issued",
      response: authenticationResponse,
    });

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("PASSKEY_SIGN_IN_FAILED");
  });

  it("refuses a registration challenge used for sign-in", async () => {
    mockAuthenticationVerified();
    const challengeId = await startRegistration();
    const res = await finishSignIn({
      challengeId,
      response: authenticationResponse,
    });

    expect(res.status).toBe(401);
    expect(sessionService.createSession).not.toHaveBeenCalled();
  });
});
