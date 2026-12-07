import { NextFunction, Request, Response } from "express";
import { AuthRequest } from "../../../middleware/auth.middleware.js";
import { computeFingerprint } from "../../../utils/fingerprint.js";
import { setRefreshCookie } from "../refresh-cookie.js";
import { passkeyService } from "./passkey.service.js";
import { finishPasskeySignIn, startPasskeySignIn } from "./passkey-sign-in.js";

type Handler = (req: Request, res: Response) => Promise<void>;

/** Express adapter: forwards rejections to the error handler. */
const handle =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

const actorId = (req: Request): string => (req as AuthRequest).user!.id;

export const passkeyController = {
  startRegistration: handle(async (req, res) => {
    const data = await passkeyService.startRegistration(
      actorId(req),
      req.body.password,
    );
    res.json({ success: true, data });
  }),

  finishRegistration: handle(async (req, res) => {
    const data = await passkeyService.finishRegistration(
      actorId(req),
      req.body,
    );
    res.status(201).json({
      success: true,
      message: `Passkey "${data.name}" added. You can now sign in with it.`,
      data,
    });
  }),

  listOwn: handle(async (req, res) => {
    const data = await passkeyService.listOwn(actorId(req));
    res.json({ success: true, data });
  }),

  removeOwn: handle(async (req, res) => {
    await passkeyService.removeOwn(actorId(req), String(req.params.passkeyId));
    res.json({ success: true, message: "Passkey removed." });
  }),

  removeAllForUser: handle(async (req, res) => {
    const data = await passkeyService.removeAllForUser(
      String(req.params.userId),
      actorId(req),
    );
    res.json({
      success: true,
      message: `${data.removed} passkey(s) removed.`,
      data,
    });
  }),

  startSignIn: handle(async (_req, res) => {
    const data = await startPasskeySignIn();
    res.json({ success: true, data });
  }),

  finishSignIn: handle(async (req, res) => {
    const result = await finishPasskeySignIn(req.body, {
      ipAddress: req.ip,
      userAgent: req.headers["user-agent"],
      deviceFingerprint: computeFingerprint(req),
      portal: "admin",
    });
    setRefreshCookie(res, result.rawRefreshToken, req);
    // The refresh token travels only in the httpOnly cookie.
    res.json({
      success: true,
      data: { token: result.accessToken, user: result.user },
    });
  }),
};
