"use client";

import React, { useState } from "react";
import Link from "next/link";
import { CurveHealthSummary } from "@/lib/las/quality-engine";
import { ParsedLAS } from "@/lib/las/parser";
import { STANDARD_CURVES } from "@/lib/las/standardiser";
import { anomalyLabel } from "@/lib/anomaly-labels";
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Lock,
} from "lucide-react";

type EnrichedCurveSummary = CurveHealthSummary & { description?: string };

interface CurveInventoryTableProps {
  curveSummaries: EnrichedCurveSummary[];
  parsedLAS?: ParsedLAS | null;
  wellId?: string;
  onSelectCurveForTrack?: (mnemonic: string, track: 1 | 2 | 3) => void;
  isFreeTier?: boolean;
  onUpgradeRequest?: () => void;
}

export function CurveInventoryTable({
  curveSummaries,
  parsedLAS,
  wellId,
  onSelectCurveForTrack,
  isFreeTier = false,
  onUpgradeRequest,
}: CurveInventoryTableProps) {
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});

  const toggleRow = (key: string) => {
    setExpandedRows((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs font-mono">
        <thead className="bg-wellqc-card border-b border-wellqc-border text-[11px] text-wellqc-muted uppercase">
          <tr>
            <th className="py-3 px-4">Raw Mnemonic</th>
            <th className="py-3 px-4">Standard Name</th>
            <th className="py-3 px-4">Description</th>
            <th className="py-3 px-4">Unit</th>
            <th className="py-3 px-4">Null Count / Total</th>
            <th className="py-3 px-4">Null %</th>
            <th className="py-3 px-4">Value Range (Min – Max)</th>
            <th className="py-3 px-4 text-center">Health Status</th>
            {onSelectCurveForTrack && <th className="py-3 px-4 text-center">Track Slot</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-wellqc-border/60">
          {curveSummaries.map((curve, idx) => {
            const rowKey = `${curve.mnemonic}-${idx}`;
            const curveMeta = parsedLAS?.curves.find((c) => c.mnemonic === curve.mnemonic);
            const isExpanded = Boolean(expandedRows[rowKey]);
            const anomalies = curve.anomalies || [];
            const hasAnomalies = anomalies.length > 0;
            const hasCritical =
              curve.status === "CRITICAL" ||
              anomalies.some((a) => String(a.severity).toUpperCase() === "CRITICAL");
            const hasWarning =
              curve.status === "POOR" ||
              anomalies.some((a) => String(a.severity).toUpperCase() === "WARNING");

            const rawDesc = (curve.description || curveMeta?.description || "").trim();
            const stdUpper = (curve.standardMnemonic || "").trim().toUpperCase();
            const isUnknownStd =
              !stdUpper ||
              stdUpper === "UNKNOWN" ||
              !(stdUpper in STANDARD_CURVES);

            const statusBadgeClass = hasCritical
              ? "bg-rose-500/15 text-rose-300 border-rose-500/40"
              : hasWarning
                ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                : curve.status === "GOOD"
                  ? "bg-cyan-500/15 text-cyan-300 border-cyan-500/40"
                  : "bg-emerald-500/15 text-emerald-300 border-emerald-500/40";

            return (
              <React.Fragment key={rowKey}>
                <tr className="hover:bg-wellqc-card/40 transition-colors">
                  <td className="py-3 px-4">
                    <div className="flex items-center space-x-2">
                      {hasAnomalies ? (
                        <button
                          type="button"
                          onClick={() => toggleRow(rowKey)}
                          className="p-0.5 rounded text-slate-400 hover:text-white cursor-pointer"
                          title="Toggle anomaly details"
                          aria-label={`Toggle anomalies for ${curve.mnemonic}`}
                          aria-expanded={isExpanded}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                          )}
                        </button>
                      ) : (
                        <span className="w-4 inline-block" aria-hidden="true" />
                      )}

                      {hasCritical ? (
                        <AlertOctagon className="w-3.5 h-3.5 text-rose-400 shrink-0" aria-hidden="true" />
                      ) : hasWarning ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                      )}

                      <span className="font-bold text-white">{curve.mnemonic}</span>
                    </div>
                  </td>

                  <td className="py-3 px-4">
                    {isUnknownStd ? (
                      <div className="flex items-center space-x-2">
                        <span className="text-slate-400 italic">Not standardised</span>
                        <Link
                          href={
                            wellId
                              ? `/standardisation?wellId=${encodeURIComponent(wellId)}`
                              : "/standardisation"
                          }
                          className="px-2 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 text-[10px] font-bold transition-colors"
                        >
                          Map curve
                        </Link>
                      </div>
                    ) : (
                      <span className="px-2 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 font-bold">
                        {curve.standardMnemonic}
                      </span>
                    )}
                  </td>

                  <td className="py-3 px-4 max-w-[240px]">
                    {rawDesc ? (
                      <span className="text-slate-200 truncate block" title={rawDesc}>
                        {rawDesc}
                      </span>
                    ) : (
                      <span className="text-slate-400 italic">No description in file</span>
                    )}
                  </td>

                  <td className="py-3 px-4 text-slate-300">{curve.unit || "—"}</td>

                  <td className="py-3 px-4 text-slate-300 whitespace-nowrap">
                    {(curve.nullCount || 0).toLocaleString()} /{" "}
                    {(curve.totalPoints || 0).toLocaleString()}
                  </td>

                  <td className="py-3 px-4 whitespace-nowrap">
                    <span
                      className={
                        curve.nullPercentage > 20
                          ? "text-rose-400 font-bold"
                          : curve.nullPercentage > 5
                            ? "text-amber-400"
                            : "text-emerald-400"
                      }
                    >
                      {(curve.nullPercentage || 0).toFixed(1)}%
                    </span>
                  </td>

                  <td className="py-3 px-4 text-slate-300 whitespace-nowrap">
                    {curve.minVal !== null &&
                    curve.minVal !== undefined &&
                    curve.maxVal !== null &&
                    curve.maxVal !== undefined
                      ? `${Number(curve.minVal).toFixed(2)} – ${Number(curve.maxVal).toFixed(2)}`
                      : "—"}
                  </td>

                  <td className="py-3 px-4 text-center whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded border text-[11px] font-bold ${statusBadgeClass}`}
                    >
                      <span>{curve.healthScore}/100</span>
                      <span className="text-[10px] opacity-85">{curve.status}</span>
                    </span>
                  </td>

                  {onSelectCurveForTrack && (
                    <td className="py-3 px-4 text-center whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        {([1, 2, 3] as const).map((slot) => (
                          <button
                            key={slot}
                            type="button"
                            onClick={() => {
                              if (isFreeTier && onUpgradeRequest) {
                                onUpgradeRequest();
                                return;
                              }
                              onSelectCurveForTrack(curve.mnemonic, slot);
                            }}
                            className="px-2 py-0.5 rounded bg-wellqc-card hover:bg-cyan-500/20 border border-wellqc-border text-[10px] text-slate-300 hover:text-cyan-300 cursor-pointer inline-flex items-center gap-0.5"
                            title={`Assign ${curve.mnemonic} to Track ${slot}`}
                          >
                            {isFreeTier && <Lock className="w-2.5 h-2.5 text-amber-400" aria-hidden="true" />}
                            <span>T{slot}</span>
                          </button>
                        ))}
                      </div>
                    </td>
                  )}
                </tr>

                {isExpanded && hasAnomalies && (
                  <tr className="bg-wellqc-dark/70">
                    <td colSpan={onSelectCurveForTrack ? 9 : 8} className="px-6 py-3">
                      <div className="space-y-1.5">
                        <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                          Flagged Anomalies on {curve.mnemonic} ({anomalies.length})
                        </div>
                        <div className="space-y-1 max-h-60 overflow-y-auto pr-1">
                          {anomalies.map((anom, aIdx) => {
                            const sev = String(anom.severity).toUpperCase();
                            return (
                              <div
                                key={`${rowKey}-anom-${aIdx}`}
                                className={`px-3 py-2 rounded-lg border text-[11px] flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                                  sev === "CRITICAL"
                                    ? "bg-rose-500/10 border-rose-500/30 text-rose-200"
                                    : sev === "WARNING"
                                      ? "bg-amber-500/10 border-amber-500/30 text-amber-200"
                                      : "bg-slate-800/50 border-slate-700/60 text-slate-300"
                                }`}
                              >
                                <div className="space-y-0.5">
                                  <div className="flex items-center gap-2">
                                    <span className="font-bold">{anomalyLabel(anom.anomalyType)}</span>
                                    <span className="text-[10px] opacity-80">
                                      Depth {anom.depthStart}
                                      {anom.depthEnd !== anom.depthStart ? ` – ${anom.depthEnd}` : ""}
                                    </span>
                                  </div>
                                  <p className="opacity-90">{anom.description}</p>
                                </div>
                                <span className="text-[10px] uppercase font-bold shrink-0">
                                  {sev}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
