/**
 * Lightweight browser store for attaching a 2x-resolution 3D Borehole PNG snapshot
 * directly into Form WQC-08-A NUPRC compliance certificates.
 */

export interface Borehole3DSnapshotRecord {
  wellName: string;
  dataUrl: string;
  caption: string;
  capturedAt: string;
}

const STORAGE_KEY = "wellqc_borehole_3d_snapshots_v1";

function normalizeKey(wellName: string): string {
  return (wellName || "default").trim().toLowerCase().replace(/\s+/g, "_");
}

export function saveBorehole3DSnapshot(record: Borehole3DSnapshotRecord): boolean {
  if (typeof window === "undefined") return false;
  try {
    const key = normalizeKey(record.wellName);
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const map: Record<string, Borehole3DSnapshotRecord> = raw ? JSON.parse(raw) : {};
    // Keep at most 3 recent snapshots to stay safely under localStorage quota
    const entries = Object.entries(map).filter(([k]) => k !== key);
    const trimmed = entries.slice(-2);
    const nextMap: Record<string, Borehole3DSnapshotRecord> = Object.fromEntries(trimmed);
    nextMap[key] = record;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextMap));
    return true;
  } catch {
    try {
      // Fallback: store only this single snapshot
      const single: Record<string, Borehole3DSnapshotRecord> = {
        [normalizeKey(record.wellName)]: record,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(single));
      return true;
    } catch {
      return false;
    }
  }
}

export function loadBorehole3DSnapshot(wellName: string): Borehole3DSnapshotRecord | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const map: Record<string, Borehole3DSnapshotRecord> = JSON.parse(raw);
    const exact = map[normalizeKey(wellName)];
    if (exact?.dataUrl) return exact;
    return null;
  } catch {
    return null;
  }
}

export function clearBorehole3DSnapshot(wellName: string): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const map: Record<string, Borehole3DSnapshotRecord> = JSON.parse(raw);
    delete map[normalizeKey(wellName)];
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}
