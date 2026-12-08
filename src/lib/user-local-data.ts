/**
 * Per-user browser storage cleanup, shared /api/auth/me deduplication,
 * and shared Well Library formatting/grade helpers (Part A fixes 1, 3, 13, 14).
 */

const USER_LOCAL_STORAGE_KEYS = [
  "wellqc_upload_workspace",
  "wellqc_latest_committed_well",
  "wellqc_last_inspected_well",
  "wellqc_last_inspected_well_id",
] as const;

export function clearUserLocalData(options?: { keepActiveUserId?: boolean }): void {
  if (typeof window === "undefined") return;
  try {
    for (const key of USER_LOCAL_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
    if (!options?.keepActiveUserId) {
      localStorage.removeItem("wellqc_active_user_id");
    }
  } catch {
    // Ignore storage quota/privacy-mode errors
  }
}

// Shared in-flight /api/auth/me deduplicator (Item 14)
let inflightMePromise: Promise<unknown | null> | null = null;
let lastMePayload: { ts: number; data: unknown } | null = null;
const ME_CACHE_TTL_MS = 2000;

export function resetMeCache(): void {
  inflightMePromise = null;
  lastMePayload = null;
}

export async function fetchMe<T = { user?: Record<string, unknown> }>(): Promise<T | null> {
  if (typeof window === "undefined") return null;
  const now = Date.now();
  if (lastMePayload && now - lastMePayload.ts < ME_CACHE_TTL_MS) {
    return lastMePayload.data as T;
  }
  if (!inflightMePromise) {
    inflightMePromise = fetch("/api/auth/me", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        const data = await res.json();
        lastMePayload = { ts: Date.now(), data };
        return data;
      })
      .catch(() => null)
      .finally(() => {
        inflightMePromise = null;
      });
  }
  const data = await inflightMePromise;
  return (data as T) ?? null;
}

// Placeholder values emitted by legacy backend defaults (Item 13)
const PLACEHOLDER_VALUES = new Set([
  "unknown",
  "unknown operator",
  "unassigned",
  "unassigned field",
  "uploaded field",
  "uploaded wells",
  "uploaded wells basin",
  "standard field",
  "standard operator",
  "operator unspecified",
  "unspecified",
  "system",
  "n/a",
  "none",
  "-",
]);

export function formatWellMetadata(value?: string | null): { text: string; isMissing: boolean } {
  const trimmed = (value || "").trim();
  if (!trimmed || PLACEHOLDER_VALUES.has(trimmed.toLowerCase())) {
    return { text: "Not in file", isMissing: true };
  }
  return { text: trimmed, isMissing: false };
}

export type CanonicalGrade = "EXCELLENT" | "GOOD" | "POOR" | "CRITICAL" | "NOT_GRADED";

export function normalizeQualityGrade(grade?: string | null): CanonicalGrade {
  const g = (grade || "").trim().toUpperCase();
  if (g === "EXCELLENT" || g === "GOOD" || g === "POOR" || g === "CRITICAL") {
    return g;
  }
  return "NOT_GRADED";
}

export const GRADE_LABELS: Record<CanonicalGrade, string> = {
  EXCELLENT: "Excellent",
  GOOD: "Good",
  POOR: "Poor",
  CRITICAL: "Critical",
  NOT_GRADED: "Not graded",
};

export const GRADE_BADGE_CLASSES: Record<CanonicalGrade, string> = {
  EXCELLENT: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  GOOD: "bg-cyan-500/15 text-cyan-400 border-cyan-500/30",
  POOR: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  CRITICAL: "bg-rose-500/15 text-rose-400 border-rose-500/30",
  NOT_GRADED: "bg-slate-700/40 text-slate-300 border-slate-600/50",
};

export const GRADE_DOT_CLASSES: Record<CanonicalGrade, string> = {
  EXCELLENT: "bg-emerald-400",
  GOOD: "bg-cyan-400",
  POOR: "bg-amber-400",
  CRITICAL: "bg-rose-400",
  NOT_GRADED: "bg-slate-400",
};

export const GRADE_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: "ALL", label: "All Grades" },
  { value: "EXCELLENT", label: "Excellent (90–100)" },
  { value: "GOOD", label: "Good (75–89)" },
  { value: "POOR", label: "Poor (50–74)" },
  { value: "CRITICAL", label: "Critical (below 50)" },
  { value: "NOT_GRADED", label: "Not graded" },
];
