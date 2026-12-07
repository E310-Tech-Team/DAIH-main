import { UserRole as PrismaUserRole } from "@prisma/client";
import {
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import { config } from "../../../config/env.js";
import { prisma } from "../../../db/client.js";
import { sessionService } from "../session.service.js";
import { toUserSummary } from "../member-promotion.js";
import type { SessionContext, UserSummaryDTO } from "../identity.types.js";
import { consumeChallenge, saveChallenge } from "./passkey-challenges.js";
import { signInFailed } from "./passkey.errors.js";

export interface SignInStart {
  challengeId: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}

export interface PasskeySignInResult {
  accessToken: string;
  rawRefreshToken: string;
  user: UserSummaryDTO;
}

/**
 * A counter that does not move up means the same key material signed twice
 * from different places: a possible clone. Synced passkeys report 0 forever,
 * which is allowed while both sides stay at 0.
 */
export function counterIsAcceptable(stored: number, reported: number): boolean {
  if (stored === 0 && reported === 0) return true;
  return reported > stored;
}

/** Step 1 of passkey sign-in: discoverable, so no account is named yet. */
export async function startPasskeySignIn(): Promise<SignInStart> {
  const options = await generateAuthenticationOptions({
    rpID: config.webauthn.rpId,
    allowCredentials: [],
    userVerification: "required",
  });
  const challengeId = await saveChallenge({
    purpose: "authentication",
    challenge: options.challenge,
  });
  return { challengeId, options };
}

/**
 * A discoverable passkey reports which account it belongs to. The signature
 * check already binds the key to its account; this is defence in depth.
 */
function userHandleMatches(
  response: AuthenticationResponseJSON,
  userId: string,
): boolean {
  const handle = response.response?.userHandle;
  if (!handle) return true;
  return Buffer.from(handle, "base64url").toString("utf8") === userId;
}

async function verifyAssertion(input: {
  challengeId: string;
  response: unknown;
}) {
  const record = await consumeChallenge(input.challengeId);
  if (!record || record.purpose !== "authentication") throw signInFailed();

  const response = input.response as AuthenticationResponseJSON;
  const passkey = await prisma.staffPasskey.findUnique({
    where: { credentialId: response.id },
    include: { user: true },
  });
  if (!passkey?.user) throw signInFailed();
  if (passkey.user.role === PrismaUserRole.CUSTOMER) throw signInFailed();
  if (passkey.user.deactivatedAt) throw signInFailed();
  if (!passkey.user.isVerified) throw signInFailed();
  if (!userHandleMatches(response, passkey.userId)) throw signInFailed();

  const storedCounter = Number(passkey.counter);
  const verification = await verifyAuthenticationResponse({
    response,
    expectedChallenge: record.challenge,
    expectedOrigin: config.webauthn.origin,
    expectedRPID: config.webauthn.rpId,
    requireUserVerification: true,
    credential: {
      id: passkey.credentialId,
      publicKey: new Uint8Array(passkey.publicKey),
      counter: storedCounter,
      transports: passkey.transports as AuthenticatorTransportFuture[],
    },
  }).catch(() => null);

  if (!verification?.verified) throw signInFailed();
  const { newCounter, userVerified } = verification.authenticationInfo;
  if (!userVerified) throw signInFailed();
  if (!counterIsAcceptable(storedCounter, newCounter)) throw signInFailed();

  return { passkey, newCounter };
}

/**
 * Step 2: verify the signed challenge and open a staff session. A passkey
 * with user verification is possession plus biometric or PIN, so it stands
 * in for password + MFA (ADR 0002).
 */
export async function finishPasskeySignIn(
  input: { challengeId: string; response: unknown },
  context: SessionContext,
): Promise<PasskeySignInResult> {
  const { passkey, newCounter } = await verifyAssertion(input);

  await prisma.$transaction(async (tx) => {
    // Only advance from the counter we verified against, so two concurrent
    // sign-ins with the same signature cannot both succeed.
    const { count } = await tx.staffPasskey.updateMany({
      where: { id: passkey.id, counter: passkey.counter },
      data: { counter: BigInt(newCounter), lastUsedAt: new Date() },
    });
    if (count !== 1) throw signInFailed();
    await tx.auditLog.create({
      data: {
        userId: passkey.userId,
        action: "PASSKEY_LOGIN",
        entityType: "StaffPasskey",
        entityId: passkey.id,
        metadata: { name: passkey.name, ipAddress: context.ipAddress ?? null },
      },
    });
  });

  const user = toUserSummary(passkey.user);
  const { accessToken, rawRefreshToken } = await sessionService.createSession(
    user,
    context,
  );
  return { accessToken, rawRefreshToken, user };
}
