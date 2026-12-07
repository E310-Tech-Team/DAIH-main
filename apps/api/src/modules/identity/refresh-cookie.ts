import { Request, Response } from "express";
import { config } from "../../config/env.js";

/**
 * Writes the httpOnly refresh-token cookie. Shared by every sign-in path
 * (password, MFA, Google, passkey) so they all set exactly the same cookie.
 */
export function setRefreshCookie(
  res: Response,
  rawRefreshToken: string,
  req?: Request,
): void {
  const maxAge = config.jwt.refreshExpiresInDays * 24 * 60 * 60 * 1000;
  const isSecure =
    req !== undefined
      ? Boolean(
          req.secure ||
          req.headers["x-forwarded-proto"] === "https" ||
          config.cookies.secure,
        )
      : config.cookies.secure;

  // Exactly one Set-Cookie header scoped strictly to config.cookies.path
  res.cookie(config.cookies.refreshCookieName, rawRefreshToken, {
    httpOnly: true,
    secure: isSecure,
    sameSite: config.cookies.sameSite,
    domain: config.cookies.domain,
    path: config.cookies.path,
    maxAge,
  });
}
