"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Bot,
  Copy,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { StatusBadge } from "@/components/layout/status-badge";
import { useLiveAnnouncer } from "@/components/providers";
import { useMockAuth } from "@/features/auth/mock-auth-context";
import { ApiError } from "@/lib/api/client";
import {
  useAgentsList,
  useCapabilities,
  useCloneAgent,
  useDeleteAgent,
  useSetDefaultAgent,
} from "@/lib/api/hooks";

const PAGE_SIZE = 20;

function formatTimestamp(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AgentsView() {
  const { identity, isReady } = useMockAuth();
  const { announce } = useLiveAnnouncer();
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cloningAgentId, setCloningAgentId] = useState<string | null>(null);
  const [cloneName, setCloneName] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const agentsQuery = useAgentsList({
    page,
    pageSize: PAGE_SIZE,
    search: debouncedSearch || undefined,
  });
  const capabilitiesQuery = useCapabilities();
  const cloneMutation = useCloneAgent();
  const setDefaultMutation = useSetDefaultAgent();
  const deleteMutation = useDeleteAgent();

  const handleCloneSubmit = async (agentId: string) => {
    setActionError(null);
    try {
      const cloned = await cloneMutation.mutateAsync({
        agentId,
        payload: cloneName.trim() ? { name: cloneName.trim() } : {},
      });
      setCloningAgentId(null);
      setCloneName("");
      announce(`Cloned agent as ${cloned.name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to clone agent.";
      setActionError(msg);
      announce(`Clone failed: ${msg}`);
    }
  };

  const handleSetDefault = async (agentId: string, name: string) => {
    setActionError(null);
    try {
      await setDefaultMutation.mutateAsync(agentId);
      announce(`${name} is now the default agent.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to set default agent.";
      setActionError(msg);
      announce(`Set default failed: ${msg}`);
    }
  };

  const handleConfirmDelete = async (agentId: string, name: string) => {
    setActionError(null);
    try {
      await deleteMutation.mutateAsync(agentId);
      setConfirmDeleteId(null);
      announce(`Deleted agent ${name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to delete agent.";
      setActionError(msg);
      announce(`Delete failed: ${msg}`);
    }
  };

  const handleRetry = async () => {
    const result = await agentsQuery.refetch();
    if (result.isSuccess) {
      announce(`Loaded ${result.data.total} agents for ${identity.userId}.`);
    } else if (result.error instanceof Error) {
      announce(`Could not load agents: ${result.error.message}`);
    }
  };

  const apiError = agentsQuery.error instanceof ApiError ? agentsQuery.error : null;
  const isOutage = Boolean(
    agentsQuery.isError && (!apiError || apiError.isServiceOutage || apiError.status >= 400),
  );
  const items = agentsQuery.data?.items ?? [];
  const total = agentsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <AppShell
      title="Agents"
      description="Inspect configured agents for the active development tenant."
      breadcrumbs={[{ label: "Workspace" }, { label: "Agents" }]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRetry}
            disabled={agentsQuery.isFetching || !isReady}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 shadow-xs hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
          >
            <RefreshCw
              className={`h-4 w-4 ${agentsQuery.isFetching ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
          <Link
            href="/agents/new"
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white shadow-xs hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New agent</span>
          </Link>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Toolbar */}
        <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-sm">
            <label htmlFor="agent-search-input" className="sr-only">
              Search agents
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              id="agent-search-input"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search agents by name or description..."
              className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>Tenant:</span>
            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-slate-800">
              {identity.userId}
            </span>
            {capabilitiesQuery.data && (
              <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-700">
                Providers: {capabilitiesQuery.data.knowledge_providers.join(", ")}
              </span>
            )}
          </div>
        </div>

        {/* Service Outage / Degraded State — strictly distinct from empty list */}
        {isOutage && (
          <section
            role="alert"
            aria-label="Backend connection issue"
            className="rounded-lg border border-red-200 bg-red-50 p-5 text-red-900"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-3">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" aria-hidden="true" />
                <div>
                  <h2 className="text-sm font-semibold">
                    {apiError?.status === 503
                      ? "Backend initializing or degraded (HTTP 503)"
                      : apiError?.status === 0
                        ? "Cannot reach Base Agent API"
                        : `Failed to load agents (HTTP ${apiError?.status ?? "error"})`}
                  </h2>
                  <p className="mt-1 text-sm text-red-800">
                    {agentsQuery.error instanceof Error
                      ? agentsQuery.error.message
                      : "The backend service is temporarily unavailable."}
                  </p>
                  <p className="mt-2 text-xs text-red-700">
                    No cached empty state was assumed. Verify the FastAPI process is running and retry.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleRetry}
                disabled={agentsQuery.isFetching}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-red-300 bg-white px-3.5 py-2 text-sm font-medium text-red-800 shadow-xs hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
              >
                <RefreshCw
                  className={`h-4 w-4 ${agentsQuery.isFetching ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                <span>Retry</span>
              </button>
            </div>
          </section>
        )}

        {/* Loading State */}
        {(!isReady || agentsQuery.isPending) && !isOutage && (
          <section
            aria-busy="true"
            aria-label="Loading agents"
            className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
          >
            {[0, 1, 2].map((row) => (
              <div key={row} className="flex items-center justify-between p-4">
                <div className="space-y-2">
                  <div className="h-4 w-44 animate-pulse rounded bg-slate-200" />
                  <div className="h-3 w-72 animate-pulse rounded bg-slate-100" />
                </div>
                <div className="h-5 w-24 animate-pulse rounded-full bg-slate-100" />
              </div>
            ))}
          </section>
        )}

        {/* Empty State (First-use or Filtered) */}
        {isReady && agentsQuery.isSuccess && items.length === 0 && (
          <section className="rounded-lg border border-dashed border-slate-300 bg-white p-10 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-600">
              <Bot className="h-5 w-5" aria-hidden="true" />
            </div>
            {debouncedSearch ? (
              <>
                <h2 className="mt-3 text-sm font-semibold text-slate-900">
                  No agents match &ldquo;{debouncedSearch}&rdquo;
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Try another search phrase or clear the filter to view all agents for{" "}
                  <span className="font-mono">{identity.userId}</span>.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput("");
                    setDebouncedSearch("");
                  }}
                  className="mt-4 inline-flex items-center rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                >
                  Clear search
                </button>
              </>
            ) : (
              <>
                <h2 className="mt-3 text-sm font-semibold text-slate-900">
                  No agents found for <span className="font-mono">{identity.userId}</span>
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  This workspace tenant has not provisioned any agents yet. You can provision the
                  demo user and default agent from Settings, or switch to another seeded tenant.
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <Link
                    href="/agents/new"
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>New agent</span>
                  </Link>
                  <Link
                    href="/settings/profile"
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                  >
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    <span>Open Settings &amp; Profile</span>
                  </Link>
                </div>
              </>
            )}
          </section>
        )}

        {actionError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
              <span>{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="rounded px-2 py-1 text-xs font-medium text-red-800 hover:bg-red-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Populated Agent Table */}
        {isReady && agentsQuery.isSuccess && items.length > 0 && (
          <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  <tr>
                    <th scope="col" className="px-4 py-3">
                      Agent
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Model
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Updated
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {items.map((agent) => {
                    const modelId = agent.config?.model?.model_id || "default";
                    const isCloningThis = cloningAgentId === agent.id;
                    const isDeletingThis = confirmDeleteId === agent.id;
                    const isBusy =
                      cloneMutation.isPending ||
                      setDefaultMutation.isPending ||
                      deleteMutation.isPending;

                    return (
                      <React.Fragment key={agent.id}>
                        <tr className="hover:bg-slate-50/70">
                          <td className="px-4 py-3.5 align-top">
                            <Link
                              href={`/agents/${agent.id}`}
                              className="font-medium text-slate-900 hover:text-indigo-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                            >
                              {agent.name}
                            </Link>
                            <p className="mt-0.5 line-clamp-2 max-w-xl text-xs text-slate-600">
                              {agent.description || "No description provided."}
                            </p>
                            <p className="mt-1 font-mono text-[11px] text-slate-400">
                              {agent.id}
                            </p>
                          </td>
                          <td className="px-4 py-3.5 align-top">
                            <span className="inline-block rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-xs text-slate-800">
                              {modelId}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 align-top">
                            <div className="flex flex-wrap gap-1.5">
                              {agent.is_default && <StatusBadge tone="running" label="Default" icon="clock" />}
                              {agent.is_published ? (
                                <StatusBadge tone="success" label="Published" />
                              ) : (
                                <StatusBadge tone="neutral" label="Draft" />
                              )}
                              <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-xs text-slate-600">
                                v{agent.version}
                              </span>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 align-top font-mono text-xs text-slate-600">
                            {formatTimestamp(agent.updated_at)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right align-top">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <Link
                                href={`/agents/${agent.id}/playground`}
                                className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                              >
                                <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Test agent</span>
                              </Link>
                              <Link
                                href={`/agents/${agent.id}`}
                                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                              >
                                Edit
                              </Link>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  setCloningAgentId(isCloningThis ? null : agent.id);
                                  setCloneName(`${agent.name} (Copy)`);
                                }}
                                aria-label={`Clone ${agent.name}`}
                                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                              >
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Clone</span>
                              </button>
                              {!agent.is_default && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleSetDefault(agent.id, agent.name)}
                                  aria-label={`Set ${agent.name} as default`}
                                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                                >
                                  <Star className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Set default</span>
                                </button>
                              )}
                              {!agent.is_default && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setCloningAgentId(null);
                                    setConfirmDeleteId(isDeletingThis ? null : agent.id);
                                  }}
                                  aria-label={`Delete ${agent.name}`}
                                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Delete</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {isCloningThis && (
                          <tr className="bg-slate-50">
                            <td colSpan={5} className="px-4 py-3">
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void handleCloneSubmit(agent.id);
                                }}
                                className="flex flex-wrap items-center justify-end gap-2"
                              >
                                <label
                                  htmlFor={`clone-name-${agent.id}`}
                                  className="text-xs font-medium text-slate-700"
                                >
                                  Clone name:
                                </label>
                                <input
                                  id={`clone-name-${agent.id}`}
                                  type="text"
                                  value={cloneName}
                                  onChange={(e) => setCloneName(e.target.value)}
                                  className="w-64 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                                />
                                <button
                                  type="submit"
                                  disabled={isBusy}
                                  className="rounded bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                                >
                                  {cloneMutation.isPending ? "Cloning..." : "Confirm clone"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setCloningAgentId(null)}
                                  className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                                >
                                  Cancel
                                </button>
                              </form>
                            </td>
                          </tr>
                        )}

                        {isDeletingThis && (
                          <tr className="bg-red-50">
                            <td colSpan={5} className="px-4 py-3">
                              <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-red-900">
                                <span>
                                  Permanently delete <strong className="font-semibold">{agent.name}</strong>?
                                </span>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleConfirmDelete(agent.id, agent.name)}
                                  className="rounded bg-red-600 px-2.5 py-1 font-medium text-white hover:bg-red-700 disabled:opacity-50"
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
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {total > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
                <span>
                  Page {page} of {totalPages} ({total} total)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </section>
        )}
      </div>
    </AppShell>
  );
}
