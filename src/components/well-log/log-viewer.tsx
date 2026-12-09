"use client";

import React, { useState, useMemo, useRef, useCallback, useEffect } from "react";
import dynamic from "next/dynamic";
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  LineChart,
  Columns,
  Table,
  SlidersHorizontal,
  ChevronDown,
  Check,
  Search,
  X,
  Crosshair,
  AlertTriangle,
  CheckCircle2,
  Activity,
  Box,
} from "lucide-react";
import { WellLogDataTable } from "./log-data-table";
import { STANDARD_CURVES, standardiseMnemonic } from "@/lib/las/standardiser";
import { anomalyLabel } from "@/lib/anomaly-labels";

const Borehole3DViewer = dynamic(
  () => import("./borehole-3d-viewer").then((mod) => mod.Borehole3DViewer),
  {
    ssr: false,
    loading: () => (
      <div className="min-h-[540px] bg-wellqc-card border border-wellqc-border rounded-2xl flex flex-col items-center justify-center space-y-3 font-mono text-xs text-slate-400">
        <div className="w-8 h-8 rounded-full border-2 border-cyan-400 border-t-transparent animate-spin" />
        <span>Initializing 3D WebGL Borehole Engine...</span>
      </div>
    ),
  }
);

interface CustomCurveScale {
  minVal: number;
  maxVal: number;
  isLogScale: boolean;
}

interface LogViewerProps {
  wellId?: string;
  wellName: string;
  depthUnit: string;
  startDepth: number;
  stopDepth: number;
  stepDepth?: number | null;
  nullValue?: number | null;
  nullIntervals?: Record<string, Array<{ depthStart: number; depthEnd: number; count: number }>>;
  headerMeta?: Record<string, string>;
  curveInfo?: Array<{
    mnemonic: string;
    standardMnemonic: string;
    unit: string;
    description: string;
    label: string;
  }>;
  curvesData: {
    depth: number[];
    curves: Record<string, number[]>;
  };
  anomalies?: {
    depthStart: number;
    depthEnd: number;
    curveMnemonic: string;
    anomalyType: string;
    severity: string;
    description: string;
  }[];
  initialLayoutMode?: "GRAPH" | "SPLIT" | "TABLE" | "VIEW_3D";
  initialViewMode?: "CLASSIC_PAPER" | "DARK_MODERN";
  layoutMode?: "GRAPH" | "SPLIT" | "TABLE" | "VIEW_3D";
  onLayoutModeChange?: (mode: "GRAPH" | "SPLIT" | "TABLE" | "VIEW_3D") => void;
  initialSelectedCurves?: string[];
  initialTargetDepth?: { depth: number; at: number } | null;
  isFreeTier?: boolean;
  onUpgradeRequest?: () => void;
}

interface CurveMeta {
  key: string;
  mnemonic: string;
  standardMnemonic: string;
  label: string;
  name: string;
  description: string;
  unit: string;
  category: string;
  minVal: number;
  maxVal: number;
  defaultMinVal: number;
  defaultMaxVal: number;
  defaultIsLogScale: boolean;
  isLogScale: boolean;
  isCustomScale: boolean;
  colorDark: string;
  colorPaper: string;
  ticks: number[];
}

// Fixed-height scroll viewport for the graphical log pane. Instead of
// laying the entire multi-thousand-px log out in the page at once, the
// pane scrolls internally and only the visible depth window (+ overscan)
// is rendered as real DOM/SVG nodes. This is the main perf/memory fix
// for files with >10,000 depth samples.
const VIEWPORT_HEIGHT = 720; // px, visible pane height
const OVERSCAN_PX = 400; // px, extra rendered above/below the visible window

// Curated petrophysical color palettes for dark modern and classic paper modes
const DEFAULT_CURVE_PALETTE = [
  { dark: "#10b981", paper: "#15803d" }, // Green (GR)
  { dark: "#ef4444", paper: "#dc2626" }, // Red (RT)
  { dark: "#06b6d4", paper: "#1d4ed8" }, // Cyan (DT)
  { dark: "#f59e0b", paper: "#b45309" }, // Amber (RHOB)
  { dark: "#3b82f6", paper: "#1e40af" }, // Royal Blue (NPHI)
  { dark: "#8b5cf6", paper: "#6d28d9" }, // Violet (CALI)
  { dark: "#ec4899", paper: "#be185d" }, // Pink (SP)
  { dark: "#14b8a6", paper: "#0f766e" }, // Teal (PEF)
  { dark: "#f97316", paper: "#c2410c" }, // Orange
  { dark: "#a855f7", paper: "#7e22ce" }, // Purple
  { dark: "#84cc16", paper: "#4d7c0f" }, // Lime
  { dark: "#e11d48", paper: "#9f1239" }, // Rose
];

function getCurveColor(category: string, standardMnemonic: string, index: number) {
  const m = standardMnemonic.toUpperCase();
  if (m === "GR" || category === "GAMMA") return { dark: "#10b981", paper: "#15803d" };
  if (m === "RT" || category === "RESISTIVITY") return { dark: "#ef4444", paper: "#dc2626" };
  if (m === "DT" || category === "SONIC") return { dark: "#06b6d4", paper: "#1d4ed8" };
  if (m === "RHOB" || category === "DENSITY") return { dark: "#f59e0b", paper: "#b45309" };
  if (m === "NPHI" || category === "POROSITY") return { dark: "#3b82f6", paper: "#1e40af" };
  if (m === "CALI" || category === "CALIPER") return { dark: "#8b5cf6", paper: "#6d28d9" };
  if (m === "SP" || category === "POTENTIAL") return { dark: "#ec4899", paper: "#be185d" };
  if (m === "PEF") return { dark: "#14b8a6", paper: "#0f766e" };
  return DEFAULT_CURVE_PALETTE[index % DEFAULT_CURVE_PALETTE.length];
}

// Item 22: Count a value as missing ONLY if blank, NaN, or equal to the file's declared NULL value.
// Never use fixed -999.25 / -9999 / -999 checks so real negative values (e.g. SP -1,050.5) draw intact.
export function isMissingValue(val: number | null | undefined, fileNullValue?: number | null): boolean {
  if (val === null || val === undefined || typeof val !== "number" || Number.isNaN(val) || !Number.isFinite(val)) {
    return true;
  }
  if (fileNullValue !== null && fileNullValue !== undefined && Number.isFinite(fileNullValue)) {
    return Math.abs(val - fileNullValue) < 1e-6;
  }
  return false;
}

// Compute statistics and extents from valid, non-missing curve series values
function computeSeriesExtents(
  series: (number | null | undefined)[],
  fileNullValue?: number | null
): { min: number; max: number; hasData: boolean } {
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (let i = 0; i < series.length; i++) {
    const v = series[i];
    if (!isMissingValue(v, fileNullValue)) {
      const num = v as number;
      if (num < min) min = num;
      if (num > max) max = num;
      count++;
    }
  }
  if (count === 0 || !isFinite(min) || !isFinite(max)) {
    return { min: 0, max: 100, hasData: false };
  }
  return { min, max, hasData: true };
}

// Show every curve in the file by default in the file's ~CURVE order (Item 40)
function getDefaultSelectedCurves(available: string[]): string[] {
  return [...available];
}

// Legacy export kept for backwards compatibility
export function isNullOrGap(val: number | null | undefined, fileNullValue?: number | null): boolean {
  return isMissingValue(val, fileNullValue);
}

// Binary search with nearest-neighbor snapping for accurate depth coordinate mapping
function findDepthIndex(target: number, arr: number[]): number {
  if (arr.length === 0) return 0;
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(arr[lo - 1] - target) < Math.abs(arr[lo] - target)) {
    return lo - 1;
  }
  return lo;
}

export function WellLogViewer({
  wellId,
  wellName,
  depthUnit,
  startDepth,
  stopDepth,
  stepDepth = null,
  nullValue = null,
  nullIntervals,
  headerMeta,
  curveInfo,
  curvesData,
  anomalies = [],
  initialLayoutMode = "GRAPH",
  initialViewMode = "CLASSIC_PAPER",
  layoutMode: externalLayoutMode,
  onLayoutModeChange,
  initialSelectedCurves,
  initialTargetDepth = null,
  isFreeTier: _isFreeTier = false,
  onUpgradeRequest: _onUpgradeRequest,
}: LogViewerProps) {
  const [internalLayoutMode, setInternalLayoutMode] = useState<"GRAPH" | "SPLIT" | "TABLE" | "VIEW_3D">(
    externalLayoutMode || initialLayoutMode
  );
  const [viewMode] = useState<"CLASSIC_PAPER" | "DARK_MODERN">(initialViewMode);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [selectedDepth, setSelectedDepth] = useState<number | null>(
    initialTargetDepth?.depth ?? null
  );
  const [scrollTop, setScrollTop] = useState(0);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  // Custom user scales per well & curve persisted in browser storage (Item 21)
  const scaleStorageKey = wellId ? `wellqc:scales:${wellId}` : `wellqc:scales:${wellName}`;
  const [customScales, setCustomScales] = useState<Record<string, CustomCurveScale>>(() => {
    if (typeof window === "undefined") return {};
    try {
      const raw = localStorage.getItem(scaleStorageKey);
      return raw ? (JSON.parse(raw) as Record<string, CustomCurveScale>) : {};
    } catch {
      return {};
    }
  });
  const [editingScaleKey, setEditingScaleKey] = useState<string | null>(null);
  const [scaleDraftLeft, setScaleDraftLeft] = useState("");
  const [scaleDraftRight, setScaleDraftRight] = useState("");
  const [scaleDraftLog, setScaleDraftLog] = useState(false);
  const [scaleDraftError, setScaleDraftError] = useState("");

  // Live Wireline Hover & Depth Inspection State
  const [hoverDepth, setHoverDepth] = useState<number | null>(null);
  const [hoverSampleIdx, setHoverSampleIdx] = useState<number | null>(null);
  const [hoverClientPos, setHoverClientPos] = useState<{ x: number; y: number } | null>(null);
  const [hoverTrackKey, setHoverTrackKey] = useState<string | null>(null);
  const [isHovering, setIsHovering] = useState<boolean>(false);

  // Dropdown selector state
  const [isTrackDropdownOpen, setIsTrackDropdownOpen] = useState(false);
  const [curveSearchQuery, setCurveSearchQuery] = useState("");
  const [dropdownAlign, setDropdownAlign] = useState<"left" | "right">("left");
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Determine optimal dropdown alignment based on screen boundaries
  useEffect(() => {
    if (isTrackDropdownOpen && dropdownRef.current) {
      const rect = dropdownRef.current.getBoundingClientRect();
      const popupWidth = 384;
      // If expanding to the right would overflow the screen and there's sufficient room on the left
      if (rect.left + popupWidth > window.innerWidth - 16 && rect.right >= popupWidth) {
        setDropdownAlign("right");
      } else {
        setDropdownAlign("left");
      }
    }
  }, [isTrackDropdownOpen]);

  // Close dropdown on click or touch outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent | TouchEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsTrackDropdownOpen(false);
      }
    }
    if (isTrackDropdownOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("touchstart", handleClickOutside, { passive: true });
      return () => {
        document.removeEventListener("mousedown", handleClickOutside);
        document.removeEventListener("touchstart", handleClickOutside);
      };
    }
  }, [isTrackDropdownOpen]);

  const scrollRafRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  const handleTrackScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      setScrollTop(top);
      scrollRafRef.current = null;
    });
  }, []);

  const layoutMode = externalLayoutMode !== undefined ? externalLayoutMode : internalLayoutMode;

  const handleLayoutModeChange = (mode: "GRAPH" | "SPLIT" | "TABLE" | "VIEW_3D") => {
    setInternalLayoutMode(mode);
    onLayoutModeChange?.(mode);
  };

  const depthArr = useMemo(() => curvesData.depth || [], [curvesData.depth]);
  const totalPoints = depthArr.length;

  // All valid curve channels excluding depth indicators
  const allCurveKeys = useMemo(() => {
    return Object.keys(curvesData.curves || {}).filter(
      (k) => !["DEPTH", "DEPT", "MD", "INDEX"].includes(k.trim().toUpperCase())
    );
  }, [curvesData.curves]);

  // User custom curve selection override; when null, automatically resolves to smart default
  const [userSelectedCurves, setUserSelectedCurves] = useState<string[] | null>(
    initialSelectedCurves && initialSelectedCurves.length > 0 ? initialSelectedCurves : null
  );

  // Item 55: Always preserve the file's ~CURVE order regardless of ticking order
  const selectedCurveKeys = useMemo(() => {
    if (userSelectedCurves !== null) {
      if (userSelectedCurves.length === 0) return [];
      const selectedSet = new Set(userSelectedCurves);
      const ordered = allCurveKeys.filter((k) => selectedSet.has(k));
      if (ordered.length > 0) return ordered;
    }
    return getDefaultSelectedCurves(allCurveKeys);
  }, [userSelectedCurves, allCurveKeys]);

  const curveInfoMap = useMemo(() => {
    const m: Record<string, NonNullable<LogViewerProps["curveInfo"]>[number]> = {};
    for (const ci of curveInfo || []) {
      m[ci.mnemonic] = ci;
      m[ci.mnemonic.toUpperCase()] = ci;
    }
    return m;
  }, [curveInfo]);

  // Item 21 & 53: Dictionary scales from STANDARD_CURVES; log scale ONLY for resistivity or unrecognised curves
  const curveMetaMap = useMemo(() => {
    const map: Record<string, CurveMeta> = {};
    allCurveKeys.forEach((key, index) => {
      const ci = curveInfoMap[key] || curveInfoMap[key.toUpperCase()];
      const std = standardiseMnemonic(key, ci?.unit);
      const stdKey = (ci?.standardMnemonic && ci.standardMnemonic !== "UNKNOWN" ? ci.standardMnemonic : std.standardMnemonic).toUpperCase();
      const stdDef = STANDARD_CURVES[stdKey];
      const series = curvesData.curves[key] || [];
      const ext = computeSeriesExtents(series, nullValue);

      const isKnownCurve = Boolean(stdDef);
      const isKnownResistivity =
        stdKey === "RT" ||
        stdKey === "RM" ||
        stdKey === "RXO" ||
        stdKey === "MSFL" ||
        stdKey === "LLS" ||
        stdDef?.category === "RESISTIVITY" ||
        std.category === "RESISTIVITY";

      let defaultMinVal = 0;
      let defaultMaxVal = 100;
      let defaultIsLogScale = false;

      if (isKnownResistivity) {
        defaultMinVal = 0.2;
        defaultMaxVal = 2000;
        defaultIsLogScale = true;
      } else if (isKnownCurve && stdDef) {
        defaultMinVal = stdDef.minPhysical;
        defaultMaxVal = stdDef.maxPhysical;
        defaultIsLogScale = false;
      } else if (ext.hasData) {
        // Unrecognised curve: fit to its own readings; log scale only if spread >= 100 and strictly positive
        defaultIsLogScale = ext.min > 0 && ext.max / ext.min >= 100;
        defaultMinVal = defaultIsLogScale ? Math.max(0.01, ext.min) : Math.floor(ext.min * 100) / 100;
        defaultMaxVal = Math.ceil(ext.max * 100) / 100;
        if (defaultMinVal === defaultMaxVal) defaultMaxVal = defaultMinVal + 10;
      }

      const custom = customScales[key];
      const minVal = custom ? custom.minVal : defaultMinVal;
      const maxVal = custom ? custom.maxVal : defaultMaxVal;
      const isLogScale = custom ? custom.isLogScale : defaultIsLogScale;

      const colors = getCurveColor(stdDef?.category || std.category, stdKey, index);
      const displayLabel =
        ci?.label ||
        (isKnownCurve && stdKey !== key.toUpperCase() ? `${key} (${stdKey})` : key);

      map[key] = {
        key,
        mnemonic: key,
        standardMnemonic: isKnownCurve ? stdKey : "UNKNOWN",
        label: displayLabel,
        name: ci?.description || std.matchedName || key,
        description: ci?.description || "",
        unit: ci?.unit || stdDef?.standardUnit || std.standardUnit || "",
        category: stdDef?.category || std.category,
        minVal,
        maxVal,
        defaultMinVal,
        defaultMaxVal,
        defaultIsLogScale,
        isLogScale,
        isCustomScale: Boolean(custom),
        colorDark: colors.dark,
        colorPaper: colors.paper,
        ticks: [minVal, maxVal],
      };
    });
    return map;
  }, [allCurveKeys, curvesData.curves, curveInfoMap, nullValue, customScales]);

  const openScaleEditor = (key: string) => {
    const meta = curveMetaMap[key];
    if (!meta) return;
    setEditingScaleKey(key);
    setScaleDraftLeft(String(meta.minVal));
    setScaleDraftRight(String(meta.maxVal));
    setScaleDraftLog(meta.isLogScale);
    setScaleDraftError("");
  };

  const applyCustomScale = (key: string) => {
    const left = Number(scaleDraftLeft.trim());
    const right = Number(scaleDraftRight.trim());
    if (!scaleDraftLeft.trim() || !scaleDraftRight.trim() || Number.isNaN(left) || Number.isNaN(right)) {
      setScaleDraftError("Enter valid numbers for both ends.");
      return;
    }
    if (left === right) {
      setScaleDraftError("Left and right ends must be different.");
      return;
    }
    if (scaleDraftLog && (left <= 0 || right <= 0)) {
      setScaleDraftError("A log scale needs both ends above 0.");
      return;
    }
    const next = {
      ...customScales,
      [key]: { minVal: left, maxVal: right, isLogScale: scaleDraftLog },
    };
    setCustomScales(next);
    try {
      localStorage.setItem(scaleStorageKey, JSON.stringify(next));
    } catch {}
    setEditingScaleKey(null);
    setScaleDraftError("");
  };

  const resetCustomScale = (key: string) => {
    const next = { ...customScales };
    delete next[key];
    setCustomScales(next);
    try {
      localStorage.setItem(scaleStorageKey, JSON.stringify(next));
    } catch {}
    setEditingScaleKey(null);
    setScaleDraftError("");
  };

  // Item 22: Missing intervals from server nullIntervals (full raw file) or fallback scan with isMissingValue
  const getMissingGaps = useCallback(
    (key: string, series: (number | null | undefined)[]) => {
      const serverIntervals = nullIntervals?.[key];
      if (Array.isArray(serverIntervals) && serverIntervals.length > 0) {
        return serverIntervals.map((iv) => ({
          startDepth: iv.depthStart,
          endDepth: iv.depthEnd,
          count: iv.count,
        }));
      }
      const gaps: { startDepth: number; endDepth: number; count: number }[] = [];
      let inGap = false;
      let startIdx = -1;

      for (let i = 0; i <= series.length; i++) {
        const isNull = i === series.length || isMissingValue(series[i], nullValue);
        if (isNull && !inGap && i < series.length) {
          inGap = true;
          startIdx = i;
        } else if (!isNull && inGap) {
          inGap = false;
          gaps.push({
            startDepth: depthArr[startIdx],
            endDepth: depthArr[i - 1],
            count: i - startIdx,
          });
        }
      }
      return gaps;
    },
    [depthArr, nullIntervals, nullValue]
  );

  // Item 21: Map curve value to SVG X (0..100), supporting reversed scales (min > max draws high-to-low)
  const mapValueToX = (
    val: number,
    min: number,
    max: number,
    trackWidth: number = 100,
    isLogScale: boolean = false
  ) => {
    const reversed = min > max;
    const lo = reversed ? max : min;
    const hi = reversed ? min : max;
    let frac = 0;
    if (isLogScale) {
      const positiveLo = lo > 0 ? lo : 0.2;
      const positiveHi = hi > positiveLo ? hi : 2000;
      const safeVal = Math.max(positiveLo, Math.min(positiveHi, val <= 0 ? positiveLo : val));
      const logLo = Math.log10(positiveLo);
      const logHi = Math.log10(positiveHi);
      frac = (Math.log10(safeVal) - logLo) / (logHi - logLo || 1);
    } else {
      const clamped = Math.max(lo, Math.min(hi, val));
      frac = (clamped - lo) / (hi - lo || 1);
    }
    return (reversed ? 1 - frac : frac) * trackWidth;
  };

  // Helper to map depth to Y coordinate (0 to canvasHeight)
  const svgHeight = Math.max(900, totalPoints * 6) * zoomLevel;
  const minDepth = depthArr[0] || startDepth;
  const maxDepth = depthArr[depthArr.length - 1] || stopDepth;
  const depthSpan = maxDepth - minDepth || 1;

  const mapDepthToY = useCallback(
    (d: number) => {
      return ((d - minDepth) / depthSpan) * (svgHeight - 60) + 30;
    },
    [minDepth, depthSpan, svgHeight]
  );

  const mapYToDepth = (y: number) => {
    return minDepth + ((y - 30) / (svgHeight - 60)) * depthSpan;
  };

  // Windowing: only visible depth range (+ overscan) gets rendered
  const { visStartIdx, visEndIdx, visStartDepth, visEndDepth } = useMemo(() => {
    const clampedTop = Math.min(scrollTop, Math.max(0, svgHeight - VIEWPORT_HEIGHT));
    const yTop = Math.max(0, clampedTop - OVERSCAN_PX);
    const yBottom = Math.min(svgHeight, clampedTop + VIEWPORT_HEIGHT + OVERSCAN_PX);
    const dTop = mapYToDepth(yTop);
    const dBottom = mapYToDepth(yBottom);
    const startIdx = Math.max(0, findDepthIndex(dTop, depthArr) - 1);
    const endIdx = Math.min(depthArr.length - 1, findDepthIndex(dBottom, depthArr) + 1);
    return {
      visStartIdx: startIdx,
      visEndIdx: Math.max(startIdx, endIdx),
      visStartDepth: depthArr[startIdx] ?? minDepth,
      visEndDepth: depthArr[endIdx] ?? maxDepth,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTop, svgHeight, depthArr, minDepth, depthSpan]);

  const overlapsVisible = useCallback(
    (aStart: number, aEnd: number) => aEnd >= visStartDepth && aStart <= visEndDepth,
    [visStartDepth, visEndDepth]
  );

  // Item 28: When initialTargetDepth changes (e.g. "Show in log"), lock depth & scroll viewport to center it
  useEffect(() => {
    if (!initialTargetDepth || typeof initialTargetDepth.depth !== "number") return;
    const d = initialTargetDepth.depth;
    const y = mapDepthToY(d);
    const targetScroll = Math.max(0, y - VIEWPORT_HEIGHT / 2);
    const raf = window.requestAnimationFrame(() => {
      setSelectedDepth(d);
      if (viewportRef.current) {
        viewportRef.current.scrollTop = targetScroll;
        setScrollTop(targetScroll);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [initialTargetDepth, mapDepthToY]);

  // Item 22: Render segmented SVG path so the curve NEVER joins across a missing reading
  const renderSvgCurve = useCallback(
    (
      series: (number | null | undefined)[],
      minVal: number,
      maxVal: number,
      trackWidth: number,
      isLogScale: boolean,
      startIdx: number,
      endIdx: number
    ): string => {
      const parts: string[] = [];
      let penDown = false;
      for (let idx = startIdx; idx <= endIdx && idx < series.length; idx++) {
        const val = series[idx];
        if (!isMissingValue(val, nullValue)) {
          const x = mapValueToX(val as number, minVal, maxVal, trackWidth, isLogScale);
          const y = mapDepthToY(depthArr[idx]);
          parts.push(`${penDown ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`);
          penDown = true;
        } else {
          penDown = false;
        }
      }
      return parts.join(" ");
    },
    [depthArr, mapDepthToY, nullValue]
  );

  // Item 55: Real-depth printed-log grid lines — choose major label step from zoom so labels are >= 70px apart
  const { depthTicks, minorDepthTicks } = useMemo(() => {
    const pxPerUnit = (svgHeight - 60) / (depthSpan || 1);
    const candidates = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
    const majorStep = candidates.find((s) => s * pxPerUnit >= 70) || 1000;
    const minorStep = majorStep / 5;

    const lo = Math.max(minDepth, visStartDepth - majorStep);
    const hi = Math.min(maxDepth, visEndDepth + majorStep);
    const majorStart = Math.ceil(lo / majorStep) * majorStep;
    const major: number[] = [];
    for (let d = majorStart; d <= hi + 1e-6; d += majorStep) {
      major.push(Number(d.toFixed(4)));
    }

    const minorStart = Math.ceil(lo / minorStep) * minorStep;
    const minor: number[] = [];
    for (let d = minorStart; d <= hi + 1e-6; d += minorStep) {
      const rounded = Number(d.toFixed(4));
      if (Math.abs(rounded % majorStep) > 1e-4) {
        minor.push(rounded);
      }
    }
    return { depthTicks: major, minorDepthTicks: minor };
  }, [svgHeight, depthSpan, minDepth, maxDepth, visStartDepth, visEndDepth]);

  // Filter anomalies visible in the current scroll window
  const visibleSpikeAnomalies = useMemo(
    () =>
      anomalies.filter((a) =>
        overlapsVisible(a.depthStart, a.depthEnd ?? a.depthStart)
      ),
    [anomalies, overlapsVisible]
  );

  // Computed data for each selected curve track
  const selectedTracks = useMemo(() => {
    return selectedCurveKeys
      .filter((k) => allCurveKeys.includes(k))
      .map((key) => {
        const meta =
          curveMetaMap[key] || {
            key,
            mnemonic: key,
            standardMnemonic: "UNKNOWN",
            label: key,
            name: key,
            description: "",
            unit: "—",
            category: "OTHER",
            minVal: 0,
            maxVal: 100,
            isLogScale: false,
            defaultMinVal: 0,
            defaultMaxVal: 100,
            defaultIsLogScale: false,
            isCustomScale: false,
            colorDark: "#06b6d4",
            colorPaper: "#1d4ed8",
            ticks: [0, 100],
          };
        const series = curvesData.curves[key] || [];
        const gapsAll = getMissingGaps(key, series);
        const visibleGaps = gapsAll.filter((g) => overlapsVisible(g.startDepth, g.endDepth));
        const points = renderSvgCurve(
          series,
          meta.minVal,
          meta.maxVal,
          100, // normalized track width 100
          meta.isLogScale,
          visStartIdx,
          visEndIdx
        );

        const curveAnomalies = visibleSpikeAnomalies
          .filter((a) => a.anomalyType !== "IMPOSSIBLE_VALUE")
          .filter((a) => {
            const aMnem = a.curveMnemonic?.toUpperCase() || "";
            return (
              aMnem === key.toUpperCase() ||
              aMnem === meta.mnemonic.toUpperCase() ||
              standardiseMnemonic(aMnem).standardMnemonic === meta.mnemonic
            );
          });

        return {
          key,
          meta,
          series,
          points,
          visibleGaps,
          curveAnomalies,
        };
      });
  }, [
    selectedCurveKeys,
    allCurveKeys,
    curveMetaMap,
    curvesData.curves,
    getMissingGaps,
    overlapsVisible,
    renderSvgCurve,
    visStartIdx,
    visEndIdx,
    visibleSpikeAnomalies,
  ]);

  // Actions for curve selection
  const handleToggleCurve = (key: string) => {
    setUserSelectedCurves((prev) => {
      const current = prev !== null ? prev.filter((k) => allCurveKeys.includes(k)) : selectedCurveKeys;
      if (current.includes(key)) {
        return current.filter((k) => k !== key);
      } else {
        return [...current, key];
      }
    });
  };

  const handleSelectOnlyCurve = (key: string) => {
    setUserSelectedCurves([key]);
    setIsTrackDropdownOpen(false);
  };

  const handleSelectAllCurves = () => {
    setUserSelectedCurves([...allCurveKeys]);
  };

  const handleResetDefaultCurves = () => {
    setUserSelectedCurves(getDefaultSelectedCurves(allCurveKeys));
  };

  const handleClearAllCurves = () => {
    setUserSelectedCurves([]);
  };

  const handleRemoveTrack = (key: string) => {
    setUserSelectedCurves((prev) => {
      const current = prev !== null ? prev.filter((k) => allCurveKeys.includes(k)) : selectedCurveKeys;
      return current.filter((k) => k !== key);
    });
  };

  const handleSwitchTrack = (oldKey: string, newKey: string) => {
    if (oldKey === newKey) return;
    setUserSelectedCurves((prev) => {
      const current = prev !== null ? prev.filter((k) => allCurveKeys.includes(k)) : selectedCurveKeys;
      const next = [...current];
      const idx = next.indexOf(oldKey);
      if (idx !== -1) {
        next[idx] = newKey;
      }
      return Array.from(new Set(next));
    });
  };

  // Filtered curves for dropdown search
  const filteredCurvesForDropdown = useMemo(() => {
    if (!curveSearchQuery.trim()) return allCurveKeys;
    const q = curveSearchQuery.toLowerCase();
    return allCurveKeys.filter((k) => {
      const meta = curveMetaMap[k];
      return (
        k.toLowerCase().includes(q) ||
        meta?.name.toLowerCase().includes(q) ||
        meta?.mnemonic.toLowerCase().includes(q) ||
        meta?.unit.toLowerCase().includes(q)
      );
    });
  }, [allCurveKeys, curveSearchQuery, curveMetaMap]);

  // Hover & Real-time inspection event handlers
  const handleTrackMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>, trackKey?: string) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const clientYInContent = e.clientY - rect.top;
      const rawDepth = minDepth + ((clientYInContent - 30) / (svgHeight - 60)) * depthSpan;
      const clampedDepth = Math.max(minDepth, Math.min(maxDepth, rawDepth));
      const idx = findDepthIndex(clampedDepth, depthArr);
      const resolvedDepth = depthArr[idx] ?? clampedDepth;

      setIsHovering(true);
      setHoverDepth(resolvedDepth);
      setHoverSampleIdx(idx);
      setHoverClientPos({ x: e.clientX, y: e.clientY });
      if (trackKey) setHoverTrackKey(trackKey);
    },
    [minDepth, maxDepth, depthSpan, svgHeight, depthArr]
  );

  const handleTrackMouseLeave = useCallback(() => {
    setIsHovering(false);
    setHoverDepth(null);
    setHoverSampleIdx(null);
    setHoverClientPos(null);
    setHoverTrackKey(null);
  }, []);

  const handleTrackTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>, trackKey?: string) => {
      if (e.touches.length === 0) return;
      const touch = e.touches[0];
      const rect = e.currentTarget.getBoundingClientRect();
      const clientYInContent = touch.clientY - rect.top;
      const rawDepth = minDepth + ((clientYInContent - 30) / (svgHeight - 60)) * depthSpan;
      const clampedDepth = Math.max(minDepth, Math.min(maxDepth, rawDepth));
      const idx = findDepthIndex(clampedDepth, depthArr);
      const resolvedDepth = depthArr[idx] ?? clampedDepth;

      setIsHovering(true);
      setHoverDepth(resolvedDepth);
      setHoverSampleIdx(idx);
      setHoverClientPos({ x: touch.clientX, y: touch.clientY });
      if (trackKey) setHoverTrackKey(trackKey);
    },
    [minDepth, maxDepth, depthSpan, svgHeight, depthArr]
  );

  const handleTrackClick = useCallback(() => {
    if (hoverDepth !== null) {
      setSelectedDepth((prev) => (prev === hoverDepth ? null : hoverDepth));
    }
  }, [hoverDepth]);

  // Derived telemetry metrics for the hovered depth & sample
  const hoverTelemetry = useMemo(() => {
    if (
      hoverSampleIdx === null ||
      hoverDepth === null ||
      hoverSampleIdx < 0 ||
      hoverSampleIdx >= depthArr.length
    ) {
      return null;
    }

    const currentDepth = depthArr[hoverSampleIdx] ?? hoverDepth;
    const curveReadings = selectedTracks.map((track) => {
      const val = track.series[hoverSampleIdx];
      const isNull = isMissingValue(val, nullValue);
      const inGap = track.visibleGaps.find(
        (g) => currentDepth >= g.startDepth && currentDepth <= g.endDepth
      );
      const anomaly = track.curveAnomalies.find(
        (a) => currentDepth >= a.depthStart && currentDepth <= (a.depthEnd ?? a.depthStart)
      );

      return {
        key: track.key,
        mnemonic: track.meta.mnemonic,
        label: track.meta.label,
        name: track.meta.name,
        unit: track.meta.unit,
        val,
        isNull,
        inGap,
        anomaly,
        colorPaper: track.meta.colorPaper,
        colorDark: track.meta.colorDark,
        minVal: track.meta.minVal,
        maxVal: track.meta.maxVal,
        isLogScale: track.meta.isLogScale,
      };
    });

    const nullCount = curveReadings.filter((c) => c.isNull).length;
    const hasAnyNull = nullCount > 0;
    const anomaliesAtDepth = anomalies.filter(
      (a) => currentDepth >= a.depthStart && currentDepth <= (a.depthEnd ?? a.depthStart)
    );

    return {
      depth: currentDepth,
      sampleIdx: hoverSampleIdx,
      readings: curveReadings,
      hasAnyNull,
      nullCount,
      anomaliesAtDepth,
    };
  }, [hoverSampleIdx, hoverDepth, depthArr, selectedTracks, anomalies, nullValue]);

  const renderTelemetryHudBar = () => {
    const isDark = viewMode === "DARK_MODERN";

    if (!hoverTelemetry) {
      return (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-mono transition-all duration-200 border ${
            isDark
              ? "bg-wellqc-panel/90 border-wellqc-border text-slate-300"
              : "bg-slate-100 border-slate-300 text-slate-700 font-sans font-medium"
          }`}
        >
          <div className="flex items-center space-x-2">
            <span className="w-2.5 h-2.5 rounded-full bg-cyan-400 animate-pulse shrink-0" />
            <span className="font-bold">Real-Time Wireline Telemetry:</span>
            <span className="text-slate-400 font-normal hidden sm:inline">
              Hover cursor over any wireline curve to inspect live values, locate missing intervals, and audit anomalies.
            </span>
          </div>

          <div className="flex items-center space-x-2 text-[11px]">
            {selectedDepth !== null ? (
              <div className="flex items-center space-x-1.5 bg-cyan-500/10 border border-cyan-500/30 text-cyan-400 px-2 py-0.5 rounded-lg">
                <Crosshair className="w-3 h-3" />
                <span>Locked Depth: {selectedDepth.toFixed(1)} {depthUnit}</span>
                <button
                  type="button"
                  onClick={() => setSelectedDepth(null)}
                  className="hover:text-red-400 ml-1 text-slate-400"
                  title="Clear locked depth"
                >
                  ✕
                </button>
              </div>
            ) : (
              <span className="text-[10px] text-slate-400 italic">Click log to lock depth</span>
            )}
          </div>
        </div>
      );
    }

    return (
      <div
        className={`flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl text-xs font-mono transition-all duration-150 border shadow-lg ${
          isDark
            ? "bg-slate-900/95 border-cyan-500/40 text-white"
            : "bg-white border-2 border-red-600 text-black font-sans"
        }`}
      >
        {/* Depth & Sample Indicator */}
        <div className="flex items-center space-x-2.5 shrink-0">
          <div
            className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-lg font-black text-xs ${
              hoverTelemetry.hasAnyNull
                ? isDark
                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                  : "bg-amber-100 text-amber-950 border border-amber-400"
                : isDark
                ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
                : "bg-slate-900 text-white"
            }`}
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span className="font-mono text-sm tracking-wide">
              {hoverTelemetry.depth.toFixed(2)} {depthUnit}
            </span>
          </div>

          <span className="text-[11px] text-slate-400 font-mono hidden md:inline">
            Point #{hoverTelemetry.sampleIdx + 1} of {totalPoints.toLocaleString()}
            {hoverTrackKey && (
              <span className="text-cyan-400 ml-1.5 font-bold">[{hoverTrackKey}]</span>
            )}
          </span>
        </div>

        {/* Live Active Curve Readings */}
        <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
          {hoverTelemetry.readings.map((r) => {
            return (
              <div
                key={r.key}
                className={`flex items-center space-x-1.5 px-2 py-0.5 rounded-lg border text-xs transition-all ${
                  r.isNull
                    ? isDark
                      ? "bg-red-950/80 border-red-500/80 text-red-200 animate-pulse font-bold"
                      : "bg-red-50 border-2 border-red-600 text-red-700 font-bold"
                    : isDark
                    ? "bg-slate-800/80 border-slate-700 text-slate-200"
                    : "bg-slate-50 border border-slate-300 text-slate-900"
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: isDark ? r.colorDark : r.colorPaper }}
                />
                <span className="font-bold uppercase">{r.label}:</span>
                {r.isNull ? (
                  <span className="font-mono font-black text-red-400 flex items-center space-x-1">
                    <AlertTriangle className="w-3 h-3 text-red-400" />
                    <span>NO DATA{nullValue != null ? ` (NULL ${nullValue})` : ""}</span>
                  </span>
                ) : (
                  <span className="font-mono font-extrabold text-cyan-400 dark:text-cyan-300">
                    {String(r.val)}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {/* Status Callout Badge */}
        <div className="flex items-center space-x-2 shrink-0">
          {hoverTelemetry.hasAnyNull ? (
            <span className="px-2 py-1 rounded-lg bg-red-500/20 text-red-300 border border-red-500/40 text-[11px] font-bold flex items-center space-x-1.5 animate-pulse">
              <AlertTriangle className="w-3.5 h-3.5 text-red-400" />
              <span>{hoverTelemetry.nullCount} NULL VALUE{hoverTelemetry.nullCount > 1 ? "S" : ""}</span>
            </span>
          ) : hoverTelemetry.anomaliesAtDepth.length > 0 ? (
            <span className="px-2 py-1 rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[11px] font-bold flex items-center space-x-1.5">
              <Activity className="w-3.5 h-3.5 text-amber-400" />
              <span>{anomalyLabel(hoverTelemetry.anomaliesAtDepth[0].anomalyType)}</span>
            </span>
          ) : (
            <span className="px-2 py-1 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 text-[11px] font-bold flex items-center space-x-1 hidden lg:flex">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>VALID READINGS</span>
            </span>
          )}
        </div>
      </div>
    );
  };

  const renderFloatingTooltip = () => {
    if (!isHovering || !hoverClientPos || !hoverTelemetry) return null;

    const left = Math.min(
      hoverClientPos.x + 18,
      typeof window !== "undefined" ? window.innerWidth - 260 : 800
    );
    const top = Math.min(
      hoverClientPos.y + 12,
      typeof window !== "undefined" ? window.innerHeight - 280 : 600
    );

    return (
      <div
        className="fixed pointer-events-none z-50 bg-slate-950/95 backdrop-blur-md border border-slate-700/80 text-white rounded-xl shadow-2xl p-3 min-w-[220px] max-w-xs space-y-2 text-xs font-mono transition-transform duration-75 select-none animate-in fade-in zoom-in-95 duration-100"
        style={{ left: `${left}px`, top: `${top}px` }}
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-1.5">
          <div className="flex items-center space-x-1.5">
            <Crosshair className="w-3.5 h-3.5 text-cyan-400" />
            <span className="font-extrabold text-white text-sm">
              {hoverTelemetry.depth.toFixed(2)} {depthUnit}
            </span>
          </div>
        </div>

        <div className="space-y-1">
          {hoverTelemetry.readings.map((r) => (
            <div key={r.key} className="flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center space-x-1.5 min-w-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: r.colorDark }}
                />
                <span className="font-bold text-slate-200 truncate">{r.label}</span>
              </div>

              {r.isNull ? (
                <span className="px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 font-bold border border-red-500/40 text-[10px]">
                  NO DATA{nullValue != null ? ` (NULL ${nullValue})` : ""}
                </span>
              ) : (
                <span className="font-bold text-cyan-300">
                  {String(r.val)}
                </span>
              )}
            </div>
          ))}
        </div>

        {hoverTelemetry.anomaliesAtDepth.length > 0 && (
          <div className="pt-1.5 border-t border-slate-800 text-[10px] text-rose-400 font-sans flex items-center space-x-1">
            <Activity className="w-3 h-3 text-rose-400 shrink-0" />
            <span>{anomalyLabel(hoverTelemetry.anomaliesAtDepth[0].anomalyType)}</span>
          </div>
        )}
      </div>
    );
  };

  // Graphical Log Rendering
  const renderGraphLog = () => {
    const paneHeight = Math.min(svgHeight, VIEWPORT_HEIGHT);

    if (viewMode === "CLASSIC_PAPER") {
      // Build real-facts-only well metadata items from ~WELL header (Item 19)
      const headerFactItems: { label: string; value: string }[] = [];
      if (headerMeta?.field) headerFactItems.push({ label: "Field", value: headerMeta.field });
      if (headerMeta?.company) headerFactItems.push({ label: "Company", value: headerMeta.company });
      if (headerMeta?.serviceCompany) headerFactItems.push({ label: "Service company", value: headerMeta.serviceCompany });
      if (headerMeta?.location) headerFactItems.push({ label: "Location", value: headerMeta.location });
      if (headerMeta?.uwi) headerFactItems.push({ label: "UWI", value: headerMeta.uwi });
      if (headerMeta?.logDate) headerFactItems.push({ label: "Log date", value: headerMeta.logDate });

      const isCrowded = selectedTracks.length > 10;

      return (
        <div className="bg-white text-black p-4 border border-slate-300 rounded-xl shadow-xl overflow-hidden select-none font-sans">
          {/* Plain Fact-Only Log Header (Item 19: real ~WELL facts, zero invented Log Code / Scale / Field) */}
          <div className="border-b border-slate-300 mb-2 pb-2 flex flex-col md:flex-row md:items-start justify-between gap-2 text-slate-900">
            <div className="space-y-1 min-w-0">
              <h2 className="text-base md:text-lg font-extrabold tracking-tight font-mono">
                {wellName}
              </h2>
              {headerFactItems.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-sans text-slate-700">
                  {headerFactItems.map((item) => (
                    <span key={item.label}>
                      <span className="text-slate-500">{item.label}:</span>{" "}
                      <span className="font-semibold text-slate-900">{item.value}</span>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono text-slate-600">
                <span>Interval: {minDepth} – {maxDepth} {depthUnit}</span>
                {stepDepth != null && (
                  <>
                    <span>&bull;</span>
                    <span>Step: {stepDepth} {depthUnit}</span>
                  </>
                )}
                <span>&bull;</span>
                <span>Readings: {totalPoints.toLocaleString()}</span>
                {nullValue != null && (
                  <>
                    <span>&bull;</span>
                    <span>NULL: {nullValue}</span>
                  </>
                )}
                <span>&bull;</span>
                <span>Curves shown: {selectedTracks.length} of {allCurveKeys.length}</span>
              </div>
            </div>
            <div className="text-right text-[11px] font-mono text-slate-600 shrink-0">
              Zoom {Math.round(zoomLevel * 100)}%
            </div>
          </div>

          {/* Unified Scroll Viewport: Depth scrolls vertically, tracks share screen width (Item 55) */}
          <div
            ref={viewportRef}
            onScroll={handleTrackScroll}
            className="relative border border-slate-300 bg-white overflow-x-hidden overflow-y-auto cursor-crosshair"
            style={{ height: `${paneHeight + 115}px`, maxHeight: `${VIEWPORT_HEIGHT + 115}px` }}
          >
            <div className="w-full">
              {/* Log Track Header Box — sticky top-0 z-40 */}
              <div className="sticky top-0 z-40 flex border-b-2 border-slate-800 bg-white text-black font-sans text-center text-xs shadow-[0_2px_6px_rgba(0,0,0,0.08)]">
                {/* Depth Header — sticky left-0 and top-0 z-50 */}
                <div className="sticky left-0 z-50 w-16 md:w-20 shrink-0 border-r-2 border-slate-800 px-1.5 py-2 flex flex-col justify-between bg-slate-100">
                  <div className="text-[11px] font-bold text-slate-700">Depth</div>
                  <div className="text-xs font-black font-mono text-slate-900">{depthUnit}</div>
                </div>

                {/* Dynamic Curve Track Headers (Items 21 & 55: short, no TRACK n, clickable scale editor) */}
                {selectedTracks.map((track) => {
                  const isEditingThisScale = editingScaleKey === track.key;
                  return (
                    <div
                      key={track.key}
                      className="flex-1 min-w-0 border-r border-slate-300 last:border-r-0 px-1.5 py-1.5 bg-white flex flex-col justify-between relative"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className="text-xs font-extrabold font-mono truncate"
                          style={{ color: track.meta.colorPaper }}
                          title={track.meta.description || track.meta.name}
                        >
                          {track.meta.label}
                        </span>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <select
                            value={track.key}
                            onChange={(e) => handleSwitchTrack(track.key, e.target.value)}
                            className="bg-transparent text-[10px] font-mono text-slate-500 hover:text-slate-900 cursor-pointer hover:bg-slate-100 rounded max-w-[34px] border-none focus:outline-none"
                            title="Switch this track to another curve"
                            aria-label={`Switch ${track.meta.label} track`}
                          >
                            {allCurveKeys.map((k) => (
                              <option key={k} value={k}>
                                {k}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => handleRemoveTrack(track.key)}
                            title={`Hide ${track.meta.label} track`}
                            className="text-slate-400 hover:text-red-600 px-0.5 rounded text-[11px] leading-none"
                          >
                            ✕
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center justify-center gap-1 text-[10px] text-slate-500 font-mono truncate mt-0.5">
                        <span className="truncate">{track.meta.unit}</span>
                        {track.meta.isCustomScale && (
                          <span className="text-[9px] text-cyan-700 bg-cyan-50 border border-cyan-200 px-1 rounded font-sans font-semibold shrink-0">
                            your scale
                          </span>
                        )}
                      </div>

                      {/* Clickable Two-End Scale Button (Item 21) */}
                      <button
                        type="button"
                        onClick={() =>
                          isEditingThisScale ? setEditingScaleKey(null) : openScaleEditor(track.key)
                        }
                        title="Click to edit track scale"
                        className="mt-1 pt-1 border-t border-slate-200 flex items-center justify-between text-[10px] font-mono font-semibold text-slate-700 hover:text-cyan-700 hover:bg-slate-50 rounded px-0.5 transition-colors cursor-pointer"
                      >
                        <span className="truncate">{track.meta.minVal}</span>
                        {track.meta.isLogScale && (
                          <span className="text-[9px] text-slate-400 font-sans">log</span>
                        )}
                        <span className="truncate">{track.meta.maxVal}</span>
                      </button>

                      {/* Inline Scale Editor Popover (Item 21) */}
                      {isEditingThisScale && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="absolute top-full left-1/2 -translate-x-1/2 mt-1 z-50 w-52 bg-white border border-slate-300 rounded-lg shadow-xl p-2.5 text-left font-sans text-slate-800 space-y-2"
                        >
                          <div className="flex items-center justify-between text-[11px] font-bold">
                            <span>Edit {track.meta.label} scale</span>
                            <button
                              type="button"
                              onClick={() => setEditingScaleKey(null)}
                              className="text-slate-400 hover:text-slate-700"
                            >
                              ✕
                            </button>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <label className="text-[10px] text-slate-600">
                              Left
                              <input
                                type="text"
                                value={scaleDraftLeft}
                                onChange={(e) => setScaleDraftLeft(e.target.value)}
                                className="mt-0.5 w-full border border-slate-300 rounded px-1.5 py-1 text-xs font-mono text-slate-900 focus:outline-none focus:border-cyan-600"
                              />
                            </label>
                            <label className="text-[10px] text-slate-600">
                              Right
                              <input
                                type="text"
                                value={scaleDraftRight}
                                onChange={(e) => setScaleDraftRight(e.target.value)}
                                className="mt-0.5 w-full border border-slate-300 rounded px-1.5 py-1 text-xs font-mono text-slate-900 focus:outline-none focus:border-cyan-600"
                              />
                            </label>
                          </div>
                          <label className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={scaleDraftLog}
                              onChange={(e) => setScaleDraftLog(e.target.checked)}
                              className="rounded border-slate-300"
                            />
                            <span>Logarithmic scale</span>
                          </label>
                          {scaleDraftError && (
                            <p className="text-[10px] text-red-600 font-medium">{scaleDraftError}</p>
                          )}
                          <div className="flex items-center justify-between gap-1 pt-1">
                            {track.meta.isCustomScale ? (
                              <button
                                type="button"
                                onClick={() => resetCustomScale(track.key)}
                                className="text-[10px] text-slate-600 hover:text-slate-900 underline"
                              >
                                Reset
                              </button>
                            ) : (
                              <span />
                            )}
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setEditingScaleKey(null)}
                                className="px-2 py-1 text-[10px] rounded border border-slate-300 text-slate-600 hover:bg-slate-50"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => applyCustomScale(track.key)}
                                className="px-2 py-1 text-[10px] rounded bg-cyan-600 text-white font-semibold hover:bg-cyan-700"
                              >
                                Apply
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}

                {selectedTracks.length === 0 && (
                  <div className="flex-1 p-3 text-center text-slate-500 font-mono text-xs">
                    No tracks displayed. Click &ldquo;Curves&rdquo; selector above to choose channels.
                  </div>
                )}
              </div>

              {/* Main Log Grid Body */}
              <div
                onMouseMove={(e) => handleTrackMouseMove(e)}
                onMouseLeave={handleTrackMouseLeave}
                onTouchMove={(e) => handleTrackTouchMove(e)}
                onTouchEnd={handleTrackMouseLeave}
                onClick={handleTrackClick}
                className="relative z-10 overflow-hidden bg-white isolate"
                style={{ height: `${svgHeight}px` }}
              >
                {/* Real-Depth Horizontal Grid Lines (Item 55: tied to actual depth ticks) */}
                <div className="absolute inset-0 pointer-events-none z-0">
                  {minorDepthTicks.map((d) => (
                    <div
                      key={`minor-${d}`}
                      className="absolute left-16 md:left-20 right-0 h-0 border-t border-slate-100"
                      style={{ top: `${mapDepthToY(d)}px` }}
                    />
                  ))}
                  {depthTicks.map((d) => (
                    <div
                      key={`major-${d}`}
                      className="absolute left-16 md:left-20 right-0 h-0 border-t border-slate-300/80"
                      style={{ top: `${mapDepthToY(d)}px` }}
                    />
                  ))}
                </div>

                {/* Selected / Target Depth Marker Line (Item 28: exact hairline at target depth) */}
                {selectedDepth !== null && selectedDepth >= minDepth && selectedDepth <= maxDepth && (
                  <div
                    className="absolute left-0 right-0 h-0 border-t-2 border-cyan-500 z-30 pointer-events-none"
                    style={{ top: `${mapDepthToY(selectedDepth)}px`, transform: "translateY(-1px)" }}
                  />
                )}

                {/* Hover Crosshair Guide Line spanning all tracks (Item 53 & 55: crisp 1px line, no box) */}
                {hoverDepth !== null && (
                  <div
                    className="absolute left-0 right-0 h-0 border-t border-red-600/85 z-30 pointer-events-none"
                    style={{ top: `${mapDepthToY(hoverDepth)}px`, transform: "translateY(-1px)" }}
                  />
                )}

                <div className="flex h-full relative z-10 font-sans">
                  {/* Depth Column — sticky left-0 z-30 */}
                  <div className="sticky left-0 z-30 w-16 md:w-20 shrink-0 border-r-2 border-slate-800 bg-slate-50 overflow-hidden">
                    {depthTicks.map((d) => {
                      const y = mapDepthToY(d);
                      return (
                        <div
                          key={d}
                          className="absolute left-0 right-0 flex items-center justify-end pr-1.5 text-[11px] font-mono font-bold text-slate-800"
                          style={{ top: `${y}px`, transform: "translateY(-50%)" }}
                        >
                          <span>{d}</span>
                        </div>
                      );
                    })}

                    {/* Target depth label in depth column (Item 28: exact unrounded depth) */}
                    {selectedDepth !== null && selectedDepth >= minDepth && selectedDepth <= maxDepth && (
                      <div
                        className="absolute left-0.5 right-0.5 text-right pr-1 text-[10px] font-mono font-extrabold text-cyan-700 bg-cyan-50/95 border border-cyan-400 rounded px-0.5 z-40 pointer-events-none"
                        style={{ top: `${mapDepthToY(selectedDepth)}px`, transform: "translateY(-50%)" }}
                      >
                        {String(selectedDepth)}
                      </div>
                    )}

                    {/* Hover depth label in depth column (Item 55: exact unrounded plain red text) */}
                    {hoverDepth !== null && (
                      <div
                        className="absolute left-0 right-0 text-right pr-1.5 text-[10px] font-mono font-extrabold text-red-600 bg-slate-50/90 z-40 pointer-events-none"
                        style={{ top: `${mapDepthToY(hoverDepth)}px`, transform: "translateY(-50%)" }}
                      >
                        {String(hoverDepth)}
                      </div>
                    )}
                  </div>

                  {/* Dynamic Curve Tracks (Item 55: flex-1 min-w-0 share available width) */}
                  {selectedTracks.map((track, trackIdx) => (
                    <div
                      key={track.key}
                      className="flex-1 min-w-0 border-r border-slate-300 last:border-r-0 relative overflow-hidden"
                    >
                      {/* Vertical Grid Lines */}
                      <div className="absolute inset-0 pointer-events-none flex justify-between px-0">
                        <div className="border-r border-slate-200/70 h-full w-[25%]" />
                        <div className="border-r border-slate-200/70 h-full w-[25%]" />
                        <div className="border-r border-slate-200/70 h-full w-[25%]" />
                        <div className="h-full w-[25%]" />
                      </div>

                      {/* Red NO DATA Bands (Item 22: visible even for thin gaps, right-edge marker, tooltip) */}
                      {track.visibleGaps.map((gap, i) => {
                        const topY = mapDepthToY(gap.startDepth);
                        const botY = mapDepthToY(gap.endDepth);
                        const h = Math.max(4, botY - topY);
                        const nullTag = nullValue != null ? `NO DATA (NULL ${nullValue})` : "NO DATA";
                        return (
                          <div
                            key={i}
                            title={`${nullTag}: ${gap.startDepth} – ${gap.endDepth} ${depthUnit} (${gap.count} samples)`}
                            className="absolute left-0 right-0 bg-red-500/15 border-y border-red-500/60 border-r-[3px] border-r-red-600 flex items-center justify-center z-20"
                            style={{ top: `${topY}px`, height: `${h}px` }}
                          >
                            {h >= 16 && (
                              <span className="text-[9px] font-mono font-bold text-red-700 bg-white/85 px-1 rounded truncate max-w-[92%]">
                                {nullTag}
                              </span>
                            )}
                          </div>
                        );
                      })}

                      {/* SVG Path with broken segments across gaps & 1.6px stroke (Items 22 & 53) */}
                      <svg
                        className="w-full h-full overflow-hidden relative z-10 pointer-events-none"
                        viewBox={`0 0 100 ${svgHeight}`}
                        preserveAspectRatio="none"
                      >
                        <path
                          fill="none"
                          stroke={track.meta.colorPaper}
                          strokeWidth="1.6"
                          vectorEffect="non-scaling-stroke"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                          d={track.points}
                        />
                      </svg>

                      {/* Plain dark hover reading beside curve (Items 53 & 55: no pill box, raw value) */}
                      {hoverDepth !== null && (() => {
                        const reading = hoverTelemetry?.readings.find((r) => r.key === track.key);
                        if (!reading) return null;
                        const y = mapDepthToY(hoverDepth);
                        const placeBelow = isCrowded && trackIdx % 2 === 1;
                        const yOffset = placeBelow ? y + 4 : y - 15;

                        if (reading.isNull) {
                          return (
                            <div
                              className="absolute left-1 right-1 text-center font-mono font-bold text-[10px] text-red-700 z-30 pointer-events-none truncate"
                              style={{
                                top: `${yOffset}px`,
                                textShadow: "0 0 3px #fff, 0 0 3px #fff, 0 0 2px #fff",
                              }}
                            >
                              no data
                            </div>
                          );
                        }

                        const x = mapValueToX(
                          reading.val,
                          track.meta.minVal,
                          track.meta.maxVal,
                          100,
                          track.meta.isLogScale
                        );
                        return (
                          <div
                            className="absolute font-mono font-bold text-[10px] text-slate-900 z-30 pointer-events-none whitespace-nowrap"
                            style={{
                              left: `${x}%`,
                              top: `${yOffset}px`,
                              transform: x <= 55 ? "translateX(6px)" : "translateX(calc(-100% - 6px))",
                              textShadow: "0 0 3px #fff, 0 0 3px #fff, 0 0 2px #fff",
                            }}
                          >
                            {String(reading.val)}
                          </div>
                        );
                      })()}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
          <p className="text-[10px] text-slate-500 font-mono mt-1 px-1">
            Showing depths {visStartDepth.toFixed(0)}–{visEndDepth.toFixed(0)} {depthUnit} · {selectedTracks.length} tracks active · {totalPoints.toLocaleString()} total samples
          </p>
        </div>
      );
    }

    // Modern Dark Mode
    return (
      <div className="bg-wellqc-card border border-wellqc-border rounded-xl p-5 shadow-2xl space-y-4">
        {/* Real-time Wireline Telemetry HUD */}
        {renderTelemetryHudBar()}

        {selectedDepth !== null && (
          <div className="p-2.5 bg-cyan-500/10 border border-cyan-500/30 rounded-lg flex items-center justify-between text-xs font-mono text-cyan-300">
            <span>Synchronized Depth Marker:</span>
            <span className="font-bold">{selectedDepth.toFixed(1)} {depthUnit}</span>
          </div>
        )}

        {selectedTracks.length === 0 ? (
          <div className="p-8 text-center bg-wellqc-panel border border-wellqc-border rounded-xl space-y-3 font-mono">
            <SlidersHorizontal className="w-8 h-8 text-cyan-400 mx-auto" />
            <p className="text-sm font-bold text-white">No curve tracks currently displayed</p>
            <p className="text-xs text-wellqc-muted">
              Use the &ldquo;Curves&rdquo; selector dropdown in the toolbar above to choose curve tracks.
            </p>
            <button
              type="button"
              onClick={handleResetDefaultCurves}
              className="px-4 py-2 bg-cyan-500 text-slate-950 text-xs font-bold rounded-lg shadow-md hover:bg-cyan-400 transition-colors"
            >
              Restore Standard Tracks
            </button>
          </div>
        ) : (
          <div
            className={
              selectedTracks.length > 3
                ? "flex overflow-x-auto gap-4 pb-4 font-mono select-none"
                : `grid grid-cols-1 ${
                    selectedTracks.length === 2
                      ? "md:grid-cols-2"
                      : selectedTracks.length === 3
                      ? "md:grid-cols-3"
                      : ""
                  } gap-4 font-mono`
            }
          >
            {selectedTracks.map((track) => (
              <div
                key={track.key}
                className={`${selectedTracks.length > 3 ? "w-80 shrink-0" : ""} bg-wellqc-panel border border-wellqc-border rounded-xl p-3`}
              >
                <div className="flex items-center justify-between pb-2 border-b border-wellqc-border mb-2 text-xs font-bold">
                  <div className="flex items-center space-x-1.5 truncate">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: track.meta.colorDark }}
                    />
                    <span className="truncate text-white">
                      {track.meta.label}
                    </span>
                  </div>

                  <div className="flex items-center space-x-2 shrink-0">
                    <span className="text-slate-400 text-[10px] hidden sm:inline">
                      {track.meta.minVal} – {track.meta.maxVal} {track.meta.unit}{" "}
                      {track.meta.isLogScale ? "[LOG]" : ""}
                    </span>

                    {/* Inline Track Switcher */}
                    <select
                      value={track.key}
                      onChange={(e) => handleSwitchTrack(track.key, e.target.value)}
                      className="bg-wellqc-dark text-cyan-300 text-[10px] font-mono rounded px-1.5 py-0.5 border border-wellqc-border focus:outline-none cursor-pointer"
                      title="Switch track"
                    >
                      {allCurveKeys.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      onClick={() => handleRemoveTrack(track.key)}
                      className="text-slate-500 hover:text-red-400 p-0.5 rounded transition-colors"
                      title={`Hide ${track.meta.label} track`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div
                  className="relative bg-wellqc-dark rounded-lg overflow-y-auto overflow-x-hidden p-2 border border-wellqc-border cursor-crosshair"
                  style={{ height: `${Math.min(svgHeight, VIEWPORT_HEIGHT)}px` }}
                  onScroll={handleTrackScroll}
                  onMouseMove={(e) => handleTrackMouseMove(e, track.key)}
                  onMouseLeave={handleTrackMouseLeave}
                  onTouchMove={(e) => handleTrackTouchMove(e, track.key)}
                  onTouchEnd={handleTrackMouseLeave}
                  onClick={handleTrackClick}
                >
                  <div style={{ height: `${svgHeight}px`, position: "relative" }}>
                    {/* Logarithmic Guide Lines */}
                    {track.meta.isLogScale && (
                      <div className="absolute inset-0 pointer-events-none flex justify-between px-0">
                        <div className="border-r border-red-500/10 h-full w-[25%]" />
                        <div className="border-r border-red-500/10 h-full w-[25%]" />
                        <div className="border-r border-red-500/10 h-full w-[25%]" />
                        <div className="h-full w-[25%]" />
                      </div>
                    )}

                    {/* Synchronized Crosshair on Dark Track */}
                    {hoverDepth !== null && (
                      <div
                        className="absolute left-0 right-0 h-0 border-t border-cyan-400/80 z-30 pointer-events-none"
                        style={{ top: `${mapDepthToY(hoverDepth)}px`, transform: "translateY(-1px)" }}
                      />
                    )}

                    {/* Red NO DATA Bands */}
                    {track.visibleGaps.map((gap, idx) => {
                      const topY = mapDepthToY(gap.startDepth);
                      const botY = mapDepthToY(gap.endDepth);
                      const h = Math.max(4, botY - topY);
                      const nullTag = nullValue != null ? `NO DATA (NULL ${nullValue})` : "NO DATA";
                      return (
                        <div
                          key={idx}
                          title={`${nullTag}: ${gap.startDepth} – ${gap.endDepth} ${depthUnit} (${gap.count} samples)`}
                          className="absolute left-0 right-0 border-y border-red-500/60 border-r-[3px] border-r-red-500 bg-red-500/15 flex items-center justify-center font-bold font-mono text-[9px] text-red-300 z-20"
                          style={{ top: `${topY}px`, height: `${h}px` }}
                        >
                          {h >= 16 && <span className="truncate px-1">{nullTag}</span>}
                        </div>
                      );
                    })}

                    <svg
                      className="w-full h-full overflow-hidden relative z-10 pointer-events-none"
                      viewBox={`0 0 100 ${svgHeight}`}
                      preserveAspectRatio="none"
                    >
                      <path
                        fill="none"
                        stroke={track.meta.colorDark}
                        strokeWidth="1.6"
                        vectorEffect="non-scaling-stroke"
                        d={track.points}
                      />
                    </svg>

                    {/* Hover Value Text on Dark Line */}
                    {hoverDepth !== null && (() => {
                      const reading = hoverTelemetry?.readings.find((r) => r.key === track.key);
                      if (!reading) return null;
                      const y = mapDepthToY(hoverDepth);

                      if (reading.isNull) {
                        return (
                          <div
                            className="absolute left-1 right-1 text-center text-red-300 text-[10px] font-mono font-bold z-30 pointer-events-none"
                            style={{ top: `${y - 14}px` }}
                          >
                            no data
                          </div>
                        );
                      }

                      const x = mapValueToX(reading.val, track.meta.minVal, track.meta.maxVal, 100, track.meta.isLogScale);
                      return (
                        <div
                          className="absolute font-mono font-bold text-[10px] z-30 pointer-events-none text-white whitespace-nowrap"
                          style={{
                            left: `${x}%`,
                            top: `${y - 16}px`,
                            transform: x <= 55 ? "translateX(6px)" : "translateX(calc(-100% - 6px))",
                            textShadow: "0 0 4px #020617, 0 0 4px #020617",
                          }}
                        >
                          {String(reading.val)}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <p className="text-[10px] text-wellqc-muted font-mono">
          Showing depths {visStartDepth.toFixed(0)}–{visEndDepth.toFixed(0)} {depthUnit} · {selectedTracks.length} tracks active · {totalPoints.toLocaleString()} total samples
        </p>
      </div>
    );
  };

  // Note: Wireline Log Viewer is accessible to all tiers (including Free tier users)
  // Advanced features (e.g. data cleaning in QA Engine, CSV export, certified NUPRC reports) are gated separately.

  return (
    <div className="space-y-4 font-sans">
      {/* Top Action Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 p-3 sm:p-4 bg-wellqc-panel border border-wellqc-border rounded-xl shadow-lg">
        <div className="min-w-0 flex-1">
          <div className="flex items-center space-x-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
            <h3 className="text-sm sm:text-base font-extrabold text-white tracking-tight truncate">
              {wellName} — Wireline Subsurface Explorer
            </h3>
          </div>
          <p className="text-[11px] sm:text-xs text-wellqc-muted font-mono mt-0.5 truncate">
            Depth Interval: {minDepth} – {maxDepth} {depthUnit} | {totalPoints.toLocaleString()} Recorded Samples
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3 font-mono text-xs">
          {/* CURVE TRACKS DROPDOWN SELECTOR BUTTON */}
          <div className="relative" ref={dropdownRef}>
            <button
              type="button"
              onClick={() => setIsTrackDropdownOpen((prev) => !prev)}
              className="flex items-center space-x-2 px-2.5 sm:px-3 py-1.5 rounded-xl font-bold bg-wellqc-card border border-wellqc-border hover:border-cyan-500/50 text-slate-200 hover:text-white transition-all shadow-inner text-xs"
              title="Select which curve tracks to display in the wireline log"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
              <span>
                Curves:{" "}
                <span className="text-cyan-300 font-extrabold">
                  {selectedCurveKeys.length === 1
                    ? selectedCurveKeys[0]
                    : `${selectedCurveKeys.length}/${allCurveKeys.length} Active`}
                </span>
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${
                  isTrackDropdownOpen ? "rotate-180 text-cyan-400" : ""
                }`}
              />
            </button>

            {/* Dropdown Menu Popover */}
            {isTrackDropdownOpen && (
              <div className={`absolute mt-2 w-[calc(100vw-2.5rem)] sm:w-96 max-w-[calc(100vw-2.5rem)] sm:max-w-md bg-wellqc-panel/95 backdrop-blur-xl border border-wellqc-border rounded-2xl shadow-2xl z-50 overflow-hidden divide-y divide-wellqc-border animate-in fade-in zoom-in-95 duration-150 ${
                dropdownAlign === "right" ? "right-0" : "left-0"
              }`}>
                {/* Header */}
                <div className="p-3 bg-wellqc-card/80 flex items-center justify-between">
                  <div>
                    <div className="text-xs font-bold text-white flex items-center space-x-1.5">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Select Wireline Curves</span>
                    </div>
                    <p className="text-[11px] text-wellqc-muted font-sans mt-0.5">
                      Choose which tracks to display side-by-side
                    </p>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-cyan-500/10 text-cyan-300 text-[10px] font-mono border border-cyan-500/30">
                    {selectedCurveKeys.length} of {allCurveKeys.length}
                  </span>
                </div>

                {/* Quick Presets Bar */}
                <div className="p-2 bg-wellqc-dark/60 flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={handleSelectAllCurves}
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-wellqc-panel hover:bg-wellqc-card border border-wellqc-border text-slate-300 hover:text-white transition-colors text-center font-medium"
                    title="Display all available curves"
                  >
                    Select All ({allCurveKeys.length})
                  </button>
                  <button
                    type="button"
                    onClick={handleClearAllCurves}
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-wellqc-panel hover:bg-wellqc-card border border-wellqc-border text-slate-400 hover:text-red-400 transition-colors text-center font-medium"
                    title="Deselect all curves"
                  >
                    Clear
                  </button>
                </div>

                {/* Search Bar (if > 4 curves) */}
                {allCurveKeys.length > 4 && (
                  <div className="p-2 bg-wellqc-dark/30">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={curveSearchQuery}
                        onChange={(e) => setCurveSearchQuery(e.target.value)}
                        placeholder="Search curve mnemonic or name..."
                        className="w-full bg-wellqc-panel border border-wellqc-border rounded-lg pl-8 pr-3 py-1 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500 font-mono"
                      />
                    </div>
                  </div>
                )}

                {/* Scrollable Curve Channels List */}
                <div className="max-h-72 overflow-y-auto p-2 space-y-1">
                  {filteredCurvesForDropdown.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-500 font-mono">
                      No matching curves found
                    </div>
                  ) : (
                    filteredCurvesForDropdown.map((key) => {
                      const isSelected = selectedCurveKeys.includes(key);
                      const meta = curveMetaMap[key];
                      return (
                        <div
                          key={key}
                          onClick={() => handleToggleCurve(key)}
                          className={`p-2 rounded-xl flex items-center justify-between transition-colors cursor-pointer group ${
                            isSelected
                              ? "bg-cyan-500/10 border border-cyan-500/30 text-white"
                              : "hover:bg-wellqc-card border border-transparent text-slate-300"
                          }`}
                        >
                          <div className="flex items-center space-x-2.5 min-w-0 flex-1 mr-2">
                            {/* Checkbox */}
                            <div
                              className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border transition-colors ${
                                isSelected
                                  ? "bg-cyan-500 border-cyan-400 text-slate-950"
                                  : "border-slate-600 group-hover:border-slate-400 bg-wellqc-panel"
                              }`}
                            >
                              {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                            </div>

                            {/* Color indicator dot */}
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: meta?.colorDark || "#06b6d4" }}
                            />

                            {/* Curve Name & Info */}
                            <div className="min-w-0 flex-1 truncate">
                              <div className="flex items-center space-x-1.5">
                                <span className="font-mono font-bold text-xs text-white">
                                  {key}
                                </span>
                                {meta?.unit && meta.unit !== "—" && (
                                  <span className="text-[10px] text-slate-400 font-mono">
                                    [{meta.unit}]
                                  </span>
                                )}
                              </div>
                              <p className="text-[10px] text-slate-400 truncate font-sans">
                                {meta?.name || key}
                              </p>
                            </div>
                          </div>

                          {/* Right Controls: Range & "Only" button */}
                          <div className="flex items-center space-x-1.5 shrink-0 pl-2">
                            <span className="text-[10px] font-mono text-slate-500 hidden sm:inline">
                              {meta?.minVal}–{meta?.maxVal}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectOnlyCurve(key);
                              }}
                              className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-400 hover:text-cyan-300 border border-cyan-500/30 transition-colors"
                              title={`Display ONLY the ${key} curve`}
                            >
                              Only
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Footer status */}
                <div className="p-2.5 bg-wellqc-card/80 text-[10px] font-mono text-slate-400 flex items-center justify-between">
                  <span>Tip: Click &ldquo;Only&rdquo; to isolate a single curve</span>
                  <button
                    type="button"
                    onClick={() => setIsTrackDropdownOpen(false)}
                    className="text-cyan-400 hover:text-cyan-300 font-bold"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Layout Mode Switcher Toggle (Log Plot, Data Table, Split View, 3D Borehole) */}
          <div className="flex items-center bg-wellqc-card border border-wellqc-border rounded-xl p-1 shadow-inner overflow-x-auto max-w-full no-scrollbar">
            <button
              onClick={() => handleLayoutModeChange("GRAPH")}
              className={`flex items-center space-x-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg font-bold transition-all whitespace-nowrap shrink-0 ${
                layoutMode === "GRAPH"
                  ? "bg-cyan-500 text-slate-950 shadow-md shadow-cyan-500/20"
                  : "text-slate-400 hover:text-white"
              }`}
              title="Show graphical well log plot only"
            >
              <LineChart className="w-3.5 h-3.5" />
              <span>Log Plot</span>
            </button>

            <button
              onClick={() => handleLayoutModeChange("TABLE")}
              className={`flex items-center space-x-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg font-bold transition-all whitespace-nowrap shrink-0 ${
                layoutMode === "TABLE"
                  ? "bg-cyan-500 text-slate-950 shadow-md shadow-cyan-500/20"
                  : "text-slate-400 hover:text-white"
              }`}
              title="Show full tabular numerical spreadsheet view"
            >
              <Table className="w-3.5 h-3.5" />
              <span>Data Table</span>
            </button>

            <button
              onClick={() => handleLayoutModeChange("SPLIT")}
              className={`flex items-center space-x-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg font-bold transition-all whitespace-nowrap shrink-0 ${
                layoutMode === "SPLIT"
                  ? "bg-cyan-500 text-slate-950 shadow-md shadow-cyan-500/20"
                  : "text-slate-400 hover:text-white"
              }`}
              title="Show graphical log and tabular data side-by-side"
            >
              <Columns className="w-3.5 h-3.5" />
              <span>Split View</span>
            </button>

            <button
              onClick={() => handleLayoutModeChange("VIEW_3D")}
              className={`flex items-center space-x-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg font-bold transition-all whitespace-nowrap shrink-0 ${
                layoutMode === "VIEW_3D"
                  ? "bg-gradient-to-r from-cyan-400 to-emerald-400 text-slate-950 shadow-md shadow-cyan-500/25"
                  : "text-slate-300 hover:text-cyan-300"
              }`}
              title="Inspect interactive 3D Borehole Cylinder & Caliper Mesh"
            >
              <Box className="w-3.5 h-3.5" />
              <span>3D Borehole</span>
            </button>
          </div>

          {/* Zoom & Scale Controls (For Graph & Split Views) */}
          {(layoutMode === "GRAPH" || layoutMode === "SPLIT") && (
            <>
              {/* Vertical Zoom Controls (Item 21: Zoom in / Normal / Zoom out) */}
              <div className="flex items-center bg-wellqc-card border border-wellqc-border rounded-xl p-1 text-[10px]">
                {[
                  { label: "Zoom in", zoom: 2.5 },
                  { label: "Normal", zoom: 1.0 },
                  { label: "Zoom out", zoom: 0.6 },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setZoomLevel(preset.zoom)}
                    className={`px-2 py-1 rounded-lg font-bold transition-colors ${
                      Math.abs(zoomLevel - preset.zoom) < 0.05
                        ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
                        : "text-slate-400 hover:text-white"
                    }`}
                    title={`Set vertical zoom to ${preset.label}`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center space-x-1 bg-wellqc-card border border-wellqc-border rounded-xl p-1">
              <button
                onClick={() => setZoomLevel((z) => Math.min(z + 0.25, 3.0))}
                className="p-1.5 text-slate-300 hover:text-cyan-400"
                title="Zoom In Vertical Scale"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                onClick={() => setZoomLevel((z) => Math.max(z - 0.25, 0.6))}
                className="p-1.5 text-slate-300 hover:text-cyan-400"
                title="Zoom Out Vertical Scale"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                onClick={() => setZoomLevel(1)}
                className="p-1.5 text-slate-300 hover:text-cyan-400"
                title="Reset Scale"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
            </div>
            </>
          )}
        </div>
      </div>

      {/* RENDER VIEW ACCORDING TO LAYOUT MODE */}

      {/* 1. GRAPH ONLY MODE */}
      {layoutMode === "GRAPH" && renderGraphLog()}

      {/* 2. SPLIT VIEW (SIDE-BY-SIDE GRAPH LOG & TABULAR DATA) */}
      {layoutMode === "SPLIT" && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-6 space-y-3 overflow-hidden">
            <div className="flex items-center justify-between px-2 py-1 text-xs font-mono text-slate-400">
              <span className="font-bold text-white flex items-center space-x-1.5">
                <LineChart className="w-3.5 h-3.5 text-cyan-400" />
                <span>Wireline Curves Track ({selectedTracks.length} Active)</span>
              </span>
              <span>Vertical Scale: {Math.round(zoomLevel * 100)}%</span>
            </div>
            {renderGraphLog()}
          </div>

          <div className="xl:col-span-6 space-y-3">
            <div className="flex items-center justify-between px-2 py-1 text-xs font-mono text-slate-400">
              <span className="font-bold text-white flex items-center space-x-1.5">
                <Table className="w-3.5 h-3.5 text-cyan-400" />
                <span>Synchronized Tabular Sheet</span>
              </span>
              <span>Click a row to locate on track</span>
            </div>
            <WellLogDataTable
              wellName={wellName}
              depthUnit={depthUnit}
              curvesData={curvesData}
              anomalies={anomalies}
              isCompact={true}
              selectedDepth={selectedDepth}
              onDepthSelect={(d) => setSelectedDepth(d)}
            />
          </div>
        </div>
      )}

      {/* 3. TABLE ONLY MODE */}
      {layoutMode === "TABLE" && (
        <WellLogDataTable
          wellName={wellName}
          depthUnit={depthUnit}
          curvesData={curvesData}
          anomalies={anomalies}
          isCompact={false}
          selectedDepth={selectedDepth}
          onDepthSelect={(d: number) => setSelectedDepth(d)}
        />
      )}

      {/* 4. INTERACTIVE 3D BOREHOLE CYLINDER & CALIPER MESH MODE */}
      {layoutMode === "VIEW_3D" && (
        <Borehole3DViewer
          wellName={wellName}
          depthUnit={depthUnit}
          startDepth={minDepth}
          stopDepth={maxDepth}
          curvesData={curvesData}
          anomalies={anomalies}
          selectedDepth={selectedDepth}
          onDepthSelect={(d: number) => setSelectedDepth(d)}
        />
      )}

      {/* Interactive Cursor Floating Inspection Tooltip */}
      {renderFloatingTooltip()}
    </div>
  );
}

export const LogViewer = WellLogViewer;
