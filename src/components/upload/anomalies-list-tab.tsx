"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Search,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { QualityAnomaly } from "@/lib/las/quality-engine";
import { anomalyLabel } from "@/lib/anomaly-labels";

interface AnomaliesListTabProps {
  anomalies: QualityAnomaly[];
  wellId?: string;
  onShowInLog?: (depth: number, curveMnemonic?: string) => void;
}

const SEVERITY_ORDER: Record<string, number> = {
  CRITICAL: 0,
  WARNING: 1,
  MODERATE: 1,
  INFO: 2,
};

function severityRank(sev?: string): number {
  return SEVERITY_ORDER[(sev || "INFO").toUpperCase()] ?? 2;
}

export function AnomaliesListTab({ anomalies, wellId, onShowInLog }: AnomaliesListTabProps) {
  const [severityFilter, setSeverityFilter] = useState<"ALL" | "CRITICAL" | "WARNING" | "INFO">("ALL");
  const [curveFilter, setCurveFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [openTypes, setOpenTypes] = useState<Record<string, boolean>>({});
  const [openCurves, setOpenCurves] = useState<Record<string, boolean>>({});

  const availableCurves = useMemo(() => {
    const set = new Set<string>();
    for (const a of anomalies) {
      if (a.curveMnemonic) set.add(a.curveMnemonic);
    }
    return Array.from(set).sort();
  }, [anomalies]);

  const countsBySeverity = useMemo(() => {
    let critical = 0;
    let warning = 0;
    let info = 0;
    for (const a of anomalies) {
      const s = String(a.severity || "INFO").toUpperCase();
      if (s === "CRITICAL") critical++;
      else if (s === "WARNING" || s === "MODERATE") warning++;
      else info++;
    }
    return { critical, warning, info };
  }, [anomalies]);

  const isFiltered =
    severityFilter !== "ALL" || curveFilter !== "ALL" || searchQuery.trim().length > 0;

  const filteredAnomalies = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return anomalies.filter((a) => {
      const sev = String(a.severity || "INFO").toUpperCase();
      if (severityFilter === "CRITICAL" && sev !== "CRITICAL") return false;
      if (severityFilter === "WARNING" && sev !== "WARNING" && sev !== "MODERATE") return false;
      if (severityFilter === "INFO" && (sev === "CRITICAL" || sev === "WARNING" || sev === "MODERATE")) return false;
      if (curveFilter !== "ALL" && a.curveMnemonic !== curveFilter) return false;
      if (q) {
        const hay = `${a.curveMnemonic} ${a.anomalyType} ${anomalyLabel(a.anomalyType)} ${a.depthStart} ${a.depthEnd} ${a.description} ${a.suggestedCorrection}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [anomalies, severityFilter, curveFilter, searchQuery]);

  // Group into 3 levels: Anomaly Type -> Curve -> Full Table of Anomalies
  const grouped = useMemo(() => {
    const typeMap = new Map<
      string,
      {
        type: string;
        label: string;
        topSeverity: string;
        total: number;
        curves: Map<string, QualityAnomaly[]>;
      }
    >();

    for (const a of filteredAnomalies) {
      const typeKey = String(a.anomalyType || "OTHER");
      const sev = String(a.severity || "INFO").toUpperCase();
      let entry = typeMap.get(typeKey);
      if (!entry) {
        entry = {
          type: typeKey,
          label: anomalyLabel(typeKey),
          topSeverity: sev,
          total: 0,
          curves: new Map(),
        };
        typeMap.set(typeKey, entry);
      }
      if (severityRank(sev) < severityRank(entry.topSeverity)) {
        entry.topSeverity = sev;
      }
      entry.total += 1;
      const curveKey = a.curveMnemonic || "WELL";
      const list = entry.curves.get(curveKey) || [];
      list.push(a);
      entry.curves.set(curveKey, list);
    }

    return Array.from(typeMap.values()).sort((a, b) => {
      const diff = severityRank(a.topSeverity) - severityRank(b.topSeverity);
      if (diff !== 0) return diff;
      return b.total - a.total;
    });
  }, [filteredAnomalies]);

  const isTypeOpen = (typeKey: string, topSeverity: string): boolean => {
    if (isFiltered) return true;
    if (typeKey in openTypes) return openTypes[typeKey];
    // Critical types start open by default; INFO types start closed
    return topSeverity === "CRITICAL";
  };

  const isCurveOpen = (curveCompositeKey: string, topSeverity: string): boolean => {
    if (isFiltered) return true;
    if (curveCompositeKey in openCurves) return openCurves[curveCompositeKey];
    return topSeverity === "CRITICAL";
  };

  const handleExpandAll = () => {
    const nextTypes: Record<string, boolean> = {};
    const nextCurves: Record<string, boolean> = {};
    for (const grp of grouped) {
      nextTypes[grp.type] = true;
      for (const curveKey of grp.curves.keys()) {
        nextCurves[`${grp.type}::${curveKey}`] = true;
      }
    }
    setOpenTypes(nextTypes);
    setOpenCurves(nextCurves);
  };

  const handleCollapseAll = () => {
    const nextTypes: Record<string, boolean> = {};
    const nextCurves: Record<string, boolean> = {};
    for (const grp of grouped) {
      nextTypes[grp.type] = false;
      for (const curveKey of grp.curves.keys()) {
        nextCurves[`${grp.type}::${curveKey}`] = false;
      }
    }
    setOpenTypes(nextTypes);
    setOpenCurves(nextCurves);
  };

  if (anomalies.length === 0) {
    return (
      <div className="text-center py-8 space-y-2">
        <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" aria-hidden="true" />
        <h4 className="text-sm font-bold text-white font-mono">Zero Petrophysical Anomalies Flagged</h4>
        <p className="text-xs text-wellqc-muted font-mono">
          This well log passed all depth sequencing, null threshold, spike, and physical limits checks.
        </p>
      </div>
    );
  }

  return (
    <div className="p-5 space-y-4 font-mono">
      {/* QA Engine Action Callout Banner */}
      <div className="p-3.5 rounded-xl bg-purple-500/10 border border-purple-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="w-5 h-5 text-purple-400 shrink-0" aria-hidden="true" />
          <div className="space-y-0.5">
            <span className="text-xs font-bold text-white">
              {anomalies.length.toLocaleString()} Wireline Anomalies Detected
            </span>
            <p className="text-[11px] text-purple-200/80">
              Execute user-approved despiking, physical-limit clamping, and duplicate-depth repairs in the interactive QA Engine.
            </p>
          </div>
        </div>

        <Link
          href={wellId ? `/qa-engine?wellId=${encodeURIComponent(wellId)}` : "/qa-engine"}
          className="px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-md shrink-0"
        >
          <Sparkles className="w-3.5 h-3.5 text-purple-200" aria-hidden="true" />
          <span>Clean in QA Engine</span>
          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
        </Link>
      </div>

      {/* Top Filter & Search Bar (Item 28) */}
      <div className="p-3 rounded-xl bg-wellqc-card border border-wellqc-border flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "ALL", label: `All (${anomalies.length.toLocaleString()})` },
              { id: "CRITICAL", label: `Critical (${countsBySeverity.critical.toLocaleString()})` },
              { id: "WARNING", label: `Warning (${countsBySeverity.warning.toLocaleString()})` },
              { id: "INFO", label: `Info (${countsBySeverity.info.toLocaleString()})` },
            ] as const
          ).map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setSeverityFilter(chip.id)}
              aria-pressed={severityFilter === chip.id}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                severityFilter === chip.id
                  ? chip.id === "CRITICAL"
                    ? "bg-rose-500/25 border-rose-500/50 text-rose-200"
                    : chip.id === "WARNING"
                      ? "bg-amber-500/25 border-amber-500/50 text-amber-200"
                      : "bg-cyan-500/20 border-cyan-500/50 text-cyan-200"
                  : "bg-wellqc-panel border-wellqc-border text-slate-300 hover:text-white"
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search depth (e.g. 4008.5) or text..."
              aria-label="Search anomalies by depth or text"
              className="w-full bg-wellqc-panel border border-wellqc-border rounded-lg pl-8 pr-2.5 py-1 text-[11px] text-white placeholder:text-slate-400 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <select
            value={curveFilter}
            onChange={(e) => setCurveFilter(e.target.value)}
            aria-label="Filter anomalies by curve"
            className="bg-wellqc-panel border border-wellqc-border rounded-lg px-2 py-1 text-[11px] text-slate-200 focus:outline-none focus:border-cyan-500"
          >
            <option value="ALL">All Curves</option>
            {availableCurves.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleExpandAll}
            className="px-2 py-1 rounded-lg bg-wellqc-panel border border-wellqc-border text-[11px] text-slate-300 hover:text-white cursor-pointer"
          >
            Expand all
          </button>
          <button
            type="button"
            onClick={handleCollapseAll}
            className="px-2 py-1 rounded-lg bg-wellqc-panel border border-wellqc-border text-[11px] text-slate-300 hover:text-white cursor-pointer"
          >
            Collapse all
          </button>
        </div>
      </div>

      {isFiltered && (
        <div className="text-[11px] text-cyan-300 font-bold">
          Showing {filteredAnomalies.length.toLocaleString()} of {anomalies.length.toLocaleString()} anomalies
        </div>
      )}

      {grouped.length === 0 ? (
        <div className="p-8 text-center text-xs text-slate-400 border border-wellqc-border rounded-xl">
          No anomalies match your current filters.
        </div>
      ) : (
        <div className="space-y-3">
          {grouped.map((grp) => {
            const typeOpen = isTypeOpen(grp.type, grp.topSeverity);
            const curveEntries = Array.from(grp.curves.entries()).sort((a, b) => b[1].length - a[1].length);
            const curveSummaryStr = curveEntries.map(([c, list]) => `${c} ${list.length}`).join(", ");
            const sevColor =
              grp.topSeverity === "CRITICAL"
                ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                : grp.topSeverity === "WARNING" || grp.topSeverity === "MODERATE"
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                  : "border-slate-700 bg-wellqc-card text-slate-200";

            return (
              <div key={grp.type} className={`rounded-xl border overflow-hidden ${sevColor}`}>
                {/* Level 1: Anomaly Type Header */}
                <button
                  type="button"
                  onClick={() => setOpenTypes((prev) => ({ ...prev, [grp.type]: !typeOpen }))}
                  aria-expanded={typeOpen}
                  className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer hover:bg-white/5 transition-colors"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {typeOpen ? (
                      <ChevronDown className="w-4 h-4 shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                    )}
                    <span className="font-bold text-white">{grp.label}</span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase border border-current/30">
                      {grp.topSeverity}
                    </span>
                    <span className="text-[11px] opacity-90">
                      {grp.total.toLocaleString()} {grp.total === 1 ? "anomaly" : "anomalies"} on{" "}
                      {curveEntries.length} {curveEntries.length === 1 ? "curve" : "curves"} ({curveSummaryStr})
                    </span>
                  </div>
                </button>

                {/* Level 2: Per-Curve Drop-Downs */}
                {typeOpen && (
                  <div className="bg-wellqc-dark/70 divide-y divide-wellqc-border/60 border-t border-wellqc-border/60">
                    {curveEntries.map(([curveKey, list]) => {
                      const compositeKey = `${grp.type}::${curveKey}`;
                      const curveOpen = isCurveOpen(compositeKey, grp.topSeverity);
                      const minD = Math.min(...list.map((x) => x.depthStart));
                      const maxD = Math.max(...list.map((x) => x.depthEnd));

                      return (
                        <div key={compositeKey}>
                          <button
                            type="button"
                            onClick={() =>
                              setOpenCurves((prev) => ({ ...prev, [compositeKey]: !curveOpen }))
                            }
                            aria-expanded={curveOpen}
                            className="w-full px-5 py-2.5 flex items-center justify-between text-xs hover:bg-wellqc-card/50 transition-colors cursor-pointer"
                          >
                            <div className="flex items-center gap-2">
                              {curveOpen ? (
                                <ChevronDown className="w-3.5 h-3.5 text-cyan-400" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                              )}
                              <span className="font-bold text-cyan-300">{curveKey}</span>
                              <span className="text-slate-400">
                                ({list.length.toLocaleString()} &bull; Depth {minD} – {maxD})
                              </span>
                            </div>
                          </button>

                          {/* Level 3: Full Unpaged Table of Every Anomaly */}
                          {curveOpen && (
                            <div className="overflow-x-auto px-4 pb-3">
                              <table className="w-full text-left text-[11px] border border-wellqc-border/70 rounded-lg overflow-hidden">
                                <thead className="bg-wellqc-card text-slate-400 uppercase text-[10px]">
                                  <tr>
                                    <th className="py-2 px-2.5 w-10">#</th>
                                    <th className="py-2 px-2.5 whitespace-nowrap">Depth</th>
                                    <th className="py-2 px-2.5">Severity</th>
                                    <th className="py-2 px-2.5">What Was Found</th>
                                    <th className="py-2 px-2.5">Suggested Fix</th>
                                    {onShowInLog && <th className="py-2 px-2.5 text-right">Log</th>}
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-wellqc-border/40 bg-wellqc-panel/60">
                                  {list.map((item, idx) => (
                                    <tr key={`${compositeKey}-${idx}`} className="hover:bg-wellqc-card/40">
                                      <td className="py-2 px-2.5 text-slate-400">{idx + 1}</td>
                                      <td className="py-2 px-2.5 text-white whitespace-nowrap">
                                        {item.depthStart}
                                        {item.depthEnd !== item.depthStart ? ` – ${item.depthEnd}` : ""}
                                      </td>
                                      <td className="py-2 px-2.5">
                                        <span className="uppercase text-[10px] font-bold">
                                          {String(item.severity)}
                                        </span>
                                      </td>
                                      <td className="py-2 px-2.5 text-slate-200">{item.description}</td>
                                      <td className="py-2 px-2.5 text-slate-400">
                                        {item.suggestedCorrection}
                                      </td>
                                      {onShowInLog && (
                                        <td className="py-2 px-2.5 text-right whitespace-nowrap">
                                          <button
                                            type="button"
                                            onClick={() => onShowInLog(item.depthStart, item.curveMnemonic)}
                                            className="px-2 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                          >
                                            <Crosshair className="w-3 h-3" aria-hidden="true" />
                                            <span>Show in log</span>
                                          </button>
                                        </td>
                                      )}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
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
  );
}
