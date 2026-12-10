"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Database,
  Loader2,
  Plus,
  RefreshCw,
  User as UserIcon,
  X,
} from "lucide-react";
import {
  CustomAliasEntry,
  StandardCurveDef,
  validateAliasForCurve,
} from "@/lib/las/standardiser";
import { extractAliasError } from "@/lib/alias-messages";
import { safeReadJson } from "@/lib/http-client";

export interface AffectedWellItem {
  id: string;
  name: string;
  fileName: string;
  qualityScore: number | null;
  qualityGrade: string;
  curveMnemonic: string;
  currentStandardMnemonic: string;
}

export interface RecheckResultItem {
  wellId: string;
  wellName: string;
  beforeScore: number | null;
  afterScore: number;
  beforeGrade: string;
  afterGrade: string;
  resolvedMissing: string[];
  newlyMissing: string[];
  summary: string;
}

interface AliasDialogProps {
  open: boolean;
  onClose: () => void;
  initialAlias?: string;
  initialCurve?: string;
  curves: StandardCurveDef[];
  customAliases: CustomAliasEntry[];
  currentUserName: string;
  currentUserId?: string;
  hasWorkspace: boolean;
  workspaceName?: string | null;
  onSaved: (payload: {
    alias: string;
    standardMnemonic: string;
    aliases: CustomAliasEntry[];
    recheckResults: RecheckResultItem[];
  }) => void;
}

export function AliasDialog({
  open,
  onClose,
  initialAlias = "",
  initialCurve = "GR",
  curves,
  customAliases,
  currentUserName,
  currentUserId,
  hasWorkspace,
  workspaceName,
  onSaved,
}: AliasDialogProps) {
  const [aliasInput, setAliasInput] = useState(initialAlias);
  const [targetCurve, setTargetCurve] = useState(initialCurve);
  const [scope, setScope] = useState<"personal" | "company">(hasWorkspace ? "company" : "personal");
  const [suggestGlobal, setSuggestGlobal] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Item 38: Live affected-wells lookup
  const [checkingWells, setCheckingWells] = useState(false);
  const [affectedWells, setAffectedWells] = useState<AffectedWellItem[]>([]);
  const [selectedWellIds, setSelectedWellIds] = useState<Set<string>>(new Set());

  // Live client validation
  const liveValidation = useMemo(() => {
    if (!aliasInput.trim()) return null;
    return validateAliasForCurve(aliasInput, targetCurve, undefined, customAliases, currentUserId);
  }, [aliasInput, targetCurve, customAliases, currentUserId]);

  // Debounced affected wells check (Item 38)
  useEffect(() => {
    if (!open) return;
    const trimmed = aliasInput.trim();
    const shouldCheck = Boolean(trimmed) && !(liveValidation && !liveValidation.valid);

    let cancelled = false;
    const timer = setTimeout(async () => {
      if (!shouldCheck) {
        if (!cancelled) {
          setAffectedWells([]);
          setSelectedWellIds(new Set());
          setCheckingWells(false);
        }
        return;
      }
      if (!cancelled) setCheckingWells(true);
      try {
        const res = await fetch("/api/standardisation/aliases/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ alias: trimmed, scope }),
        });
        if (!cancelled && res.ok) {
          const parsed = await safeReadJson<{ affectedWells?: AffectedWellItem[] }>(res);
          const list = Array.isArray(parsed.data?.affectedWells) ? parsed.data.affectedWells : [];
          setAffectedWells(list);
          setSelectedWellIds(new Set(list.map((w) => w.id)));
        }
      } catch {
        // Non-blocking
      } finally {
        if (!cancelled) setCheckingWells(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, aliasInput, scope, liveValidation]);

  if (!open) return null;

  const toggleWell = (id: string) => {
    setSelectedWellIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSave = async (applyToSelectedWells: boolean) => {
    const trimmed = aliasInput.trim();
    const validation = validateAliasForCurve(trimmed, targetCurve, undefined, customAliases, currentUserId);
    if (!validation.valid) {
      setErrorMsg(validation.error || "Type the curve name used in your LAS file.");
      return;
    }

    setErrorMsg(null);
    setIsSaving(true);
    try {
      const res = await fetch("/api/standardisation/aliases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          standardMnemonic: targetCurve,
          alias: trimmed,
          scope: hasWorkspace ? scope : "personal",
          suggestGlobal,
          applyToWells: applyToSelectedWells ? Array.from(selectedWellIds) : [],
        }),
      });
      const parsed = await safeReadJson<{
        aliases?: CustomAliasEntry[];
        recheckResults?: RecheckResultItem[];
        detail?: unknown;
        error?: string;
        message?: string;
      }>(res);
      const data = parsed.data;

      if (!res.ok) {
        setErrorMsg(extractAliasError(res, data ?? { error: parsed.error }, "save"));
        return;
      }

      onSaved({
        alias: trimmed,
        standardMnemonic: targetCurve,
        aliases: Array.isArray(data?.aliases) ? data.aliases : customAliases,
        recheckResults: Array.isArray(data?.recheckResults) ? data.recheckResults : [],
      });
      onClose();
    } catch {
      setErrorMsg(extractAliasError(null, null, "save"));
    } finally {
      setIsSaving(false);
    }
  };

  const selectedCount = selectedWellIds.size;
  const displayError = errorMsg || (liveValidation && !liveValidation.valid ? liveValidation.error : null);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="alias-dialog-title"
    >
      <div className="bg-wellqc-panel border border-wellqc-border rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-wellqc-border bg-wellqc-card/60">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center">
              <Plus className="w-4 h-4 text-cyan-400" />
            </div>
            <div>
              <h2 id="alias-dialog-title" className="text-sm font-bold text-white font-mono">
                Map Custom Curve Alias
              </h2>
              <p className="text-[11px] text-slate-400">
                Map a vendor curve name from your LAS file to a standard curve type
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="text-slate-400 hover:text-white p-1 rounded-lg transition-colors"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Curve Name Input (Item 48: any LAS characters up to 255) */}
          <div className="space-y-1.5">
            <label className="block text-xs font-mono font-semibold text-slate-200">
              Curve name in your LAS file
            </label>
            <input
              type="text"
              value={aliasInput}
              onChange={(e) => {
                setAliasInput(e.target.value);
                setErrorMsg(null);
              }}
              placeholder="e.g. GAMX, GR CORR, GR/K, RHOZ_1"
              className="w-full px-3 py-2 bg-wellqc-card border border-wellqc-border rounded-xl text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
              autoFocus
            />
          </div>

          {/* Standard Curve Type Selector */}
          <div className="space-y-1.5">
            <label className="block text-xs font-mono font-semibold text-slate-200">
              Map to standard curve type
            </label>
            <select
              value={targetCurve}
              onChange={(e) => {
                setTargetCurve(e.target.value);
                setErrorMsg(null);
              }}
              className="w-full px-3 py-2 bg-wellqc-card border border-wellqc-border rounded-xl text-sm font-mono text-white focus:outline-none focus:border-cyan-400"
            >
              {curves.map((c) => (
                <option key={c.standardMnemonic} value={c.standardMnemonic}>
                  {c.standardMnemonic} — {c.name} ({c.standardUnit})
                </option>
              ))}
            </select>
          </div>

          {/* Item 41: Who should use this alias? */}
          <div className="space-y-1.5">
            <label className="block text-xs font-mono font-semibold text-slate-200">
              Who should use this alias?
            </label>
            {hasWorkspace ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setScope("personal")}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    scope === "personal"
                      ? "bg-cyan-500/15 border-cyan-400 text-white"
                      : "bg-wellqc-card border-wellqc-border text-slate-300 hover:border-slate-500"
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-bold">
                    <UserIcon className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Just me</span>
                  </div>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    Applies only to your own account and wells
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setScope("company")}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    scope === "company"
                      ? "bg-purple-500/15 border-purple-400 text-white"
                      : "bg-wellqc-card border-wellqc-border text-slate-300 hover:border-slate-500"
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-bold">
                    <Building2 className="w-3.5 h-3.5 text-purple-400" />
                    <span>My company workspace</span>
                  </div>
                  <p className="text-[10px] text-slate-400 mt-0.5 truncate">
                    Shared with {workspaceName || "your team"}
                  </p>
                </button>
              </div>
            ) : (
              <div className="px-3 py-2 rounded-xl bg-wellqc-card border border-wellqc-border text-xs text-slate-300 flex items-center gap-2">
                <UserIcon className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>Just me (personal alias)</span>
              </div>
            )}
          </div>

          {/* Item 46: Read-only Added By attribution */}
          <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 px-3 py-2 rounded-xl bg-wellqc-dark/50 border border-wellqc-border/60">
            <span>Added by: <strong className="text-slate-200">{currentUserName} (you)</strong></span>
            <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={suggestGlobal}
                onChange={(e) => setSuggestGlobal(e.target.checked)}
                className="rounded border-slate-600"
              />
              <span>Suggest to WellQC team</span>
            </label>
          </div>

          {/* Validation / Server Error */}
          {displayError && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-200 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{displayError}</span>
            </div>
          )}

          {/* Item 38: Existing wells that contain this curve */}
          {checkingWells ? (
            <div className="flex items-center gap-2 text-xs text-slate-400 font-mono py-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
              <span>Checking uploaded wells for &ldquo;{aliasInput.trim()}&rdquo;...</span>
            </div>
          ) : affectedWells.length > 0 ? (
            <div className="p-3 rounded-xl bg-cyan-500/5 border border-cyan-500/30 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold text-cyan-300">
                  <Database className="w-3.5 h-3.5" />
                  <span>
                    {affectedWells.length} uploaded well{affectedWells.length === 1 ? "" : "s"} contain &ldquo;{aliasInput.trim()}&rdquo;
                  </span>
                </div>
                <span className="text-[10px] font-mono text-slate-400">
                  {selectedCount} selected
                </span>
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                {affectedWells.map((w) => (
                  <label
                    key={w.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-wellqc-card/80 border border-wellqc-border/60 text-xs cursor-pointer hover:border-cyan-500/40"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={selectedWellIds.has(w.id)}
                        onChange={() => toggleWell(w.id)}
                        className="rounded border-slate-600"
                      />
                      <span className="font-mono font-bold text-white truncate">{w.name}</span>
                      <span className="text-[10px] text-slate-400 truncate">{w.fileName}</span>
                    </div>
                    <span className="text-[10px] font-mono text-slate-300 shrink-0">
                      Score {w.qualityScore ?? "—"}
                    </span>
                  </label>
                ))}
              </div>
              <p className="text-[10px] text-slate-400">
                Re-checking updates curve mapping, quality score, anomalies, and summary without re-uploading or using a free upload.
              </p>
            </div>
          ) : null}
        </div>

        {/* Footer Buttons (Item 38: Cancel, Save for future uploads only, Save and update n wells) */}
        <div className="px-5 py-3.5 border-t border-wellqc-border bg-wellqc-card/50 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="px-3.5 py-2 rounded-xl border border-wellqc-border text-xs font-mono text-slate-300 hover:text-white hover:bg-wellqc-card transition-colors"
          >
            Cancel
          </button>

          {affectedWells.length > 0 ? (
            <>
              <button
                type="button"
                disabled={isSaving || Boolean(displayError) || !aliasInput.trim()}
                onClick={() => handleSave(false)}
                className="px-3.5 py-2 rounded-xl border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-200 text-xs font-mono font-bold transition-colors disabled:opacity-40"
              >
                Save for future uploads only
              </button>
              <button
                type="button"
                disabled={isSaving || Boolean(displayError) || !aliasInput.trim() || selectedCount === 0}
                onClick={() => handleSave(true)}
                className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-mono font-bold transition-colors flex items-center gap-1.5 disabled:opacity-40"
              >
                {isSaving ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                <span>
                  Save and update {selectedCount} well{selectedCount === 1 ? "" : "s"}
                </span>
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={isSaving || Boolean(displayError) || !aliasInput.trim()}
              onClick={() => handleSave(false)}
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-mono font-bold transition-colors flex items-center gap-1.5 disabled:opacity-40"
            >
              {isSaving ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>Save Alias</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
