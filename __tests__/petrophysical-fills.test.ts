import {
  buildAreaFillPaths,
  buildCaliperWashoutPaths,
  buildDensityNeutronCrossover,
  buildWrappedCurveSegments,
  getLogSubDecadePositions,
  getTrackFillSpec,
  isValidSample,
} from "@/components/well-log/petrophysical-fills";

const linearX = (val: number, min: number, max: number, width: number) =>
  Math.max(0, Math.min(width, ((val - min) / (max - min)) * width));
const depthY = (d: number) => d;

describe("Petrophysical Fill & Crossover Geometry", () => {
  test("isValidSample rejects LAS null sentinels and non-finite values", () => {
    expect(isValidSample(45.2)).toBe(true);
    expect(isValidSample(-999.25)).toBe(false);
    expect(isValidSample(-9999)).toBe(false);
    expect(isValidSample(NaN)).toBe(false);
    expect(isValidSample(null)).toBe(false);
  });

  test("getTrackFillSpec assigns authentic lithology and hydrocarbon palettes", () => {
    const grSpec = getTrackFillSpec("GR", "GAMMA", "#10b981", true);
    expect(grSpec.kind).toBe("LITHOLOGY_GR");
    expect(grSpec.stops.length).toBeGreaterThanOrEqual(4);
    expect(grSpec.rightFillColor).toBeDefined();

    const rtSpec = getTrackFillSpec("RT", "RESISTIVITY", "#ef4444", true);
    expect(rtSpec.kind).toBe("HYDROCARBON_RT");

    const caliSpec = getTrackFillSpec("CALI", "CALIPER", "#8b5cf6", false);
    expect(caliSpec.kind).toBe("CALIPER_WASHOUT");
  });

  test("buildAreaFillPaths splits cleanly across null gaps", () => {
    const depths = [100, 101, 102, 103, 104];
    const series = [30, 45, -999.25, 80, 95];
    const paths = buildAreaFillPaths(series, depths, linearX, depthY, 0, 150, false, 0, 4, 0);
    expect(paths).toHaveLength(2);
    expect(paths[0]).toMatch(/^M 0\.0,100\.0 L .* Z$/);
    expect(paths[1]).toMatch(/^M 0\.0,103\.0 L .* Z$/);
  });

  test("buildCaliperWashoutPaths separates washout (>8.5) and mudcake (<8.5)", () => {
    const depths = [100, 101, 102, 103];
    const cali = [11.0, 12.0, 7.5, 7.2];
    const { washoutPaths, mudcakePaths, bitSizeX } = buildCaliperWashoutPaths(
      cali,
      depths,
      linearX,
      depthY,
      4,
      16,
      0,
      3,
      8.5
    );
    expect(bitSizeX).toBeCloseTo(((8.5 - 4) / 12) * 100, 1);
    expect(washoutPaths).toHaveLength(1);
    expect(mudcakePaths).toHaveLength(1);
  });

  test("buildDensityNeutronCrossover detects gas crossover vs shale separation", () => {
    const depths = [1000, 1001, 1002, 1003];
    // Gas zone: low density (1.95) & low neutron (0.10 -> inverted xN high) => xR < xN
    // Shale zone: high density (2.55) & high neutron (0.45 -> inverted xN low) => xR > xN
    const rhob = [1.95, 1.98, 2.55, 2.58];
    const nphi = [0.10, 0.12, 0.45, 0.48];
    const res = buildDensityNeutronCrossover(rhob, nphi, depths, linearX, depthY, 1.65, 2.65, 0, 3);
    expect(res.gasPaths.length).toBeGreaterThanOrEqual(1);
    expect(res.shalePaths.length).toBeGreaterThanOrEqual(1);
    expect(res.nphiOverlayPoints.split(" ").length).toBe(4);
  });

  test("getLogSubDecadePositions computes monotonic 4-decade API gridlines", () => {
    const lines = getLogSubDecadePositions(0.2, 2000);
    expect(lines.length).toBeGreaterThan(25);
    expect(lines[0].x).toBeGreaterThan(0);
    expect(lines[lines.length - 1].x).toBeLessThan(100);
    expect(lines.some((l) => l.isMajor)).toBe(true);
  });

  test("buildWrappedCurveSegments wraps off-scale GR peaks (>150 GAPI) onto backup trace", () => {
    const depths = [100, 101, 102, 103, 104];
    const gr = [90, 180, 210, 110, 100];
    const wrapped = buildWrappedCurveSegments(gr, depths, depthY, 0, 150, false, 0, 4);
    expect(wrapped).toHaveLength(1);
    // 180 -> 30 (20.0%), 210 -> 60 (40.0%)
    expect(wrapped[0]).toBe("20.0,101.0 40.0,102.0");
  });
});
