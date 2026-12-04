"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Download, Trash2, ShieldCheck, AlertTriangle, Loader2 } from "lucide-react";
import { safeReadJson } from "@/lib/http-client";

export function DataRightsCard() {
  const router = useRouter();
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; message: string } | null>(null);

  const handleExportData = async () => {
    setExporting(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/user/data-export", { cache: "no-store" });
      const res = await safeReadJson<Record<string, unknown>>(response);
      if (!res.ok || !res.data) {
        setFeedback({
          type: "err",
          message: res.error || "Failed to export account data.",
        });
        return;
      }
      const blob = new Blob([JSON.stringify(res.data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `wellqc-data-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setFeedback({
        type: "ok",
        message: "Personal data archive downloaded (NDPA 2023 / GDPR Art. 20).",
      });
    } catch {
      setFeedback({
        type: "err",
        message: "Network error while exporting your data.",
      });
    } finally {
      setExporting(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (confirmText.trim().toUpperCase() !== "DELETE") {
      setFeedback({
        type: "err",
        message: "Please type DELETE in all caps to confirm account erasure.",
      });
      return;
    }

    setDeleting(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/user/account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });
      const res = await safeReadJson<{ message?: string }>(response);
      if (!res.ok) {
        setFeedback({
          type: "err",
          message: res.error || "Unable to delete account.",
        });
        return;
      }
      try {
        localStorage.removeItem("wellqc_upload_workspace");
        localStorage.removeItem("wellqc_latest_committed_well");
        localStorage.removeItem("wellqc_active_user_id");
      } catch {}
      router.replace("/");
      router.refresh();
    } catch {
      setFeedback({
        type: "err",
        message: "Network error while deleting account.",
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="p-4 rounded-xl bg-wellqc-panel border border-wellqc-border space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <h4 className="text-xs font-bold text-white flex items-center space-x-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden="true" />
          <span>NDPA 2023 &amp; GDPR Data Rights (Portability &amp; Erasure)</span>
        </h4>
        <div className="flex items-center gap-3 text-[11px] font-mono">
          <Link href="/privacy" className="text-cyan-400 hover:underline">
            Privacy Policy
          </Link>
          <span className="text-slate-600" aria-hidden="true">
            &bull;
          </span>
          <Link href="/terms" className="text-cyan-400 hover:underline">
            Terms of Service
          </Link>
        </div>
      </div>

      <p className="text-xs text-slate-300 leading-relaxed">
        Exercise your statutory rights under the Nigeria Data Protection Act (NDPA 2023) and GDPR:
        download a portable JSON copy of your account records or permanently erase your account and
        all owned well logs from PostgreSQL and Cloudflare R2.
      </p>

      {feedback && (
        <div
          role="status"
          className={`px-3 py-2 rounded-lg text-xs font-mono border ${
            feedback.type === "ok"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
              : "bg-rose-500/10 border-rose-500/30 text-rose-300"
          }`}
        >
          {feedback.message}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => void handleExportData()}
          disabled={exporting}
          className="px-3.5 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 text-xs font-mono font-bold flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
        >
          {exporting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span>{exporting ? "Preparing Archive..." : "Export My Data (JSON)"}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setShowDeleteConfirm((prev) => !prev);
            setConfirmText("");
            setFeedback(null);
          }}
          className="px-3.5 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-mono font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Delete My Account</span>
        </button>
      </div>

      {showDeleteConfirm && (
        <div className="p-3.5 rounded-xl bg-rose-950/30 border border-rose-500/40 space-y-3">
          <div className="flex items-start gap-2 text-xs text-rose-200">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            <p>
              This action is <strong>irreversible</strong>. All owned wells, LAS files in Cloudflare
              R2, custom aliases, and profile data will be permanently purged. Type{" "}
              <code className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-200 font-bold">
                DELETE
              </code>{" "}
              below to confirm.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <input
              type="text"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="Type DELETE to confirm"
              aria-label="Type DELETE to confirm permanent account deletion"
              className="flex-1 bg-wellqc-card border border-rose-500/40 rounded-lg px-3 py-1.5 text-xs font-mono text-white placeholder:text-slate-400 focus:outline-none focus:border-rose-400"
            />
            <button
              type="button"
              disabled={deleting || confirmText.trim().toUpperCase() !== "DELETE"}
              onClick={() => void handleDeleteAccount()}
              className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-mono font-bold transition-colors cursor-pointer"
            >
              {deleting ? "Erasing Account..." : "Confirm Permanent Erasure"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
