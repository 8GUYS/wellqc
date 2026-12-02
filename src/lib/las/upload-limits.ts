/**
 * Shared client-side upload limits & filename deduplication helpers.
 * Keep in sync with backend/app/core/limits.py.
 */

export const MAX_LAS_FILE_MB = 20;
export const MAX_LAS_FILE_BYTES = MAX_LAS_FILE_MB * 1024 * 1024;
export const MAX_BATCH_CHUNK_BYTES = 20 * 1024 * 1024;
export const MAX_BATCH_FILES = 20;
export const ALLOWED_LAS_EXTENSIONS = /\.(las|txt)$/i;

/**
 * Generate unique client-side IDs for dropped files so duplicate filenames never clash.
 */
export function generateClientFileId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `las_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Given an array of filenames, returns display names where duplicates get " (2)", " (3)", etc.
 */
export function buildDisambiguatedNames(names: string[]): string[] {
  const counts = new Map<string, number>();
  return names.map((name) => {
    const next = (counts.get(name) ?? 0) + 1;
    counts.set(name, next);
    return next === 1 ? name : `${name} (${next})`;
  });
}
