"use client";

import React, { useState, useEffect, useMemo, useCallback, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { AppShell } from "@/components/layout/app-shell";
import { CleanedLogViewer } from "@/components/well-log/cleaned-log-viewer";
import {
  repairQAEngine,
  rankGapsQAEngine,
  QARepairResponse,
  QAChangeReport,
} from "@/lib/las/api";
import { loadFullLasText } from "@/lib/las/full-text-store";
import { downloadTextFile } from "@/lib/las/storage-utils";
import {
  ParsedLAS,
  QualityAnalysisResult,
  AnomalyReportItem,
  WellListItem,
  WellDetailResponse,
  ApprovedFix,
  GapRecommendationResult,
} from "@/lib/api-types";
import {
  ShieldCheck,
  Download,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  RefreshCw,
  CheckSquare,
  Square,
  FileText,
  BadgeCheck,
  TrendingUp,
  FileCode,
  Copy,
  Check,
  RotateCcw,
  X,
  FileDown,
  ChevronDown,
  Lock,
  ArrowRight,
  Database,
  Eye,
  Box,
  GripVertical,
} from "lucide-react";
import { PaystackUpgradeModal } from "@/components/payments/paystack-upgrade-modal";

const Borehole3DViewer = dynamic(
  () => import("@/components/well-log/borehole-3d-viewer").then((mod) => mod.Borehole3DViewer),
  {
    ssr: false,
    loading: () => (
      <div className="min-h-[420px] bg-wellqc-card border border-wellqc-border rounded-2xl flex flex-col items-center justify-center space-y-3 font-mono text-xs text-slate-400">
        <div className="w-7 h-7 rounded-full border-2 border-cyan-400 border-t-transparent animate-spin" />
        <span>Loading Live 3D Borehole Companion...</span>
      </div>
    ),
  }
);

// The four problems dealt with on the Quality Engine page
export type TargetProblemType =
  | "DUPLICATE_DEPTH"
  | "IMPOSSIBLE_VALUE"
  | "NULL_CLUSTER"
  | "EXTREME_SPIKE";

type MethodGroup = "single" | "multi" | "auto";

interface CleaningMethod {
  id: string;
  name: string;
  description: string;
  recommended: boolean;
  group?: MethodGroup;
}

const METHOD_GROUP_ORDER: MethodGroup[] = ["single", "multi", "auto"];

const METHOD_GROUP_LABELS: Record<MethodGroup, string> = {
  single: "Single-curve (uses only this curve)",
  multi: "Multi-curve (uses the other logs)",
  auto: "Automatic",
};

function MethodOptions({ methods }: { methods: CleaningMethod[] }) {
  if (!methods.some((m) => m.group)) {
    return (
      <>
        {methods.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </>
    );
  }
  return (
    <>
      {METHOD_GROUP_ORDER.map((g) => {
        const inGroup = methods.filter((m) => m.group === g);
        if (inGroup.length === 0) return null;
        return (
          <optgroup key={g} label={METHOD_GROUP_LABELS[g]}>
            {inGroup.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </optgroup>
        );
      })}
    </>
  );
}

// Cleaning methods dictionary per problem type
const CLEANING_METHODS: Record<TargetProblemType, CleaningMethod[]> = {
  NULL_CLUSTER: [
    {
      id: "LINEAR",
      name: "Linear",
      description: "Interpolates linearly across continuous null gaps",
      recommended: false,
      group: "single",
    },
    {
      id: "SPLINE",
      name: "Spline",
      description: "Cubic spline interpolation preserving log curvature",
      recommended: false,
      group: "single",
    },
    {
      id: "KNN",
      name: "K-Nearest Neighbours",
      description: "Predicts missing samples based on multi-variate curve correlation",
      recommended: false,
      group: "multi",
    },
    {
      id: "RANDOM_FOREST",
      name: "Random Forest (machine learning)",
      description: "Predicts missing samples using multi-variate Random Forest ensemble",
      recommended: false,
      group: "multi",
    },
    {
      id: "GRADIENT_BOOSTING",
      name: "Gradient Boosting (machine learning)",
      description: "Predicts missing samples using Gradient Boosted decision trees",
      recommended: false,
      group: "multi",
    },
    {
      id: "AUTO",
      name: "AUTO",
      description: "Benchmarks candidate algorithms and selects the best method for this gap",
      recommended: false,
      group: "auto",
    },
  ],
  DUPLICATE_DEPTH: [
    {
      id: "REMOVE_SECOND",
      name: "Remove second",
      description: "Removes the second duplicate depth record, preserving first arrival",
      recommended: false,
    },
    {
      id: "COMPARE_ROWS",
      name: "Compare rows",
      description: "Compares records and keeps the row with more valid readings (keeps first if equal)",
      recommended: false,
    },
    {
      id: "KEEP_LAST",
      name: "Keep last",
      description: "Keeps the last duplicate depth record and removes the earlier ones",
      recommended: false,
    },
  ],
  IMPOSSIBLE_VALUE: [
    {
      id: "REMOVE",
      name: "Remove",
      description: "Sets the out-of-range reading to null (-999.25)",
      recommended: false,
    },
    {
      id: "CLIP",
      name: "Clip",
      description: "Moves reading to the nearest valid physical boundary limit",
      recommended: false,
    },
    {
      id: "DELETE_ROW",
      name: "Delete row",
      description: "Removes the whole row at this depth across all curves (warning: loses good readings on other curves)",
      recommended: false,
    },
  ],
  EXTREME_SPIKE: [
    {
      id: "DESPIKE",
      name: "Two-point neighbour average",
      description: "Replaces the spike with the average of its two neighbouring readings",
      recommended: false,
    },
  ],
};

function normalizeProblemType(rawType: string): TargetProblemType | null {
  const norm = (rawType || "").toUpperCase().trim();
  if (norm.includes("DUP") || norm === "DUPLICATE_DEPTH") return "DUPLICATE_DEPTH";
  if (norm.includes("IMPOSSIBLE") || norm.includes("PHYSICAL") || norm.includes("BOUNDARY") || norm === "IMPOSSIBLE_VALUE") {
    return "IMPOSSIBLE_VALUE";
  }
  if (norm.includes("NULL") || norm === "NULL_CLUSTER" || norm === "NULL_DEPTH") return "NULL_CLUSTER";
  if (norm.includes("SPIKE") || norm === "EXTREME_SPIKE") return "EXTREME_SPIKE";
  return null;
}

function getProblemDisplayName(type: TargetProblemType): string {
  switch (type) {
    case "DUPLICATE_DEPTH":
      return "DUPLICATE_DEPTH";
    case "IMPOSSIBLE_VALUE":
      return "Outside physical limits";
    case "NULL_CLUSTER":
      return "NULL_CLUSTER";
    case "EXTREME_SPIKE":
      return "EXTREME_SPIKE";
  }
}

function getPlainExplanation(type: TargetProblemType, curveName: string): string {
  switch (type) {
    case "DUPLICATE_DEPTH":
      return `The same depth reading appears twice in the sequence for ${curveName || "index"}.`;
    case "IMPOSSIBLE_VALUE":
      return `A reading on ${curveName || "this curve"} exceeds physical thermodynamic bounds.`;
    case "NULL_CLUSTER":
      return `A contiguous stretch of missing readings was found on ${curveName || "this curve"}.`;
    case "EXTREME_SPIKE":
      return `On the sonic (${curveName || "DT"}) curve, a reading whose jump to both neighbours is much bigger than the curve's usual step, in the same direction.`;
  }
}

function isFlagCurve(curveMnemonic: string): boolean {
  const norm = (curveMnemonic || "").toUpperCase().trim();
  return ["FLUID", "FLUID_CODE", "FLAG", "FACIES", "ZONE", "LITH", "LITHO", "LITHOLOGY", "LITHO_CODE"].includes(norm);
}

function getUnfillableReason(a: AnomalyReportItem, step: number): string | null {
  const pType = normalizeProblemType(a.anomalyType);
  if (pType !== "NULL_CLUSTER") return null;

  if (isFlagCurve(a.curveMnemonic)) {
    return "Flag curves (e.g. FLUID) hold whole-number codes and cannot be numerically filled.";
  }

  const stepVal = Math.abs(step) || 0.5;
  const gapSamples = Math.round(Math.abs(a.depthEnd - a.depthStart) / stepVal) + 1;
  if (gapSamples > 100) {
    return `Cluster length is ${gapSamples} samples, which exceeds the 100-sample limit and cannot be filled.`;
  }

  return null;
}

function getAnomalyChangeDetails(
  a: AnomalyReportItem,
  dec: FixDecision | undefined,
  depthUnit: string,
  rawLas: ParsedLAS | null,
  changeReport?: QAChangeReport
) {
  const pType = normalizeProblemType(a.anomalyType)!;
  const isApproved = dec?.status === "APPROVED";
  const step = Math.abs(rawLas?.wellInfo?.step || 0.5) || 0.5;

  let samplesChanged = 0;
  let foundInReport = false;

  if (isApproved && changeReport?.fixResults && changeReport.fixResults.length > 0) {
    const curveName = (a.curveMnemonic || "WELL").trim().toLowerCase();
    const match = changeReport.fixResults.find((fr) => {
      const frProb = normalizeProblemType(fr.problem) || fr.problem;
      const frCurve = (fr.curve || "").trim().toLowerCase();
      const probMatch =
        frProb === pType ||
        fr.problem?.toLowerCase() === a.anomalyType?.toLowerCase() ||
        fr.problem?.toLowerCase() === (pType || "").toLowerCase();
      const curveMatch =
        frCurve === curveName ||
        (pType === "DUPLICATE_DEPTH" && (frCurve === "dept" || frCurve === "depth" || frCurve === "well"));
      const depthStartMatch =
        Math.abs(fr.depthStart - a.depthStart) < 1e-4 ||
        Math.abs(fr.depthStart - a.depthStart) <= step * 0.51;
      const depthEndMatch =
        Math.abs(fr.depthEnd - a.depthEnd) < 1e-4 ||
        Math.abs(fr.depthEnd - a.depthEnd) <= step * 0.51;

      return probMatch && curveMatch && depthStartMatch && depthEndMatch;
    });

    if (match) {
      samplesChanged = match.samplesChanged;
      foundInReport = true;
    }
  }

  if (isApproved && !foundInReport) {
    if (pType === "DUPLICATE_DEPTH") {
      samplesChanged = 1;
    } else if (pType === "IMPOSSIBLE_VALUE") {
      if (a.depthStart === a.depthEnd) {
        samplesChanged = 1;
      } else {
        samplesChanged = Math.max(1, Math.round(Math.abs(a.depthEnd - a.depthStart) / step) + 1);
      }
    } else if (pType === "NULL_CLUSTER") {
      samplesChanged = Math.max(1, Math.round(Math.abs(a.depthEnd - a.depthStart) / step) + 1);
    } else if (pType === "EXTREME_SPIKE") {
      samplesChanged = 1;
    }
  }

  // Get raw reading at depthStart if available
  let rawValStr: string | null = null;
  if (rawLas && rawLas.data && rawLas.data.depth && rawLas.data.curves) {
    const curveArr = rawLas.data.curves[a.curveMnemonic];
    if (curveArr) {
      const idx = rawLas.data.depth.findIndex((d) => Math.abs(d - a.depthStart) < step * 0.5);
      if (idx !== -1 && curveArr[idx] !== undefined) {
        const v = curveArr[idx];
        const nullVal = rawLas.wellInfo?.nullValue ?? -999.25;
        if (v !== nullVal && Number.isFinite(v)) {
          rawValStr = Number(v).toFixed(4);
        }
      }
    }
  }

  let valBefore = "Measured reading";
  let valAfter = "Unchanged";

  if (pType === "DUPLICATE_DEPTH") {
    valBefore = `Duplicate depth (${a.depthStart} ${depthUnit})`;
    if (isApproved) {
      valAfter = dec.methodId === "COMPARE_ROWS"
        ? "Kept row with more valid readings"
        : dec.methodId === "KEEP_LAST"
          ? "Earlier rows removed (kept last)"
          : "Second row removed (kept first)";
    } else {
      valAfter = "Duplicate kept";
    }
  } else if (pType === "IMPOSSIBLE_VALUE") {
    valBefore = rawValStr ? `${rawValStr} (out of bounds)` : `Out-of-bounds (${a.depthStart} ${depthUnit})`;
    if (isApproved) {
      if (dec.methodId === "CLIP") {
        valAfter = "Clipped to physical limit";
      } else if (dec.methodId === "DELETE_ROW") {
        valAfter = "Row deleted across all curves";
      } else {
        valAfter = "Set to null (-999.25)";
      }
    } else {
      valAfter = "Out-of-bounds kept";
    }
  } else if (pType === "NULL_CLUSTER") {
    const gapLen = Math.max(1, Math.round(Math.abs(a.depthEnd - a.depthStart) / step) + 1);
    valBefore = `Null gap (-999.25, ${gapLen} samples)`;
    if (isApproved) {
      valAfter = `Filled with ${dec.method || dec.methodId || "Linear"}`;
    } else {
      valAfter = "Null gap left unfilled";
    }
  } else if (pType === "EXTREME_SPIKE") {
    valBefore = rawValStr ? `${rawValStr} (spike)` : `Spike reading (${a.depthStart} ${depthUnit})`;
    if (isApproved) {
      valAfter = "Replaced by two-point neighbour average";
    } else {
      valAfter = "Spike kept";
    }
  }

  return { samplesChanged, valBefore, valAfter };
}

function getGradeBadgeStyle(grade: string): string {
  switch ((grade || "").toUpperCase()) {
    case "EXCELLENT":
      return "bg-emerald-500/20 text-emerald-300 border-emerald-500/40";
    case "GOOD":
      return "bg-cyan-500/20 text-cyan-300 border-cyan-500/40";
    case "POOR":
      return "bg-amber-500/20 text-amber-300 border-amber-500/40";
    case "CRITICAL":
      return "bg-rose-500/20 text-rose-300 border-rose-500/40";
    default:
      return "bg-slate-500/20 text-slate-300 border-slate-500/40";
  }
}

interface FixDecision {
  status: "APPROVED" | "REJECTED";
  method?: string;
  methodId?: string;
}

// Saved upload workspace helpers (used by "2. Load the active upload" inside the component).
function readSavedWorkspace(): string | null {
  try {
    const stored = localStorage.getItem("wellqc_upload_workspace");
    if (!stored) return null;
    return JSON.stringify({ userId: localStorage.getItem("wellqc_active_user_id"), stored });
  } catch {
    return null;
  }
}
const subscribeToNothing = () => () => { };
const getServerWorkspace = (): string | null => null;

export default function QAEngineWorkspace() {
  // Data source mode: active upload workspace vs saved database wells
  const [sourceChoice, setSourceChoice] = useState<"ACTIVE_UPLOAD" | "DATABASE_WELL">(() => {
    if (typeof window !== "undefined") {
      try {
        if (new URLSearchParams(window.location.search).has("wellId")) {
          return "DATABASE_WELL";
        }
      } catch {}
    }
    return "ACTIVE_UPLOAD";
  });
  const [activeUploadAvailable, setActiveUploadAvailable] = useState<boolean>(false);

  // Well Data State
  const [wellName, setWellName] = useState<string>("Select a well...");
  const [wellId, setWellId] = useState<string>("");
  const [operator, setOperator] = useState<string>("WellQC Petrophysics");
  const [field, setField] = useState<string>("Deepwater Basin");
  const [depthUnit, setDepthUnit] = useState<string>("FT");
  const [rawLas, setRawLas] = useState<ParsedLAS | null>(null);
  const [rawLasText, setRawLasText] = useState<string>("");
  const [qaResult, setQaResult] = useState<QualityAnalysisResult | null>(null);

  // Database Wells List
  const [dbWells, setDbWells] = useState<WellListItem[]>([]);
  const [selectedDbWellId, setSelectedDbWellId] = useState<string>(() => {
    if (typeof window !== "undefined") {
      try {
        return new URLSearchParams(window.location.search).get("wellId") || "";
      } catch {}
    }
    return "";
  });
  const [isLoadingWells, setIsLoadingWells] = useState<boolean>(false);

  // ─── Section 2 Decisions & Filtering State ─────────────────────────────────
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");
  const [selectedAnomalyIds, setSelectedAnomalyIds] = useState<Set<string>>(new Set());
  const [decisions, setDecisions] = useState<Record<string, FixDecision>>({});
  const [openRowApproveId, setOpenRowApproveId] = useState<string | null>(null);
  const [selectedMethodPerRow, setSelectedMethodPerRow] = useState<Record<string, string>>({});

  // Batch action selection method override
  const [batchMethodOverride, setBatchMethodOverride] = useState<string | null>(null);

  // AUTO benchmark ranking state for null clusters (Item 4)
  const [isRankingGaps, setIsRankingGaps] = useState<boolean>(false);
  const [gapRecommendations, setGapRecommendations] = useState<Record<string, GapRecommendationResult>>({});

  // ─── Section 3 & 4 Execution & Export State ────────────────────────────────
  const [isExecutingRepair, setIsExecutingRepair] = useState<boolean>(false);
  const [repairResult, setRepairResult] = useState<QARepairResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [copiedCertId, setCopiedCertId] = useState<boolean>(false);

  // Live 3D Borehole Companion State (reflects cleaning fixes in real time)
  const [show3DCompanion, setShow3DCompanion] = useState<boolean>(true);
  const [view3DMode, setView3DMode] = useState<"AUTO" | "RAW" | "CLEANED">("AUTO");
  const [focused3DDepth, setFocused3DDepth] = useState<number | null>(null);
  const [highlightedAnomalyId, setHighlightedAnomalyId] = useState<string | null>(null);
  const [reportExported, setReportExported] = useState<boolean>(false);
  const [isUploadingToDb, setIsUploadingToDb] = useState<boolean>(false);
  const [uploadSuccessWell, setUploadSuccessWell] = useState<{ id: string; name: string; qualityScore?: number } | null>(null);
  const [uploadDbError, setUploadDbError] = useState<string | null>(null);

  // ─── Dynamic Resizable Split-Pane State (Section 2 Fixes <-> Live 3D Borehole) ───
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    if (typeof window === "undefined") return 56;
    try {
      const saved = parseFloat(localStorage.getItem("wellqc_qa_split_ratio") || "");
      if (Number.isFinite(saved) && saved >= 32 && saved <= 74) return saved;
    } catch { }
    return 56;
  });
  const [isResizingSplit, setIsResizingSplit] = useState<boolean>(false);

  const updateSplitRatio = useCallback((nextPct: number) => {
    const clamped = Math.max(32, Math.min(74, Math.round(nextPct * 10) / 10));
    setSplitRatio(clamped);
    try {
      localStorage.setItem("wellqc_qa_split_ratio", String(clamped));
    } catch { }
  }, []);

  const handleSplitPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsResizingSplit(true);
      const onMove = (ev: PointerEvent) => {
        const container = splitContainerRef.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pct = ((ev.clientX - rect.left) / rect.width) * 100;
        updateSplitRatio(pct);
      };
      const onUp = () => {
        setIsResizingSplit(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [updateSplitRatio]
  );

  // ─── Subscription & Paywall Gatekeeper State ──────────────────────────────
  const [userProfile, setUserProfile] = useState<{
    tier: string;
    role: string;
    name: string;
    email: string;
  } | null>(null);
  const [isVerifyingTier, setIsVerifyingTier] = useState<boolean>(true);
  const [upgradeModalOpen, setUpgradeModalOpen] = useState<boolean>(false);

  const isLicensed = userProfile
    ? (userProfile.tier !== "FREE" || userProfile.role === "ADMIN")
    : false;
  const isPaidUser = isLicensed;

  useEffect(() => {
    let active = true;

    async function verifyUserSubscription() {
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        if (res.ok) {
          const { user } = await res.json();
          if (active && user) {
            setUserProfile({
              tier: (user.tier || "FREE").toUpperCase(),
              role: (user.role || "USER").toUpperCase(),
              name: user.name || "",
              email: user.email || "",
            });
          }
        }
      } catch (err) {
        console.warn("Failed to check subscription tier:", err);
      } finally {
        if (active) setIsVerifyingTier(false);
      }
    }

    verifyUserSubscription();

    const handleUserUpdate = () => verifyUserSubscription();
    window.addEventListener("wellqc_user_updated", handleUserUpdate);
    return () => {
      active = false;
      window.removeEventListener("wellqc_user_updated", handleUserUpdate);
    };
  }, []);

  // 1. Initial Load: Fetch DB Wells and inspect local Active Upload
  const loadDbWells = useCallback(async () => {
    try {
      setIsLoadingWells(true);
      const res = await fetch("/api/wells", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.wells)) {
          setDbWells(data.wells);
        }
      }
    } catch (e) {
      console.warn("Failed to load DB wells for Quality Engine:", e);
    } finally {
      setIsLoadingWells(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadDbWells();
    });
    return () => {
      active = false;
    };
  }, [loadDbWells]);

  // 2. Load the active upload saved by the upload page. useSyncExternalStore gives the server
  // render and the first client render the same (empty) value, then supplies the saved value
  // right after hydration. The subscription is a no-op on purpose: the saved workspace is
  // applied once, and changes made in other tabs later are ignored.
  const savedWorkspace = useSyncExternalStore(subscribeToNothing, readSavedWorkspace, getServerWorkspace);
  const [appliedWorkspace, setAppliedWorkspace] = useState<string | null>(null);
  if (savedWorkspace !== appliedWorkspace) {
    setAppliedWorkspace(savedWorkspace);
    try {
      const hasWellIdQuery = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("wellId");
      const { userId: activeUserId, stored } = JSON.parse(savedWorkspace ?? "{}");
      if (stored) {
        const parsedData = JSON.parse(stored);
        if (parsedData?.parsedLAS && (!parsedData.userId || !activeUserId || parsedData.userId === activeUserId)) {
          setActiveUploadAvailable(true);
          if (!hasWellIdQuery) {
            setRawLas(parsedData.parsedLAS);
            setRawLasText(parsedData.rawText || "");
            const rawWn = parsedData.parsedLAS.wellInfo?.wellName || "";
            const validName =
              rawWn && rawWn !== "2" && !/^\d+$/.test(rawWn)
                ? rawWn
                : parsedData.fileName
                  ? parsedData.fileName.replace(/\.(las|txt)$/i, "")
                  : "Active Upload Well";
            setWellName(validName);
            setWellId("active-upload");
            setOperator(parsedData.parsedLAS.wellInfo?.company || "WellQC Petrophysics");
            setField(parsedData.parsedLAS.wellInfo?.field || "Deepwater Basin");
            setDepthUnit(parsedData.parsedLAS.wellInfo?.depthUnit || "FT");
            setQaResult(parsedData.qaResult || null);
            setSourceChoice("ACTIVE_UPLOAD");
          }
        }
      }
    } catch (err) {
      console.warn("Could not read active upload workspace:", err);
    }
  }

  // Load full LAS text from IndexedDB for active upload if rawLasText is empty
  useEffect(() => {
    if (sourceChoice !== "ACTIVE_UPLOAD" || !rawLas || rawLasText) return;
    let cancelled = false;

    loadFullLasText()
      .then((stored) => {
        if (cancelled || !stored || !stored.fullText) return;
        const wn = rawLas.wellInfo?.wellName;
        if (wn && !stored.fullText.includes(wn)) {
          return;
        }
        setRawLasText(stored.fullText);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [sourceChoice, rawLas, rawLasText]);

  // Helper to reset all review decisions & results from scratch
  const resetWorkspaceState = useCallback(() => {
    setRepairResult(null);
    setDecisions({});
    setSelectedAnomalyIds(new Set());
    setOpenRowApproveId(null);
    setCategoryFilter("ALL");
    setErrorMessage("");
    setReportExported(false);
    setGapRecommendations({});
    setUploadSuccessWell(null);
    setUploadDbError(null);
  }, []);

  // Handle selecting a database well
  const handleSelectDbWell = useCallback(
    async (id: string) => {
      if (!id) return;
      setSelectedDbWellId(id);
      resetWorkspaceState();

      try {
        const res = await fetch(`/api/wells/${id}`, { cache: "no-store" });
        if (!res.ok) {
          throw new Error(`Failed to load well details (status ${res.status})`);
        }
        const detail: WellDetailResponse = await res.json();
        setWellName(detail.well.name || "Database Well");
        setWellId(detail.well.id);
        setOperator(detail.well.operatorName || "WellQC Petrophysics");
        setField(detail.well.fieldName || "Offshore Basin");
        setDepthUnit(detail.well.depthUnit || "FT");

        // Construct ParsedLAS
        const parsedFromDb: ParsedLAS = {
          version: "2.0",
          wrap: false,
          wellInfo: {
            wellName: detail.well.name,
            company: detail.well.operatorName,
            field: detail.well.fieldName,
            location: "",
            country: detail.well.country,
            state: "",
            apiUwi: detail.well.apiNo,
            serviceCompany: "",
            date: detail.well.createdAt || "",
            startDepth: detail.curvesData.depth?.[0] ?? 0,
            stopDepth: detail.curvesData.depth?.[detail.curvesData.depth.length - 1] ?? 0,
            step: 0.5,
            nullValue: -999.25,
            depthUnit: detail.well.depthUnit || "FT",
          },
          curves: Object.keys(detail.curvesData.curves || {}).map((m) => ({
            mnemonic: m,
            unit: "",
            code: "",
            description: "",
          })),
          data: {
            depth: detail.curvesData.depth || [],
            curves: detail.curvesData.curves || {},
          },
          rawHeader: "",
          totalPoints: detail.well.pointCount || detail.curvesData.depth?.length || 0,
        };

        setRawLas(parsedFromDb);
        setRawLasText("");

        const qaFromDb: QualityAnalysisResult = {
          overallScore: detail.well.qualityScore || 80,
          qualityGrade: (detail.well.qualityGrade as QualityAnalysisResult["qualityGrade"]) || "GOOD",
          completenessScore: 85,
          consistencyScore: 85,
          anomalyCount: detail.anomalies?.length || 0,
          criticalCount: detail.anomalies?.filter((a) => a.severity === "CRITICAL").length || 0,
          warningCount: detail.anomalies?.filter((a) => a.severity === "WARNING").length || 0,
          curveSummaries: detail.curveSummaries || [],
          anomalies: (detail.anomalies || []).map((a, idx) => ({
            id: `db-anom-${idx}`,
            curveMnemonic: a.curveMnemonic,
            depthStart: a.depthStart,
            depthEnd: a.depthEnd,
            anomalyType: a.anomalyType as AnomalyReportItem["anomalyType"],
            severity: a.severity as AnomalyReportItem["severity"],
            description: a.description,
            suggestedCorrection: a.suggestedCorrection,
          })),
          missingStandardCurves: [],
        };
        setQaResult(qaFromDb);
      } catch (err: unknown) {
        setErrorMessage((err instanceof Error && err.message) || "Failed to load well details.");
      }
    },
    [resetWorkspaceState]
  );

  // 3. Inspect URL query parameters for ?wellId=<id> to automatically focus the requested saved well
  useEffect(() => {
    const targetWellId = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("wellId") : null;
    if (!targetWellId) return;

    let cancelled = false;
    fetch(`/api/wells/${targetWellId}`, { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load well details (status ${res.status})`);
        return res.json();
      })
      .then((detail: WellDetailResponse) => {
        if (cancelled) return;
        setWellName(detail.well.name || "Database Well");
        setWellId(detail.well.id);
        setOperator(detail.well.operatorName || "WellQC Petrophysics");
        setField(detail.well.fieldName || "Offshore Basin");
        setDepthUnit(detail.well.depthUnit || "FT");

        const parsedFromDb: ParsedLAS = {
          version: "2.0",
          wrap: false,
          wellInfo: {
            wellName: detail.well.name,
            company: detail.well.operatorName,
            field: detail.well.fieldName,
            location: "",
            country: detail.well.country,
            state: "",
            apiUwi: detail.well.apiNo,
            serviceCompany: "",
            date: detail.well.createdAt || "",
            startDepth: detail.curvesData.depth?.[0] ?? 0,
            stopDepth: detail.curvesData.depth?.[detail.curvesData.depth.length - 1] ?? 0,
            step: 0.5,
            nullValue: -999.25,
            depthUnit: detail.well.depthUnit || "FT",
          },
          curves: Object.keys(detail.curvesData.curves || {}).map((m) => ({
            mnemonic: m,
            unit: "",
            code: "",
            description: "",
          })),
          data: {
            depth: detail.curvesData.depth || [],
            curves: detail.curvesData.curves || {},
          },
          rawHeader: "",
          totalPoints: detail.well.pointCount || detail.curvesData.depth?.length || 0,
        };
        setRawLas(parsedFromDb);
        setRawLasText("");

        const qaFromDb: QualityAnalysisResult = {
          overallScore: detail.well.qualityScore ?? 80,
          qualityGrade: (detail.well.qualityGrade as QualityAnalysisResult["qualityGrade"]) ?? "GOOD",
          completenessScore: 85,
          consistencyScore: 85,
          anomalyCount: detail.anomalies?.length || 0,
          criticalCount: detail.anomalies?.filter((a) => a.severity === "CRITICAL").length || 0,
          warningCount: detail.anomalies?.filter((a) => a.severity === "WARNING").length || 0,
          curveSummaries: detail.curveSummaries || [],
          anomalies: (detail.anomalies || []).map((a, idx) => ({
            id: `db-anom-${idx}`,
            curveMnemonic: a.curveMnemonic,
            depthStart: a.depthStart,
            depthEnd: a.depthEnd,
            anomalyType: a.anomalyType as AnomalyReportItem["anomalyType"],
            severity: a.severity as AnomalyReportItem["severity"],
            description: a.description,
            suggestedCorrection: a.suggestedCorrection,
          })),
          missingStandardCurves: [],
        };
        setQaResult(qaFromDb);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setErrorMessage((err instanceof Error && err.message) || "Failed to load well details.");
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Switch Data Source
  const handleSourceChange = (newSource: "ACTIVE_UPLOAD" | "DATABASE_WELL") => {
    setSourceChoice(newSource);
    resetWorkspaceState();

    if (newSource === "ACTIVE_UPLOAD") {
      if (typeof window !== "undefined") {
        try {
          const stored = localStorage.getItem("wellqc_upload_workspace");
          if (stored) {
            const parsed = JSON.parse(stored);
            if (parsed && parsed.parsedLAS) {
              setRawLas(parsed.parsedLAS);
              setRawLasText(parsed.rawText || "");
              const rawWn = parsed.parsedLAS.wellInfo?.wellName || "";
              const validName =
                rawWn && rawWn !== "2" && !/^\d+$/.test(rawWn)
                  ? rawWn
                  : parsed.fileName
                    ? parsed.fileName.replace(/\.(las|txt)$/i, "")
                    : "Active Upload Well";
              setWellName(validName);
              setWellId("active-upload");
              setOperator(parsed.parsedLAS.wellInfo?.company || "WellQC Petrophysics");
              setField(parsed.parsedLAS.wellInfo?.field || "Deepwater Basin");
              setDepthUnit(parsed.parsedLAS.wellInfo?.depthUnit || "FT");
              setQaResult(parsed.qaResult || null);
              return;
            }
          }
        } catch (e) {
          console.warn("Failed to reload active upload:", e);
        }
      }
      setWellName("No active upload found");
      setRawLas(null);
      setQaResult(null);
    } else {
      // Switched to Saved Database Wells
      if (dbWells.length > 0) {
        const first = dbWells[0];
        handleSelectDbWell(first.id);
      } else {
        setWellName("No database wells stored");
        setRawLas(null);
        setQaResult(null);
      }
    }
  };

  // ─── Filter Target Anomalies (Duplicate Depths, Impossible Values, Null Clusters, Extreme Spikes)
  const targetAnomalies = useMemo<AnomalyReportItem[]>(() => {
    if (!qaResult?.anomalies) return [];
    return qaResult.anomalies
      .filter((a) => normalizeProblemType(a.anomalyType) !== null)
      .map((a, index) => {
        const pType = normalizeProblemType(a.anomalyType)!;
        return {
          ...a,
          id: a.id || `target-anom-${index}-${a.curveMnemonic}-${a.depthStart}`,
          anomalyType: pType,
        };
      });
  }, [qaResult]);

  // Anomaly Category Counts
  const counts = useMemo(() => {
    let dup = 0;
    let imp = 0;
    let nul = 0;
    let spk = 0;
    targetAnomalies.forEach((a) => {
      const pType = normalizeProblemType(a.anomalyType);
      if (pType === "DUPLICATE_DEPTH") dup++;
      else if (pType === "IMPOSSIBLE_VALUE") imp++;
      else if (pType === "NULL_CLUSTER") nul++;
      else if (pType === "EXTREME_SPIKE") spk++;
    });

    const approvedCount = Object.values(decisions).filter((d) => d.status === "APPROVED").length;
    const criticalCount = targetAnomalies.filter((a) => a.severity === "CRITICAL").length;
    const warningCount = targetAnomalies.filter((a) => a.severity === "WARNING").length;

    return {
      total: targetAnomalies.length,
      dup,
      imp,
      nul,
      spk,
      criticalCount,
      warningCount,
      approvedCount,
    };
  }, [targetAnomalies, decisions]);

  // Filtered by category button
  const filteredAnomalies = useMemo(() => {
    if (categoryFilter === "ALL") return targetAnomalies;
    return targetAnomalies.filter((a) => {
      const pType = normalizeProblemType(a.anomalyType);
      return pType === categoryFilter;
    });
  }, [targetAnomalies, categoryFilter]);

  // Determine currently active batch problem type if any items are ticked
  const batchActiveType = useMemo<TargetProblemType | null>(() => {
    if (selectedAnomalyIds.size === 0) return null;
    const firstId = Array.from(selectedAnomalyIds)[0];
    const found = targetAnomalies.find((a) => a.id === firstId);
    return found ? normalizeProblemType(found.anomalyType) : null;
  }, [selectedAnomalyIds, targetAnomalies]);

  // Derive default batch method from active batch type
  const defaultBatchMethod = useMemo(() => {
    if (!batchActiveType) return "";
    const methods = CLEANING_METHODS[batchActiveType];
    const rec = methods.find((m) => m.recommended) || methods[0];
    return rec?.id || "";
  }, [batchActiveType]);

  const batchMethod = batchMethodOverride ?? defaultBatchMethod;

  // Toggle tick box on a row (Item 5: do not allow selecting unfillable clusters)
  const handleToggleTick = (id: string, itemType: TargetProblemType) => {
    const anom = targetAnomalies.find((a) => a.id === id);
    if (anom && itemType === "NULL_CLUSTER") {
      const unfillable = getUnfillableReason(anom, rawLas?.wellInfo?.step || 0.5);
      if (unfillable) return;
    }

    setSelectedAnomalyIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        // If there are already items, only allow if same problem type
        if (next.size > 0 && batchActiveType && batchActiveType !== itemType) {
          return prev;
        }
        next.add(id);
      }
      return next;
    });
  };

  // Run AUTO Benchmark for selected null clusters (Item 4)
  const handleRunAutoBenchmark = async (anomalyIds: Set<string>) => {
    setIsRankingGaps(true);
    setErrorMessage("");

    try {
      const gapsToRank: Array<{ id: string; curve: string; depthStart: number; depthEnd: number }> = [];
      anomalyIds.forEach((id) => {
        const anom = targetAnomalies.find((a) => a.id === id);
        if (anom && normalizeProblemType(anom.anomalyType) === "NULL_CLUSTER") {
          const unfillable = getUnfillableReason(anom, rawLas?.wellInfo?.step || 0.5);
          if (!unfillable) {
            gapsToRank.push({
              id: anom.id!,
              curve: anom.curveMnemonic || "UNKNOWN",
              depthStart: anom.depthStart,
              depthEnd: anom.depthEnd,
            });
          }
        }
      });

      if (gapsToRank.length === 0) {
        setErrorMessage("No fillable null clusters selected for AUTO benchmark.");
        return;
      }

      const res = await rankGapsQAEngine({
        wellId: wellId !== "direct-upload" && wellId !== "active-upload" ? wellId : undefined,
        wellName: wellName || "Well Log",
        rawLasText: rawLasText || undefined,
        rawLas: rawLas || undefined,
        gaps: gapsToRank.map((g) => ({
          curve: g.curve,
          depthStart: g.depthStart,
          depthEnd: g.depthEnd,
        })),
      });

      const newRecommendations: Record<string, GapRecommendationResult> = {};
      const newDecisions: Record<string, FixDecision> = {};
      const newSelectedMethods: Record<string, string> = {};

      gapsToRank.forEach((g) => {
        const match = res.recommendations.find(
          (r) =>
            r.curve.toUpperCase() === g.curve.toUpperCase() &&
            Math.abs(r.depthStart - g.depthStart) < 1e-2
        );
        if (match) {
          newRecommendations[g.id] = match;
          const methodName =
            CLEANING_METHODS.NULL_CLUSTER.find((m) => m.id === match.bestMethod)?.name ||
            match.bestMethod;
          newSelectedMethods[g.id] = match.bestMethod;
          newDecisions[g.id] = {
            status: "APPROVED",
            method: `${methodName} (AUTO recommended)`,
            methodId: match.bestMethod,
          };
        }
      });

      setGapRecommendations((prev) => ({ ...prev, ...newRecommendations }));
      setSelectedMethodPerRow((prev) => ({ ...prev, ...newSelectedMethods }));
      setDecisions((prev) => ({ ...prev, ...newDecisions }));
      setSelectedAnomalyIds(new Set());
      setBatchMethodOverride(null);
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to run AUTO benchmark for null clusters."
      );
    } finally {
      setIsRankingGaps(false);
    }
  };

  // Batch Apply to selected
  const handleApplyBatch = async () => {
    if (!batchActiveType || selectedAnomalyIds.size === 0) return;

    if (batchActiveType === "NULL_CLUSTER" && batchMethod === "AUTO") {
      await handleRunAutoBenchmark(selectedAnomalyIds);
      return;
    }

    const methods = CLEANING_METHODS[batchActiveType];
    const chosenMethod = methods.find((m) => m.id === batchMethod) || methods[0];

    setDecisions((prev) => {
      const next = { ...prev };
      selectedAnomalyIds.forEach((id) => {
        const anom = targetAnomalies.find((a) => a.id === id);
        if (anom && batchActiveType === "NULL_CLUSTER") {
          const unfillable = getUnfillableReason(anom, rawLas?.wellInfo?.step || 0.5);
          if (unfillable) return;
        }
        next[id] = {
          status: "APPROVED",
          method: chosenMethod.name,
          methodId: chosenMethod.id,
        };
      });
      return next;
    });
    setSelectedAnomalyIds(new Set());
    setBatchMethodOverride(null);
  };

  // Single Row Approve flow
  const handleOpenRowApprove = (id: string, pType: TargetProblemType) => {
    setOpenRowApproveId((prevId) => (prevId === id ? null : id));
    const recFromAuto = gapRecommendations[id]?.bestMethod;
    const methods = CLEANING_METHODS[pType];
    const defaultMethodId = recFromAuto || methods[0].id;
    setSelectedMethodPerRow((prev) => ({
      ...prev,
      [id]: prev[id] || defaultMethodId,
    }));
  };

  const handleConfirmRowApprove = async (id: string, pType: TargetProblemType) => {
    const methods = CLEANING_METHODS[pType];
    const methodId = selectedMethodPerRow[id] || methods[0].id;

    if (pType === "NULL_CLUSTER" && methodId === "AUTO") {
      await handleRunAutoBenchmark(new Set([id]));
      setOpenRowApproveId(null);
      return;
    }

    const chosen = methods.find((m) => m.id === methodId) || methods[0];
    const isAutoWinner = gapRecommendations[id]?.bestMethod === chosen.id;

    setDecisions((prev) => ({
      ...prev,
      [id]: {
        status: "APPROVED",
        method: isAutoWinner ? `${chosen.name} (AUTO recommended)` : chosen.name,
        methodId: chosen.id,
      },
    }));
    setOpenRowApproveId(null);
  };

  const handleRejectRow = (id: string) => {
    setDecisions((prev) => ({
      ...prev,
      [id]: {
        status: "REJECTED",
      },
    }));
    setOpenRowApproveId(null);
  };

  const handleUndoDecision = (id: string) => {
    setDecisions((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  // Run bar stats
  const approvedCount = counts.approvedCount;
  const rejectedCount = Object.values(decisions).filter((d) => d.status === "REJECTED").length;
  const waitingCount = Math.max(0, targetAnomalies.length - approvedCount - rejectedCount);

  // ─── Execute Cleaning on Approved Fixes (Item 1: Per-Row Approval) ─────────
  const handleExecuteCleaning = async () => {
    if (approvedCount === 0) return;

    setIsExecutingRepair(true);
    setErrorMessage("");
    setUploadSuccessWell(null);
    setUploadDbError(null);

    try {
      // Build per-row approved fixes list
      const approvedFixes: ApprovedFix[] = [];
      Object.entries(decisions).forEach(([id, dec]) => {
        if (dec.status !== "APPROVED") return;
        const anom = targetAnomalies.find((a) => a.id === id);
        if (!anom) return;
        const pType = normalizeProblemType(anom.anomalyType);
        if (!pType) return;

        approvedFixes.push({
          problem: pType,
          curve: pType === "DUPLICATE_DEPTH" ? (anom.curveMnemonic || "DEPT") : (anom.curveMnemonic || "UNKNOWN"),
          depthStart: anom.depthStart,
          depthEnd: anom.depthEnd,
          method: dec.methodId || (pType === "EXTREME_SPIKE" ? "DESPIKE" : undefined),
        });
      });

      const payload = {
        wellId: wellId !== "direct-upload" && wellId !== "active-upload" ? wellId : undefined,
        wellName: wellName || "Well Log",
        rawLasText: rawLasText || undefined,
        rawLas: rawLas || undefined,
        approvedFixes,
        despiking: approvedFixes.some((f) => f.problem === "EXTREME_SPIKE"),
        outlierClipping: approvedFixes.some((f) => f.problem === "IMPOSSIBLE_VALUE"),
        duplicateDepthPruning: approvedFixes.some((f) => f.problem === "DUPLICATE_DEPTH"),
        imputationStrategy: "NONE",
      };

      const result = await repairQAEngine(payload);
      setRepairResult(result);

      // Persist cleaned data so it can be exported from the Audit Reports page for each file
      try {
        const storedRegistry = JSON.parse(localStorage.getItem("wellqc_cleaned_files_registry") || "{}");
        const entryKey = wellName || "Uploaded Well";
        const entryData = {
          wellId,
          wellName: entryKey,
          cleanedLasText: result.cleanedLasText,
          cleanedCsvText: result.cleanedCsvText,
          cleanedScore: result.cleanedScore,
          cleanedGrade: result.cleanedGrade,
          auditCertificateId: result.auditCertificateId,
          timestamp: new Date().toISOString(),
        };
        storedRegistry[entryKey] = entryData;
        if (wellId) {
          storedRegistry[wellId] = entryData;
        }
        localStorage.setItem("wellqc_cleaned_files_registry", JSON.stringify(storedRegistry));

        const uploadWs = localStorage.getItem("wellqc_upload_workspace");
        if (uploadWs) {
          const parsedWs = JSON.parse(uploadWs);
          parsedWs.cleanedLasText = result.cleanedLasText;
          parsedWs.cleanedCsvText = result.cleanedCsvText;
          parsedWs.cleanedScore = result.cleanedScore;
          parsedWs.cleanedGrade = result.cleanedGrade;
          parsedWs.auditCertificateId = result.auditCertificateId;
          localStorage.setItem("wellqc_upload_workspace", JSON.stringify(parsedWs));
        }
      } catch (storageErr) {
        console.warn("Could not save cleaned file to registry:", storageErr);
      }
    } catch (err: unknown) {
      setErrorMessage((err instanceof Error && err.message) || "Failed to execute petrophysical repairs.");
    } finally {
      setIsExecutingRepair(false);
    }
  };

  // ─── Downloads & Exports ───────────────────────────────────────────────────
  const handleExportLAS = () => {
    if (!isLicensed) {
      setUpgradeModalOpen(true);
      return;
    }
    if (!repairResult?.cleanedLasText) return;
    const cleanFileName = `${wellName.replace(/\s+/g, "_")}_CLEANED.las`;
    downloadTextFile(cleanFileName, repairResult.cleanedLasText, "text/plain");
  };

  const handleExportCSV = () => {
    if (!isLicensed) {
      setUpgradeModalOpen(true);
      return;
    }
    if (!repairResult?.cleanedCsvText) return;
    const cleanFileName = `${wellName.replace(/\s+/g, "_")}_CLEANED.csv`;
    downloadTextFile(cleanFileName, repairResult.cleanedCsvText, "text/csv");
  };

  // Change report (CSV) - Item 10: Real sample counts and real values before and after
  const handleExportReport = () => {
    if (!isLicensed) {
      setUpgradeModalOpen(true);
      return;
    }
    if (!targetAnomalies.length) return;

    const rows: string[] = [
      "# Problem,Curve,Depth Interval,Decision,Method Applied,Samples Changed,Value Before,Value After",
    ];

    targetAnomalies.forEach((a, idx) => {
      const pType = normalizeProblemType(a.anomalyType)!;
      const dec = decisions[a.id!];
      const decisionStr = dec ? dec.status : "NOT_REVIEWED";
      const methodStr = dec?.status === "APPROVED" ? dec.method || "Standard" : "None";

      const { samplesChanged, valBefore, valAfter } = getAnomalyChangeDetails(
        a,
        dec,
        depthUnit,
        rawLas,
        repairResult?.changeReport
      );

      rows.push(
        `"${idx + 1}","${getProblemDisplayName(pType)}","${a.curveMnemonic || "WELL"}","${a.depthStart} - ${a.depthEnd} ${depthUnit}","${decisionStr}","${methodStr}","${samplesChanged}","${valBefore}","${valAfter}"`
      );
    });

    const reportContent = rows.join("\n");
    const fileName = `${wellName.replace(/\s+/g, "_")}_Change_Report.csv`;
    downloadTextFile(fileName, reportContent, "text/csv");

    setReportExported(true);
    setTimeout(() => setReportExported(false), 3000);
  };

  const handleCopyCertId = () => {
    if (!repairResult?.auditCertificateId) return;
    navigator.clipboard.writeText(repairResult.auditCertificateId);
    setCopiedCertId(true);
    setTimeout(() => setCopiedCertId(false), 2000);
  };

  const handleUploadCleanedLogToDatabase = async () => {
    if (!repairResult?.cleanedLasText) return;
    setIsUploadingToDb(true);
    setUploadDbError(null);

    try {
      const baseName = wellName.replace(/_CLEANED$/i, "").replace(/\s+/g, "_");
      const cleanFileName = `${baseName}_CLEANED.las`;

      const response = await fetch("/api/las", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: cleanFileName,
          content: repairResult.cleanedLasText,
        }),
      });

      let resultData: { message?: string; well?: { id: string; name: string; qualityScore?: number }; error?: string; detail?: string } | null = null;
      try {
        resultData = await response.json();
      } catch {
        throw new Error(`Server returned HTTP ${response.status} (${response.statusText || "Unexpected response"}).`);
      }

      if (!response.ok || !resultData?.well) {
        throw new Error(resultData?.error || resultData?.detail || `Unable to save cleaned log (HTTP ${response.status}).`);
      }

      setUploadSuccessWell(resultData.well);

      try {
        window.dispatchEvent(new Event("wellqc_wells_updated"));
      } catch { }

      await loadDbWells();
    } catch (err: unknown) {
      setUploadDbError(err instanceof Error ? err.message : "Failed to save cleaned log.");
    } finally {
      setIsUploadingToDb(false);
    }
  };

  // Current quality score before cleaning — only available when real analysis data is loaded
  const hasSelectedWell = Boolean(rawLas && rawLas.curves && rawLas.curves.length > 0 && wellName !== "Select a well...");
  const currentScore = hasSelectedWell && qaResult?.overallScore !== undefined ? qaResult.overallScore : null;
  const currentGrade = hasSelectedWell && qaResult?.qualityGrade ? qaResult.qualityGrade : null;

  // Live 3D Borehole dataset — automatically switches to cleaned curves & remaining anomalies after repair
  const live3DState = useMemo(() => {
    const hasCleaned = Boolean(repairResult?.cleanedLas?.data?.depth?.length);
    const showingCleaned = hasCleaned && view3DMode !== "RAW";
    const activeLas = showingCleaned ? repairResult!.cleanedLas : rawLas;

    const curvesData = {
      depth: activeLas?.data?.depth || [],
      curves: activeLas?.data?.curves || {},
    };

    const allRawAnoms = (qaResult?.anomalies || []).map((a) => ({
      id: a.id,
      depthStart: a.depthStart,
      depthEnd: a.depthEnd ?? a.depthStart,
      curveMnemonic: a.curveMnemonic || "WELL",
      anomalyType: a.anomalyType || "ANOMALY",
      severity: a.severity || "WARNING",
      description: a.description || "",
    }));

    let activeAnomalies = allRawAnoms;
    if (showingCleaned) {
      // Remove anomalies that were approved and cleaned so their 3D halo rings vanish live
      activeAnomalies = (qaResult?.anomalies || [])
        .filter((a) => !a.id || decisions[a.id]?.status !== "APPROVED")
        .map((a) => ({
          id: a.id,
          depthStart: a.depthStart,
          depthEnd: a.depthEnd ?? a.depthStart,
          curveMnemonic: a.curveMnemonic || "WELL",
          anomalyType: a.anomalyType || "ANOMALY",
          severity: a.severity || "WARNING",
          description: a.description || "",
        }));
    }

    return {
      hasCleaned,
      showingCleaned,
      curvesData,
      anomalies: activeAnomalies,
      startDepth: activeLas?.wellInfo?.startDepth ?? curvesData.depth[0] ?? 0,
      stopDepth: activeLas?.wellInfo?.stopDepth ?? curvesData.depth[curvesData.depth.length - 1] ?? 1000,
    };
  }, [rawLas, repairResult, view3DMode, qaResult, decisions]);

  if (isVerifyingTier) {
    return (
      <AppShell>
        <div className="flex flex-col items-center justify-center min-h-[60vh] space-y-4">
          <div className="w-10 h-10 rounded-full border-2 border-cyan-400 border-t-transparent animate-spin" />
          <p className="text-xs font-mono text-slate-400">Verifying subsurface license credentials...</p>
        </div>
      </AppShell>
    );
  }

  if (!isPaidUser) {
    return (
      <AppShell>
        <div className="space-y-8 pb-20 max-w-5xl mx-auto pt-2">
          {/* Paywall Header */}
          <div className="flex items-center justify-between bg-slate-900/60 border border-amber-500/30 p-4 rounded-2xl backdrop-blur-md">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-white font-mono">Quality Engine Access Restricted</span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                    LICENSE REQUIRED
                  </span>
                </div>
                <p className="text-xs text-slate-400 font-mono mt-0.5">
                  Automated petrophysical repairs and AI imputation require an active WellQC+ commercial license.
                </p>
              </div>
            </div>

            <Link
              href="/upload"
              className="px-3.5 py-1.5 rounded-xl border border-slate-700 hover:border-slate-600 bg-slate-800/80 hover:bg-slate-800 text-slate-300 text-xs font-mono transition-all flex items-center gap-1.5 shrink-0"
            >
              <span>Back to Upload</span>
            </Link>
          </div>

          {/* Paywall Hero Banner */}
          <div className="relative rounded-3xl border border-cyan-500/30 bg-gradient-to-b from-slate-900/90 via-slate-950 to-slate-950 p-8 md:p-12 shadow-2xl overflow-hidden backdrop-blur-xl text-center space-y-6">
            <div className="absolute -top-24 -right-24 w-80 h-80 bg-cyan-500/10 rounded-full blur-3xl pointer-events-none" />
            <div className="absolute -bottom-24 -left-24 w-80 h-80 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />

            <div className="inline-flex items-center space-x-2 px-3 py-1.5 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-cyan-400 text-xs font-mono font-bold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>WELLQC PRO PETROPHYSICAL ENGINE</span>
            </div>

            <div className="max-w-2xl mx-auto space-y-3">
              <h1 className="text-3xl md:text-4xl font-black text-white tracking-tight">
                Unlock Automated Repairs &amp; NUPRC Compliance
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed font-sans">
                Your account does not currently have an <span className="text-cyan-400 font-bold font-mono">active commercial license</span>.
                Activate a Professional or Team Workspace license to unlock unlimited LAS ingestion, verified non-destructive despiking, physical clipping, multi-curve gap imputation, and certified CWLS LAS 2.0 exports.
              </p>
            </div>

            {/* Feature comparison cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-left max-w-4xl mx-auto pt-4">
              <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 hover:border-cyan-500/40 transition-all space-y-2">
                <div className="flex items-center gap-2 text-cyan-400 font-bold font-mono text-sm">
                  <ShieldCheck className="w-4 h-4 text-cyan-400" />
                  <span>Verified Petrophysical Despiking</span>
                </div>
                <p className="text-xs text-slate-400 font-mono leading-relaxed">
                  Two-point neighbour mean replacement on sonic DT curves to eliminate telemetry spikes without compromising formation matrix signals.
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 hover:border-cyan-500/40 transition-all space-y-2">
                <div className="flex items-center gap-2 text-cyan-400 font-bold font-mono text-sm">
                  <Sparkles className="w-4 h-4 text-cyan-400" />
                  <span>Multi-Curve AI Gap Imputation</span>
                </div>
                <p className="text-xs text-slate-400 font-mono leading-relaxed">
                  KNN, Random Forest, Spline, and Linear benchmarking with per-gap NRMSE validation to reconstruct lost sensor intervals accurately.
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 hover:border-cyan-500/40 transition-all space-y-2">
                <div className="flex items-center gap-2 text-cyan-400 font-bold font-mono text-sm">
                  <BadgeCheck className="w-4 h-4 text-cyan-400" />
                  <span>NUPRC Form WQC-08-A Audit Trails</span>
                </div>
                <p className="text-xs text-slate-400 font-mono leading-relaxed">
                  Cryptographic before-and-after change certificates and audit logs formatted to Nigerian upstream petroleum compliance standards.
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 hover:border-cyan-500/40 transition-all space-y-2">
                <div className="flex items-center gap-2 text-cyan-400 font-bold font-mono text-sm">
                  <Download className="w-4 h-4 text-cyan-400" />
                  <span>Uncapped Cleaned LAS &amp; CSV Exports</span>
                </div>
                <p className="text-xs text-slate-400 font-mono leading-relaxed">
                  Export production-grade cleaned CWLS LAS files with zero row distortion, ready for direct ingestion into Petrel, Techlog, and Landmark.
                </p>
              </div>
            </div>

            {/* CTA action buttons */}
            <div className="pt-6 flex flex-col sm:flex-row items-center justify-center gap-3.5">
              <button
                type="button"
                onClick={() => setUpgradeModalOpen(true)}
                className="w-full sm:w-auto px-7 py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-mono font-black text-sm tracking-wide shadow-lg shadow-cyan-500/25 transition-all flex items-center justify-center gap-2"
              >
                <Sparkles className="w-4 h-4 text-slate-950" />
                <span>Upgrade to WellQC Pro (₦75,000 / $49)</span>
              </button>

              <Link
                href="/pricing"
                className="w-full sm:w-auto px-6 py-3 rounded-xl border border-slate-700 hover:border-cyan-500/50 bg-slate-900/80 hover:bg-slate-800 text-slate-200 font-mono font-bold text-xs transition-all flex items-center justify-center gap-2"
              >
                <span>Compare Plans &amp; Pricing</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
              </Link>
            </div>

            <p className="text-[11px] font-mono text-slate-500 pt-2">
              Instant activation via Paystack (Debit/Credit Card, Bank Transfer, USSD). Cancel anytime.
            </p>
          </div>
        </div>

        {/* Paystack Upgrade Modal */}
        <PaystackUpgradeModal
          isOpen={upgradeModalOpen}
          onClose={() => setUpgradeModalOpen(false)}
          defaultPlanId="PRO_MONTHLY"
          reason="Unlock Automated Repairs and Imputation in the Quality Engine"
        />
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="space-y-6 pb-20">
        {/* ─── THE HEADER ─────────────────────────────────────────────────── */}
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-wellqc-panel/80 border border-wellqc-border p-4 rounded-2xl backdrop-blur-md">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-xs font-mono font-bold text-cyan-400">
              <ShieldCheck className="w-4 h-4 text-cyan-400" />
              <span>WellQC+ / Quality Engine</span>
            </div>
            <h1 className="text-2xl font-black text-white tracking-tight">Quality Engine</h1>
          </div>

          <div className="text-right text-[11px] font-mono text-slate-400 max-w-xl leading-relaxed self-start md:self-auto">
            <span className="text-slate-300 font-bold">Targeted wireline problems:</span> Duplicate depths (the same depth appears twice) • Outside physical limits (a reading outside expected physical bounds) • Null clusters (a stretch of missing readings) • Extreme spikes (one reading far away from the readings next to it).
          </div>
        </header>

        {/* Global Error Banner if any */}
        {errorMessage && (
          <div className="bg-rose-500/10 border border-rose-500/30 text-rose-300 p-4 rounded-xl flex items-start gap-3 font-mono text-xs">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <span className="font-bold">Quality Engine Warning:</span>
              <p>{errorMessage}</p>
            </div>
          </div>
        )}

        {/* ─── SECTION 1: Choose the well ──────────────────────────────────── */}
        <section className="bg-wellqc-panel border border-wellqc-border rounded-2xl p-5 space-y-4">
          <div className="border-b border-wellqc-border/60 pb-3">
            <h2 className="text-base font-bold text-white font-mono tracking-tight flex items-center gap-2">
              <span>Section 1: Choose the well</span>
            </h2>
            <p className="text-xs text-wellqc-muted font-mono mt-0.5">
              Pick the well log data source and target well to inspect and clean.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Data Source Dropdown */}
            <div className="space-y-1.5">
              <label htmlFor="qa-data-source" className="block text-xs font-mono font-bold text-slate-300">
                Data source:
              </label>
              <select
                id="qa-data-source"
                value={sourceChoice}
                onChange={(e) => handleSourceChange(e.target.value as "ACTIVE_UPLOAD" | "DATABASE_WELL")}
                className="w-full bg-wellqc-dark border border-wellqc-border rounded-xl px-3.5 py-2.5 text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
              >
                <option value="ACTIVE_UPLOAD">Active upload (recently uploaded file)</option>
                <option value="DATABASE_WELL">Saved well assets (stored in system)</option>
              </select>
            </div>

            {/* Well Dropdown */}
            <div className="space-y-1.5">
              <label htmlFor="qa-well-select" className="block text-xs font-mono font-bold text-slate-300">
                Well:
              </label>
              {sourceChoice === "ACTIVE_UPLOAD" ? (
                <select
                  id="qa-well-select"
                  disabled
                  className="w-full bg-wellqc-dark/60 border border-wellqc-border rounded-xl px-3.5 py-2.5 text-xs font-mono text-slate-300 cursor-not-allowed"
                >
                  <option value="active">
                    {activeUploadAvailable ? wellName : "(No active upload found in workspace)"}
                  </option>
                </select>
              ) : (
                <select
                  id="qa-well-select"
                  value={selectedDbWellId}
                  onChange={(e) => handleSelectDbWell(e.target.value)}
                  disabled={isLoadingWells || dbWells.length === 0}
                  className="w-full bg-wellqc-dark border border-wellqc-border rounded-xl px-3.5 py-2.5 text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
                >
                  {isLoadingWells ? (
                    <option value="">Loading saved well assets...</option>
                  ) : dbWells.length === 0 ? (
                    <option value="">No saved well assets found</option>
                  ) : (
                    dbWells.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} — {w.operatorName || "Unassigned"} ({w.qualityScore}% {w.qualityGrade})
                      </option>
                    ))
                  )}
                </select>
              )}
            </div>
          </div>

          {/* Well Card & Current Quality Score */}
          <div className="p-4 rounded-xl bg-wellqc-dark border border-wellqc-border flex flex-col md:flex-row md:items-center justify-between gap-5">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-white font-mono">
                  {hasSelectedWell ? wellName : "No Well Asset Selected"}
                </span>
                {hasSelectedWell && (
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                    {sourceChoice === "ACTIVE_UPLOAD" ? "Active upload" : "Saved well asset"}
                  </span>
                )}
              </div>

              {hasSelectedWell ? (
                <div className="text-xs text-wellqc-muted font-mono flex flex-wrap gap-x-5 gap-y-1">
                  <span>
                    Depth range:{" "}
                    <strong className="text-slate-200">
                      {rawLas?.wellInfo?.startDepth ?? 0} - {rawLas?.wellInfo?.stopDepth ?? 0} {depthUnit}
                    </strong>
                  </span>
                  <span>
                    Curves: <strong className="text-slate-200">{rawLas?.curves?.length || 0}</strong>
                  </span>
                  <span>
                    Samples:{" "}
                    <strong className="text-slate-200">
                      {(rawLas?.totalPoints || rawLas?.data?.depth?.length || 0).toLocaleString()}
                    </strong>
                  </span>
                  <span>
                    Step: <strong className="text-slate-200">{rawLas?.wellInfo?.step ?? 0.5} {depthUnit}</strong>
                  </span>
                </div>
              ) : (
                <p className="text-xs text-slate-400 font-mono">
                  Select a well asset above or upload a LAS file to inspect anomalies and perform automated petrophysical cleaning.
                </p>
              )}
            </div>

            {/* Current Quality Score Badge (Only displayed when a well asset is selected) */}
            {hasSelectedWell && currentScore !== null && currentGrade !== null ? (
              <div className="flex items-center gap-3 shrink-0 self-start md:self-auto border-t md:border-t-0 md:border-l border-wellqc-border/60 pt-3 md:pt-0 md:pl-5">
                <div className="text-right">
                  <span className="text-[10px] font-mono text-slate-400 uppercase tracking-wider block">
                    Current quality score
                  </span>
                  <span className="text-xs text-slate-500 font-mono">Before cleaning</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-3xl font-black font-mono text-cyan-400">
                    {currentScore}
                    <span className="text-lg text-slate-500 font-normal">/100</span>
                  </span>
                  <span className={`px-2.5 py-1 rounded text-xs font-mono font-bold border ${getGradeBadgeStyle(currentGrade)}`}>
                    {currentGrade}
                  </span>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2 shrink-0 self-start md:self-auto border-t md:border-t-0 md:border-l border-wellqc-border/60 pt-3 md:pt-0 md:pl-5 text-slate-500 font-mono text-xs">
                <span>Select a well to view quality score</span>
              </div>
            )}
          </div>
        </section>

        {/* ─── SECTION 2: Review and approve fixes + Live 3D Borehole Companion (Resizable Split) ─── */}
        <div
          ref={splitContainerRef}
          style={
            hasSelectedWell && show3DCompanion && live3DState.curvesData.depth.length >= 2
              ? ({ "--qa-left-w": `${splitRatio}%` } as React.CSSProperties)
              : undefined
          }
          className={
            hasSelectedWell && show3DCompanion && live3DState.curvesData.depth.length >= 2
              ? `flex flex-col lg:flex-row lg:items-start gap-5 lg:gap-0 ${isResizingSplit ? "select-none cursor-col-resize" : ""}`
              : "space-y-5"
          }
        >
        <section
          className={`${
            hasSelectedWell && show3DCompanion && live3DState.curvesData.depth.length >= 2
              ? "w-full lg:w-[var(--qa-left-w)] lg:shrink-0"
              : "w-full"
          } bg-wellqc-panel border border-wellqc-border rounded-2xl p-3.5 sm:p-5 space-y-4 min-w-0`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-wellqc-border/60 pb-3">
            <div>
              <h2 className="text-base font-bold text-white font-mono tracking-tight flex items-center gap-2">
                <span>Section 2: Review and approve fixes</span>
              </h2>
              <p className="text-xs text-wellqc-muted font-mono mt-0.5">
                Nothing is fixed automatically. Review every detected problem, pick your preferred repair method, or reject it.
              </p>
            </div>
            {hasSelectedWell && (
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {show3DCompanion && live3DState.curvesData.depth.length >= 2 && (
                  <div
                    className="hidden lg:flex items-center bg-wellqc-dark border border-wellqc-border rounded-xl p-0.5 font-mono text-[10px]"
                    title="Quickly resize Fixes vs 3D Borehole split (or drag the center divider)"
                  >
                    {[
                      { label: "Wide Fixes", pct: 68 },
                      { label: "50/50", pct: 50 },
                      { label: "Wide 3D", pct: 38 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => updateSplitRatio(preset.pct)}
                        className={`px-2 py-1 rounded-lg font-bold transition-colors cursor-pointer ${
                          Math.abs(splitRatio - preset.pct) <= 3
                            ? "bg-cyan-500/20 text-cyan-300"
                            : "text-slate-400 hover:text-white"
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setShow3DCompanion((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-mono font-bold border transition-all shrink-0 cursor-pointer ${
                    show3DCompanion
                      ? "bg-cyan-500/15 border-cyan-500/40 text-cyan-300"
                      : "bg-wellqc-dark border-wellqc-border text-slate-400 hover:text-white"
                  }`}
                  title="Toggle side-by-side Live 3D Borehole View"
                >
                  <Box className="w-3.5 h-3.5" />
                  <span>{show3DCompanion ? "Hide 3D View" : "Show Live 3D View"}</span>
                </button>
              </div>
            )}
          </div>

          {/* Four Count Boxes */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-wellqc-dark border border-wellqc-border space-y-1">
              <span className="text-[11px] font-mono text-slate-400 uppercase">Total anomalies</span>
              <div className="text-2xl font-black font-mono text-white">{counts.total}</div>
            </div>
            <div className="p-3.5 rounded-xl bg-wellqc-dark border border-wellqc-border space-y-1">
              <span className="text-[11px] font-mono text-rose-400 uppercase">Critical</span>
              <div className="text-2xl font-black font-mono text-rose-400">{counts.criticalCount}</div>
            </div>
            <div className="p-3.5 rounded-xl bg-wellqc-dark border border-wellqc-border space-y-1">
              <span className="text-[11px] font-mono text-amber-400 uppercase">Warning</span>
              <div className="text-2xl font-black font-mono text-amber-400">{counts.warningCount}</div>
            </div>
            <div className="p-3.5 rounded-xl bg-wellqc-dark border border-emerald-500/40 space-y-1">
              <span className="text-[11px] font-mono text-emerald-400 uppercase">Approved</span>
              <div className="text-2xl font-black font-mono text-emerald-400">{approvedCount}</div>
            </div>
          </div>

          {/* Filter Buttons */}
          <div className="flex flex-nowrap sm:flex-wrap items-center gap-2 pt-1 overflow-x-auto no-scrollbar pb-1">
            <button
              type="button"
              onClick={() => setCategoryFilter("ALL")}
              className={`px-3 py-1.5 rounded-xl text-xs font-mono font-bold transition-all border whitespace-nowrap shrink-0 ${categoryFilter === "ALL"
                ? "bg-cyan-500 text-slate-950 border-cyan-400"
                : "bg-wellqc-dark text-slate-300 border-wellqc-border hover:border-slate-600"
                }`}
            >
              All ({counts.total})
            </button>
            <button
              type="button"
              onClick={() => setCategoryFilter("DUPLICATE_DEPTH")}
              className={`px-3 py-1.5 rounded-xl text-xs font-mono font-bold transition-all border whitespace-nowrap shrink-0 ${categoryFilter === "DUPLICATE_DEPTH"
                ? "bg-rose-500 text-white border-rose-400"
                : "bg-wellqc-dark text-slate-300 border-wellqc-border hover:border-slate-600"
                }`}
            >
              Duplicate depths ({counts.dup})
            </button>
            <button
              type="button"
              onClick={() => setCategoryFilter("IMPOSSIBLE_VALUE")}
              className={`px-3 py-1.5 rounded-xl text-xs font-mono font-bold transition-all border whitespace-nowrap shrink-0 ${categoryFilter === "IMPOSSIBLE_VALUE"
                ? "bg-amber-500 text-slate-950 border-amber-400"
                : "bg-wellqc-dark text-slate-300 border-wellqc-border hover:border-slate-600"
                }`}
            >
              Outside physical limits ({counts.imp})
            </button>
            <button
              type="button"
              onClick={() => setCategoryFilter("NULL_CLUSTER")}
              className={`px-3 py-1.5 rounded-xl text-xs font-mono font-bold transition-all border whitespace-nowrap shrink-0 ${categoryFilter === "NULL_CLUSTER"
                ? "bg-purple-500 text-white border-purple-400"
                : "bg-wellqc-dark text-slate-300 border-wellqc-border hover:border-slate-600"
                }`}
            >
              Null clusters ({counts.nul})
            </button>
            <button
              type="button"
              onClick={() => setCategoryFilter("EXTREME_SPIKE")}
              className={`px-3 py-1.5 rounded-xl text-xs font-mono font-bold transition-all border whitespace-nowrap shrink-0 ${categoryFilter === "EXTREME_SPIKE"
                ? "bg-cyan-500 text-slate-950 border-cyan-400"
                : "bg-wellqc-dark text-slate-300 border-wellqc-border hover:border-slate-600"
                }`}
            >
              Extreme spikes ({counts.spk})
            </button>
          </div>

          {/* Batch Action Bar (Fixing many at once) */}
          {selectedAnomalyIds.size > 0 && batchActiveType && (
            <div className="p-3.5 rounded-xl bg-cyan-950/40 border border-cyan-500/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <CheckSquare className="w-4 h-4 text-cyan-400" />
                  <span className="text-xs font-mono font-bold text-white">
                    Fixing {selectedAnomalyIds.size} selected {getProblemDisplayName(batchActiveType)}:
                  </span>
                </div>
                {batchActiveType === "IMPOSSIBLE_VALUE" && batchMethod === "DELETE_ROW" && (
                  <p className="text-[11px] font-mono text-rose-300 flex items-center gap-1.5 ml-6">
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span>Warning: Deleting rows also removes good readings on other curves at those depths.</span>
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={batchMethod}
                  onChange={(e) => setBatchMethodOverride(e.target.value)}
                  disabled={isRankingGaps}
                  className="bg-wellqc-dark border border-cyan-500/50 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none"
                >
                  <MethodOptions methods={CLEANING_METHODS[batchActiveType]} />
                </select>

                <button
                  type="button"
                  disabled={isRankingGaps}
                  onClick={handleApplyBatch}
                  className="px-3.5 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:bg-slate-700 disabled:text-slate-400 text-slate-950 font-mono font-bold text-xs transition-all shadow-sm flex items-center gap-1.5"
                >
                  {isRankingGaps ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Benchmarking AUTO (20–40s)...</span>
                    </>
                  ) : batchActiveType === "NULL_CLUSTER" && batchMethod === "AUTO" ? (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Benchmark &amp; Pick AUTO ({selectedAnomalyIds.size})</span>
                    </>
                  ) : (
                    <span>Apply to {selectedAnomalyIds.size} selected</span>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isRankingGaps}
                  onClick={() => {
                    setSelectedAnomalyIds(new Set());
                    setBatchMethodOverride(null);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-wellqc-dark hover:bg-slate-800 text-slate-300 font-mono text-xs border border-wellqc-border transition-all"
                >
                  Clear selection
                </button>
              </div>
            </div>
          )}

          {/* Problem Rows List */}
          {filteredAnomalies.length > 0 ? (
            <div className="space-y-2.5">
              {filteredAnomalies.map((a) => {
                const pType = normalizeProblemType(a.anomalyType)!;
                const isSelected = selectedAnomalyIds.has(a.id!);
                const isFadedOut = batchActiveType !== null && batchActiveType !== pType;
                const decision = decisions[a.id!];
                const isOpenPanel = openRowApproveId === a.id!;
                const unfillableReason = getUnfillableReason(a, rawLas?.wellInfo?.step || 0.5);
                const isUnfillable = Boolean(unfillableReason);
                const autoRec = gapRecommendations[a.id!];

                const isHighlightedFrom3D = Boolean(a.id && highlightedAnomalyId === a.id);

                return (
                  <div
                    key={a.id}
                    id={a.id ? `qa-anom-row-${a.id}` : undefined}
                    className={`rounded-xl border transition-all duration-300 ${isFadedOut
                      ? "opacity-30 pointer-events-none bg-wellqc-dark/30 border-wellqc-border/40"
                      : isHighlightedFrom3D
                        ? "bg-cyan-950/40 border-cyan-400 ring-2 ring-cyan-400/70 shadow-lg shadow-cyan-500/20"
                        : decision?.status === "APPROVED"
                          ? "bg-wellqc-dark/90 border-emerald-500/40"
                          : decision?.status === "REJECTED"
                            ? "bg-wellqc-dark/60 border-rose-500/40"
                            : isUnfillable
                              ? "bg-wellqc-dark/60 border-amber-500/30"
                              : "bg-wellqc-dark/80 border-wellqc-border hover:border-slate-600"
                      }`}
                  >
                    <div className="p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
                      {/* Left: Tick box & Labels & Description */}
                      <div className="flex items-start gap-3 flex-1">
                        <button
                          type="button"
                          disabled={isFadedOut || isUnfillable}
                          onClick={() => handleToggleTick(a.id!, pType)}
                          className={`pt-0.5 ${isUnfillable ? "text-slate-600 cursor-not-allowed" : "text-slate-400 hover:text-white"} transition-colors`}
                          title={isUnfillable ? (unfillableReason || "Cannot fill") : undefined}
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-cyan-400" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-500" />
                          )}
                        </button>

                        <div className="space-y-1 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {/* Critical (Red) or Warning (Yellow) label */}
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase border ${a.severity === "CRITICAL"
                                ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
                                : "bg-amber-500/20 text-amber-300 border-amber-500/40"
                                }`}
                            >
                              {a.severity === "CRITICAL" ? "Critical" : "Warning"}
                            </span>

                            {/* Problem name and curve */}
                            <span className="text-xs font-mono font-bold text-white">
                              {getProblemDisplayName(pType)} — {a.curveMnemonic || "WELL"}
                            </span>

                            {/* Unfillable badge if cannot fill (Item 5) */}
                            {isUnfillable && (
                              <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                Cannot fill
                              </span>
                            )}

                            {/* AUTO recommended badge if ranked (Item 4) */}
                            {autoRec && (
                              <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase bg-cyan-500/20 text-cyan-300 border border-cyan-500/40">
                                AUTO: {autoRec.bestMethod}
                              </span>
                            )}

                            {/* Highlighted from 3D indicator */}
                            {isHighlightedFrom3D && (
                              <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase bg-cyan-500/25 text-cyan-200 border border-cyan-400/60 animate-pulse">
                                Selected from 3D
                              </span>
                            )}

                            {/* Depth — click to snap Live 3D Borehole Horizon straight to this anomaly */}
                            <button
                              type="button"
                              onClick={() => {
                                setFocused3DDepth(a.depthStart);
                                if (!show3DCompanion) setShow3DCompanion(true);
                              }}
                              className="text-[11px] font-mono text-slate-300 hover:text-cyan-300 ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-900/70 border border-slate-800 hover:border-cyan-500/40 transition-colors"
                              title="Inspect this exact depth on the Live 3D Borehole"
                            >
                              <Box className="w-3 h-3 text-cyan-400 shrink-0" />
                              <span>
                                Depth: {a.depthStart} - {a.depthEnd} {depthUnit}
                              </span>
                            </button>
                          </div>

                          {/* Plain sentence saying what is wrong */}
                          <p className="text-xs font-mono text-slate-300">
                            {getPlainExplanation(pType, a.curveMnemonic)}
                          </p>

                          {/* If unfillable, show plain reason (Item 5) */}
                          {isUnfillable && (
                            <p className="text-[11px] font-mono text-amber-300/90 flex items-center gap-1.5 pt-0.5">
                              <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                              <span>{unfillableReason}</span>
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Right: Actions or Decision Badge */}
                      <div className="flex items-center gap-2 shrink-0 self-end md:self-center pl-7 md:pl-0">
                        {decision ? (
                          <div className="flex items-center gap-2">
                            {decision.status === "APPROVED" ? (
                              <span className="px-2.5 py-1 rounded-lg text-xs font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-1.5">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                                <span>Approved ({decision.method})</span>
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 rounded-lg text-xs font-mono font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40 flex items-center gap-1.5">
                                <X className="w-3.5 h-3.5 text-rose-400" />
                                <span>Rejected (Leave unchanged)</span>
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleUndoDecision(a.id!)}
                              className="px-2.5 py-1 rounded-lg text-xs font-mono text-slate-400 hover:text-white border border-wellqc-border hover:bg-slate-800 transition-all flex items-center gap-1"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Undo</span>
                            </button>
                          </div>
                        ) : isUnfillable ? (
                          <div className="flex items-center gap-2">
                            <span className="px-3 py-1.5 rounded-lg bg-slate-800/80 text-slate-500 border border-slate-700/60 text-xs font-mono italic">
                              Cannot fill
                            </span>
                            <button
                              type="button"
                              onClick={() => handleRejectRow(a.id!)}
                              className="px-3 py-1.5 rounded-lg bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 border border-rose-500/30 text-xs font-mono font-bold transition-all"
                            >
                              Reject
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleOpenRowApprove(a.id!, pType)}
                              className={`px-3 py-1.5 rounded-lg border text-xs font-mono font-bold transition-all flex items-center gap-1.5 ${
                                isOpenPanel
                                  ? "bg-emerald-500/30 text-emerald-200 border-emerald-500/60 shadow-sm"
                                  : "bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 border-emerald-500/40"
                              }`}
                              title={isOpenPanel ? "Collapse suggested fix panel" : "View suggested repair method"}
                            >
                              <span>Suggested fix</span>
                              <ChevronDown
                                className={`w-3.5 h-3.5 text-emerald-300 transition-transform duration-200 ${
                                  isOpenPanel ? "rotate-180" : ""
                                }`}
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRejectRow(a.id!)}
                              className="px-3 py-1.5 rounded-lg bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 border border-rose-500/30 text-xs font-mono font-bold transition-all"
                            >
                              Reject
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Inline Panel: Cleaning Methods for this problem */}
                    {isOpenPanel && (
                      <div className="border-t border-wellqc-border/80 p-4 bg-slate-900/90 rounded-b-xl space-y-3 animate-in fade-in">
                        <div className="text-xs font-mono font-bold text-slate-300">
                          Select cleaning method for {getProblemDisplayName(pType)}:
                        </div>

                        {/* AUTO recommendation result summary if available (Item 4) */}
                        {pType === "NULL_CLUSTER" && autoRec && (
                          <div className="p-3 rounded-lg bg-cyan-950/40 border border-cyan-500/40 text-xs font-mono space-y-1">
                            <div className="flex items-center gap-2 text-cyan-300 font-bold">
                              <Sparkles className="w-4 h-4 text-cyan-400" />
                              <span>AUTO Benchmark Winner: {autoRec.bestMethod}</span>
                            </div>
                            <p className="text-[11px] text-slate-300 leading-relaxed">
                              {autoRec.reason} (Gap size: {autoRec.bucket} samples)
                            </p>
                            {autoRec.ranking && autoRec.ranking.length > 0 && (
                              <div className="text-[10px] text-slate-400 flex flex-wrap gap-2 pt-1 border-t border-cyan-500/20">
                                <span>Ranking:</span>
                                {autoRec.ranking.map((r) => (
                                  <span key={r.method} className={r.method === autoRec.bestMethod ? "text-cyan-300 font-bold" : "text-slate-400"}>
                                    {r.method} ({r.nrmse.toFixed(3)})
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        <div className="space-y-2">
                          {CLEANING_METHODS[pType].map((m, mi) => {
                            const isChosen = (selectedMethodPerRow[a.id!] || CLEANING_METHODS[pType][0].id) === m.id;
                            const isRecommended = (pType === "NULL_CLUSTER" && autoRec?.bestMethod === m.id);
                            return (
                              <div key={m.id} className="space-y-1.5">
                                {m.group && m.group !== CLEANING_METHODS[pType][mi - 1]?.group && (
                                  <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500 pt-1">
                                    {METHOD_GROUP_LABELS[m.group]}
                                  </p>
                                )}
                                <label
                                  className={`flex items-start gap-3 p-2.5 rounded-lg border cursor-pointer transition-all ${isChosen
                                    ? "bg-cyan-500/10 border-cyan-500/50 text-white"
                                    : "bg-wellqc-dark/50 border-wellqc-border text-slate-300 hover:border-slate-600"
                                    }`}
                                >
                                  <input
                                    type="radio"
                                    name={`method-${a.id}`}
                                    value={m.id}
                                    checked={isChosen}
                                    onChange={() =>
                                      setSelectedMethodPerRow((prev) => ({
                                        ...prev,
                                        [a.id!]: m.id,
                                      }))
                                    }
                                    className="mt-0.5 text-cyan-500 focus:ring-0"
                                  />
                                  <div className="space-y-0.5 flex-1">
                                    <div className="flex items-center gap-2">
                                      <span className="text-xs font-mono font-bold">{m.name}</span>
                                      {isRecommended && (
                                        <span className="px-1.5 py-0.2 rounded text-[9px] font-mono font-bold uppercase bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                                          Recommended by AUTO
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-[11px] font-mono text-slate-400 leading-relaxed">
                                      {m.description}
                                    </p>
                                  </div>
                                </label>

                                {/* Delete row warning (Item 7) */}
                                {m.id === "DELETE_ROW" && isChosen && (
                                  <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-mono flex items-start gap-2 ml-4">
                                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                                    <span>Warning: Deleting this row also removes good readings on other curves at depth {a.depthStart} {depthUnit}.</span>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setOpenRowApproveId(null)}
                            className="px-3 py-1.5 rounded-lg text-xs font-mono text-slate-400 hover:text-white border border-wellqc-border"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={isRankingGaps}
                            onClick={() => handleConfirmRowApprove(a.id!, pType)}
                            className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-700 text-slate-950 font-mono font-bold text-xs shadow-sm transition-all flex items-center gap-1.5"
                          >
                            {isRankingGaps && selectedMethodPerRow[a.id!] === "AUTO" ? (
                              <>
                                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                <span>Benchmarking AUTO...</span>
                              </>
                            ) : (
                              <span>Confirm &amp; apply</span>
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p-8 text-center text-xs font-mono text-slate-400 bg-wellqc-dark/50 rounded-xl border border-dashed border-wellqc-border">
              No problems found matching filter ({categoryFilter}).
            </div>
          )}

          {/* Run Bar at the bottom of Section 2 */}
          <div className="p-4 rounded-xl bg-wellqc-dark border border-wellqc-border flex flex-col md:flex-row md:items-center justify-between gap-4 pt-4">
            <div className="space-y-0.5">
              <div className="text-xs font-mono text-slate-200">
                <span className="text-emerald-400 font-bold">{approvedCount} approved</span>,{" "}
                <span className="text-rose-400 font-bold">{rejectedCount} rejected</span>,{" "}
                <span className="text-amber-400 font-bold">{waitingCount} still waiting</span>
              </div>
              <p className="text-[11px] font-mono text-slate-400">
                The original file is never changed. Approved fixes generate a new certified dataset.
              </p>
            </div>

            <div className="flex items-center gap-3 self-end md:self-auto">
              <button
                type="button"
                onClick={() => setDecisions({})}
                className="px-3.5 py-2.5 rounded-xl text-xs font-mono text-slate-400 hover:text-white border border-wellqc-border hover:bg-slate-800 transition-all flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>

              <button
                type="button"
                disabled={approvedCount === 0 || isExecutingRepair}
                onClick={handleExecuteCleaning}
                className={`px-5 py-2.5 rounded-xl text-xs font-mono font-bold transition-all shadow-md flex items-center gap-2 ${approvedCount === 0 || isExecutingRepair
                  ? "bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed"
                  : "bg-cyan-500 hover:bg-cyan-400 text-slate-950 shadow-cyan-500/20"
                  }`}
              >
                {isExecutingRepair ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin text-slate-950" />
                    <span>Running cleaning...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Run cleaning on {approvedCount} approved</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </section>

        {/* Draggable Split-Pane Divider (Desktop lg+) */}
        {hasSelectedWell && show3DCompanion && live3DState.curvesData.depth.length >= 2 && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Fixes and 3D Borehole panels"
            onPointerDown={handleSplitPointerDown}
            onDoubleClick={() => updateSplitRatio(56)}
            title="Drag to resize panels • Double-click to reset (56% / 44%)"
            className="hidden lg:flex w-4 shrink-0 self-stretch items-start justify-center cursor-col-resize group select-none"
          >
            <div className="sticky top-1/2 -translate-y-1/2 flex flex-col items-center justify-center py-3 px-0.5 rounded-full transition-all">
              <div
                className={`w-1.5 h-16 rounded-full flex items-center justify-center transition-all ${
                  isResizingSplit
                    ? "bg-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.85)] w-2"
                    : "bg-slate-700/80 group-hover:bg-cyan-400/90 group-hover:shadow-[0_0_10px_rgba(34,211,238,0.6)]"
                }`}
              >
                <GripVertical className="w-3 h-3 text-slate-950 opacity-0 group-hover:opacity-100 transition-opacity" />
              </div>
            </div>
          </div>
        )}

        {/* Live 3D Borehole Companion Panel — smoothly glides with scroll & clicked anomalies */}
        {hasSelectedWell && show3DCompanion && live3DState.curvesData.depth.length >= 2 && (
          <aside className="w-full lg:flex-1 lg:min-w-0 lg:sticky lg:top-16 lg:max-h-[calc(100vh-5rem)] lg:overflow-y-auto custom-scrollbar space-y-3 rounded-2xl">
            <div className="bg-wellqc-panel border border-wellqc-border rounded-2xl p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      live3DState.showingCleaned ? "bg-emerald-400 animate-pulse" : "bg-cyan-400"
                    }`}
                  />
                  <span className="text-xs font-mono font-bold text-white">
                    Live 3D Cleaning Preview
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase border ${
                      live3DState.showingCleaned
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                        : "bg-cyan-500/15 text-cyan-300 border-cyan-500/40"
                    }`}
                  >
                    {live3DState.showingCleaned ? "Cleaned Live ✓" : "Raw Log"}
                  </span>
                </div>

                {/* Before / After 3D Switch */}
                {live3DState.hasCleaned && (
                  <div className="flex items-center bg-wellqc-dark border border-wellqc-border rounded-lg p-0.5 font-mono text-[10px]">
                    <button
                      type="button"
                      onClick={() => setView3DMode("RAW")}
                      className={`px-2 py-1 rounded-md font-bold transition-colors ${
                        !live3DState.showingCleaned
                          ? "bg-amber-500/20 text-amber-300"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      Before (Raw)
                    </button>
                    <button
                      type="button"
                      onClick={() => setView3DMode("CLEANED")}
                      className={`px-2 py-1 rounded-md font-bold transition-colors ${
                        live3DState.showingCleaned
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      After (Cleaned)
                    </button>
                  </div>
                )}
              </div>

              <p className="text-[10px] font-mono text-wellqc-muted">
                {live3DState.showingCleaned
                  ? `Showing repaired curves with ${live3DState.anomalies.length} remaining anomaly halo(s). Click any anomaly depth on the left to inspect.`
                  : "Click any anomaly depth on the left to snap the 3D horizon. Running cleaning updates this 3D borehole automatically."}
              </p>
            </div>

            <Borehole3DViewer
              compact={true}
              wellName={wellName}
              depthUnit={depthUnit}
              startDepth={live3DState.startDepth}
              stopDepth={live3DState.stopDepth}
              curvesData={live3DState.curvesData}
              anomalies={live3DState.anomalies}
              selectedDepth={focused3DDepth}
              onDepthSelect={(d: number) => setFocused3DDepth(d)}
              onAnomalyClick={(clickedAnom) => {
                // Match clicked 3D anomaly back to the Section 2 Review & Approve Fixes list
                const match =
                  targetAnomalies.find((t) => clickedAnom.id && t.id === clickedAnom.id) ||
                  targetAnomalies.find(
                    (t) =>
                      t.curveMnemonic === clickedAnom.curveMnemonic &&
                      Math.abs(t.depthStart - clickedAnom.depthStart) <= 2
                  ) ||
                  targetAnomalies.find(
                    (t) => Math.abs(t.depthStart - clickedAnom.depthStart) <= 2
                  );

                if (match?.id) {
                  setCategoryFilter("ALL");
                  setHighlightedAnomalyId(match.id);
                  requestAnimationFrame(() => {
                    setTimeout(() => {
                      document
                        .getElementById(`qa-anom-row-${match.id}`)
                        ?.scrollIntoView({ behavior: "smooth", block: "center" });
                    }, 40);
                  });
                }
              }}
            />
          </aside>
        )}
        </div>

        {/* ─── SECTION 3: Before and after ─────────────────────────────────── */}
        <section className="bg-wellqc-panel border border-wellqc-border rounded-2xl p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-wellqc-border/60 pb-3">
            <div>
              <h2 className="text-base font-bold text-white font-mono tracking-tight flex items-center gap-2">
                <span>Section 3: Before and after</span>
                {repairResult && (
                  <span
                    className={`px-2.5 py-0.5 rounded text-[10px] font-mono font-bold uppercase border ${repairResult.isVerifiedClean
                      ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                      : "bg-amber-500/20 text-amber-300 border-amber-500/40"
                      }`}
                  >
                    {repairResult.isVerifiedClean ? "Verified Clean" : "Not yet clean"}
                  </span>
                )}
              </h2>
              <p className="text-xs text-wellqc-muted font-mono mt-0.5">
                Proof that data quality is improved with verified score deltas and interactive multi-track log overlays.
              </p>
            </div>
          </div>

          {!repairResult ? (
            <div className="p-8 text-center text-xs font-mono text-slate-400 bg-wellqc-dark/50 rounded-xl border border-dashed border-wellqc-border space-y-1.5">
              <p className="text-slate-300 font-bold">No cleaning run yet.</p>
              <p className="text-slate-400">
                Review and approve fixes in Section 2, then click &quot;Run cleaning on N approved&quot; to view before-and-after verification.
              </p>
            </div>
          ) : (
            <div className="space-y-6 animate-in fade-in duration-300">
              {/* Score Gauge & Count Cards */}
              <div className="grid grid-cols-1 lg:grid-cols-6 gap-3.5">
                {/* Score Gauge */}
                <div className="p-4 rounded-xl bg-wellqc-dark border border-wellqc-border space-y-2 lg:col-span-2">
                  <span className="text-[11px] font-mono text-slate-400 uppercase tracking-wide">Score gauge</span>
                  <div className="flex items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <span className="text-2xl font-black font-mono text-slate-300">
                        {repairResult.originalScore}%
                      </span>
                      <span
                        className={`block text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${getGradeBadgeStyle(
                          repairResult.originalGrade
                        )}`}
                      >
                        Raw ({repairResult.originalGrade})
                      </span>
                    </div>

                    <div className="flex flex-col items-center">
                      <TrendingUp className="w-5 h-5 text-emerald-400" />
                      <span className="text-xs font-mono font-bold text-emerald-400">
                        +{repairResult.scoreDelta}%
                      </span>
                    </div>

                    <div className="space-y-0.5 text-right">
                      <span className="text-2xl font-black font-mono text-emerald-400">
                        {repairResult.cleanedScore}%
                      </span>
                      <span
                        className={`block text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${getGradeBadgeStyle(
                          repairResult.cleanedGrade
                        )}`}
                      >
                        Cleaned ({repairResult.cleanedGrade})
                      </span>
                    </div>
                  </div>

                  {/* Two-tone thin bar: amber for old score, green for improvement */}
                  <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden flex">
                    <div
                      style={{ width: `${repairResult.originalScore}%` }}
                      className="bg-amber-500 h-full"
                    />
                    <div
                      style={{ width: `${Math.max(0, repairResult.scoreDelta)}%` }}
                      className="bg-emerald-500 h-full animate-pulse"
                    />
                  </div>
                </div>

                {/* Count Cards - Item 7 & 12 */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 lg:col-span-4">
                  <div className="p-3.5 rounded-xl bg-wellqc-dark border border-wellqc-border space-y-1">
                    <span className="text-[11px] font-mono text-slate-400 uppercase">Duplicate depths</span>
                    <div className="text-2xl font-black font-mono text-rose-400">
                      {repairResult.verificationReport?.duplicateDepthsPrunedCount ?? 0}
                    </div>
                    <span className="text-[10px] font-mono text-slate-500">Rows removed</span>
                  </div>

                  <div className="p-3.5 rounded-xl bg-wellqc-dark border border-wellqc-border space-y-1">
                    <span className="text-[11px] font-mono text-slate-400 uppercase">Outside physical limits</span>
                    <div className="text-2xl font-black font-mono text-amber-400">
                      {(repairResult.verificationReport?.outliersRemovedCount ?? 0) +
                        (repairResult.verificationReport?.outliersClippedCount ?? 0) +
                        (repairResult.verificationReport?.outlierRowsDeletedCount ?? 0)}
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 space-y-0.5">
                      {(repairResult.verificationReport?.outliersClippedCount ?? 0) > 0 && (
                        <div>{repairResult.verificationReport?.outliersClippedCount} clipped</div>
                      )}
                      {(repairResult.verificationReport?.outlierRowsDeletedCount ?? 0) > 0 && (
                        <div className="text-rose-300">
                          {repairResult.verificationReport?.outlierRowsDeletedCount} rows deleted (
                          {repairResult.verificationReport?.goodReadingsLostInDeletedRows ?? 0} good readings lost)
                        </div>
                      )}
                      <div>{repairResult.verificationReport?.outliersRemovedCount ?? 0} set to null</div>
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-wellqc-dark border border-wellqc-border space-y-1">
                    <span className="text-[11px] font-mono text-slate-400 uppercase">Null clusters</span>
                    <div className="text-2xl font-black font-mono text-purple-400">
                      {repairResult.verificationReport?.nullsImputedCount ?? 0}
                    </div>
                    <span className="text-[10px] font-mono text-slate-500 block">Values filled</span>
                    {repairResult.verificationReport?.imputedByCurve &&
                      Object.keys(repairResult.verificationReport.imputedByCurve).length > 0 && (
                        <div className="text-[9px] font-mono text-purple-300/80 truncate">
                          {Object.entries(repairResult.verificationReport.imputedByCurve)
                            .map(([c, n]) => `${c}: ${n}`)
                            .join(", ")}
                        </div>
                      )}
                  </div>

                  <div className="p-3.5 rounded-xl bg-wellqc-dark border border-wellqc-border space-y-1">
                    <span className="text-[11px] font-mono text-slate-400 uppercase">Spikes despiked</span>
                    <div className="text-2xl font-black font-mono text-cyan-400">
                      {repairResult.verificationReport?.spikesDespikedCount ?? 0}
                    </div>
                    <span className="text-[10px] font-mono text-slate-500">Replaced by neighbour average</span>
                  </div>
                </div>
              </div>

              {/* Petrophysical Cleaner Execution Notes (Item 12) */}
              {repairResult.verificationReport?.notes && repairResult.verificationReport.notes.length > 0 && (
                <div className="p-4 rounded-xl bg-cyan-950/30 border border-cyan-500/40 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-cyan-400" />
                    <span className="text-xs font-mono font-bold text-cyan-200">
                      Petrophysical Cleaner Execution Notes ({repairResult.verificationReport.notes.length}):
                    </span>
                  </div>
                  <ul className="space-y-1.5 pl-5 list-disc text-xs font-mono text-cyan-100/90 leading-relaxed">
                    {repairResult.verificationReport.notes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Cleaned Log Viewer Component */}
              <div className="rounded-xl border border-wellqc-border overflow-hidden bg-slate-950">
                <CleanedLogViewer
                  wellName={wellName}
                  field={field}
                  operator={operator}
                  depthUnit={depthUnit}
                  rawLas={rawLas}
                  cleanedLas={repairResult.cleanedLas}
                />
              </div>
            </div>
          )}
        </section>

        {/* ─── SECTION 4: Certified clean export ────────────────────────────── */}
        {repairResult && (
          <section className="bg-wellqc-panel border border-wellqc-border rounded-2xl p-5 space-y-5 animate-in fade-in duration-300">
            <div className="border-b border-wellqc-border/60 pb-3">
              <h2 className="text-base font-bold text-white font-mono tracking-tight flex items-center gap-2">
                <Download className="w-4 h-4 text-emerald-400" />
                <span>Section 4: Certified clean export</span>
              </h2>
              <p className="text-xs text-wellqc-muted font-mono mt-0.5">
                Download verified cleaned logs, export the comprehensive transformation change report, and inspect the audit certificate.
              </p>
            </div>

            {/* Buttons Row */}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                id="upload-cleaned-log-to-db-btn"
                onClick={handleUploadCleanedLogToDatabase}
                disabled={isUploadingToDb}
                className={`px-4 py-2.5 rounded-xl font-mono font-bold text-xs transition-all shadow-md flex items-center gap-2 cursor-pointer ${
                  uploadSuccessWell
                    ? "bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400/50"
                    : "bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 shadow-emerald-950/40"
                }`}
                title="Save calibrated, repaired curves directly into your persistent Well Assets"
              >
                {isUploadingToDb ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin text-white" />
                    <span>Saving...</span>
                  </>
                ) : uploadSuccessWell ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-white" />
                    <span>Saved (Re-save)</span>
                  </>
                ) : (
                  <>
                    <Database className="w-4 h-4 text-slate-950" />
                    <span>Save Cleaned Log</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleExportLAS}
                className="px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono font-bold text-xs transition-all shadow-md flex items-center gap-2"
              >
                <FileCode className="w-4 h-4" />
                <span>Cleaned LAS 2.0</span>
              </button>

              <button
                type="button"
                onClick={handleExportCSV}
                className="px-4 py-2.5 rounded-xl bg-wellqc-dark hover:bg-slate-800 text-white font-mono font-bold text-xs border border-wellqc-border transition-all flex items-center gap-2"
              >
                <FileText className="w-4 h-4 text-emerald-400" />
                <span>Cleaned CSV</span>
              </button>

              <button
                type="button"
                onClick={handleExportReport}
                className={`px-4 py-2.5 rounded-xl font-mono font-bold text-xs transition-all shadow-md flex items-center gap-2 ${reportExported
                  ? "bg-emerald-600 text-white"
                  : "bg-emerald-500 hover:bg-emerald-400 text-slate-950"
                  }`}
              >
                {reportExported ? (
                  <>
                    <Check className="w-4 h-4" />
                    <span>Report exported</span>
                  </>
                ) : (
                  <>
                    <FileDown className="w-4 h-4" />
                    <span>Export report</span>
                  </>
                )}
              </button>

              <Link
                href="/reports"
                className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-mono font-bold text-xs transition-all shadow-md flex items-center gap-2"
                title="View full audit certificate and export from Audit Reports"
              >
                <FileText className="w-4 h-4 text-purple-200" />
                <span>View in Audit Reports →</span>
              </Link>
            </div>

            {/* Uploaded to Database Banner */}
            {uploadSuccessWell && (
              <div className="p-4 rounded-xl bg-gradient-to-r from-emerald-950/80 via-slate-900 to-slate-900 border border-emerald-500/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 font-mono text-xs shadow-lg animate-in fade-in duration-300">
                <div className="flex items-start sm:items-center space-x-3">
                  <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  </div>
                  <div>
                    <div className="font-bold text-white flex items-center gap-2">
                      <span>Cleaned Log Saved Successfully!</span>
                      <span className="px-2 py-0.5 rounded text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold uppercase">
                        ACTIVE ASSET
                      </span>
                    </div>
                    <p className="text-slate-300 text-[11px] mt-0.5">
                      Saved as <strong className="text-emerald-300">{uploadSuccessWell.name}</strong> in your central Well Assets.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Link
                    href={`/wells/${uploadSuccessWell.id}`}
                    className="px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 transition-all shadow-md"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Inspect Well Dossier</span>
                  </Link>
                  <Link
                    href="/wells"
                    className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs flex items-center gap-1.5 transition-all"
                  >
                    <Database className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Well Assets</span>
                    <ArrowRight className="w-3 h-3" />
                  </Link>
                </div>
              </div>
            )}

            {uploadDbError && (
              <div className="p-3.5 rounded-xl bg-rose-950/60 border border-rose-500/50 text-rose-300 text-xs font-mono flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{uploadDbError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setUploadDbError(null)}
                  className="text-rose-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* The Report Table */}
            <div className="space-y-2">
              <span className="text-xs font-mono font-bold text-slate-300 block">
                Transformation Change Report Details:
              </span>

              <div className="rounded-xl border border-wellqc-border overflow-x-auto bg-wellqc-dark/70">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-wellqc-dark text-slate-400 border-b border-wellqc-border">
                    <tr>
                      <th className="py-2.5 px-3 font-bold">#</th>
                      <th className="py-2.5 px-3 font-bold">Problem</th>
                      <th className="py-2.5 px-3 font-bold">Curve</th>
                      <th className="py-2.5 px-3 font-bold">Depth</th>
                      <th className="py-2.5 px-3 font-bold">Decision</th>
                      <th className="py-2.5 px-3 font-bold">Method used</th>
                      <th className="py-2.5 px-3 font-bold">Samples changed</th>
                      <th className="py-2.5 px-3 font-bold">Value before and after</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-wellqc-border/60 text-slate-300">
                    {targetAnomalies.map((a, idx) => {
                      const pType = normalizeProblemType(a.anomalyType)!;
                      const dec = decisions[a.id!];
                      const isApproved = dec?.status === "APPROVED";
                      const isRejected = dec?.status === "REJECTED";

                      const { samplesChanged, valBefore, valAfter } = getAnomalyChangeDetails(
                        a,
                        dec,
                        depthUnit,
                        rawLas,
                        repairResult?.changeReport
                      );

                      return (
                        <tr key={a.id} className="hover:bg-slate-800/40 transition-colors">
                          <td className="py-2.5 px-3 text-slate-400">{idx + 1}</td>
                          <td className="py-2.5 px-3 font-bold text-white">
                            {getProblemDisplayName(pType)}
                          </td>
                          <td className="py-2.5 px-3 text-cyan-300 font-bold">{a.curveMnemonic || "WELL"}</td>
                          <td className="py-2.5 px-3 text-slate-400">
                            {a.depthStart} - {a.depthEnd} {depthUnit}
                          </td>
                          <td className="py-2.5 px-3">
                            {isApproved ? (
                              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                                Approved
                              </span>
                            ) : isRejected ? (
                              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">
                                Rejected
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-700 text-slate-400 border border-slate-600">
                                Not reviewed
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-300">
                            {isApproved ? dec?.method : "—"}
                          </td>
                          <td className="py-2.5 px-3 text-center text-slate-200">{samplesChanged}</td>
                          <td className="py-2.5 px-3 text-slate-300">
                            <div className="space-y-0.5">
                              <span className="text-slate-400 block text-[11px]">{valBefore}</span>
                              <span className={isApproved ? "text-emerald-300 font-bold block" : "text-slate-400 block"}>
                                &rarr; {valAfter}
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Totals Summary Box */}
            {repairResult.changeReport && (
              <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-2.5 text-xs font-mono">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-2">
                  <span className="font-bold text-slate-200">Execution Change Summary</span>
                  <span className="text-slate-300">
                    Rows: {repairResult.changeReport.rowsBefore.toLocaleString()} before &rarr; {repairResult.changeReport.rowsAfter.toLocaleString()} after
                    {repairResult.changeReport.rowsRemoved > 0 && (
                      <span className="text-rose-400 ml-1.5 font-bold">({repairResult.changeReport.rowsRemoved} removed)</span>
                    )}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-slate-300">
                  <span className="text-slate-400">Values changed in total:</span>
                  <span className="font-bold text-cyan-300">{repairResult.changeReport.totalValuesChanged.toLocaleString()}</span>
                  {Object.keys(repairResult.changeReport.valuesChangedByCurve || {}).length > 0 && (
                    <span className="text-slate-400">
                      (
                      {Object.entries(repairResult.changeReport.valuesChangedByCurve)
                        .map(([curve, count]) => `${curve} ${count}`)
                        .join(", ")}
                      )
                    </span>
                  )}
                </div>

                {/* Amber notice: changes or row deletions not tied to an approved fix */}
                {(repairResult.changeReport.otherRowsRemoved > 0 ||
                  (repairResult.changeReport.otherChanges && repairResult.changeReport.otherChanges.length > 0)) && (
                  <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 space-y-1">
                    <div className="font-bold text-[11px]">
                      Notice: Additional adjustments not tied to an approved fix:
                    </div>
                    {repairResult.changeReport.otherRowsRemoved > 0 && (
                      <div className="text-[11px]">
                        &bull; Rows removed outside approved fixes: {repairResult.changeReport.otherRowsRemoved}
                      </div>
                    )}
                    {repairResult.changeReport.otherChanges?.map((oc, i) => (
                      <div key={i} className="text-[11px]">
                        &bull; Curve {oc.curve}: {oc.samplesChanged} values changed across {oc.depthFrom} &ndash; {oc.depthTo} {depthUnit}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* The Audit Certificate Box */}
            <div className="p-4 rounded-xl bg-purple-950/20 border border-purple-500/30 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-purple-500/20 pb-2.5">
                <div className="flex items-center gap-2">
                  <BadgeCheck className="w-5 h-5 text-purple-400" />
                  <span className="text-xs font-mono font-bold text-purple-200">
                    Audit Certificate: {repairResult.auditCertificateId}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleCopyCertId}
                  className="px-2.5 py-1 rounded-lg text-[10px] font-mono bg-purple-500/20 text-purple-300 hover:bg-purple-500/30 border border-purple-500/40 transition-all flex items-center gap-1.5 self-start sm:self-auto"
                >
                  {copiedCertId ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span>Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy Certificate ID</span>
                    </>
                  )}
                </button>
              </div>

              <p className="text-xs font-mono text-purple-200/95 leading-relaxed">
                Run saved to system activity log with who ran it ({repairResult.auditLogEntry?.userName},{" "}
                {repairResult.auditLogEntry?.userRole}), fixes approved ({approvedCount}) and rejected (
                {rejectedCount}), and score before ({repairResult.originalScore}% {repairResult.originalGrade}) and
                after ({repairResult.cleanedScore}% {repairResult.cleanedGrade}).
              </p>
            </div>
          </section>
        )}
      </div>
    </AppShell>
  );
}
