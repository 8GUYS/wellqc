"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { useCurrentUser } from "@/components/layout/user-context";
import { ParsedLAS } from "@/lib/las/parser";
import { QualityAnalysisResult } from "@/lib/las/quality-engine";
import { AIAnalysisOutput } from "@/lib/las/ai-analyzer";
import { LASApiError } from "@/lib/las/api";
import { reconstructRawLASText } from "@/lib/las/exporter";
import { downsampleParsedLASForStorage } from "@/lib/las/storage-utils";
import { saveFullLasText, loadFullLasText, clearFullLasText } from "@/lib/las/full-text-store";
import {
  ALLOWED_LAS_EXTENSIONS,
  MAX_LAS_FILE_BYTES,
  MAX_LAS_FILE_MB,
  buildDisambiguatedNames,
  generateClientFileId,
} from "@/lib/las/upload-limits";
import { UploadHeader } from "@/components/upload/upload-header";
import { UploadDropzone } from "@/components/upload/upload-dropzone";
import { BatchQueueList } from "@/components/upload/batch-queue-list";
import { RestoredSessionBanner } from "@/components/upload/restored-session-banner";
import { WellTable } from "@/components/wells/well-table";
import { MergeConflictModal, WellMergeConflict } from "@/components/upload/merge-conflict-modal";
import { OnboardingWelcomeBanner } from "@/components/dashboard/dashboard-tour";
import { QueuedLASFile, UploadWorkspaceState, SavedWellSummary } from "@/types/upload";
import { PaystackUpgradeModal } from "@/components/payments/paystack-upgrade-modal";
import { useUploadProgress } from "@/lib/hooks/useUploadProgress";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Eye,
  Layers,
  Lock,
  RefreshCw,
} from "lucide-react";

interface CommitWellResponse {
  message: string;
  well: SavedWellSummary;
  parsed?: ParsedLAS;
  qa?: QualityAnalysisResult;
  ai?: AIAnalysisOutput;
}

function formatUploadError(fileName: string, err: unknown): { message: string; isAuthExpired: boolean } {
  if (err instanceof LASApiError) {
    if (err.status === 401) {
      return { message: "Your session expired. Sign in again.", isAuthExpired: true };
    }
    if (err.status === 429 || err.status === 503) {
      return { message: `${fileName}: Server busy. Try again in a minute.`, isAuthExpired: false };
    }
    return { message: `${fileName}: ${err.detail}`, isAuthExpired: false };
  }
  if (err instanceof TypeError) {
    return {
      message: `${fileName}: Couldn't reach the server. Check your connection and try again.`,
      isAuthExpired: false,
    };
  }
  const msg = err instanceof Error ? err.message : "Unable to process LAS file.";
  return { message: `${fileName}: ${msg}`, isAuthExpired: false };
}

function getInitialUploadWorkspace(): UploadWorkspaceState {
  if (typeof window !== "undefined") {
    try {
      const activeUserId = localStorage.getItem("wellqc_active_user_id");
      const saved = localStorage.getItem("wellqc_upload_workspace");
      if (saved) {
        const session = JSON.parse(saved);
        if (session && session.userId && activeUserId && session.userId !== activeUserId) {
          localStorage.removeItem("wellqc_upload_workspace");
        } else if (session && (session.parsedLAS || session.savedWell)) {
          return {
            fileName: session.fileName || "restored-well-log.las",
            rawText: session.rawText || "",
            parsedLAS: session.parsedLAS
              ? {
                  ...session.parsedLAS,
                  data: {
                    depth: Array.isArray(session.parsedLAS.data?.depth) ? session.parsedLAS.data.depth : [],
                    curves: session.parsedLAS.data?.curves || {},
                  },
                }
              : null,
            qaResult: session.qaResult || null,
            aiOutput: session.aiOutput || null,
            savedSuccess: Boolean(session.savedSuccess),
            savedWell: session.savedWell || null,
            uploadQueue: Array.isArray(session.uploadQueue) ? session.uploadQueue : [],
            restoredFromStorage: true,
          };
        }
      }
    } catch (e) {
      console.warn("Could not restore upload session from localStorage", e);
    }
  }

  return {
    fileName: "",
    rawText: "",
    parsedLAS: null,
    qaResult: null,
    aiOutput: null,
    savedSuccess: false,
    savedWell: null,
    uploadQueue: [],
    restoredFromStorage: false,
  };
}

function LASUploadWorkspace() {
  const router = useRouter();
  const isHydratedRef = useRef(false);
  const currentUser = useCurrentUser();

  const [rawText, setRawText] = useState<string>("");
  const [fileName, setFileName] = useState<string>("");
  const [activeQueueId, setActiveQueueId] = useState<string | null>(null);
  const [activeUploadName, setActiveUploadName] = useState<string>("");
  const [parsedLAS, setParsedLAS] = useState<ParsedLAS | null>(null);
  const [qaResult, setQaResult] = useState<QualityAnalysisResult | null>(null);
  const [aiOutput, setAiOutput] = useState<AIAnalysisOutput | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [authExpiredError, setAuthExpiredError] = useState(false);
  const [needsRechooseFile, setNeedsRechooseFile] = useState(false);
  const [savedWell, setSavedWell] = useState<SavedWellSummary | null>(null);
  const [uploadQueue, setUploadQueue] = useState<QueuedLASFile[]>([]);
  const [restoredFromStorage, setRestoredFromStorage] = useState(false);
  const [wellsRefreshKey, setWellsRefreshKey] = useState(0);
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [pendingMergeConflict, setPendingMergeConflict] = useState<{
    conflict: WellMergeConflict;
    resolve: (choice: "cancel" | "new" | "add") => void;
  } | null>(null);

  const userTier = (currentUser?.tier || "").toUpperCase();
  const userRole = (currentUser?.role || "USER").toUpperCase();
  const isUnlicensed =
    Boolean(currentUser) &&
    !["PRO", "TEAM", "ENTERPRISE"].includes(userTier) &&
    userRole !== "ADMIN";

  // ── Async SSE batch progress ─────────────────────────────────────────────
  const {
    submit: submitBatch,
    reset: resetBatch,
    status: batchStatus,
    files: batchFiles,
    batchError,
    isSubmitting,
    isStreaming,
    isComplete: isBatchComplete,
  } = useUploadProgress();

  const isBusy = isProcessing || isSaving || isSubmitting || isStreaming;

  // Restore previous session from localStorage + full LAS text from IndexedDB (Item #9)
  useEffect(() => {
    isHydratedRef.current = true;
    const session = getInitialUploadWorkspace();
    if (session && (session.parsedLAS || session.savedWell)) {
      queueMicrotask(() => {
        setFileName(session.fileName || "restored-well-log.las");
        setRawText(session.rawText || "");
        setParsedLAS(session.parsedLAS);
        setQaResult(session.qaResult);
        setAiOutput(session.aiOutput || null);
        setSavedSuccess(Boolean(session.savedSuccess));
        setSavedWell(session.savedWell || null);
        setUploadQueue(session.uploadQueue || []);
        setRestoredFromStorage(true);
      });

      if (!session.rawText && session.fileName) {
        loadFullLasText()
          .then((stored) => {
            if (stored && stored.fileName === session.fileName && stored.fullText) {
              setRawText(stored.fullText);
            }
          })
          .catch(() => {});
      }
    }
  }, []);

  // Persist complete un-downsampled raw LAS text to IndexedDB on file change only
  useEffect(() => {
    if (fileName && rawText) {
      saveFullLasText(fileName, rawText).catch(() => {});
    }
  }, [fileName, rawText]);

  // Memoize 300-point preview ONCE per parsedLAS (Item #18)
  const lightweightParsed = useMemo(
    () => (parsedLAS ? downsampleParsedLASForStorage(parsedLAS, 300) : null),
    [parsedLAS]
  );

  // Build compact summary payload for localStorage (Item #18)
  const buildStoragePayload = useCallback(() => {
    const activeUserId = localStorage.getItem("wellqc_active_user_id") || undefined;
    const compactQa = qaResult
      ? {
          ...qaResult,
          anomalies: Array.isArray(qaResult.anomalies) ? qaResult.anomalies.slice(0, 20) : [],
        }
      : null;

    return {
      userId: activeUserId,
      fileName,
      rawText: "",
      parsedLAS: lightweightParsed,
      qaResult: compactQa,
      aiOutput: aiOutput
        ? { summary: aiOutput.summary, recommendations: aiOutput.recommendations?.slice(0, 5) || [] }
        : null,
      savedSuccess,
      savedWell,
      uploadQueue: uploadQueue.map((item) => ({
        id: item.id,
        name: item.name,
        displayName: item.displayName,
        content: "",
        status: item.status,
        error: item.error,
        limitHit: item.limitHit,
        wellId: item.wellId || item.savedWell?.id,
        overallScore: item.overallScore,
        qualityGrade: item.qualityGrade,
        savedWell: item.savedWell,
      })),
      updatedAt: Date.now(),
    };
  }, [lightweightParsed, qaResult, aiOutput, fileName, savedSuccess, savedWell, uploadQueue]);

  // Debounced localStorage write (1s) + flush on visibilitychange / pagehide (Item #18)
  useEffect(() => {
    if (!isHydratedRef.current || (!parsedLAS && !savedWell)) return;

    const persistNow = () => {
      try {
        localStorage.setItem("wellqc_upload_workspace", JSON.stringify(buildStoragePayload()));
      } catch {
        // ignore quota errors
      }
    };

    const timer = window.setTimeout(persistNow, 1000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") persistNow();
    };
    const onPageHide = () => persistNow();

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [parsedLAS, savedWell, buildStoragePayload]);

  // Mirror real-time SSE batch progress into uploadQueue & savedWell by unique clientId (Items #5, #6, #13)
  useEffect(() => {
    if (batchFiles.size === 0) return;

    queueMicrotask(() => {
      setUploadQueue((prev) =>
        prev.map((item) => {
          const progress = batchFiles.get(item.id);
          if (!progress) return item;
          if (progress.status === "processing") {
            return { ...item, status: "saving", error: undefined };
          }
          if (progress.status === "done") {
            const wellSummary: SavedWellSummary | undefined = progress.wellId
              ? {
                  id: progress.wellId,
                  name: progress.wellName || item.name,
                  qualityScore: progress.overallScore ?? 0,
                  operator: progress.operator,
                  qualityGrade: progress.qualityGrade,
                  curveCount: progress.curveCount,
                }
              : item.savedWell;
            return {
              ...item,
              status: "saved",
              wellId: progress.wellId || item.wellId,
              overallScore: progress.overallScore ?? item.overallScore,
              qualityGrade: progress.qualityGrade ?? item.qualityGrade,
              savedWell: wellSummary,
              error: undefined,
            };
          }
          if (progress.status === "limit_hit") {
            return {
              ...item,
              status: "limit_hit",
              limitHit: true,
              error: progress.error || "Active commercial license required.",
            };
          }
          if (progress.status === "error") {
            return {
              ...item,
              status: "error",
              error: progress.error || "Failed to ingest file.",
            };
          }
          return item;
        })
      );

      // Promote first saved batch file to the green UPLOADED banner
      const firstDone = Array.from(batchFiles.values()).find(
        (f) => f.status === "done" && Boolean(f.wellId)
      );
      if (firstDone && firstDone.wellId) {
        setSavedWell((prev) =>
          prev
            ? prev
            : {
                id: firstDone.wellId!,
                name: firstDone.wellName || firstDone.fileName,
                qualityScore: firstDone.overallScore ?? 0,
                operator: firstDone.operator,
                qualityGrade: firstDone.qualityGrade,
                curveCount: firstDone.curveCount,
              }
        );
        setSavedSuccess(true);
      }
    });
  }, [batchFiles]);

  const handleClearSession = () => {
    clearFullLasText().catch(() => {});
    try {
      localStorage.removeItem("wellqc_upload_workspace");
    } catch {}
    setRawText("");
    setFileName("");
    setActiveQueueId(null);
    setParsedLAS(null);
    setQaResult(null);
    setAiOutput(null);
    setSavedSuccess(false);
    setSavedWell(null);
    setUploadQueue([]);
    setSaveError("");
    setAuthExpiredError(false);
    setNeedsRechooseFile(false);
    setRestoredFromStorage(false);
    resetBatch();
  };

  const loadQueuedFile = (file: QueuedLASFile) => {
    setRawText(file.content);
    setFileName(file.name);
    setActiveQueueId(file.id);
    if (file.parsed) setParsedLAS(file.parsed);
    if (file.qa) setQaResult(file.qa);
    if (file.ai) setAiOutput(file.ai);
    setSavedSuccess(file.status === "saved");
    setSaveError(file.error || "");
    setAuthExpiredError(false);
    setNeedsRechooseFile(false);
    setSavedWell(file.savedWell || null);
  };

  const commitFile = async (
    name: string,
    content: string,
    mergeMode?: "new" | "add"
  ): Promise<CommitWellResponse> => {
    const response = await fetch("/api/las", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileName: name, content, ...(mergeMode ? { mergeMode } : {}) }),
    });

    let result: {
      message?: string;
      well?: SavedWellSummary;
      parsed?: ParsedLAS;
      qa?: QualityAnalysisResult;
      ai?: AIAnalysisOutput;
      error?: string;
      detail?: string | WellMergeConflict;
    } | null = null;
    try {
      result = await response.json();
    } catch {
      throw new LASApiError(
        `Server returned HTTP ${response.status} (${response.statusText || "Unexpected error response"}).`,
        response.status
      );
    }

    // Item 17: Handle 409 WELL_MERGE_CONFLICT by prompting the user and retrying with chosen mergeMode
    if (
      response.status === 409 &&
      result?.detail &&
      typeof result.detail === "object" &&
      result.detail.code === "WELL_MERGE_CONFLICT"
    ) {
      const conflictObj = result.detail;
      const choice = await new Promise<"cancel" | "new" | "add">((resolve) => {
        setPendingMergeConflict({ conflict: conflictObj, resolve });
      });
      setPendingMergeConflict(null);
      if (choice === "cancel") {
        throw new LASApiError(
          `Upload cancelled: "${name}" matched existing well "${conflictObj.existingWellName}".`,
          409
        );
      }
      return commitFile(name, content, choice);
    }

    if (!response.ok || !result?.well) {
      if (response.status === 402 || response.status === 403) {
        router.push("/pricing?license=required");
      }
      const errDetail =
        (typeof result?.detail === "string" && result.detail) ||
        (typeof result?.error === "string" && result.error) ||
        `Unable to upload this LAS file (HTTP ${response.status}).`;
      throw new LASApiError(errDetail, response.status, errDetail);
    }

    return result as CommitWellResponse;
  };

  const queueFiles = async (files: File[]) => {
    if (isUnlicensed) {
      router.push("/pricing?license=required");
      return;
    }

    // Separate skipped files by exact reason & name (Items #2 & #14)
    const oversizedNames: string[] = [];
    const wrongTypeNames: string[] = [];
    const lasFiles: File[] = [];

    for (const file of files) {
      if (!ALLOWED_LAS_EXTENSIONS.test(file.name)) {
        wrongTypeNames.push(file.name);
      } else if (file.size > MAX_LAS_FILE_BYTES) {
        oversizedNames.push(file.name);
      } else {
        lasFiles.push(file);
      }
    }

    const skipMessages: string[] = [];
    if (oversizedNames.length > 0) {
      skipMessages.push(`Skipped (over ${MAX_LAS_FILE_MB} MB): ${oversizedNames.join(", ")}.`);
    }
    if (wrongTypeNames.length > 0) {
      skipMessages.push(`Skipped (not .las or .txt): ${wrongTypeNames.join(", ")}.`);
    }

    setAuthExpiredError(false);
    setNeedsRechooseFile(false);

    if (lasFiles.length === 0) {
      setSaveError(
        skipMessages.length > 0
          ? skipMessages.join(" ")
          : `Choose LAS or TXT files no larger than ${MAX_LAS_FILE_MB} MB.`
      );
      return;
    }

    setSaveError(skipMessages.join(" "));

    // ── Multi-file: async SSE batch path with unique clientId per file ─────
    if (lasFiles.length >= 2) {
      setIsProcessing(true);
      setSavedWell(null);
      setSavedSuccess(false);
      setParsedLAS(null);
      setQaResult(null);
      setAiOutput(null);
      try {
        const displayNames = buildDisambiguatedNames(lasFiles.map((f) => f.name));
        const batchPayload = await Promise.all(
          lasFiles.map(async (file, idx) => ({
            clientId: generateClientFileId(),
            fileName: file.name,
            displayName: displayNames[idx],
            content: await file.text(),
          }))
        );

        // Seed EVERY file into uploadQueue immediately with status "batch" (Items #5 & #6)
        setUploadQueue(
          batchPayload.map((item) => ({
            id: item.clientId,
            name: item.fileName,
            displayName: item.displayName,
            content: item.content,
            status: "batch",
          }))
        );
        setActiveQueueId(batchPayload[0].clientId);
        setFileName(batchPayload[0].fileName);

        await submitBatch(
          batchPayload.map(({ clientId, fileName: fn, content }) => ({
            clientId,
            fileName: fn,
            content,
          }))
        );
        setWellsRefreshKey((k) => k + 1);
      } catch (err) {
        const formatted = formatUploadError("Batch upload", err);
        setSaveError(formatted.message);
        setAuthExpiredError(formatted.isAuthExpired);
      } finally {
        setIsProcessing(false);
      }
      return;
    }

    // ── Single file: direct 1-round-trip POST /api/las (Item #17) ──────────
    const singleFile = lasFiles[0];
    const clientId = generateClientFileId();
    setIsProcessing(true);
    setIsSaving(true);
    setActiveUploadName(singleFile.name);
    setSavedWell(null);
    setSavedSuccess(false);

    try {
      const content = await singleFile.text();
      setFileName(singleFile.name);
      setRawText(content);
      setActiveQueueId(clientId);

      const res = await commitFile(singleFile.name, content);
      const savedEntry: QueuedLASFile = {
        id: clientId,
        name: singleFile.name,
        displayName: singleFile.name,
        content,
        parsed: res.parsed,
        qa: res.qa,
        ai: res.ai,
        status: "saved",
        wellId: res.well.id,
        overallScore: res.well.qualityScore,
        qualityGrade: res.well.qualityGrade,
        savedWell: res.well,
      };

      if (res.parsed) setParsedLAS(res.parsed);
      if (res.qa) setQaResult(res.qa);
      if (res.ai) setAiOutput(res.ai);
      setSavedSuccess(true);
      setSavedWell(res.well);
      setUploadQueue([savedEntry]);
      setWellsRefreshKey((k) => k + 1);

      try {
        const activeUserId = localStorage.getItem("wellqc_active_user_id") || undefined;
        localStorage.setItem(
          "wellqc_latest_committed_well",
          JSON.stringify({
            userId: activeUserId,
            wellId: res.well.id,
            wellName: res.well.name,
            qualityScore: res.well.qualityScore,
            curveSummaries: res.qa?.curveSummaries || [],
            timestamp: Date.now(),
          })
        );
      } catch {}
    } catch (err) {
      const formatted = formatUploadError(singleFile.name, err);
      setSaveError(
        skipMessages.length > 0 ? `${skipMessages.join(" ")} ${formatted.message}` : formatted.message
      );
      setAuthExpiredError(formatted.isAuthExpired);
      setUploadQueue([
        {
          id: clientId,
          name: singleFile.name,
          displayName: singleFile.name,
          content: await singleFile.text().catch(() => ""),
          status: "error",
          error: formatted.message,
        },
      ]);
    } finally {
      setIsProcessing(false);
      setIsSaving(false);
      setActiveUploadName("");
    }
  };

  const handleCommitToDatabase = async () => {
    let contentToCommit =
      rawText ||
      (activeQueueId ? uploadQueue.find((f) => f.id === activeQueueId)?.content : "") ||
      "";

    // Item #9: try IndexedDB fallback once more before failing
    if (!contentToCommit && fileName) {
      try {
        const stored = await loadFullLasText();
        if (stored && stored.fileName === fileName && stored.fullText) {
          contentToCommit = stored.fullText;
          setRawText(stored.fullText);
        }
      } catch {}
    }

    if (
      !contentToCommit &&
      parsedLAS &&
      parsedLAS.data?.depth &&
      parsedLAS.data.depth.length === parsedLAS.totalPoints &&
      parsedLAS.totalPoints > 0
    ) {
      contentToCommit = reconstructRawLASText(parsedLAS);
    }

    if (!contentToCommit) {
      setNeedsRechooseFile(true);
      setSaveError("Choose the file again to save it.");
      return;
    }

    setIsSaving(true);
    setSaveError("");
    setAuthExpiredError(false);
    setNeedsRechooseFile(false);

    try {
      const activeName =
        (fileName && !/^\d+$/.test(fileName) ? fileName : "") ||
        (parsedLAS?.wellInfo?.wellName ? `${parsedLAS.wellInfo.wellName}.las` : "well-log.las");
      const result = await commitFile(activeName, contentToCommit);

      if (result.parsed) setParsedLAS(result.parsed);
      if (result.qa) setQaResult(result.qa);
      if (result.ai) setAiOutput(result.ai);
      setSavedSuccess(true);
      setSavedWell(result.well);
      setWellsRefreshKey((k) => k + 1);

      // Update ONLY the matching queue entry by ID (Item #13)
      if (activeQueueId) {
        setUploadQueue((files) =>
          files.map((file) =>
            file.id === activeQueueId
              ? {
                  ...file,
                  status: "saved",
                  wellId: result.well.id,
                  savedWell: result.well,
                  error: undefined,
                }
              : file
          )
        );
      }

      try {
        const activeUserId = localStorage.getItem("wellqc_active_user_id") || undefined;
        localStorage.setItem(
          "wellqc_latest_committed_well",
          JSON.stringify({
            userId: activeUserId,
            wellId: result.well.id,
            wellName: result.well.name,
            qualityScore: result.well.qualityScore,
            curveSummaries: (result.qa || qaResult)?.curveSummaries || [],
            timestamp: Date.now(),
          })
        );
        localStorage.setItem(
          "wellqc_last_inspected_well",
          JSON.stringify({
            id: result.well.id,
            name: result.well.name,
            apiNo: parsedLAS?.wellInfo?.apiUwi || "",
            fileName: activeName,
            score: result.well.qualityScore ?? 0,
            grade: result.well.qualityGrade || qaResult?.qualityGrade || "Not graded",
            operator: result.well.operator || parsedLAS?.wellInfo?.company || "Operator not in file",
            field: parsedLAS?.wellInfo?.field || "",
            depthUnit: parsedLAS?.wellInfo?.depthUnit || "FT",
            tdFt: parsedLAS?.wellInfo?.stopDepth || 0,
            curveCount: result.well.curveCount ?? qaResult?.curveSummaries?.length ?? 0,
            activeTab: "viewer",
            inspectedAt: new Date().toISOString(),
          })
        );
        localStorage.setItem("wellqc_last_inspected_well_id", result.well.id);
      } catch {}
    } catch (error) {
      setSavedSuccess(false);
      const formatted = formatUploadError(fileName || "LAS file", error);
      setSaveError(formatted.message);
      setAuthExpiredError(formatted.isAuthExpired);
    } finally {
      setIsSaving(false);
    }
  };

  // Retry a single failed file from BatchQueueList (Item #11)
  const handleRetryFile = async (targetId: string) => {
    const file = uploadQueue.find((f) => f.id === targetId);
    if (!file || !file.content) return;

    setIsSaving(true);
    setSaveError("");
    setUploadQueue((prev) =>
      prev.map((item) => (item.id === targetId ? { ...item, status: "saving", error: undefined } : item))
    );

    try {
      const result = await commitFile(file.name, file.content);
      const savedEntry: QueuedLASFile = {
        ...file,
        parsed: result.parsed || file.parsed,
        qa: result.qa || file.qa,
        ai: result.ai || file.ai,
        status: "saved",
        wellId: result.well.id,
        overallScore: result.well.qualityScore,
        qualityGrade: result.well.qualityGrade,
        savedWell: result.well,
        error: undefined,
      };
      setUploadQueue((prev) => prev.map((item) => (item.id === targetId ? savedEntry : item)));
      if (!savedWell) {
        setSavedWell(result.well);
        setSavedSuccess(true);
      }
      setWellsRefreshKey((k) => k + 1);
    } catch (error) {
      const formatted = formatUploadError(file.name, error);
      setUploadQueue((prev) =>
        prev.map((item) => (item.id === targetId ? { ...item, status: "error", error: formatted.message } : item))
      );
      setAuthExpiredError(formatted.isAuthExpired);
    } finally {
      setIsSaving(false);
    }
  };

  // Retry all failed retryable files in BatchQueueList (Item #11)
  const handleCommitAll = async () => {
    const retryable = uploadQueue.filter(
      (file) => (file.status === "ready" || file.status === "error") && !file.limitHit && Boolean(file.content)
    );
    if (retryable.length === 0) return;

    setIsSaving(true);
    setSaveError("");
    for (const file of retryable) {
      setUploadQueue((files) =>
        files.map((item) => (item.id === file.id ? { ...item, status: "saving", error: undefined } : item))
      );
      try {
        const result = await commitFile(file.name, file.content);
        const savedEntry: QueuedLASFile = {
          ...file,
          parsed: result.parsed || file.parsed,
          qa: result.qa || file.qa,
          ai: result.ai || file.ai,
          status: "saved",
          wellId: result.well.id,
          overallScore: result.well.qualityScore,
          qualityGrade: result.well.qualityGrade,
          savedWell: result.well,
          error: undefined,
        };
        setUploadQueue((files) => files.map((item) => (item.id === file.id ? savedEntry : item)));
        if (!savedWell) {
          setSavedWell(result.well);
          setSavedSuccess(true);
        }
      } catch (error) {
        const formatted = formatUploadError(file.name, error);
        setUploadQueue((files) =>
          files.map((item) => (item.id === file.id ? { ...item, status: "error", error: formatted.message } : item))
        );
        setAuthExpiredError(formatted.isAuthExpired);
      }
    }
    setWellsRefreshKey((k) => k + 1);
    setIsSaving(false);
  };

  const activeQueueItem = activeQueueId ? uploadQueue.find((f) => f.id === activeQueueId) : null;
  const isBatchInFlight = activeQueueItem?.status === "batch" || isSubmitting || isStreaming;

  return (
    <div className="space-y-6">
      <OnboardingWelcomeBanner
        onStartTour={() => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new Event("wellqc_launch_tour"));
          }
        }}
      />

      <UploadHeader
        hasActiveSession={Boolean(parsedLAS || savedWell || uploadQueue.length > 0)}
        onClearSession={handleClearSession}
      />

      <UploadDropzone onFilesSelected={queueFiles} disabled={isBusy} />

      {/* Clear Error Banner with optional Sign-in or Re-choose File CTA (Items #9 & #14) */}
      {(saveError || batchError) && (
        <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-300 font-mono">
          <span className="break-words">{saveError || batchError}</span>
          <div className="flex items-center gap-3 shrink-0">
            {authExpiredError && (
              <Link
                href="/login"
                className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold"
              >
                Sign in
              </Link>
            )}
            {needsRechooseFile && (
              <label
                htmlFor="las-file-input"
                className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold cursor-pointer"
              >
                Choose File Again
              </label>
            )}
            <button
              type="button"
              onClick={() => {
                setSaveError("");
                setAuthExpiredError(false);
                setNeedsRechooseFile(false);
              }}
              className="text-rose-400 hover:text-white underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Single-File 1-Step Spinner (Item #17) */}
      {isProcessing && batchStatus === "idle" && (
        <div className="p-6 bg-wellqc-panel border border-cyan-500/40 rounded-2xl text-center space-y-3">
          <RefreshCw className="w-8 h-8 text-cyan-400 animate-spin mx-auto" />
          <div className="text-sm font-bold text-white font-mono">
            {activeUploadName
              ? `Checking and saving ${activeUploadName}…`
              : "Checking and saving LAS well log…"}
          </div>
        </div>
      )}

      {/* Async SSE Batch Progress Panel (Items #3, #4, #10, #13) */}
      {(isSubmitting || isStreaming || isBatchComplete) && batchFiles.size > 0 && (
        <div className="border border-cyan-500/40 rounded-2xl overflow-hidden bg-wellqc-panel">
          <div className="flex items-center justify-between px-5 py-3 border-b border-cyan-500/20 bg-black/30">
            <div className="flex items-center gap-2">
              {isSubmitting || isStreaming ? (
                <RefreshCw className="w-4 h-4 text-cyan-400 animate-spin" />
              ) : (
                <Layers className="w-4 h-4 text-emerald-400" />
              )}
              <span className="text-sm font-bold text-white font-mono">
                {isSubmitting || isStreaming ? "Ingesting Batch…" : "Batch Complete"}
              </span>
              <span className="text-xs text-cyan-300/60 font-mono">
                {Array.from(batchFiles.values()).filter((f) => f.status === "done").length}/
                {batchFiles.size} files saved
              </span>
            </div>
            {isBatchComplete && (
              <button
                type="button"
                onClick={resetBatch}
                className="text-xs text-cyan-400 hover:text-white transition-colors font-mono cursor-pointer"
              >
                Dismiss
              </button>
            )}
          </div>
          <div className="divide-y divide-cyan-500/10">
            {Array.from(batchFiles.values()).map((f) => (
              <div key={f.clientId} className="flex items-center gap-3 px-5 py-3">
                <div className="w-5 flex-shrink-0">
                  {f.status === "queued" && <div className="w-2 h-2 rounded-full bg-gray-500 mx-auto" />}
                  {f.status === "processing" && <RefreshCw className="w-4 h-4 text-cyan-400 animate-spin" />}
                  {f.status === "done" && <div className="w-2 h-2 rounded-full bg-emerald-400 mx-auto" />}
                  {f.status === "error" && <div className="w-2 h-2 rounded-full bg-red-400 mx-auto" />}
                  {f.status === "limit_hit" && <Lock className="w-4 h-4 text-amber-400" />}
                </div>
                <span className="flex-1 text-xs font-mono text-cyan-100/80 truncate">
                  {f.displayName}
                </span>
                <span className="text-xs font-mono flex-shrink-0">
                  {f.status === "queued" && <span className="text-gray-500">Queued</span>}
                  {f.status === "processing" && <span className="text-cyan-400">{"Processing…"}</span>}
                  {f.status === "done" && (
                    <span className="text-emerald-400">
                      {f.qualityGrade ?? "✓"}
                      {typeof f.overallScore === "number" ? ` · ${f.overallScore}/100` : ""}
                    </span>
                  )}
                  {f.status === "error" && (
                    <span className="text-rose-400 max-w-[240px] truncate inline-block align-bottom" title={f.error}>
                      {f.error}
                    </span>
                  )}
                  {f.status === "limit_hit" && (
                    <span className="inline-flex items-center gap-2 text-amber-300">
                      <span>License required</span>
                      <button
                        type="button"
                        onClick={() => setUpgradeModalOpen(true)}
                        className="text-amber-400 hover:text-amber-200 underline cursor-pointer font-bold"
                      >
                        Activate License
                      </button>
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {restoredFromStorage && (parsedLAS || savedWell) && (
        <RestoredSessionBanner
          fileName={fileName}
          onClearSession={handleClearSession}
          onDismiss={() => setRestoredFromStorage(false)}
        />
      )}

      {/* Green UPLOADED Banner (Item #8: real operator, curveCount, score/100, Not graded fallback) */}
      {savedWell && !isProcessing && (
        <div className="bg-wellqc-panel border border-emerald-500/30 rounded-2xl p-6 shadow-xl space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center space-x-3.5">
              <div className="w-12 h-12 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-white font-mono">{savedWell.name}</h3>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                    UPLOADED
                  </span>
                </div>
                <p className="text-xs text-slate-400 font-mono mt-0.5">
                  {savedWell.operator || "Operator not in file"} • Quality Score:{" "}
                  <span className="text-emerald-300 font-bold">{savedWell.qualityScore ?? 0}/100</span> (
                  {savedWell.qualityGrade || "Not graded"}) • {savedWell.curveCount ?? 0} Curves
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/wells/${savedWell.id}`}
                className="px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs font-mono transition-all flex items-center space-x-2 shadow-lg shadow-cyan-500/20"
              >
                <Eye className="w-4 h-4" />
                <span>Inspect Well Asset</span>
                <ArrowRight className="w-4 h-4 ml-1" />
              </Link>
              <Link
                href={`/qa-engine?wellId=${savedWell.id}`}
                className="px-4 py-2.5 rounded-xl bg-wellqc-card border border-wellqc-border hover:border-slate-500 text-slate-200 font-bold text-xs font-mono transition-all flex items-center space-x-2"
              >
                <span>Fix in QA Engine</span>
              </Link>
              <button
                type="button"
                onClick={handleClearSession}
                className="px-3 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 hover:border-slate-500 text-slate-300 text-xs font-mono transition-all cursor-pointer"
              >
                Upload Another
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Queue List rendered OUTSIDE savedWell && so failed & multi-file batches always stay visible (Items #6 & #11) */}
      {(uploadQueue.length > 1 || uploadQueue.some((f) => f.status === "error" || f.status === "limit_hit")) && (
        <BatchQueueList
          uploadQueue={uploadQueue}
          isSaving={isSaving || isSubmitting || isStreaming}
          onCommitAll={handleCommitAll}
          onRetryFile={handleRetryFile}
          onUpgradeRequest={() => setUpgradeModalOpen(true)}
          onLoadFile={loadQueuedFile}
          onRemoveFile={(id) => setUploadQueue((files) => files.filter((item) => item.id !== id))}
        />
      )}

      {/* Uncommitted Single File Banner (Item #5: hides Save button when batch is saving) */}
      {!savedWell && parsedLAS && qaResult && !isProcessing && (
        <div className="bg-wellqc-panel border border-cyan-500/30 rounded-2xl p-5 shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400 shrink-0">
              <RefreshCw className={`w-5 h-5 ${isSaving || isBatchInFlight ? "animate-spin" : ""}`} />
            </div>
            <div>
              <h4 className="text-sm font-bold text-white font-mono">
                {parsedLAS.wellInfo.wellName || fileName}
              </h4>
              <p className="text-xs text-slate-400 font-mono">
                {isBatchInFlight
                  ? "Saving with batch…"
                  : `Parsed successfully • Quality Score: ${qaResult.overallScore}/100 • ${qaResult.curveSummaries.length} curves detected`}
              </p>
            </div>
          </div>
          {!isBatchInFlight && (
            <button
              type="button"
              onClick={() => handleCommitToDatabase()}
              disabled={isSaving}
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-bold text-xs font-mono transition-all flex items-center justify-center space-x-2 cursor-pointer"
            >
              {isSaving ? "Committing…" : "Save to Database"}
            </button>
          )}
        </div>
      )}

      {parsedLAS?.warnings && parsedLAS.warnings.length > 0 && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-xl space-y-2">
          <div className="flex items-center space-x-2 text-amber-400 font-mono text-xs font-bold uppercase tracking-wider">
            <AlertTriangle className="w-4 h-4" />
            <span>Parser Warnings &amp; Notices ({parsedLAS.warnings.length})</span>
          </div>
          <ul className="list-disc list-inside text-xs text-amber-200/90 space-y-1 font-mono">
            {parsedLAS.warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Uploaded Well Files Catalog (Unified WellTable component — Item 15) */}
      <div id="database-wells-catalog" className="pt-6 border-t border-wellqc-border scroll-mt-6">
        <WellTable
          mode="upload"
          refreshTrigger={wellsRefreshKey}
          activeWellId={savedWell?.id || null}
        />
      </div>

      {/* Well Merge Conflict Dialog (Item 17) */}
      <MergeConflictModal
        conflict={pendingMergeConflict?.conflict || null}
        onResolve={(choice) => {
          pendingMergeConflict?.resolve(choice);
        }}
      />

      {/* Paystack License Gatekeeper */}
      <PaystackUpgradeModal
        isOpen={upgradeModalOpen}
        onClose={() => setUpgradeModalOpen(false)}
        defaultPlanId="TEAM_MONTHLY"
        reason="Activate a WellQC+ Professional or Team Workspace license for unlimited LAS ingestion, automated repairs, and NUPRC certificates."
      />
    </div>
  );
}

export default function LASUploadPage() {
  return (
    <AppShell>
      <LASUploadWorkspace />
    </AppShell>
  );
}
