import { Prisma, StaffPasskey } from "@prisma/client";
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  type AuthenticatorTransportFuture,
  type PublicKeyCredentialCreationOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { config } from "../../../config/env.js";
import { prisma } from "../../../db/client.js";
import { consumeChallenge, saveChallenge } from "./passkey-challenges.js";
import { PasskeyError } from "./passkey.errors.js";
import { passwordService } from "../password.service.js";
import { evictRevokedSessions, revokeSessions } from "../member-promotion.js";

/** Keeps a forgotten-device list short and bounds abuse of a stolen session. */
export const MAX_PASSKEYS_PER_USER = 10;

/** What a person sees about a passkey: never the key or its credential ID. */
export interface PasskeySummary {
  id: string;
  name: string;
  deviceType: string;
  backedUp: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface RegistrationStart {
  challengeId: string;
  options: PublicKeyCredentialCreationOptionsJSON;
}

export const toPasskeySummary = (passkey: StaffPasskey): PasskeySummary => ({
  id: passkey.id,
  name: passkey.name,
  deviceType: passkey.deviceType,
  backedUp: passkey.backedUp,
  createdAt: passkey.createdAt,
  lastUsedAt: passkey.lastUsedAt,
});

const asTransports = (values: string[]): AuthenticatorTransportFuture[] =>
  values as AuthenticatorTransportFuture[];

async function findUserOrThrow(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new PasskeyError("USER_NOT_FOUND", "User not found", 404);
  }
  return user;
}

/**
 * Step-up check before adding a passkey: a passkey is a permanent,
 * passwordless sign-in, so a stolen short-lived session alone must not be
 * enough to create one (security review, HIGH 1).
 */
async function assertPasswordConfirmed(
  passwordHash: string | null,
  password: string,
): Promise<void> {
  if (!passwordHash) {
    throw new PasskeyError(
      "PASSWORD_NOT_SET",
      "Set a password for your account before adding a passkey.",
      409,
    );
  }
  if (!(await passwordService.verifyPassword(passwordHash, password))) {
    throw new PasskeyError(
      "PASSWORD_INCORRECT",
      "That password is not correct.",
      403,
    );
  }
}

export const passkeyService = {
  /** Step 1 of adding a passkey: options for the browser's create() call. */
  async startRegistration(
    userId: string,
    password: string,
  ): Promise<RegistrationStart> {
    const user = await findUserOrThrow(userId);
    await assertPasswordConfirmed(user.passwordHash, password);
    const existing = await prisma.staffPasskey.findMany({ where: { userId } });
    if (existing.length >= MAX_PASSKEYS_PER_USER) {
      throw new PasskeyError(
        "PASSKEY_LIMIT_REACHED",
        `You can have up to ${MAX_PASSKEYS_PER_USER} passkeys. Remove one you no longer use first.`,
        409,
      );
    }

    const options = await generateRegistrationOptions({
      rpName: config.webauthn.rpName,
      rpID: config.webauthn.rpId,
      userName: user.email,
      userDisplayName: `${user.firstName} ${user.lastName}`.trim(),
      userID: new TextEncoder().encode(user.id),
      attestationType: "none",
      excludeCredentials: existing.map((passkey) => ({
        id: passkey.credentialId,
        transports: asTransports(passkey.transports),
      })),
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "required",
      },
    });

    const challengeId = await saveChallenge({
      purpose: "registration",
      challenge: options.challenge,
      userId,
    });
    return { challengeId, options };
  },

  /** Step 2: verify the browser's response and save the passkey. */
  async finishRegistration(
    userId: string,
    input: { challengeId: string; name: string; response: unknown },
  ): Promise<PasskeySummary> {
    const record = await consumeChallenge(input.challengeId);
    if (
      !record ||
      record.purpose !== "registration" ||
      record.userId !== userId
    ) {
      throw new PasskeyError(
        "PASSKEY_CHALLENGE_INVALID",
        "This passkey request has expired. Start again.",
        400,
      );
    }

    const verification = await verifyRegistrationResponse({
      response: input.response as RegistrationResponseJSON,
      expectedChallenge: record.challenge,
      expectedOrigin: config.webauthn.origin,
      expectedRPID: config.webauthn.rpId,
      requireUserVerification: true,
    }).catch(() => ({ verified: false as const }));

    if (!verification.verified || !verification.registrationInfo.userVerified) {
      throw new PasskeyError(
        "PASSKEY_NOT_VERIFIED",
        "Your device did not confirm this passkey. Make sure it asks for your fingerprint, face or PIN, then try again.",
        400,
      );
    }

    const info = verification.registrationInfo;
    try {
      const saved = await prisma.$transaction(async (tx) => {
        const passkey = await tx.staffPasskey.create({
          data: {
            userId,
            credentialId: info.credential.id,
            publicKey: info.credential.publicKey,
            counter: BigInt(info.credential.counter),
            transports: info.credential.transports ?? [],
            deviceType: info.credentialDeviceType,
            backedUp: info.credentialBackedUp,
            name: input.name,
          },
        });
        await tx.auditLog.create({
          data: {
            userId,
            action: "PASSKEY_REGISTERED",
            entityType: "StaffPasskey",
            entityId: passkey.id,
            metadata: { name: passkey.name, deviceType: passkey.deviceType },
          },
        });
        return passkey;
      });
      return toPasskeySummary(saved);
    } catch (error) {
      if ((error as Prisma.PrismaClientKnownRequestError)?.code === "P2002") {
        throw new PasskeyError(
          "PASSKEY_ALREADY_REGISTERED",
          "This passkey is already registered.",
          409,
        );
      }
      throw error;
    }
  },

  async listOwn(userId: string): Promise<PasskeySummary[]> {
    const passkeys = await prisma.staffPasskey.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
    });
    return passkeys.map(toPasskeySummary);
  },

  async removeOwn(userId: string, passkeyId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.staffPasskey.deleteMany({
        where: { id: passkeyId, userId },
      });
      if (count === 0) {
        throw new PasskeyError("PASSKEY_NOT_FOUND", "Passkey not found", 404);
      }
      await tx.auditLog.create({
        data: {
          userId,
          action: "PASSKEY_REMOVED",
          entityType: "StaffPasskey",
          entityId: passkeyId,
        },
      });
    });
  },

  /** Super admin: remove every passkey of a person (lost or stolen device). */
  async removeAllForUser(
    targetUserId: string,
    actorId: string,
  ): Promise<{ removed: number }> {
    await findUserOrThrow(targetUserId);
    // A lost or stolen device may already hold a session, so end them all
    // in the same transaction; the cache is cleared after commit.
    const { removed, revokedSessionIds } = await prisma.$transaction(
      async (tx) => {
        const { count } = await tx.staffPasskey.deleteMany({
          where: { userId: targetUserId },
        });
        const sessionIds = await revokeSessions(tx, targetUserId);
        await tx.auditLog.create({
          data: {
            userId: actorId,
            action: "PASSKEYS_REMOVED_BY_ADMIN",
            entityType: "User",
            entityId: targetUserId,
            metadata: { removed: count, sessionsRevoked: sessionIds.length },
          },
        });
        return { removed: count, revokedSessionIds: sessionIds };
      },
    );
    await evictRevokedSessions(targetUserId, revokedSessionIds);
    return { removed };
  },
};
