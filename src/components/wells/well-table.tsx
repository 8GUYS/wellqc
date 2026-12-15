"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCurrentUser } from "@/components/layout/user-context";
import { WellListItem } from "@/lib/api-types";
import { safeReadJson } from "@/lib/http-client";
import {
  formatWellMetadata,
  GRADE_BADGE_CLASSES,
  GRADE_FILTER_OPTIONS,
  GRADE_LABELS,
  normalizeQualityGrade,
} from "@/lib/user-local-data";
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Database,
  Eye,
  FileText,
  Filter,
  Layers,
  Lock,
  MinusSquare,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  UploadCloud,
  User,
  X,
} from "lucide-react";

const PaystackUpgradeModal = dynamic(
  () =>
    import("@/components/payments/paystack-upgrade-modal").then(
      (mod) => mod.PaystackUpgradeModal
    ),
  { ssr: false }
);

const MultiWell3DPadViewer = dynamic(
  () =>
    import("@/components/well-log/multi-well-3d-pad-viewer").then(
      (mod) => mod.MultiWell3DPadViewer
    ),
  {
    ssr: false,
    loading: () => (
      <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
        <div className="bg-wellqc-panel border border-wellqc-border rounded-2xl px-6 py-5 flex items-center space-x-3 font-mono text-xs text-cyan-300 shadow-2xl">
          <div className="w-5 h-5 rounded-full border-2 border-cyan-400 border-t-transparent animate-spin" />
          <span>Loading 3D Multi-Well Pad Engine...</span>
        </div>
      </div>
    ),
  }
);

interface WellTableSummary {
  totalWells: number;
  readyWells: number;
  needsRepairWells: number;
  totalCurves: number;
  avgScore: number;
}

interface WellTableApiResponse {
  wells: WellListItem[];
  total: number;
  limit: number;
  offset: number;
  summary: WellTableSummary;
}

interface PersistedInspectedWell {
  id: string;
  userId?: string;
  name: string;
  apiNo?: string;
  fileName?: string;
  score?: number;
  grade?: string;
  operator?: string;
  field?: string;
  depthUnit?: string;
  tdFt?: number;
  startDepth?: number | null;
  stopDepth?: number | null;
  curveCount?: number;
  activeTab?: string;
  inspectedAt?: string;
}

export interface WellTableProps {
  mode?: "library" | "upload";
  refreshTrigger?: number;
  activeWellId?: string | null;
}

const PAGE_SIZE = 25;

function formatRelativeAge(ts: number | null): string {
  if (!ts) return "moments ago";
  const sec = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec} second${sec === 1 ? "" : "s"} ago`;
  const min = Math.round(sec / 60);
  return `${min} minute${min === 1 ? "" : "s"} ago`;
}

function formatDepthDisplay(well: WellListItem): { primary: string; secondary: string; isMissing: boolean } {
  const unit = (well.depthUnit || "FT").toUpperCase();
  const hasStop = typeof well.stopDepth === "number" && Number.isFinite(well.stopDepth);
  const hasStart = typeof well.startDepth === "number" && Number.isFinite(well.startDepth);
  if (hasStop) {
    const primary = `TD: ${well.stopDepth!.toLocaleString()} ${unit}`;
    const secondary = hasStart
      ? `${well.startDepth!.toLocaleString()} – ${well.stopDepth!.toLocaleString()} ${unit} logged`
      : `${unit} logged`;
    return { primary, secondary, isMissing: false };
  }
  if (typeof well.tdFt === "number" && well.tdFt > 0) {
    return {
      primary: `TD: ${well.tdFt.toLocaleString()} ${unit}`,
      secondary: `${unit} logged`,
      isMissing: false,
    };
  }
  return { primary: "Not in file", secondary: "", isMissing: true };
}

export function WellTable({
  mode = "library",
  refreshTrigger = 0,
  activeWellId = null,
}: WellTableProps) {
  const currentUser = useCurrentUser();
  const [wells, setWells] = useState<WellListItem[]>([]);
  const [totalFiltered, setTotalFiltered] = useState(0);
  const [summary, setSummary] = useState<WellTableSummary>({
    totalWells: 0,
    readyWells: 0,
    needsRepairWells: 0,
    totalCurves: 0,
    avgScore: 0,
  });
  const [page, setPage] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [gradeFilter, setGradeFilter] = useState("ALL");

  const [isLoading, setIsLoading] = useState(true);
  const [initialError, setInitialError] = useState("");
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteConfirmWell, setDeleteConfirmWell] = useState<WellListItem | null>(null);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(null);

  const [pad3DOpen, setPad3DOpen] = useState(false);
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [targetUpgradeWellId, setTargetUpgradeWellId] = useState<string | undefined>(undefined);
  const [persistedWell, setPersistedWell] = useState<PersistedInspectedWell | null>(() => {
    if (mode !== "library" || typeof window === "undefined") return null;
    try {
      const raw = localStorage.getItem("wellqc_last_inspected_well");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as PersistedInspectedWell;
      if (parsed && parsed.id && parsed.name) {
        return parsed;
      }
    } catch {}
    return null;
  });

  const activePersistedWell =
    mode === "library" && persistedWell && currentUser?.id && persistedWell.userId === currentUser.id
      ? persistedWell
      : null;

  const userTier = (currentUser?.tier || "FREE").toUpperCase();
  const userRole = (currentUser?.role || "USER").toUpperCase();
  const isFreeTier = userTier === "FREE" && userRole !== "ADMIN";

  // Debounce server-side search query
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(0);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const clearPersistedBanner = useCallback(() => {
    setPersistedWell(null);
    try {
      localStorage.removeItem("wellqc_last_inspected_well");
      localStorage.removeItem("wellqc_last_inspected_well_id");
    } catch {}
  }, []);

  const loadWells = useCallback(async () => {
    setIsLoading(true);
    setRefreshError(null);
    try {
      const params = new URLSearchParams({
        view: "table",
        limit: String(PAGE_SIZE),
        offset: String(page * PAGE_SIZE),
      });
      if (gradeFilter && gradeFilter !== "ALL") {
        params.set("grade", gradeFilter);
      }
      if (debouncedQuery) {
        params.set("q", debouncedQuery);
      }

      const response = await fetch(`/api/wells?${params.toString()}`, { cache: "no-store" });
      const res = await safeReadJson<WellTableApiResponse>(
        response,
        "Couldn't load your wells. Please try again."
      );

      if (!res.ok || !res.data) {
        const msg = res.error || "Couldn't load your wells. Please try again.";
        setHasLoadedOnce((loaded) => {
          if (loaded) {
            setRefreshError(msg);
          } else {
            setInitialError(msg);
          }
          return loaded;
        });
        return;
      }

      const nextWells = Array.isArray(res.data.wells) ? res.data.wells : [];
      const nextSummary = res.data.summary;
      setWells(nextWells);
      setTotalFiltered(typeof res.data.total === "number" ? res.data.total : nextWells.length);
      if (nextSummary) {
        setSummary(nextSummary);
      }
      setInitialError("");
      setRefreshError(null);
      setLastLoadedAt(Date.now());
      setHasLoadedOnce(true);

      // Item 9: Prune selectedIds to only visible deletable rows
      const visibleDeletableIds = new Set(nextWells.filter((w) => w.canDelete).map((w) => w.id));
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set<string>();
        for (const id of prev) {
          if (visibleDeletableIds.has(id)) next.add(id);
        }
        return next.size === prev.size ? prev : next;
      });

      // Item 8: Reconcile persisted last-opened-well banner against live server data
      if (mode === "library" && !debouncedQuery && gradeFilter === "ALL" && page === 0) {
        setPersistedWell((prev) => {
          if (!prev?.id || !currentUser?.id || prev.userId !== currentUser.id) return prev;
          const liveMatch = nextWells.find((w) => w.id === prev.id);
          if (liveMatch) {
            const updated: PersistedInspectedWell = {
              ...prev,
              userId: currentUser.id,
              name: liveMatch.name,
              apiNo: liveMatch.apiNo,
              fileName: liveMatch.latestLasFileName || prev.fileName,
              score: typeof liveMatch.qualityScore === "number" ? Math.round(liveMatch.qualityScore) : undefined,
              grade: liveMatch.qualityGrade || "NOT_GRADED",
              operator: liveMatch.operatorName,
              field: liveMatch.fieldName,
              depthUnit: liveMatch.depthUnit || "FT",
              tdFt: liveMatch.stopDepth ?? liveMatch.tdFt,
              startDepth: liveMatch.startDepth,
              stopDepth: liveMatch.stopDepth,
              curveCount: liveMatch.curveCount,
            };
            try {
              localStorage.setItem("wellqc_last_inspected_well", JSON.stringify(updated));
            } catch {}
            return updated;
          }
          if ((nextSummary?.totalWells ?? nextWells.length) <= PAGE_SIZE) {
            try {
              localStorage.removeItem("wellqc_last_inspected_well");
              localStorage.removeItem("wellqc_last_inspected_well_id");
            } catch {}
            return null;
          }
          return prev;
        });
      }
    } catch {
      const msg = "Couldn't load your wells. Please try again.";
      setHasLoadedOnce((loaded) => {
        if (loaded) {
          setRefreshError(msg);
        } else {
          setInitialError(msg);
        }
        return loaded;
      });
    } finally {
      setIsLoading(false);
    }
  }, [page, gradeFilter, debouncedQuery, mode, currentUser]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (active) await loadWells();
    };
    void run();
    return () => {
      active = false;
    };
  }, [loadWells, refreshTrigger]);

  // Item 8: Directly verify the last-opened-well banner against the server by ID
  // so deleted/updated wells are reconciled even when the user has >25 wells.
  const persistedBannerId = activePersistedWell?.id || null;
  useEffect(() => {
    if (mode !== "library" || !persistedBannerId || !currentUser?.id) return;
    let cancelled = false;
    async function verifyBannerWell() {
      try {
        const res = await fetch(`/api/wells/${encodeURIComponent(persistedBannerId!)}`, {
          cache: "no-store",
        });
        if (cancelled) return;
        if (res.status === 404 || res.status === 403) {
          clearPersistedBanner();
          return;
        }
        if (!res.ok) return;
        const payload = await res.json();
        const w = payload?.well as WellListItem | undefined;
        if (!w || cancelled) return;
        setPersistedWell((prev) => {
          if (!prev || prev.id !== w.id) return prev;
          const updated: PersistedInspectedWell = {
            ...prev,
            userId: currentUser?.id,
            name: w.name,
            apiNo: w.apiNo,
            fileName: w.latestLasFileName || prev.fileName,
            score: typeof w.qualityScore === "number" ? Math.round(w.qualityScore) : undefined,
            grade: w.qualityGrade || "NOT_GRADED",
            operator: w.operatorName,
            field: w.fieldName,
            depthUnit: payload.depthUnit || w.depthUnit || "FT",
            tdFt: payload.stopDepth ?? w.stopDepth ?? w.tdFt,
            startDepth: payload.startDepth ?? w.startDepth,
            stopDepth: payload.stopDepth ?? w.stopDepth,
            curveCount: w.curveCount,
          };
          try {
            localStorage.setItem("wellqc_last_inspected_well", JSON.stringify(updated));
          } catch {}
          return updated;
        });
      } catch {
        // Ignore transient network errors
      }
    }
    void verifyBannerWell();
    return () => {
      cancelled = true;
    };
  }, [mode, persistedBannerId, currentUser?.id, clearPersistedBanner]);

  const handleSelectActiveWell = (well: WellListItem) => {
    if (!currentUser?.id) return;
    try {
      const record: PersistedInspectedWell = {
        id: well.id,
        userId: currentUser.id,
        name: well.name,
        apiNo: well.apiNo,
        fileName: well.latestLasFileName || `${well.name}.las`,
        score: typeof well.qualityScore === "number" ? Math.round(well.qualityScore) : undefined,
        grade: well.qualityGrade || "NOT_GRADED",
        operator: well.operatorName,
        field: well.fieldName,
        depthUnit: well.depthUnit || "FT",
        tdFt: well.stopDepth ?? well.tdFt,
        startDepth: well.startDepth,
        stopDepth: well.stopDepth,
        curveCount: well.curveCount,
        inspectedAt: new Date().toISOString(),
      };
      localStorage.setItem("wellqc_last_inspected_well", JSON.stringify(record));
      localStorage.setItem("wellqc_last_inspected_well_id", well.id);
      setPersistedWell(record);
    } catch {}
  };

  const deletableWells = useMemo(() => wells.filter((w) => w.canDelete), [wells]);
  const isAllSelected =
    deletableWells.length > 0 && deletableWells.every((w) => selectedIds.has(w.id));
  const isSomeSelected = selectedIds.size > 0 && !isAllSelected;

  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(deletableWells.map((w) => w.id)));
    }
  };

  const toggleSelectWell = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDeleteWell = async (well: WellListItem) => {
    setDeletingId(well.id);
    setFeedback(null);
    try {
      const response = await fetch(`/api/wells/${encodeURIComponent(well.id)}`, {
        method: "DELETE",
      });
      const res = await safeReadJson<{ message?: string }>(
        response,
        "You can only delete wells you uploaded."
      );
      if (!res.ok) {
        throw new Error(res.error || "Failed to delete well.");
      }
      if (persistedWell?.id === well.id) {
        clearPersistedBanner();
      }
      setDeleteConfirmWell(null);
      setFeedback({
        type: "success",
        message: res.data?.message || `Permanently deleted ${well.name}.`,
      });
      await loadWells();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to delete well.",
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handleBulkDelete = async () => {
    const idsToDelete = Array.from(selectedIds);
    if (idsToDelete.length === 0) return;
    setIsBulkDeleting(true);
    setFeedback(null);
    try {
      // Pillar 3 (HITL): Step 1 — request server blast-radius preview & single-use signed approval token
      const previewRes = await fetch("/api/wells/bulk-delete/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wellIds: idsToDelete }),
      });
      const preview = await safeReadJson<{ approvalToken?: string }>(
        previewRes,
        "You can only delete wells you uploaded."
      );
      if (!preview.ok || !preview.data?.approvalToken) {
        throw new Error(preview.error || "Unable to obtain human approval token for bulk delete.");
      }

      // Pillar 3 (HITL): Step 2 — execute with signed approval token bound to exact well IDs
      const response = await fetch("/api/wells/bulk-delete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Approval-Token": preview.data.approvalToken,
          "X-Require-Approval": "1",
        },
        body: JSON.stringify({ wellIds: idsToDelete }),
      });
      const res = await safeReadJson<{ deletedCount?: number; message?: string }>(
        response,
        "You can only delete wells you uploaded."
      );
      if (!res.ok) {
        throw new Error(res.error || "Failed to delete selected wells.");
      }
      if (persistedWell?.id && idsToDelete.includes(persistedWell.id)) {
        clearPersistedBanner();
      }
      setSelectedIds(new Set());
      setBulkDeleteConfirmOpen(false);
      setFeedback({
        type: "success",
        message: res.data?.message || `Deleted ${res.data?.deletedCount ?? idsToDelete.length} well(s).`,
      });
      await loadWells();
    } catch (err) {
      setFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to delete selected wells.",
      });
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalFiltered / PAGE_SIZE));
  const bannerGrade = normalizeQualityGrade(activePersistedWell?.grade);

  return (
    <div className="space-y-6">
      {/* Page Header (Full Library mode vs Compact Upload Catalog mode) */}
      {mode === "library" ? (
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-wellqc-panel border border-wellqc-border p-5 rounded-2xl shadow-xl">
          <div className="flex items-center space-x-3.5">
            <div className="w-11 h-11 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center shrink-0 shadow-inner">
              <Database className="w-5 h-5 text-cyan-400" aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h1 className="text-xl font-bold font-mono text-white tracking-tight">
                  Well Library
                </h1>
                <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-cyan-500/10 text-cyan-300 border border-cyan-500/30 font-bold uppercase">
                  {summary.totalWells} Total Wells
                </span>
              </div>
              <p className="text-xs text-slate-400 font-mono mt-0.5">
                Every well you have uploaded. Open a well to view its curves, quality report and header.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {wells.length >= 2 && (
              <button
                type="button"
                onClick={() => setPad3DOpen(true)}
                className="px-3.5 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 hover:text-white font-mono font-bold text-xs transition-colors flex items-center space-x-1.5 cursor-pointer"
                title="Open 2–5 wells side-by-side in a shared 3D subsurface pad"
              >
                <Box className="w-3.5 h-3.5" aria-hidden="true" />
                <span>3D Pad View ({selectedIds.size >= 2 ? Math.min(selectedIds.size, 5) : Math.min(wells.length, 5)})</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadWells()}
              disabled={isLoading}
              className="px-3.5 py-2 rounded-xl bg-wellqc-card hover:bg-slate-800 border border-wellqc-border text-slate-200 font-mono font-bold text-xs transition-colors flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin text-cyan-400" : ""}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <Link
              href="/upload"
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono font-black text-xs transition-colors flex items-center space-x-1.5 shadow-lg shadow-cyan-500/20"
            >
              <UploadCloud className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Upload LAS Log</span>
            </Link>
          </div>
        </header>
      ) : (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center space-x-2.5">
            <Database className="w-4 h-4 text-cyan-400" aria-hidden="true" />
            <h2 className="text-sm font-bold font-mono text-white">
              Saved Well Library ({summary.totalWells})
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void loadWells()}
            disabled={isLoading}
            className="self-start sm:self-auto px-3 py-1.5 rounded-lg bg-wellqc-card hover:bg-slate-800 border border-wellqc-border text-slate-300 font-mono text-xs flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin text-cyan-400" : ""}`} aria-hidden="true" />
            <span>Refresh List</span>
          </button>
        </div>
      )}

      {/* Last-Opened Well Banner (Library mode only, strictly scoped to currentUser.id) */}
      {mode === "library" && activePersistedWell && (
        <section
          aria-label="Last opened well"
          className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-cyan-500/10 via-wellqc-panel to-wellqc-panel border border-cyan-500/40 shadow-lg"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase bg-cyan-500/20 text-cyan-300 border border-cyan-500/40">
                  Last Opened Well
                </span>
                <span className="font-mono font-bold text-white text-sm">{activePersistedWell.name}</span>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${GRADE_BADGE_CLASSES[bannerGrade]}`}
                >
                  {typeof activePersistedWell.score === "number" ? `${activePersistedWell.score}/100 · ` : ""}
                  {GRADE_LABELS[bannerGrade]}
                </span>
              </div>
              <p className="text-xs font-mono text-slate-400">
                {activePersistedWell.fileName || "LAS File"}
                {typeof activePersistedWell.tdFt === "number" && activePersistedWell.tdFt > 0
                  ? ` · TD: ${activePersistedWell.tdFt.toLocaleString()} ${(activePersistedWell.depthUnit || "FT").toUpperCase()}`
                  : ""}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/wells/${activePersistedWell.id}`}
                className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono font-black text-xs flex items-center space-x-1.5 shadow-lg shadow-cyan-500/25"
              >
                <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Resume Inspection</span>
              </Link>

              {isFreeTier ? (
                <button
                  type="button"
                  onClick={() => {
                    setTargetUpgradeWellId(activePersistedWell.id);
                    setUpgradeModalOpen(true);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/40 font-mono font-bold text-xs flex items-center space-x-1.5 cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>QA Engine</span>
                  <span className="px-1 py-0.2 rounded text-[9px] bg-amber-500/20 border border-amber-500/40">
                    PRO
                  </span>
                </button>
              ) : (
                <Link
                  href={`/qa-engine?wellId=${encodeURIComponent(activePersistedWell.id)}`}
                  className="px-3.5 py-2 rounded-xl bg-purple-500/20 hover:bg-purple-500/30 text-purple-300 border border-purple-500/40 font-mono font-bold text-xs flex items-center space-x-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5 text-purple-400" aria-hidden="true" />
                  <span>QA Engine</span>
                </Link>
              )}

              <Link
                href={`/standardisation?wellId=${encodeURIComponent(activePersistedWell.id)}`}
                className="px-3.5 py-2 rounded-xl bg-wellqc-card hover:bg-slate-800 text-slate-200 border border-wellqc-border font-mono font-bold text-xs flex items-center space-x-1.5"
              >
                <Layers className="w-3.5 h-3.5 text-slate-300" aria-hidden="true" />
                <span>Standardise</span>
              </Link>

              <button
                type="button"
                onClick={clearPersistedBanner}
                className="p-2 rounded-xl bg-wellqc-card/60 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-wellqc-border transition-colors"
                title="Dismiss active well session"
                aria-label="Dismiss active well session"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Server-Computed Summary KPI Cards (Library mode only — Item 3) */}
      {mode === "library" && (
        <section aria-label="Well Repository Metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="p-4 rounded-2xl bg-wellqc-panel border border-wellqc-border font-mono shadow-md">
            <span className="text-[10px] text-slate-400 uppercase font-semibold block">Total Wells</span>
            <div className="text-2xl font-black text-white mt-1">
              {summary.totalWells} <span className="text-xs text-slate-400 font-normal">Registered</span>
            </div>
            <span className="text-[11px] text-cyan-400 mt-0.5 block">Avg Score: {summary.avgScore}/100</span>
          </div>

          <div className="p-4 rounded-2xl bg-wellqc-panel border border-wellqc-border font-mono shadow-md">
            <span className="text-[10px] text-slate-400 uppercase font-semibold block">Ready to Interpret</span>
            <div className="text-2xl font-black text-emerald-400 mt-1">
              {summary.readyWells} <span className="text-xs text-slate-400 font-normal">Wells</span>
            </div>
            <span className="text-[11px] text-emerald-400/80 mt-0.5 block">Excellent &amp; Good grades</span>
          </div>

          <div className="p-4 rounded-2xl bg-wellqc-panel border border-wellqc-border font-mono shadow-md">
            <span className="text-[10px] text-slate-400 uppercase font-semibold block">Needs Repair</span>
            <div className="text-2xl font-black text-amber-400 mt-1">
              {summary.needsRepairWells} <span className="text-xs text-slate-400 font-normal">Wells</span>
            </div>
            <span className="text-[11px] text-amber-400/80 mt-0.5 block">Poor &amp; Critical grades</span>
          </div>

          <div className="p-4 rounded-2xl bg-wellqc-panel border border-wellqc-border font-mono shadow-md">
            <span className="text-[10px] text-slate-400 uppercase font-semibold block">Active Log Curves</span>
            <div className="text-2xl font-black text-purple-400 mt-1">
              {summary.totalCurves} <span className="text-xs text-slate-400 font-normal">Curves</span>
            </div>
            <span className="text-[11px] text-purple-400/80 mt-0.5 block">Log channels (excluding depth)</span>
          </div>
        </section>
      )}

      {/* Non-Destructive Refresh Error Bar (Item 10) */}
      {refreshError && (
        <div
          role="alert"
          className="px-4 py-3 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-200 text-xs font-mono flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
            <span>
              Couldn&apos;t refresh. Showing the list from {formatRelativeAge(lastLoadedAt)}.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadWells()}
            className="px-3 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-100 font-bold cursor-pointer"
          >
            Try again
          </button>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`px-4 py-3 rounded-xl border text-xs font-mono flex items-center justify-between gap-3 ${
            feedback.type === "success"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
              : "bg-red-500/10 border-red-500/30 text-red-200"
          }`}
        >
          <div className="flex items-center space-x-2">
            {feedback.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" aria-hidden="true" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-slate-400 hover:text-white p-1"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Search, Grade Filter & Bulk Selection Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-wellqc-panel border border-wellqc-border p-3.5 rounded-xl">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            aria-label="Search wells by name, LAS file, API/UWI, operator, or field"
            placeholder="Search by well name, LAS file, API/UWI, operator, or field..."
            className="w-full bg-wellqc-card border border-wellqc-border rounded-lg pl-9 pr-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-400 font-mono focus:outline-none focus:border-cyan-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs font-mono">
          <Filter className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
          <label htmlFor={`grade-filter-${mode}`} className="text-slate-400">
            Quality:
          </label>
          <select
            id={`grade-filter-${mode}`}
            value={gradeFilter}
            onChange={(e) => {
              setGradeFilter(e.target.value);
              setPage(0);
            }}
            aria-label="Filter wells by quality grade"
            className="bg-wellqc-card border border-wellqc-border rounded-lg px-2.5 py-1.5 text-xs text-slate-200 font-mono focus:outline-none focus:border-cyan-500"
          >
            {GRADE_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          {selectedIds.size > 0 && (
            <button
              type="button"
              onClick={() => setBulkDeleteConfirmOpen(true)}
              className="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 font-bold flex items-center space-x-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Delete ({selectedIds.size})</span>
            </button>
          )}
        </div>
      </div>

      {/* Wells Table Container */}
      <div className="bg-wellqc-panel border border-wellqc-border rounded-2xl overflow-hidden shadow-xl">
        {isLoading && !hasLoadedOnce ? (
          <div className="p-12 text-center text-cyan-300 text-xs font-mono flex items-center justify-center space-x-2">
            <RefreshCw className="w-4 h-4 animate-spin text-cyan-400" aria-hidden="true" />
            <span>Loading wells...</span>
          </div>
        ) : initialError && !hasLoadedOnce ? (
          <div className="p-8 text-center text-red-300 text-xs font-mono space-y-2">
            <AlertTriangle className="w-6 h-6 text-red-400 mx-auto" aria-hidden="true" />
            <p>{initialError}</p>
            <button
              type="button"
              onClick={() => void loadWells()}
              className="px-3 py-1.5 rounded-lg bg-wellqc-card border border-wellqc-border text-white text-xs hover:border-cyan-500 cursor-pointer"
            >
              Try again
            </button>
          </div>
        ) : wells.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <FileText className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
            <div className="text-sm font-bold text-white font-mono">
              {debouncedQuery || gradeFilter !== "ALL"
                ? "No matching wells found"
                : "No wells registered yet"}
            </div>
            <p className="text-xs text-slate-400 font-mono max-w-md mx-auto">
              {debouncedQuery || gradeFilter !== "ALL"
                ? "Try adjusting your search criteria or clearing filters above."
                : "Upload a LAS well log on the Data Upload page to begin auditing and tracking your wells."}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto relative">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-wellqc-card/90 border-b border-wellqc-border text-slate-400 uppercase text-[10px] tracking-wider">
                <tr>
                  <th className="p-3.5 w-10 text-center">
                    {deletableWells.length > 0 && (
                      <button
                        type="button"
                        onClick={toggleSelectAll}
                        className="p-1 text-slate-400 hover:text-cyan-400 transition-colors flex items-center justify-center mx-auto cursor-pointer"
                        title={isAllSelected ? "Deselect all wells in view" : "Select all wells in view"}
                        aria-label={isAllSelected ? "Deselect all wells in view" : "Select all wells in view"}
                        aria-pressed={isAllSelected}
                      >
                        {isAllSelected ? (
                          <CheckSquare className="w-4 h-4 text-cyan-400" aria-hidden="true" />
                        ) : isSomeSelected ? (
                          <MinusSquare className="w-4 h-4 text-cyan-400" aria-hidden="true" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-400" aria-hidden="true" />
                        )}
                      </button>
                    )}
                  </th>
                  <th className="p-3 min-w-[190px]">Well &amp; File</th>
                  <th className="p-3 min-w-[130px]">Operator &amp; Field</th>
                  <th className="p-3 min-w-[130px]">Depth Interval</th>
                  <th className="p-3 min-w-[105px]">Curves / Points</th>
                  <th className="p-3 min-w-[125px]">Last Uploaded</th>
                  <th className="p-3 min-w-[115px]">Quality Score</th>
                  <th className="p-3 text-right min-w-[155px] sticky right-0 bg-wellqc-card/95 backdrop-blur-md z-10 shadow-[-8px_0_12px_-4px_rgba(0,0,0,0.5)]">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-wellqc-border/60">
                {wells.map((well) => {
                  const isSelected = selectedIds.has(well.id);
                  const isHighlighted =
                    persistedWell?.id === well.id || activeWellId === well.id;
                  const grade = normalizeQualityGrade(well.qualityGrade);
                  const hasScore = typeof well.qualityScore === "number";
                  const score = hasScore ? Math.round(well.qualityScore) : null;
                  const operatorMeta = formatWellMetadata(well.operatorName);
                  const fieldMeta = formatWellMetadata(well.fieldName);
                  const uploaderMeta = formatWellMetadata(
                    well.latestUploaderName || well.uploaderName
                  );
                  const depthInfo = formatDepthDisplay(well);
                  const hasCurves = (well.curveCount || 0) > 0;
                  const uploadedDate = well.latestUploadedAt || well.createdAt;

                  return (
                    <tr
                      key={well.id}
                      className={`transition-colors group ${
                        isHighlighted
                          ? "bg-cyan-500/10 ring-1 ring-inset ring-cyan-500/50"
                          : isSelected
                            ? "bg-cyan-500/5 hover:bg-wellqc-card/40"
                            : "hover:bg-wellqc-card/40"
                      }`}
                    >
                      <td className="p-3.5 text-center">
                        {well.canDelete ? (
                          <button
                            type="button"
                            onClick={() => toggleSelectWell(well.id)}
                            aria-label={isSelected ? `Deselect well ${well.name}` : `Select well ${well.name}`}
                            aria-pressed={isSelected}
                            className="p-1 text-slate-400 hover:text-cyan-400 transition-colors flex items-center justify-center mx-auto cursor-pointer"
                          >
                            {isSelected ? (
                              <CheckSquare className="w-4 h-4 text-cyan-400" aria-hidden="true" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-400 group-hover:text-slate-300" aria-hidden="true" />
                            )}
                          </button>
                        ) : null}
                      </td>

                      <td className="p-3.5">
                        <div className="space-y-0.5">
                          <div className="flex items-center flex-wrap gap-1.5">
                            <Link
                              href={`/wells/${well.id}`}
                              onClick={() => handleSelectActiveWell(well)}
                              className="font-bold text-white text-xs tracking-tight hover:text-cyan-400 transition-colors"
                              title="Open full well dossier & log viewer"
                            >
                              {well.name}
                            </Link>
                            {isHighlighted && (
                              <span className="px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-cyan-500/25 text-cyan-300 border border-cyan-500/40">
                                OPEN
                              </span>
                            )}
                            {(well.fileCount || 0) > 1 && (
                              <span className="px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-slate-700/60 text-slate-200 border border-slate-600/60">
                                {well.fileCount} files
                              </span>
                            )}
                          </div>
                          <div className="flex items-center space-x-1.5 text-[11px] text-slate-400">
                            <span className="text-cyan-400 font-semibold truncate max-w-[180px]">
                              {well.latestLasFileName || "Not in file"}
                            </span>
                            <span aria-hidden="true">•</span>
                            <span className="text-slate-400">{well.apiNo || "No API"}</span>
                          </div>
                        </div>
                      </td>

                      <td className="p-3.5">
                        <div
                          className={`truncate max-w-[150px] ${
                            operatorMeta.isMissing ? "text-slate-400 italic" : "text-slate-200"
                          }`}
                        >
                          {operatorMeta.text}
                        </div>
                        <div
                          className={`text-[11px] truncate max-w-[150px] ${
                            fieldMeta.isMissing ? "text-slate-400 italic" : "text-slate-400"
                          }`}
                        >
                          {fieldMeta.text}
                        </div>
                      </td>

                      <td className="p-3.5 whitespace-nowrap">
                        <div className={depthInfo.isMissing ? "text-slate-400 italic" : "text-slate-200"}>
                          {depthInfo.primary}
                        </div>
                        {depthInfo.secondary && (
                          <div className="text-[11px] text-slate-400">{depthInfo.secondary}</div>
                        )}
                      </td>

                      <td className="p-3.5 whitespace-nowrap">
                        <div className="font-semibold text-white">
                          {well.curveCount || 0} Curves
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {(well.pointCount || 0).toLocaleString()} depth points
                        </div>
                      </td>

                      <td className="p-3 whitespace-nowrap">
                        <div className="flex items-center space-x-1.5 text-xs">
                          <User className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
                          <span
                            className={`truncate max-w-[110px] ${
                              uploaderMeta.isMissing ? "text-slate-400 italic" : "text-slate-200"
                            }`}
                          >
                            {uploaderMeta.text}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {uploadedDate ? new Date(uploadedDate).toLocaleDateString() : "Not in file"}
                        </div>
                      </td>

                      <td className="p-3 whitespace-nowrap">
                        <div className="flex items-center space-x-1.5">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-bold font-mono border ${GRADE_BADGE_CLASSES[grade]}`}
                          >
                            {score !== null && grade !== "NOT_GRADED" ? `${score}/100` : "—"}
                          </span>
                          <span className="text-[10px] text-slate-400 uppercase font-mono">
                            {GRADE_LABELS[grade]}
                          </span>
                        </div>
                      </td>

                      <td className="p-3 text-right whitespace-nowrap sticky right-0 bg-wellqc-panel/95 backdrop-blur-md z-10 shadow-[-8px_0_12px_-4px_rgba(0,0,0,0.5)]">
                        <div className="flex items-center justify-end space-x-1">
                          <Link
                            href={`/wells/${well.id}`}
                            onClick={() => handleSelectActiveWell(well)}
                            className="p-1.5 rounded-lg bg-wellqc-card hover:bg-cyan-500/20 text-cyan-300 border border-wellqc-border hover:border-cyan-500/40 transition-colors"
                            title="Inspect well dossier & log viewer"
                            aria-label={`Inspect well ${well.name}`}
                          >
                            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                          </Link>

                          {isFreeTier ? (
                            <button
                              type="button"
                              onClick={() => {
                                setTargetUpgradeWellId(well.id);
                                setUpgradeModalOpen(true);
                              }}
                              className="p-1.5 rounded-lg border transition-all bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border-amber-500/30 cursor-pointer"
                              title="QA Engine (Pro required)"
                              aria-label={`Upgrade to open QA Engine for ${well.name}`}
                            >
                              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          ) : (
                            <Link
                              href={`/qa-engine?wellId=${encodeURIComponent(well.id)}`}
                              className={`p-1.5 rounded-lg border transition-all ${
                                hasCurves
                                  ? "bg-purple-500/10 hover:bg-purple-500/25 text-purple-300 border-purple-500/30"
                                  : "bg-slate-800/60 text-slate-400 border-slate-700/60"
                              }`}
                              title="Repair in QA Engine"
                              aria-label={`Open QA Engine for ${well.name}`}
                            >
                              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                            </Link>
                          )}

                          <Link
                            href={`/standardisation?wellId=${encodeURIComponent(well.id)}`}
                            className="p-1.5 rounded-lg bg-wellqc-card hover:bg-slate-800 text-slate-300 hover:text-white border border-wellqc-border transition-colors"
                            title="Open in Standardisation Engine"
                            aria-label={`Standardise curves for ${well.name}`}
                          >
                            <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                          </Link>

                          {well.canDelete && (
                            <button
                              type="button"
                              onClick={() => setDeleteConfirmWell(well)}
                              disabled={deletingId === well.id}
                              className="p-1.5 rounded-lg bg-wellqc-card hover:bg-rose-500/20 text-slate-300 hover:text-rose-400 border border-wellqc-border hover:border-rose-500/40 transition-colors disabled:opacity-50 cursor-pointer"
                              title="Permanently delete well & LAS files"
                              aria-label={`Delete well ${well.name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Server-Side Pagination Footer (25 rows/page — Item 11) */}
        {totalFiltered > PAGE_SIZE && (
          <div className="px-4 py-3 border-t border-wellqc-border bg-wellqc-card/50 flex items-center justify-between text-xs font-mono text-slate-400">
            <span>
              Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, totalFiltered)} of{" "}
              {totalFiltered} wells
            </span>
            <div className="flex items-center space-x-2">
              <button
                type="button"
                disabled={page === 0 || isLoading}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="px-2.5 py-1 rounded-lg bg-wellqc-panel border border-wellqc-border text-slate-200 hover:border-cyan-500 disabled:opacity-40 flex items-center space-x-1 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Previous</span>
              </button>
              <span className="text-slate-300">
                Page {page + 1} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page + 1 >= totalPages || isLoading}
                onClick={() => setPage((p) => p + 1)}
                className="px-2.5 py-1 rounded-lg bg-wellqc-panel border border-wellqc-border text-slate-200 hover:border-cyan-500 disabled:opacity-40 flex items-center space-x-1 cursor-pointer"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Single Delete Confirmation Modal */}
      {deleteConfirmWell && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-wellqc-panel border border-rose-500/40 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl font-mono">
            <h3 className="text-sm font-bold text-white flex items-center space-x-2">
              <Trash2 className="w-4 h-4 text-rose-400" aria-hidden="true" />
              <span>Delete Well &amp; Purge LAS Files?</span>
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Permanently delete <strong className="text-white">{deleteConfirmWell.name}</strong> and
              all associated LAS files from PostgreSQL and Cloudflare R2? This cannot be undone.
            </p>
            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmWell(null)}
                className="px-3.5 py-2 rounded-xl bg-wellqc-card border border-wellqc-border text-slate-300 text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingId === deleteConfirmWell.id}
                onClick={() => void handleDeleteWell(deleteConfirmWell)}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {deletingId === deleteConfirmWell.id ? "Deleting..." : "Delete Permanently"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Delete Confirmation Modal */}
      {bulkDeleteConfirmOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-wellqc-panel border border-rose-500/40 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl font-mono">
            <h3 className="text-sm font-bold text-white flex items-center space-x-2">
              <Trash2 className="w-4 h-4 text-rose-400" aria-hidden="true" />
              <span>Delete {selectedIds.size} Selected Well(s)?</span>
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Permanently purge {selectedIds.size} selected well(s) and their LAS blobs from
              PostgreSQL and Cloudflare R2?
            </p>
            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                onClick={() => setBulkDeleteConfirmOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-wellqc-card border border-wellqc-border text-slate-300 text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isBulkDeleting}
                onClick={() => void handleBulkDelete()}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {isBulkDeleting ? "Deleting..." : "Delete All Selected"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Multi-Well 3D Pad Viewer */}
      {pad3DOpen && wells.length >= 2 && (
        <MultiWell3DPadViewer
          selectedWells={
            selectedIds.size >= 2
              ? wells.filter((w) => selectedIds.has(w.id)).slice(0, 5)
              : wells.slice(0, 5)
          }
          onClose={() => setPad3DOpen(false)}
        />
      )}

      {/* Paystack License Upgrade Modal */}
      {upgradeModalOpen && (
        <PaystackUpgradeModal
          isOpen={upgradeModalOpen}
          onClose={() => setUpgradeModalOpen(false)}
          defaultPlanId="PRO_MONTHLY"
          targetWellId={targetUpgradeWellId}
          reason="Upgrade to WellQC Pro to access automated petrophysical repair, despiking, KNN/Spline null imputation, and certified exports."
        />
      )}
    </div>
  );
}
