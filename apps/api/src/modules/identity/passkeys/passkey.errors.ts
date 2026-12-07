/** An expected refusal, turned into `{ code, message }` by the error handler. */
export class PasskeyError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

/**
 * Every sign-in refusal uses this one error, so the public endpoint never
 * tells a caller whether a passkey, an account or a challenge was the cause.
 */
export const signInFailed = (): PasskeyError =>
  new PasskeyError(
    "PASSKEY_SIGN_IN_FAILED",
    "That passkey could not sign you in. Try again, or sign in with your password.",
    401,
  );
