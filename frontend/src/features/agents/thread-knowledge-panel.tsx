/**
 * thread-knowledge-panel.tsx
 * Playground right-drawer tab with separated Documents, Media/Images, and Citations views.
 *
 * Allows users to:
 * 1. Upload/index documents strictly into this thread or pick indexed Global/Library docs into thread context.
 * 2. Browse thread-uploaded media AND global uploaded user images in a completely separate gallery to attach to prompts.
 * 3. Inspect retrieved `[Source N]` citations from the latest assistant turn.
 */

"use client";

import React, { useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  FileUp,
  Globe,
  Image as ImageIcon,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";

import { StatusBadge } from "@/components/layout/status-badge";
import { useLiveAnnouncer } from "@/components/providers";
import { InfoHint } from "@/components/ui/info-hint";
import {
  buildDocumentInspectHref,
  formatByteSize,
  getDocumentStatusTone,
  RAG_PRESETS,
  validateDocumentFile,
} from "@/features/knowledge/knowledge-helpers";
import {
  useDeleteDocument,
  useDocumentsList,
  useRetryDocument,
  useThreadAssets,
  useUploadDocument,
  useUserAssets,
} from "@/lib/api/hooks";
import type {
  DocumentItemResponse,
  RagPreset,
  RetrievedSourceItem,
  ThreadAssetItem,
} from "@/lib/api/types";

// ---- Constants -----------------------------------------------------------

type DrawerSectionTab = "all" | "documents" | "media" | "sources";

const THREAD_DOCS_LIMIT = 50; // Upper bound for single-thread document drawer listing
const GLOBAL_DOCS_LIMIT = 50; // Caps global indexed document registry fetch size
const GLOBAL_MEDIA_LIMIT = 60; // Caps cross-thread image gallery items fetched in drawer

// ---- Types ---------------------------------------------------------------

export interface ThreadKnowledgePanelProps {
  agentId: string;
  threadId: string;
  sources: RetrievedSourceItem[];
  selectedImageRefs: string[];
  selectedDocumentIds: string[];
  onToggleImageAsset: (asset: ThreadAssetItem) => void;
  onToggleSelectDocument: (doc: DocumentItemResponse) => void;
  onThreadActivity?: (label: string) => void;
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
  selectedDocumentIds,
  onToggleImageAsset,
  onToggleSelectDocument,
  onThreadActivity,
  onClose,
}: ThreadKnowledgePanelProps) {
  const { announce } = useLiveAnnouncer();

  const docsQuery = useDocumentsList({ threadId, limit: THREAD_DOCS_LIMIT, offset: 0 });
  const registryDocsQuery = useDocumentsList({
    statusFilter: "INDEXED",
    limit: GLOBAL_DOCS_LIMIT,
    offset: 0,
  });
  const assetsQuery = useThreadAssets(threadId);
  const globalImagesQuery = useUserAssets({ assetType: "image", limit: GLOBAL_MEDIA_LIMIT });

  const uploadDocMutation = useUploadDocument();
  const retryDocMutation = useRetryDocument();
  const deleteDocMutation = useDeleteDocument();

  const docInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<DrawerSectionTab>("all");
  const [docPreset, setDocPreset] = useState<RagPreset>("balanced");
  const [indexGraph, setIndexGraph] = useState(false);
  const [registryDocFilter, setRegistryDocFilter] = useState("");
  const [mediaFilter, setMediaFilter] = useState("");
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);

  const returnPath = `/agents/${agentId}/playground/${threadId}`;

  const threadDocs = useMemo(
    () => docsQuery.data?.documents ?? [],
    [docsQuery.data?.documents],
  );
  const allIndexedDocs = useMemo(
    () => registryDocsQuery.data?.documents ?? [],
    [registryDocsQuery.data?.documents],
  );
  const threadAssets = useMemo(() => assetsQuery.data ?? [], [assetsQuery.data]);
  const allUserImages = useMemo(() => globalImagesQuery.data ?? [], [globalImagesQuery.data]);

  const threadDocIds = useMemo(() => new Set(threadDocs.map((d) => d.id)), [threadDocs]);
  const selectedDocIdSet = useMemo(() => new Set(selectedDocumentIds), [selectedDocumentIds]);

  const selectedRegistryDocs = useMemo(
    () =>
      allIndexedDocs.filter(
        (doc) => !threadDocIds.has(doc.id) && selectedDocIdSet.has(doc.id),
      ),
    [allIndexedDocs, threadDocIds, selectedDocIdSet],
  );

  const availableRegistryDocs = useMemo(() => {
    const query = registryDocFilter.trim().toLowerCase();
    return allIndexedDocs.filter((doc) => {
      if (threadDocIds.has(doc.id)) {
        return false;
      }
      if (!query) {
        return true;
      }
      return doc.file_name.toLowerCase().includes(query);
    });
  }, [allIndexedDocs, threadDocIds, registryDocFilter]);

  const threadAssetIds = useMemo(() => new Set(threadAssets.map((a) => a.id)), [threadAssets]);
  const globalGalleryImages = useMemo(() => {
    const query = mediaFilter.trim().toLowerCase();
    return allUserImages.filter((asset) => {
      if (threadAssetIds.has(asset.id)) {
        return false;
      }
      if (!query) {
        return true;
      }
      return asset.file_name.toLowerCase().includes(query);
    });
  }, [allUserImages, threadAssetIds, mediaFilter]);

  const isAssetSelected = (asset: ThreadAssetItem): boolean => {
    const candidates = [asset.r2_key, asset.presigned_url].filter(
      (val): val is string => Boolean(val && val.trim()),
    );
    return candidates.some((val) => selectedImageRefs.includes(val));
  };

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
      setPanelNotice(`Indexed "${res.file_name}" (${res.status}) for this thread.`);
      onThreadActivity?.(`Document: ${res.file_name}`);
      announce(`Queued thread document ${res.file_name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not upload thread document.";
      setPanelError(msg);
      announce(`Thread document upload failed: ${msg}`);
    } finally {
      if (docInputRef.current) {
        docInputRef.current.value = "";
      }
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

  const docsBadgeCount = threadDocs.length + selectedRegistryDocs.length;
  const mediaBadgeCount = threadAssets.length + globalGalleryImages.length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-3.5 py-2.5">
        <div className="min-w-0">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
            Knowledge &amp; Assets
          </h2>
          <p className="truncate text-[11px] text-slate-500">
            Separated documents, images &amp; citations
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

      {/* Separated Section Switcher */}
      <div
        role="tablist"
        aria-label="Knowledge drawer sections"
        className="grid shrink-0 grid-cols-4 gap-1 border-b border-slate-200 bg-slate-50 p-1.5 text-[11px] font-medium"
      >
        {(
          [
            { id: "all", label: "All" },
            { id: "documents", label: `Docs (${docsBadgeCount})` },
            { id: "media", label: `Images (${mediaBadgeCount})` },
            { id: "sources", label: `Cited (${sources.length})` },
          ] as const
        ).map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`rounded px-1.5 py-1 text-center transition-colors ${
                isActive
                  ? "bg-white text-indigo-700 shadow-2xs ring-1 ring-slate-200"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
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

        {/* Section 1: Documents (Strictly separated from Images & Media) */}
        {(activeTab === "all" || activeTab === "documents") && (
          <section
            aria-label="Documents section"
            className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/40 p-3"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
                <h3 className="font-semibold text-slate-900">
                  Documents ({docsBadgeCount})
                </h3>
                <InfoHint
                  label="About thread document indexing"
                  description="Upload new files to this chat's isolated RAG index, or select documents from your Global & Library Registry to include them in this thread's context."
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  void docsQuery.refetch();
                  void registryDocsQuery.refetch();
                }}
                disabled={docsQuery.isFetching || registryDocsQuery.isFetching}
                aria-label="Refresh thread documents"
                className="rounded p-1 text-slate-500 hover:bg-slate-200/70"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    docsQuery.isFetching || registryDocsQuery.isFetching ? "animate-spin" : ""
                  }`}
                  aria-hidden="true"
                />
              </button>
            </div>

            {/* Index for this chat upload widget */}
            <div className="space-y-2 rounded-md border border-slate-200 bg-white p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-700">Index for this chat (up to 25 MB)</span>
                <label htmlFor="thread-doc-upload-input" className="sr-only">
                  Document (RAG indexed, up to 25 MB)
                </label>
                <input
                  ref={docInputRef}
                  id="thread-doc-upload-input"
                  type="file"
                  disabled={uploadDocMutation.isPending}
                  onChange={(e) => void handleIndexDocument(e.target.files?.[0] ?? null)}
                  className="sr-only"
                />
                <button
                  type="button"
                  disabled={uploadDocMutation.isPending}
                  onClick={() => docInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
                >
                  <FileUp className="h-3 w-3" aria-hidden="true" />
                  <span>{uploadDocMutation.isPending ? "Uploading..." : "Upload document"}</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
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

                <div className="inline-flex items-center gap-1">
                  <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-700">
                    <input
                      type="checkbox"
                      checked={indexGraph}
                      onChange={(e) => setIndexGraph(e.target.checked)}
                      className="h-3 w-3 rounded border-slate-300 text-indigo-600"
                    />
                    <span>Graph</span>
                  </label>
                  <InfoHint
                    label="About thread graph indexing"
                    description="Also build a thread-isolated LightRAG knowledge graph for multi-hop reasoning (adds LLM extraction time)."
                    align="right"
                  />
                </div>
              </div>
            </div>

            {/* Thread-scoped + Added Global Context Docs */}
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Active in this thread ({docsBadgeCount})
              </p>

              {threadDocs.length === 0 && selectedRegistryDocs.length === 0 ? (
                <p className="rounded border border-dashed border-slate-200 bg-white px-2.5 py-2 text-[11px] text-slate-400">
                  No documents uploaded or added to this thread yet.
                </p>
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

                  {selectedRegistryDocs.map((doc) => (
                    <div
                      key={`selected-${doc.id}`}
                      className="rounded border border-indigo-200 bg-indigo-50/40 p-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <Link
                          href={buildDocumentInspectHref(doc.id, { returnTo: returnPath })}
                          className="flex min-w-0 items-center gap-1.5 font-medium text-indigo-950 hover:text-indigo-700 hover:underline"
                        >
                          <Globe className="h-3.5 w-3.5 shrink-0 text-indigo-600" aria-hidden="true" />
                          <span className="truncate">{doc.file_name}</span>
                        </Link>
                        <span className="shrink-0 rounded border border-indigo-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                          Added to context
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                        <span className="font-mono">{formatByteSize(doc.file_size)}</span>
                        <button
                          type="button"
                          onClick={() => onToggleSelectDocument(doc)}
                          aria-label={`Remove ${doc.file_name} from thread context`}
                          className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-red-700"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                          <span>Detach</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Global & Library Registry Picker */}
            <div className="space-y-2 border-t border-slate-200 pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Global &amp; Library Registry
                </p>
                <span className="text-[11px] text-slate-400">
                  {availableRegistryDocs.length} available
                </span>
              </div>

              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-2 left-2 h-3.5 w-3.5 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={registryDocFilter}
                  onChange={(e) => setRegistryDocFilter(e.target.value)}
                  aria-label="Filter registry documents"
                  placeholder="Filter indexed documents..."
                  className="w-full rounded border border-slate-300 bg-white py-1 pr-2.5 pl-7 text-[11px] text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              {registryDocsQuery.isError ? (
                <p className="text-[11px] text-slate-400">Global document registry unavailable.</p>
              ) : availableRegistryDocs.length === 0 ? (
                <p className="text-[11px] text-slate-400">
                  No additional indexed documents match your filter.
                </p>
              ) : (
                <div className="max-h-48 space-y-1.5 overflow-y-auto pr-0.5">
                  {availableRegistryDocs.map((doc) => {
                    const isAdded = selectedDocIdSet.has(doc.id);
                    return (
                      <div
                        key={doc.id}
                        className={`flex items-center justify-between gap-2 rounded border p-2 ${
                          isAdded
                            ? "border-indigo-300 bg-indigo-50/50"
                            : "border-slate-200 bg-white"
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <Link
                            href={buildDocumentInspectHref(doc.id, { returnTo: returnPath })}
                            className="block truncate font-medium text-slate-900 hover:text-indigo-700 hover:underline"
                          >
                            {doc.file_name}
                          </Link>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
                            <span className="rounded bg-slate-100 px-1 py-0.25 font-medium text-slate-600">
                              {doc.thread_id ? "Other thread" : "Global"}
                            </span>
                            <span className="font-mono">{formatByteSize(doc.file_size)}</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => onToggleSelectDocument(doc)}
                          aria-pressed={isAdded}
                          className={`inline-flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                            isAdded
                              ? "border-indigo-300 bg-indigo-600 text-white hover:bg-indigo-700"
                              : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                          }`}
                        >
                          {isAdded ? (
                            <>
                              <Check className="h-3 w-3" aria-hidden="true" />
                              <span>Added</span>
                            </>
                          ) : (
                            <>
                              <Plus className="h-3 w-3" aria-hidden="true" />
                              <span>Add to thread</span>
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Section 2: Images & Media (Strictly separated from Documents) */}
        {(activeTab === "all" || activeTab === "media") && (
          <section
            aria-label="Images and media section"
            className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/40 p-3"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <ImageIcon className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                <h3 className="font-semibold text-slate-900">
                  Thread Media ({threadAssets.length})
                </h3>
                <InfoHint
                  label="About thread media gallery"
                  description="Shows photos uploaded in this chat plus images from your Global Media Registry. Click Use in prompt to include any image in your next message."
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  void assetsQuery.refetch();
                  void globalImagesQuery.refetch();
                }}
                disabled={assetsQuery.isFetching || globalImagesQuery.isFetching}
                aria-label="Refresh thread attachments"
                className="rounded p-1 text-slate-500 hover:bg-slate-200/70"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    assetsQuery.isFetching || globalImagesQuery.isFetching ? "animate-spin" : ""
                  }`}
                  aria-hidden="true"
                />
              </button>
            </div>

            {threadAssets.length === 0 ? (
              <p className="rounded border border-dashed border-slate-200 bg-white px-3 py-2.5 text-[11px] text-slate-500">
                No media uploaded in this thread yet. Use the{" "}
                <span className="font-semibold">+</span> button in the chat bar to upload images or
                pick from Global Images below.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2">
                {threadAssets.map((asset) => {
                  const isImage = asset.asset_type === "image";
                  const canAttach = Boolean(asset.r2_key || asset.presigned_url);
                  const isSelected = isAssetSelected(asset);

                  return (
                    <div
                      key={asset.id}
                      className={`rounded-md border p-2 ${
                        isSelected
                          ? "border-emerald-300 bg-emerald-50/40"
                          : "border-slate-200 bg-white"
                      }`}
                    >
                      {isImage && asset.presigned_url && (
                        <div className="mb-2 overflow-hidden rounded border border-slate-200 bg-slate-100">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={asset.presigned_url}
                            alt={asset.file_name}
                            className="h-24 w-full object-cover"
                          />
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <ImageIcon
                            className="h-3.5 w-3.5 shrink-0 text-slate-400"
                            aria-hidden="true"
                          />
                          <span className="truncate font-medium text-slate-800">
                            {asset.file_name}
                          </span>
                        </div>
                        <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                          {asset.asset_type}
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span className="font-mono">{formatByteSize(asset.file_size)}</span>

                        <div className="flex items-center gap-2">
                          {isImage && canAttach && (
                            <button
                              type="button"
                              onClick={() => onToggleImageAsset(asset)}
                              aria-pressed={isSelected}
                              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-medium transition-colors ${
                                isSelected
                                  ? "border-emerald-300 bg-emerald-600 text-white"
                                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                              }`}
                            >
                              {isSelected ? (
                                <>
                                  <Check className="h-3 w-3" aria-hidden="true" />
                                  <span>Attached</span>
                                </>
                              ) : (
                                <>
                                  <Plus className="h-3 w-3" aria-hidden="true" />
                                  <span>Use in prompt</span>
                                </>
                              )}
                            </button>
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

            {/* Global Images Registry */}
            <div className="space-y-2 border-t border-slate-200 pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Global Images Registry
                </p>
                <span className="text-[11px] text-slate-400">
                  {globalGalleryImages.length} available
                </span>
              </div>

              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-2 left-2 h-3.5 w-3.5 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={mediaFilter}
                  onChange={(e) => setMediaFilter(e.target.value)}
                  aria-label="Filter global images"
                  placeholder="Filter uploaded images..."
                  className="w-full rounded border border-slate-300 bg-white py-1 pr-2.5 pl-7 text-[11px] text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              {globalImagesQuery.isError ? (
                <p className="text-[11px] text-slate-400">Global image registry unavailable.</p>
              ) : globalGalleryImages.length === 0 ? (
                <p className="text-[11px] text-slate-400">
                  No additional uploaded images across your other threads.
                </p>
              ) : (
                <div className="grid max-h-60 grid-cols-2 gap-2 overflow-y-auto pr-0.5">
                  {globalGalleryImages.map((asset) => {
                    const isSelected = isAssetSelected(asset);
                    const canAttach = Boolean(asset.r2_key || asset.presigned_url);
                    return (
                      <div
                        key={asset.id}
                        className={`flex flex-col justify-between rounded border p-1.5 ${
                          isSelected
                            ? "border-emerald-300 bg-emerald-50/40"
                            : "border-slate-200 bg-white"
                        }`}
                      >
                        <div>
                          {asset.presigned_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={asset.presigned_url}
                              alt={asset.file_name}
                              className="h-16 w-full rounded border border-slate-100 object-cover"
                            />
                          ) : (
                            <div className="flex h-16 w-full items-center justify-center rounded bg-slate-100 text-slate-400">
                              <ImageIcon className="h-4 w-4" aria-hidden="true" />
                            </div>
                          )}
                          <p
                            title={asset.file_name}
                            className="mt-1 truncate text-[11px] font-medium text-slate-800"
                          >
                            {asset.file_name}
                          </p>
                        </div>

                        {canAttach && (
                          <button
                            type="button"
                            onClick={() => onToggleImageAsset(asset)}
                            aria-pressed={isSelected}
                            className={`mt-1.5 inline-flex w-full items-center justify-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                              isSelected
                                ? "border-emerald-300 bg-emerald-600 text-white"
                                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                            }`}
                          >
                            {isSelected ? (
                              <>
                                <Check className="h-2.5 w-2.5" aria-hidden="true" />
                                <span>Selected</span>
                              </>
                            ) : (
                              <>
                                <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                                <span>Select image</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Section 3: Retrieved Sources / Citations */}
        {(activeTab === "all" || activeTab === "sources") && (
          <section
            aria-label="Cited sources section"
            className="space-y-2 rounded-lg border border-slate-200 bg-white p-3"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
                <h3 className="font-semibold text-slate-800">
                  Cited Sources ({sources.length})
                </h3>
                <InfoHint
                  label="About cited sources"
                  description="Chunks retrieved by RAG for the latest assistant turn. Click Inspect chunk to jump straight to that exact chunk inside Document Detail."
                />
              </div>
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
        )}
      </div>
    </div>
  );
}
