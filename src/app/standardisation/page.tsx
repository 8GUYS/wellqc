"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { useCurrentUser } from "@/components/layout/user-context";
import {
  CustomAliasEntry,
  StandardCurveDef,
  getMergedStandardCurves,
  loadStandardCurvesFromServer,
  setCustomAliases,
  validateAliasForCurve,
} from "@/lib/las/standardiser";
import { extractAliasError } from "@/lib/alias-messages";
import { safeReadJson } from "@/lib/http-client";
import {
  AffectedWellItem,
  AliasDialog,
  RecheckResultItem,
} from "@/components/standardisation/alias-dialog";
import { WellCurvesPanel } from "@/components/standardisation/well-curves-panel";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Edit2,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  User as UserIcon,
  X,
} from "lucide-react";

function StandardisationContent() {
  const currentUser = useCurrentUser();
  const searchParams = useSearchParams();
  const wellIdParam = searchParams.get("wellId");

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [customOnlyFilter, setCustomOnlyFilter] = useState(false);

  const [curves, setCurves] = useState<StandardCurveDef[]>([]);
  const [customAliases, setCustomAliasesState] = useState<CustomAliasEntry[]>([]);
  const [hasWorkspace, setHasWorkspace] = useState(false);
  const [workspaceName, setWorkspaceName] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [wellRefreshCounter, setWellRefreshCounter] = useState(0);

  // Shared Add Alias Dialog State (Items 38, 39, 41, 42)
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogInitialAlias, setDialogInitialAlias] = useState("");
  const [dialogInitialCurve, setDialogInitialCurve] = useState("GR");

  // Edit Alias Modal State (Item 49)
  const [editTarget, setEditTarget] = useState<CustomAliasEntry | null>(null);
  const [editNewName, setEditNewName] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Delete Alias Modal State (Items 38 & 49)
  const [deleteTarget, setDeleteTarget] = useState<CustomAliasEntry | null>(null);
  const [deleteAffectedWells, setDeleteAffectedWells] = useState<AffectedWellItem[]>([]);
  const [deleteRecheckSelected, setDeleteRecheckSelected] = useState(true);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Feedback & Recheck Summary Banner
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    title: string;
    details?: string[];
  } | null>(null);

  const applyAliases = useCallback((serverAliases: CustomAliasEntry[]) => {
    setCustomAliases(serverAliases);
    setCustomAliasesState(serverAliases);
    const merged = getMergedStandardCurves(serverAliases);
    setCurves(Object.values(merged));
  }, []);

  const fetchAliasesFromServer = useCallback(async () => {
    await loadStandardCurvesFromServer();
    const res = await fetch("/api/standardisation/aliases", { cache: "no-store" });
    if (res.ok) {
      const parsed = await safeReadJson<{
        aliases?: CustomAliasEntry[];
        hasWorkspace?: boolean;
        workspaceName?: string | null;
      }>(res);
      const data = parsed.data;
      const list = Array.isArray(data?.aliases) ? data.aliases : [];
      applyAliases(list);
      setHasWorkspace(Boolean(data?.hasWorkspace));
      setWorkspaceName(data?.workspaceName || null);
      return list;
    }
    const merged = getMergedStandardCurves();
    setCurves(Object.values(merged));
    return null;
  }, [applyAliases]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await fetchAliasesFromServer();
      } catch {
        if (mounted) {
          const merged = getMergedStandardCurves();
          setCurves(Object.values(merged));
        }
      } finally {
        if (mounted) setIsLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [fetchAliasesFromServer]);

  const handleSync = async () => {
    setIsSyncing(true);
    try {
      const list = await fetchAliasesFromServer();
      if (list) {
        setBanner({
          type: "success",
          title: `Synced ${list.length} custom alias${list.length === 1 ? "" : "es"}.`,
        });
      }
    } catch {
      setBanner({
        type: "error",
        title: "Couldn't reach the server. Please check your connection and try again.",
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const openAddDialog = (initialCurve = "GR", initialAlias = "") => {
    setDialogInitialCurve(initialCurve);
    setDialogInitialAlias(initialAlias);
    setDialogOpen(true);
  };

  const handleAliasSaved = (payload: {
    alias: string;
    standardMnemonic: string;
    aliases: CustomAliasEntry[];
    recheckResults: RecheckResultItem[];
  }) => {
    applyAliases(payload.aliases);
    setWellRefreshCounter((c) => c + 1);
    setBanner({
      type: "success",
      title: `Mapped "${payload.alias}" to ${payload.standardMnemonic}.`,
      details: payload.recheckResults.map((r) => r.summary),
    });
  };

  const openEditModal = (entry: CustomAliasEntry) => {
    setEditTarget(entry);
    setEditNewName(entry.alias);
    setEditError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    const trimmed = editNewName.trim();
    const validation = validateAliasForCurve(
      trimmed,
      editTarget.standardMnemonic,
      editTarget.alias,
      customAliases,
      currentUser?.id
    );
    if (!validation.valid) {
      setEditError(validation.error || "Type the curve name used in your LAS file.");
      return;
    }

    setIsSavingEdit(true);
    setEditError(null);
    try {
      const res = await fetch("/api/standardisation/aliases", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          standardMnemonic: editTarget.standardMnemonic,
          oldAlias: editTarget.alias,
          newAlias: trimmed,
        }),
      });
      const parsed = await safeReadJson<{ aliases?: CustomAliasEntry[]; detail?: unknown }>(res);
      const data = parsed.data;
      if (!res.ok) {
        setEditError(extractAliasError(res, data ?? { error: parsed.error }, "update"));
        return;
      }
      if (Array.isArray(data?.aliases)) {
        applyAliases(data.aliases);
      }
      setEditTarget(null);
      setBanner({
        type: "success",
        title: `Renamed "${editTarget.alias}" to "${trimmed}".`,
      });
    } catch {
      setEditError(extractAliasError(null, null, "update"));
    } finally {
      setIsSavingEdit(false);
    }
  };

  const openDeleteModal = async (entry: CustomAliasEntry) => {
    setDeleteTarget(entry);
    setDeleteAffectedWells([]);
    setDeleteRecheckSelected(true);
    setDeleteError(null);
    try {
      const res = await fetch("/api/standardisation/aliases/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          alias: entry.alias,
          scope: entry.scope || "personal",
        }),
      });
      if (res.ok) {
        const parsed = await safeReadJson<{ affectedWells?: AffectedWellItem[] }>(res);
        setDeleteAffectedWells(Array.isArray(parsed.data?.affectedWells) ? parsed.data.affectedWells : []);
      }
    } catch {
      // Non-blocking
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch("/api/standardisation/aliases", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          standardMnemonic: deleteTarget.standardMnemonic,
          alias: deleteTarget.alias,
          applyToWells:
            deleteRecheckSelected && deleteAffectedWells.length > 0
              ? deleteAffectedWells.map((w) => w.id)
              : [],
        }),
      });
      const parsed = await safeReadJson<{
        aliases?: CustomAliasEntry[];
        recheckResults?: RecheckResultItem[];
        detail?: unknown;
      }>(res);
      const data = parsed.data;
      if (!res.ok) {
        setDeleteError(extractAliasError(res, data ?? { error: parsed.error }, "delete"));
        return;
      }
      if (Array.isArray(data?.aliases)) {
        applyAliases(data.aliases);
      }
      setWellRefreshCounter((c) => c + 1);
      setBanner({
        type: "success",
        title: `Removed alias "${deleteTarget.alias}" from ${deleteTarget.standardMnemonic}.`,
        details: Array.isArray(data?.recheckResults)
          ? data.recheckResults.map((r) => r.summary)
          : [],
      });
      setDeleteTarget(null);
    } catch {
      setDeleteError(extractAliasError(null, null, "delete"));
    } finally {
      setIsDeleting(false);
    }
  };

  const categories = [
    "ALL",
    "DEPTH",
    "TRAJECTORY",
    "GAMMA",
    "DENSITY",
    "POROSITY",
    "SONIC",
    "RESISTIVITY",
    "CALIPER",
    "POTENTIAL",
    "TEMPERATURE",
    "OTHER",
  ];

  const filteredCurves = curves.filter((c) => {
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      c.standardMnemonic.toLowerCase().includes(q) ||
      c.name.toLowerCase().includes(q) ||
      c.aliases.some((a) => a.toLowerCase().includes(q)) ||
      (c.customAliases || []).some((ca) => ca.alias.toLowerCase().includes(q));

    const matchesCategory =
      selectedCategory === "ALL" ? true : c.category === selectedCategory;

    const matchesCustom = customOnlyFilter
      ? Boolean(c.customAliases && c.customAliases.length > 0)
      : true;

    return matchesSearch && matchesCategory && matchesCustom;
  });

  const displayName = currentUser?.name || currentUser?.email || "You";

  return (
    <div className="space-y-6">
      {/* Top Header (Items 41 & 52: workspace scope indicator, "Standard curve types", no RP 66 badge) */}
      <header className="bg-wellqc-panel border border-wellqc-border rounded-2xl p-5 shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center shrink-0">
              <Layers className="w-5 h-5 text-cyan-400" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold font-mono text-white tracking-tight">
                  Curve Standardisation
                </h1>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-cyan-500/10 text-cyan-300 border border-cyan-500/30">
                  {curves.length} Standard curve types
                </span>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-slate-800 text-slate-200 border border-slate-700 inline-flex items-center gap-1.5">
                  {hasWorkspace && workspaceName ? (
                    <>
                      <Building2 className="w-3 h-3 text-purple-400" />
                      <span>Company Workspace: {workspaceName}</span>
                    </>
                  ) : (
                    <>
                      <UserIcon className="w-3 h-3 text-cyan-400" />
                      <span>Personal aliases</span>
                    </>
                  )}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Built-in names apply to everyone. Custom aliases apply only to you, or to your company workspace if you choose.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleSync}
            disabled={isSyncing}
            className="px-3 py-2 rounded-xl bg-wellqc-card hover:bg-slate-800 border border-wellqc-border text-xs font-mono text-slate-300 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin text-cyan-400" : ""}`} />
            <span>Sync</span>
          </button>
          <button
            type="button"
            onClick={() => openAddDialog("GR", "")}
            className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Alias</span>
          </button>
        </div>
      </header>

      {/* Feedback & Re-check Summary Banner */}
      {banner && (
        <div
          className={`p-4 rounded-xl border text-xs flex items-start justify-between gap-3 ${
            banner.type === "success"
              ? "bg-emerald-500/10 border-emerald-500/35 text-emerald-200"
              : "bg-red-500/10 border-red-500/35 text-red-200"
          }`}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-bold font-mono">
              {banner.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
              )}
              <span>{banner.title}</span>
            </div>
            {banner.details && banner.details.length > 0 && (
              <ul className="list-disc pl-6 space-y-0.5 text-[11px] font-mono text-emerald-100">
                {banner.details.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-slate-400 hover:text-white p-0.5"
            aria-label="Dismiss notice"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Item 39: Well Curves Panel when opened via ?wellId=<id> */}
      {wellIdParam && (
        <WellCurvesPanel
          wellId={wellIdParam}
          refreshTrigger={wellRefreshCounter}
          onMapCurve={(mnemonic, suggestedCurve) =>
            openAddDialog(suggestedCurve, mnemonic)
          }
        />
      )}

      {/* Search, Legend, & Filter Bar (Item 52: Built-in names is plain legend; Custom aliases is filter button) */}
      <div className="bg-wellqc-panel border border-wellqc-border rounded-2xl p-4 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search standard curve type or alias..."
              className="w-full pl-9 pr-3 py-2 bg-wellqc-card border border-wellqc-border rounded-xl text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            {/* Plain legend item (not a button) */}
            <div className="flex items-center gap-1.5 text-slate-400 font-mono select-none">
              <span className="w-2.5 h-2.5 rounded-full bg-slate-500 inline-block" />
              <span>Built-in names</span>
            </div>

            {/* Single filter toggle button */}
            <button
              type="button"
              onClick={() => setCustomOnlyFilter((v) => !v)}
              className={`px-3 py-1.5 rounded-xl font-mono font-bold border transition-colors cursor-pointer ${
                customOnlyFilter
                  ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                  : "bg-wellqc-card border-wellqc-border text-slate-300 hover:text-white"
              }`}
            >
              Custom aliases ({customAliases.length})
            </button>
          </div>
        </div>

        {/* Category Pills */}
        <div className="flex flex-wrap gap-1.5">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border transition-colors cursor-pointer ${
                selectedCategory === cat
                  ? "bg-cyan-500/15 border-cyan-400 text-cyan-200"
                  : "bg-wellqc-card/60 border-wellqc-border text-slate-400 hover:text-white"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Standard Curve Types Dictionary Table */}
      <div className="bg-wellqc-panel border border-wellqc-border rounded-2xl overflow-hidden shadow-xl">
        {isLoading ? (
          <div className="p-10 text-center text-xs font-mono text-slate-400">
            Loading standard curve types...
          </div>
        ) : filteredCurves.length === 0 ? (
          <div className="p-10 text-center text-xs font-mono text-slate-400">
            No matching standard curve types found.
          </div>
        ) : (
          <div className="divide-y divide-wellqc-border/60">
            {filteredCurves.map((curve) => {
              const customs = curve.customAliases || [];
              return (
                <div
                  key={curve.standardMnemonic}
                  className="p-4 sm:p-5 hover:bg-wellqc-card/30 transition-colors space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-lg bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 font-mono font-extrabold text-sm">
                          {curve.standardMnemonic}
                        </span>
                        <h3 className="text-sm font-bold text-white">{curve.name}</h3>
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-wellqc-dark text-slate-400 border border-wellqc-border">
                          {curve.standardUnit}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500">
                          {curve.minPhysical} – {curve.maxPhysical}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400">{curve.description}</p>
                    </div>

                    <button
                      type="button"
                      onClick={() => openAddDialog(curve.standardMnemonic, "")}
                      className="px-3 py-1.5 rounded-xl bg-wellqc-card hover:bg-cyan-500/15 border border-wellqc-border hover:border-cyan-400/50 text-cyan-300 text-xs font-mono font-bold flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Alias</span>
                    </button>
                  </div>

                  {/* Built-in Names */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {curve.aliases.map((a) => (
                      <span
                        key={a}
                        className="px-2 py-0.5 rounded-md bg-slate-800/80 border border-slate-700 text-slate-300 text-[11px] font-mono"
                      >
                        {a}
                      </span>
                    ))}
                  </div>

                  {/* Custom Aliases List (Items 41 & 49: COMPANY / JUST ME, addedBy, wellCount, permission-gated actions) */}
                  {customs.length > 0 && (
                    <div className="pt-1 space-y-1.5">
                      {customs.map((entry) => {
                        const isCompany = entry.scope === "company";
                        const canModify = entry.canModify !== false;
                        return (
                          <div
                            key={entry.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-wellqc-card/80 border border-cyan-500/25 text-xs"
                          >
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <span className="font-mono font-extrabold text-cyan-200">
                                {entry.alias}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase border ${
                                  isCompany
                                    ? "bg-purple-500/15 text-purple-300 border-purple-500/35"
                                    : "bg-slate-800 text-slate-300 border-slate-600"
                                }`}
                              >
                                {isCompany ? "COMPANY" : "JUST ME"}
                              </span>
                              <span className="text-[11px] text-slate-400 font-sans">
                                Added by <strong className="text-slate-200">{entry.addedBy}</strong>
                              </span>
                              {typeof entry.wellCount === "number" && (
                                <span className="text-[10px] font-mono text-slate-400">
                                  &bull; {entry.wellCount} well{entry.wellCount === 1 ? "" : "s"}
                                </span>
                              )}
                            </div>

                            {canModify ? (
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => openEditModal(entry)}
                                  className="px-2 py-1 rounded-lg bg-wellqc-dark hover:bg-slate-800 border border-wellqc-border text-slate-300 hover:text-white text-[11px] font-mono flex items-center gap-1 cursor-pointer"
                                  title="Rename alias"
                                >
                                  <Edit2 className="w-3 h-3" />
                                  <span>Rename</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openDeleteModal(entry)}
                                  className="px-2 py-1 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-300 text-[11px] font-mono flex items-center gap-1 cursor-pointer"
                                  title="Remove alias"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Remove</span>
                                </button>
                              </div>
                            ) : (
                              <span className="text-[10px] text-slate-400 inline-flex items-center gap-1 italic">
                                <Lock className="w-3 h-3 text-slate-500" />
                                <span>Only {entry.addedBy} or an admin can change this</span>
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Shared Add Alias Dialog (Items 38, 39, 41, 42, 46, 47, 48) */}
      {dialogOpen && (
        <AliasDialog
          key={`${dialogInitialCurve}-${dialogInitialAlias}`}
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          initialAlias={dialogInitialAlias}
          initialCurve={dialogInitialCurve}
          curves={curves}
          customAliases={customAliases}
          currentUserName={displayName}
          currentUserId={currentUser?.id}
          hasWorkspace={hasWorkspace}
          workspaceName={workspaceName}
          onSaved={handleAliasSaved}
        />
      )}

      {/* Rename Alias Modal */}
      {editTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEdit}
            className="bg-wellqc-panel border border-wellqc-border rounded-2xl w-full max-w-md shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-wellqc-border flex items-center justify-between">
              <h3 className="text-sm font-bold font-mono text-white">
                Rename Alias ({editTarget.standardMnemonic})
              </h3>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <input
                type="text"
                value={editNewName}
                onChange={(e) => {
                  setEditNewName(e.target.value);
                  setEditError(null);
                }}
                className="w-full px-3 py-2 bg-wellqc-card border border-wellqc-border rounded-xl text-sm font-mono text-white focus:outline-none focus:border-cyan-400"
                autoFocus
              />
              {editError && (
                <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-xl p-2.5">
                  {editError}
                </p>
              )}
            </div>
            <div className="px-5 py-3.5 border-t border-wellqc-border flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="px-3.5 py-2 rounded-xl border border-wellqc-border text-xs font-mono text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSavingEdit}
                className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-mono font-bold disabled:opacity-40"
              >
                {isSavingEdit ? "Saving..." : "Save Rename"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Alias Modal (Item 38: offer Re-check n wells that use it now) */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-wellqc-panel border border-wellqc-border rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-wellqc-border flex items-center justify-between">
              <h3 className="text-sm font-bold font-mono text-white">
                Remove Alias &ldquo;{deleteTarget.alias}&rdquo;?
              </h3>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-300">
              <p>
                This will remove <strong className="text-white font-mono">{deleteTarget.alias}</strong> from{" "}
                <strong className="text-cyan-300 font-mono">{deleteTarget.standardMnemonic}</strong>.
              </p>

              {deleteAffectedWells.length > 0 && (
                <label className="flex items-start gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-100 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deleteRecheckSelected}
                    onChange={(e) => setDeleteRecheckSelected(e.target.checked)}
                    className="mt-0.5 rounded border-amber-400"
                  />
                  <span>
                    Re-check {deleteAffectedWells.length} well{deleteAffectedWells.length === 1 ? "" : "s"} that use it now (
                    {deleteAffectedWells.map((w) => w.name).slice(0, 4).join(", ")}
                    {deleteAffectedWells.length > 4 ? "…" : ""})
                  </span>
                </label>
              )}

              {deleteError && (
                <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-xl p-2.5">
                  {deleteError}
                </p>
              )}
            </div>
            <div className="px-5 py-3.5 border-t border-wellqc-border flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={isDeleting}
                className="px-3.5 py-2 rounded-xl border border-wellqc-border text-xs font-mono text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={isDeleting}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-mono font-bold disabled:opacity-40"
              >
                {isDeleting ? "Removing..." : "Remove Alias"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function StandardisationPage() {
  return (
    <AppShell>
      <Suspense
        fallback={
          <div className="p-10 text-center text-xs font-mono text-slate-400">
            Loading Curve Standardisation...
          </div>
        }
      >
        <StandardisationContent />
      </Suspense>
    </AppShell>
  );
}
