import { randomUUID } from "node:crypto";
import { redis } from "../../../config/redis.js";

/** How long a WebAuthn ceremony may take before its challenge expires. */
export const CHALLENGE_TTL_SECONDS = 5 * 60;

const KEY_PREFIX = "daih:passkey:challenge:";

export type ChallengeRecord =
  | { purpose: "registration"; challenge: string; userId: string }
  | { purpose: "authentication"; challenge: string };

/**
 * Stores a ceremony challenge under an opaque id the browser sends back.
 */
export async function saveChallenge(record: ChallengeRecord): Promise<string> {
  const challengeId = randomUUID();
  await redis.set(
    `${KEY_PREFIX}${challengeId}`,
    JSON.stringify(record),
    "EX",
    CHALLENGE_TTL_SECONDS,
  );
  return challengeId;
}

/**
 * Reads and deletes a challenge in one Redis command, so each challenge can
 * be used once. Returns null when it is unknown, expired or already used.
 */
export async function consumeChallenge(
  challengeId: string,
): Promise<ChallengeRecord | null> {
  const raw = await redis.getdel(`${KEY_PREFIX}${challengeId}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ChallengeRecord;
  } catch {
    return null;
  }
}
