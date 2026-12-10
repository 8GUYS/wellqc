"use client";

import React, { useEffect, useState } from "react";
import { Database, Layers, Loader2 } from "lucide-react";

export interface SharePreviewWell {
  id: string;
  name: string;
  fieldName: string;
  qualityScore: number | null;
  qualityGrade: string;
}

export interface SharePreviewAlias {
  id: string;
  alias: string;
  standardMnemonic: string;
}

interface WorkspaceShareChooserProps {
  selectedWellIds: string[];
  selectedAliasIds: string[];
  onChange: (next: { wellIds: string[]; aliasIds: string[] }) => void;
}

export function WorkspaceShareChooser({
  selectedWellIds,
  selectedAliasIds,
  onChange,
}: WorkspaceShareChooserProps) {
  const [wells, setWells] = useState<SharePreviewWell[]>([]);
  const [aliases, setAliases] = useState<SharePreviewAlias[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/organization/share-preview", { cache: "no-store" });
        if (active && res.ok) {
          const json = await res.json();
          setWells(Array.isArray(json.wells) ? json.wells : []);
          setAliases(Array.isArray(json.aliases) ? json.aliases : []);
        }
      } catch {
        // non-blocking
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs font-mono text-slate-400 py-2">
        <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
        <span>Loading your personal wells and aliases...</span>
      </div>
    );
  }

  if (wells.length === 0 && aliases.length === 0) {
    return (
      <p className="text-[11px] text-slate-400 font-mono">
        You have 0 personal wells and 0 personal aliases to share right now.
      </p>
    );
  }

  const toggleWell = (id: string) => {
    const next = selectedWellIds.includes(id)
      ? selectedWellIds.filter((x) => x !== id)
      : [...selectedWellIds, id];
    onChange({ wellIds: next, aliasIds: selectedAliasIds });
  };

  const toggleAlias = (id: string) => {
    const next = selectedAliasIds.includes(id)
      ? selectedAliasIds.filter((x) => x !== id)
      : [...selectedAliasIds, id];
    onChange({ wellIds: selectedWellIds, aliasIds: next });
  };

  const wellWord = wells.length === 1 ? "well" : "wells";
  const aliasWord = aliases.length === 1 ? "alias" : "aliases";

  return (
    <div className="p-4 rounded-xl bg-wellqc-panel border border-wellqc-border space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-200 leading-relaxed">
          You have <strong className="text-white">{wells.length} {wellWord}</strong> and{" "}
          <strong className="text-white">{aliases.length} {aliasWord}</strong>. Tick what everyone in the workspace should see. Anything not ticked stays personal.
        </p>
        <span className="px-2.5 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 font-mono text-[10px] font-bold shrink-0">
          Will be shared: {selectedWellIds.length} well{selectedWellIds.length === 1 ? "" : "s"}, {selectedAliasIds.length} alias{selectedAliasIds.length === 1 ? "" : "es"}
        </span>
      </div>

      {wells.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
            <span className="flex items-center gap-1.5 font-bold text-slate-300">
              <Database className="w-3.5 h-3.5 text-cyan-400" />
              <span>Personal Wells ({wells.length})</span>
            </span>
            <button
              type="button"
              onClick={() =>
                onChange({
                  wellIds:
                    selectedWellIds.length === wells.length ? [] : wells.map((w) => w.id),
                  aliasIds: selectedAliasIds,
                })
              }
              className="text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
            >
              {selectedWellIds.length === wells.length ? "Untick all" : "Tick all"}
            </button>
          </div>
          <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
            {wells.map((w) => (
              <label
                key={w.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-wellqc-card border border-wellqc-border/60 text-xs cursor-pointer hover:border-cyan-500/40"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={selectedWellIds.includes(w.id)}
                    onChange={() => toggleWell(w.id)}
                    className="rounded border-slate-600"
                  />
                  <span className="font-mono font-bold text-white truncate">{w.name}</span>
                  {w.fieldName && (
                    <span className="text-[10px] text-slate-400 truncate">{w.fieldName}</span>
                  )}
                </div>
                <span className="text-[10px] font-mono text-slate-400 shrink-0">
                  {w.qualityScore != null ? `${w.qualityScore}/100` : "Not graded"}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}

      {aliases.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
            <span className="flex items-center gap-1.5 font-bold text-slate-300">
              <Layers className="w-3.5 h-3.5 text-purple-400" />
              <span>Personal Aliases ({aliases.length})</span>
            </span>
            <button
              type="button"
              onClick={() =>
                onChange({
                  wellIds: selectedWellIds,
                  aliasIds:
                    selectedAliasIds.length === aliases.length ? [] : aliases.map((a) => a.id),
                })
              }
              className="text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
            >
              {selectedAliasIds.length === aliases.length ? "Untick all" : "Tick all"}
            </button>
          </div>
          <div className="max-h-28 overflow-y-auto space-y-1 pr-1">
            {aliases.map((a) => (
              <label
                key={a.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-wellqc-card border border-wellqc-border/60 text-xs cursor-pointer hover:border-purple-500/40"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={selectedAliasIds.includes(a.id)}
                    onChange={() => toggleAlias(a.id)}
                    className="rounded border-slate-600"
                  />
                  <span className="font-mono font-bold text-cyan-200">{a.alias}</span>
                  <span className="text-slate-500">→</span>
                  <span className="font-mono text-slate-300">{a.standardMnemonic}</span>
                </div>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
