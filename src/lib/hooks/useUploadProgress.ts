/**
 * useUploadProgress — React hook for real-time SSE batch ingestion progress.
 *
 * Key guarantees:
 * - Keys every file by unique `clientId` so duplicate filenames never overwrite each other.
 * - Splits large batches into sequential chunks (<= 20 MB & <= 20 files per request).
 * - Promise-based stream lifecycle with zero stale-closure reads of React `status`.
 * - Allows native EventSource auto-reconnect + Last-Event-ID replay on transient drops.
 * - On permanent disconnect (EventSource.CLOSED), marks unfinished files with a clear
 *   error and transitions cleanly to "complete" so Dismiss always appears.
 */

"use client";

import { useCallback, useRef, useState } from "react";
import {
  MAX_BATCH_CHUNK_BYTES,
  MAX_BATCH_FILES,
  buildDisambiguatedNames,
  generateClientFileId,
} from "@/lib/las/upload-limits";

export type FileStatus =
  | "queued"
  | "processing"
  | "done"
  | "error"
  | "limit_hit";

export interface FileProgress {
  clientId:      string;
  fileName:      string;
  displayName:   string;
  index:         number;
  total:         number;
  status:        FileStatus;
  wellId?:       string;
  wellName?:     string;
  operator?:     string;
  curveCount?:   number;
  overallScore?: number;
  qualityGrade?: string;
  error?:        string;
  limitHit?:     boolean;
}

export interface BatchFile {
  clientId?: string;
  content:   string;
  fileName:  string;
}

export type BatchStatus = "idle" | "submitting" | "streaming" | "complete" | "error";

function chunkBatchFiles<T extends { content: string }>(items: T[]): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = 0;

  for (const item of items) {
    const itemBytes = new TextEncoder().encode(item.content).length;
    const wouldExceedBytes = current.length > 0 && currentBytes + itemBytes > MAX_BATCH_CHUNK_BYTES;
    const wouldExceedCount = current.length >= MAX_BATCH_FILES;

    if (wouldExceedBytes || wouldExceedCount) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }

    current.push(item);
    currentBytes += itemBytes;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

export function useUploadProgress() {
  const [status, setStatus] = useState<BatchStatus>("idle");
  const [files, setFiles] = useState<Map<string, FileProgress>>(new Map());
  const [batchError, setBatchError] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);

  const _updateFile = useCallback((clientId: string, patch: Partial<FileProgress>) => {
    setFiles((prev) => {
      const next = new Map(prev);
      const existing = next.get(clientId);
      if (!existing) return prev;
      next.set(clientId, { ...existing, ...patch });
      return next;
    });
  }, []);

  const _closeStream = useCallback(() => {
    esRef.current?.close();
    esRef.current = null;
  }, []);

  /**
   * Stream a single server batch job to completion using a Promise (no stale React state).
   */
  const _streamJob = useCallback(
    (jobId: string, chunkClientIds: string[]): Promise<void> => {
      return new Promise((resolve) => {
        const es = new EventSource(`/api/las/job/${encodeURIComponent(jobId)}/stream`);
        esRef.current = es;
        let settled = false;

        const finish = (connectionLost: boolean) => {
          if (settled) return;
          settled = true;
          es.close();
          if (esRef.current === es) {
            esRef.current = null;
          }
          if (connectionLost) {
            setBatchError("Connection to upload stream lost before all files finished.");
            setFiles((prev) => {
              const next = new Map(prev);
              for (const cid of chunkClientIds) {
                const entry = next.get(cid);
                if (entry && (entry.status === "queued" || entry.status === "processing")) {
                  next.set(cid, {
                    ...entry,
                    status: "error",
                    error: "Connection lost before this file finished. Check Uploaded Well Files.",
                  });
                }
              }
              return next;
            });
          }
          resolve();
        };

        es.onmessage = (e: MessageEvent) => {
          try {
            const event = JSON.parse(e.data) as Record<string, unknown>;
            const type = event.type as string;
            const clientId = (event.clientId as string) || "";

            if (type === "file_start" && clientId) {
              _updateFile(clientId, { status: "processing" });
            } else if (type === "file_done" && clientId) {
              _updateFile(clientId, {
                status: "done",
                wellId: (event.wellId as string | null) ?? undefined,
                wellName: (event.wellName as string | null) ?? undefined,
                operator: (event.operator as string | null) ?? undefined,
                curveCount: typeof event.curveCount === "number" ? event.curveCount : undefined,
                overallScore: typeof event.overallScore === "number" ? event.overallScore : undefined,
                qualityGrade: (event.qualityGrade as string | null) ?? undefined,
              });
            } else if (type === "file_error" && clientId) {
              _updateFile(clientId, {
                status: event.limitHit ? "limit_hit" : "error",
                error: (event.error as string | undefined) || "Failed to ingest file.",
                limitHit: Boolean(event.limitHit),
              });
            } else if (type === "batch_complete") {
              finish(false);
            }
          } catch {
            // ignore malformed frame
          }
        };

        es.addEventListener("done", () => {
          finish(false);
        });

        es.onerror = () => {
          // Allow native EventSource auto-reconnect on transient network blips (CONNECTING).
          // Only treat the stream as permanently lost when readyState === CLOSED.
          if (es.readyState === EventSource.CLOSED) {
            finish(true);
          }
        };
      });
    },
    [_updateFile]
  );

  /**
   * submit() — chunks files <= 20MB / 20 files, submits each chunk to /api/las/batch,
   * streams real-time SSE updates, and resolves when all chunks finish.
   */
  const submit = useCallback(
    async (batchFiles: BatchFile[]): Promise<string> => {
      _closeStream();
      setStatus("submitting");
      setBatchError(null);

      const normalized = batchFiles.map((f) => ({
        clientId: f.clientId || generateClientFileId(),
        fileName: f.fileName,
        content: f.content,
      }));
      const displayNames = buildDisambiguatedNames(normalized.map((f) => f.fileName));

      const initial = new Map<string, FileProgress>();
      normalized.forEach((f, i) => {
        initial.set(f.clientId, {
          clientId: f.clientId,
          fileName: f.fileName,
          displayName: displayNames[i],
          index: i + 1,
          total: normalized.length,
          status: "queued",
        });
      });
      setFiles(initial);

      const chunks = chunkBatchFiles(normalized);
      let lastJobId = "";

      for (const chunk of chunks) {
        const chunkIds = chunk.map((f) => f.clientId);
        let jobId: string;

        try {
          setStatus("submitting");
          const res = await fetch("/api/las/batch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              files: chunk.map((f) => ({
                clientId: f.clientId,
                fileName: f.fileName,
                content: f.content,
              })),
            }),
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({ detail: res.statusText }));
            const detail =
              typeof err.detail === "string"
                ? err.detail
                : `Batch submit failed (HTTP ${res.status})`;
            throw new Error(detail);
          }
          const data = await res.json();
          jobId = data.jobId;
          lastJobId = jobId;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setBatchError(msg);
          setFiles((prev) => {
            const next = new Map(prev);
            for (const cid of chunkIds) {
              const entry = next.get(cid);
              if (entry && entry.status === "queued") {
                next.set(cid, { ...entry, status: "error", error: msg });
              }
            }
            return next;
          });
          continue;
        }

        setStatus("streaming");
        await _streamJob(jobId, chunkIds);
      }

      setStatus("complete");
      return lastJobId;
    },
    [_closeStream, _streamJob]
  );

  const reset = useCallback(() => {
    _closeStream();
    setStatus("idle");
    setFiles(new Map());
    setBatchError(null);
  }, [_closeStream]);

  return {
    submit,
    reset,
    status,
    files,
    batchError,
    isIdle: status === "idle",
    isSubmitting: status === "submitting",
    isStreaming: status === "streaming",
    isComplete: status === "complete",
    isError: status === "error",
  };
}
