"use client";

import React, { useEffect, useState } from "react";
import { Building2, CheckCircle2, X } from "lucide-react";
import { WorkspaceShareChooser } from "./workspace-share-chooser";
import { resetMeCache } from "@/lib/user-local-data";

interface PendingWorkspaceInvite {
  id: string;
  token: string;
  organizationId: string;
  workspaceName: string;
  invitedByName: string;
  planTier: string;
  expiresAt: string;
}

export function WorkspaceInviteBanner() {
  const [invites, setInvites] = useState<PendingWorkspaceInvite[]>([]);
  const [acceptingInvite, setAcceptingInvite] = useState<PendingWorkspaceInvite | null>(null);
  const [shareWellIds, setShareWellIds] = useState<string[]>([]);
  const [shareAliasIds, setShareAliasIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/organization/invites/mine", { cache: "no-store" });
        if (active && res.ok) {
          const data = await res.json();
          setInvites(Array.isArray(data.invites) ? data.invites : []);
        }
      } catch {
        // non-blocking
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleDecline = async (inv: PendingWorkspaceInvite) => {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/organization/invites/${encodeURIComponent(inv.token)}/decline`, {
        method: "POST",
      });
      if (res.ok) {
        setInvites((prev) => prev.filter((i) => i.token !== inv.token));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmAccept = async () => {
    if (!acceptingInvite) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/organization/invites/${encodeURIComponent(acceptingInvite.token)}/accept`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            wellIds: shareWellIds,
            aliasIds: shareAliasIds,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice({
          type: "error",
          text: data.detail || "Couldn't accept this workspace invitation.",
        });
        return;
      }
      setNotice({
        type: "success",
        text: data.message || `You joined ${acceptingInvite.workspaceName}.`,
      });
      setInvites((prev) => prev.filter((i) => i.token !== acceptingInvite.token));
      setAcceptingInvite(null);
      resetMeCache();
      window.dispatchEvent(new Event("wellqc_user_updated"));
    } catch {
      setNotice({ type: "error", text: "Couldn't reach the server. Please try again." });
    } finally {
      setSubmitting(false);
    }
  };

  if (invites.length === 0 && !notice) return null;

  return (
    <div className="px-3 sm:px-4 md:px-5 pt-3 space-y-2 bg-wellqc-dark">
      {notice && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs font-mono flex items-center justify-between gap-2 ${
            notice.type === "success"
              ? "bg-emerald-500/10 border-emerald-500/35 text-emerald-200"
              : "bg-red-500/10 border-red-500/35 text-red-200"
          }`}
        >
          <span className="flex items-center gap-2">
            {notice.type === "success" && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
            {notice.text}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-slate-400 hover:text-white"
            aria-label="Dismiss"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {invites.map((inv) => (
        <div
          key={inv.token}
          className="px-4 py-3 rounded-xl bg-purple-500/10 border border-purple-500/35 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <Building2 className="w-4 h-4 text-purple-300 shrink-0 mt-0.5" />
            <div className="text-xs">
              <p className="text-white font-semibold">
                <strong>{inv.workspaceName}</strong> has invited you to join their workspace (invited by {inv.invitedByName})
              </p>
              <p className="text-[11px] text-slate-300 mt-0.5">
                Joining lets you see shared workspace wells and company aliases. Your existing wells stay personal unless you choose to share them.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleDecline(inv)}
              className="px-3 py-1.5 rounded-lg border border-slate-600 text-xs font-mono text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Decline
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setShareWellIds([]);
                setShareAliasIds([]);
                setAcceptingInvite(inv);
              }}
              className="px-3.5 py-1.5 rounded-lg bg-purple-500 hover:bg-purple-400 text-white text-xs font-mono font-bold transition-colors cursor-pointer"
            >
              Accept
            </button>
          </div>
        </div>
      ))}

      {/* Accept Invite Modal with Share Chooser (Items 44 & 45) */}
      {acceptingInvite && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-wellqc-card border border-wellqc-border rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-5 py-4 border-b border-wellqc-border flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold font-mono text-white">
                  Join {acceptingInvite.workspaceName}
                </h3>
                <p className="text-[11px] text-slate-400">
                  Choose any existing wells or aliases you want to share with the workspace
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAcceptingInvite(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto">
              <WorkspaceShareChooser
                selectedWellIds={shareWellIds}
                selectedAliasIds={shareAliasIds}
                onChange={({ wellIds, aliasIds }) => {
                  setShareWellIds(wellIds);
                  setShareAliasIds(aliasIds);
                }}
              />
            </div>

            <div className="px-5 py-3.5 border-t border-wellqc-border flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setAcceptingInvite(null)}
                className="px-3.5 py-2 rounded-xl border border-wellqc-border text-xs font-mono text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirmAccept}
                className="px-4 py-2 rounded-xl bg-purple-500 hover:bg-purple-400 text-white text-xs font-mono font-bold disabled:opacity-40 cursor-pointer"
              >
                {submitting ? "Joining..." : `Join ${acceptingInvite.workspaceName}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
