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
} from "lucide-react";
import { STANDARD_CURVES, standardiseMnemonic } from "@/lib/las/standardiser";
import { isValidSample } from "./petrophysical-fills";
import {
  COLOR_PALETTES,
  ColorPaletteId,
  buildBoreholeRingSamples,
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
    depthStart: number;
    depthEnd: number;
    curveMnemonic: string;
    anomalyType: string;
    severity: string;
    description: string;
  }[];
  selectedDepth?: number | null;
  onDepthSelect?: (depth: number) => void;
}

const CYLINDER_HEIGHT = 18;
const RADIAL_SEGMENTS = 48;
const BASE_RADIUS = 1.25;
const NOMINAL_BIT_SIZE = 8.5;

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

export function Borehole3DViewer({
  wellName,
  depthUnit,
  startDepth,
  stopDepth,
  curvesData,
  anomalies = [],
  selectedDepth,
  onDepthSelect,
}: Borehole3DViewerProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const slicerGroupRef = useRef<THREE.Group | null>(null);
  const autoRotateRef = useRef<boolean>(true);

  const depthArr = useMemo(() => curvesData.depth || [], [curvesData.depth]);
  const curveKeys = useMemo(
    () =>
      Object.keys(curvesData.curves || {}).filter(
        (k) => !["DEPTH", "DEPT", "MD", "INDEX"].includes(k.trim().toUpperCase())
      ),
    [curvesData.curves]
  );

  // Detect default color curve (prefer GR -> RT -> RHOB -> first available)
  const defaultCurveKey = useMemo(() => {
    const findByStd = (std: string) =>
      curveKeys.find((k) => standardiseMnemonic(k).standardMnemonic === std);
    return findByStd("GR") || findByStd("RT") || findByStd("RHOB") || curveKeys[0] || "";
  }, [curveKeys]);

  // Detect Caliper curve for 3D washout geometry
  const caliCurveKey = useMemo(() => {
    return (
      curveKeys.find((k) => {
        const std = standardiseMnemonic(k);
        return std.standardMnemonic === "CALI" || std.category === "CALIPER";
      }) || null
    );
  }, [curveKeys]);

  const [activeCurveKey, setActiveCurveKey] = useState<string>(defaultCurveKey);
  const resolvedCurveKey = curveKeys.includes(activeCurveKey) ? activeCurveKey : defaultCurveKey;

  const activeStd = useMemo(() => standardiseMnemonic(resolvedCurveKey || "GR"), [resolvedCurveKey]);
  const activeUnit = STANDARD_CURVES[activeStd.standardMnemonic]?.standardUnit || "";

  const [paletteOverride, setPaletteOverride] = useState<ColorPaletteId | null>(null);
  const activePalette: ColorPaletteId =
    paletteOverride || getDefaultPaletteForCurve(activeStd.standardMnemonic, activeStd.category);

  const [useCaliperMesh, setUseCaliperMesh] = useState<boolean>(Boolean(caliCurveKey));
  const [showBitReference, setShowBitReference] = useState<boolean>(true);
  const [showAnomalies, setShowAnomalies] = useState<boolean>(true);
  const [autoRotate, setAutoRotate] = useState<boolean>(true);
  const [radiusScale, setRadiusScale] = useState<number>(1.0);
  const [slicePercent, setSlicePercent] = useState<number>(35);
  const [webglError, setWebglError] = useState<string | null>(null);

  useEffect(() => {
    autoRotateRef.current = autoRotate;
    if (controlsRef.current) {
      controlsRef.current.autoRotate = autoRotate;
    }
  }, [autoRotate]);

  const minDepth = depthArr[0] ?? startDepth ?? 0;
  const maxDepth = depthArr[depthArr.length - 1] ?? stopDepth ?? 1000;
  const depthSpan = Math.max(1e-6, maxDepth - minDepth);

  // Sync external selectedDepth into slicer if provided
  useEffect(() => {
    if (selectedDepth !== null && selectedDepth !== undefined && depthSpan > 0) {
      const pct = Math.max(0, Math.min(100, ((selectedDepth - minDepth) / depthSpan) * 100));
      setSlicePercent(pct);
    }
  }, [selectedDepth, minDepth, depthSpan]);

  const activeSeries = useMemo(
    () => (resolvedCurveKey ? curvesData.curves[resolvedCurveKey] || [] : []),
    [curvesData.curves, resolvedCurveKey]
  );

  const caliSeries = useMemo(
    () => (caliCurveKey ? curvesData.curves[caliCurveKey] : undefined),
    [curvesData.curves, caliCurveKey]
  );

  const { minVal, maxVal, isLogScale } = useMemo(
    () => getCurveRange(activeStd.standardMnemonic, activeStd.category, activeSeries),
    [activeStd, activeSeries]
  );

  // Build downsampled 3D ring samples
  const ringSamples = useMemo(
    () =>
      buildBoreholeRingSamples(
        depthArr,
        activeSeries,
        caliSeries,
        minVal,
        maxVal,
        isLogScale,
        BASE_RADIUS * radiusScale,
        NOMINAL_BIT_SIZE,
        useCaliperMesh && Boolean(caliCurveKey),
        320
      ),
    [depthArr, activeSeries, caliSeries, minVal, maxVal, isLogScale, radiusScale, useCaliperMesh, caliCurveKey]
  );

  // Compute live telemetry at current depth slicer position
  const sliceTelemetry = useMemo(() => {
    if (ringSamples.length === 0) return null;
    const idx = Math.min(
      ringSamples.length - 1,
      Math.max(0, Math.round((slicePercent / 100) * (ringSamples.length - 1)))
    );
    const ring = ringSamples[idx];
    const anomsAtDepth = anomalies.filter(
      (a) => ring.depth >= a.depthStart - 2 && ring.depth <= (a.depthEnd ?? a.depthStart) + 2
    );
    const washoutIn =
      ring.caliVal !== null ? ring.caliVal - NOMINAL_BIT_SIZE : null;

    return {
      ...ring,
      anomalies: anomsAtDepth,
      washoutIn,
    };
  }, [ringSamples, slicePercent, anomalies]);

  // Update slicer 3D ring Y position smoothly without rebuilding the borehole mesh
  useEffect(() => {
    if (slicerGroupRef.current) {
      const y = CYLINDER_HEIGHT / 2 - (slicePercent / 100) * CYLINDER_HEIGHT;
      slicerGroupRef.current.position.y = y;
    }
  }, [slicePercent]);

  // Build & maintain Three.js WebGL scene
  useEffect(() => {
    const container = mountRef.current;
    if (!container || ringSamples.length < 2) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setWebglError("WebGL 3D context is unavailable in this browser environment.");
      return;
    }

    setWebglError(null);
    const width = container.clientWidth || 640;
    const height = container.clientHeight || 580;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;

    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 200);
    camera.position.set(11, 4, 17);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 4;
    controls.maxDistance = 42;
    controls.autoRotate = autoRotateRef.current;
    controls.autoRotateSpeed = 1.1;
    controlsRef.current = controls;

    // 3-Point Petrophysical Studio Lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.65));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
    keyLight.position.set(10, 14, 12);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.6);
    rimLight.position.set(-10, -6, -12);
    scene.add(rimLight);

    scene.add(new THREE.HemisphereLight(0xe0f2fe, 0x0f172a, 0.45));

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
        positions[idx * 3] = Math.cos(theta) * rad;
        positions[idx * 3 + 1] = y;
        positions[idx * 3 + 2] = Math.sin(theta) * rad;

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

    const disposables: { dispose: () => void }[] = [boreholeGeo, boreholeMat];

    // --- 2. Reference Bit Size Wireframe Cylinder (when Caliper Mesh is active) ---
    if (useCaliperMesh && caliCurveKey && showBitReference) {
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
      const refMesh = new THREE.Mesh(refGeo, refMat);
      scene.add(refMesh);
      disposables.push(refGeo, refMat);
    }

    // --- 3. Subsurface Spatial Reference Grid & Depth Axis ---
    const grid = new THREE.GridHelper(14, 14, 0x1e293b, 0x0f172a);
    grid.position.y = -CYLINDER_HEIGHT / 2 - 0.25;
    scene.add(grid);

    const axisPts = [
      new THREE.Vector3(-4.2, CYLINDER_HEIGHT / 2, 0),
      new THREE.Vector3(-4.2, -CYLINDER_HEIGHT / 2, 0),
    ];
    const axisGeo = new THREE.BufferGeometry().setFromPoints(axisPts);
    const axisMat = new THREE.LineBasicMaterial({ color: 0x334155 });
    scene.add(new THREE.Line(axisGeo, axisMat));
    disposables.push(axisGeo, axisMat);

    // --- 4. 3D Anomaly Hazard Halo Rings ---
    if (showAnomalies && anomalies.length > 0) {
      const uniqueAnoms = anomalies.slice(0, 40);
      const haloGeo = new THREE.TorusGeometry(BASE_RADIUS * radiusScale * 1.45, 0.045, 10, 40);
      const critMat = new THREE.MeshBasicMaterial({
        color: 0xf43f5e,
        transparent: true,
        opacity: 0.85,
      });
      const warnMat = new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.75,
      });
      disposables.push(haloGeo, critMat, warnMat);

      for (const a of uniqueAnoms) {
        const norm = (a.depthStart - minDepth) / depthSpan;
        if (norm < 0 || norm > 1) continue;
        const ringY = CYLINDER_HEIGHT / 2 - norm * CYLINDER_HEIGHT;
        const halo = new THREE.Mesh(
          haloGeo,
          a.severity === "CRITICAL" ? critMat : warnMat
        );
        halo.rotation.x = Math.PI / 2;
        halo.position.y = ringY;
        scene.add(halo);
      }
    }

    // --- 5. Interactive Depth Horizon Slicer Ring ---
    const slicerGroup = new THREE.Group();
    const slicerRingGeo = new THREE.TorusGeometry(BASE_RADIUS * radiusScale * 1.85, 0.055, 12, 48);
    const slicerRingMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
    const slicerRing = new THREE.Mesh(slicerRingGeo, slicerRingMat);
    slicerRing.rotation.x = Math.PI / 2;
    slicerGroup.add(slicerRing);

    const discGeo = new THREE.RingGeometry(
      BASE_RADIUS * radiusScale * 0.2,
      BASE_RADIUS * radiusScale * 1.85,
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

    slicerGroup.position.y = CYLINDER_HEIGHT / 2 - (slicePercent / 100) * CYLINDER_HEIGHT;
    scene.add(slicerGroup);
    slicerGroupRef.current = slicerGroup;
    disposables.push(slicerRingGeo, slicerRingMat, discGeo, discMat);

    // ResizeObserver for responsive container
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

    // Render animation loop
    let animId = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      resizeObserver.disconnect();
      controls.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ringSamples, activePalette, useCaliperMesh, caliCurveKey, showBitReference, showAnomalies, radiusScale, anomalies, minDepth, depthSpan]);

  const setCameraPreset = (preset: "ISO" | "SIDE" | "TOP") => {
    if (!cameraRef.current || !controlsRef.current) return;
    if (preset === "ISO") {
      cameraRef.current.position.set(11, 4, 17);
    } else if (preset === "SIDE") {
      cameraRef.current.position.set(0, 0, 21);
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
              3D Borehole Cylinder &amp; Caliper Mesh — {wellName}
            </h4>
            <p className="text-[11px] font-mono text-wellqc-muted">
              Drag to orbit 360° • Scroll to zoom • Right-drag to pan • {ringSamples.length} depth rings
            </p>
          </div>
        </div>

        {/* Camera Presets */}
        <div className="flex items-center gap-1.5 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => setAutoRotate((r) => !r)}
            className={`px-2.5 py-1 rounded-lg border flex items-center gap-1 font-bold transition-colors ${
              autoRotate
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
            }}
            className="p-1.5 rounded-lg bg-wellqc-card border border-wellqc-border text-slate-400 hover:text-cyan-400 transition-colors"
            title="Reset 3D camera"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Split: 3D WebGL Viewport + Petrophysical Control Sidebar */}
      <div className="grid grid-cols-1 lg:grid-cols-12">
        {/* 3D Canvas Container */}
        <div className="lg:col-span-8 relative bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950 min-h-[540px] lg:min-h-[620px]">
          {webglError ? (
            <div className="absolute inset-0 flex items-center justify-center p-8 text-center">
              <div className="max-w-md space-y-2 font-mono text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 p-5 rounded-xl">
                <AlertTriangle className="w-6 h-6 mx-auto text-amber-400" />
                <p className="font-bold">3D WebGL Renderer Unavailable</p>
                <p className="text-slate-300">{webglError}</p>
              </div>
            </div>
          ) : (
            <div ref={mountRef} className="w-full h-full min-h-[540px] lg:min-h-[620px] cursor-grab active:cursor-grabbing" />
          )}

          {/* Top-Left Depth Extent Badge */}
          <div className="absolute top-3 left-3 pointer-events-none bg-slate-950/80 backdrop-blur-md border border-slate-800 rounded-xl px-3 py-2 font-mono text-[10px] space-y-1 text-slate-300">
            <div className="flex items-center gap-1.5 text-cyan-400 font-bold">
              <Compass className="w-3.5 h-3.5" />
              <span>TOP: {minDepth.toFixed(1)} {depthUnit}</span>
            </div>
            <div className="text-slate-400">
              TD: {maxDepth.toFixed(1)} {depthUnit}
            </div>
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
        </div>

        {/* Right Controls & Live Horizon Telemetry Sidebar */}
        <div className="lg:col-span-4 border-t lg:border-t-0 lg:border-l border-wellqc-border bg-wellqc-panel/70 p-4 sm:p-5 space-y-5 font-mono text-xs">
          {/* 1. Color Attribute Curve Selector */}
          <div className="space-y-2">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
              <span>Color Attribute Curve</span>
            </label>
            <select
              value={resolvedCurveKey}
              onChange={(e) => {
                setActiveCurveKey(e.target.value);
                setPaletteOverride(null); // auto-match recommended petrophysical palette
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
          <div className="space-y-2">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-emerald-400" />
              <span>Color Palette</span>
            </label>
            <div className="grid grid-cols-1 gap-1.5">
              {(Object.keys(COLOR_PALETTES) as ColorPaletteId[]).map((pid) => {
                const p = COLOR_PALETTES[pid];
                const isSelected = activePalette === pid;
                return (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => setPaletteOverride(pid)}
                    className={`p-2 rounded-xl border text-left transition-all ${
                      isSelected
                        ? "bg-cyan-500/10 border-cyan-500/50 text-white"
                        : "bg-wellqc-dark/60 border-wellqc-border text-slate-400 hover:text-white"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-bold text-[11px]">{p.label}</span>
                    </div>
                    <div
                      className="h-1.5 w-full rounded-full"
                      style={{ background: p.cssGradient }}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Caliper 3D Mesh & Overlays */}
          <div className="space-y-2.5 pt-2 border-t border-wellqc-border/70">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5 text-amber-400" />
              <span>3D Geometry &amp; Overlays</span>
            </div>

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
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-slate-300">Bit Size Gauge Wireframe (8.5&Prime;)</span>
                <input
                  type="checkbox"
                  checked={showBitReference}
                  onChange={(e) => setShowBitReference(e.target.checked)}
                  className="accent-cyan-400 w-4 h-4"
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

            <div className="space-y-1 pt-1">
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>Borehole Radius Scale</span>
                <span className="text-cyan-300 font-bold">{radiusScale.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0.6}
                max={1.8}
                step={0.05}
                value={radiusScale}
                onChange={(e) => setRadiusScale(parseFloat(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </div>
          </div>

          {/* 4. Interactive Depth Horizon Slicer & Live Telemetry */}
          <div className="space-y-2.5 pt-3 border-t border-wellqc-border/70">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
                <Crosshair className="w-3.5 h-3.5" />
                <span>Depth Horizon Slicer</span>
              </span>
              {sliceTelemetry && (
                <span className="text-white font-black">
                  {sliceTelemetry.depth.toFixed(1)} {depthUnit}
                </span>
              )}
            </div>

            <input
              type="range"
              min={0}
              max={100}
              step={0.25}
              value={slicePercent}
              onChange={(e) => {
                const pct = parseFloat(e.target.value);
                setSlicePercent(pct);
                if (onDepthSelect) {
                  onDepthSelect(minDepth + (pct / 100) * depthSpan);
                }
              }}
              className="w-full accent-cyan-400"
            />

            {sliceTelemetry && (
              <div className="p-3 rounded-xl bg-wellqc-dark border border-wellqc-border space-y-1.5 text-[11px]">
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
                    <span className="text-slate-400">Caliper ({caliCurveKey}):</span>
                    <span
                      className={`font-bold ${
                        (sliceTelemetry.washoutIn ?? 0) > 1.0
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
