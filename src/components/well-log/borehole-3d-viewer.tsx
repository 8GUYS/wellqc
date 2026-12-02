"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  Box,
  RotateCcw,
  Play,
  Pause,
  AlertTriangle,
  Crosshair,
  Layers,
  SlidersHorizontal,
  Eye,
  Compass,
  Scissors,
  ZoomIn,
  ZoomOut,
  Hand,
  Orbit,
  ChevronUp,
  ChevronDown,
  Maximize2,
  Camera,
  Ruler,
  FileCheck2,
  X,
} from "lucide-react";
import { STANDARD_CURVES, standardiseMnemonic } from "@/lib/las/standardiser";
import { saveBorehole3DSnapshot } from "@/lib/borehole-snapshot-store";
import { isValidSample } from "./petrophysical-fills";
import {
  COLOR_PALETTES,
  ColorPaletteId,
  BoreholeRingSample,
  FormationClassification,
  FormationTop3D,
  buildBoreholeRingSamples,
  classifyFormationAtDepth,
  computeDepthRangeMeasurement,
  computeMinimumCurvaturePath,
  detectAutoFormationTops,
  detectNetPayIntervals,
  getDefaultPaletteForCurve,
  sampleColorMap,
} from "./borehole-3d-utils";

export interface Borehole3DViewerProps {
  wellName: string;
  depthUnit: string;
  startDepth: number;
  stopDepth: number;
  curvesData: {
    depth: number[];
    curves: Record<string, number[]>;
  };
  anomalies?: {
    id?: string;
    depthStart: number;
    depthEnd: number;
    curveMnemonic: string;
    anomalyType: string;
    severity: string;
    description: string;
  }[];
  formationMarkers?: {
    id?: string;
    formationName: string;
    topDepth: number;
    bottomDepth?: number | null;
    source?: string;
  }[];
  selectedDepth?: number | null;
  onDepthSelect?: (depth: number) => void;
  onAnomalyClick?: (anomaly: {
    id?: string;
    depthStart: number;
    depthEnd: number;
    curveMnemonic: string;
    anomalyType: string;
    severity: string;
    description: string;
  }) => void;
  compact?: boolean;
}

const CYLINDER_HEIGHT = 18;
const RADIAL_SEGMENTS = 32;
const BASE_RADIUS = 1.2;
const STANDARD_BIT_SIZES = [17.5, 12.25, 8.5, 6.0];

function getCurveRange(mnemonic: string, category: string, series: number[]) {
  const m = mnemonic.toUpperCase();
  const c = category.toUpperCase();

  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < series.length; i++) {
    const v = series[i];
    if (isValidSample(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  const hasData = isFinite(min) && isFinite(max);

  const isLog = m === "RT" || c === "RESISTIVITY" || (hasData && min > 0 && max / min >= 100);
  if (isLog) return { minVal: 0.2, maxVal: 2000, isLogScale: true };
  if (m === "GR" || c === "GAMMA") return { minVal: 0, maxVal: 150, isLogScale: false };
  if (m === "RHOB" || c === "DENSITY") return { minVal: 1.65, maxVal: 2.65, isLogScale: false };
  if (m === "NPHI" || c === "POROSITY") return { minVal: 0, maxVal: hasData && max > 1.5 ? 60 : 0.6, isLogScale: false };
  if (m === "DT" || c === "SONIC") return { minVal: 40, maxVal: 140, isLogScale: false };
  if (m === "CALI" || c === "CALIPER") return { minVal: 4, maxVal: 16, isLogScale: false };

  if (hasData && max > min) {
    return { minVal: Math.floor(min), maxVal: Math.ceil(max), isLogScale: false };
  }
  return { minVal: 0, maxVal: 100, isLogScale: false };
}

function findCurveKey(curveKeys: string[], targets: string[], cat?: string): string | null {
  return (
    curveKeys.find((k) => {
      const std = standardiseMnemonic(k);
      return (
        targets.includes(std.standardMnemonic.toUpperCase()) ||
        targets.includes(k.trim().toUpperCase()) ||
        (cat ? std.category === cat : false)
      );
    }) || null
  );
}

/** Creates a crisp canvas-textured 3D sprite label for depth axis ticks. */
function createDepthSprite(text: string): { sprite: THREE.Sprite; texture: THREE.CanvasTexture; material: THREE.SpriteMaterial } {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(6, 10, 244, 44, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#e2e8f0";
    ctx.font = "bold 24px monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 128, 33);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(2.4, 0.6, 1);
  return { sprite, texture, material };
}

/** Creates a crisp 3D formation horizon label sprite (e.g. "Agbada Top · 2410 m"). */
function createFormationSprite(
  name: string,
  depthLabel: string,
  accentHex: string
): { sprite: THREE.Sprite; texture: THREE.CanvasTexture; material: THREE.SpriteMaterial } {
  const canvas = document.createElement("canvas");
  canvas.width = 420;
  canvas.height = 76;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
    ctx.strokeStyle = accentHex;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(6, 8, 408, 60, 12);
    ctx.fill();
    ctx.stroke();

    // Accent bar on left
    ctx.fillStyle = accentHex;
    ctx.fillRect(14, 18, 6, 40);

    ctx.fillStyle = "#f8fafc";
    ctx.font = "bold 22px monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const truncated = name.length > 22 ? `${name.slice(0, 21)}…` : name;
    ctx.fillText(truncated, 30, 29);

    ctx.fillStyle = accentHex;
    ctx.font = "bold 18px monospace";
    ctx.fillText(depthLabel, 30, 53);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(3.5, 0.64, 1);
  return { sprite, texture, material };
}

/** Generates a tiled procedural sedimentary bedding & sandstone micro-grain bump texture. */
function createLithologyBumpTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    // Deterministic LCG for crisp repeatable sedimentary micro-grain + horizontal laminations
    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let y = 0; y < size; y++) {
      // Subtle horizontal sedimentary bedding bands
      const band =
        Math.sin((y / size) * Math.PI * 16) * 20 +
        Math.sin((y / size) * Math.PI * 44) * 10;
      for (let x = 0; x < size; x++) {
        const grain = (rand() - 0.5) * 42;
        const v = Math.max(0, Math.min(255, Math.round(128 + band + grain)));
        const idx = (y * size + x) * 4;
        data[idx] = v;
        data[idx + 1] = v;
        data[idx + 2] = v;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 10);
  tex.needsUpdate = true;
  return tex;
}

export function Borehole3DViewer({
  wellName,
  depthUnit,
  startDepth,
  stopDepth,
  curvesData,
  anomalies = [],
  formationMarkers = [],
  selectedDepth,
  onDepthSelect,
  onAnomalyClick,
  compact = false,
}: Borehole3DViewerProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const slicerGroupRef = useRef<THREE.Group | null>(null);
  const compassRoseRef = useRef<HTMLDivElement | null>(null);
  const scrollThumbRef = useRef<HTMLDivElement | null>(null);
  const savedCameraPoseRef = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const autoRotateRef = useRef<boolean>(true);
  const interactionModeRef = useRef<"ORBIT" | "PAN">("ORBIT");
  const cameraAnimRef = useRef<{
    active: boolean;
    targetPos: THREE.Vector3;
    camPos: THREE.Vector3;
  }>({
    active: false,
    targetPos: new THREE.Vector3(),
    camPos: new THREE.Vector3(),
  });
  const onDepthSelectRef = useRef(onDepthSelect);
  const onAnomalyClickRef = useRef(onAnomalyClick);
  useEffect(() => {
    onDepthSelectRef.current = onDepthSelect;
  }, [onDepthSelect]);
  useEffect(() => {
    onAnomalyClickRef.current = onAnomalyClick;
  }, [onAnomalyClick]);

  const depthArr = useMemo(() => curvesData.depth || [], [curvesData.depth]);
  const curveKeys = useMemo(
    () =>
      Object.keys(curvesData.curves || {}).filter(
        (k) => !["DEPTH", "DEPT", "MD", "INDEX"].includes(k.trim().toUpperCase())
      ),
    [curvesData.curves]
  );

  // Detect key petrophysical curves automatically
  const grCurveKey = useMemo(() => findCurveKey(curveKeys, ["GR"], "GAMMA"), [curveKeys]);
  const rtCurveKey = useMemo(() => findCurveKey(curveKeys, ["RT", "ILD", "LLD"], "RESISTIVITY"), [curveKeys]);
  const rhobCurveKey = useMemo(() => findCurveKey(curveKeys, ["RHOB", "RHOZ", "DEN"], "DENSITY"), [curveKeys]);
  const nphiCurveKey = useMemo(() => findCurveKey(curveKeys, ["NPHI", "TNPH", "NEU"], "POROSITY"), [curveKeys]);
  const caliCurveKey = useMemo(() => findCurveKey(curveKeys, ["CALI", "CAL"], "CALIPER"), [curveKeys]);
  const bsCurveKey = useMemo(() => findCurveKey(curveKeys, ["BS", "BIT", "BITSIZE"]), [curveKeys]);
  const inclCurveKey = useMemo(() => findCurveKey(curveKeys, ["INCL", "DEV", "DEVI", "INC"]), [curveKeys]);
  const azimCurveKey = useMemo(() => findCurveKey(curveKeys, ["AZIM", "AZI", "HAZI"]), [curveKeys]);

  // Live 3D Hover Inspection State (borehole facies + direct anomaly ring hover)
  const [hoverInfo, setHoverInfo] = useState<{
    x: number;
    y: number;
    containerW: number;
    containerH: number;
    ring: BoreholeRingSample;
    classification: FormationClassification;
    hoveredAnomaly: NonNullable<Borehole3DViewerProps["anomalies"]>[number] | null;
    overlappingAnomalies: NonNullable<Borehole3DViewerProps["anomalies"]>;
  } | null>(null);

  const defaultCurveKey = grCurveKey || rtCurveKey || curveKeys[0] || "";

  const [activeCurveKey, setActiveCurveKey] = useState<string>(defaultCurveKey);
  const resolvedCurveKey = curveKeys.includes(activeCurveKey) ? activeCurveKey : defaultCurveKey;

  const activeStd = useMemo(() => standardiseMnemonic(resolvedCurveKey || "GR"), [resolvedCurveKey]);
  const activeUnit = STANDARD_CURVES[activeStd.standardMnemonic]?.standardUnit || "";

  const [paletteOverride, setPaletteOverride] = useState<ColorPaletteId | null>(null);
  const activePalette: ColorPaletteId =
    paletteOverride || getDefaultPaletteForCurve(activeStd.standardMnemonic, activeStd.category);

  const [nominalBitSize, setNominalBitSize] = useState<number>(8.5);
  const [useCaliperMesh, setUseCaliperMesh] = useState<boolean>(Boolean(caliCurveKey));
  const [showBitReference, setShowBitReference] = useState<boolean>(true);
  const [showLogRibbons, setShowLogRibbons] = useState<boolean>(Boolean(grCurveKey || rtCurveKey));
  const [showAnomalies, setShowAnomalies] = useState<boolean>(true);
  const [showFormationTops, setShowFormationTops] = useState<boolean>(true);
  const [showNetPaySleeves, setShowNetPaySleeves] = useState<boolean>(true);
  const [cutawayMode, setCutawayMode] = useState<boolean>(false);
  const [useTrajectory, setUseTrajectory] = useState<boolean>(Boolean(inclCurveKey));
  const [autoRotate, setAutoRotate] = useState<boolean>(true);
  const [interactionMode, setInteractionMode] = useState<"ORBIT" | "PAN">("ORBIT");
  const [cameraDepthPct, setCameraDepthPct] = useState<number>(50);
  const [activeAnomalyIdx, setActiveAnomalyIdx] = useState<number>(-1);
  const [radiusScale, setRadiusScale] = useState<number>(1.0);
  const [slicePercent, setSlicePercent] = useState<number>(35);
  const [manualDepthInput, setManualDepthInput] = useState<string>("");
  const [webglError, setWebglError] = useState<string | null>(null);

  // 3D Depth-Range Measurement Tool state (MD/TVD thickness, avg logs, washout cement excess)
  const [measureMode, setMeasureMode] = useState<boolean>(false);
  const [measureDepthA, setMeasureDepthA] = useState<number | null>(null);
  const [measureDepthB, setMeasureDepthB] = useState<number | null>(null);
  const measureModeRef = useRef<boolean>(false);
  const measureDepthARef = useRef<number | null>(null);
  const measureGroupRef = useRef<{
    group: THREE.Group;
    ringA: THREE.Mesh;
    ringB: THREE.Mesh;
    sleeve: THREE.Mesh;
  } | null>(null);

  // Executive 2x Snapshot & NUPRC PDF Embed state
  const [pdfAttachedFlash, setPdfAttachedFlash] = useState<boolean>(false);

  useEffect(() => {
    measureModeRef.current = measureMode;
  }, [measureMode]);

  useEffect(() => {
    measureDepthARef.current = measureDepthA;
  }, [measureDepthA]);

  const fullMinDepth = depthArr[0] ?? startDepth ?? 0;
  const fullMaxDepth = depthArr[depthArr.length - 1] ?? stopDepth ?? 1000;
  const fullSpan = Math.max(1e-6, fullMaxDepth - fullMinDepth);

  // Depth Focus Window (0..100%)
  const [clipTopPct, setClipTopPct] = useState<number>(0);
  const [clipBotPct, setClipBotPct] = useState<number>(100);
  const clipStartDepth = fullMinDepth + (clipTopPct / 100) * fullSpan;
  const clipEndDepth = fullMinDepth + (clipBotPct / 100) * fullSpan;
  const isClipped = clipTopPct > 0 || clipBotPct < 100;

  useEffect(() => {
    autoRotateRef.current = autoRotate;
    if (controlsRef.current) {
      controlsRef.current.autoRotate = autoRotate;
    }
  }, [autoRotate]);

  useEffect(() => {
    interactionModeRef.current = interactionMode;
    if (controlsRef.current) {
      controlsRef.current.mouseButtons.LEFT =
        interactionMode === "PAN" ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
      controlsRef.current.touches.ONE =
        interactionMode === "PAN" ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    }
  }, [interactionMode]);

  const activeSeries = useMemo(
    () => (resolvedCurveKey ? curvesData.curves[resolvedCurveKey] || [] : []),
    [curvesData.curves, resolvedCurveKey]
  );

  const trajectory = useMemo(() => {
    if (!inclCurveKey) return undefined;
    return computeMinimumCurvaturePath(
      depthArr,
      curvesData.curves[inclCurveKey],
      azimCurveKey ? curvesData.curves[azimCurveKey] : undefined
    );
  }, [depthArr, curvesData.curves, inclCurveKey, azimCurveKey]);

  const { minVal, maxVal, isLogScale } = useMemo(
    () => getCurveRange(activeStd.standardMnemonic, activeStd.category, activeSeries),
    [activeStd, activeSeries]
  );

  // Build 3D rings for the active depth focus window
  const ringSamples = useMemo(
    () =>
      buildBoreholeRingSamples({
        depthArr,
        attrSeries: activeSeries,
        caliSeries: caliCurveKey ? curvesData.curves[caliCurveKey] : undefined,
        bitSizeSeries: bsCurveKey ? curvesData.curves[bsCurveKey] : undefined,
        grSeries: grCurveKey ? curvesData.curves[grCurveKey] : undefined,
        rtSeries: rtCurveKey ? curvesData.curves[rtCurveKey] : undefined,
        rhobSeries: rhobCurveKey ? curvesData.curves[rhobCurveKey] : undefined,
        nphiSeries: nphiCurveKey ? curvesData.curves[nphiCurveKey] : undefined,
        trajectory,
        useTrajectory: useTrajectory && Boolean(inclCurveKey),
        minVal,
        maxVal,
        isLogScale,
        baseRadius: BASE_RADIUS * radiusScale,
        nominalBitSize,
        useCaliperMesh: useCaliperMesh && Boolean(caliCurveKey),
        clipStartDepth,
        clipEndDepth,
        maxRings: 220,
      }),
    [
      depthArr,
      activeSeries,
      caliCurveKey,
      bsCurveKey,
      grCurveKey,
      rtCurveKey,
      rhobCurveKey,
      nphiCurveKey,
      curvesData.curves,
      trajectory,
      useTrajectory,
      inclCurveKey,
      minVal,
      maxVal,
      isLogScale,
      radiusScale,
      nominalBitSize,
      useCaliperMesh,
      clipStartDepth,
      clipEndDepth,
    ]
  );

  const winMinDepth = ringSamples[0]?.depth ?? fullMinDepth;
  const winMaxDepth = ringSamples[ringSamples.length - 1]?.depth ?? fullMaxDepth;
  const winSpan = Math.max(1e-6, winMaxDepth - winMinDepth);

  // Sorted anomalies within the active depth window (top to bottom)
  const visibleWindowAnomalies = useMemo(() => {
    return anomalies
      .filter((a) => a.depthStart >= winMinDepth && a.depthStart <= winMaxDepth)
      .sort((a, b) => a.depthStart - b.depthStart);
  }, [anomalies, winMinDepth, winMaxDepth]);

  // Detected Hydrocarbon Pay & RHOB-NPHI Gas Crossover Intervals
  const netPayData = useMemo(() => detectNetPayIntervals(ringSamples), [ringSamples]);

  // 3D Formation Tops (uses stored FormationMarker picks if provided, else auto-detects major GR bed tops)
  const resolvedFormationTops: FormationTop3D[] = useMemo(() => {
    if (formationMarkers && formationMarkers.length > 0) {
      return formationMarkers
        .filter((m) => m.topDepth >= winMinDepth && m.topDepth <= winMaxDepth)
        .sort((a, b) => a.topDepth - b.topDepth)
        .slice(0, 12)
        .map((m, idx) => ({
          id: m.id || `marker-${idx}`,
          name: m.formationName,
          topDepth: m.topDepth,
          source: "MARKER" as const,
          color: "#c084fc",
        }));
    }
    return detectAutoFormationTops(ringSamples, 5);
  }, [formationMarkers, ringSamples, winMinDepth, winMaxDepth]);

  /** Smoothly fly camera to a specific vertical depth percentage (0 = top, 100 = bottom) */
  const flyToDepthPct = useCallback(
    (pct: number, zoomDistance?: number) => {
      const camera = cameraRef.current;
      const controls = controlsRef.current;
      if (!camera || !controls || ringSamples.length === 0) return;

      const clampedPct = Math.max(0, Math.min(100, pct));
      const rIdx = Math.min(
        ringSamples.length - 1,
        Math.max(0, Math.round((clampedPct / 100) * (ringSamples.length - 1)))
      );
      const ring = ringSamples[rIdx];
      const targetY = CYLINDER_HEIGHT / 2 - (clampedPct / 100) * CYLINDER_HEIGHT;
      const newTarget = new THREE.Vector3(ring.centerX, targetY, ring.centerZ);

      // Preserve current horizontal viewing angle, optionally adjusting zoom distance
      const offset = camera.position.clone().sub(controls.target);
      if (offset.lengthSq() < 0.001) {
        offset.set(6, 1.5, 9);
      }
      if (zoomDistance !== undefined) {
        // Keep horizontal direction but level out vertical pitch slightly for clean side inspection
        const horiz = new THREE.Vector3(offset.x, 0, offset.z);
        if (horiz.lengthSq() < 0.01) horiz.set(0.55, 0, 0.83);
        horiz.normalize();
        offset.set(horiz.x * zoomDistance * 0.96, zoomDistance * 0.22, horiz.z * zoomDistance * 0.96);
      }

      cameraAnimRef.current = {
        active: true,
        targetPos: newTarget,
        camPos: newTarget.clone().add(offset),
      };
      setCameraDepthPct(clampedPct);
    },
    [ringSamples]
  );

  /** Immediately scroll camera vertically along the borehole (used by the right-side scrollbar rail) */
  const scrollCameraToPct = useCallback(
    (pct: number) => {
      const camera = cameraRef.current;
      const controls = controlsRef.current;
      if (!camera || !controls || ringSamples.length === 0) return;

      cameraAnimRef.current.active = false;
      const clampedPct = Math.max(0, Math.min(100, pct));
      const rIdx = Math.min(
        ringSamples.length - 1,
        Math.max(0, Math.round((clampedPct / 100) * (ringSamples.length - 1)))
      );
      const ring = ringSamples[rIdx];
      const newY = CYLINDER_HEIGHT / 2 - (clampedPct / 100) * CYLINDER_HEIGHT;
      const deltaX = ring.centerX - controls.target.x;
      const deltaY = newY - controls.target.y;
      const deltaZ = ring.centerZ - controls.target.z;

      controls.target.set(ring.centerX, newY, ring.centerZ);
      camera.position.x += deltaX;
      camera.position.y += deltaY;
      camera.position.z += deltaZ;
      controls.update();
      setCameraDepthPct(clampedPct);
    },
    [ringSamples]
  );

  /** Smoothly zoom camera in or out around the current target */
  const zoomCameraBy = useCallback((factor: number) => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;

    const offset = camera.position.clone().sub(controls.target);
    const nextDist = Math.max(2.2, Math.min(44, offset.length() * factor));
    offset.setLength(nextDist);
    cameraAnimRef.current = {
      active: true,
      targetPos: controls.target.clone(),
      camPos: controls.target.clone().add(offset),
    };
  }, []);

  /** Fly directly to an anomaly by index (top-to-bottom), zoom close, and sync with QA table */
  const focusAnomalyAtIndex = useCallback(
    (idx: number) => {
      if (visibleWindowAnomalies.length === 0) return;
      const wrapped =
        ((idx % visibleWindowAnomalies.length) + visibleWindowAnomalies.length) %
        visibleWindowAnomalies.length;
      const anom = visibleWindowAnomalies[wrapped];
      const pct = Math.max(0, Math.min(100, ((anom.depthStart - winMinDepth) / winSpan) * 100));

      setActiveAnomalyIdx(wrapped);
      setAutoRotate(false);
      setSlicePercent(pct);
      setManualDepthInput(anom.depthStart.toFixed(1));
      flyToDepthPct(pct, 6.2);
      onDepthSelectRef.current?.(anom.depthStart);
      onAnomalyClickRef.current?.(anom);
    },
    [visibleWindowAnomalies, winMinDepth, winSpan, flyToDepthPct]
  );

  // Derive active slice percentage without synchronous setState-in-effect
  const externalSlicePct =
    selectedDepth !== null && selectedDepth !== undefined && winSpan > 0
      ? Math.max(0, Math.min(100, ((selectedDepth - winMinDepth) / winSpan) * 100))
      : null;
  const activeSlicePercent = externalSlicePct !== null ? externalSlicePct : slicePercent;

  // Jump directly to a manually typed exact target depth
  const handleJumpToManualDepth = () => {
    const parsed = parseFloat(manualDepthInput);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(fullMinDepth, Math.min(fullMaxDepth, parsed));

    // If outside current clipped focus window, expand window to include it
    let nextWinMin = winMinDepth;
    let nextWinMax = winMaxDepth;
    if (clamped < clipStartDepth) {
      const newTopPct = Math.max(0, ((clamped - fullMinDepth) / fullSpan) * 100);
      setClipTopPct(newTopPct);
      nextWinMin = clamped;
    }
    if (clamped > clipEndDepth) {
      const newBotPct = Math.min(100, ((clamped - fullMinDepth) / fullSpan) * 100);
      setClipBotPct(newBotPct);
      nextWinMax = clamped;
    }

    const span = Math.max(1e-6, nextWinMax - nextWinMin);
    const pct = Math.max(0, Math.min(100, ((clamped - nextWinMin) / span) * 100));
    setSlicePercent(pct);
    setManualDepthInput(clamped.toFixed(1));
    flyToDepthPct(pct, 7.0);
    onDepthSelect?.(clamped);
  };

  // Compute live telemetry at current depth slicer position
  const sliceTelemetry = useMemo(() => {
    if (ringSamples.length === 0) return null;
    const idx = Math.min(
      ringSamples.length - 1,
      Math.max(0, Math.round((activeSlicePercent / 100) * (ringSamples.length - 1)))
    );
    const ring = ringSamples[idx];
    const anomsAtDepth = anomalies.filter(
      (a) => ring.depth >= a.depthStart - 2 && ring.depth <= (a.depthEnd ?? a.depthStart) + 2
    );
    const washoutIn = ring.caliVal !== null ? ring.caliVal - ring.bitSizeVal : null;
    const classification = classifyFormationAtDepth({
      grVal: ring.grVal,
      rtVal: ring.rtVal,
      rhobVal: ring.rhobVal,
      nphiVal: ring.nphiVal,
      caliVal: ring.caliVal,
      bitSizeVal: ring.bitSizeVal,
    });
    // Normal hydrostatic pore pressure reference (0.433 psi/ft or 1.421 psi/m)
    const isMeters = depthUnit.toUpperCase().startsWith("M");
    const estHydrostaticPsi = ring.tvd * (isMeters ? 1.4206 : 0.433);

    return {
      ...ring,
      anomalies: anomsAtDepth,
      washoutIn,
      classification,
      estHydrostaticPsi,
    };
  }, [ringSamples, activeSlicePercent, anomalies, depthUnit]);

  // Update slicer 3D ring Y and trajectory center smoothly
  useEffect(() => {
    if (slicerGroupRef.current && ringSamples.length > 0) {
      const y = CYLINDER_HEIGHT / 2 - (activeSlicePercent / 100) * CYLINDER_HEIGHT;
      const idx = Math.min(
        ringSamples.length - 1,
        Math.max(0, Math.round((activeSlicePercent / 100) * (ringSamples.length - 1)))
      );
      slicerGroupRef.current.position.set(ringSamples[idx].centerX, y, ringSamples[idx].centerZ);
    }
  }, [activeSlicePercent, ringSamples]);

  // Build & maintain Three.js WebGL scene
  useEffect(() => {
    const container = mountRef.current;
    if (!container || ringSamples.length < 2) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      queueMicrotask(() => {
        setWebglError("WebGL 3D context is unavailable in this browser environment.");
      });
      return;
    }

    queueMicrotask(() => setWebglError(null));
    const width = container.clientWidth || 640;
    const height = container.clientHeight || 580;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;

    container.innerHTML = "";
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.35, 160);
    if (savedCameraPoseRef.current) {
      camera.position.copy(savedCameraPoseRef.current.pos);
    } else {
      camera.position.set(12, 4, 18);
    }
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    if (savedCameraPoseRef.current) {
      controls.target.copy(savedCameraPoseRef.current.target);
    }
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.screenSpacePanning = true;
    controls.enablePan = true;
    controls.rotateSpeed = 0.9;
    controls.panSpeed = 1.2;
    controls.zoomSpeed = 1.0;
    controls.minDistance = 2.6;
    controls.maxDistance = 46;
    controls.minPolarAngle = 0.05;
    controls.maxPolarAngle = Math.PI - 0.05;
    controls.autoRotate = autoRotateRef.current;
    controls.autoRotateSpeed = 1.0;
    controls.mouseButtons.LEFT =
      interactionModeRef.current === "PAN" ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
    controls.touches.ONE =
      interactionModeRef.current === "PAN" ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    controls.update();
    controlsRef.current = controls;

    // Cancel automatic camera fly-to whenever the user manually grabs/scrolls
    const handleControlsStart = () => {
      cameraAnimRef.current.active = false;
    };
    controls.addEventListener("start", handleControlsStart);

    // Wheel handler: always cancel active fly-to on zoom; Shift + Wheel pans vertically along depth
    const handleShiftWheelPan = (e: WheelEvent) => {
      cameraAnimRef.current.active = false;
      if (!e.shiftKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const dist = camera.position.distanceTo(controls.target);
      const panStep = (e.deltaY > 0 ? -1 : 1) * Math.max(0.35, dist * 0.065);
      const nextY = Math.max(
        -CYLINDER_HEIGHT / 2 - 0.5,
        Math.min(CYLINDER_HEIGHT / 2 + 0.5, controls.target.y + panStep)
      );
      const actualDelta = nextY - controls.target.y;
      controls.target.y = nextY;
      camera.position.y += actualDelta;
      controls.update();
    };
    renderer.domElement.addEventListener("wheel", handleShiftWheelPan, { passive: false, capture: true });

    // 3-Point Petrophysical Studio Lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.68));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
    keyLight.position.set(12, 16, 14);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.6);
    rimLight.position.set(-12, -6, -12);
    scene.add(rimLight);

    scene.add(new THREE.HemisphereLight(0xe0f2fe, 0x0f172a, 0.45));

    const disposables: { dispose: () => void }[] = [];

    // --- 1. Borehole Cylindrical Vertex-Colored Mesh (Supports 90° Core Cutaway Mode) ---
    const numRings = ringSamples.length;
    const stride = RADIAL_SEGMENTS + 1;
    const vertexCount = numRings * stride;
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices: number[] = [];

    // In 90° Cutaway Mode, sweep 270° starting at +45° so the open wedge faces the default Iso camera
    const thetaStart = cutawayMode ? Math.PI * 0.45 : 0;
    const thetaSweep = cutawayMode ? Math.PI * 1.5 : Math.PI * 2;

    for (let r = 0; r < numRings; r++) {
      const sample = ringSamples[r];
      const vCoord = r / Math.max(1, numRings - 1);
      const y = CYLINDER_HEIGHT / 2 - vCoord * CYLINDER_HEIGHT;
      const rad = sample.radius;
      const [cr, cg, cb] =
        sample.normalizedAttr < 0
          ? [0.12, 0.14, 0.18]
          : sampleColorMap(sample.normalizedAttr, activePalette);

      for (let s = 0; s <= RADIAL_SEGMENTS; s++) {
        const uCoord = s / RADIAL_SEGMENTS;
        const theta = thetaStart + uCoord * thetaSweep;
        const idx = r * stride + s;
        positions[idx * 3] = sample.centerX + Math.cos(theta) * rad;
        positions[idx * 3 + 1] = y;
        positions[idx * 3 + 2] = sample.centerZ + Math.sin(theta) * rad;

        colors[idx * 3] = cr;
        colors[idx * 3 + 1] = cg;
        colors[idx * 3 + 2] = cb;

        uvs[idx * 2] = uCoord;
        uvs[idx * 2 + 1] = vCoord;
      }
    }

    for (let r = 0; r < numRings - 1; r++) {
      for (let s = 0; s < RADIAL_SEGMENTS; s++) {
        const a = r * stride + s;
        const b = a + stride;
        const c = b + 1;
        const d = a + 1;
        indices.push(a, b, d);
        indices.push(b, c, d);
      }
    }

    const boreholeGeo = new THREE.BufferGeometry();
    boreholeGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    boreholeGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    boreholeGeo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    boreholeGeo.setIndex(indices);
    boreholeGeo.computeVertexNormals();

    const lithoBumpTex = createLithologyBumpTexture();
    const boreholeMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      bumpMap: lithoBumpTex,
      bumpScale: 0.085,
      roughness: 0.52,
      metalness: 0.1,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      side: cutawayMode ? THREE.DoubleSide : THREE.FrontSide,
    });
    const boreholeMesh = new THREE.Mesh(boreholeGeo, boreholeMat);
    scene.add(boreholeMesh);
    disposables.push(boreholeGeo, boreholeMat, lithoBumpTex);

    // --- 1b. Cutaway Cross-Section Inner Borehole Cavity & Radial Cut Walls ---
    if (cutawayMode) {
      const innerCavityR = BASE_RADIUS * radiusScale * 0.42;
      const buildCutWall = (angleRad: number) => {
        const wallPos = new Float32Array(numRings * 2 * 3);
        const wallCol = new Float32Array(numRings * 2 * 3);
        const wallIdx: number[] = [];
        const dx = Math.cos(angleRad);
        const dz = Math.sin(angleRad);

        for (let r = 0; r < numRings; r++) {
          const sample = ringSamples[r];
          const y = CYLINDER_HEIGHT / 2 - (r / (numRings - 1)) * CYLINDER_HEIGHT;
          const outerR = sample.radius;
          const [cr, cg, cb] =
            sample.normalizedAttr < 0
              ? [0.12, 0.14, 0.18]
              : sampleColorMap(sample.normalizedAttr, activePalette);

          const i0 = r * 2;
          const i1 = r * 2 + 1;
          wallPos[i0 * 3] = sample.centerX + dx * innerCavityR;
          wallPos[i0 * 3 + 1] = y;
          wallPos[i0 * 3 + 2] = sample.centerZ + dz * innerCavityR;

          wallPos[i1 * 3] = sample.centerX + dx * outerR;
          wallPos[i1 * 3 + 1] = y;
          wallPos[i1 * 3 + 2] = sample.centerZ + dz * outerR;

          // Darker mud/cavity edge inside, bright lithology rock at outer rim
          wallCol[i0 * 3] = 0.08;
          wallCol[i0 * 3 + 1] = 0.13;
          wallCol[i0 * 3 + 2] = 0.22;
          wallCol[i1 * 3] = cr * 0.92;
          wallCol[i1 * 3 + 1] = cg * 0.92;
          wallCol[i1 * 3 + 2] = cb * 0.92;
        }
        for (let r = 0; r < numRings - 1; r++) {
          const a = r * 2;
          const b = a + 2;
          const c = b + 1;
          const d = a + 1;
          wallIdx.push(a, b, d, b, c, d);
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(wallPos, 3));
        geo.setAttribute("color", new THREE.BufferAttribute(wallCol, 3));
        geo.setIndex(wallIdx);
        geo.computeVertexNormals();
        const mat = new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.55,
          metalness: 0.08,
          side: THREE.DoubleSide,
        });
        scene.add(new THREE.Mesh(geo, mat));
        disposables.push(geo, mat);
      };

      buildCutWall(thetaStart);
      buildCutWall(thetaStart + thetaSweep);

      // Inner wellbore mud cavity tube
      const cavityPos = new Float32Array(numRings * stride * 3);
      const cavityIdx: number[] = [];
      for (let r = 0; r < numRings; r++) {
        const sample = ringSamples[r];
        const y = CYLINDER_HEIGHT / 2 - (r / (numRings - 1)) * CYLINDER_HEIGHT;
        for (let s = 0; s <= RADIAL_SEGMENTS; s++) {
          const theta = thetaStart + (s / RADIAL_SEGMENTS) * thetaSweep;
          const idx = r * stride + s;
          cavityPos[idx * 3] = sample.centerX + Math.cos(theta) * innerCavityR;
          cavityPos[idx * 3 + 1] = y;
          cavityPos[idx * 3 + 2] = sample.centerZ + Math.sin(theta) * innerCavityR;
        }
      }
      for (let r = 0; r < numRings - 1; r++) {
        for (let s = 0; s < RADIAL_SEGMENTS; s++) {
          const a = r * stride + s;
          const b = a + stride;
          cavityIdx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      const cavityGeo = new THREE.BufferGeometry();
      cavityGeo.setAttribute("position", new THREE.BufferAttribute(cavityPos, 3));
      cavityGeo.setIndex(cavityIdx);
      cavityGeo.computeVertexNormals();
      const cavityMat = new THREE.MeshStandardMaterial({
        color: 0x0b1220,
        roughness: 0.8,
        metalness: 0.1,
        side: THREE.DoubleSide,
      });
      scene.add(new THREE.Mesh(cavityGeo, cavityMat));
      disposables.push(cavityGeo, cavityMat);
    }

    // --- 2. Petrel-Style 3D Extruded Log Ribbons (GR West Fin & RT East Fin) ---
    const ribbonMeshes: THREE.Mesh[] = [];
    if (showLogRibbons) {
      const buildRibbon = (
        getNorm: (s: (typeof ringSamples)[number]) => number,
        angleRad: number,
        palette: ColorPaletteId,
        maxExtrusion: number
      ) => {
        const ribPositions = new Float32Array(numRings * 2 * 3);
        const ribColors = new Float32Array(numRings * 2 * 3);
        const ribIndices: number[] = [];
        const dx = Math.cos(angleRad);
        const dz = Math.sin(angleRad);

        let hasAny = false;
        for (let r = 0; r < numRings; r++) {
          const sample = ringSamples[r];
          const y = CYLINDER_HEIGHT / 2 - (r / (numRings - 1)) * CYLINDER_HEIGHT;
          const norm = getNorm(sample);
          if (norm >= 0) hasAny = true;

          const innerR = sample.radius + 0.08;
          const outerR = innerR + (norm >= 0 ? 0.15 + norm * maxExtrusion : 0.05);
          const [cr, cg, cb] = norm >= 0 ? sampleColorMap(norm, palette) : [0.15, 0.18, 0.24];

          const i0 = r * 2;
          const i1 = r * 2 + 1;

          ribPositions[i0 * 3] = sample.centerX + dx * innerR;
          ribPositions[i0 * 3 + 1] = y;
          ribPositions[i0 * 3 + 2] = sample.centerZ + dz * innerR;

          ribPositions[i1 * 3] = sample.centerX + dx * outerR;
          ribPositions[i1 * 3 + 1] = y;
          ribPositions[i1 * 3 + 2] = sample.centerZ + dz * outerR;

          ribColors[i0 * 3] = cr * 0.7;
          ribColors[i0 * 3 + 1] = cg * 0.7;
          ribColors[i0 * 3 + 2] = cb * 0.7;
          ribColors[i1 * 3] = cr;
          ribColors[i1 * 3 + 1] = cg;
          ribColors[i1 * 3 + 2] = cb;
        }

        if (!hasAny) return;

        for (let r = 0; r < numRings - 1; r++) {
          const a = r * 2;
          const b = a + 2;
          const c = b + 1;
          const d = a + 1;
          ribIndices.push(a, b, d);
          ribIndices.push(b, c, d);
        }

        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(ribPositions, 3));
        geo.setAttribute("color", new THREE.BufferAttribute(ribColors, 3));
        geo.setIndex(ribIndices);
        geo.computeVertexNormals();

        const mat = new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.35,
          metalness: 0.1,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
        });
        const ribMesh = new THREE.Mesh(geo, mat);
        scene.add(ribMesh);
        ribbonMeshes.push(ribMesh);
        disposables.push(geo, mat);
      };

      // West Fin: Gamma Ray (Lithology)
      if (grCurveKey) buildRibbon((s) => s.grNorm, Math.PI, "LITHOLOGY", 2.2 * radiusScale);
      // East Fin: Resistivity (Hydrocarbon)
      if (rtCurveKey) buildRibbon((s) => s.rtNorm, 0, "HYDROCARBON", 2.4 * radiusScale);
    }

    // --- 3. Reference Bit Size Wireframe Cylinder ---
    if (useCaliperMesh && caliCurveKey && showBitReference && !useTrajectory) {
      const refGeo = new THREE.CylinderGeometry(
        BASE_RADIUS * radiusScale,
        BASE_RADIUS * radiusScale,
        CYLINDER_HEIGHT,
        24,
        16,
        true
      );
      const refMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        wireframe: true,
        transparent: true,
        opacity: 0.16,
      });
      scene.add(new THREE.Mesh(refGeo, refMat));
      disposables.push(refGeo, refMat);
    }

    // --- 4. Subsurface Spatial Reference Grid & 3D Floating Depth Tick Labels ---
    const grid = new THREE.GridHelper(16, 16, 0x1e293b, 0x0f172a);
    grid.position.y = -CYLINDER_HEIGHT / 2 - 0.3;
    scene.add(grid);

    const axisX = -5.2;
    const axisGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(axisX, CYLINDER_HEIGHT / 2, 0),
      new THREE.Vector3(axisX, -CYLINDER_HEIGHT / 2, 0),
    ]);
    const axisMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.45 });
    scene.add(new THREE.Line(axisGeo, axisMat));
    disposables.push(axisGeo, axisMat);

    const tickCount = 6;
    for (let t = 0; t <= tickCount; t++) {
      const frac = t / tickCount;
      const tickY = CYLINDER_HEIGHT / 2 - frac * CYLINDER_HEIGHT;
      const tickDepth = winMinDepth + frac * winSpan;

      const tickLineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(axisX, tickY, 0),
        new THREE.Vector3(axisX + 0.45, tickY, 0),
      ]);
      scene.add(new THREE.Line(tickLineGeo, axisMat));
      disposables.push(tickLineGeo);

      const { sprite, texture, material } = createDepthSprite(`${tickDepth.toFixed(0)} ${depthUnit}`);
      sprite.position.set(axisX - 1.65, tickY, 0);
      scene.add(sprite);
      disposables.push(texture, material);
    }

    // --- 5. 3D Anomaly Hazard Halo Rings (Hoverable & Clickable) ---
    const anomalyMeshes: THREE.Mesh[] = [];
    let critMatRef: THREE.MeshBasicMaterial | null = null;
    if (showAnomalies && anomalies.length > 0) {
      const visibleAnoms = anomalies
        .filter((a) => a.depthStart >= winMinDepth && a.depthStart <= winMaxDepth)
        .slice(0, 40);
      const haloGeo = new THREE.TorusGeometry(BASE_RADIUS * radiusScale * 1.48, 0.065, 8, 24);
      const critMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.9 });
      const warnMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.8 });
      critMatRef = critMat;
      disposables.push(haloGeo, critMat, warnMat);

      for (const a of visibleAnoms) {
        const norm = (a.depthStart - winMinDepth) / winSpan;
        const ringY = CYLINDER_HEIGHT / 2 - norm * CYLINDER_HEIGHT;
        const rIdx = Math.min(numRings - 1, Math.max(0, Math.round(norm * (numRings - 1))));
        const halo = new THREE.Mesh(haloGeo, a.severity === "CRITICAL" ? critMat : warnMat);
        halo.rotation.x = Math.PI / 2;
        halo.position.set(ringSamples[rIdx].centerX, ringY, ringSamples[rIdx].centerZ);
        halo.userData = { anomaly: a, ringIdx: rIdx, ringY };
        scene.add(halo);
        anomalyMeshes.push(halo);
      }
    }

    // --- 5c. 3D Net Pay & Gas Crossover Sleeves ---
    if (showNetPaySleeves && netPayData.intervals.length > 0) {
      const oilPayMat = new THREE.MeshBasicMaterial({
        color: 0x10b981,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const gasPayMat = new THREE.MeshBasicMaterial({
        color: 0xfacc15,
        transparent: true,
        opacity: 0.26,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const collarOilMat = new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.72 });
      const collarGasMat = new THREE.MeshBasicMaterial({ color: 0xfde047, transparent: true, opacity: 0.8 });
      disposables.push(oilPayMat, gasPayMat, collarOilMat, collarGasMat);

      for (const iv of netPayData.intervals) {
        const segCount = iv.endIdx - iv.startIdx + 1;
        if (segCount < 2) continue;

        const sleevePos = new Float32Array(segCount * stride * 3);
        const sleeveIdx: number[] = [];
        for (let k = 0; k < segCount; k++) {
          const r = iv.startIdx + k;
          const sample = ringSamples[r];
          const y = CYLINDER_HEIGHT / 2 - (r / (numRings - 1)) * CYLINDER_HEIGHT;
          const sleeveR = sample.radius + 0.14;
          for (let s = 0; s <= RADIAL_SEGMENTS; s++) {
            const theta = thetaStart + (s / RADIAL_SEGMENTS) * thetaSweep;
            const idx = k * stride + s;
            sleevePos[idx * 3] = sample.centerX + Math.cos(theta) * sleeveR;
            sleevePos[idx * 3 + 1] = y;
            sleevePos[idx * 3 + 2] = sample.centerZ + Math.sin(theta) * sleeveR;
          }
        }
        for (let k = 0; k < segCount - 1; k++) {
          for (let s = 0; s < RADIAL_SEGMENTS; s++) {
            const a = k * stride + s;
            const b = a + stride;
            sleeveIdx.push(a, b, a + 1, b, b + 1, a + 1);
          }
        }

        const sleeveGeo = new THREE.BufferGeometry();
        sleeveGeo.setAttribute("position", new THREE.BufferAttribute(sleevePos, 3));
        sleeveGeo.setIndex(sleeveIdx);
        sleeveGeo.computeVertexNormals();
        const isGas = iv.payType === "GAS_CROSSOVER";
        scene.add(new THREE.Mesh(sleeveGeo, isGas ? gasPayMat : oilPayMat));
        disposables.push(sleeveGeo);

        // Top & Bottom Pay Collar Rings
        for (const edgeIdx of [iv.startIdx, iv.endIdx]) {
          const edgeSample = ringSamples[edgeIdx];
          const edgeY = CYLINDER_HEIGHT / 2 - (edgeIdx / (numRings - 1)) * CYLINDER_HEIGHT;
          const collarGeo = new THREE.TorusGeometry(edgeSample.radius + 0.16, 0.025, 8, 40);
          const collar = new THREE.Mesh(collarGeo, isGas ? collarGasMat : collarOilMat);
          collar.rotation.x = Math.PI / 2;
          collar.position.set(edgeSample.centerX, edgeY, edgeSample.centerZ);
          scene.add(collar);
          disposables.push(collarGeo);
        }
      }
    }

    // --- 5d. 3D Formation Tops & Geological Horizon Discs ---
    if (showFormationTops && resolvedFormationTops.length > 0) {
      const discRadius = BASE_RADIUS * radiusScale * 2.45;
      const horizonCircleGeo = new THREE.CircleGeometry(discRadius, 48);
      const horizonEdgeGeo = new THREE.TorusGeometry(discRadius, 0.032, 8, 48);
      disposables.push(horizonCircleGeo, horizonEdgeGeo);

      for (const top of resolvedFormationTops) {
        const norm = Math.max(0, Math.min(1, (top.topDepth - winMinDepth) / winSpan));
        const topY = CYLINDER_HEIGHT / 2 - norm * CYLINDER_HEIGHT;
        const rIdx = Math.min(numRings - 1, Math.max(0, Math.round(norm * (numRings - 1))));
        const cx = ringSamples[rIdx].centerX;
        const cz = ringSamples[rIdx].centerZ;
        const colorNum = new THREE.Color(top.color);

        const discMat = new THREE.MeshBasicMaterial({
          color: colorNum,
          transparent: true,
          opacity: 0.12,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const edgeMat = new THREE.MeshBasicMaterial({
          color: colorNum,
          transparent: true,
          opacity: 0.72,
        });
        const lineMat = new THREE.LineBasicMaterial({
          color: colorNum,
          transparent: true,
          opacity: 0.6,
        });

        const planeMesh = new THREE.Mesh(horizonCircleGeo, discMat);
        planeMesh.rotation.x = -Math.PI / 2;
        planeMesh.position.set(cx, topY, cz);
        scene.add(planeMesh);

        const ringMesh = new THREE.Mesh(horizonEdgeGeo, edgeMat);
        ringMesh.rotation.x = Math.PI / 2;
        ringMesh.position.set(cx, topY, cz);
        scene.add(ringMesh);

        // Leader line extending to the right-side formation label
        const labelX = cx + discRadius + 1.9;
        const leaderGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(cx + discRadius, topY, cz),
          new THREE.Vector3(labelX - 1.2, topY, cz),
        ]);
        scene.add(new THREE.Line(leaderGeo, lineMat));

        const { sprite, texture, material } = createFormationSprite(
          top.name,
          `${top.topDepth.toFixed(1)} ${depthUnit}`,
          top.color
        );
        sprite.position.set(labelX + 0.85, topY, cz);
        scene.add(sprite);

        disposables.push(discMat, edgeMat, lineMat, leaderGeo, texture, material);
      }
    }

    // --- 5b. Live 3D Hover Preview Ring ---
    const hoverRingGeo = new THREE.TorusGeometry(BASE_RADIUS * radiusScale * 1.65, 0.035, 10, 48);
    const hoverRingMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.9,
    });
    const hoverRing = new THREE.Mesh(hoverRingGeo, hoverRingMat);
    hoverRing.rotation.x = Math.PI / 2;
    hoverRing.visible = false;
    scene.add(hoverRing);
    disposables.push(hoverRingGeo, hoverRingMat);

    // --- 6. Interactive Depth Horizon Slicer Ring ---
    const slicerGroup = new THREE.Group();
    const slicerRingGeo = new THREE.TorusGeometry(BASE_RADIUS * radiusScale * 1.9, 0.055, 12, 48);
    const slicerRingMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
    const slicerRing = new THREE.Mesh(slicerRingGeo, slicerRingMat);
    slicerRing.rotation.x = Math.PI / 2;
    slicerGroup.add(slicerRing);

    const discGeo = new THREE.RingGeometry(
      BASE_RADIUS * radiusScale * 0.2,
      BASE_RADIUS * radiusScale * 1.9,
      48
    );
    const discMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
    });
    const disc = new THREE.Mesh(discGeo, discMat);
    disc.rotation.x = Math.PI / 2;
    slicerGroup.add(disc);

    const initIdx = Math.min(numRings - 1, Math.max(0, Math.round((slicePercent / 100) * (numRings - 1))));
    slicerGroup.position.set(
      ringSamples[initIdx].centerX,
      CYLINDER_HEIGHT / 2 - (slicePercent / 100) * CYLINDER_HEIGHT,
      ringSamples[initIdx].centerZ
    );
    scene.add(slicerGroup);
    slicerGroupRef.current = slicerGroup;
    disposables.push(slicerRingGeo, slicerRingMat, discGeo, discMat);

    // --- 6B. 3D Depth-Range Measurement Anchors & Interval Cylinder ---
    const mGroup = new THREE.Group();
    const mRingGeo = new THREE.TorusGeometry(BASE_RADIUS * radiusScale * 2.15, 0.065, 14, 48);
    const mRingAMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
    const mRingBMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    const mRingA = new THREE.Mesh(mRingGeo, mRingAMat);
    mRingA.rotation.x = Math.PI / 2;
    mRingA.visible = false;
    const mRingB = new THREE.Mesh(mRingGeo, mRingBMat);
    mRingB.rotation.x = Math.PI / 2;
    mRingB.visible = false;
    const mSleeveGeo = new THREE.CylinderGeometry(
      BASE_RADIUS * radiusScale * 2.05,
      BASE_RADIUS * radiusScale * 2.05,
      1,
      36,
      1,
      true
    );
    const mSleeveMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mSleeve = new THREE.Mesh(mSleeveGeo, mSleeveMat);
    mSleeve.visible = false;
    mGroup.add(mRingA, mRingB, mSleeve);
    scene.add(mGroup);
    measureGroupRef.current = { group: mGroup, ringA: mRingA, ringB: mRingB, sleeve: mSleeve };
    disposables.push(mRingGeo, mRingAMat, mRingBMat, mSleeveGeo, mSleeveMat);

    // --- 7. Direct 3D Hover & Click Raycasting (Anomaly Rings + Borehole + Log Ribbons) ---
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downPos = { x: 0, y: 0 };
    let hoveredHaloMesh: THREE.Mesh | null = null;
    let hoverRafId = 0;

    const resetHoveredHalo = () => {
      if (hoveredHaloMesh) {
        hoveredHaloMesh.scale.setScalar(1.0);
        hoveredHaloMesh = null;
      }
    };

    let lastHoverKey: string | null = null;

    const clearHoverState = () => {
      hoverRing.visible = false;
      resetHoveredHalo();
      controls.autoRotate = autoRotateRef.current;
      if (lastHoverKey !== null) {
        lastHoverKey = null;
        setHoverInfo(null);
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
    };

    const handlePointerMove = (e: PointerEvent) => {
      // Skip raycasting only while actively dragging with a mouse button pressed
      if (e.buttons !== 0) {
        if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 5) {
          clearHoverState();
        }
        return;
      }

      if (hoverRafId) return;
      const clientX = e.clientX;
      const clientY = e.clientY;
      hoverRafId = requestAnimationFrame(() => {
        hoverRafId = 0;

        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);

        // Priority 1: Direct hover on 3D Anomaly Halo Rings (no geometry scaling so cursor never bounces off)
        const anomHits = anomalyMeshes.length > 0 ? raycaster.intersectObjects(anomalyMeshes, false) : [];
        if (anomHits.length > 0) {
          const mesh = anomHits[0].object as THREE.Mesh;
          hoveredHaloMesh = mesh;
          controls.autoRotate = false;

          const anom = mesh.userData.anomaly as NonNullable<Borehole3DViewerProps["anomalies"]>[number];
          const rIdx = mesh.userData.ringIdx as number;
          const ring = ringSamples[rIdx];
          hoverRing.visible = true;
          hoverRing.position.set(ring.centerX, mesh.userData.ringY as number, ring.centerZ);
          renderer.domElement.style.cursor = "pointer";

          const hoverKey = `anom:${rIdx}:${anom.id || anom.depthStart}`;
          if (lastHoverKey === hoverKey) return;
          lastHoverKey = hoverKey;

          const classification = classifyFormationAtDepth({
            grVal: ring.grVal,
            rtVal: ring.rtVal,
            rhobVal: ring.rhobVal,
            nphiVal: ring.nphiVal,
            caliVal: ring.caliVal,
            bitSizeVal: ring.bitSizeVal,
          });
          const overlapping = anomalies.filter(
            (a) => ring.depth >= a.depthStart - 2 && ring.depth <= (a.depthEnd ?? a.depthStart) + 2
          );
          setHoverInfo({
            x: clientX - rect.left,
            y: clientY - rect.top,
            containerW: rect.width,
            containerH: rect.height,
            ring,
            classification,
            hoveredAnomaly: anom,
            overlappingAnomalies: overlapping,
          });
          return;
        }

        resetHoveredHalo();

        // Priority 2: Hover on Borehole Cylinder or Radial Log Ribbons
        const surfaceHits = raycaster.intersectObjects([boreholeMesh, ...ribbonMeshes], false);
        if (surfaceHits.length > 0) {
          const hitY = surfaceHits[0].point.y;
          const pct = Math.max(0, Math.min(100, ((CYLINDER_HEIGHT / 2 - hitY) / CYLINDER_HEIGHT) * 100));
          const rIdx = Math.min(numRings - 1, Math.max(0, Math.round((pct / 100) * (numRings - 1))));
          const ring = ringSamples[rIdx];

          hoverRing.visible = true;
          hoverRing.position.set(ring.centerX, hitY, ring.centerZ);
          controls.autoRotate = false;
          renderer.domElement.style.cursor = "crosshair";

          const hoverKey = `ring:${rIdx}`;
          if (lastHoverKey === hoverKey) return;
          lastHoverKey = hoverKey;

          const classification = classifyFormationAtDepth({
            grVal: ring.grVal,
            rtVal: ring.rtVal,
            rhobVal: ring.rhobVal,
            nphiVal: ring.nphiVal,
            caliVal: ring.caliVal,
            bitSizeVal: ring.bitSizeVal,
          });
          const overlapping = anomalies.filter(
            (a) => ring.depth >= a.depthStart - 2 && ring.depth <= (a.depthEnd ?? a.depthStart) + 2
          );

          setHoverInfo({
            x: clientX - rect.left,
            y: clientY - rect.top,
            containerW: rect.width,
            containerH: rect.height,
            ring,
            classification,
            hoveredAnomaly: null,
            overlappingAnomalies: overlapping,
          });
        } else {
          renderer.domElement.style.cursor = interactionModeRef.current === "PAN" ? "move" : "grab";
          clearHoverState();
        }
      });
    };

    const handlePointerLeave = () => {
      clearHoverState();
    };

    const handlePointerUp = (e: PointerEvent) => {
      const dist = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      if (dist > 6) return; // ignore orbit drags
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      // Priority 1: Direct click on a 3D Anomaly Halo Ring
      const anomHits = anomalyMeshes.length > 0 ? raycaster.intersectObjects(anomalyMeshes, false) : [];
      if (anomHits.length > 0) {
        const mesh = anomHits[0].object as THREE.Mesh;
        const anom = mesh.userData.anomaly as NonNullable<Borehole3DViewerProps["anomalies"]>[number];
        const rIdx = mesh.userData.ringIdx as number;
        const ring = ringSamples[rIdx];
        const pct = Math.max(0, Math.min(100, ((anom.depthStart - winMinDepth) / winSpan) * 100));
        setSlicePercent(pct);
        setAutoRotate(false);

        // Smoothly center and zoom camera closely onto the clicked anomaly halo
        const newTarget = new THREE.Vector3(ring.centerX, mesh.userData.ringY as number, ring.centerZ);
        const curOffset = camera.position.clone().sub(controls.target);
        const horiz = new THREE.Vector3(curOffset.x, 0, curOffset.z);
        if (horiz.lengthSq() < 0.01) horiz.set(0.55, 0, 0.83);
        horiz.normalize();
        const focusDist = Math.min(curOffset.length(), 4.8);
        cameraAnimRef.current = {
          active: true,
          targetPos: newTarget,
          camPos: newTarget.clone().add(
            new THREE.Vector3(horiz.x * focusDist * 0.97, focusDist * 0.16, horiz.z * focusDist * 0.97)
          ),
        };

        onDepthSelectRef.current?.(anom.depthStart);
        onAnomalyClickRef.current?.(anom);
        return;
      }

      const hits = raycaster.intersectObjects([boreholeMesh, ...ribbonMeshes], false);
      if (hits.length > 0) {
        const hitY = hits[0].point.y;
        const pct = Math.max(0, Math.min(100, ((CYLINDER_HEIGHT / 2 - hitY) / CYLINDER_HEIGHT) * 100));
        const rIdx = Math.min(numRings - 1, Math.max(0, Math.round((pct / 100) * (numRings - 1))));
        const ring = ringSamples[rIdx];
        setSlicePercent(pct);
        setAutoRotate(false);
        const resolvedDepth = winMinDepth + (pct / 100) * winSpan;

        // If 3D Depth-Range Measurement Tool is active, place Point A or Point B
        if (measureModeRef.current) {
          if (measureDepthARef.current === null) {
            setMeasureDepthA(resolvedDepth);
            setMeasureDepthB(null);
          } else {
            setMeasureDepthB(resolvedDepth);
          }
          onDepthSelectRef.current?.(resolvedDepth);
          return;
        }

        // Smoothly center & zoom focus onto the clicked borehole depth horizon
        const newTarget = new THREE.Vector3(ring.centerX, hitY, ring.centerZ);
        const curOffset = camera.position.clone().sub(controls.target);
        const horiz = new THREE.Vector3(curOffset.x, 0, curOffset.z);
        if (horiz.lengthSq() < 0.01) horiz.set(0.55, 0, 0.83);
        horiz.normalize();
        const focusDist = Math.min(curOffset.length(), 8.8);
        cameraAnimRef.current = {
          active: true,
          targetPos: newTarget,
          camPos: newTarget.clone().add(
            new THREE.Vector3(horiz.x * focusDist * 0.96, focusDist * 0.18, horiz.z * focusDist * 0.96)
          ),
        };

        onDepthSelectRef.current?.(resolvedDepth);

        // If user clicked directly on an anomalous interval on the borehole, also highlight it
        const overlapping = anomalies.find(
          (a) => resolvedDepth >= a.depthStart - 2 && resolvedDepth <= (a.depthEnd ?? a.depthStart) + 2
        );
        if (overlapping) {
          onAnomalyClickRef.current?.(overlapping);
        }
      }
    };

    // Double-click anywhere on the borehole or anomaly to smoothly zoom right into that depth
    const handleDoubleClick = (e: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const hits = raycaster.intersectObjects([...anomalyMeshes, boreholeMesh, ...ribbonMeshes], false);
      if (hits.length > 0) {
        const pt = hits[0].point;
        const pct = Math.max(0, Math.min(100, ((CYLINDER_HEIGHT / 2 - pt.y) / CYLINDER_HEIGHT) * 100));
        const rIdx = Math.min(numRings - 1, Math.max(0, Math.round((pct / 100) * (numRings - 1))));
        const ring = ringSamples[rIdx];
        const newTarget = new THREE.Vector3(ring.centerX, pt.y, ring.centerZ);
        const curOffset = camera.position.clone().sub(controls.target);
        const horiz = new THREE.Vector3(curOffset.x, 0, curOffset.z);
        if (horiz.lengthSq() < 0.01) horiz.set(0.55, 0, 0.83);
        horiz.normalize();
        const zoomDist = 6.2;
        setAutoRotate(false);
        setSlicePercent(pct);
        cameraAnimRef.current = {
          active: true,
          targetPos: newTarget,
          camPos: newTarget.clone().add(
            new THREE.Vector3(horiz.x * zoomDist * 0.96, zoomDist * 0.2, horiz.z * zoomDist * 0.96)
          ),
        };
      }
    };

    renderer.domElement.addEventListener("pointerdown", handlePointerDown);
    renderer.domElement.addEventListener("pointermove", handlePointerMove);
    renderer.domElement.addEventListener("pointerleave", handlePointerLeave);
    renderer.domElement.addEventListener("pointerup", handlePointerUp);
    renderer.domElement.addEventListener("dblclick", handleDoubleClick);

    // ResizeObserver
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect.width;
        const h = entry.contentRect.height;
        if (w > 0 && h > 0) {
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
        }
      }
    });
    resizeObserver.observe(container);

    let animId = 0;
    let lastReportedPct = 50;
    const minTargetY = -CYLINDER_HEIGHT / 2 - 0.8;
    const maxTargetY = CYLINDER_HEIGHT / 2 + 0.8;
    const startTimeMs = performance.now();

    const animate = () => {
      animId = requestAnimationFrame(animate);

      // Gentle opacity glow pulse on CRITICAL anomaly halos (never scales geometry under cursor)
      if (critMatRef) {
        const elapsedSec = (performance.now() - startTimeMs) * 0.001;
        critMatRef.opacity = 0.72 + 0.24 * Math.sin(elapsedSec * 4.0);
      }

      // Smoothly interpolate camera & target during fly-to / preset transitions while keeping
      // OrbitControls' internal spherical coordinates 100% in sync so user grabs respond on frame 1
      if (cameraAnimRef.current.active) {
        camera.position.lerp(cameraAnimRef.current.camPos, 0.16);
        controls.target.lerp(cameraAnimRef.current.targetPos, 0.16);
        controls.enableDamping = false;
        controls.update();
        controls.enableDamping = true;
        if (
          camera.position.distanceTo(cameraAnimRef.current.camPos) < 0.06 &&
          controls.target.distanceTo(cameraAnimRef.current.targetPos) < 0.06
        ) {
          camera.position.copy(cameraAnimRef.current.camPos);
          controls.target.copy(cameraAnimRef.current.targetPos);
          cameraAnimRef.current.active = false;
          controls.enableDamping = false;
          controls.update();
          controls.enableDamping = true;
        }
      } else {
        controls.update();
      }

      // Sync live 3D North Compass Rose rotation directly via DOM transform (zero React re-renders)
      if (compassRoseRef.current) {
        const azimuthRad = Math.atan2(
          camera.position.x - controls.target.x,
          camera.position.z - controls.target.z
        );
        const deg = (azimuthRad * 180) / Math.PI;
        compassRoseRef.current.style.transform = `rotate(${deg.toFixed(1)}deg)`;
      }

      // Keep vertical pan target within the borehole top-to-bottom span so the well never disappears
      if (controls.target.y < minTargetY) {
        const diff = minTargetY - controls.target.y;
        controls.target.y = minTargetY;
        camera.position.y += diff;
      } else if (controls.target.y > maxTargetY) {
        const diff = maxTargetY - controls.target.y;
        controls.target.y = maxTargetY;
        camera.position.y += diff;
      }

      // Sync vertical scrollbar thumb directly via DOM transform (zero React re-renders during orbit/pan)
      const currentPct = Math.max(
        0,
        Math.min(100, ((CYLINDER_HEIGHT / 2 - controls.target.y) / CYLINDER_HEIGHT) * 100)
      );
      if (Math.abs(currentPct - lastReportedPct) > 0.25) {
        lastReportedPct = currentPct;
        if (scrollThumbRef.current) {
          scrollThumbRef.current.style.top = `${currentPct.toFixed(2)}%`;
        }
      }

      renderer.render(scene, camera);
    };
    animate();

    return () => {
      // Preserve user's exact camera & orbit target across scene updates so view never resets to default
      savedCameraPoseRef.current = {
        pos: camera.position.clone(),
        target: controls.target.clone(),
      };
      cancelAnimationFrame(animId);
      if (hoverRafId) cancelAnimationFrame(hoverRafId);
      controls.removeEventListener("start", handleControlsStart);
      renderer.domElement.removeEventListener("wheel", handleShiftWheelPan, { capture: true });
      renderer.domElement.removeEventListener("pointerdown", handlePointerDown);
      renderer.domElement.removeEventListener("pointermove", handlePointerMove);
      renderer.domElement.removeEventListener("pointerleave", handlePointerLeave);
      renderer.domElement.removeEventListener("pointerup", handlePointerUp);
      renderer.domElement.removeEventListener("dblclick", handleDoubleClick);
      resizeObserver.disconnect();
      controls.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      rendererRef.current = null;
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ringSamples,
    activePalette,
    useCaliperMesh,
    caliCurveKey,
    grCurveKey,
    rtCurveKey,
    showBitReference,
    showLogRibbons,
    showAnomalies,
    showFormationTops,
    showNetPaySleeves,
    cutawayMode,
    netPayData,
    resolvedFormationTops,
    useTrajectory,
    radiusScale,
    anomalies,
    winMinDepth,
    winMaxDepth,
    winSpan,
    depthUnit,
  ]);

  const setCameraPreset = (preset: "ISO" | "SIDE" | "TOP") => {
    if (!cameraRef.current || !controlsRef.current) return;
    const targetPos = new THREE.Vector3(0, 0, 0);
    const camPos =
      preset === "ISO"
        ? new THREE.Vector3(12, 4, 18)
        : preset === "SIDE"
          ? new THREE.Vector3(0, 0, 22)
          : new THREE.Vector3(0, 19, 4.5);

    if (preset === "TOP" || preset === "SIDE") {
      setAutoRotate(false);
    }
    savedCameraPoseRef.current = { pos: camPos.clone(), target: targetPos.clone() };
    cameraAnimRef.current = {
      active: true,
      targetPos,
      camPos,
    };
    setCameraDepthPct(50);
  };

  // Compute live 3D Depth-Range Measurement metrics (MD/TVD, Avg GR/RT/RHOB, Washout Cement Excess)
  const depthMeasurement = useMemo(() => {
    if (measureDepthA === null || measureDepthB === null) return null;
    return computeDepthRangeMeasurement({
      depthA: measureDepthA,
      depthB: measureDepthB,
      depthArr,
      trajectory: trajectory || [],
      grSeries: grCurveKey ? curvesData.curves[grCurveKey] : undefined,
      rtSeries: rtCurveKey ? curvesData.curves[rtCurveKey] : undefined,
      rhobSeries: rhobCurveKey ? curvesData.curves[rhobCurveKey] : undefined,
      caliSeries: caliCurveKey ? curvesData.curves[caliCurveKey] : undefined,
      bitSizeSeries: bsCurveKey ? curvesData.curves[bsCurveKey] : undefined,
      defaultBitSizeIn: nominalBitSize,
      depthUnit,
    });
  }, [
    measureDepthA,
    measureDepthB,
    depthArr,
    trajectory,
    grCurveKey,
    rtCurveKey,
    rhobCurveKey,
    caliCurveKey,
    bsCurveKey,
    curvesData.curves,
    nominalBitSize,
    depthUnit,
  ]);

  // Sync 3D Measurement Anchor Rings & Interval Sleeve without rebuilding scene
  useEffect(() => {
    const mg = measureGroupRef.current;
    if (!mg || ringSamples.length < 2) return;
    const span = Math.max(1e-6, winMaxDepth - winMinDepth);

    const depthToPos = (d: number) => {
      const pct = Math.max(0, Math.min(1, (d - winMinDepth) / span));
      const idx = Math.min(ringSamples.length - 1, Math.max(0, Math.round(pct * (ringSamples.length - 1))));
      const r = ringSamples[idx];
      return { x: r.centerX, y: CYLINDER_HEIGHT / 2 - pct * CYLINDER_HEIGHT, z: r.centerZ };
    };

    if (measureDepthA !== null) {
      const pA = depthToPos(measureDepthA);
      mg.ringA.position.set(pA.x, pA.y, pA.z);
      mg.ringA.visible = true;
    } else {
      mg.ringA.visible = false;
    }

    if (measureDepthA !== null && measureDepthB !== null) {
      const pA = depthToPos(measureDepthA);
      const pB = depthToPos(measureDepthB);
      mg.ringB.position.set(pB.x, pB.y, pB.z);
      mg.ringB.visible = true;
      const height = Math.max(0.08, Math.abs(pA.y - pB.y));
      mg.sleeve.scale.set(1, height, 1);
      mg.sleeve.position.set((pA.x + pB.x) / 2, (pA.y + pB.y) / 2, (pA.z + pB.z) / 2);
      mg.sleeve.visible = true;
    } else {
      mg.ringB.visible = false;
      mg.sleeve.visible = false;
    }
  }, [measureDepthA, measureDepthB, ringSamples, winMinDepth, winMaxDepth]);

  /**
   * Renders a 2x-resolution PNG snapshot of the current 3D borehole angle with:
   * - WellQC+ telemetry header stamp
   * - Baked vertical Depth Scale ruler (left edge)
   * - Baked Colorbar Legend (bottom-right) with palette gradient & min/max range
   */
  const renderHighResSnapshotDataUrl = (transparentBackdrop = false): string | null => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    if (!renderer || !scene || !camera) return null;

    renderer.render(scene, camera);
    const glCanvas = renderer.domElement;
    const scale = Math.min(2, 2200 / Math.max(1, glCanvas.width));
    const out = document.createElement("canvas");
    out.width = Math.round(glCanvas.width * scale);
    out.height = Math.round(glCanvas.height * scale);
    const ctx = out.getContext("2d");
    if (!ctx) return null;

    if (!transparentBackdrop) {
      const bg = ctx.createLinearGradient(0, 0, 0, out.height);
      bg.addColorStop(0, "#020617");
      bg.addColorStop(0.5, "#0f172a");
      bg.addColorStop(1, "#020617");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, out.width, out.height);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(glCanvas, 0, 0, out.width, out.height);

    const pad = Math.round(out.width * 0.024);
    const fontSize = Math.max(16, Math.round(out.width * 0.015));

    // 1. Telemetry Header Stamp (top-left)
    const headerW = Math.min(out.width - pad * 2, fontSize * 34);
    const headerH = fontSize * 3.5;
    ctx.fillStyle = "rgba(2, 6, 23, 0.86)";
    ctx.strokeStyle = "rgba(34, 211, 238, 0.5)";
    ctx.lineWidth = Math.max(2, scale);
    ctx.beginPath();
    ctx.roundRect(pad, pad, headerW, headerH, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#22d3ee";
    ctx.font = `bold ${fontSize}px monospace`;
    ctx.fillText(`WellQC+ 3D Borehole — ${wellName}`, pad + 16, pad + fontSize * 1.45);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = `${Math.round(fontSize * 0.8)}px monospace`;
    ctx.fillText(
      `Curve: ${resolvedCurveKey} (${activePalette})  |  Window: ${winMinDepth.toFixed(0)}–${winMaxDepth.toFixed(0)} ${depthUnit}${
        netPayData.intervals.length > 0
          ? `  |  Net Pay: ${netPayData.totalThickness.toFixed(1)} ${depthUnit}`
          : ""
      }`,
      pad + 16,
      pad + fontSize * 2.7
    );

    // 2. Vertical Depth Scale Ruler (left edge)
    const rulerX = pad + 12;
    const rulerTop = pad + headerH + Math.round(out.height * 0.05);
    const rulerBot = out.height - pad - Math.round(out.height * 0.06);
    if (rulerBot > rulerTop + 80) {
      ctx.strokeStyle = "rgba(34, 211, 238, 0.65)";
      ctx.lineWidth = Math.max(2, scale);
      ctx.beginPath();
      ctx.moveTo(rulerX, rulerTop);
      ctx.lineTo(rulerX, rulerBot);
      ctx.stroke();

      const ticks = 6;
      const tickFont = Math.max(12, Math.round(fontSize * 0.72));
      ctx.font = `bold ${tickFont}px monospace`;
      for (let i = 0; i <= ticks; i++) {
        const frac = i / ticks;
        const y = rulerTop + frac * (rulerBot - rulerTop);
        const depthVal = winMinDepth + frac * (winMaxDepth - winMinDepth);
        ctx.beginPath();
        ctx.moveTo(rulerX, y);
        ctx.lineTo(rulerX + 10 * scale, y);
        ctx.stroke();
        ctx.fillStyle = "rgba(2, 6, 23, 0.78)";
        ctx.fillRect(rulerX + 13 * scale, y - tickFont * 0.7, tickFont * 6.8, tickFont * 1.2);
        ctx.fillStyle = "#e2e8f0";
        ctx.fillText(`${depthVal.toFixed(0)} ${depthUnit}`, rulerX + 16 * scale, y + tickFont * 0.25);
      }
    }

    // 3. Colorbar Legend (bottom-right)
    const palette = COLOR_PALETTES[activePalette] || COLOR_PALETTES.LITHOLOGY;
    const legendW = Math.round(fontSize * 17);
    const legendH = Math.round(fontSize * 4.4);
    const lx = out.width - pad - legendW;
    const ly = out.height - pad - legendH;
    ctx.fillStyle = "rgba(2, 6, 23, 0.88)";
    ctx.strokeStyle = "rgba(51, 65, 85, 0.9)";
    ctx.lineWidth = Math.max(1.5, scale * 0.9);
    ctx.beginPath();
    ctx.roundRect(lx, ly, legendW, legendH, 10);
    ctx.fill();
    ctx.stroke();

    const barPad = 14;
    const barW = legendW - barPad * 2;
    const barH = Math.max(12, Math.round(fontSize * 0.85));
    const grad = ctx.createLinearGradient(lx + barPad, 0, lx + barPad + barW, 0);
    for (const stop of palette.stops) {
      grad.addColorStop(
        stop.t,
        `rgb(${Math.round(stop.rgb[0] * 255)}, ${Math.round(stop.rgb[1] * 255)}, ${Math.round(stop.rgb[2] * 255)})`
      );
    }
    ctx.fillStyle = "#e2e8f0";
    ctx.font = `bold ${Math.round(fontSize * 0.74)}px monospace`;
    ctx.fillText(`${resolvedCurveKey} (${activeUnit || palette.id})`, lx + barPad, ly + fontSize * 1.2);

    ctx.fillStyle = grad;
    ctx.fillRect(lx + barPad, ly + fontSize * 1.6, barW, barH);
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.strokeRect(lx + barPad, ly + fontSize * 1.6, barW, barH);

    ctx.fillStyle = "#94a3b8";
    ctx.font = `${Math.round(fontSize * 0.68)}px monospace`;
    ctx.fillText(`${minVal.toFixed(1)}`, lx + barPad, ly + legendH - 10);
    const maxTxt = `${maxVal.toFixed(1)}`;
    const maxW = ctx.measureText(maxTxt).width;
    ctx.fillText(maxTxt, lx + legendW - barPad - maxW, ly + legendH - 10);

    return out.toDataURL("image/png");
  };

  /** Captures a 2x-resolution PNG snapshot with baked depth scale & colorbar legend */
  const handleExportSnapshot = () => {
    const dataUrl = renderHighResSnapshotDataUrl(false);
    if (!dataUrl) return;
    const link = document.createElement("a");
    const safeName = wellName.replace(/[^a-zA-Z0-9_-]+/g, "_");
    link.download = `${safeName}_3D_Borehole_2x.png`;
    link.href = dataUrl;
    link.click();
  };

  /** Attaches the current 2x 3D snapshot directly to Form WQC-08-A NUPRC PDF certificates */
  const handleAttachSnapshotToPdf = () => {
    const dataUrl = renderHighResSnapshotDataUrl(false);
    if (!dataUrl) return;
    const caption = `3D Borehole (${resolvedCurveKey} · ${activePalette}) | Window ${winMinDepth.toFixed(0)}–${winMaxDepth.toFixed(0)} ${depthUnit}${
      depthMeasurement
        ? ` | Measured ΔMD ${depthMeasurement.mdThickness.toFixed(1)} ${depthUnit} (Cement Excess: ${depthMeasurement.excessVolumeBbl.toFixed(1)} bbl)`
        : ""
    }`;
    const ok = saveBorehole3DSnapshot({
      wellName,
      dataUrl,
      caption,
      capturedAt: new Date().toISOString(),
    });
    if (ok) {
      setPdfAttachedFlash(true);
      setTimeout(() => setPdfAttachedFlash(false), 3200);
    }
  };

  if (curveKeys.length === 0 || depthArr.length < 2) {
    return (
      <div className="p-10 text-center bg-wellqc-card border border-wellqc-border rounded-2xl font-mono text-xs text-slate-400">
        Insufficient curve depth samples to render a 3D borehole mesh.
      </div>
    );
  }

  return (
    <div className="bg-wellqc-card border border-wellqc-border rounded-2xl overflow-hidden shadow-2xl">
      {/* Top 3D Bar */}
      <div className="px-4 py-3 bg-wellqc-panel border-b border-wellqc-border flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-400">
            <Box className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-sm font-extrabold text-white tracking-tight">
              3D Borehole Cylinder &amp; Petrel Log Ribbons — {wellName}
            </h4>
            <p className="text-[11px] font-mono text-wellqc-muted">
              Left-drag to {interactionMode === "PAN" ? "pan up/down" : "orbit 360°"} • Right-drag or right rail to scroll top-to-bottom • Double-click to zoom • {ringSamples.length} rings
            </p>
          </div>
        </div>

        {/* Camera Presets */}
        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => setAutoRotate((r) => !r)}
            className={`px-2.5 py-1 rounded-lg border flex items-center gap-1 font-bold transition-colors ${autoRotate
              ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
              : "bg-wellqc-card border-wellqc-border text-slate-400 hover:text-white"
              }`}
            title="Toggle automatic 360° rotation"
          >
            {autoRotate ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
            <span>{autoRotate ? "Orbiting" : "Paused"}</span>
          </button>
          <button
            type="button"
            onClick={() => setCameraPreset("ISO")}
            className="px-2.5 py-1 rounded-lg bg-wellqc-card border border-wellqc-border text-slate-300 hover:text-white hover:border-cyan-500/50 transition-colors"
          >
            3D Iso
          </button>
          <button
            type="button"
            onClick={() => setCameraPreset("SIDE")}
            className="px-2.5 py-1 rounded-lg bg-wellqc-card border border-wellqc-border text-slate-300 hover:text-white hover:border-cyan-500/50 transition-colors"
          >
            Side
          </button>
          <button
            type="button"
            onClick={() => setCameraPreset("TOP")}
            className="px-2.5 py-1 rounded-lg bg-wellqc-card border border-wellqc-border text-slate-300 hover:text-white hover:border-cyan-500/50 transition-colors"
          >
            Top-Down
          </button>
          <button
            type="button"
            onClick={() => {
              setMeasureMode((prev) => {
                if (prev) {
                  setMeasureDepthA(null);
                  setMeasureDepthB(null);
                }
                return !prev;
              });
            }}
            className={`px-2 py-1 rounded-lg border transition-colors flex items-center gap-1 cursor-pointer ${
              measureMode
                ? "bg-amber-500/20 border-amber-500/50 text-amber-300 font-bold"
                : "bg-wellqc-card border-wellqc-border text-slate-300 hover:text-white hover:border-amber-500/50"
            }`}
            title="Click two depths on the 3D borehole to measure MD/TVD thickness, average logs, and washout cement excess"
          >
            <Ruler className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{measureMode ? "Measuring" : "Measure"}</span>
          </button>
          <button
            type="button"
            onClick={handleExportSnapshot}
            className="px-2 py-1 rounded-lg bg-wellqc-card border border-wellqc-border text-cyan-300 hover:text-white hover:border-cyan-500/50 transition-colors flex items-center gap-1 cursor-pointer"
            title="Download 2x high-resolution 3D PNG snapshot with depth scale & colorbar legend"
          >
            <Camera className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">2× PNG</span>
          </button>
          <button
            type="button"
            onClick={handleAttachSnapshotToPdf}
            className={`px-2 py-1 rounded-lg border transition-colors flex items-center gap-1 cursor-pointer ${
              pdfAttachedFlash
                ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-300 font-bold"
                : "bg-wellqc-card border-wellqc-border text-emerald-300 hover:text-white hover:border-emerald-500/50"
            }`}
            title="Attach this 2x 3D angle directly to Form WQC-08-A NUPRC PDF compliance certificates"
          >
            <FileCheck2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">
              {pdfAttachedFlash ? "Attached to PDF ✓" : "Attach PDF"}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setCameraPreset("ISO");
              setRadiusScale(1.0);
              setClipTopPct(0);
              setClipBotPct(100);
            }}
            className="p-1.5 rounded-lg bg-wellqc-card border border-wellqc-border text-slate-400 hover:text-cyan-400 transition-colors"
            title="Reset camera & full depth window"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Split: 3D WebGL Viewport + Petrophysical Control Sidebar */}
      <div className={compact ? "grid grid-cols-1" : "grid grid-cols-1 lg:grid-cols-12"}>
        {/* 3D Canvas Container */}
        <div
          className={`dark-surface ${
            compact
              ? "min-h-[360px] sm:min-h-[420px]"
              : "lg:col-span-8 min-h-[420px] sm:min-h-[560px] lg:min-h-[650px]"
          } relative bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950 overflow-hidden`}
        >
          {webglError ? (
            <div className="absolute inset-0 flex items-center justify-center p-8 text-center">
              <div className="max-w-md space-y-2 font-mono text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 p-5 rounded-xl">
                <AlertTriangle className="w-6 h-6 mx-auto text-amber-400" />
                <p className="font-bold">3D WebGL Renderer Unavailable</p>
                <p className="text-slate-300">{webglError}</p>
              </div>
            </div>
          ) : (
            <div
              ref={mountRef}
              className={`w-full h-full touch-none overscroll-contain ${
                compact
                  ? "min-h-[360px] sm:min-h-[420px]"
                  : "min-h-[420px] sm:min-h-[560px] lg:min-h-[650px]"
              } ${
                interactionMode === "PAN"
                  ? "cursor-move"
                  : "cursor-grab active:cursor-grabbing"
              }`}
            />
          )}

          {/* Top-Left Depth Extent & Ribbon Legend Badge */}
          <div className="absolute top-3 left-3 max-w-[46%] sm:max-w-none pointer-events-none bg-slate-950/85 backdrop-blur-md border border-slate-800 rounded-xl px-2.5 sm:px-3 py-1.5 sm:py-2 font-mono text-[9px] sm:text-[10px] space-y-1 text-slate-300">
            <div className="flex items-center gap-1.5 text-cyan-400 font-bold truncate">
              <Compass className="w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0" />
              <span className="truncate">
                {winMinDepth.toFixed(0)}–{winMaxDepth.toFixed(0)} {depthUnit}
              </span>
            </div>

          {/* Floating 3D Depth-Range Measurement Tool Card */}
          {measureMode && (
            <div className="pointer-events-auto mt-2 p-2.5 rounded-xl bg-slate-950/95 border border-amber-500/45 shadow-xl space-y-1.5 min-w-[225px] max-w-[260px]">
              <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1">
                <span className="text-[10px] font-bold text-amber-300 uppercase flex items-center gap-1">
                  <Ruler className="w-3 h-3" />
                  3D Depth Measurement
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setMeasureDepthA(null);
                    setMeasureDepthB(null);
                  }}
                  className="text-slate-400 hover:text-white cursor-pointer"
                  title="Clear measurement points"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
              {measureDepthA === null ? (
                <div className="text-[10px] text-slate-300">
                  Click <strong className="text-cyan-300">Depth 1</strong> on the 3D borehole…
                </div>
              ) : measureDepthB === null ? (
                <div className="text-[10px] text-slate-300">
                  Anchor 1: <strong className="text-cyan-300">{measureDepthA.toFixed(1)} {depthUnit}</strong>. Click{" "}
                  <strong className="text-amber-300">Depth 2</strong>…
                </div>
              ) : depthMeasurement ? (
                <div className="space-y-1 text-[10px] font-mono">
                  <div className="flex justify-between text-slate-300">
                    <span>Interval:</span>
                    <strong className="text-white">
                      {depthMeasurement.mdTop.toFixed(1)}–{depthMeasurement.mdBottom.toFixed(1)} {depthUnit}
                    </strong>
                  </div>
                  <div className="flex justify-between text-slate-300">
                    <span>MD / TVD Δ:</span>
                    <strong className="text-cyan-300">
                      {depthMeasurement.mdThickness.toFixed(1)} / {depthMeasurement.tvdThickness.toFixed(1)} {depthUnit}
                    </strong>
                  </div>
                  <div className="flex justify-between text-slate-300">
                    <span>Avg GR / RT / RHOB:</span>
                    <strong className="text-emerald-300">
                      {depthMeasurement.avgGR !== null ? depthMeasurement.avgGR.toFixed(1) : "—"} /{" "}
                      {depthMeasurement.avgRT !== null ? depthMeasurement.avgRT.toFixed(1) : "—"} /{" "}
                      {depthMeasurement.avgRHOB !== null ? depthMeasurement.avgRHOB.toFixed(2) : "—"}
                    </strong>
                  </div>
                  <div className="pt-1 border-t border-slate-800 flex justify-between text-amber-300">
                    <span>Cement Excess:</span>
                    <strong>
                      {depthMeasurement.excessVolumeBbl.toFixed(2)} bbl ({depthMeasurement.excessVolumeFt3.toFixed(1)} ft³)
                    </strong>
                  </div>
                  <div className="flex justify-between text-slate-400 text-[9px]">
                    <span>Over Gauge / Max Washout:</span>
                    <span>
                      +{depthMeasurement.excessPct.toFixed(1)}% · +{depthMeasurement.maxWashoutIn.toFixed(2)}&quot;
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          )}
            {showLogRibbons && (grCurveKey || rtCurveKey) && (
              <div className="hidden sm:flex text-slate-400 items-center gap-2">
                {grCurveKey && <span className="text-yellow-300">← West Fin: {grCurveKey}</span>}
                {rtCurveKey && <span className="text-rose-400">East Fin: {rtCurveKey} →</span>}
              </div>
            )}
            {showNetPaySleeves && netPayData.intervals.length > 0 && (
              <div className="flex items-center gap-1.5 text-emerald-300 font-bold pt-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                <span className="truncate">
                  NET PAY: {netPayData.totalThickness.toFixed(1)} {depthUnit} ({netPayData.intervals.length} {netPayData.intervals.length === 1 ? "zone" : "zones"})
                </span>
              </div>
            )}
          </div>

          {/* Top-Right Floating Interactive Mode & Zoom Controls */}
          <div className="absolute top-3 right-12 z-20 flex items-center gap-1.5 bg-slate-950/88 backdrop-blur-md border border-slate-800 rounded-xl p-1 font-mono text-[10px] shadow-xl">
            <button
              type="button"
              onClick={() => setInteractionMode("ORBIT")}
              className={`px-2 py-1 rounded-lg flex items-center gap-1 font-bold transition-colors cursor-pointer ${
                interactionMode === "ORBIT"
                  ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
                  : "text-slate-400 hover:text-white border border-transparent"
              }`}
              title="Orbit Mode: Left-drag rotates 360°, Right-drag pans up/down"
            >
              <Orbit className="w-3 h-3" />
              <span className="hidden sm:inline">Orbit</span>
            </button>
            <button
              type="button"
              onClick={() => setInteractionMode("PAN")}
              className={`px-2 py-1 rounded-lg flex items-center gap-1 font-bold transition-colors cursor-pointer ${
                interactionMode === "PAN"
                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                  : "text-slate-400 hover:text-white border border-transparent"
              }`}
              title="Drag / Scroll Mode: Left-drag moves smoothly up & down the borehole"
            >
              <Hand className="w-3 h-3" />
              <span className="hidden sm:inline">Drag</span>
            </button>
            <div className="w-px h-4 bg-slate-800 mx-0.5" />
            <button
              type="button"
              onClick={() => zoomCameraBy(0.75)}
              className="p-1.5 rounded-lg text-slate-300 hover:text-cyan-300 hover:bg-slate-800/80 transition-colors cursor-pointer"
              title="Zoom In Closer"
              aria-label="Zoom in"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => zoomCameraBy(1.33)}
              className="p-1.5 rounded-lg text-slate-300 hover:text-cyan-300 hover:bg-slate-800/80 transition-colors cursor-pointer"
              title="Zoom Out"
              aria-label="Zoom out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setCameraPreset("ISO")}
              className="p-1.5 rounded-lg text-slate-300 hover:text-cyan-300 hover:bg-slate-800/80 transition-colors cursor-pointer"
              title="Fit Full Borehole View"
              aria-label="Fit full view"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          </div>

          {/* Live Rotating 3D North Compass Rose (Click to align facing North) */}
          <button
            type="button"
            onClick={() => setCameraPreset("SIDE")}
            title="Live 3D Azimuth Compass — Click to align facing North"
            aria-label="Align camera to North"
            className="absolute top-14 right-12 z-20 w-10 h-10 rounded-full bg-slate-950/88 backdrop-blur-md border border-slate-700/80 hover:border-cyan-400/70 shadow-xl flex items-center justify-center cursor-pointer transition-colors"
          >
            <div
              ref={compassRoseRef}
              className="relative w-8 h-8 flex items-center justify-center will-change-transform"
            >
              <span className="absolute -top-0.5 text-[8px] font-mono font-black text-rose-400 leading-none">
                N
              </span>
              <span className="absolute -bottom-0.5 text-[7px] font-mono font-bold text-slate-500 leading-none">
                S
              </span>
              <span className="absolute right-0 text-[7px] font-mono font-bold text-slate-500 leading-none">
                E
              </span>
              <span className="absolute left-0 text-[7px] font-mono font-bold text-slate-500 leading-none">
                W
              </span>
              <svg viewBox="0 0 24 24" className="w-4 h-4">
                <polygon points="12,3 15,12 12,10 9,12" fill="#f43f5e" />
                <polygon points="12,21 9,12 12,14 15,12" fill="#64748b" />
              </svg>
            </div>
          </button>

          {/* Right-Edge Interactive Borehole Vertical Depth Scrollbar & Anomaly Minimap */}
          <div className="absolute top-3 bottom-3 right-2 sm:right-2.5 z-20 w-8 sm:w-7 flex flex-col items-center justify-between bg-slate-950/85 backdrop-blur-md border border-slate-800 rounded-xl py-2 px-1 select-none shadow-xl">
            <button
              type="button"
              onClick={() => flyToDepthPct(0)}
              className="text-[8px] font-mono font-bold text-cyan-400 hover:text-white leading-none cursor-pointer"
              title={`Jump to Top (${winMinDepth.toFixed(0)} ${depthUnit})`}
            >
              TOP
            </button>

            {/* Draggable Vertical Track */}
            <div
              className="relative flex-1 w-full my-2 flex items-center justify-center cursor-ns-resize touch-none"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                const rect = e.currentTarget.getBoundingClientRect();
                const pct = ((e.clientY - rect.top) / rect.height) * 100;
                scrollCameraToPct(pct);
              }}
              onPointerMove={(e) => {
                if (e.buttons !== 1) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const pct = ((e.clientY - rect.top) / rect.height) * 100;
                scrollCameraToPct(pct);
              }}
              title="Drag to scroll zoomed 3D view smoothly from top to bottom"
            >
              {/* Center Borehole Track Line */}
              <div className="w-1 h-full rounded-full bg-slate-800 relative">
                {/* Anomaly Tick Markers on Rail (Click to fly straight to anomaly) */}
                {showAnomalies &&
                  visibleWindowAnomalies.slice(0, 40).map((anom, idx) => {
                    const pct = Math.max(
                      0,
                      Math.min(100, ((anom.depthStart - winMinDepth) / winSpan) * 100)
                    );
                    const isCrit = anom.severity === "CRITICAL";
                    return (
                      <button
                        key={anom.id || `${anom.depthStart}-${idx}`}
                        type="button"
                        onPointerDown={(ev) => {
                          ev.stopPropagation();
                          focusAnomalyAtIndex(idx);
                        }}
                        style={{ top: `${pct}%` }}
                        className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 w-3.5 h-1.5 rounded-full transition-transform hover:scale-125 cursor-pointer ${
                          isCrit
                            ? "bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.85)]"
                            : "bg-amber-400 shadow-[0_0_5px_rgba(245,158,11,0.75)]"
                        }`}
                        title={`Zoom to ${anom.anomalyType.replace(/_/g, " ")} (${anom.curveMnemonic}) @ ${anom.depthStart.toFixed(1)} ${depthUnit}`}
                      />
                    );
                  })}

                {/* Active Camera Viewport Thumb */}
                <div
                  ref={scrollThumbRef}
                  style={{ top: `${cameraDepthPct}%` }}
                  className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-cyan-400 border-2 border-slate-950 shadow-[0_0_10px_rgba(34,211,238,0.9)] pointer-events-none"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => flyToDepthPct(100)}
              className="text-[8px] font-mono font-bold text-slate-400 hover:text-white leading-none cursor-pointer"
              title={`Jump to Base (${winMaxDepth.toFixed(0)} ${depthUnit})`}
            >
              BOT
            </button>
          </div>

          {/* Bottom-Right Anomaly Stepper Pill (Fly Top-to-Bottom Across Anomalies) */}
          {showAnomalies && visibleWindowAnomalies.length > 0 && (
            <div className="absolute bottom-3 right-12 z-20 flex items-center gap-1 bg-slate-950/90 backdrop-blur-md border border-rose-500/35 rounded-xl px-2 py-1.5 font-mono text-[10px] shadow-xl">
              <AlertTriangle className="w-3 h-3 text-rose-400 shrink-0" />
              <span className="text-slate-200 font-bold whitespace-nowrap px-1">
                {activeAnomalyIdx >= 0 && activeAnomalyIdx < visibleWindowAnomalies.length
                  ? `Anomaly ${activeAnomalyIdx + 1}/${visibleWindowAnomalies.length}`
                  : `${visibleWindowAnomalies.length} Anomalies`}
              </span>
              <button
                type="button"
                onClick={() =>
                  focusAnomalyAtIndex(
                    activeAnomalyIdx <= 0 ? visibleWindowAnomalies.length - 1 : activeAnomalyIdx - 1
                  )
                }
                className="p-1 rounded-lg bg-slate-900 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-400/50 text-slate-200 hover:text-rose-200 transition-colors cursor-pointer"
                title="Zoom to previous (shallower) anomaly"
                aria-label="Previous anomaly"
              >
                <ChevronUp className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() =>
                  focusAnomalyAtIndex(
                    activeAnomalyIdx < 0 ? 0 : activeAnomalyIdx + 1
                  )
                }
                className="p-1 rounded-lg bg-slate-900 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-400/50 text-slate-200 hover:text-rose-200 transition-colors cursor-pointer"
                title="Zoom to next (deeper) anomaly"
                aria-label="Next anomaly"
              >
                <ChevronDown className="w-3 h-3" />
              </button>
            </div>
          )}

          {/* Bottom-Left Colorbar Overlay */}
          <div
            className={`absolute ${
              showAnomalies && visibleWindowAnomalies.length > 0
                ? "bottom-14 sm:bottom-3"
                : "bottom-3"
            } left-3 ${
              compact ? "w-48 sm:w-52" : "right-12 sm:right-auto sm:w-64"
            } pointer-events-none bg-slate-950/85 backdrop-blur-md border border-slate-800 rounded-xl p-2.5 sm:p-3 font-mono text-[10px] space-y-1.5`}
          >
            <div className="flex items-center justify-between text-slate-200 font-bold">
              <span>{resolvedCurveKey} ({activeStd.standardMnemonic})</span>
              <span className="text-cyan-400">{activeUnit || "units"}</span>
            </div>
            <div
              className="h-2.5 w-full rounded-full border border-white/15"
              style={{ background: COLOR_PALETTES[activePalette].cssGradient }}
            />
            <div className="flex justify-between text-slate-400">
              <span>{minVal}</span>
              <span>{isLogScale ? "Log Scale" : ((minVal + maxVal) / 2).toFixed(1)}</span>
              <span>{maxVal}</span>
            </div>
          </div>

          {/* Docked Side Hover Inspector Frame (anchored left so it never blocks the 3D borehole) */}
          {hoverInfo && (
            <div className="absolute top-14 sm:top-16 left-3 z-30 pointer-events-none w-48 sm:w-52 max-h-[58%] overflow-hidden bg-slate-950/92 backdrop-blur-xl border border-cyan-500/40 rounded-xl shadow-2xl p-2.5 font-mono text-[10px] space-y-1.5 animate-in fade-in duration-100">
              {/* Header Depth */}
              <div className="flex items-center justify-between gap-1 border-b border-slate-800 pb-1">
                <div className="flex items-center gap-1 text-cyan-400 font-black text-[11px] truncate">
                  <Crosshair className="w-3 h-3 shrink-0" />
                  <span>{hoverInfo.ring.depth.toFixed(1)} {depthUnit}</span>
                </div>
                {hoverInfo.hoveredAnomaly ? (
                  <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[8px] font-black uppercase shrink-0">
                    {onAnomalyClick ? "Click Fix" : "ANOMALY"}
                  </span>
                ) : (
                  <span className="text-[8px] text-slate-400 shrink-0">Click Lock</span>
                )}
              </div>

              {/* Highlighted Anomaly Diagnostic Banner (compact) */}
              {(hoverInfo.hoveredAnomaly || hoverInfo.overlappingAnomalies.length > 0) && (() => {
                const anom = hoverInfo.hoveredAnomaly || hoverInfo.overlappingAnomalies[0];
                const isCrit = anom.severity === "CRITICAL";
                return (
                  <div
                    className={`p-1.5 rounded-lg border space-y-0.5 ${isCrit
                      ? "bg-rose-500/15 border-rose-500/40 text-rose-200"
                      : "bg-amber-500/15 border-amber-500/40 text-amber-200"
                      }`}
                  >
                    <div className="flex items-center justify-between gap-1 text-[9px] font-black uppercase">
                      <span className="flex items-center gap-1 truncate">
                        <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                        <span className="truncate">{anom.anomalyType.replace(/_/g, " ")}</span>
                      </span>
                      <span className="shrink-0 opacity-80">{anom.curveMnemonic}</span>
                    </div>
                    <p className="text-[9px] font-sans leading-tight text-slate-200 line-clamp-2">
                      {anom.description}
                    </p>
                  </div>
                );
              })()}

              {/* Petrophysical Facies & Fluid Interpretation */}
              <div className="space-y-1 text-[9.5px]">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-slate-400 shrink-0">Rock:</span>
                  <span className="flex items-center gap-1 font-bold text-right truncate" style={{ color: hoverInfo.classification.lithologyColor }}>
                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: hoverInfo.classification.lithologyColor }} />
                    <span className="truncate">{hoverInfo.classification.lithology}</span>
                  </span>
                </div>

                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-slate-400 shrink-0">Fluid:</span>
                  <span className="flex items-center gap-1 font-bold text-right truncate" style={{ color: hoverInfo.classification.fluidColor }}>
                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: hoverInfo.classification.fluidColor }} />
                    <span className="truncate">{hoverInfo.classification.fluid}</span>
                  </span>
                </div>

                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-slate-400 shrink-0">Hole:</span>
                  <span className="font-bold text-right truncate" style={{ color: hoverInfo.classification.boreholeColor }}>
                    {hoverInfo.classification.boreholeState}
                  </span>
                </div>
              </div>

              {/* Multi-Curve Readings Grid */}
              <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 pt-1 border-t border-slate-800 text-[9px]">
                {hoverInfo.ring.grVal !== null && (
                  <div className="flex justify-between gap-1">
                    <span className="text-slate-400">GR</span>
                    <span className="text-yellow-300 font-bold">{hoverInfo.ring.grVal.toFixed(1)}</span>
                  </div>
                )}
                {hoverInfo.ring.rtVal !== null && (
                  <div className="flex justify-between gap-1">
                    <span className="text-slate-400">RT</span>
                    <span className="text-rose-300 font-bold">{hoverInfo.ring.rtVal.toFixed(1)}</span>
                  </div>
                )}
                {hoverInfo.ring.rhobVal !== null && (
                  <div className="flex justify-between gap-1">
                    <span className="text-slate-400">RHOB</span>
                    <span className="text-amber-300 font-bold">{hoverInfo.ring.rhobVal.toFixed(2)}</span>
                  </div>
                )}
                {hoverInfo.ring.nphiVal !== null && (
                  <div className="flex justify-between gap-1">
                    <span className="text-slate-400">NPHI</span>
                    <span className="text-sky-300 font-bold">{hoverInfo.ring.nphiVal.toFixed(2)}</span>
                  </div>
                )}
                {hoverInfo.ring.caliVal !== null && (
                  <div className="flex justify-between gap-1">
                    <span className="text-slate-400">CALI</span>
                    <span className="text-purple-300 font-bold">{hoverInfo.ring.caliVal.toFixed(2)}</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right Controls & Live Horizon Telemetry Sidebar */}
        <div
          className={`${
            compact
              ? "border-t max-h-[430px]"
              : "lg:col-span-4 border-t lg:border-t-0 lg:border-l max-h-[650px]"
          } border-wellqc-border bg-wellqc-panel/70 p-4 sm:p-5 space-y-4 font-mono text-xs overflow-y-auto`}
        >
          {/* 1. Color Attribute Curve Selector */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
              <span>Borehole Wall Attribute</span>
            </label>
            <select
              value={resolvedCurveKey}
              onChange={(e) => {
                setActiveCurveKey(e.target.value);
                setPaletteOverride(null);
              }}
              className="w-full bg-wellqc-dark border border-wellqc-border rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500"
            >
              {curveKeys.map((k) => {
                const std = standardiseMnemonic(k);
                return (
                  <option key={k} value={k}>
                    {k} — {STANDARD_CURVES[std.standardMnemonic]?.name || std.standardMnemonic}
                  </option>
                );
              })}
            </select>
          </div>

          {/* 2. Petrophysical Palette Selector */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-emerald-400" />
              <span>Color Palette</span>
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              {(Object.keys(COLOR_PALETTES) as ColorPaletteId[]).map((pid) => {
                const p = COLOR_PALETTES[pid];
                const isSelected = activePalette === pid;
                return (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => setPaletteOverride(pid)}
                    className={`p-2 rounded-xl border text-left transition-all ${isSelected
                      ? "bg-cyan-500/10 border-cyan-500/50 text-white"
                      : "bg-wellqc-dark/60 border-wellqc-border text-slate-400 hover:text-white"
                      }`}
                  >
                    <div className="font-bold text-[10px] truncate mb-1">{p.label.split(" ")[0]}</div>
                    <div
                      className="h-1.5 w-full rounded-full"
                      style={{ background: p.cssGradient }}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Depth Focus Window (Pay-Zone Clipping) */}
          <div className="space-y-2 pt-2 border-t border-wellqc-border/70">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Scissors className="w-3.5 h-3.5 text-amber-400" />
                <span>Depth Focus Window</span>
              </span>
              {isClipped && (
                <button
                  type="button"
                  onClick={() => {
                    setClipTopPct(0);
                    setClipBotPct(100);
                  }}
                  className="text-[10px] text-cyan-400 hover:underline font-bold"
                >
                  Full Well
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 text-[10px]">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-slate-400">Top ({depthUnit}):</span>
                  <input
                    type="number"
                    step="1"
                    min={Math.floor(fullMinDepth)}
                    max={Math.floor(clipEndDepth - 1)}
                    value={Math.round(clipStartDepth)}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (Number.isFinite(v)) {
                        const pct = Math.max(0, Math.min(clipBotPct - 2, ((v - fullMinDepth) / fullSpan) * 100));
                        setClipTopPct(pct);
                      }
                    }}
                    className="w-16 bg-wellqc-dark border border-wellqc-border rounded px-1.5 py-0.5 text-[10px] text-white font-bold text-right focus:outline-none focus:border-amber-400"
                    title="Enter exact top focus depth"
                  />
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, clipBotPct - 5)}
                  step={1}
                  value={clipTopPct}
                  onChange={(e) => setClipTopPct(parseFloat(e.target.value))}
                  className="w-full accent-amber-400"
                />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-slate-400">Base ({depthUnit}):</span>
                  <input
                    type="number"
                    step="1"
                    min={Math.ceil(clipStartDepth + 1)}
                    max={Math.ceil(fullMaxDepth)}
                    value={Math.round(clipEndDepth)}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (Number.isFinite(v)) {
                        const pct = Math.max(clipTopPct + 2, Math.min(100, ((v - fullMinDepth) / fullSpan) * 100));
                        setClipBotPct(pct);
                      }
                    }}
                    className="w-16 bg-wellqc-dark border border-wellqc-border rounded px-1.5 py-0.5 text-[10px] text-white font-bold text-right focus:outline-none focus:border-amber-400"
                    title="Enter exact base focus depth"
                  />
                </div>
                <input
                  type="range"
                  min={Math.min(100, clipTopPct + 5)}
                  max={100}
                  step={1}
                  value={clipBotPct}
                  onChange={(e) => setClipBotPct(parseFloat(e.target.value))}
                  className="w-full accent-amber-400"
                />
              </div>
            </div>
          </div>

          {/* 4. 3D Geometry, Ribbons & Bit Size */}
          <div className="space-y-2 pt-2 border-t border-wellqc-border/70">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5 text-cyan-400" />
              <span>3D Geometry &amp; Ribbons</span>
            </div>

            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className={grCurveKey || rtCurveKey ? "text-slate-200" : "text-slate-500"}>
                3D Log Ribbons (GR / RT Fins)
              </span>
              <input
                type="checkbox"
                disabled={!grCurveKey && !rtCurveKey}
                checked={showLogRibbons && Boolean(grCurveKey || rtCurveKey)}
                onChange={(e) => setShowLogRibbons(e.target.checked)}
                className="accent-emerald-400 w-4 h-4"
              />
            </label>

            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className={caliCurveKey ? "text-slate-200" : "text-slate-500"}>
                Caliper Washout Mesh {caliCurveKey ? `(${caliCurveKey})` : "(No CALI)"}
              </span>
              <input
                type="checkbox"
                disabled={!caliCurveKey}
                checked={useCaliperMesh && Boolean(caliCurveKey)}
                onChange={(e) => setUseCaliperMesh(e.target.checked)}
                className="accent-cyan-400 w-4 h-4"
              />
            </label>

            {caliCurveKey && useCaliperMesh && (
              <div className="flex items-center justify-between gap-2 pl-2 border-l-2 border-cyan-500/30">
                <span className="text-[10px] text-slate-400">
                  Bit Size {bsCurveKey ? `(Auto: ${bsCurveKey})` : "(Nominal)"}:
                </span>
                <div className="flex items-center gap-1">
                  {STANDARD_BIT_SIZES.map((bs) => (
                    <button
                      key={bs}
                      type="button"
                      onClick={() => setNominalBitSize(bs)}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${nominalBitSize === bs
                        ? "bg-cyan-500/20 border-cyan-400 text-cyan-300"
                        : "bg-wellqc-dark border-wellqc-border text-slate-400 hover:text-white"
                        }`}
                    >
                      {bs}&Prime;
                    </button>
                  ))}
                </div>
              </div>
            )}

            {caliCurveKey && useCaliperMesh && (
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-slate-300">Bit Size Gauge Wireframe</span>
                <input
                  type="checkbox"
                  checked={showBitReference}
                  onChange={(e) => setShowBitReference(e.target.checked)}
                  className="accent-cyan-400 w-4 h-4"
                />
              </label>
            )}

            {inclCurveKey && (
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-emerald-300">True 3D Trajectory ({inclCurveKey})</span>
                <input
                  type="checkbox"
                  checked={useTrajectory}
                  onChange={(e) => setUseTrajectory(e.target.checked)}
                  className="accent-emerald-400 w-4 h-4"
                />
              </label>
            )}

            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-slate-300">3D Anomaly Halo Rings ({anomalies.length})</span>
              <input
                type="checkbox"
                checked={showAnomalies}
                onChange={(e) => setShowAnomalies(e.target.checked)}
                className="accent-rose-400 w-4 h-4"
              />
            </label>

            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-slate-200">
                3D Formation Tops ({resolvedFormationTops.length})
              </span>
              <input
                type="checkbox"
                checked={showFormationTops}
                onChange={(e) => setShowFormationTops(e.target.checked)}
                className="accent-purple-400 w-4 h-4"
              />
            </label>

            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-emerald-300">
                Net Pay Sleeves ({netPayData.intervals.length > 0 ? `${netPayData.totalThickness.toFixed(0)} ${depthUnit}` : "0"})
              </span>
              <input
                type="checkbox"
                checked={showNetPaySleeves}
                onChange={(e) => setShowNetPaySleeves(e.target.checked)}
                className="accent-emerald-400 w-4 h-4"
              />
            </label>

            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-amber-300">90° Core Cutaway Cross-Section</span>
              <input
                type="checkbox"
                checked={cutawayMode}
                onChange={(e) => setCutawayMode(e.target.checked)}
                className="accent-amber-400 w-4 h-4"
              />
            </label>

            <div className="space-y-1 pt-0.5">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>Borehole Radius Scale</span>
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={0.5}
                    max={2.5}
                    step={0.05}
                    value={Number(radiusScale.toFixed(2))}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (Number.isFinite(v)) {
                        setRadiusScale(Math.max(0.5, Math.min(2.5, v)));
                      }
                    }}
                    className="w-14 bg-wellqc-dark border border-wellqc-border rounded px-1.5 py-0.5 text-[10px] text-cyan-300 font-bold text-right focus:outline-none focus:border-cyan-400"
                    title="Type exact borehole radius multiplier (0.5x – 2.5x)"
                  />
                  <span className="text-cyan-300 font-bold">x</span>
                </div>
              </div>
              <input
                type="range"
                min={0.6}
                max={1.8}
                step={0.05}
                value={Math.max(0.6, Math.min(1.8, radiusScale))}
                onChange={(e) => setRadiusScale(parseFloat(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </div>
          </div>

          {/* 5. Interactive Depth Horizon Slicer & Exact Target Depth Monitor */}
          <div className="space-y-2 pt-2 border-t border-wellqc-border/70">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
                <Crosshair className="w-3.5 h-3.5" />
                <span>Depth Horizon Monitor</span>
              </span>
              {sliceTelemetry && (
                <span className="text-white font-black">
                  {sliceTelemetry.depth.toFixed(1)} {depthUnit}
                </span>
              )}
            </div>

            {/* Direct Exact Target Depth Entry */}
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                step="0.5"
                min={fullMinDepth}
                max={fullMaxDepth}
                value={manualDepthInput}
                onChange={(e) => setManualDepthInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleJumpToManualDepth();
                  }
                }}
                placeholder={`Type exact depth (${fullMinDepth.toFixed(0)}–${fullMaxDepth.toFixed(0)} ${depthUnit})`}
                className="flex-1 bg-wellqc-dark border border-wellqc-border rounded-lg px-2.5 py-1.5 text-[11px] text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
              <button
                type="button"
                onClick={handleJumpToManualDepth}
                className="px-2.5 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-300 font-bold text-[11px] transition-colors shrink-0"
                title="Jump 3D horizon disc to this exact depth"
              >
                Monitor
              </button>
            </div>

            <input
              type="range"
              min={0}
              max={100}
              step={0.25}
              value={activeSlicePercent}
              onChange={(e) => {
                const pct = parseFloat(e.target.value);
                setSlicePercent(pct);
                const resolvedDepth = winMinDepth + (pct / 100) * winSpan;
                setManualDepthInput(resolvedDepth.toFixed(1));
                if (onDepthSelect) {
                  onDepthSelect(resolvedDepth);
                }
              }}
              className="w-full accent-cyan-400"
            />

            {sliceTelemetry && (
              <div className="p-3 rounded-xl bg-wellqc-dark border border-wellqc-border space-y-1.5 text-[11px]">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Rock / Facies:</span>
                  <span className="font-bold truncate" style={{ color: sliceTelemetry.classification.lithologyColor }}>
                    {sliceTelemetry.classification.lithology}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Fluid / Pay:</span>
                  <span className="font-bold truncate" style={{ color: sliceTelemetry.classification.fluidColor }}>
                    {sliceTelemetry.classification.fluid}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Est. Hydrostatic:</span>
                  <span className="text-amber-300 font-bold">
                    {Math.round(sliceTelemetry.estHydrostaticPsi).toLocaleString()} psi
                  </span>
                </div>
                {useTrajectory && inclCurveKey && (
                  <div className="flex justify-between">
                    <span className="text-slate-400">TVD / MD:</span>
                    <span className="text-emerald-300 font-bold">
                      {sliceTelemetry.tvd.toFixed(1)} / {sliceTelemetry.depth.toFixed(1)} {depthUnit}
                    </span>
                  </div>
                )}

                <div className="flex justify-between">
                  <span className="text-slate-400">{resolvedCurveKey}:</span>
                  {sliceTelemetry.attrVal !== null ? (
                    <span className="text-cyan-300 font-bold">
                      {sliceTelemetry.attrVal.toFixed(2)} {activeUnit}
                    </span>
                  ) : (
                    <span className="text-rose-400 font-bold">NULL GAP</span>
                  )}
                </div>

                {sliceTelemetry.caliVal !== null && (
                  <div className="flex justify-between">
                    <span className="text-slate-400">
                      Caliper (BS {sliceTelemetry.bitSizeVal.toFixed(2)}&Prime;):
                    </span>
                    <span
                      className={`font-bold ${(sliceTelemetry.washoutIn ?? 0) > 1.0
                        ? "text-rose-400"
                        : "text-emerald-400"
                        }`}
                    >
                      {sliceTelemetry.caliVal.toFixed(2)} in
                      {sliceTelemetry.washoutIn !== null && sliceTelemetry.washoutIn > 0.5
                        ? ` (+${sliceTelemetry.washoutIn.toFixed(1)}" washout)`
                        : ""}
                    </span>
                  </div>
                )}

                {sliceTelemetry.anomalies.length > 0 && (
                  <div className="pt-1.5 border-t border-slate-800 text-[10px] text-rose-300 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span className="truncate">
                      {sliceTelemetry.anomalies[0].anomalyType.replace(/_/g, " ")} (
                      {sliceTelemetry.anomalies[0].curveMnemonic})
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
