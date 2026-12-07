import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { api, type StaffPasskeySummary } from "@daih/api-client";
import type { UserProfile } from "@daih/types";

/** True when this browser can create and use passkeys. */
export function passkeysSupported(): boolean {
  return typeof window !== "undefined" && browserSupportsWebAuthn();
}

/**
 * Turns the browser's WebAuthn errors into something a person can act on.
 * Cancelling the prompt is common and not an error worth shouting about.
 */
export function passkeyErrorMessage(error: unknown, fallback: string): string {
  const name = (error as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "AbortError") {
    return "The passkey prompt was closed or timed out. Try again when you're ready.";
  }
  if (name === "InvalidStateError") {
    return "This device already has a passkey for your account.";
  }
  const message = (error as { message?: string })?.message;
  return message || fallback;
}

/** Creates a passkey on this device and saves it to the signed-in account. */
export async function registerPasskey(
  name: string,
  currentPassword: string,
): Promise<StaffPasskeySummary> {
  const { challengeId, options } =
    await api.passkeys.registrationOptions(currentPassword);
  const response = await startRegistration({
    optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON,
  });
  return api.passkeys.registrationVerify({ challengeId, name, response });
}

/** Signs in with a passkey; the account is whichever passkey the person picks. */
export async function signInWithPasskey(): Promise<{
  token: string;
  user: UserProfile;
}> {
  const { challengeId, options } = await api.passkeys.authenticationOptions();
  const response = await startAuthentication({
    optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON,
  });
  return api.passkeys.authenticationVerify({ challengeId, response });
}
