"use client";

import React, { useState } from "react";
import { Loader2, ShieldPlus } from "lucide-react";
import { UserRole } from "@daih/types";
import { api } from "@daih/api-client";
import { useToast } from "@daih/ui";
import { apiErrorMessage } from "../../lib/api-errors";

const STAFF_ROLE_OPTIONS: ReadonlyArray<{ value: UserRole; label: string }> = [
  { value: UserRole.SUPER_ADMIN, label: "Super Admin" },
  { value: UserRole.OPERATIONS_ADMIN, label: "Operations Admin" },
  { value: UserRole.FINANCE_OFFICER, label: "Finance Officer" },
  { value: UserRole.RECEPTION_OFFICER, label: "Reception Officer" },
  { value: UserRole.SECURITY_OFFICER, label: "Security Officer" },
  { value: UserRole.MANAGEMENT_VIEWER, label: "Management Viewer" },
];

export interface MakeStaffPanelProps {
  userId: string;
  memberName: string;
  memberEmail: string;
  onPromoted: () => void;
}

/**
 * Super-admin control on the member details window: turns the member's
 * account into a staff account. Requires an explicit role choice and a
 * confirmation tick, because the person loses access to the member app.
 */
export function MakeStaffPanel({
  userId,
  memberName,
  memberEmail,
  onPromoted,
}: MakeStaffPanelProps) {
  const toast = useToast();
  const [isOpen, setIsOpen] = useState(false);
  const [role, setRole] = useState<UserRole | "">("");
  const [confirmed, setConfirmed] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = role !== "" && confirmed && !isSaving;

  const handleSubmit = async () => {
    if (role === "") return;
    setIsSaving(true);
    setError(null);
    try {
      await api.adminUsers.promoteMember(userId, role);
      toast.success(
        `${memberName} is now staff. A setup link will be emailed to ${memberEmail}.`,
      );
      onPromoted();
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't give this member staff access."));
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="inline-flex items-center gap-1.5 px-4 py-2 bg-white border border-[#23055c]/30 rounded-xl font-bold text-xs text-[#23055c] hover:bg-purple-50 transition-colors cursor-pointer shadow-xs"
      >
        <ShieldPlus className="w-4 h-4" /> Make staff…
      </button>
    );
  }

  return (
    <div className="w-full space-y-3 p-4 rounded-xl border border-amber-200 bg-amber-50 text-xs text-slate-800">
      <p className="font-bold text-slate-900">Give {memberName} staff access</p>
      <p>
        Their account becomes a staff account. They will{" "}
        <strong>no longer be able to sign in to the member app</strong>; their
        bookings and coins stay on record. They are signed out everywhere and
        get a one-hour email link to set their staff password (this replaces any
        member password). Any MFA they had is reset, so they set it up again at
        their first admin sign-in.
      </p>

      <label className="block">
        <span className="font-bold text-slate-700">Staff role</span>
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as UserRole | "")}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
        >
          <option value="">Choose a role…</option>
          {STAFF_ROLE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      <label className="flex items-start gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          className="mt-0.5"
        />
        <span>I understand {memberEmail} will lose member app access.</span>
      </label>

      {error && (
        <p role="alert" className="font-semibold text-red-700">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => {
            setIsOpen(false);
            setError(null);
          }}
          className="px-3 py-2 rounded-xl font-bold text-slate-600 hover:bg-white cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={handleSubmit}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl font-bold text-white bg-[#23055c] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          Give staff access
        </button>
      </div>
    </div>
  );
}
