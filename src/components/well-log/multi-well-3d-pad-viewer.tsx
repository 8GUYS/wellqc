"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  Box,
  Camera,
  Layers,
  RefreshCw,
  RotateCcw,
  X,
  Compass,
  AlertTriangle,
} from "lucide-react";
import { WellDetailResponse, WellListItem } from "@/lib/api-types";
import { safeReadJson } from "@/lib/http-client";
import { standardiseMnemonic } from "@/lib/las/standardiser";
import {
  ColorPaletteId,
  buildBoreholeRingSamples,
  computeMinimumCurvaturePath,
  detectAutoFormationTops,
  normalizeCurveSample,
  projectLatLonToPadScene,
  sampleColorMap,
} from "./borehole-3d-utils";

interface ExtendedWellDetailResponse extends WellDetailResponse {
  startDepth?: number;
  stopDepth?: number;
  depthUnit?: string;
  formationMarkers?: Array<{ name: string; topDepth: number; color?: string }>;
}

interface LoadedPadWell {
  id: string;
  name: string;
  operatorName: string;
  latitude: number;
  longitude: number;
  depthUnit: string;
  startDepth: number;
  stopDepth: number;
  depthArr: number[];
  curves: Record<string, number[]>;
  markers: Array<{ name: string; depth: number; color: string }>;
}

interface MultiWell3DPadViewerProps {
  selectedWells: WellListItem[];
  onClose: () => void;
}

const RIBBON_PALETTE = [
  "#facc15",
  "#38bdf8",
  "#34d399",
  "#f472b6",
  "#a78bfa",
  "#fb923c",
];

function findCurveKey(curves: Record<string, number[]>, targets: string[], category?: string): string | null {
  const keys = Object.keys(curves || {});
  for (const k of keys) {
    const std = standardiseMnemonic(k);
    if (targets.includes(std.standardMnemonic.toUpperCase())) return k;
    if (targets.includes(k.trim().toUpperCase())) return k;
  }
  if (category) {
    for (const k of keys) {
      const std = standardiseMnemonic(k);
      if (std.category.toUpperCase() === category.toUpperCase()) return k;
    }
  }
  return null;
}

function createTextSprite(text: string, color = "#e2e8f0", bgColor = "rgba(2,6,23,0.85)"): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 112;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = bgColor;
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(8, 12, 496, 88, 18);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.font = "bold 36px monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text.slice(0, 22), 256, 56);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(3.2, 0.7, 1);
  return sprite;
}

export function MultiWell3DPadViewer({
  selectedWells,
  onClose,
}: MultiWell3DPadViewerProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);

  const [loadedWells, setLoadedWells] = useState<LoadedPadWell[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [channel, setChannel] = useState<"GR" | "RT" | "RHOB">("GR");
  const [palette, setPalette] = useState<ColorPaletteId>("LITHOLOGY");
  const [showRibbons, setShowRibbons] = useState(true);
  const [showPadGrid, setShowPadGrid] = useState(true);
  const [showLabels, setShowLabels] = useState(true);

  const wellsToLoad = useMemo(() => selectedWells.slice(0, 5), [selectedWells]);

  // Fetch full curve + formation marker details for the 2–5 selected wells
  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const results = await Promise.all(
          wellsToLoad.map(async (w): Promise<LoadedPadWell | null> => {
            const res = await fetch(`/api/wells/${encodeURIComponent(w.id)}`, { cache: "no-store" });
            const parsed = await safeReadJson<ExtendedWellDetailResponse>(res);
            if (!parsed.ok || !parsed.data) return null;
            const d = parsed.data;
            const depthArr = d.curvesData?.depth || [];
            const curves = d.curvesData?.curves || {};
            if (depthArr.length < 2) return null;

            const startD = d.startDepth ?? depthArr[0] ?? 0;
            const stopD = d.stopDepth ?? depthArr[depthArr.length - 1] ?? startD + 1000;
            const rawMarkers = Array.isArray(d.formationMarkers) ? d.formationMarkers : [];

            let markers = rawMarkers.map((m, i) => ({
              name: m.name,
              depth: m.topDepth,
              color: m.color || RIBBON_PALETTE[i % RIBBON_PALETTE.length],
            }));

            // If no manual markers exist on this well, auto-detect major horizons so correlation ribbons work out of the box
            if (markers.length === 0) {
              const grKey = findCurveKey(curves, ["GR"], "GAMMA");
              if (grKey) {
                const traj = computeMinimumCurvaturePath(depthArr);
                const rings = buildBoreholeRingSamples({
                  depthArr,
                  attrSeries: curves[grKey],
                  grSeries: curves[grKey],
                  trajectory: traj,
                  minVal: 0,
                  maxVal: 150,
                  isLogScale: false,
                  baseRadius: 1.0,
                  nominalBitSize: 8.5,
                  useCaliperMesh: false,
                  maxRings: 140,
                });
                const autoTops = detectAutoFormationTops(rings, 4);
                markers = autoTops.map((t, i) => ({
                  name: t.name,
                  depth: t.topDepth,
                  color: t.color || RIBBON_PALETTE[i % RIBBON_PALETTE.length],
                }));
              }
            }

            return {
              id: w.id,
              name: d.well?.name || w.name,
              operatorName: d.well?.operatorName || w.operatorName || "",
              latitude: d.well?.latitude ?? w.latitude ?? 0,
              longitude: d.well?.longitude ?? w.longitude ?? 0,
              depthUnit: d.depthUnit || w.depthUnit || "FT",
              startDepth: startD,
              stopDepth: stopD,
              depthArr,
              curves,
              markers,
            };
          })
        );

        const valid = results.filter((x): x is LoadedPadWell => x !== null);
        if (active) {
          if (valid.length === 0) {
            setLoadError("None of the selected wells contain curve depth samples to render in 3D.");
          } else {
            setLoadedWells(valid);
          }
        }
      } catch (err) {
        if (active) {
          setLoadError(err instanceof Error ? err.message : "Failed to load multi-well 3D pad data.");
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [wellsToLoad]);

  // Compute shared global depth extent & projected pad coordinates
  const padLayout = useMemo(() => {
    if (loadedWells.length === 0) return null;
    const coords = projectLatLonToPadScene(
      loadedWells.map((w) => ({ id: w.id, latitude: w.latitude, longitude: w.longitude })),
      14
    );
    const coordMap = new Map(coords.map((c) => [c.id, c]));
    const minDepth = Math.min(...loadedWells.map((w) => w.startDepth));
    const maxDepth = Math.max(...loadedWells.map((w) => w.stopDepth));
    const sharedFormationNames = Array.from(
      new Set(loadedWells.flatMap((w) => w.markers.map((m) => m.name)))
    ).filter(
      (name) => loadedWells.filter((w) => w.markers.some((m) => m.name === name)).length >= 2
    );

    return { coords, coordMap, minDepth, maxDepth, sharedFormationNames };
  }, [loadedWells]);

  // Render Three.js Multi-Well 3D Offset Correlation Scene
  useEffect(() => {
    const container = mountRef.current;
    if (!container || !padLayout || loadedWells.length === 0) return;

    const width = container.clientWidth || 900;
    const height = container.clientHeight || 540;
    const SCENE_HEIGHT = 14;
    const depthSpan = Math.max(1e-6, padLayout.maxDepth - padLayout.minDepth);

    const depthToY = (d: number) =>
      SCENE_HEIGHT / 2 - ((d - padLayout.minDepth) / depthSpan) * SCENE_HEIGHT;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 200);
    camera.position.set(16, 10, 18);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.innerHTML = "";
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0, 0);
    controls.update();
    controlsRef.current = controls;

    // Studio lighting
    scene.add(new THREE.AmbientLight(0xdbeafe, 0.75));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.0);
    dirLight.position.set(14, 18, 12);
    scene.add(dirLight);
    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.45);
    rimLight.position.set(-14, -6, -12);
    scene.add(rimLight);

    const disposables: Array<{ dispose: () => void }> = [];

    // Surface Pad Grid & Subsurface Reference Box
    if (showPadGrid) {
      const grid = new THREE.GridHelper(22, 22, 0x22d3ee, 0x1e293b);
      grid.position.y = SCENE_HEIGHT / 2 + 0.15;
      scene.add(grid);
      const bottomGrid = new THREE.GridHelper(22, 11, 0x334155, 0x0f172a);
      bottomGrid.position.y = -SCENE_HEIGHT / 2 - 0.15;
      scene.add(bottomGrid);
    }

    // Track 3D coordinates of every well's formation tops so we can link matching tops with ribbons
    const formationNodes = new Map<
      string,
      Array<{ wellIdx: number; pos: THREE.Vector3; color: string }>
    >();

    // Sort wells along pad X so correlation ribbons connect neighbors cleanly without crossing
    const orderedWells = [...loadedWells].sort((a, b) => {
      const ca = padLayout.coordMap.get(a.id);
      const cb = padLayout.coordMap.get(b.id);
      return (ca?.x ?? 0) - (cb?.x ?? 0);
    });

    orderedWells.forEach((well, wIdx) => {
      const padCoord = padLayout.coordMap.get(well.id) || { x: 0, z: 0 };
      const inclKey = findCurveKey(well.curves, ["INCL", "DEV", "DEVI", "INC"]);
      const azimKey = findCurveKey(well.curves, ["AZIM", "AZI", "HAZI"]);
      const traj = computeMinimumCurvaturePath(
        well.depthArr,
        inclKey ? well.curves[inclKey] : undefined,
        azimKey ? well.curves[azimKey] : undefined
      );

      // Select color curve
      const curveKey =
        channel === "GR"
          ? findCurveKey(well.curves, ["GR"], "GAMMA")
          : channel === "RT"
            ? findCurveKey(well.curves, ["RT", "ILD", "LLD"], "RESISTIVITY")
            : findCurveKey(well.curves, ["RHOB", "RHOZ", "DEN"], "DENSITY");
      const series = curveKey ? well.curves[curveKey] : undefined;
      const isLog = channel === "RT";
      const minV = channel === "GR" ? 0 : channel === "RT" ? 0.2 : 1.95;
      const maxV = channel === "GR" ? 150 : channel === "RT" ? 200 : 2.95;

      // Sample ~90 points along the well trajectory for smooth 3D tube
      const numPts = 90;
      const pts: THREE.Vector3[] = [];
      const ptColors: [number, number, number][] = [];
      const trajHorizScale = 0.0025;

      for (let i = 0; i < numPts; i++) {
        const idx = Math.min(
          well.depthArr.length - 1,
          Math.round((i / (numPts - 1)) * (well.depthArr.length - 1))
        );
        const d = well.depthArr[idx];
        const tp = traj[idx] || { easting: 0, northing: 0, tvd: d };
        const x = padCoord.x + tp.easting * trajHorizScale;
        const y = depthToY(d);
        const z = padCoord.z - tp.northing * trajHorizScale;
        pts.push(new THREE.Vector3(x, y, z));

        const raw = series ? series[idx] : Number.NaN;
        const norm = normalizeCurveSample(raw, minV, maxV, isLog);
        ptColors.push(norm >= 0 ? sampleColorMap(norm, palette) : [0.38, 0.45, 0.55]);
      }

      const curve3d = new THREE.CatmullRomCurve3(pts);
      const tubularSegments = numPts - 1;
      const radialSegments = 12;
      const tubeGeo = new THREE.TubeGeometry(curve3d, tubularSegments, 0.34, radialSegments, false);
      const posAttr = tubeGeo.attributes.position;
      const colors = new Float32Array(posAttr.count * 3);
      for (let v = 0; v < posAttr.count; v++) {
        const segIdx = Math.min(
          ptColors.length - 1,
          Math.floor(v / (radialSegments + 1))
        );
        const rgb = ptColors[segIdx];
        colors[v * 3] = rgb[0];
        colors[v * 3 + 1] = rgb[1];
        colors[v * 3 + 2] = rgb[2];
      }
      tubeGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      const tubeMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.42,
        metalness: 0.15,
      });
      const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
      scene.add(tubeMesh);
      disposables.push(tubeGeo, tubeMat);

      // Wellhead collar at surface pad
      const collarGeo = new THREE.CylinderGeometry(0.55, 0.65, 0.25, 24);
      const collarMat = new THREE.MeshStandardMaterial({
        color: 0x22d3ee,
        roughness: 0.3,
        metalness: 0.6,
      });
      const collar = new THREE.Mesh(collarGeo, collarMat);
      collar.position.set(padCoord.x, SCENE_HEIGHT / 2 + 0.15, padCoord.z);
      scene.add(collar);
      disposables.push(collarGeo, collarMat);

      // Surface well label sprite
      if (showLabels) {
        const sprite = createTextSprite(well.name, "#38bdf8");
        sprite.position.set(padCoord.x, SCENE_HEIGHT / 2 + 1.15, padCoord.z);
        scene.add(sprite);
        disposables.push(sprite.material, sprite.material.map!);
      }

      // Formation Top Discs + record nodes for correlation ribbons
      well.markers.forEach((m, mIdx) => {
        const y = depthToY(m.depth);
        // Interpolate XZ along well trajectory at marker depth
        let closestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < well.depthArr.length; i += Math.max(1, Math.floor(well.depthArr.length / 200))) {
          const diff = Math.abs(well.depthArr[i] - m.depth);
          if (diff < bestDist) {
            bestDist = diff;
            closestIdx = i;
          }
        }
        const tp = traj[closestIdx] || { easting: 0, northing: 0 };
        const pos = new THREE.Vector3(
          padCoord.x + tp.easting * trajHorizScale,
          y,
          padCoord.z - tp.northing * trajHorizScale
        );

        const colorHex = m.color || RIBBON_PALETTE[mIdx % RIBBON_PALETTE.length];
        const discGeo = new THREE.TorusGeometry(0.75, 0.06, 12, 32);
        const discMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(colorHex) });
        const disc = new THREE.Mesh(discGeo, discMat);
        disc.rotation.x = Math.PI / 2;
        disc.position.copy(pos);
        scene.add(disc);
        disposables.push(discGeo, discMat);

        const list = formationNodes.get(m.name) || [];
        list.push({ wellIdx: wIdx, pos, color: colorHex });
        formationNodes.set(m.name, list);
      });
    });

    // Build Translucent 3D Formation Correlation Ribbons across adjacent wells
    if (showRibbons) {
      formationNodes.forEach((nodes) => {
        if (nodes.length < 2) return;
        const sorted = [...nodes].sort((a, b) => a.wellIdx - b.wellIdx);
        const color = new THREE.Color(sorted[0].color);
        const halfThick = 0.22;

        for (let i = 0; i < sorted.length - 1; i++) {
          const p1 = sorted[i].pos;
          const p2 = sorted[i + 1].pos;

          // Build a glowing correlation ribbon strip (vertical curtain + top edge line)
          const vertices = new Float32Array([
            p1.x, p1.y + halfThick, p1.z,
            p2.x, p2.y + halfThick, p2.z,
            p2.x, p2.y - halfThick, p2.z,
            p1.x, p1.y + halfThick, p1.z,
            p2.x, p2.y - halfThick, p2.z,
            p1.x, p1.y - halfThick, p1.z,
          ]);
          const ribbonGeo = new THREE.BufferGeometry();
          ribbonGeo.setAttribute("position", new THREE.BufferAttribute(vertices, 3));
          ribbonGeo.computeVertexNormals();
          const ribbonMat = new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 0.34,
            side: THREE.DoubleSide,
            depthWrite: false,
          });
          const ribbon = new THREE.Mesh(ribbonGeo, ribbonMat);
          scene.add(ribbon);
          disposables.push(ribbonGeo, ribbonMat);

          // Crisp centerline connecting exact formation top picks
          const lineGeo = new THREE.BufferGeometry().setFromPoints([p1, p2]);
          const lineMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 });
          const line = new THREE.Line(lineGeo, lineMat);
          scene.add(line);
          disposables.push(lineGeo, lineMat);
        }
      });
    }

    let animId = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || 900;
      const h = container.clientHeight || 540;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
      cancelAnimationFrame(animId);
      controls.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
    };
  }, [loadedWells, padLayout, channel, palette, showRibbons, showPadGrid, showLabels]);

  const setPreset = (preset: "ISO" | "SIDE" | "TOP") => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    ctrl.target.set(0, 0, 0);
    if (preset === "ISO") cam.position.set(16, 10, 18);
    else if (preset === "SIDE") cam.position.set(0, 0, 24);
    else cam.position.set(0, 26, 4);
    ctrl.update();
  };

  const handleExportPadSnapshot = () => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    if (!renderer || !scene || !camera) return;
    renderer.render(scene, camera);
    const glCanvas = renderer.domElement;
    const out = document.createElement("canvas");
    out.width = glCanvas.width * 2;
    out.height = glCanvas.height * 2;
    const ctx = out.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#020617";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(glCanvas, 0, 0, out.width, out.height);

    ctx.fillStyle = "rgba(2, 6, 23, 0.85)";
    ctx.fillRect(28, 28, Math.min(out.width - 56, 780), 86);
    ctx.fillStyle = "#22d3ee";
    ctx.font = "bold 28px monospace";
    ctx.fillText(`WellQC+ Multi-Well 3D Offset Pad (${loadedWells.length} Wells)`, 46, 66);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "20px monospace";
    ctx.fillText(
      `Channel: ${channel} (${palette}) | Wells: ${loadedWells.map((w) => w.name).join(", ")}`,
      46,
      98
    );

    const a = document.createElement("a");
    a.download = `WellQC_3D_Offset_Pad_${loadedWells.length}_Wells.png`;
    a.href = out.toDataURL("image/png");
    a.click();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-3 sm:p-5">
      <div className="w-full max-w-6xl bg-wellqc-card border border-cyan-500/40 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header Bar */}
        <div className="px-4 py-3 bg-wellqc-panel border-b border-wellqc-border flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-cyan-400">
              <Box className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-black text-white tracking-tight">
                Multi-Well 3D Pad &amp; Offset Correlation Scene ({wellsToLoad.length} Wells)
              </h3>
              <p className="text-[11px] font-mono text-slate-400">
                Shared 3D subsurface box with Lat/Lon pad projection, INCL/AZIM trajectories &amp; translucent formation correlation ribbons
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
            {(["GR", "RT", "RHOB"] as const).map((ch) => (
              <button
                key={ch}
                type="button"
                onClick={() => {
                  setChannel(ch);
                  setPalette(ch === "GR" ? "LITHOLOGY" : ch === "RT" ? "HYDROCARBON" : "THERMAL");
                }}
                className={`px-2.5 py-1 rounded-lg border cursor-pointer ${
                  channel === ch
                    ? "bg-cyan-500/20 border-cyan-500/50 text-cyan-300 font-bold"
                    : "bg-wellqc-card border-wellqc-border text-slate-400 hover:text-white"
                }`}
              >
                {ch}
              </button>
            ))}

            <button
              type="button"
              onClick={() => setShowRibbons((v) => !v)}
              className={`px-2.5 py-1 rounded-lg border flex items-center gap-1 cursor-pointer ${
                showRibbons
                  ? "bg-amber-500/20 border-amber-500/40 text-amber-300 font-bold"
                  : "bg-wellqc-card border-wellqc-border text-slate-400"
              }`}
            >
              <Layers className="w-3 h-3" />
              <span>Ribbons</span>
            </button>

            <button
              type="button"
              onClick={() => setShowPadGrid((v) => !v)}
              className={`px-2 py-1 rounded-lg border cursor-pointer ${
                showPadGrid
                  ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                  : "bg-wellqc-card border-wellqc-border text-slate-400"
              }`}
            >
              Grid
            </button>

            <button
              type="button"
              onClick={() => setShowLabels((v) => !v)}
              className={`px-2 py-1 rounded-lg border cursor-pointer ${
                showLabels
                  ? "bg-cyan-500/15 border-cyan-500/40 text-cyan-300"
                  : "bg-wellqc-card border-wellqc-border text-slate-400"
              }`}
            >
              Labels
            </button>

            <button
              type="button"
              onClick={() => setPreset("ISO")}
              className="px-2 py-1 rounded-lg bg-wellqc-card border border-wellqc-border text-slate-300 hover:text-white cursor-pointer"
            >
              Iso
            </button>
            <button
              type="button"
              onClick={() => setPreset("SIDE")}
              className="px-2 py-1 rounded-lg bg-wellqc-card border border-wellqc-border text-slate-300 hover:text-white cursor-pointer"
            >
              Side
            </button>
            <button
              type="button"
              onClick={() => setPreset("TOP")}
              className="px-2 py-1 rounded-lg bg-wellqc-card border border-wellqc-border text-slate-300 hover:text-white cursor-pointer"
            >
              Top
            </button>
            <button
              type="button"
              onClick={handleExportPadSnapshot}
              className="px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 hover:text-white flex items-center gap-1 cursor-pointer"
              title="Export 2x PNG snapshot of Multi-Well 3D Pad"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>2× PNG</span>
            </button>
            <button
              type="button"
              onClick={() => setPreset("ISO")}
              className="p-1.5 rounded-lg bg-wellqc-card border border-wellqc-border text-slate-400 hover:text-cyan-400 cursor-pointer"
              title="Reset view"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white cursor-pointer"
              title="Close Multi-Well 3D View"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 3D Viewport */}
        <div className="relative flex-1 min-h-[460px] sm:min-h-[560px] bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950">
          {loading ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-xs font-mono text-cyan-300">
              <RefreshCw className="w-7 h-7 animate-spin" />
              <span>Loading trajectories &amp; formation markers for {wellsToLoad.length} wells…</span>
            </div>
          ) : loadError ? (
            <div className="absolute inset-0 flex items-center justify-center p-6">
              <div className="max-w-md p-5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 font-mono text-xs text-center space-y-2">
                <AlertTriangle className="w-6 h-6 mx-auto" />
                <p>{loadError}</p>
              </div>
            </div>
          ) : (
            <>
              <div ref={mountRef} className="w-full h-full min-h-[460px] sm:min-h-[560px]" />

              {/* Overlay Legend */}
              {padLayout && (
                <div className="absolute top-3 left-3 pointer-events-none bg-slate-950/85 backdrop-blur-md border border-slate-800 rounded-xl p-3 font-mono text-[10px] space-y-1.5 text-slate-300 max-w-xs">
                  <div className="flex items-center gap-1.5 text-cyan-400 font-bold">
                    <Compass className="w-3.5 h-3.5" />
                    <span>
                      Depth Box: {padLayout.minDepth.toFixed(0)}–{padLayout.maxDepth.toFixed(0)}{" "}
                      {loadedWells[0]?.depthUnit || "FT"}
                    </span>
                  </div>
                  <div className="text-slate-400">
                    {padLayout.coords[0]?.usedFallbackGrid
                      ? "Layout: Standardized Offset Pad Line"
                      : "Layout: True Geographic Lat/Lon Easting–Northing"}
                  </div>
                  {padLayout.sharedFormationNames.length > 0 && (
                    <div className="pt-1 border-t border-slate-800">
                      <div className="text-amber-300 font-bold">
                        Correlated Horizons ({padLayout.sharedFormationNames.length}):
                      </div>
                      <div className="text-slate-300 truncate">
                        {padLayout.sharedFormationNames.join(" · ")}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
