/**
 * thread-knowledge-panel.tsx
 * Playground right-drawer tab for thread-scoped indexed documents, media assets, and citations.
 *
 * Keeps "Index for this chat" (`POST /documents/upload` with `thread_id`) strictly separate from
 * "Attach file" (`POST /chat/{thread_id}/assets`), polls ingestion progress, refreshes expired
 * signed URLs, and renders cited chunks (linking to Document Detail when `document_id` exists).
 */

"use client";

import React, { useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  FileText,
  FileUp,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";

import { StatusBadge } from "@/components/layout/status-badge";
import { useLiveAnnouncer } from "@/components/providers";
import {
  buildDocumentInspectHref,
  formatByteSize,
  getDocumentStatusTone,
  RAG_PRESETS,
  validateDocumentFile,
  validateThreadAssetFile,
} from "@/features/knowledge/knowledge-helpers";
import {
  useDeleteDocument,
  useDocumentsList,
  useRetryDocument,
  useThreadAssets,
  useUploadDocument,
  useUploadThreadAsset,
} from "@/lib/api/hooks";
import type { RagPreset, RetrievedSourceItem } from "@/lib/api/types";

// ---- Types ---------------------------------------------------------------

export interface ThreadKnowledgePanelProps {
  agentId: string;
  threadId: string;
  sources: RetrievedSourceItem[];
  selectedImageRefs: string[];
  onToggleImageRef: (refValue: string) => void;
  onClose: () => void;
}

// ---- Public API ----------------------------------------------------------

/**
 * Renders the Knowledge, Media Attachments, and Retrieved Citations drawer for one thread.
 */
export function ThreadKnowledgePanel({
  agentId,
  threadId,
  sources,
  selectedImageRefs,
  onToggleImageRef,
  onClose,
}: ThreadKnowledgePanelProps) {
  const { announce } = useLiveAnnouncer();

  const docsQuery = useDocumentsList({ threadId, limit: 50, offset: 0 });
  const assetsQuery = useThreadAssets(threadId);
  const uploadDocMutation = useUploadDocument();
  const uploadAssetMutation = useUploadThreadAsset(threadId);
  const retryDocMutation = useRetryDocument();
  const deleteDocMutation = useDeleteDocument();

  const docInputRef = useRef<HTMLInputElement | null>(null);
  const assetInputRef = useRef<HTMLInputElement | null>(null);

  const [docPreset, setDocPreset] = useState<RagPreset>("balanced");
  const [indexGraph, setIndexGraph] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);

  const returnPath = `/agents/${agentId}/playground/${threadId}`;

  const handleIndexDocument = async (file: File | null) => {
    setPanelError(null);
    setPanelNotice(null);
    const errMsg = validateDocumentFile(file);
    if (errMsg) {
      setPanelError(errMsg);
      return;
    }

    try {
      const res = await uploadDocMutation.mutateAsync({
        file: file as File,
        threadId,
        preset: docPreset,
        indexGraph,
      });
      if (docInputRef.current) {
        docInputRef.current.value = "";
      }
      setPanelNotice(`Indexed "${res.file_name}" (${res.status}) for this thread.`);
      announce(`Queued thread document ${res.file_name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not upload thread document.";
      setPanelError(msg);
      announce(`Thread document upload failed: ${msg}`);
    }
  };

  const handleAttachAsset = async (file: File | null) => {
    setPanelError(null);
    setPanelNotice(null);
    const errMsg = validateThreadAssetFile(file);
    if (errMsg) {
      setPanelError(errMsg);
      return;
    }

    try {
      const res = await uploadAssetMutation.mutateAsync(file as File);
      if (assetInputRef.current) {
        assetInputRef.current.value = "";
      }
      setPanelNotice(`Attached "${res.file_name}" (${res.asset_type}).`);
      announce(`Attached ${res.file_name} to thread.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not attach media file.";
      setPanelError(msg);
      announce(`Thread attachment failed: ${msg}`);
    }
  };

  const handleRetryDoc = async (docId: string, fileName: string) => {
    setPanelError(null);
    try {
      await retryDocMutation.mutateAsync({ documentId: docId });
      announce(`Retrying ingestion for ${fileName}.`);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : "Retry failed.");
    }
  };

  const handleDeleteDoc = async (docId: string, fileName: string) => {
    setPanelError(null);
    try {
      await deleteDocMutation.mutateAsync(docId);
      announce(`Removed thread document ${fileName}.`);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : "Delete failed.");
    }
  };

  const threadDocs = docsQuery.data?.documents ?? [];
  const threadAssets = assetsQuery.data ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-3.5 py-2.5">
        <div className="min-w-0">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
            Knowledge &amp; Assets
          </h2>
          <p className="truncate text-[11px] text-slate-500">
            Thread-isolated index, media &amp; citations
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Link
            href="/knowledge"
            title="Open Knowledge Library"
            aria-label="Open Knowledge Library"
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close knowledge and assets panel"
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
        {panelError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded border border-red-200 bg-red-50 p-2.5 text-red-900"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" aria-hidden="true" />
            <span>{panelError}</span>
          </div>
        )}

        {panelNotice && (
          <div
            role="status"
            className="flex items-start gap-2 rounded border border-emerald-200 bg-emerald-50 p-2.5 text-emerald-900"
          >
            <CheckCircle2
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600"
              aria-hidden="true"
            />
            <span>{panelNotice}</span>
          </div>
        )}

        {/* 1. Retrieved Sources / Citations */}
        <section className="space-y-2 border-b border-slate-100 pb-3">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-slate-800">
              Cited Sources ({sources.length})
            </h3>
          </div>

          {sources.length === 0 ? (
            <p className="text-[11px] text-slate-400">
              Enable Use RAG and send a turn to inspect cited document chunks here.
            </p>
          ) : (
            <div className="space-y-2">
              {sources.map((src, idx) => {
                const docId =
                  typeof src.document_id === "string" && src.document_id.trim()
                    ? src.document_id.trim()
                    : null;
                const chunkId =
                  typeof src.chunk_id === "string" && src.chunk_id.trim()
                    ? src.chunk_id.trim()
                    : null;

                return (
                  <article
                    key={`${docId ?? src.filename ?? "src"}-${chunkId ?? idx}`}
                    className="rounded-md border border-slate-200 bg-slate-50/70 p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-medium text-slate-900">
                        [{src.source_id ?? idx + 1}] {src.filename || "Source document"}
                      </span>
                      {docId && (
                        <Link
                          href={buildDocumentInspectHref(docId, {
                            chunkId,
                            returnTo: returnPath,
                          })}
                          className="inline-flex items-center gap-1 font-medium text-indigo-700 hover:underline"
                        >
                          <span>Inspect chunk</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      )}
                    </div>
                    {src.section && (
                      <p className="mt-0.5 font-mono text-[11px] text-indigo-700">
                        Section: {src.section}
                      </p>
                    )}
                    <p className="mt-1.5 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-700">
                      {src.content || src.preview || "No passage preview returned."}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* 2. Thread-Indexed Documents */}
        <section className="space-y-2.5 border-b border-slate-100 pb-3">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-slate-800">Index for this chat</h3>
            <button
              type="button"
              onClick={() => void docsQuery.refetch()}
              disabled={docsQuery.isFetching}
              aria-label="Refresh thread documents"
              className="rounded p-1 text-slate-500 hover:bg-slate-100"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${docsQuery.isFetching ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-2.5">
            <label htmlFor="thread-doc-upload-input" className="block font-medium text-slate-700">
              Document (RAG indexed, up to 25 MB)
            </label>
            <input
              ref={docInputRef}
              id="thread-doc-upload-input"
              type="file"
              disabled={uploadDocMutation.isPending}
              onChange={(e) => void handleIndexDocument(e.target.files?.[0] ?? null)}
              className="block w-full text-[11px] text-slate-700 file:mr-2 file:rounded file:border-0 file:bg-indigo-600 file:px-2.5 file:py-1 file:text-[11px] file:font-medium file:text-white hover:file:bg-indigo-700"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <select
                aria-label="Thread document preset"
                value={docPreset}
                onChange={(e) => setDocPreset(e.target.value as RagPreset)}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-800"
              >
                {RAG_PRESETS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-700">
                <input
                  type="checkbox"
                  checked={indexGraph}
                  onChange={(e) => setIndexGraph(e.target.checked)}
                  className="h-3 w-3 rounded border-slate-300 text-indigo-600"
                />
                <span>Graph</span>
              </label>

              {uploadDocMutation.isPending && (
                <span className="inline-flex items-center gap-1 text-[11px] text-indigo-700">
                  <FileUp className="h-3 w-3" aria-hidden="true" />
                  <span>Uploading...</span>
                </span>
              )}
            </div>
          </div>

          {threadDocs.length === 0 ? (
            <p className="text-[11px] text-slate-400">No documents indexed in this thread yet.</p>
          ) : (
            <div className="space-y-1.5">
              {threadDocs.map((doc) => (
                <div
                  key={doc.id}
                  className="rounded border border-slate-200 bg-white p-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      href={buildDocumentInspectHref(doc.id, { returnTo: returnPath })}
                      className="flex min-w-0 items-center gap-1.5 font-medium text-slate-900 hover:text-indigo-700 hover:underline"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                      <span className="truncate">{doc.file_name}</span>
                    </Link>
                    <StatusBadge
                      tone={getDocumentStatusTone(doc.status)}
                      label={doc.status}
                      icon={doc.status === "PARSING" ? "spinner" : undefined}
                    />
                  </div>

                  {doc.error_message && (
                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-red-700">
                      <span className="truncate">{doc.error_message}</span>
                      <button
                        type="button"
                        onClick={() => void handleRetryDoc(doc.id, doc.file_name)}
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-red-300 bg-red-50 px-1.5 py-0.5 font-medium text-red-800 hover:bg-red-100"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    </div>
                  )}

                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                    <span className="font-mono">{formatByteSize(doc.file_size)}</span>
                    <button
                      type="button"
                      onClick={() => void handleDeleteDoc(doc.id, doc.file_name)}
                      aria-label={`Delete thread document ${doc.file_name}`}
                      className="inline-flex items-center gap-1 text-slate-500 hover:text-red-700"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 3. Thread Media Attachments */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-slate-800">Attach file (Media)</h3>
            <button
              type="button"
              onClick={() => void assetsQuery.refetch()}
              disabled={assetsQuery.isFetching}
              aria-label="Refresh thread attachments"
              className="rounded p-1 text-slate-500 hover:bg-slate-100"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${assetsQuery.isFetching ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="space-y-1.5 rounded-md border border-slate-200 bg-slate-50 p-2.5">
            <label htmlFor="thread-asset-upload-input" className="block font-medium text-slate-700">
              Media or file attachment (up to 10 MB, not indexed)
            </label>
            <input
              ref={assetInputRef}
              id="thread-asset-upload-input"
              type="file"
              disabled={uploadAssetMutation.isPending}
              onChange={(e) => void handleAttachAsset(e.target.files?.[0] ?? null)}
              className="block w-full text-[11px] text-slate-700 file:mr-2 file:rounded file:border-0 file:bg-white file:px-2.5 file:py-1 file:text-[11px] file:font-medium file:text-slate-700 file:ring-1 file:ring-slate-300 hover:file:bg-slate-100"
            />
            {uploadAssetMutation.isPending && (
              <p className="inline-flex items-center gap-1 text-[11px] text-indigo-700">
                <Paperclip className="h-3 w-3" aria-hidden="true" />
                <span>Attaching...</span>
              </p>
            )}
          </div>

          {threadAssets.length === 0 ? (
            <p className="text-[11px] text-slate-400">No media files attached to this thread.</p>
          ) : (
            <div className="space-y-1.5">
              {threadAssets.map((asset) => {
                const refValue = asset.presigned_url || "";
                const isImage = asset.asset_type === "image";
                const isSelected = Boolean(refValue) && selectedImageRefs.includes(refValue);

                return (
                  <div
                    key={asset.id}
                    className="rounded border border-slate-200 bg-white p-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-slate-800">{asset.file_name}</span>
                      <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                        {asset.asset_type}
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="font-mono">{formatByteSize(asset.file_size)}</span>

                      <div className="flex items-center gap-2">
                        {isImage && refValue && (
                          <label className="inline-flex cursor-pointer items-center gap-1 text-slate-700">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => onToggleImageRef(refValue)}
                              className="h-3 w-3 rounded border-slate-300 text-indigo-600"
                            />
                            <span>Include in turn</span>
                          </label>
                        )}
                        {asset.presigned_url && (
                          <a
                            href={asset.presigned_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-0.5 font-medium text-indigo-700 hover:underline"
                          >
                            <span>Open</span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
