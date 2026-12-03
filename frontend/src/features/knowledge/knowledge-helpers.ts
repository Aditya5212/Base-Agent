/**
 * knowledge-helpers.ts
 * Pure validation, formatting, scope-label, and citation-navigation helpers for UI 2.
 *
 * Limits mirror backend route enforcement: 25 MB for indexed documents (documents.py)
 * and 10 MB for thread attachments (chat.py).
 */

import type { RagPreset, RetrievalMode, RetrievalScope } from "@/lib/api/types";

// ---- Constants -----------------------------------------------------------

export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
export const MAX_ASSET_BYTES = 10 * 1024 * 1024;

export const RAG_PRESETS: ReadonlyArray<{ value: RagPreset; label: string }> = [
  { value: "balanced", label: "Balanced" },
  { value: "high_precision", label: "High precision" },
  { value: "high_recall", label: "High recall" },
];

export const RETRIEVAL_MODES: ReadonlyArray<{ value: RetrievalMode; label: string }> = [
  { value: "hybrid", label: "Hybrid (Dense + FTS)" },
  { value: "lightrag", label: "LightRAG (Graph)" },
  { value: "multi_query", label: "Multi-query RRF" },
];

export const RETRIEVAL_SCOPES: ReadonlyArray<{ value: RetrievalScope; label: string }> = [
  { value: "global_only", label: "Global only" },
  { value: "thread_only", label: "Thread only" },
  { value: "thread_with_global", label: "Thread + Global" },
  { value: "all_user", label: "All tenant documents" },
];

// ---- Public API ----------------------------------------------------------

/**
 * Validates a document file prior to POST /api/v1/documents/upload.
 */
export function validateDocumentFile(file: File | null): string | null {
  if (!file) {
    return "Select a document file first.";
  }
  if (file.size <= 0) {
    return "Uploaded file is empty.";
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    return "File exceeds the 25 MB document upload limit.";
  }
  return null;
}

/**
 * Validates a thread attachment prior to POST /api/v1/chat/{thread_id}/assets.
 */
export function validateThreadAssetFile(file: File | null): string | null {
  if (!file) {
    return "Select an attachment file first.";
  }
  if (file.size <= 0) {
    return "Uploaded attachment is empty.";
  }
  if (file.size > MAX_ASSET_BYTES) {
    return "Attachment exceeds the 10 MB thread asset limit.";
  }
  return null;
}

/**
 * Maps document lifecycle status to StatusBadge tone.
 */
export function getDocumentStatusTone(
  status: string,
): "neutral" | "running" | "waiting" | "success" | "failed" {
  const normalized = status.toUpperCase();
  if (normalized === "INDEXED") return "success";
  if (normalized === "PARSING") return "running";
  if (normalized === "PENDING") return "waiting";
  if (normalized === "FAILED") return "failed";
  return "neutral";
}

/**
 * Formats human-readable byte size strings.
 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Formats upload timestamp compactly.
 */
export function formatDateTime(isoString?: string | null): string {
  if (!isoString) return "—";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Validates an internal `returnTo` path so back navigation cannot redirect off-origin.
 */
export function sanitizeReturnToPath(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return null;
  }
  return trimmed;
}

/**
 * Builds a deep-link to `/knowledge/:documentId` preserving optional chunk highlight and return URL.
 */
export function buildDocumentInspectHref(
  documentId: string,
  options: { chunkId?: string | null; returnTo?: string | null } = {},
): string {
  const params = new URLSearchParams();
  if (options.chunkId) {
    params.set("chunkId", options.chunkId);
  }
  const safeReturn = sanitizeReturnToPath(options.returnTo);
  if (safeReturn) {
    params.set("returnTo", safeReturn);
  }
  const query = params.toString();
  return query
    ? `/knowledge/${encodeURIComponent(documentId)}?${query}`
    : `/knowledge/${encodeURIComponent(documentId)}`;
}

/**
 * Normalizes a saved preset config value into a supported `RagPreset`.
 */
export function normalizeRagPreset(raw?: unknown): RagPreset {
  if (raw === "high_precision" || raw === "high_recall" || raw === "balanced") {
    return raw;
  }
  return "balanced";
}

/**
 * Triggers a browser file download from an authenticated Blob response.
 */
export function triggerBrowserBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

/**
 * Opens an authenticated inline Blob preview in a new browser tab.
 */
export function openBrowserBlobPreview(blob: Blob): void {
  const objectUrl = URL.createObjectURL(blob);
  window.open(objectUrl, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}
