/**
 * knowledge-library-view.tsx
 * Centralized Knowledge Base & Thread Repository workspace (/knowledge).
 *
 * Separates Global Library (`thread_id=global`), All Tenant Documents (unfiltered), and
 * Thread-scoped documents, automatically polls active PENDING/PARSING items, and opens a
 * full-screen Document & Chunk Inspector modal while preserving table state behind it.
 */

"use client";

import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Download,
  Eye,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { StatusBadge } from "@/components/layout/status-badge";
import { useLiveAnnouncer } from "@/components/providers";
import { InfoHint } from "@/components/ui/info-hint";
import { readRecentThreads, type RecentThreadEntry } from "@/features/agents/recent-threads";
import { useMockAuth } from "@/features/auth/mock-auth-context";
import { ApiError } from "@/lib/api/client";
import { downloadDocumentBlob } from "@/lib/api/endpoints";
import {
  useDeleteDocument,
  useDocumentsList,
  useKnowledgeStats,
  useReindexDocument,
  useRetryDocument,
} from "@/lib/api/hooks";

import { DocumentDetailView } from "./document-detail-view";
import {
  formatByteSize,
  formatDateTime,
  getDocumentStatusTone,
  triggerBrowserBlobDownload,
} from "./knowledge-helpers";
import { KnowledgeSearchPanel } from "./knowledge-search-panel";
import { KnowledgeUploadForm } from "./knowledge-upload-form";

// ---- Constants -----------------------------------------------------------

type InventoryTab = "global" | "all" | "thread";
const DOCUMENT_PAGE_SIZE = 50;

// ---- Public API ----------------------------------------------------------

/**
 * Renders the full-viewport Knowledge Library, upload panel, search sandbox, and modal inspector.
 */
export function KnowledgeLibraryView() {
  const { identity, isReady } = useMockAuth();
  return (
    <KnowledgeLibrarySession
      key={`${isReady ? "ready" : "boot"}:${identity.userId}`}
    />
  );
}

function KnowledgeLibrarySession() {
  const { identity, isReady } = useMockAuth();
  const { announce } = useLiveAnnouncer();

  const [activeTab, setActiveTab] = useState<InventoryTab>("all");
  const [threadFilterInput, setThreadFilterInput] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [docsOffset, setDocsOffset] = useState(0);
  const [showSearchSandbox, setShowSearchSandbox] = useState(false);
  const [inspectedDoc, setInspectedDoc] = useState<{
    documentId: string;
    chunkId?: string;
  } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [rowActionError, setRowActionError] = useState<string | null>(null);
  const [recentThreads] = useState<RecentThreadEntry[]>(() =>
    isReady ? readRecentThreads(identity.userId) : [],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const effectiveThreadQuery =
    activeTab === "global"
      ? "global"
      : activeTab === "thread"
        ? threadFilterInput.trim() || undefined
        : undefined;

  const statsQuery = useKnowledgeStats();
  const docsQuery = useDocumentsList({
    threadId: effectiveThreadQuery,
    search: debouncedSearch || undefined,
    statusFilter: statusFilter || undefined,
    limit: DOCUMENT_PAGE_SIZE,
    offset: docsOffset,
  });

  const retryMutation = useRetryDocument();
  const reindexMutation = useReindexDocument();
  const deleteMutation = useDeleteDocument();

  const handleRefreshAll = async () => {
    await Promise.all([statsQuery.refetch(), docsQuery.refetch()]);
    announce("Refreshed knowledge base inventory.");
  };

  const handleDownloadRow = async (docId: string, fileName: string) => {
    setRowActionError(null);
    try {
      const { blob, filename } = await downloadDocumentBlob(identity, docId, false);
      triggerBrowserBlobDownload(blob, filename || fileName);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Download failed.";
      setRowActionError(msg);
      announce(`Download failed: ${msg}`);
    }
  };

  const handleRetryRow = async (docId: string, fileName: string) => {
    setRowActionError(null);
    try {
      await retryMutation.mutateAsync({ documentId: docId });
      announce(`Retrying ingestion for ${fileName}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Retry failed.";
      setRowActionError(msg);
      announce(`Retry failed: ${msg}`);
    }
  };

  const handleReindexRow = async (docId: string, fileName: string) => {
    setRowActionError(null);
    try {
      await reindexMutation.mutateAsync({
        documentId: docId,
        payload: { preset: "balanced" },
      });
      announce(`Queued re-indexing for ${fileName}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Reindex failed.";
      setRowActionError(msg);
      announce(`Reindex failed: ${msg}`);
    }
  };

  const handleDeleteRow = async (docId: string, fileName: string) => {
    setRowActionError(null);
    try {
      await deleteMutation.mutateAsync(docId);
      setConfirmDeleteId(null);
      announce(`Deleted document ${fileName}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Delete failed.";
      setRowActionError(msg);
      announce(`Delete failed: ${msg}`);
    }
  };

  const docs = docsQuery.data?.documents ?? [];
  const totalDocs = docsQuery.data?.total ?? 0;
  const apiError = docsQuery.error instanceof ApiError ? docsQuery.error : null;
  const isOutage = Boolean(
    docsQuery.isError && (!apiError || apiError.isServiceOutage || apiError.status >= 400),
  );

  return (
    <AppShell
      title="Knowledge Library"
      description="Manage global documents, thread-isolated uploads, chunk inspections, and scoped hybrid search."
      breadcrumbs={[{ label: "Workspace" }, { label: "Knowledge" }]}
      fullHeight
      fluid
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSearchSandbox((prev) => !prev)}
            aria-pressed={showSearchSandbox}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium ${
              showSearchSandbox
                ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            <span>Search sandbox</span>
          </button>

          <button
            type="button"
            onClick={() => void handleRefreshAll()}
            disabled={docsQuery.isFetching || !isReady}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${docsQuery.isFetching ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
        </div>
      }
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
        {/* Stats Bar */}
        <section aria-label="Knowledge base statistics" className="grid gap-3 sm:grid-cols-4">
          <StatCard
            label="Documents"
            value={statsQuery.data ? String(statsQuery.data.total_documents) : "—"}
          />
          <StatCard
            label="Indexed Chunks"
            value={statsQuery.data ? String(statsQuery.data.total_chunks) : "—"}
          />
          <StatCard
            label="Storage Used"
            value={statsQuery.data?.formatted_storage ?? "—"}
          />
          <StatCard
            label="Indexed / Failed"
            value={
              statsQuery.data
                ? `${statsQuery.data.status_breakdown?.INDEXED ?? 0} / ${statsQuery.data.status_breakdown?.FAILED ?? 0}`
                : "—"
            }
          />
        </section>

        {/* Upload Card */}
        <KnowledgeUploadForm
          key={`${activeTab}:${threadFilterInput}`}
          defaultScope={activeTab === "thread" ? "thread" : "global"}
          defaultThreadId={activeTab === "thread" ? threadFilterInput : ""}
          recentThreads={recentThreads}
        />

        {/* Optional Scoped Search Tester */}
        {showSearchSandbox && (
          <KnowledgeSearchPanel
            defaultThreadId={threadFilterInput}
            recentThreads={recentThreads}
            onInspectDocument={(documentId, chunkId) =>
              setInspectedDoc({ documentId, chunkId })
            }
          />
        )}

        {/* Scope Tabs & Filters */}
        <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div role="tablist" aria-label="Document scope" className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: "all", label: "All documents" },
                    { id: "global", label: "Global library" },
                    { id: "thread", label: "By thread" },
                  ] as const
                ).map((tab) => {
                  const selected = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => {
                        setActiveTab(tab.id);
                        setDocsOffset(0);
                      }}
                      className={`rounded-md border px-3 py-1.5 text-xs font-medium ${
                        selected
                          ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                          : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
              <InfoHint
                label="About library scope tabs"
                description="Global library shows shared documents (thread_id=global); All tenant docs lists everything you own; By thread filters strictly to one conversation."
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeTab === "thread" && (
                <div>
                  <label htmlFor="kb-filter-thread-id" className="sr-only">
                    Filter by Thread ID
                  </label>
                  <input
                    id="kb-filter-thread-id"
                    type="text"
                    list="kb-filter-thread-list"
                    value={threadFilterInput}
                    onChange={(e) => {
                      setThreadFilterInput(e.target.value);
                      setDocsOffset(0);
                    }}
                    placeholder="Enter Thread ID..."
                    className="w-52 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                  {recentThreads.length > 0 && (
                    <datalist id="kb-filter-thread-list">
                      {recentThreads.map((entry) => (
                        <option key={entry.threadId} value={entry.threadId}>
                          {entry.preview}
                        </option>
                      ))}
                    </datalist>
                  )}
                </div>
              )}

              <div className="relative">
                <label htmlFor="kb-search-filename" className="sr-only">
                  Search documents
                </label>
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="kb-search-filename"
                  type="search"
                  value={searchInput}
                  onChange={(e) => {
                    setSearchInput(e.target.value);
                    setDocsOffset(0);
                  }}
                  placeholder="Filter filename..."
                  className="w-48 rounded-md border border-slate-300 bg-white py-1.5 pr-2.5 pl-8 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <label htmlFor="kb-status-filter" className="sr-only">
                  Status filter
                </label>
                <select
                  id="kb-status-filter"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setDocsOffset(0);
                  }}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
                >
                  <option value="">All statuses</option>
                  <option value="INDEXED">INDEXED</option>
                  <option value="PARSING">PARSING</option>
                  <option value="PENDING">PENDING</option>
                  <option value="FAILED">FAILED</option>
                </select>
                <InfoHint
                  label="About document statuses"
                  description="PENDING = queued; PARSING = splitting/embedding (auto-polled); INDEXED = ready for search & citations; FAILED = processing error (use Retry)."
                  align="right"
                />
              </div>
            </div>
          </div>

          {rowActionError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900"
            >
              <span>{rowActionError}</span>
              <button
                type="button"
                onClick={() => setRowActionError(null)}
                className="font-medium text-red-800 hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {isOutage && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-900"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
                <div>
                  <p className="font-semibold">
                    {apiError?.status === 503
                      ? "Knowledge service initializing or degraded (503)"
                      : "Failed to load knowledge documents"}
                  </p>
                  <p className="mt-0.5 text-red-800">
                    {docsQuery.error instanceof Error
                      ? docsQuery.error.message
                      : "Backend service is temporarily unavailable."}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleRefreshAll()}
                className="rounded border border-red-300 bg-white px-3 py-1.5 font-medium text-red-800 hover:bg-red-100"
              >
                Retry
              </button>
            </div>
          )}

          {(!isReady || docsQuery.isPending) && !isOutage && (
            <div aria-busy="true" aria-label="Loading documents" className="space-y-2">
              <div className="h-12 animate-pulse rounded bg-slate-100" />
              <div className="h-12 animate-pulse rounded bg-slate-100" />
            </div>
          )}

          {isReady && docsQuery.isSuccess && docs.length === 0 && (
            <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center">
              <BookOpen className="mx-auto h-7 w-7 text-slate-400" aria-hidden="true" />
              <p className="mt-2 text-sm font-semibold text-slate-900">
                No documents found in this scope
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {activeTab === "global"
                  ? "Upload a global document above or switch to All tenant docs to inspect thread files."
                  : activeTab === "thread"
                    ? "Enter a Thread ID above or upload a thread-scoped document."
                    : "Upload your first document above to start indexing."}
              </p>
            </div>
          )}

          {isReady && docsQuery.isSuccess && docs.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase tracking-wide text-slate-600">
                  <tr>
                    <th scope="col" className="px-4 py-2.5">
                      Document
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      Scope
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      Size / Created
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {docs.map((doc) => {
                    const isDeleting = confirmDeleteId === doc.id;
                    return (
                      <React.Fragment key={doc.id}>
                        <tr className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 align-top">
                            <button
                              type="button"
                              onClick={() => setInspectedDoc({ documentId: doc.id })}
                              className="text-left text-sm font-medium text-slate-900 hover:text-indigo-700 hover:underline"
                            >
                              {doc.file_name}
                            </button>
                            <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                              {doc.id}
                            </p>
                            {doc.error_message && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-red-700">
                                <span>{doc.error_message}</span>
                                <button
                                  type="button"
                                  onClick={() => void handleRetryRow(doc.id, doc.file_name)}
                                  disabled={retryMutation.isPending}
                                  className="inline-flex items-center gap-1 rounded border border-red-300 bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-800 hover:bg-red-100"
                                >
                                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                  <span>Retry</span>
                                </button>
                              </div>
                            )}
                          </td>

                          <td className="px-4 py-3 align-top">
                            <span className="inline-block rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                              {doc.thread_id
                                ? `Thread ${doc.thread_id.slice(0, 8)}...`
                                : "Global"}
                            </span>
                          </td>

                          <td className="px-4 py-3 align-top">
                            <StatusBadge
                              tone={getDocumentStatusTone(doc.status)}
                              label={doc.status}
                              icon={doc.status === "PARSING" ? "spinner" : undefined}
                            />
                          </td>

                          <td className="whitespace-nowrap px-4 py-3 align-top font-mono text-slate-600">
                            <div>{formatByteSize(doc.file_size)}</div>
                            <div className="text-[11px] text-slate-400">
                              {formatDateTime(doc.created_at)}
                            </div>
                          </td>

                          <td className="whitespace-nowrap px-4 py-3 text-right align-top">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setInspectedDoc({ documentId: doc.id })}
                                className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-1 font-medium text-indigo-700 hover:bg-indigo-100"
                              >
                                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Inspect</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDownloadRow(doc.id, doc.file_name)}
                                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-50"
                              >
                                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Download</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleReindexRow(doc.id, doc.file_name)}
                                disabled={reindexMutation.isPending}
                                className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                              >
                                Reindex
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmDeleteId(isDeleting ? null : doc.id)
                                }
                                aria-label={`Delete ${doc.file_name}`}
                                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Delete</span>
                              </button>
                            </div>
                          </td>
                        </tr>

                        {isDeleting && (
                          <tr className="bg-red-50">
                            <td colSpan={5} className="px-4 py-2.5 text-right text-xs text-red-900">
                              <span className="mr-3">
                                Permanently delete <strong>{doc.file_name}</strong> and its vectors?
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleDeleteRow(doc.id, doc.file_name)}
                                disabled={deleteMutation.isPending}
                                className="mr-2 rounded bg-red-600 px-2.5 py-1 font-medium text-white hover:bg-red-700 disabled:opacity-50"
                              >
                                {deleteMutation.isPending ? "Deleting..." : "Confirm delete"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                              >
                                Cancel
                              </button>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2 text-[11px] text-slate-500">
                <span>
                  Showing {docsOffset + 1}–{docsOffset + docs.length} of {totalDocs} matching
                  document(s)
                </span>
                {totalDocs > DOCUMENT_PAGE_SIZE && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={docsOffset === 0}
                      onClick={() =>
                        setDocsOffset((prev) => Math.max(0, prev - DOCUMENT_PAGE_SIZE))
                      }
                      className="rounded border border-slate-300 bg-white px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={docsOffset + DOCUMENT_PAGE_SIZE >= totalDocs}
                      onClick={() => setDocsOffset((prev) => prev + DOCUMENT_PAGE_SIZE)}
                      className="rounded border border-slate-300 bg-white px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Full-Screen Document & Chunk Inspector Modal */}
      {inspectedDoc && (
        <DocumentDetailView
          documentId={inspectedDoc.documentId}
          highlightedChunkId={inspectedDoc.chunkId ?? null}
          variant="modal"
          onClose={() => setInspectedDoc(null)}
          onDeleted={() => setInspectedDoc(null)}
        />
      )}
    </AppShell>
  );
}

// ---- Internal helpers ----------------------------------------------------

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 font-mono text-lg font-semibold text-slate-900">{value}</p>
    </div>
  );
}
