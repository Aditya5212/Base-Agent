/**
 * knowledge-search-panel.tsx
 * Scoped Hybrid RAG Search explorer (`POST /api/v1/documents/search`) for verifying retrieval isolation.
 *
 * Lets the operator inspect exact ranked chunks across `global_only`, `thread_only`,
 * `thread_with_global`, and `all_user` scopes with RRF / dense / sparse rank visibility.
 */

"use client";

import React, { useState } from "react";
import { AlertCircle, Search } from "lucide-react";

import { InfoHint } from "@/components/ui/info-hint";
import type { RecentThreadEntry } from "@/features/agents/recent-threads";
import { useSearchDocuments } from "@/lib/api/hooks";
import type { RagPreset, RetrievalScope } from "@/lib/api/types";

import { RAG_PRESETS, RETRIEVAL_SCOPES } from "./knowledge-helpers";

// ---- Constants -----------------------------------------------------------

const DEFAULT_TOP_K = 5;

// ---- Types ---------------------------------------------------------------

export interface KnowledgeSearchPanelProps {
  defaultThreadId?: string;
  recentThreads?: RecentThreadEntry[];
  onInspectDocument?: (documentId: string, chunkId?: string) => void;
}

// ---- Public API ----------------------------------------------------------

/**
 * Interactive hybrid RAG search form and ranked chunk results viewer.
 */
export function KnowledgeSearchPanel({
  defaultThreadId = "",
  recentThreads = [],
  onInspectDocument,
}: KnowledgeSearchPanelProps) {
  const searchMutation = useSearchDocuments();

  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<RetrievalScope>("global_only");
  const [threadId, setThreadId] = useState(defaultThreadId);
  const [preset, setPreset] = useState<RagPreset>("balanced");
  const [topK, setTopK] = useState(DEFAULT_TOP_K);
  const [localError, setLocalError] = useState<string | null>(null);

  const needsThread = scope === "thread_only" || scope === "thread_with_global";

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    if (!query.trim()) {
      setLocalError("Enter a search query.");
      return;
    }
    if (needsThread && !threadId.trim()) {
      setLocalError(`Scope '${scope}' requires a Thread ID.`);
      return;
    }

    try {
      await searchMutation.mutateAsync({
        query: query.trim(),
        preset,
        top_k: topK,
        scope,
        thread_id: needsThread ? threadId.trim() : undefined,
      });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Search failed.");
    }
  };

  const results = searchMutation.data?.results ?? [];

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
      <div>
        <div className="flex items-center gap-1.5">
          <h2 className="text-sm font-semibold text-slate-900">Scoped Hybrid Search Explorer</h2>
          <InfoHint
            label="About hybrid search explorer"
            description="Executes Reciprocal Rank Fusion (RRF) across pgvector semantic embeddings (dense_rank) and PostgreSQL full-text search (sparse_rank) to verify retrieval isolation."
          />
        </div>
        <p className="text-xs text-slate-500">
          Directly verify dense vector + FTS RRF chunk ranking across global and thread scopes.
        </p>
      </div>

      <form onSubmit={(e) => void handleSearch(e)} className="grid gap-3 md:grid-cols-12 md:items-end">
        <div className="md:col-span-4">
          <label htmlFor="kb-search-query" className="block text-xs font-medium text-slate-700">
            Search query
          </label>
          <input
            id="kb-search-query"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. refund policy deadline"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div className="md:col-span-2">
          <div className="flex items-center gap-1">
            <label htmlFor="kb-search-scope" className="block text-xs font-medium text-slate-700">
              Retrieval scope
            </label>
            <InfoHint
              label="Isolation filtering help"
              description="Global only searches shared docs; Thread only isolates to one chat; Thread + Global boosts active thread chunks (+0.05 RRF); All tenant searches everything you own."
            />
          </div>
          <select
            id="kb-search-scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as RetrievalScope)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          >
            {RETRIEVAL_SCOPES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        {needsThread && (
          <div className="md:col-span-2">
            <label
              htmlFor="kb-search-thread-id"
              className="block text-xs font-medium text-slate-700"
            >
              Thread ID
            </label>
            <input
              id="kb-search-thread-id"
              type="text"
              list="kb-search-thread-options"
              value={threadId}
              onChange={(e) => setThreadId(e.target.value)}
              placeholder="Thread ID..."
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
            {recentThreads.length > 0 && (
              <datalist id="kb-search-thread-options">
                {recentThreads.map((entry) => (
                  <option key={entry.threadId} value={entry.threadId}>
                    {entry.preview}
                  </option>
                ))}
              </datalist>
            )}
          </div>
        )}

        <div className="md:col-span-2">
          <div className="flex items-center gap-1">
            <label htmlFor="kb-search-preset" className="block text-xs font-medium text-slate-700">
              Preset
            </label>
            <InfoHint
              label="RRF candidate pool options"
              description="Controls the RRF candidate depth fetched from pgvector and keyword FTS before fusion."
            />
          </div>
          <select
            id="kb-search-preset"
            value={preset}
            onChange={(e) => setPreset(e.target.value as RagPreset)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          >
            {RAG_PRESETS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-end gap-2 md:col-span-2">
          <div className="w-20">
            <div className="flex items-center gap-1">
              <label htmlFor="kb-search-topk" className="block text-xs font-medium text-slate-700">
                Top K
              </label>
              <InfoHint
                label="Chunk return limit details"
                description="Maximum number of top-ranked chunks returned (1–30)."
                align="right"
              />
            </div>
            <input
              id="kb-search-topk"
              type="number"
              min={1}
              max={30}
              value={topK}
              onChange={(e) => setTopK(Number(e.target.value) || DEFAULT_TOP_K)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={searchMutation.isPending}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-indigo-600 px-3 py-2 text-xs font-medium text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{searchMutation.isPending ? "Searching..." : "Search"}</span>
          </button>
        </div>
      </form>

      {localError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900"
        >
          <AlertCircle className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
          <span>{localError}</span>
        </div>
      )}

      {searchMutation.isSuccess && (
        <div className="space-y-2.5">
          <p className="text-xs text-slate-600">
            Returned <span className="font-mono font-semibold">{searchMutation.data.total_results}</span>{" "}
            chunk(s) for <span className="font-mono">&ldquo;{searchMutation.data.query}&rdquo;</span>
          </p>

          {results.length === 0 ? (
            <div className="rounded-md border border-dashed border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-500">
              No matching chunks found in this scope.
            </div>
          ) : (
            <div className="space-y-2">
              {results.map((item, idx) => {
                const docId =
                  typeof item.metadata?.document_id === "string"
                    ? item.metadata.document_id
                    : null;
                const chunkId =
                  typeof item.metadata?.chunk_id === "string"
                    ? item.metadata.chunk_id
                    : typeof item.metadata?.id === "string"
                      ? item.metadata.id
                      : undefined;
                const metaThreadId =
                  typeof item.metadata?.thread_id === "string" ? item.metadata.thread_id : null;

                return (
                  <article
                    key={`${docId ?? item.source}-${item.chunk_index ?? idx}`}
                    className="rounded-md border border-slate-200 bg-slate-50/70 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900">{item.source}</span>
                        <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                          {metaThreadId ? `thread:${metaThreadId.slice(0, 8)}...` : "global"}
                        </span>
                        {typeof item.rrf_score === "number" && (
                          <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] text-indigo-700">
                            RRF {item.rrf_score.toFixed(4)}
                          </span>
                        )}
                      </div>

                      {docId && onInspectDocument && (
                        <button
                          type="button"
                          onClick={() => onInspectDocument(docId, chunkId)}
                          className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50"
                        >
                          Inspect document
                        </button>
                      )}
                    </div>

                    <p className="mt-2 whitespace-pre-wrap leading-relaxed text-slate-700">
                      {item.content}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
