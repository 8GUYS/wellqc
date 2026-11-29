/**
 * Petrophysical Color Fill, Lithology Ramp & Crossover Geometry Helpers
 * Generates SVG area polygons and crossover regions for wireline log tracks.
 */

export function isValidSample(val: number | null | undefined): val is number {
  return (
    val !== null &&
    val !== undefined &&
    !Number.isNaN(val) &&
    Number.isFinite(val) &&
    val !== -999.25 &&
    val !== -9999 &&
    val !== -999
  );
}

export interface GradientStop {
  offset: string;
  color: string;
  opacity: number;
}

export interface TrackFillSpec {
  kind: "LITHOLOGY_GR" | "HYDROCARBON_RT" | "CALIPER_WASHOUT" | "POROSITY_DENSITY" | "GENERIC";
  stops: GradientStop[];
  rightFillColor?: string;
  rightFillOpacity?: number;
}

/**
 * Returns authentic SPE/petrophysical horizontal gradient stops for a curve track.
 */
export function getTrackFillSpec(
  standardMnemonic: string,
  category: string,
  baseColor: string,
  isDark: boolean
): TrackFillSpec {
  const m = standardMnemonic.toUpperCase();
  const cat = category.toUpperCase();

  if (m === "GR" || cat === "GAMMA") {
    return {
      kind: "LITHOLOGY_GR",
      // Left (0 GAPI = Clean Sandstone Yellow) -> Mid (Silty Sand Olive) -> Right (150 GAPI = Shale Brown/Slate)
      stops: isDark
        ? [
            { offset: "0%", color: "#facc15", opacity: 0.48 },
            { offset: "30%", color: "#eab308", opacity: 0.42 },
            { offset: "55%", color: "#a3e635", opacity: 0.34 },
            { offset: "78%", color: "#a16207", opacity: 0.36 },
            { offset: "100%", color: "#64748b", opacity: 0.42 },
          ]
        : [
            { offset: "0%", color: "#fde047", opacity: 0.55 },
            { offset: "32%", color: "#facc15", opacity: 0.48 },
            { offset: "55%", color: "#bef264", opacity: 0.40 },
            { offset: "78%", color: "#b45309", opacity: 0.32 },
            { offset: "100%", color: "#78716c", opacity: 0.36 },
          ],
      rightFillColor: isDark ? "#475569" : "#94a3b8",
      rightFillOpacity: isDark ? 0.16 : 0.18,
    };
  }

  if (m === "RT" || m === "ILD" || m === "LLD" || cat === "RESISTIVITY") {
    return {
      kind: "HYDROCARBON_RT",
      // Low resistivity (Brine Blue) -> Transition (Cyan/Green) -> High resistivity (Hydrocarbon Pay Amber/Crimson)
      stops: isDark
        ? [
            { offset: "0%", color: "#1d4ed8", opacity: 0.12 },
            { offset: "35%", color: "#06b6d4", opacity: 0.22 },
            { offset: "65%", color: "#f59e0b", opacity: 0.36 },
            { offset: "100%", color: "#ef4444", opacity: 0.50 },
          ]
        : [
            { offset: "0%", color: "#3b82f6", opacity: 0.10 },
            { offset: "35%", color: "#06b6d4", opacity: 0.18 },
            { offset: "65%", color: "#f59e0b", opacity: 0.32 },
            { offset: "100%", color: "#dc2626", opacity: 0.45 },
          ],
    };
  }

  if (m === "CALI" || m === "CAL" || cat === "CALIPER") {
    return {
      kind: "CALIPER_WASHOUT",
      stops: isDark
        ? [
            { offset: "0%", color: "#8b5cf6", opacity: 0.12 },
            { offset: "100%", color: "#f43f5e", opacity: 0.35 },
          ]
        : [
            { offset: "0%", color: "#7c3aed", opacity: 0.10 },
            { offset: "100%", color: "#e11d48", opacity: 0.28 },
          ],
    };
  }

  if (m === "RHOB" || m === "NPHI" || cat === "DENSITY" || cat === "POROSITY") {
    return {
      kind: "POROSITY_DENSITY",
      stops: isDark
        ? [
            { offset: "0%", color: baseColor, opacity: 0.08 },
            { offset: "100%", color: baseColor, opacity: 0.30 },
          ]
        : [
            { offset: "0%", color: baseColor, opacity: 0.06 },
            { offset: "100%", color: baseColor, opacity: 0.24 },
          ],
    };
  }

  return {
    kind: "GENERIC",
    stops: isDark
      ? [
          { offset: "0%", color: baseColor, opacity: 0.05 },
          { offset: "100%", color: baseColor, opacity: 0.28 },
        ]
      : [
          { offset: "0%", color: baseColor, opacity: 0.05 },
          { offset: "100%", color: baseColor, opacity: 0.22 },
        ],
  };
}

/**
 * Builds closed SVG path strings for contiguous non-null runs, anchored horizontally at `anchorX`.
 * Breaking at null values ensures missing telemetry gaps are never falsely shaded.
 */
export function buildAreaFillPaths(
  series: number[],
  depthArr: number[],
  mapValueToX: (val: number, min: number, max: number, width: number, isLog: boolean) => number,
  mapDepthToY: (depth: number) => number,
  minVal: number,
  maxVal: number,
  isLogScale: boolean,
  startIdx: number,
  endIdx: number,
  anchorX: number = 0
): string[] {
  const paths: string[] = [];
  let run: { x: number; y: number }[] = [];

  const flushRun = () => {
    if (run.length >= 2) {
      const first = run[0];
      const last = run[run.length - 1];
      const coords = run.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" L ");
      paths.push(
        `M ${anchorX.toFixed(1)},${first.y.toFixed(1)} L ${coords} L ${anchorX.toFixed(1)},${last.y.toFixed(1)} Z`
      );
    }
    run = [];
  };

  for (let idx = startIdx; idx <= endIdx && idx < series.length && idx < depthArr.length; idx++) {
    const val = series[idx];
    if (isValidSample(val)) {
      const x = mapValueToX(val, minVal, maxVal, 100, isLogScale);
      const y = mapDepthToY(depthArr[idx]);
      run.push({ x, y });
    } else {
      flushRun();
    }
  }
  flushRun();

  return paths;
}

/**
 * Builds washout (CALI > bitSize) and mudcake (CALI < bitSize) SVG polygons
 * relative to a nominal bit size vertical reference line.
 */
export function buildCaliperWashoutPaths(
  series: number[],
  depthArr: number[],
  mapValueToX: (val: number, min: number, max: number, width: number, isLog: boolean) => number,
  mapDepthToY: (depth: number) => number,
  minVal: number,
  maxVal: number,
  startIdx: number,
  endIdx: number,
  bitSize: number = 8.5
): { washoutPaths: string[]; mudcakePaths: string[]; bitSizeX: number } {
  const bitSizeX = mapValueToX(bitSize, minVal, maxVal, 100, false);
  const washoutPaths: string[] = [];
  const mudcakePaths: string[] = [];

  let washRun: { x: number; y: number }[] = [];
  let mudRun: { x: number; y: number }[] = [];

  const flush = (run: { x: number; y: number }[], target: string[]) => {
    if (run.length >= 2) {
      const first = run[0];
      const last = run[run.length - 1];
      const coords = run.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" L ");
      target.push(
        `M ${bitSizeX.toFixed(1)},${first.y.toFixed(1)} L ${coords} L ${bitSizeX.toFixed(1)},${last.y.toFixed(1)} Z`
      );
    }
  };

  for (let idx = startIdx; idx <= endIdx && idx < series.length && idx < depthArr.length; idx++) {
    const val = series[idx];
    if (!isValidSample(val)) {
      flush(washRun, washoutPaths);
      washRun = [];
      flush(mudRun, mudcakePaths);
      mudRun = [];
      continue;
    }

    const x = mapValueToX(val, minVal, maxVal, 100, false);
    const y = mapDepthToY(depthArr[idx]);

    if (x > bitSizeX) {
      if (mudRun.length > 0) {
        flush(mudRun, mudcakePaths);
        mudRun = [];
      }
      washRun.push({ x, y });
    } else if (x < bitSizeX) {
      if (washRun.length > 0) {
        flush(washRun, washoutPaths);
        washRun = [];
      }
      mudRun.push({ x, y });
    } else {
      flush(washRun, washoutPaths);
      washRun = [];
      flush(mudRun, mudcakePaths);
      mudRun = [];
    }
  }

  flush(washRun, washoutPaths);
  flush(mudRun, mudcakePaths);

  return { washoutPaths, mudcakePaths, bitSizeX };
}

/**
 * Builds Density (RHOB) vs Neutron (NPHI) crossover polygons.
 * Uses compatible limestone/sandstone scales:
 *   RHOB: 1.65 (left) -> 2.65 (right) g/cm3
 *   NPHI: 0.60 (left) -> 0.00 (right) v/v (auto-normalizes percentage 0-60% -> 0-0.60)
 *
 * When xRhob < xNphi (Density deflects left of Neutron), that indicates Gas / Light Hydrocarbon Crossover.
 * When xRhob > xNphi, that indicates Shale / Heavy Matrix separation.
 */
export function buildDensityNeutronCrossover(
  rhobSeries: number[],
  nphiSeries: number[],
  depthArr: number[],
  mapValueToX: (val: number, min: number, max: number, width: number, isLog: boolean) => number,
  mapDepthToY: (depth: number) => number,
  rhobMin: number,
  rhobMax: number,
  startIdx: number,
  endIdx: number
): { gasPaths: string[]; shalePaths: string[]; nphiOverlayPoints: string } {
  const gasPaths: string[] = [];
  const shalePaths: string[] = [];
  const overlayPts: string[] = [];

  // Detect if NPHI is in percentage (0-60) vs decimal (0-0.60)
  let maxNphiSeen = 0;
  for (let i = startIdx; i <= endIdx && i < nphiSeries.length; i++) {
    const v = nphiSeries[i];
    if (isValidSample(v) && v > maxNphiSeen) maxNphiSeen = v;
  }
  const nphiScaleFactor = maxNphiSeen > 1.5 ? 0.01 : 1.0;

  let gasRun: { xR: number; xN: number; y: number }[] = [];
  let shaleRun: { xR: number; xN: number; y: number }[] = [];

  const flushBand = (run: { xR: number; xN: number; y: number }[], target: string[]) => {
    if (run.length >= 2) {
      const forward = run.map((p) => `${p.xR.toFixed(1)},${p.y.toFixed(1)}`).join(" L ");
      const backward = [...run]
        .reverse()
        .map((p) => `${p.xN.toFixed(1)},${p.y.toFixed(1)}`)
        .join(" L ");
      target.push(`M ${forward} L ${backward} Z`);
    }
  };

  for (
    let idx = startIdx;
    idx <= endIdx && idx < rhobSeries.length && idx < nphiSeries.length && idx < depthArr.length;
    idx++
  ) {
    const rVal = rhobSeries[idx];
    const nRaw = nphiSeries[idx];
    const y = mapDepthToY(depthArr[idx]);

    if (isValidSample(nRaw)) {
      const nDec = nRaw * nphiScaleFactor;
      // Inverted Neutron scale: 0.60 at x=0 (left), 0.00 at x=100 (right)
      const xN = 100 - mapValueToX(nDec, 0.0, 0.6, 100, false);
      overlayPts.push(`${xN.toFixed(1)},${y.toFixed(1)}`);

      if (isValidSample(rVal)) {
        const xR = mapValueToX(rVal, rhobMin, rhobMax, 100, false);
        if (xR < xN) {
          if (shaleRun.length > 0) {
            flushBand(shaleRun, shalePaths);
            shaleRun = [];
          }
          gasRun.push({ xR, xN, y });
        } else {
          if (gasRun.length > 0) {
            flushBand(gasRun, gasPaths);
            gasRun = [];
          }
          shaleRun.push({ xR, xN, y });
        }
      } else {
        flushBand(gasRun, gasPaths);
        gasRun = [];
        flushBand(shaleRun, shalePaths);
        shaleRun = [];
      }
    } else {
      flushBand(gasRun, gasPaths);
      gasRun = [];
      flushBand(shaleRun, shalePaths);
      shaleRun = [];
    }
  }

  flushBand(gasRun, gasPaths);
  flushBand(shaleRun, shalePaths);

  return {
    gasPaths,
    shalePaths,
    nphiOverlayPoints: overlayPts.join(" "),
  };
}
