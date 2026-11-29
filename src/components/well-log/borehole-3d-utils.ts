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
  grNorm: number; // -1 if unavailable
  rtNorm: number; // -1 if unavailable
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
    const grNorm = isValidSample(rawGr) ? normalizeCurveSample(rawGr, 0, 150, false) : -1;

    const rawRt = opts.rtSeries ? opts.rtSeries[sampleIdx] : undefined;
    const rtNorm = isValidSample(rawRt) ? normalizeCurveSample(rawRt, 0.2, 2000, true) : -1;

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
      grNorm,
      rtNorm,
    });
  }

  return rings;
}
