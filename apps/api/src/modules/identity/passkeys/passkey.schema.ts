import { z } from "zod";

const challengeId = z.string().min(1).max(100);

/**
 * The browser's WebAuthn response. Its inner fields are checked
 * cryptographically by @simplewebauthn/server; here we only require the
 * shape it needs and cap the size.
 */
const credentialResponse = z
  .object({
    id: z.string().min(1).max(1024),
    rawId: z.string().min(1).max(1024),
    type: z.literal("public-key"),
    response: z.record(z.string(), z.unknown()),
  })
  .passthrough();

/** Step-up: the person re-enters their password before adding a passkey. */
export const passkeyRegistrationOptionsSchema = z.object({
  password: z.string().min(1, "Enter your current password").max(200),
});

export const passkeyRegistrationVerifySchema = z.object({
  challengeId,
  name: z
    .string()
    .trim()
    .min(1, "Give this passkey a name, e.g. 'MacBook Touch ID'")
    .max(60),
  response: credentialResponse,
});

export const passkeyAuthenticationVerifySchema = z.object({
  challengeId,
  response: credentialResponse,
});

export type PasskeyRegistrationVerifyInput = z.infer<
  typeof passkeyRegistrationVerifySchema
>;
export type PasskeyAuthenticationVerifyInput = z.infer<
  typeof passkeyAuthenticationVerifySchema
>;
