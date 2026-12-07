"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Fingerprint, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { api, type StaffPasskeySummary } from "@daih/api-client";
import { useToast } from "@daih/ui";
import {
  passkeyErrorMessage,
  passkeysSupported,
  registerPasskey,
} from "../../lib/passkeys";

const NAME_MAX_LENGTH = 60;

const formatDate = (value: string | null): string =>
  value
    ? new Date(value).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "Never";

/**
 * Lets a staff member add, see and remove passkeys (ADR 0002). A passkey
 * signs them in without a password or code; password + MFA keeps working.
 */
export function PasskeysPanel() {
  const toast = useToast();
  const [passkeys, setPasskeys] = useState<StaffPasskeySummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSupported, setIsSupported] = useState(true);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPasskeys = useCallback(async () => {
    try {
      setPasskeys(await api.passkeys.list());
    } catch (err) {
      setError(passkeyErrorMessage(err, "Couldn't load your passkeys."));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    setIsSupported(passkeysSupported());
    void loadPasskeys();
  }, [loadPasskeys]);

  const handleAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    const label = name.trim();
    if (!label || !password) return;
    setIsAdding(true);
    setError(null);
    try {
      const added = await registerPasskey(label, password);
      setPasskeys((current) => [...current, added]);
      setName("");
      setPassword("");
      toast.success(`"${added.name}" can now sign you in.`, {
        title: "Passkey added",
      });
    } catch (err) {
      setError(passkeyErrorMessage(err, "Couldn't add the passkey."));
    } finally {
      setIsAdding(false);
    }
  };

  const handleRemove = async (passkey: StaffPasskeySummary) => {
    setRemovingId(passkey.id);
    setError(null);
    try {
      await api.passkeys.remove(passkey.id);
      setPasskeys((current) => current.filter((p) => p.id !== passkey.id));
      toast.success(`"${passkey.name}" removed.`, { title: "Passkey removed" });
    } catch (err) {
      setError(passkeyErrorMessage(err, "Couldn't remove the passkey."));
    } finally {
      setRemovingId(null);
      setConfirmingId(null);
    }
  };

  return (
    <section
      aria-labelledby="passkeys-heading"
      className="bg-white rounded-3xl p-6 sm:p-8 border border-[#EBE7F5] shadow-xs space-y-5"
    >
      <div>
        <h3
          id="passkeys-heading"
          className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2"
        >
          <Fingerprint className="w-5 h-5 text-[#23055c]" />
          Passkeys
        </h3>
        <p className="text-xs text-slate-500 mt-0.5 max-w-prose">
          Sign in with your fingerprint, face or device PIN instead of a
          password and code. Your password and MFA still work if you don't have
          this device with you.
        </p>
      </div>

      {error && (
        <p
          role="alert"
          className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2"
        >
          {error}
        </p>
      )}

      {isLoading ? (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading your passkeys…
        </div>
      ) : passkeys.length === 0 ? (
        <p className="text-xs text-slate-500 italic">
          You haven't added a passkey yet.
        </p>
      ) : (
        <ul className="divide-y divide-[#EBE7F5] border border-[#EBE7F5] rounded-2xl">
          {passkeys.map((passkey) => (
            <li
              key={passkey.id}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <KeyRound className="w-4 h-4 text-[#23055c] shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900 truncate">
                    {passkey.name}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Added {formatDate(passkey.createdAt)} · Last used{" "}
                    {formatDate(passkey.lastUsedAt)}
                    {passkey.backedUp ? " · Synced" : ""}
                  </p>
                </div>
              </div>
              {confirmingId === passkey.id ? (
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[11px] text-slate-600">
                    Remove this passkey?
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmingId(null)}
                    disabled={removingId === passkey.id}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemove(passkey)}
                    disabled={removingId === passkey.id}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-bold text-white bg-red-600 hover:bg-red-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                  >
                    {removingId === passkey.id && (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    )}
                    Remove
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingId(passkey.id)}
                  aria-label={`Remove passkey ${passkey.name}`}
                  className="self-start sm:self-auto px-2.5 py-1.5 rounded-lg text-xs font-bold text-red-700 hover:bg-red-50 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {isSupported ? (
        <form
          onSubmit={handleAdd}
          className="flex flex-col sm:flex-row gap-2 sm:items-end"
        >
          <label className="flex-1 block">
            <span className="block text-xs font-bold text-slate-700 mb-1">
              Name this device
            </span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={NAME_MAX_LENGTH}
              placeholder="e.g. MacBook Touch ID"
              disabled={isAdding}
              className="w-full h-11 px-3.5 bg-[#F8F9FA] border border-[#EBE7F5] rounded-xl text-xs font-medium text-slate-800 focus:outline-none focus:border-[#23055c] disabled:opacity-60"
            />
          </label>
          <label className="sm:w-56 block">
            <span className="block text-xs font-bold text-slate-700 mb-1">
              Current password
            </span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={isAdding}
              className="w-full h-11 px-3.5 bg-[#F8F9FA] border border-[#EBE7F5] rounded-xl text-xs font-medium text-slate-800 focus:outline-none focus:border-[#23055c] disabled:opacity-60"
            />
          </label>
          <button
            type="submit"
            disabled={isAdding || !name.trim() || !password}
            className="h-11 px-4 rounded-xl text-xs font-bold text-white bg-[#23055c] hover:bg-[#392271] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isAdding ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Plus className="w-4 h-4" />
            )}
            {isAdding ? "Follow your device's prompt…" : "Add a passkey"}
          </button>
        </form>
      ) : (
        <p className="text-xs text-slate-500">
          This browser can't create passkeys. Try a recent Chrome, Safari or
          Edge.
        </p>
      )}
    </section>
  );
}
