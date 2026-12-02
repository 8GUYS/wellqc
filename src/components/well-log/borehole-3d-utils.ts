/**
 * 3D Borehole Cylinder, Caliper Mesh, Log Ribbons & Minimum Curvature Trajectory Helpers
 */

import { isValidSample } from "./petrophysical-fills";

export type ColorPaletteId = "LITHOLOGY" | "HYDROCARBON" | "THERMAL" | "VIRIDIS";

export interface ColorPaletteMeta {
  id: ColorPaletteId;
  label: string;
  description: string;
  cssGradient: string;
  stops: { t: number; rgb: [number, number, number] }[];
}

export const COLOR_PALETTES: Record<ColorPaletteId, ColorPaletteMeta> = {
  LITHOLOGY: {
    id: "LITHOLOGY",
    label: "Lithology (Sand → Shale)",
    description: "Yellow clean sand to olive silt and dark shale",
    cssGradient: "linear-gradient(to right, #facc15, #a3e635, #a16207, #475569)",
    stops: [
      { t: 0.0, rgb: [0.98, 0.80, 0.08] },
      { t: 0.35, rgb: [0.64, 0.90, 0.21] },
      { t: 0.70, rgb: [0.63, 0.38, 0.03] },
      { t: 1.0, rgb: [0.28, 0.33, 0.41] },
    ],
  },
  HYDROCARBON: {
    id: "HYDROCARBON",
    label: "Hydrocarbon (Brine → Pay)",
    description: "Deep brine blue to amber and crimson pay zone",
    cssGradient: "linear-gradient(to right, #1d4ed8, #06b6d4, #f59e0b, #ef4444)",
    stops: [
      { t: 0.0, rgb: [0.11, 0.31, 0.85] },
      { t: 0.35, rgb: [0.02, 0.71, 0.83] },
      { t: 0.70, rgb: [0.96, 0.62, 0.04] },
      { t: 1.0, rgb: [0.94, 0.27, 0.27] },
    ],
  },
  THERMAL: {
    id: "THERMAL",
    label: "Thermal Spectrum",
    description: "Cool indigo through cyan and gold to hot rose",
    cssGradient: "linear-gradient(to right, #312e81, #06b6d4, #10b981, #facc15, #f43f5e)",
    stops: [
      { t: 0.0, rgb: [0.19, 0.18, 0.51] },
      { t: 0.28, rgb: [0.02, 0.71, 0.83] },
      { t: 0.55, rgb: [0.06, 0.73, 0.51] },
      { t: 0.80, rgb: [0.98, 0.80, 0.08] },
      { t: 1.0, rgb: [0.96, 0.25, 0.37] },
    ],
  },
  VIRIDIS: {
    id: "VIRIDIS",
    label: "Scientific Viridis",
    description: "Perceptually uniform purple to teal and bright yellow",
    cssGradient: "linear-gradient(to right, #440154, #3b528b, #21918c, #5ec962, #fde725)",
    stops: [
      { t: 0.0, rgb: [0.27, 0.0, 0.33] },
      { t: 0.25, rgb: [0.23, 0.32, 0.55] },
      { t: 0.50, rgb: [0.13, 0.57, 0.55] },
      { t: 0.75, rgb: [0.37, 0.79, 0.38] },
      { t: 1.0, rgb: [0.99, 0.91, 0.15] },
    ],
  },
};

export function sampleColorMap(tRaw: number, palette: ColorPaletteId): [number, number, number] {
  const t = Math.max(0, Math.min(1, Number.isFinite(tRaw) ? tRaw : 0));
  const stops = COLOR_PALETTES[palette]?.stops || COLOR_PALETTES.LITHOLOGY.stops;

  if (t <= stops[0].t) return stops[0].rgb;
  const last = stops[stops.length - 1];
  if (t >= last.t) return last.rgb;

  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a.t && t <= b.t) {
      const f = (t - a.t) / Math.max(1e-6, b.t - a.t);
      return [
        a.rgb[0] + (b.rgb[0] - a.rgb[0]) * f,
        a.rgb[1] + (b.rgb[1] - a.rgb[1]) * f,
        a.rgb[2] + (b.rgb[2] - a.rgb[2]) * f,
      ];
    }
  }
  return last.rgb;
}

export function getDefaultPaletteForCurve(standardMnemonic: string, category: string): ColorPaletteId {
  const m = standardMnemonic.toUpperCase();
  const c = category.toUpperCase();
  if (m === "GR" || c === "GAMMA") return "LITHOLOGY";
  if (m === "RT" || m === "ILD" || m === "LLD" || c === "RESISTIVITY") return "HYDROCARBON";
  if (m === "DT" || m === "RHOB" || m === "NPHI") return "THERMAL";
  return "VIRIDIS";
}

export function normalizeCurveSample(
  val: number,
  minVal: number,
  maxVal: number,
  isLogScale: boolean
): number {
  if (!isValidSample(val)) return -1;
  if (isLogScale) {
    const safeMin = Math.max(0.01, minVal);
    const safeMax = Math.max(safeMin * 10, maxVal);
    const safeVal = Math.max(safeMin, Math.min(safeMax, val));
    return (Math.log10(safeVal) - Math.log10(safeMin)) / (Math.log10(safeMax) - Math.log10(safeMin));
  }
  const span = Math.max(1e-6, maxVal - minVal);
  return Math.max(0, Math.min(1, (val - minVal) / span));
}

export interface TrajectoryPoint {
  md: number;
  tvd: number;
  northing: number;
  easting: number;
}

/**
 * Industry-standard SPE Minimum Curvature Method for 3D directional survey trajectories.
 * Converts Measured Depth (MD), Inclination (deg), and Azimuth (deg) into (Northing, Easting, TVD).
 */
export function computeMinimumCurvaturePath(
  depthArr: number[],
  inclSeries?: number[],
  azimSeries?: number[]
): TrajectoryPoint[] {
  const n = depthArr.length;
  if (n === 0) return [];

  const points: TrajectoryPoint[] = [
    { md: depthArr[0], tvd: depthArr[0], northing: 0, easting: 0 },
  ];

  const hasSurvey = Boolean(inclSeries && inclSeries.length === n);

  let tvd = depthArr[0];
  let north = 0;
  let east = 0;

  for (let i = 1; i < n; i++) {
    const dMd = depthArr[i] - depthArr[i - 1];
    if (!hasSurvey || dMd <= 0) {
      tvd += Math.max(0, dMd);
      points.push({ md: depthArr[i], tvd, northing: north, easting: east });
      continue;
    }

    const i1Raw = inclSeries![i - 1];
    const i2Raw = inclSeries![i];
    const a1Raw = azimSeries ? azimSeries[i - 1] : 0;
    const a2Raw = azimSeries ? azimSeries[i] : 0;

    const i1 = (isValidSample(i1Raw) ? i1Raw : 0) * (Math.PI / 180);
    const i2 = (isValidSample(i2Raw) ? i2Raw : 0) * (Math.PI / 180);
    const a1 = (isValidSample(a1Raw) ? a1Raw : 0) * (Math.PI / 180);
    const a2 = (isValidSample(a2Raw) ? a2Raw : 0) * (Math.PI / 180);

    const cosDl = Math.max(
      -1,
      Math.min(1, Math.cos(i2 - i1) - Math.sin(i1) * Math.sin(i2) * (1 - Math.cos(a2 - a1)))
    );
    const dl = Math.acos(cosDl);
    const rf = dl > 1e-5 ? (2 / dl) * Math.tan(dl / 2) : 1.0;

    const dNorth = 0.5 * dMd * (Math.sin(i1) * Math.cos(a1) + Math.sin(i2) * Math.cos(a2)) * rf;
    const dEast = 0.5 * dMd * (Math.sin(i1) * Math.sin(a1) + Math.sin(i2) * Math.sin(a2)) * rf;
    const dTvd = 0.5 * dMd * (Math.cos(i1) + Math.cos(i2)) * rf;

    north += dNorth;
    east += dEast;
    tvd += dTvd;

    points.push({ md: depthArr[i], tvd, northing: north, easting: east });
  }

  return points;
}

export interface BoreholeRingSample {
  depth: number;
  tvd: number;
  centerX: number;
  centerZ: number;
  sampleIdx: number;
  attrVal: number | null;
  normalizedAttr: number; // -1 if null
  caliVal: number | null;
  bitSizeVal: number;
  radius: number;
  grVal: number | null;
  rtVal: number | null;
  rhobVal: number | null;
  nphiVal: number | null;
  grNorm: number; // -1 if unavailable
  rtNorm: number; // -1 if unavailable
}

export interface FormationClassification {
  lithology: string;
  lithologyColor: string;
  fluid: string;
  fluidColor: string;
  boreholeState: string;
  boreholeColor: string;
  summary: string;
}

/**
 * Classifies geological facies (Sand, Silty Sand, Shale, Dense Rock/Carbonate),
 * pore fluid content (Water/Brine, Hydrocarbon Pay, Transition, Seal), and borehole condition
 * from real wireline readings at a hovered 3D depth.
 */
export function classifyFormationAtDepth(params: {
  grVal: number | null;
  rtVal: number | null;
  rhobVal: number | null;
  nphiVal: number | null;
  caliVal: number | null;
  bitSizeVal: number;
}): FormationClassification {
  const { grVal, rtVal, rhobVal, nphiVal, caliVal, bitSizeVal } = params;

  // 1. Lithology / Rock Type
  let lithology = "Unclassified Formation";
  let lithologyColor = "#94a3b8";
  let isReservoirRock = false;

  if (grVal !== null && isValidSample(grVal)) {
    if (grVal < 45) {
      if (rhobVal !== null && isValidSample(rhobVal) && rhobVal >= 2.68) {
        lithology = "Dense Carbonate / Tight Rock";
        lithologyColor = "#38bdf8";
      } else {
        lithology = "Clean Reservoir Sandstone";
        lithologyColor = "#facc15";
        isReservoirRock = true;
      }
    } else if (grVal < 75) {
      lithology = "Silty / Shaly Sandstone";
      lithologyColor = "#a3e635";
      isReservoirRock = true;
    } else if (grVal < 105) {
      lithology = "Siltstone / Sandy Shale";
      lithologyColor = "#d97706";
    } else {
      lithology = "Marine Shale / Claystone (Caprock)";
      lithologyColor = "#64748b";
    }
  } else if (rhobVal !== null && isValidSample(rhobVal)) {
    if (rhobVal >= 2.68) {
      lithology = "Dense Rocky Carbonate";
      lithologyColor = "#38bdf8";
    } else if (rhobVal <= 2.35) {
      lithology = "Porous Sandstone Interval";
      lithologyColor = "#facc15";
      isReservoirRock = true;
    } else {
      lithology = "Consolidated Sedimentary Rock";
      lithologyColor = "#a3e635";
    }
  }

  // Detect Density-Neutron Gas Crossover
  const nphiDec =
    nphiVal !== null && isValidSample(nphiVal)
      ? nphiVal > 1.5
        ? nphiVal * 0.01
        : nphiVal
      : null;
  const hasGasCrossover =
    rhobVal !== null &&
    isValidSample(rhobVal) &&
    nphiDec !== null &&
    rhobVal < 2.25 &&
    nphiDec < 0.22;

  // 2. Fluid / Pore Content
  let fluid = "No Resistivity Data";
  let fluidColor = "#94a3b8";

  if (rtVal !== null && isValidSample(rtVal)) {
    if (!isReservoirRock && grVal !== null && grVal >= 85) {
      fluid = "Impermeable Seal (Bound Water)";
      fluidColor = "#64748b";
    } else if (hasGasCrossover && rtVal >= 10) {
      fluid = "Gas / Light Hydrocarbon Pay";
      fluidColor = "#facc15";
    } else if (rtVal >= 20) {
      fluid = "Hydrocarbon Pay Zone (Oil/Gas)";
      fluidColor = "#ef4444";
    } else if (rtVal >= 5) {
      fluid = "Transition / Residual Oil Show";
      fluidColor = "#f59e0b";
    } else {
      fluid = "Water-Bearing Zone (Brine)";
      fluidColor = "#3b82f6";
    }
  } else if (hasGasCrossover) {
    fluid = "Possible Gas Crossover";
    fluidColor = "#facc15";
  }

  // 3. Borehole Mechanical State
  let boreholeState = "In-Gauge Borehole";
  let boreholeColor = "#10b981";
  if (caliVal !== null && isValidSample(caliVal) && bitSizeVal > 0) {
    const delta = caliVal - bitSizeVal;
    if (delta > 1.5) {
      boreholeState = `Severe Washout (+${delta.toFixed(1)}")`;
      boreholeColor = "#f43f5e";
    } else if (delta > 0.5) {
      boreholeState = `Minor Washout (+${delta.toFixed(1)}")`;
      boreholeColor = "#f59e0b";
    } else if (delta < -0.3) {
      boreholeState = `Mudcake Buildup (${delta.toFixed(1)}")`;
      boreholeColor = "#eab308";
    }
  }

  const summary = `${lithology} • ${fluid}`;
  return {
    lithology,
    lithologyColor,
    fluid,
    fluidColor,
    boreholeState,
    boreholeColor,
    summary,
  };
}

export function computeRingRadius(
  caliVal: number | null,
  baseRadius: number,
  bitSize: number = 8.5,
  useCaliperMesh: boolean = true
): number {
  if (!useCaliperMesh || caliVal === null || !isValidSample(caliVal) || bitSize <= 0) {
    return baseRadius;
  }
  const ratio = Math.max(0.55, Math.min(2.2, caliVal / bitSize));
  return baseRadius * ratio;
}

export interface BuildRingsOptions {
  depthArr: number[];
  attrSeries: number[];
  caliSeries?: number[];
  bitSizeSeries?: number[];
  grSeries?: number[];
  rtSeries?: number[];
  rhobSeries?: number[];
  nphiSeries?: number[];
  trajectory?: TrajectoryPoint[];
  useTrajectory?: boolean;
  minVal: number;
  maxVal: number;
  isLogScale: boolean;
  baseRadius: number;
  nominalBitSize: number;
  useCaliperMesh: boolean;
  clipStartDepth?: number;
  clipEndDepth?: number;
  maxRings?: number;
}

/**
 * Builds downsampled 3D rings within an optional [clipStartDepth, clipEndDepth] pay-zone focus window.
 * Supports per-depth Bit Size (BS), radial GR/RT log ribbons, and Minimum Curvature 3D trajectory offsets.
 */
export function buildBoreholeRingSamples(
  depthArrOrOpts: number[] | BuildRingsOptions,
  attrSeries?: number[],
  caliSeries?: number[] | undefined,
  minVal?: number,
  maxVal?: number,
  isLogScale?: boolean,
  baseRadius?: number,
  bitSize?: number,
  useCaliperMesh?: boolean,
  maxRings: number = 360
): BoreholeRingSample[] {
  const opts: BuildRingsOptions = Array.isArray(depthArrOrOpts)
    ? {
        depthArr: depthArrOrOpts,
        attrSeries: attrSeries || [],
        caliSeries,
        minVal: minVal ?? 0,
        maxVal: maxVal ?? 100,
        isLogScale: isLogScale ?? false,
        baseRadius: baseRadius ?? 1.25,
        nominalBitSize: bitSize ?? 8.5,
        useCaliperMesh: useCaliperMesh ?? true,
        maxRings,
      }
    : depthArrOrOpts;

  const { depthArr } = opts;
  const n = depthArr.length;
  if (n === 0) return [];

  // Resolve clip index bounds
  const loDepth = opts.clipStartDepth ?? depthArr[0];
  const hiDepth = opts.clipEndDepth ?? depthArr[n - 1];
  let startIdx = 0;
  let endIdx = n - 1;
  while (startIdx < n - 1 && depthArr[startIdx] < loDepth) startIdx++;
  while (endIdx > startIdx && depthArr[endIdx] > hiDepth) endIdx--;

  const spanCount = endIdx - startIdx + 1;
  if (spanCount < 2) {
    startIdx = 0;
    endIdx = n - 1;
  }

  const effectiveCount = endIdx - startIdx + 1;
  const ringCount = Math.min(effectiveCount, Math.max(2, opts.maxRings ?? 360));

  // Normalize horizontal trajectory offset to fit comfortably in 3D viewport (max lateral spread ~4.5 units)
  const traj = opts.useTrajectory && opts.trajectory && opts.trajectory.length === n ? opts.trajectory : null;
  let trajScale = 0;
  let originN = 0;
  let originE = 0;
  if (traj) {
    originN = traj[startIdx].northing;
    originE = traj[startIdx].easting;
    let maxLateral = 0;
    for (let i = startIdx; i <= endIdx; i++) {
      const dn = Math.abs(traj[i].northing - originN);
      const de = Math.abs(traj[i].easting - originE);
      if (dn > maxLateral) maxLateral = dn;
      if (de > maxLateral) maxLateral = de;
    }
    if (maxLateral > 1) {
      trajScale = 4.2 / maxLateral;
    }
  }

  const rings: BoreholeRingSample[] = [];
  for (let i = 0; i < ringCount; i++) {
    const sampleIdx =
      ringCount === 1
        ? startIdx
        : Math.min(endIdx, startIdx + Math.round((i / (ringCount - 1)) * (endIdx - startIdx)));

    const depth = depthArr[sampleIdx];
    const tvd = traj ? traj[sampleIdx].tvd : depth;
    const centerX = traj ? (traj[sampleIdx].easting - originE) * trajScale : 0;
    const centerZ = traj ? (traj[sampleIdx].northing - originN) * trajScale : 0;

    const rawAttr = opts.attrSeries[sampleIdx];
    const attrVal = isValidSample(rawAttr) ? rawAttr : null;
    const normalizedAttr =
      attrVal !== null ? normalizeCurveSample(attrVal, opts.minVal, opts.maxVal, opts.isLogScale) : -1;

    const rawBs = opts.bitSizeSeries ? opts.bitSizeSeries[sampleIdx] : undefined;
    const bitSizeVal = isValidSample(rawBs) && rawBs > 2 && rawBs < 36 ? rawBs : opts.nominalBitSize;

    const rawCali = opts.caliSeries ? opts.caliSeries[sampleIdx] : undefined;
    const caliVal = isValidSample(rawCali) ? rawCali : null;
    const radius = computeRingRadius(caliVal, opts.baseRadius, bitSizeVal, opts.useCaliperMesh);

    const rawGr = opts.grSeries ? opts.grSeries[sampleIdx] : undefined;
    const grVal = isValidSample(rawGr) ? rawGr : null;
    const grNorm = grVal !== null ? normalizeCurveSample(grVal, 0, 150, false) : -1;

    const rawRt = opts.rtSeries ? opts.rtSeries[sampleIdx] : undefined;
    const rtVal = isValidSample(rawRt) ? rawRt : null;
    const rtNorm = rtVal !== null ? normalizeCurveSample(rtVal, 0.2, 2000, true) : -1;

    const rawRhob = opts.rhobSeries ? opts.rhobSeries[sampleIdx] : undefined;
    const rhobVal = isValidSample(rawRhob) ? rawRhob : null;

    const rawNphi = opts.nphiSeries ? opts.nphiSeries[sampleIdx] : undefined;
    const nphiVal = isValidSample(rawNphi) ? rawNphi : null;

    rings.push({
      depth,
      tvd,
      centerX,
      centerZ,
      sampleIdx,
      attrVal,
      normalizedAttr,
      caliVal,
      bitSizeVal,
      radius,
      grVal,
      rtVal,
      rhobVal,
      nphiVal,
      grNorm,
      rtNorm,
    });
  }

  return rings;
}

export interface NetPayInterval {
  startDepth: number;
  endDepth: number;
  thickness: number;
  startIdx: number;
  endIdx: number;
  payType: "GAS_CROSSOVER" | "HYDROCARBON_PAY";
  avgRt: number | null;
  avgGr: number | null;
}

export interface FormationTop3D {
  id: string;
  name: string;
  topDepth: number;
  source: "MARKER" | "AUTO";
  color: string;
}

/**
 * Detects contiguous Hydrocarbon Pay & RHOB-NPHI Gas Crossover intervals along the 3D borehole
 * and computes aggregate Net Pay thickness in the well's native depth unit.
 */
export function detectNetPayIntervals(ringSamples: BoreholeRingSample[]): {
  intervals: NetPayInterval[];
  totalThickness: number;
} {
  if (ringSamples.length < 2) return { intervals: [], totalThickness: 0 };

  const classifyRingPay = (r: BoreholeRingSample): "GAS_CROSSOVER" | "HYDROCARBON_PAY" | null => {
    // Must be clean-to-silty reservoir rock if GR is available
    if (r.grVal !== null && r.grVal > 70) return null;

    const nphiDec =
      r.nphiVal !== null
        ? r.nphiVal > 1.5
          ? r.nphiVal * 0.01
          : r.nphiVal
        : null;
    const hasGasCrossover =
      r.rhobVal !== null &&
      nphiDec !== null &&
      r.rhobVal < 2.28 &&
      nphiDec < 0.24;

    if (hasGasCrossover && (r.rtVal === null || r.rtVal >= 8)) {
      return "GAS_CROSSOVER";
    }
    if (r.rtVal !== null && r.rtVal >= 15) {
      return "HYDROCARBON_PAY";
    }
    return null;
  };

  const intervals: NetPayInterval[] = [];
  let inPay = false;
  let startIdx = 0;
  let hasGas = false;
  let rtSum = 0;
  let rtCnt = 0;
  let grSum = 0;
  let grCnt = 0;

  const flushInterval = (endIdx: number) => {
    if (endIdx - startIdx < 1) return; // Require at least 2 contiguous rings
    const startDepth = ringSamples[startIdx].depth;
    const endDepth = ringSamples[endIdx].depth;
    const thickness = Math.max(0, endDepth - startDepth);
    if (thickness <= 0) return;
    intervals.push({
      startDepth,
      endDepth,
      thickness,
      startIdx,
      endIdx,
      payType: hasGas ? "GAS_CROSSOVER" : "HYDROCARBON_PAY",
      avgRt: rtCnt > 0 ? rtSum / rtCnt : null,
      avgGr: grCnt > 0 ? grSum / grCnt : null,
    });
  };

  for (let i = 0; i < ringSamples.length; i++) {
    const r = ringSamples[i];
    const payKind = classifyRingPay(r);
    if (payKind) {
      if (!inPay) {
        inPay = true;
        startIdx = i;
        hasGas = payKind === "GAS_CROSSOVER";
        rtSum = 0;
        rtCnt = 0;
        grSum = 0;
        grCnt = 0;
      } else if (payKind === "GAS_CROSSOVER") {
        hasGas = true;
      }
      if (r.rtVal !== null) {
        rtSum += r.rtVal;
        rtCnt++;
      }
      if (r.grVal !== null) {
        grSum += r.grVal;
        grCnt++;
      }
    } else if (inPay) {
      flushInterval(i - 1);
      inPay = false;
    }
  }
  if (inPay) {
    flushInterval(ringSamples.length - 1);
  }

  const totalThickness = intervals.reduce((acc, it) => acc + it.thickness, 0);
  return { intervals, totalThickness };
}

/**
 * Automatically detects major lithological / stratigraphic bed boundaries from Gamma Ray (GR)
 * transitions when no explicit FormationMarker picks are stored for the well.
 */
export function detectAutoFormationTops(
  ringSamples: BoreholeRingSample[],
  maxTops: number = 5
): FormationTop3D[] {
  const n = ringSamples.length;
  if (n < 16) return [];

  const win = Math.max(3, Math.floor(n / 30));
  const minSpacing = Math.max(6, Math.floor(n / (maxTops + 1.5)));

  const candidates: { idx: number; score: number; intoSand: boolean; depth: number }[] = [];

  for (let i = win; i < n - win; i++) {
    let prevSum = 0;
    let prevCnt = 0;
    let nextSum = 0;
    let nextCnt = 0;

    for (let k = i - win; k < i; k++) {
      const v = ringSamples[k].grVal;
      if (v !== null) {
        prevSum += v;
        prevCnt++;
      }
    }
    for (let k = i; k < i + win; k++) {
      const v = ringSamples[k].grVal;
      if (v !== null) {
        nextSum += v;
        nextCnt++;
      }
    }
    if (prevCnt < 2 || nextCnt < 2) continue;

    const prevAvg = prevSum / prevCnt;
    const nextAvg = nextSum / nextCnt;
    const delta = nextAvg - prevAvg;
    if (Math.abs(delta) >= 22) {
      candidates.push({
        idx: i,
        score: Math.abs(delta),
        intoSand: delta < 0,
        depth: ringSamples[i].depth,
      });
    }
  }

  // Greedy non-maximum suppression by gradient magnitude
  candidates.sort((a, b) => b.score - a.score);
  const picked: typeof candidates = [];
  for (const c of candidates) {
    if (picked.length >= maxTops) break;
    if (picked.every((p) => Math.abs(p.idx - c.idx) >= minSpacing)) {
      picked.push(c);
    }
  }

  picked.sort((a, b) => a.depth - b.depth);

  let sandNum = 0;
  let shaleNum = 0;
  return picked.map((p, i) => {
    if (p.intoSand) {
      sandNum++;
      return {
        id: `auto-top-${i}`,
        name: `Sandstone Top S${sandNum}`,
        topDepth: p.depth,
        source: "AUTO" as const,
        color: "#facc15",
      };
    }
    shaleNum++;
    return {
      id: `auto-top-${i}`,
      name: `Shale Seal Top SH${shaleNum}`,
      topDepth: p.depth,
      source: "AUTO" as const,
      color: "#38bdf8",
    };
  });
}

// ============================================================================
// 3D Depth-Range Measurement Tool (MD/TVD Thickness, Avg Logs & Cement Excess)
// ============================================================================

export interface DepthRangeMeasurement {
  mdTop: number;
  mdBottom: number;
  mdThickness: number;
  tvdTop: number;
  tvdBottom: number;
  tvdThickness: number;
  depthUnit: string;
  sampleCount: number;
  avgGR: number | null;
  avgRT: number | null;
  avgRHOB: number | null;
  avgCaliperIn: number | null;
  nominalBitSizeIn: number;
  maxWashoutIn: number;
  nominalHoleVolumeFt3: number;
  actualHoleVolumeFt3: number;
  excessVolumeFt3: number;
  excessVolumeBbl: number;
  nominalHoleVolumeBbl: number;
  actualHoleVolumeBbl: number;
  excessPct: number;
}

const FT3_PER_BBL = 5.614583333;
const FT_PER_METER = 3.280839895;

/**
 * Computes petrophysical & drilling engineering interval metrics between two clicked depths:
 * - MD & TVD thickness
 * - Average GR, RT, RHOB, Caliper
 * - Open-hole volume & washout cement excess volume in ft³ and bbl (oilfield standard)
 */
export function computeDepthRangeMeasurement(params: {
  depthA: number;
  depthB: number;
  depthArr: number[];
  trajectory: TrajectoryPoint[];
  grSeries?: number[];
  rtSeries?: number[];
  rhobSeries?: number[];
  caliSeries?: number[];
  bitSizeSeries?: number[];
  defaultBitSizeIn?: number;
  depthUnit?: string;
}): DepthRangeMeasurement {
  const {
    depthA,
    depthB,
    depthArr,
    trajectory,
    grSeries,
    rtSeries,
    rhobSeries,
    caliSeries,
    bitSizeSeries,
    defaultBitSizeIn = 8.5,
    depthUnit = "FT",
  } = params;

  const mdTop = Math.min(depthA, depthB);
  const mdBottom = Math.max(depthA, depthB);
  const mdThickness = Math.max(0, mdBottom - mdTop);
  const isMeters = (depthUnit || "FT").trim().toUpperCase().startsWith("M");

  const interpTvd = (md: number): number => {
    if (!trajectory.length || !depthArr.length) return md;
    if (md <= depthArr[0]) return trajectory[0].tvd;
    const last = depthArr.length - 1;
    if (md >= depthArr[last]) return trajectory[last].tvd;
    let lo = 0;
    let hi = last;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (depthArr[mid] <= md) lo = mid;
      else hi = mid;
    }
    const span = Math.max(1e-6, depthArr[hi] - depthArr[lo]);
    const frac = (md - depthArr[lo]) / span;
    return trajectory[lo].tvd + (trajectory[hi].tvd - trajectory[lo].tvd) * frac;
  };

  const tvdTop = interpTvd(mdTop);
  const tvdBottom = interpTvd(mdBottom);
  const tvdThickness = Math.max(0, tvdBottom - tvdTop);

  let sampleCount = 0;
  let grSum = 0, grN = 0;
  let rtSum = 0, rtN = 0;
  let rhobSum = 0, rhobN = 0;
  let caliSum = 0, caliN = 0;
  let bsSum = 0, bsN = 0;
  let maxWashoutIn = 0;

  let nominalHoleVolumeFt3 = 0;
  let actualHoleVolumeFt3 = 0;
  let excessVolumeFt3 = 0;

  for (let i = 0; i < depthArr.length; i++) {
    const d = depthArr[i];
    if (d < mdTop || d > mdBottom) continue;
    sampleCount++;

    const gr = grSeries?.[i];
    if (gr !== undefined && isValidSample(gr)) {
      grSum += gr;
      grN++;
    }
    const rt = rtSeries?.[i];
    if (rt !== undefined && isValidSample(rt) && rt > 0) {
      rtSum += rt;
      rtN++;
    }
    const rhob = rhobSeries?.[i];
    if (rhob !== undefined && isValidSample(rhob) && rhob > 0.5 && rhob < 4.0) {
      rhobSum += rhob;
      rhobN++;
    }

    const bsRaw = bitSizeSeries?.[i];
    const bsIn = bsRaw !== undefined && isValidSample(bsRaw) && bsRaw > 2 && bsRaw < 36
      ? bsRaw
      : defaultBitSizeIn;
    bsSum += bsIn;
    bsN++;

    const caliRaw = caliSeries?.[i];
    const hasCali = caliRaw !== undefined && isValidSample(caliRaw) && caliRaw > 2 && caliRaw < 40;
    const caliIn = hasCali ? caliRaw : bsIn;
    if (hasCali) {
      caliSum += caliIn;
      caliN++;
      if (caliIn - bsIn > maxWashoutIn) {
        maxWashoutIn = caliIn - bsIn;
      }
    }

    // Trapezoidal step thickness in feet for hole volume integration
    if (i > 0 && depthArr[i - 1] >= mdTop) {
      const stepNative = Math.max(0, d - depthArr[i - 1]);
      const stepFt = isMeters ? stepNative * FT_PER_METER : stepNative;
      const rBitFt = bsIn / 24; // diameter (in) -> radius (ft)
      const rHoleFt = caliIn / 24;
      const areaBit = Math.PI * rBitFt * rBitFt;
      const areaHole = Math.PI * rHoleFt * rHoleFt;
      nominalHoleVolumeFt3 += areaBit * stepFt;
      actualHoleVolumeFt3 += areaHole * stepFt;
      if (areaHole > areaBit) {
        excessVolumeFt3 += (areaHole - areaBit) * stepFt;
      }
    }
  }

  const nominalBitSizeIn = bsN > 0 ? bsSum / bsN : defaultBitSizeIn;
  const nominalHoleVolumeBbl = nominalHoleVolumeFt3 / FT3_PER_BBL;
  const actualHoleVolumeBbl = actualHoleVolumeFt3 / FT3_PER_BBL;
  const excessVolumeBbl = excessVolumeFt3 / FT3_PER_BBL;
  const excessPct =
    nominalHoleVolumeFt3 > 1e-6 ? (excessVolumeFt3 / nominalHoleVolumeFt3) * 100 : 0;

  return {
    mdTop,
    mdBottom,
    mdThickness,
    tvdTop,
    tvdBottom,
    tvdThickness,
    depthUnit,
    sampleCount,
    avgGR: grN > 0 ? grSum / grN : null,
    avgRT: rtN > 0 ? rtSum / rtN : null,
    avgRHOB: rhobN > 0 ? rhobSum / rhobN : null,
    avgCaliperIn: caliN > 0 ? caliSum / caliN : null,
    nominalBitSizeIn,
    maxWashoutIn,
    nominalHoleVolumeFt3,
    actualHoleVolumeFt3,
    excessVolumeFt3,
    excessVolumeBbl,
    nominalHoleVolumeBbl,
    actualHoleVolumeBbl,
    excessPct,
  };
}

// ============================================================================
// Multi-Well 3D Pad Projection (Lat/Lon -> Local Easting/Northing Scene Units)
// ============================================================================

export interface PadWellCoordInput {
  id: string;
  latitude?: number | null;
  longitude?: number | null;
}

export interface PadWellProjectedCoord {
  id: string;
  x: number; // local scene Easting
  z: number; // local scene Northing (South = +Z in Three.js)
  eastMeters: number;
  northMeters: number;
  usedFallbackGrid: boolean;
}

/**
 * Projects 2..5 wells' (latitude, longitude) into centered Three.js XZ pad offsets.
 * If wells have missing or identical coordinates, spreads them cleanly along a pad line
 * so trajectories and formation correlation ribbons never overlap.
 */
export function projectLatLonToPadScene(
  wells: PadWellCoordInput[],
  sceneSpan = 14
): PadWellProjectedCoord[] {
  if (wells.length === 0) return [];
  if (wells.length === 1) {
    return [{ id: wells[0].id, x: 0, z: 0, eastMeters: 0, northMeters: 0, usedFallbackGrid: true }];
  }

  const validCoords = wells.filter(
    (w) =>
      typeof w.latitude === "number" &&
      typeof w.longitude === "number" &&
      Number.isFinite(w.latitude) &&
      Number.isFinite(w.longitude) &&
      (Math.abs(w.latitude) > 1e-5 || Math.abs(w.longitude) > 1e-5)
  );

  // Check if there is actual geographic spread across wells
  let hasSpread = false;
  if (validCoords.length === wells.length) {
    const latMin = Math.min(...validCoords.map((w) => w.latitude!));
    const latMax = Math.max(...validCoords.map((w) => w.latitude!));
    const lonMin = Math.min(...validCoords.map((w) => w.longitude!));
    const lonMax = Math.max(...validCoords.map((w) => w.longitude!));
    hasSpread = latMax - latMin > 1e-5 || lonMax - lonMin > 1e-5;
  }

  if (!hasSpread) {
    const spacing = sceneSpan / Math.max(1, wells.length - 1);
    return wells.map((w, i) => {
      const x = -sceneSpan / 2 + i * spacing;
      return {
        id: w.id,
        x,
        z: 0,
        eastMeters: x * 40,
        northMeters: 0,
        usedFallbackGrid: true,
      };
    });
  }

  const meanLat = validCoords.reduce((s, w) => s + w.latitude!, 0) / validCoords.length;
  const meanLon = validCoords.reduce((s, w) => s + w.longitude!, 0) / validCoords.length;
  const cosLat = Math.cos((meanLat * Math.PI) / 180);
  const METERS_PER_DEG_LAT = 111_320;

  const rawMeters = wells.map((w) => {
    const northM = (w.latitude! - meanLat) * METERS_PER_DEG_LAT;
    const eastM = (w.longitude! - meanLon) * METERS_PER_DEG_LAT * cosLat;
    return { id: w.id, eastM, northM };
  });

  const maxAbs = Math.max(
    1,
    ...rawMeters.map((r) => Math.max(Math.abs(r.eastM), Math.abs(r.northM)))
  );
  const scale = (sceneSpan * 0.5) / maxAbs;

  return rawMeters.map((r) => ({
    id: r.id,
    x: r.eastM * scale,
    z: -r.northM * scale, // North = -Z in Three.js
    eastMeters: r.eastM,
    northMeters: r.northM,
    usedFallbackGrid: false,
  }));
}
