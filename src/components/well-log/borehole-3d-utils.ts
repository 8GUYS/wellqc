/**
 * 3D Borehole Cylinder & Caliper Mesh Math + Petrophysical Color Map Helpers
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
      { t: 0.0, rgb: [0.98, 0.80, 0.08] }, // #facc15 Clean Sand Yellow
      { t: 0.35, rgb: [0.64, 0.90, 0.21] }, // #a3e635 Silty Sand
      { t: 0.70, rgb: [0.63, 0.38, 0.03] }, // #a16207 Shaly Silt
      { t: 1.0, rgb: [0.28, 0.33, 0.41] }, // #475569 Shale Slate
    ],
  },
  HYDROCARBON: {
    id: "HYDROCARBON",
    label: "Hydrocarbon (Brine → Pay)",
    description: "Deep brine blue to amber and crimson pay zone",
    cssGradient: "linear-gradient(to right, #1d4ed8, #06b6d4, #f59e0b, #ef4444)",
    stops: [
      { t: 0.0, rgb: [0.11, 0.31, 0.85] }, // #1d4ed8 Formation Brine
      { t: 0.35, rgb: [0.02, 0.71, 0.83] }, // #06b6d4 Transition
      { t: 0.70, rgb: [0.96, 0.62, 0.04] }, // #f59e0b Oil Show
      { t: 1.0, rgb: [0.94, 0.27, 0.27] }, // #ef4444 High-RT Pay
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

/**
 * Interpolates a normalized [0..1] scalar along a petrophysical color palette.
 * Returns normalized RGB tuple [r, g, b] in [0..1] ready for Three.js BufferAttribute.
 */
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

/**
 * Recommends the best default color palette for a given standard curve mnemonic.
 */
export function getDefaultPaletteForCurve(standardMnemonic: string, category: string): ColorPaletteId {
  const m = standardMnemonic.toUpperCase();
  const c = category.toUpperCase();
  if (m === "GR" || c === "GAMMA") return "LITHOLOGY";
  if (m === "RT" || m === "ILD" || m === "LLD" || c === "RESISTIVITY") return "HYDROCARBON";
  if (m === "DT" || m === "RHOB" || m === "NPHI") return "THERMAL";
  return "VIRIDIS";
}

/**
 * Normalizes a curve sample into [0..1] (supports logarithmic scaling for resistivity).
 */
export function normalizeCurveSample(
  val: number,
  minVal: number,
  maxVal: number,
  isLogScale: boolean
): number {
  if (!isValidSample(val)) return -1; // sentinel for null/gap
  if (isLogScale) {
    const safeMin = Math.max(0.01, minVal);
    const safeMax = Math.max(safeMin * 10, maxVal);
    const safeVal = Math.max(safeMin, Math.min(safeMax, val));
    return (Math.log10(safeVal) - Math.log10(safeMin)) / (Math.log10(safeMax) - Math.log10(safeMin));
  }
  const span = Math.max(1e-6, maxVal - minVal);
  return Math.max(0, Math.min(1, (val - minVal) / span));
}

export interface BoreholeRingSample {
  depth: number;
  sampleIdx: number;
  attrVal: number | null;
  normalizedAttr: number; // -1 if null
  caliVal: number | null;
  radius: number;
}

/**
 * Computes 3D borehole ring radius from Caliper (CALI) diameter relative to nominal bit size.
 */
export function computeRingRadius(
  caliVal: number | null,
  baseRadius: number,
  bitSize: number = 8.5,
  useCaliperMesh: boolean = true
): number {
  if (!useCaliperMesh || caliVal === null || !isValidSample(caliVal) || bitSize <= 0) {
    return baseRadius;
  }
  // Clamp extreme caliper spikes so the 3D mesh stays visually legible
  const ratio = Math.max(0.55, Math.min(2.2, caliVal / bitSize));
  return baseRadius * ratio;
}

/**
 * Downsamples a potentially huge LAS depth array into `maxRings` evenly spaced 3D rings
 * within [startIdx..endIdx] for smooth 60 FPS WebGL mesh construction.
 */
export function buildBoreholeRingSamples(
  depthArr: number[],
  attrSeries: number[],
  caliSeries: number[] | undefined,
  minVal: number,
  maxVal: number,
  isLogScale: boolean,
  baseRadius: number,
  bitSize: number,
  useCaliperMesh: boolean,
  maxRings: number = 320
): BoreholeRingSample[] {
  const n = depthArr.length;
  if (n === 0) return [];

  const ringCount = Math.min(n, Math.max(2, maxRings));
  const rings: BoreholeRingSample[] = [];

  for (let i = 0; i < ringCount; i++) {
    const sampleIdx =
      ringCount === 1 ? 0 : Math.min(n - 1, Math.round((i / (ringCount - 1)) * (n - 1)));
    const depth = depthArr[sampleIdx];
    const rawAttr = attrSeries[sampleIdx];
    const attrVal = isValidSample(rawAttr) ? rawAttr : null;
    const normalizedAttr =
      attrVal !== null ? normalizeCurveSample(attrVal, minVal, maxVal, isLogScale) : -1;

    const rawCali = caliSeries ? caliSeries[sampleIdx] : undefined;
    const caliVal = isValidSample(rawCali) ? rawCali : null;
    const radius = computeRingRadius(caliVal, baseRadius, bitSize, useCaliperMesh);

    rings.push({
      depth,
      sampleIdx,
      attrVal,
      normalizedAttr,
      caliVal,
      radius,
    });
  }

  return rings;
}
