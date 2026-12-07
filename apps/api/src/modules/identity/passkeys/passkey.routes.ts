import { Router } from "express";
import { UserRole } from "@daih/types";
import { authenticate } from "../../../middleware/auth.middleware.js";
import {
  requireRoles,
  requireStaff,
} from "../../../middleware/rbac.middleware.js";
import { validateBody } from "../../../middleware/validate.middleware.js";
import { passkeyRateLimiter } from "../../../middleware/rate-limit.middleware.js";
import { passkeyController } from "./passkey.controller.js";
import {
  passkeyAuthenticationVerifySchema,
  passkeyRegistrationOptionsSchema,
  passkeyRegistrationVerifySchema,
} from "./passkey.schema.js";

/** Staff passkeys for the admin portal (ADR 0002). Mounted under /identity. */
export const passkeyRouter = Router();

// ── Signed-in staff manage their own passkeys ──────────────────────────────
passkeyRouter.post(
  "/passkeys/registration/options",
  authenticate,
  requireStaff(),
  validateBody(passkeyRegistrationOptionsSchema),
  passkeyController.startRegistration,
);
passkeyRouter.post(
  "/passkeys/registration/verify",
  authenticate,
  requireStaff(),
  validateBody(passkeyRegistrationVerifySchema),
  passkeyController.finishRegistration,
);
passkeyRouter.get(
  "/passkeys",
  authenticate,
  requireStaff(),
  passkeyController.listOwn,
);
passkeyRouter.delete(
  "/passkeys/:passkeyId",
  authenticate,
  requireStaff(),
  passkeyController.removeOwn,
);

// ── Super admin: a lost or stolen device ───────────────────────────────────
passkeyRouter.delete(
  "/admin/users/:userId/passkeys",
  authenticate,
  requireRoles([UserRole.SUPER_ADMIN]),
  passkeyController.removeAllForUser,
);

// ── Public sign-in, rate-limited per IP ───────────────────────
passkeyRouter.post(
  "/passkeys/authentication/options",
  passkeyRateLimiter,
  passkeyController.startSignIn,
);
passkeyRouter.post(
  "/passkeys/authentication/verify",
  passkeyRateLimiter,
  validateBody(passkeyAuthenticationVerifySchema),
  passkeyController.finishSignIn,
);
