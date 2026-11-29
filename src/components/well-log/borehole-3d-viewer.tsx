"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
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
} from "lucide-react";
import { STANDARD_CURVES, standardiseMnemonic } from "@/lib/las/standardiser";
import { isValidSample } from "./petrophysical-fills";
import {
  COLOR_PALETTES,
  ColorPaletteId,
  BoreholeRingSample,
  FormationClassification,
  buildBoreholeRingSamples,
  classifyFormationAtDepth,
  computeMinimumCurvaturePath,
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
const RADIAL_SEGMENTS = 48;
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
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(2.8, 0.7, 1);
  return { sprite, texture, material };
}

export function Borehole3DViewer({
  wellName,
  depthUnit,
  startDepth,
  stopDepth,
  curvesData,
  anomalies = [],
  selectedDepth,
  onDepthSelect,
  onAnomalyClick,
  compact = false,
}: Borehole3DViewerProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const slicerGroupRef = useRef<THREE.Group | null>(null);
  const autoRotateRef = useRef<boolean>(true);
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
  const [useTrajectory, setUseTrajectory] = useState<boolean>(Boolean(inclCurveKey));
  const [autoRotate, setAutoRotate] = useState<boolean>(true);
  const [radiusScale, setRadiusScale] = useState<number>(1.0);
  const [slicePercent, setSlicePercent] = useState<number>(35);
  const [manualDepthInput, setManualDepthInput] = useState<string>("");
  const [webglError, setWebglError] = useState<string | null>(null);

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
        maxRings: 360,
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
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      queueMicrotask(() => {
        setWebglError("WebGL 3D context is unavailable in this browser environment.");
      });
      return;
    }

    queueMicrotask(() => setWebglError(null));
    const width = container.clientWidth || 640;
    const height = container.clientHeight || 580;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;

    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 220);
    camera.position.set(12, 4, 18);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 4;
    controls.maxDistance = 46;
    controls.autoRotate = autoRotateRef.current;
    controls.autoRotateSpeed = 1.0;
    controlsRef.current = controls;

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

    // --- 1. Borehole Cylindrical Vertex-Colored Mesh ---
    const numRings = ringSamples.length;
    const stride = RADIAL_SEGMENTS + 1;
    const vertexCount = numRings * stride;
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const indices: number[] = [];

    for (let r = 0; r < numRings; r++) {
      const sample = ringSamples[r];
      const y = CYLINDER_HEIGHT / 2 - (r / (numRings - 1)) * CYLINDER_HEIGHT;
      const rad = sample.radius;
      const [cr, cg, cb] =
        sample.normalizedAttr < 0
          ? [0.12, 0.14, 0.18]
          : sampleColorMap(sample.normalizedAttr, activePalette);

      for (let s = 0; s <= RADIAL_SEGMENTS; s++) {
        const theta = (s / RADIAL_SEGMENTS) * Math.PI * 2;
        const idx = r * stride + s;
        positions[idx * 3] = sample.centerX + Math.cos(theta) * rad;
        positions[idx * 3 + 1] = y;
        positions[idx * 3 + 2] = sample.centerZ + Math.sin(theta) * rad;

        colors[idx * 3] = cr;
        colors[idx * 3 + 1] = cg;
        colors[idx * 3 + 2] = cb;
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
    boreholeGeo.setIndex(indices);
    boreholeGeo.computeVertexNormals();

    const boreholeMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.12,
      side: THREE.DoubleSide,
    });
    const boreholeMesh = new THREE.Mesh(boreholeGeo, boreholeMat);
    scene.add(boreholeMesh);
    disposables.push(boreholeGeo, boreholeMat);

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
    if (showAnomalies && anomalies.length > 0) {
      const visibleAnoms = anomalies
        .filter((a) => a.depthStart >= winMinDepth && a.depthStart <= winMaxDepth)
        .slice(0, 40);
      const haloGeo = new THREE.TorusGeometry(BASE_RADIUS * radiusScale * 1.48, 0.065, 12, 40);
      const critMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.88 });
      const warnMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.78 });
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

    // --- 7. Direct 3D Hover & Click Raycasting (Anomaly Rings + Borehole + Log Ribbons) ---
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downPos = { x: 0, y: 0 };
    let isDragging = false;
    let hoveredHaloMesh: THREE.Mesh | null = null;
    let hoverRafId = 0;

    const resetHoveredHalo = () => {
      if (hoveredHaloMesh) {
        hoveredHaloMesh.scale.setScalar(1.0);
        hoveredHaloMesh = null;
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
      isDragging = true;
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (isDragging && Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 5) {
        hoverRing.visible = false;
        resetHoveredHalo();
        setHoverInfo(null);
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

        // Priority 1: Direct hover on 3D Anomaly Halo Rings
        const anomHits = anomalyMeshes.length > 0 ? raycaster.intersectObjects(anomalyMeshes, false) : [];
        if (anomHits.length > 0) {
          const mesh = anomHits[0].object as THREE.Mesh;
          if (hoveredHaloMesh && hoveredHaloMesh !== mesh) {
            hoveredHaloMesh.scale.setScalar(1.0);
          }
          mesh.scale.setScalar(1.16);
          hoveredHaloMesh = mesh;

          const anom = mesh.userData.anomaly as NonNullable<Borehole3DViewerProps["anomalies"]>[number];
          const rIdx = mesh.userData.ringIdx as number;
          const ring = ringSamples[rIdx];
          hoverRing.visible = true;
          hoverRing.position.set(ring.centerX, mesh.userData.ringY as number, ring.centerZ);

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
          renderer.domElement.style.cursor = "pointer";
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

          renderer.domElement.style.cursor = "crosshair";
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
          hoverRing.visible = false;
          renderer.domElement.style.cursor = "grab";
          setHoverInfo(null);
        }
      });
    };

    const handlePointerLeave = () => {
      isDragging = false;
      hoverRing.visible = false;
      resetHoveredHalo();
      setHoverInfo(null);
    };

    const handlePointerUp = (e: PointerEvent) => {
      isDragging = false;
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
        const pct = Math.max(0, Math.min(100, ((anom.depthStart - winMinDepth) / winSpan) * 100));
        setSlicePercent(pct);
        onDepthSelectRef.current?.(anom.depthStart);
        onAnomalyClickRef.current?.(anom);
        return;
      }

      const hits = raycaster.intersectObjects([boreholeMesh, ...ribbonMeshes], false);
      if (hits.length > 0) {
        const hitY = hits[0].point.y;
        const pct = Math.max(0, Math.min(100, ((CYLINDER_HEIGHT / 2 - hitY) / CYLINDER_HEIGHT) * 100));
        setSlicePercent(pct);
        const resolvedDepth = winMinDepth + (pct / 100) * winSpan;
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

    renderer.domElement.addEventListener("pointerdown", handlePointerDown);
    renderer.domElement.addEventListener("pointermove", handlePointerMove);
    renderer.domElement.addEventListener("pointerleave", handlePointerLeave);
    renderer.domElement.addEventListener("pointerup", handlePointerUp);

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
    const animate = () => {
      animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      if (hoverRafId) cancelAnimationFrame(hoverRafId);
      renderer.domElement.removeEventListener("pointerdown", handlePointerDown);
      renderer.domElement.removeEventListener("pointermove", handlePointerMove);
      renderer.domElement.removeEventListener("pointerleave", handlePointerLeave);
      renderer.domElement.removeEventListener("pointerup", handlePointerUp);
      resizeObserver.disconnect();
      controls.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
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
    if (preset === "ISO") {
      cameraRef.current.position.set(12, 4, 18);
    } else if (preset === "SIDE") {
      cameraRef.current.position.set(0, 0, 22);
    } else {
      cameraRef.current.position.set(0, 22, 2);
    }
    controlsRef.current.target.set(0, 0, 0);
    controlsRef.current.update();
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
              Hover borehole or anomaly rings to inspect rock, water &amp; pay • Click to lock depth • {ringSamples.length} rings
            </p>
          </div>
        </div>

        {/* Camera Presets */}
        <div className="flex items-center gap-1.5 font-mono text-[11px]">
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
            compact ? "min-h-[420px]" : "lg:col-span-8 min-h-[560px] lg:min-h-[650px]"
          } relative bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950`}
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
              className={`w-full h-full ${
                compact ? "min-h-[420px]" : "min-h-[560px] lg:min-h-[650px]"
              } cursor-grab active:cursor-grabbing`}
            />
          )}

          {/* Top-Left Depth Extent & Ribbon Legend Badge */}
          <div className="absolute top-3 left-3 pointer-events-none bg-slate-950/85 backdrop-blur-md border border-slate-800 rounded-xl px-3 py-2 font-mono text-[10px] space-y-1 text-slate-300">
            <div className="flex items-center gap-1.5 text-cyan-400 font-bold">
              <Compass className="w-3.5 h-3.5" />
              <span>
                WINDOW: {winMinDepth.toFixed(0)} – {winMaxDepth.toFixed(0)} {depthUnit}
              </span>
            </div>
            {showLogRibbons && (grCurveKey || rtCurveKey) && (
              <div className="text-slate-400 flex items-center gap-2">
                {grCurveKey && <span className="text-yellow-300">← West Fin: {grCurveKey}</span>}
                {rtCurveKey && <span className="text-rose-400">East Fin: {rtCurveKey} →</span>}
              </div>
            )}
          </div>

          {/* Bottom-Left Colorbar Overlay */}
          <div className="absolute bottom-3 left-3 right-3 sm:right-auto sm:w-72 pointer-events-none bg-slate-950/85 backdrop-blur-md border border-slate-800 rounded-xl p-3 font-mono text-[10px] space-y-1.5">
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

          {/* Live 3D Hover Tooltip: Lithology (Sand / Shale / Rock), Fluid (Water / Pay) & Anomaly Diagnostics */}
          {hoverInfo && (
            <div
              className="absolute z-30 pointer-events-none w-72 bg-slate-950/95 backdrop-blur-xl border border-cyan-500/40 rounded-2xl shadow-2xl p-3.5 font-mono text-[11px] space-y-2.5"
              style={{
                left: `${Math.min(
                  Math.max(12, hoverInfo.x + 18),
                  Math.max(12, (hoverInfo.containerW || 640) - 304)
                )}px`,
                top: `${Math.min(
                  Math.max(12, hoverInfo.y - 20),
                  Math.max(12, (hoverInfo.containerH || 580) - 240)
                )}px`,
              }}
            >
              {/* Header Depth */}
              <div className="flex items-center justify-between border-b border-slate-800 pb-1.5">
                <div className="flex items-center gap-1.5 text-cyan-400 font-black text-xs">
                  <Crosshair className="w-3.5 h-3.5" />
                  <span>{hoverInfo.ring.depth.toFixed(1)} {depthUnit}</span>
                </div>
                {hoverInfo.hoveredAnomaly ? (
                  <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[9px] font-black uppercase">
                    {onAnomalyClick ? "Click to Highlight" : "ANOMALY RING"}
                  </span>
                ) : (
                  <span className="text-[9px] text-slate-400">Click to Lock Depth</span>
                )}
              </div>

              {/* Highlighted Anomaly Diagnostic Banner (when hovering an anomaly ring or anomalous interval) */}
              {(hoverInfo.hoveredAnomaly || hoverInfo.overlappingAnomalies.length > 0) && (() => {
                const anom = hoverInfo.hoveredAnomaly || hoverInfo.overlappingAnomalies[0];
                const isCrit = anom.severity === "CRITICAL";
                return (
                  <div
                    className={`p-2 rounded-xl border space-y-1 ${isCrit
                      ? "bg-rose-500/15 border-rose-500/40 text-rose-200"
                      : "bg-amber-500/15 border-amber-500/40 text-amber-200"
                      }`}
                  >
                    <div className="flex items-center justify-between gap-1 text-[10px] font-black uppercase">
                      <span className="flex items-center gap-1 truncate">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>{anom.anomalyType.replace(/_/g, " ")}</span>
                      </span>
                      <span className="shrink-0 opacity-80">{anom.curveMnemonic}</span>
                    </div>
                    <p className="text-[10px] font-sans leading-snug text-slate-200">
                      {anom.description}
                    </p>
                  </div>
                );
              })()}

              {/* Petrophysical Facies & Fluid Interpretation */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400 text-[10px]">Rock / Facies:</span>
                  <span className="flex items-center gap-1.5 font-bold text-right truncate" style={{ color: hoverInfo.classification.lithologyColor }}>
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: hoverInfo.classification.lithologyColor }} />
                    <span className="truncate">{hoverInfo.classification.lithology}</span>
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400 text-[10px]">Fluid Content:</span>
                  <span className="flex items-center gap-1.5 font-bold text-right truncate" style={{ color: hoverInfo.classification.fluidColor }}>
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: hoverInfo.classification.fluidColor }} />
                    <span className="truncate">{hoverInfo.classification.fluid}</span>
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400 text-[10px]">Borehole:</span>
                  <span className="font-bold text-right truncate" style={{ color: hoverInfo.classification.boreholeColor }}>
                    {hoverInfo.classification.boreholeState}
                  </span>
                </div>
              </div>

              {/* Multi-Curve Readings Grid */}
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 pt-1.5 border-t border-slate-800 text-[10px]">
                {hoverInfo.ring.grVal !== null && (
                  <div className="flex justify-between">
                    <span className="text-slate-400">GR:</span>
                    <span className="text-yellow-300 font-bold">{hoverInfo.ring.grVal.toFixed(1)} gAPI</span>
                  </div>
                )}
                {hoverInfo.ring.rtVal !== null && (
                  <div className="flex justify-between">
                    <span className="text-slate-400">RT:</span>
                    <span className="text-rose-300 font-bold">{hoverInfo.ring.rtVal.toFixed(2)} Ω·m</span>
                  </div>
                )}
                {hoverInfo.ring.rhobVal !== null && (
                  <div className="flex justify-between">
                    <span className="text-slate-400">RHOB:</span>
                    <span className="text-amber-300 font-bold">{hoverInfo.ring.rhobVal.toFixed(2)} g/cc</span>
                  </div>
                )}
                {hoverInfo.ring.nphiVal !== null && (
                  <div className="flex justify-between">
                    <span className="text-slate-400">NPHI:</span>
                    <span className="text-sky-300 font-bold">{hoverInfo.ring.nphiVal.toFixed(2)}</span>
                  </div>
                )}
                {hoverInfo.ring.caliVal !== null && (
                  <div className="flex justify-between">
                    <span className="text-slate-400">CALI:</span>
                    <span className="text-purple-300 font-bold">{hoverInfo.ring.caliVal.toFixed(2)} in</span>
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
