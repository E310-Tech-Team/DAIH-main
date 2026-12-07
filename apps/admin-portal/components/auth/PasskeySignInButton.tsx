"use client";

import React, { useEffect, useState } from "react";
import { Fingerprint, Loader2 } from "lucide-react";
import type { UserProfile } from "@daih/types";
import {
  passkeyErrorMessage,
  passkeysSupported,
  signInWithPasskey,
} from "../../lib/passkeys";

export interface PasskeySignInButtonProps {
  disabled?: boolean;
  onSignedIn: (token: string, user: UserProfile) => void;
  onError: (message: string) => void;
}

/**
 * Passwordless staff sign-in (ADR 0002). Hidden on browsers without
 * WebAuthn; password + MFA stays available above it.
 */
export function PasskeySignInButton({
  disabled,
  onSignedIn,
  onError,
}: PasskeySignInButtonProps) {
  const [isSupported, setIsSupported] = useState(false);
  const [isWorking, setIsWorking] = useState(false);

  // Read after mount: the server render has no `window`.
  useEffect(() => setIsSupported(passkeysSupported()), []);

  if (!isSupported) return null;

  const handleClick = async () => {
    setIsWorking(true);
    try {
      const { token, user } = await signInWithPasskey();
      onSignedIn(token, user);
    } catch (error) {
      onError(
        passkeyErrorMessage(error, "That passkey could not sign you in."),
      );
    } finally {
      setIsWorking(false);
    }
  };

  return (
    <>
      <div className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        <span className="h-px flex-1 bg-slate-200" />
        or
        <span className="h-px flex-1 bg-slate-200" />
      </div>
      <button
        type="button"
        onClick={handleClick}
        disabled={disabled || isWorking}
        className="w-full py-3 rounded-xl border border-[#23055c]/25 bg-white text-[#23055c] font-bold text-sm hover:bg-[#f8f5ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#392271]/40 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
      >
        {isWorking ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : (
          <Fingerprint className="w-4 h-4" />
        )}
        {isWorking ? "Waiting for your passkey…" : "Sign in with a passkey"}
      </button>
    </>
  );
}
