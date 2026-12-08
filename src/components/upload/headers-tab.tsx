import { ParsedLAS } from "@/lib/las/parser";

export interface LASHeaderLine {
  mnemonic: string;
  unit: string;
  value: string;
  description: string;
}

export interface ParsedHeaderSections {
  wellLines: LASHeaderLine[];
  curveLines: LASHeaderLine[];
  wellMeta?: Record<string, string>;
}

interface HeadersTabProps {
  parsedLAS: ParsedLAS;
  headerSections?: ParsedHeaderSections | null;
  stepDepth?: number | null;
  nullValue?: number | null;
}

export function HeadersTab({
  parsedLAS,
  headerSections,
  stepDepth,
  nullValue,
}: HeadersTabProps) {
  const effectiveStep = stepDepth !== undefined && stepDepth !== null ? stepDepth : parsedLAS.wellInfo.step;
  const effectiveNull = nullValue !== undefined && nullValue !== null ? nullValue : parsedLAS.wellInfo.nullValue;
  const wellLines = headerSections?.wellLines || [];
  const curveLines = headerSections?.curveLines || [];

  return (
    <div className="p-5 space-y-6 font-mono">
      {/* Core Depth & Null Summary from Stored LASFile */}
      <div>
        <h4 className="text-xs font-bold text-white uppercase tracking-wider mb-3">
          Stored File Depth &amp; Null Parameters
        </h4>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="bg-wellqc-card/60 p-3 rounded-lg border border-wellqc-border">
            <span className="text-[10px] text-slate-400 uppercase block">Start Depth (STRT)</span>
            <span className="font-bold text-white">
              {parsedLAS.wellInfo.startDepth} {parsedLAS.wellInfo.depthUnit}
            </span>
          </div>
          <div className="bg-wellqc-card/60 p-3 rounded-lg border border-wellqc-border">
            <span className="text-[10px] text-slate-400 uppercase block">Stop Depth (STOP)</span>
            <span className="font-bold text-white">
              {parsedLAS.wellInfo.stopDepth} {parsedLAS.wellInfo.depthUnit}
            </span>
          </div>
          <div className="bg-wellqc-card/60 p-3 rounded-lg border border-wellqc-border">
            <span className="text-[10px] text-slate-400 uppercase block">Sampling Step (STEP)</span>
            <span className="font-bold text-white">
              {effectiveStep !== undefined && effectiveStep !== null
                ? `${effectiveStep} ${parsedLAS.wellInfo.depthUnit}`
                : "Not in file"}
            </span>
          </div>
          <div className="bg-wellqc-card/60 p-3 rounded-lg border border-wellqc-border">
            <span className="text-[10px] text-slate-400 uppercase block">Null Value (NULL)</span>
            <span className="font-bold text-white">
              {effectiveNull !== undefined && effectiveNull !== null
                ? Number(effectiveNull).toLocaleString()
                : "Not in file"}
            </span>
          </div>
        </div>
      </div>

      {/* ~WELL Section (Item 31 — every stored header line, zero invented fields) */}
      <div>
        <h4 className="text-xs font-bold text-white uppercase tracking-wider mb-3">
          ~WELL Information Section ({wellLines.length > 0 ? wellLines.length : "Parsed"} lines)
        </h4>
        {wellLines.length > 0 ? (
          <div className="overflow-x-auto border border-wellqc-border rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-wellqc-card text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="py-2 px-3">Mnemonic</th>
                  <th className="py-2 px-3">Unit</th>
                  <th className="py-2 px-3">Value</th>
                  <th className="py-2 px-3">Description</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-wellqc-border/60">
                {wellLines.map((line, idx) => (
                  <tr key={`${line.mnemonic}-${idx}`} className="hover:bg-wellqc-card/30">
                    <td className="py-2 px-3 font-bold text-cyan-300">{line.mnemonic}</td>
                    <td className="py-2 px-3 text-slate-400">{line.unit || "—"}</td>
                    <td className="py-2 px-3">
                      {line.value ? (
                        <span className="text-white font-semibold">{line.value}</span>
                      ) : (
                        <span className="text-slate-400 italic">Not in file</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-slate-400">{line.description || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 text-xs">
            {[
              { label: "Well Name (WELL)", val: parsedLAS.wellInfo.wellName },
              { label: "Operating Company (COMP)", val: parsedLAS.wellInfo.company },
              { label: "Field Name (FLD)", val: parsedLAS.wellInfo.field },
              { label: "API / UWI", val: parsedLAS.wellInfo.apiUwi },
            ].map((item) => (
              <div key={item.label} className="bg-wellqc-card/60 p-3 rounded-lg border border-wellqc-border">
                <span className="text-[10px] text-slate-400 uppercase block">{item.label}</span>
                {item.val ? (
                  <span className="font-bold text-white truncate block">{item.val}</span>
                ) : (
                  <span className="text-slate-400 italic block">Not in file</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ~CURVE Section (Item 32 — DEPT + log curves as written in the file) */}
      <div>
        <h4 className="text-xs font-bold text-white uppercase tracking-wider mb-3">
          ~CURVE Section (
          {curveLines.length > 0
            ? `depth + ${Math.max(0, curveLines.length - 1)} curves`
            : `${parsedLAS.curves.length} log curves`}
          )
        </h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 text-xs">
          {(curveLines.length > 0
            ? curveLines
            : parsedLAS.curves.map((c) => ({
                mnemonic: c.mnemonic,
                unit: c.unit,
                value: "",
                description: c.description,
              }))
          ).map((curve, idx) => (
            <div
              key={`${curve.mnemonic}-${idx}`}
              className="bg-wellqc-card/40 p-2.5 rounded-lg border border-wellqc-border flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <span className="font-bold text-cyan-300">{curve.mnemonic}</span>
                <span className="text-[10px] text-slate-400 block truncate">
                  {curve.description || "No description in file"}
                </span>
              </div>
              <span className="px-2 py-0.5 rounded text-[10px] bg-wellqc-panel border border-wellqc-border text-slate-300 shrink-0">
                {curve.unit || "—"}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
