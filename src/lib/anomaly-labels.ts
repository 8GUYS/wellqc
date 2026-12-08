/**
 * Single source of truth for human-readable anomaly type names (Item 39).
 * Keeps internal code `IMPOSSIBLE_VALUE` unchanged while displaying
 * "Outside Physical Limits" consistently across every page, viewer, and report.
 */

const ANOMALY_LABELS: Record<string, string> = {
  IMPOSSIBLE_VALUE: "Outside Physical Limits",
  OUT_OF_TYPICAL_RANGE: "Outside Typical Range",
  EXTREME_SPIKE: "Extreme Spike",
  FLATLINE: "Flatline / Stuck Tool",
  DEPTH_GAP: "Depth Gap",
  NULL_CLUSTER: "Null Cluster",
  NULL_DEPTH: "Null Depth",
  DUPLICATE_DEPTH: "Duplicate Depth",
  CYCLE_SKIP: "Cycle Skip",
  UNIT_MISMATCH: "Unit Mismatch",
  UNIT_INFERRED: "Unit Inferred",
  NON_STANDARD_MNEMONIC: "Non-Standard Mnemonic",
  MISSING_KEY_CURVE: "Missing Key Curve",
};

export function anomalyLabel(type?: string | null): string {
  const key = (type || "").trim().toUpperCase();
  if (!key) return "Quality Anomaly";
  if (ANOMALY_LABELS[key]) return ANOMALY_LABELS[key];
  return key
    .split("_")
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join(" ");
}
