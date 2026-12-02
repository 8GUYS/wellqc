import Link from "next/link";
import { QueuedLASFile } from "@/types/upload";
import { CheckCircle2, RefreshCw, X, Eye, RotateCcw, Lock } from "lucide-react";

interface BatchQueueListProps {
  uploadQueue: QueuedLASFile[];
  isSaving: boolean;
  onCommitAll?: () => void;
  onRetryFile?: (id: string) => void;
  onUpgradeRequest?: () => void;
  onLoadFile: (file: QueuedLASFile) => void;
  onRemoveFile: (id: string) => void;
}

export function BatchQueueList({
  uploadQueue,
  isSaving,
  onCommitAll,
  onRetryFile,
  onUpgradeRequest,
  onLoadFile,
  onRemoveFile,
}: BatchQueueListProps) {
  if (uploadQueue.length === 0) return null;

  const savedCount = uploadQueue.filter((f) => f.status === "saved").length;
  const failedRetryable = uploadQueue.filter(
    (f) => f.status === "error" && !f.limitHit && Boolean(f.content)
  );
  const failedTotal = uploadQueue.filter(
    (f) => f.status === "error" || f.status === "limit_hit"
  ).length;
  const allSaved = savedCount === uploadQueue.length;

  return (
    <div className="bg-wellqc-panel border border-wellqc-border rounded-2xl p-5 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-white">Batch Upload Queue</h2>
          <p className="text-[11px] text-wellqc-muted font-mono">
            {uploadQueue.length} file{uploadQueue.length === 1 ? "" : "s"} · {savedCount} saved
            {failedTotal > 0 ? ` · ${failedTotal} failed` : ""}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {failedRetryable.length > 0 && onCommitAll && !isSaving && (
            <button
              type="button"
              onClick={onCommitAll}
              className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 font-mono text-xs font-bold transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Retry failed ({failedRetryable.length})</span>
            </button>
          )}

          {allSaved ? (
            <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-mono text-xs font-bold">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>All Saved ✓</span>
            </div>
          ) : isSaving ? (
            <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 font-mono text-xs font-bold">
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-cyan-400" />
              <span>Saving Queue…</span>
            </div>
          ) : null}
        </div>
      </div>

      <div className="divide-y divide-wellqc-border border border-wellqc-border rounded-lg overflow-hidden">
        {uploadQueue.map((file) => {
          const wellId = file.wellId || file.savedWell?.id;
          const wellName = file.savedWell?.name || file.parsed?.wellInfo?.wellName;
          const score = file.savedWell?.qualityScore ?? file.overallScore ?? file.qa?.overallScore;
          const label = file.displayName || file.name;

          return (
            <div key={file.id} className="flex items-center gap-3 px-3 py-2.5 bg-wellqc-card/40">
              <button
                type="button"
                onClick={() => onLoadFile(file)}
                className="min-w-0 flex-1 text-left hover:text-cyan-300 cursor-pointer"
              >
                <span className="block truncate text-xs font-mono font-bold text-white">
                  {label}
                </span>
                {file.error ? (
                  <span className="block text-[10px] font-mono text-rose-300 mt-0.5 break-words">
                    {file.error}
                  </span>
                ) : (
                  <span className="block text-[10px] text-wellqc-muted font-mono">
                    {wellName ? wellName : "Queued LAS file"}
                    {typeof score === "number" ? ` · ${score}/100` : ""}
                  </span>
                )}
              </button>

              <span
                className={`text-[10px] font-mono font-bold shrink-0 ${
                  file.status === "saved"
                    ? "text-emerald-400"
                    : file.status === "limit_hit"
                      ? "text-amber-300"
                      : file.status === "error"
                        ? "text-rose-300"
                        : file.status === "saving" || file.status === "batch" || file.status === "processing"
                          ? "text-cyan-300"
                          : "text-slate-400"
                }`}
              >
                {file.status === "saved"
                  ? "SAVED"
                  : file.status === "saving" || file.status === "processing"
                    ? "SAVING"
                    : file.status === "batch"
                      ? "BATCH"
                      : file.status === "limit_hit"
                        ? "LICENSE REQUIRED"
                        : file.status === "error"
                          ? "FAILED"
                          : "READY"}
              </span>

              {file.status === "saved" && wellId && (
                <Link
                  href={`/wells/${wellId}`}
                  className="px-2 py-1 rounded bg-cyan-500/15 text-cyan-300 hover:text-cyan-200 border border-cyan-500/30 text-[10px] font-mono font-bold flex items-center space-x-1 transition-colors shrink-0"
                  title="Inspect in Well Assets"
                >
                  <Eye className="w-3 h-3" />
                  <span>Inspect</span>
                </Link>
              )}

              {file.status === "limit_hit" && onUpgradeRequest && (
                <button
                  type="button"
                  onClick={onUpgradeRequest}
                  className="px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 text-[10px] font-mono font-bold flex items-center space-x-1 transition-colors shrink-0 cursor-pointer"
                >
                  <Lock className="w-3 h-3" />
                  <span>Activate License</span>
                </button>
              )}

              {file.status === "error" && !file.limitHit && file.content && onRetryFile && (
                <button
                  type="button"
                  onClick={() => onRetryFile(file.id)}
                  disabled={isSaving}
                  className="px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 text-[10px] font-mono font-bold flex items-center space-x-1 transition-colors shrink-0 cursor-pointer disabled:opacity-40"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Retry</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => onRemoveFile(file.id)}
                disabled={isSaving}
                className="p-1 text-slate-500 hover:text-rose-300 disabled:opacity-40 cursor-pointer shrink-0"
                aria-label={`Remove ${label}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
