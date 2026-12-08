"use client";

import { AlertTriangle, FilePlus2, FolderPlus, X } from "lucide-react";

export interface WellMergeConflict {
  code: string;
  message: string;
  existingWellId: string;
  existingWellName: string;
  headerWellName: string;
  fileName: string;
  suggestedNewName: string;
  nameDiffers: boolean;
  existingFiles: string[];
  differences: { field: string; existing: string; incoming: string }[];
}

interface MergeConflictModalProps {
  conflict: WellMergeConflict | null;
  isSubmitting?: boolean;
  onResolve: (choice: "cancel" | "new" | "add") => void;
}

export function MergeConflictModal({
  conflict,
  isSubmitting = false,
  onResolve,
}: MergeConflictModalProps) {
  if (!conflict) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="merge-conflict-title"
    >
      <div className="bg-wellqc-panel border border-amber-500/40 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl font-mono">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start space-x-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h3 id="merge-conflict-title" className="text-sm font-bold text-white">
                Well: {conflict.headerWellName} (from file header) – File: {conflict.fileName}
              </h3>
              <p className="text-xs text-amber-200/90 mt-1 leading-relaxed">
                {conflict.nameDiffers
                  ? `This file's header matches your existing well "${conflict.existingWellName}", even though the file name is "${conflict.fileName}".`
                  : `You already have a well named "${conflict.existingWellName}" in your library.`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onResolve("cancel")}
            className="text-slate-400 hover:text-white p-1"
            aria-label="Close merge dialog"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {conflict.existingFiles.length > 0 && (
          <div className="p-3 rounded-xl bg-wellqc-card border border-wellqc-border text-[11px] space-y-1">
            <span className="text-slate-400 uppercase font-bold block">
              Existing file(s) in {conflict.existingWellName}:
            </span>
            <p className="text-slate-200 truncate">{conflict.existingFiles.join(", ")}</p>
          </div>
        )}

        {conflict.differences.length > 0 && (
          <div className="rounded-xl border border-wellqc-border overflow-hidden text-[11px]">
            <table className="w-full text-left">
              <thead className="bg-wellqc-card text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-3 py-2">Property</th>
                  <th className="px-3 py-2">Existing ({conflict.existingWellName})</th>
                  <th className="px-3 py-2">Incoming ({conflict.fileName})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-wellqc-border/60">
                {conflict.differences.map((d) => (
                  <tr key={d.field}>
                    <td className="px-3 py-2 text-slate-400 font-semibold">{d.field}</td>
                    <td className="px-3 py-2 text-slate-200">{d.existing}</td>
                    <td className="px-3 py-2 text-amber-300">{d.incoming}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onResolve("cancel")}
            className="px-3.5 py-2 rounded-xl bg-wellqc-card border border-wellqc-border text-slate-300 hover:text-white text-xs cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onResolve("new")}
            className="px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Save as a new well ({conflict.suggestedNewName})</span>
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onResolve("add")}
            className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Add to {conflict.existingWellName}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
