import {
  buildBoreholeRingSamples,
  classifyFormationAtDepth,
  computeDepthRangeMeasurement,
  computeMinimumCurvaturePath,
  computeRingRadius,
  detectAutoFormationTops,
  detectNetPayIntervals,
  getDefaultPaletteForCurve,
  normalizeCurveSample,
  projectLatLonToPadScene,
  sampleColorMap,
} from "@/components/well-log/borehole-3d-utils";

describe("3D Borehole Cylinder & Caliper Mesh Utilities", () => {
  test("sampleColorMap interpolates endpoints and clamps out-of-range inputs", () => {
    const sand = sampleColorMap(0, "LITHOLOGY");
    const shale = sampleColorMap(1, "LITHOLOGY");
    expect(sand[0]).toBeGreaterThan(0.9); // Yellow R
    expect(shale[0]).toBeLessThan(0.4); // Slate R

    // Clamping
    expect(sampleColorMap(-5, "HYDROCARBON")).toEqual(sampleColorMap(0, "HYDROCARBON"));
    expect(sampleColorMap(99, "HYDROCARBON")).toEqual(sampleColorMap(1, "HYDROCARBON"));
  });

  test("getDefaultPaletteForCurve selects domain-accurate palettes", () => {
    expect(getDefaultPaletteForCurve("GR", "GAMMA")).toBe("LITHOLOGY");
    expect(getDefaultPaletteForCurve("RT", "RESISTIVITY")).toBe("HYDROCARBON");
    expect(getDefaultPaletteForCurve("RHOB", "DENSITY")).toBe("THERMAL");
  });

  test("normalizeCurveSample handles linear, logarithmic, and null sentinels", () => {
    expect(normalizeCurveSample(75, 0, 150, false)).toBeCloseTo(0.5, 4);
    expect(normalizeCurveSample(20, 0.2, 2000, true)).toBeCloseTo(0.5, 4);
    expect(normalizeCurveSample(-999.25, 0, 150, false)).toBe(-1);
  });

  test("computeRingRadius scales borehole radius with caliper washout and clamps spikes", () => {
    const base = 1.25;
    expect(computeRingRadius(8.5, base, 8.5, true)).toBeCloseTo(1.25, 4);
    // Washout widens radius
    expect(computeRingRadius(12.75, base, 8.5, true)).toBeCloseTo(1.875, 4);
    // Uniform cylinder mode ignores caliper
    expect(computeRingRadius(12.75, base, 8.5, false)).toBeCloseTo(1.25, 4);
    // Extreme spike is safely clamped
    expect(computeRingRadius(999, base, 8.5, true)).toBeCloseTo(base * 2.2, 4);
  });

  test("buildBoreholeRingSamples downsamples large logs while preserving depth endpoints", () => {
    const n = 2000;
    const depths = Array.from({ length: n }, (_, i) => 1000 + i * 0.5);
    const gr = Array.from({ length: n }, (_, i) => (i === 100 ? -999.25 : 40 + (i % 80)));
    const cali = Array.from({ length: n }, () => 9.5);

    const rings = buildBoreholeRingSamples(depths, gr, cali, 0, 150, false, 1.25, 8.5, true, 200);
    expect(rings).toHaveLength(200);
    expect(rings[0].depth).toBe(1000);
    expect(rings[rings.length - 1].depth).toBe(depths[n - 1]);
    expect(rings[0].radius).toBeGreaterThan(1.25);
  });

  test("computeMinimumCurvaturePath computes true TVD and lateral displacement for deviated wells", () => {
    const depths = [1000, 1100, 1200];
    const incl = [0, 30, 60];
    const azim = [90, 90, 90]; // Due East
    const traj = computeMinimumCurvaturePath(depths, incl, azim);
    expect(traj).toHaveLength(3);
    expect(traj[2].tvd).toBeLessThan(1200);
    expect(traj[2].easting).toBeGreaterThan(50);
  });

  test("buildBoreholeRingSamples clips depth window and attaches GR/RT ribbon values", () => {
    const depths = Array.from({ length: 100 }, (_, i) => 2000 + i);
    const gr = depths.map(() => 60);
    const rt = depths.map(() => 20);
    const bs = depths.map(() => 12.25);
    const cali = depths.map(() => 12.25);

    const rings = buildBoreholeRingSamples({
      depthArr: depths,
      attrSeries: gr,
      caliSeries: cali,
      bitSizeSeries: bs,
      grSeries: gr,
      rtSeries: rt,
      minVal: 0,
      maxVal: 150,
      isLogScale: false,
      baseRadius: 1.2,
      nominalBitSize: 8.5,
      useCaliperMesh: true,
      clipStartDepth: 2020,
      clipEndDepth: 2050,
      maxRings: 100,
    });
    expect(rings[0].depth).toBe(2020);
    expect(rings[rings.length - 1].depth).toBe(2050);
    expect(rings[0].bitSizeVal).toBe(12.25);
    expect(rings[0].radius).toBeCloseTo(1.2, 3);
    expect(rings[0].grNorm).toBeCloseTo(0.4, 3);
    expect(rings[0].rtNorm).toBeCloseTo(0.5, 3);
  });

  test("classifyFormationAtDepth identifies clean sand pay, water sand, rocky carbonate, and marine shale", () => {
    const paySand = classifyFormationAtDepth({
      grVal: 28,
      rtVal: 85,
      rhobVal: 2.12,
      nphiVal: 0.16,
      caliVal: 8.6,
      bitSizeVal: 8.5,
    });
    expect(paySand.lithology).toContain("Sandstone");
    expect(paySand.fluid).toContain("Gas / Light Hydrocarbon");

    const waterSand = classifyFormationAtDepth({
      grVal: 32,
      rtVal: 1.4,
      rhobVal: 2.32,
      nphiVal: 0.28,
      caliVal: 8.5,
      bitSizeVal: 8.5,
    });
    expect(waterSand.lithology).toContain("Sandstone");
    expect(waterSand.fluid).toContain("Water-Bearing");

    const tightRock = classifyFormationAtDepth({
      grVal: 22,
      rtVal: 120,
      rhobVal: 2.74,
      nphiVal: 0.04,
      caliVal: 8.5,
      bitSizeVal: 8.5,
    });
    expect(tightRock.lithology).toContain("Carbonate");

    const washedShale = classifyFormationAtDepth({
      grVal: 125,
      rtVal: 2.0,
      rhobVal: 2.48,
      nphiVal: 0.42,
      caliVal: 11.2,
      bitSizeVal: 8.5,
    });
    expect(washedShale.lithology).toContain("Shale");
    expect(washedShale.boreholeState).toContain("Severe Washout");
  });

  test("detectNetPayIntervals identifies hydrocarbon pay & gas crossover zones and computes thickness", () => {
    const depths = Array.from({ length: 40 }, (_, i) => 2000 + i * 2);
    // Shale (0..9), Gas Sand (10..19), Shale (20..29), Oil Sand (30..39)
    const gr = depths.map((_, i) => (i >= 10 && i <= 19) || (i >= 30 && i <= 39) ? 30 : 115);
    const rt = depths.map((_, i) => (i >= 10 && i <= 19) ? 45 : (i >= 30 && i <= 39) ? 28 : 1.5);
    const rhob = depths.map((_, i) => (i >= 10 && i <= 19) ? 2.10 : 2.42);
    const nphi = depths.map((_, i) => (i >= 10 && i <= 19) ? 0.16 : 0.30);

    const rings = buildBoreholeRingSamples({
      depthArr: depths,
      attrSeries: gr,
      grSeries: gr,
      rtSeries: rt,
      rhobSeries: rhob,
      nphiSeries: nphi,
      minVal: 0,
      maxVal: 150,
      isLogScale: false,
      baseRadius: 1.2,
      nominalBitSize: 8.5,
      useCaliperMesh: false,
      maxRings: 40,
    });

    const pay = detectNetPayIntervals(rings);
    expect(pay.intervals).toHaveLength(2);
    expect(pay.intervals[0].payType).toBe("GAS_CROSSOVER");
    expect(pay.intervals[1].payType).toBe("HYDROCARBON_PAY");
    expect(pay.totalThickness).toBeGreaterThan(30);
  });

  test("detectAutoFormationTops detects major sand/shale lithological transitions", () => {
    const depths = Array.from({ length: 80 }, (_, i) => 2000 + i * 2);
    // Shale (0..24) -> Sand (25..54) -> Shale (55..79)
    const gr = depths.map((_, i) => (i >= 25 && i < 55 ? 30 : 115));

    const rings = buildBoreholeRingSamples({
      depthArr: depths,
      attrSeries: gr,
      grSeries: gr,
      minVal: 0,
      maxVal: 150,
      isLogScale: false,
      baseRadius: 1.2,
      nominalBitSize: 8.5,
      useCaliperMesh: false,
      maxRings: 80,
    });

    const tops = detectAutoFormationTops(rings, 4);
    expect(tops.length).toBeGreaterThanOrEqual(2);
    expect(tops.some((t) => t.name.includes("Sandstone Top"))).toBe(true);
    expect(tops.some((t) => t.name.includes("Shale Seal Top"))).toBe(true);
  });

  test("computeDepthRangeMeasurement calculates MD/TVD thickness, avg logs, and washout cement excess in ft3 & bbl", () => {
    const depths = Array.from({ length: 101 }, (_, i) => 5000 + i); // 100 ft interval
    const traj = computeMinimumCurvaturePath(depths); // vertical: TVD === MD
    const gr = depths.map(() => 40);
    const rt = depths.map(() => 25);
    const rhob = depths.map(() => 2.25);
    const cali = depths.map(() => 12.0); // 12" washed-out hole vs 8.5" bit

    const m = computeDepthRangeMeasurement({
      depthA: 5100,
      depthB: 5000, // reversed order handled cleanly
      depthArr: depths,
      trajectory: traj,
      grSeries: gr,
      rtSeries: rt,
      rhobSeries: rhob,
      caliSeries: cali,
      defaultBitSizeIn: 8.5,
      depthUnit: "FT",
    });

    expect(m.mdThickness).toBeCloseTo(100, 3);
    expect(m.tvdThickness).toBeCloseTo(100, 3);
    expect(m.avgGR).toBeCloseTo(40, 2);
    expect(m.avgRT).toBeCloseTo(25, 2);
    expect(m.avgRHOB).toBeCloseTo(2.25, 2);
    expect(m.maxWashoutIn).toBeCloseTo(3.5, 2);
    // Expected excess ft3 = pi * ((12/24)^2 - (8.5/24)^2) * 100 ≈ 39.13 ft3 (~6.97 bbl)
    expect(m.excessVolumeFt3).toBeCloseTo(39.13, 1);
    expect(m.excessVolumeBbl).toBeCloseTo(6.97, 1);
    expect(m.excessPct).toBeGreaterThan(95);
  });

  test("projectLatLonToPadScene projects real coordinates and falls back cleanly when identical", () => {
    const geo = projectLatLonToPadScene([
      { id: "w1", latitude: 4.5, longitude: 6.5 },
      { id: "w2", latitude: 4.51, longitude: 6.52 },
    ]);
    expect(geo).toHaveLength(2);
    expect(geo[0].usedFallbackGrid).toBe(false);
    expect(geo[1].x).toBeGreaterThan(geo[0].x);

    const fallback = projectLatLonToPadScene([
      { id: "w1", latitude: 0, longitude: 0 },
      { id: "w2", latitude: 0, longitude: 0 },
      { id: "w3", latitude: 0, longitude: 0 },
    ]);
    expect(fallback[0].usedFallbackGrid).toBe(true);
    expect(fallback[0].x).toBeLessThan(fallback[1].x);
    expect(fallback[1].x).toBeLessThan(fallback[2].x);
  });
});
