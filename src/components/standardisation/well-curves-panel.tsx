"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  RefreshCw,
} from "lucide-react";
import { WellDetailResponse } from "@/lib/api-types";
import {
  STANDARD_CURVES,
  suggestStandardCurveByUnit,
} from "@/lib/las/standardiser";
import { safeReadJson } from "@/lib/http-client";

interface WellCurvesPanelProps {
  wellId: string;
  refreshTrigger: number;
  onMapCurve: (mnemonic: string, suggestedCurve: string) => void;
}

export function WellCurvesPanel({
  wellId,
  refreshTrigger,
  onMapCurve,
}: WellCurvesPanelProps) {
  const [detail, setDetail] = useState<WellDetailResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(`/api/wells/${encodeURIComponent(wellId)}`, {
          cache: "no-store",
        });
        if (!active) return;
        if (!res.ok) {
          setError("Couldn't load curves for this well.");
          return;
        }
        const parsed = await safeReadJson<WellDetailResponse>(res);
        setDetail(parsed.data);
        setError(null);
      } catch {
        if (active) setError("Couldn't reach the server to load this well.");
      } finally {
        if (active) setIsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [wellId, refreshTrigger]);

  if (isLoading && !detail) {
    return (
      <div className="bg-wellqc-panel border border-cyan-500/30 rounded-2xl p-5 flex items-center gap-2.5 text-xs font-mono text-cyan-300">
        <RefreshCw className="w-4 h-4 animate-spin" />
        <span>Loading curves for selected well...</span>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="bg-wellqc-panel border border-red-500/30 rounded-2xl p-4 flex items-center justify-between text-xs font-mono text-red-200">
        <span>{error || "Well not found."}</span>
        <Link
          href={`/wells/${wellId}`}
          className="text-cyan-300 hover:text-white underline"
        >
          Back to well
        </Link>
      </div>
    );
  }

  const curves =
    detail.curveInfo && detail.curveInfo.length > 0
      ? detail.curveInfo.map((c) => ({
          mnemonic: c.mnemonic,
          standardMnemonic: c.standardMnemonic,
          unit: c.unit,
          description: c.description,
        }))
      : (detail.curveSummaries || []).map((c) => ({
          mnemonic: c.mnemonic,
          standardMnemonic: c.standardMnemonic,
          unit: c.unit,
          description: "",
        }));

  const isRecognised = (std: string) =>
    Boolean(std && std.toUpperCase() !== "UNKNOWN" && STANDARD_CURVES[std.toUpperCase()]);

  const standardisedCount = curves.filter((c) => isRecognised(c.standardMnemonic)).length;

  return (
    <section className="bg-wellqc-panel border border-cyan-500/35 rounded-2xl p-5 shadow-xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <Link
            href={`/wells/${wellId}`}
            className="inline-flex items-center gap-1.5 text-xs font-mono text-cyan-400 hover:text-cyan-300 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to well {detail.well.name}</span>
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base font-extrabold text-white font-mono">
              Curves in {detail.well.name}
            </h2>
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold border ${
                standardisedCount === curves.length
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                  : "bg-amber-500/15 text-amber-300 border-amber-500/40"
              }`}
            >
              {standardisedCount} / {curves.length} standardised
            </span>
          </div>
        </div>

        <Link
          href={`/wells/${wellId}`}
          className="px-3.5 py-2 rounded-xl bg-wellqc-card hover:bg-slate-800 border border-wellqc-border text-xs font-mono font-bold text-slate-200 hover:text-white transition-colors"
        >
          Back to well {detail.well.name}
        </Link>
      </div>

      <div className="overflow-x-auto border border-wellqc-border rounded-xl">
        <table className="w-full text-left text-xs font-mono border-collapse">
          <thead className="bg-wellqc-dark text-slate-400 text-[10px] uppercase border-b border-wellqc-border">
            <tr>
              <th className="py-2.5 px-3">Curve</th>
              <th className="py-2.5 px-3">Description in file</th>
              <th className="py-2.5 px-3">Unit</th>
              <th className="py-2.5 px-3">Standard type</th>
              <th className="py-2.5 px-3 text-right">Status &amp; Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-wellqc-border/50">
            {curves.map((c) => {
              const recognised = isRecognised(c.standardMnemonic);
              const suggested = !recognised ? suggestStandardCurveByUnit(c.unit) : null;
              return (
                <tr key={c.mnemonic} className="hover:bg-wellqc-card/40">
                  <td className="py-2.5 px-3 font-bold text-white">{c.mnemonic}</td>
                  <td className="py-2.5 px-3 text-slate-300 font-sans">
                    {c.description ? (
                      c.description
                    ) : (
                      <span className="text-slate-500 italic">No description in file</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-slate-300">{c.unit || "—"}</td>
                  <td className="py-2.5 px-3">
                    {recognised ? (
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold">
                        {c.standardMnemonic}
                      </span>
                    ) : (
                      <div className="space-y-1">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35 text-[10px] font-bold">
                          <AlertTriangle className="w-3 h-3" />
                          <span>NOT STANDARDISED</span>
                        </span>
                        {suggested && (
                          <p className="text-[10px] font-sans text-cyan-300 flex items-center gap-1">
                            <Sparkles className="w-3 h-3 shrink-0" />
                            <span>
                              Suggested: {suggested.standardMnemonic} ({suggested.name}, unit {c.unit} matches)
                            </span>
                          </p>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right">
                    {recognised ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400 text-[11px]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Mapped</span>
                      </span>
                    ) : (
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {suggested && (
                          <button
                            type="button"
                            onClick={() => onMapCurve(c.mnemonic, suggested.standardMnemonic)}
                            className="px-2.5 py-1 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-[11px] transition-colors cursor-pointer"
                          >
                            Map to {suggested.standardMnemonic}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onMapCurve(c.mnemonic, suggested?.standardMnemonic || "GR")}
                          className="px-2.5 py-1 rounded-lg bg-wellqc-card hover:bg-slate-800 border border-wellqc-border text-slate-200 hover:text-white text-[11px] transition-colors cursor-pointer"
                        >
                          Choose another…
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
