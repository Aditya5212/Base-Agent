/**
 * document-detail-view.tsx
 * Full-screen Document & Chunk Inspector supporting both modal overlay and /knowledge/:id page modes.
 *
 * Highlights a cited `chunkId` when opened from Playground RAG citations, refreshes expired
 * signed download URLs cleanly, and supports Retry, Reindex, Download, and Delete.
 */

"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileText,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { StatusBadge } from "@/components/layout/status-badge";
import { useLiveAnnouncer } from "@/components/providers";
import { InfoHint } from "@/components/ui/info-hint";
import { useMockAuth } from "@/features/auth/mock-auth-context";
import { downloadDocumentBlob } from "@/lib/api/endpoints";
import {
  useDeleteDocument,
  useDocumentChunks,
  useDocumentDetail,
  useReindexDocument,
  useRetryDocument,
} from "@/lib/api/hooks";
import type { RagPreset } from "@/lib/api/types";

import {
  buildDocumentInspectHref,
  formatDateTime,
  getDocumentStatusTone,
  normalizeRagPreset,
  openBrowserBlobPreview,
  RAG_PRESETS,
  sanitizeReturnToPath,
  triggerBrowserBlobDownload,
} from "./knowledge-helpers";

// ---- Constants -----------------------------------------------------------

const CHUNK_PAGE_SIZE = 50;

// ---- Types ---------------------------------------------------------------

export interface DocumentDetailViewProps {
  documentId: string;
  highlightedChunkId?: string | null;
  returnTo?: string | null;
  variant?: "page" | "modal";
  onClose?: () => void;
  onDeleted?: () => void;
}

// ---- Public API ----------------------------------------------------------

/**
 * Renders the Document & Chunk Inspector as either a full-screen modal or standalone page.
 */
export function DocumentDetailView({
  documentId,
  highlightedChunkId = null,
  returnTo = null,
  variant = "page",
  onClose,
  onDeleted,
}: DocumentDetailViewProps) {
  const safeReturnTo = sanitizeReturnToPath(returnTo);

  useEffect(() => {
    if (variant !== "modal" || !onClose) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [variant, onClose]);

  const content = (
    <DocumentInspectorBody
      documentId={documentId}
      highlightedChunkId={highlightedChunkId}
      safeReturnTo={safeReturnTo}
      isModal={variant === "modal"}
      onClose={onClose}
      onDeleted={onDeleted}
    />
  );

  if (variant === "modal") {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Document inspector"
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-2 sm:p-5"
      >
        <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
          {content}
        </div>
      </div>
    );
  }

  return (
    <AppShell
      title="Document Inspector"
      breadcrumbs={[
        { label: "Workspace" },
        { label: "Knowledge", href: "/knowledge" },
        { label: documentId.slice(0, 8) + "..." },
      ]}
      fullHeight
      fluid
      actions={
        safeReturnTo ? (
          <Link
            href={safeReturnTo}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to conversation</span>
          </Link>
        ) : (
          <Link
            href="/knowledge"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Knowledge</span>
          </Link>
        )
      }
    >
      {content}
    </AppShell>
  );
}

// ---- Internal helpers ----------------------------------------------------

function DocumentInspectorBody({
  documentId,
  highlightedChunkId,
  safeReturnTo,
  isModal,
  onClose,
  onDeleted,
}: {
  documentId: string;
  highlightedChunkId: string | null;
  safeReturnTo: string | null;
  isModal: boolean;
  onClose?: () => void;
  onDeleted?: () => void;
}) {
  const router = useRouter();
  const { identity } = useMockAuth();
  const { announce } = useLiveAnnouncer();

  const [chunkOffset, setChunkOffset] = useState(0);
  const [chunkFilter, setChunkFilter] = useState("");
  const [reindexPresetOverride, setReindexPresetOverride] = useState<RagPreset | null>(null);
  const [reindexGraphOverride, setReindexGraphOverride] = useState<boolean | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const detailQuery = useDocumentDetail(documentId);
  const chunksQuery = useDocumentChunks(documentId, {
    limit: CHUNK_PAGE_SIZE,
    offset: chunkOffset,
    enabled: Boolean(detailQuery.data),
  });

  const reindexMutation = useReindexDocument();
  const retryMutation = useRetryDocument();
  const deleteMutation = useDeleteDocument();
  const highlightedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (highlightedChunkId && highlightedRef.current?.scrollIntoView) {
      highlightedRef.current.scrollIntoView({ block: "center" });
    }
  }, [highlightedChunkId, chunksQuery.data?.chunks]);

  const doc = detailQuery.data;
  const docPresetConfig = normalizeRagPreset(doc?.indexing_config?.preset);
  const docGraphConfig = Boolean(doc?.indexing_config?.index_graph);
  const reindexPreset = reindexPresetOverride ?? docPresetConfig;
  const reindexIndexGraph = reindexGraphOverride ?? docGraphConfig;
  const providerStatusEntries = Object.entries(doc?.provider_status ?? {});

  const handleDownload = async () => {
    if (!doc || isDownloading) return;
    setActionError(null);
    setIsDownloading(true);
    try {
      const { blob, filename } = await downloadDocumentBlob(identity, doc.id, false);
      triggerBrowserBlobDownload(blob, filename || doc.file_name);
      announce(`Downloaded ${doc.file_name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Download failed.";
      setActionError(msg);
      announce(`Download failed: ${msg}`);
    } finally {
      setIsDownloading(false);
    }
  };

  const handlePreview = async () => {
    if (!doc || isPreviewing) return;
    setActionError(null);
    setIsPreviewing(true);
    try {
      const { blob } = await downloadDocumentBlob(identity, doc.id, true);
      openBrowserBlobPreview(blob);
      announce(`Opened inline preview for ${doc.file_name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Preview failed.";
      setActionError(msg);
      announce(`Preview failed: ${msg}`);
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleRetry = async () => {
    if (!doc) return;
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await retryMutation.mutateAsync({
        documentId: doc.id,
        payload: {
          preset: reindexPreset,
          index_graph: reindexIndexGraph,
        },
      });
      setActionSuccess(`Retrying ingestion (${res.status}).`);
      announce(`Retrying document ${doc.file_name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Retry failed.";
      setActionError(msg);
      announce(`Retry failed: ${msg}`);
    }
  };

  const handleReindex = async () => {
    if (!doc) return;
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await reindexMutation.mutateAsync({
        documentId: doc.id,
        payload: {
          preset: reindexPreset,
          index_graph: reindexIndexGraph,
        },
      });
      setActionSuccess(
        `Re-indexing queued with preset '${res.preset}'${reindexIndexGraph ? " + LightRAG graph" : ""}.`,
      );
      announce(`Queued reindex for ${doc.file_name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Reindex failed.";
      setActionError(msg);
      announce(`Reindex failed: ${msg}`);
    }
  };

  const handleDelete = async () => {
    if (!doc) return;
    setActionError(null);
    try {
      await deleteMutation.mutateAsync(doc.id);
      announce(`Deleted document ${doc.file_name}.`);
      if (onDeleted) {
        onDeleted();
      } else if (safeReturnTo) {
        router.push(safeReturnTo);
      } else {
        router.push("/knowledge");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Delete failed.";
      setActionError(msg);
      announce(`Delete failed: ${msg}`);
    }
  };

  const allChunks = chunksQuery.data?.chunks ?? [];
  const filteredChunks = chunkFilter.trim()
    ? allChunks.filter(
        (chunk) =>
          chunk.content.toLowerCase().includes(chunkFilter.trim().toLowerCase()) ||
          (chunk.section_header ?? "").toLowerCase().includes(chunkFilter.trim().toLowerCase()),
      )
    : allChunks;
  const totalChunks = chunksQuery.data?.total_chunks ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-white">
      {/* Top Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <FileText className="h-5 w-5 shrink-0 text-indigo-600" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-slate-900">
              {doc?.file_name || "Loading document..."}
            </h2>
            <p className="truncate font-mono text-[11px] text-slate-500">{documentId}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {doc && (
            <>
              <button
                type="button"
                onClick={() => void detailQuery.refetch()}
                disabled={detailQuery.isFetching}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${detailQuery.isFetching ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                <span>Refresh URL &amp; status</span>
              </button>

              <button
                type="button"
                onClick={() => void handlePreview()}
                disabled={isPreviewing}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isPreviewing ? "Opening..." : "Preview"}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleDownload()}
                disabled={isDownloading}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isDownloading ? "Downloading..." : "Download"}</span>
              </button>
            </>
          )}

          {isModal && (
            <>
              <Link
                href={buildDocumentInspectHref(documentId, {
                  chunkId: highlightedChunkId,
                  returnTo: safeReturnTo,
                })}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Open standalone</span>
              </Link>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close document inspector"
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  <span>Close</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
        {detailQuery.isPending && (
          <div aria-busy="true" className="space-y-3">
            <div className="h-20 animate-pulse rounded-lg bg-slate-100" />
            <div className="h-48 animate-pulse rounded-lg bg-slate-100" />
          </div>
        )}

        {detailQuery.isError && (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-900"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
              <span>
                {detailQuery.error instanceof Error
                  ? detailQuery.error.message
                  : "Failed to load document details."}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void detailQuery.refetch()}
              className="rounded border border-red-300 bg-white px-2.5 py-1 font-medium text-red-800 hover:bg-red-100"
            >
              Retry
            </button>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-900"
          >
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="rounded px-2 py-0.5 font-medium text-red-800 hover:bg-red-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {actionSuccess && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-900"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
            <span>{actionSuccess}</span>
          </div>
        )}

        {doc && (
          <>
            {/* Metadata & Controls Card */}
            <section className="space-y-4 rounded-lg border border-slate-200 bg-slate-50/70 p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    tone={getDocumentStatusTone(doc.status)}
                    label={doc.status}
                    icon={doc.status === "PARSING" ? "spinner" : undefined}
                  />
                  <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-slate-700">
                    {doc.thread_id ? `Thread: ${doc.thread_id}` : "Global Library"}
                  </span>
                  <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-slate-700">
                    {doc.formatted_size}
                  </span>
                  <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-slate-700">
                    {doc.chunks_count} chunk(s)
                  </span>
                  <span className="text-slate-500">Uploaded {formatDateTime(doc.created_at)}</span>
                </div>

                {doc.download_url && (
                  <a
                    href={doc.download_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-indigo-700 hover:underline"
                  >
                    <span>Signed R2 link</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>

              {(providerStatusEntries.length > 0 || Object.keys(doc.indexing_config ?? {}).length > 0) && (
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-200/80 pt-2.5 text-[11px] text-slate-600">
                  <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                    <span>Indexing config &amp; engines:</span>
                    <InfoHint
                      label="About indexing engines"
                      description="Shows active chunk preset, whether LightRAG graph extraction ran, and individual provider statuses (hybrid pgvector+FTS vs optional lightrag)."
                    />
                  </span>
                  <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono">
                    preset: {docPresetConfig}
                  </span>
                  <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono">
                    graph: {docGraphConfig ? "enabled" : "off"}
                  </span>
                  {providerStatusEntries.map(([provider, providerState]) => (
                    <span
                      key={provider}
                      className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-mono text-indigo-800"
                    >
                      {provider}: {String(providerState)}
                    </span>
                  ))}
                </div>
              )}

              {doc.error_message && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-900">
                  <span>Error: {doc.error_message}</span>
                  <button
                    type="button"
                    onClick={() => void handleRetry()}
                    disabled={retryMutation.isPending}
                    className="inline-flex items-center gap-1 rounded border border-red-300 bg-white px-2.5 py-1 font-medium text-red-800 hover:bg-red-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{retryMutation.isPending ? "Retrying..." : "Retry"}</span>
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="detail-reindex-preset" className="font-medium text-slate-700">
                    Reindex preset:
                  </label>
                  <select
                    id="detail-reindex-preset"
                    value={reindexPreset}
                    onChange={(e) => setReindexPresetOverride(e.target.value as RagPreset)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                  >
                    {RAG_PRESETS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <div className="inline-flex items-center gap-1">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={reindexIndexGraph}
                        onChange={(e) => setReindexGraphOverride(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                      />
                      <span>Graph index</span>
                    </label>
                    <InfoHint
                      label="About reindex graph option"
                      description="Enable to extract LightRAG knowledge graph entities & relations during re-indexing, or uncheck to purge graph data and keep hybrid vector + keyword search only."
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleReindex()}
                    disabled={reindexMutation.isPending}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{reindexMutation.isPending ? "Re-indexing..." : "Reindex"}</span>
                  </button>
                  <InfoHint
                    label="About reindexing"
                    description="Downloads the stored source file from R2, clears previous chunks, and re-chunks + re-embeds in the background with the selected preset and graph option."
                  />
                </div>

                {!confirmDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Delete document</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleDelete()}
                      disabled={deleteMutation.isPending}
                      className="rounded bg-red-600 px-2.5 py-1 font-medium text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      {deleteMutation.isPending ? "Deleting..." : "Confirm delete"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </section>

            {/* Chunk Inspector */}
            <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Indexed Chunks ({totalChunks})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Inspect section headings, token counts, and raw indexed chunk text.
                  </p>
                </div>

                <div className="relative w-full sm:w-64">
                  <label htmlFor="chunk-filter-input" className="sr-only">
                    Filter loaded chunks
                  </label>
                  <Search
                    className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    id="chunk-filter-input"
                    type="search"
                    value={chunkFilter}
                    onChange={(e) => setChunkFilter(e.target.value)}
                    placeholder="Filter chunks..."
                    className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              {chunksQuery.isPending && (
                <div className="h-24 animate-pulse rounded bg-slate-100" />
              )}

              {chunksQuery.isSuccess && filteredChunks.length === 0 && (
                <p className="rounded-md border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                  {totalChunks === 0
                    ? "No chunks indexed yet."
                    : "No chunks match the current filter on this page."}
                </p>
              )}

              <div className="space-y-2.5">
                {filteredChunks.map((chunk) => {
                  const isHighlighted =
                    Boolean(highlightedChunkId) && chunk.id === highlightedChunkId;

                  return (
                    <article
                      key={chunk.id}
                      ref={isHighlighted ? highlightedRef : undefined}
                      className={`rounded-md border p-3 text-xs ${
                        isHighlighted
                          ? "border-indigo-400 bg-indigo-50/70 ring-2 ring-indigo-500/30"
                          : "border-slate-200 bg-slate-50/60"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono font-semibold text-slate-800">
                            Chunk #{chunk.chunk_index}
                          </span>
                          {chunk.section_header && (
                            <span className="font-medium text-indigo-700">
                              {chunk.section_header}
                            </span>
                          )}
                          {isHighlighted && (
                            <StatusBadge tone="running" label="Cited source" icon="clock" />
                          )}
                        </div>
                        <span className="font-mono text-slate-500">
                          {chunk.token_count} tokens
                        </span>
                      </div>

                      <pre className="mt-2 whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-800">
                        {chunk.content}
                      </pre>
                    </article>
                  );
                })}
              </div>

              {totalChunks > CHUNK_PAGE_SIZE && (
                <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-xs text-slate-600">
                  <span>
                    Showing {chunkOffset + 1}–
                    {Math.min(chunkOffset + CHUNK_PAGE_SIZE, totalChunks)} of {totalChunks}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={chunkOffset === 0}
                      onClick={() =>
                        setChunkOffset((prev) => Math.max(0, prev - CHUNK_PAGE_SIZE))
                      }
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={chunkOffset + CHUNK_PAGE_SIZE >= totalChunks}
                      onClick={() => setChunkOffset((prev) => prev + CHUNK_PAGE_SIZE)}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
