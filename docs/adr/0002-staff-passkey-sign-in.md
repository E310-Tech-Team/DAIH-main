# ADR 0002 — Passwordless passkey sign-in for staff (admin portal)

- **Status:** Accepted (2026-12-07), implementation in progress on `feat/staff-passkeys`
- **Decided by:** Zacchaeus James (product owner), 2026-12-07
- **Related:** [ADR 0001](0001-auth-session-and-identity-events.md), [05-Backend-Schema](../05-Backend-Schema.md), [03-App-Flow](../03-App-Flow.md)

## Context

Every staff role must use MFA (authenticator app or email code) after a
password. Staff asked for passkeys (Touch ID, Face ID, Windows Hello, a phone)
as an alternative to the authenticator app.

## Decision

1. **Passwordless.** A passkey signs a staff member in on its own, with no
   password and no code step. WebAuthn with `userVerification: "required"`
   proves possession of the device _and_ the person (biometric or device PIN),
   so it already meets the MFA requirement.
2. **Admin portal only.** The relying party is the admin portal
   (`FRONTEND_ADMIN_URL`; RP ID = its hostname, `admin.daihworkspace.com` in
   production). The kiosk and the member app are unchanged.
3. **Fallback stays.** Password + MFA keeps working for everyone. A lost device
   is handled by signing in the usual way and removing the passkey; a super
   admin can remove all of a person's passkeys.
4. **Staff only.** Registration and sign-in refuse `CUSTOMER` accounts and
   deactivated accounts. Registration requires a signed-in staff session (which
   already passed MFA).
5. **Discoverable credentials.** Sign-in sends an empty `allowCredentials` list
   so the browser offers the person's passkeys without asking for an email
   first; the credential ID identifies the account.
6. **Challenges** are random, stored in Redis for 5 minutes under an opaque
   `challengeId`, and deleted on first read (single use). Sign-in challenges are
   not tied to a user; registration challenges are tied to the session's user.
7. **Counter check.** The stored signature counter must increase when the
   authenticator reports one; a non-increasing non-zero counter is refused as a
   possible cloned key. Synced passkeys that always report 0 are allowed.
8. **Library:** `@simplewebauthn/server` and `@simplewebauthn/browser` (v11+
   API: `startRegistration({ optionsJSON })`, `WebAuthnCredential`).

9. **Step-up to add a passkey.** `registration/options` requires the person's
   current password, so a stolen short-lived session cannot mint a permanent
   passkey. Up to 10 passkeys per account.
10. **Lost device.** A super admin removing a person's passkeys also revokes all
    of that person's sessions in the same transaction.
11. **Parity with password login.** Sign-in also requires a verified email, and
    a discoverable passkey's `userHandle` must name the same account.
12. **Rate limits.** Passkey routes use their own IP-keyed limiter (60 per 15
    minutes), not the email-keyed login limiter.

## Data

New table `staff_passkeys`: `id`, `userId` → User (cascade delete),
`credentialId` (base64url, unique), `publicKey` (bytes), `counter` (bigint),
`transports` (text[]), `deviceType`, `backedUp`, `name` (person's label),
`createdAt`, `lastUsedAt`.

## API

| Method | Path                                        | Access                                                                 |
| ------ | ------------------------------------------- | ---------------------------------------------------------------------- |
| POST   | `/identity/passkeys/registration/options`   | Signed-in staff                                                        |
| POST   | `/identity/passkeys/registration/verify`    | Signed-in staff                                                        |
| GET    | `/identity/passkeys`                        | Signed-in staff (own)                                                  |
| DELETE | `/identity/passkeys/:id`                    | Signed-in staff (own)                                                  |
| DELETE | `/identity/admin/users/:userId/passkeys`    | Super admin                                                            |
| POST   | `/identity/passkeys/authentication/options` | Public, rate-limited                                                   |
| POST   | `/identity/passkeys/authentication/verify`  | Public, rate-limited; issues the same session as a completed MFA login |

Audit actions: `PASSKEY_REGISTERED`, `PASSKEY_REMOVED`, `PASSKEY_LOGIN`,
`PASSKEYS_REMOVED_BY_ADMIN`.

## Consequences

- One forward-only migration (new table only; no change to existing rows).
- `WEBAUTHN_RP_ID` and `WEBAUTHN_RP_NAME` may be set; otherwise the RP ID is
  derived from `FRONTEND_ADMIN_URL`. Passkeys registered against one hostname do
  not work on another (by WebAuthn design), so changing the admin hostname
  means re-registering.
- Losing staff access deletes the person's passkeys in the same transaction
  (audit `PASSKEYS_PURGED`, with the reason): account deactivation, staff
  access switched off (`isVerified: false`), and demotion to member. A move
  between staff roles keeps them, because a passkey proves who the person is
  and the role is read fresh at every sign-in. Reactivation or re-promotion
  therefore never revives an old device; the person registers again.
- Anyone holding an unlocked device with a registered passkey can sign in as
  that staff member; that is the same trust model as the device's own lock.
