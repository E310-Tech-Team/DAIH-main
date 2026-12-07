"use client";

import React, { useState } from "react";
import { Fingerprint, Loader2 } from "lucide-react";
import { api } from "@daih/api-client";
import { useToast } from "@daih/ui";
import { apiErrorMessage } from "../../lib/api-errors";

export interface RemovePasskeysControlProps {
  userId: string;
  staffName: string;
}

/**
 * Super admin control for a lost or stolen device: removes every passkey on
 * the person's account. They can still sign in with password + MFA.
 */
export function RemovePasskeysControl({
  userId,
  staffName,
}: RemovePasskeysControlProps) {
  const toast = useToast();
  const [isConfirming, setIsConfirming] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);

  const handleRemove = async () => {
    setIsRemoving(true);
    try {
      const { removed } = await api.passkeys.removeAllForUser(userId);
      toast.success(
        removed === 0
          ? `${staffName} had no passkeys.`
          : `Removed ${removed} passkey(s) from ${staffName}.`,
        { title: "Passkeys" },
      );
      setIsConfirming(false);
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't remove the passkeys."));
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <div className="p-3 rounded-xl border border-[#EBE7F5] bg-[#F8F9FA] text-xs space-y-2">
      <p className="font-bold text-slate-700 flex items-center gap-1.5">
        <Fingerprint className="w-4 h-4 text-[#23055c]" /> Passkeys
      </p>
      {isConfirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-600">
            Remove all of {staffName}'s passkeys?
          </span>
          <button
            type="button"
            onClick={() => setIsConfirming(false)}
            disabled={isRemoving}
            className="px-2.5 py-1.5 rounded-lg font-bold text-slate-600 hover:bg-white cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleRemove}
            disabled={isRemoving}
            className="px-2.5 py-1.5 rounded-lg font-bold text-white bg-red-600 hover:bg-red-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
          >
            {isRemoving && <Loader2 className="w-3 h-3 animate-spin" />}
            Remove all
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-slate-500">
            Lost device? They can still sign in with password + MFA.
          </span>
          <button
            type="button"
            onClick={() => setIsConfirming(true)}
            className="px-2.5 py-1.5 rounded-lg font-bold text-red-700 hover:bg-red-50 cursor-pointer"
          >
            Remove passkeys
          </button>
        </div>
      )}
    </div>
  );
}
