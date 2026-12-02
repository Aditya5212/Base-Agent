/**
 * playground-view.tsx
 * Full-viewport VS Code-style Agent Playground with collapsible left panels and Markdown/KaTeX chat.
 *
 * Uses `AppShell` in fullHeight + fluid mode so only the transcript and side panels scroll
 * internally while keeping the composer pinned. The left activity strip toggles between
 * "Recent on this device" threads and the inline Configure Agent side panel.
 */

"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  BookOpen,
  Bot,
  ExternalLink,
  History,
  MessageSquarePlus,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Trash2,
  User,
  Wrench,
  X,
} from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { StatusBadge } from "@/components/layout/status-badge";
import { useLiveAnnouncer } from "@/components/providers";
import { useMockAuth } from "@/features/auth/mock-auth-context";
import {
  buildDocumentInspectHref,
  RAG_PRESETS,
  RETRIEVAL_MODES,
} from "@/features/knowledge/knowledge-helpers";
import { fetchThreadHistory } from "@/lib/api/endpoints";
import {
  queryKeys,
  useAgent,
  useDeleteThread,
  useSendChat,
  useThreadHistory,
} from "@/lib/api/hooks";
import type {
  ChatMessage,
  RagPreset,
  RetrievalMode,
  RetrievedSourceItem,
} from "@/lib/api/types";

import { ConfigureAgentPanel } from "./configure-agent-panel";
import { MarkdownMessage } from "./markdown-message";
import {
  readRecentThreads,
  recordRecentThread,
  removeRecentThread,
  type RecentThreadEntry,
} from "./recent-threads";
import { streamChatMessage } from "./sse-decoder";
import { ThreadKnowledgePanel } from "./thread-knowledge-panel";

// ---- Constants -----------------------------------------------------------

type TransportMode = "stream" | "sync";
type RightPanelKind = "threads" | "configure" | "knowledge" | null;

const BOTTOM_PIN_THRESHOLD_PX = 80;

// ---- Types ---------------------------------------------------------------

export interface PlaygroundViewProps {
  agentId: string;
  threadId: string;
}

interface PendingTurnState {
  userMessage: string;
  assistantText: string;
  reasoningText: string;
  modelLabel: string | null;
  baseMessageCount: number;
  isFinalizing?: boolean;
}

// ---- Public API ----------------------------------------------------------

/**
 * Renders the Agent Playground keyed by `(isReady, tenant, agentId, threadId)` so thread or
 * tenant switches reset local turn state cleanly and abort any in-flight stream.
 */
export function PlaygroundView({ agentId, threadId }: PlaygroundViewProps) {
  const { identity, isReady } = useMockAuth();

  return (
    <PlaygroundSession
      key={`${isReady}:${identity.userId}:${agentId}:${threadId}`}
      agentId={agentId}
      threadId={threadId}
    />
  );
}

// ---- Internal helpers ----------------------------------------------------

function PlaygroundSession({ agentId, threadId }: PlaygroundViewProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { identity, isReady } = useMockAuth();
  const { announce } = useLiveAnnouncer();

  const [isStreaming, setIsStreaming] = useState(false);
  const [isSyncingInterrupted, setIsSyncingInterrupted] = useState(false);
  const [pendingTurn, setPendingTurn] = useState<PendingTurnState | null>(null);
  const agentQuery = useAgent(agentId);
  const historyQuery = useThreadHistory(threadId, {
    paused: Boolean(pendingTurn && !pendingTurn.isFinalizing),
  });
  const sendChatMutation = useSendChat();
  const deleteThreadMutation = useDeleteThread();
  const [draftInput, setDraftInput] = useState("");
  const [transportMode, setTransportMode] = useState<TransportMode>("stream");
  const [useRag, setUseRag] = useState(false);
  const [ragPreset, setRagPreset] = useState<RagPreset>("balanced");
  const [retrievalMode, setRetrievalMode] = useState<RetrievalMode>("hybrid");
  const [selectedImageRefs, setSelectedImageRefs] = useState<string[]>([]);
  const [latestSources, setLatestSources] = useState<RetrievedSourceItem[]>([]);
  const [turnError, setTurnError] = useState<string | null>(null);
  const [clearThreadFailed, setClearThreadFailed] = useState(false);
  const [confirmClearThread, setConfirmClearThread] = useState(false);
  const [activeSidePanel, setActiveSidePanel] = useState<RightPanelKind>("threads");
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [recentThreads, setRecentThreads] = useState<RecentThreadEntry[]>(() =>
    isReady ? readRecentThreads(identity.userId, agentId) : [],
  );

  const streamAbortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const isPinnedToBottomRef = useRef(true);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      inFlightRef.current = false;
    };
  }, []);

  const persistedMessages = historyQuery.data?.messages ?? [];
  const visibleMessages = persistedMessages.filter((msg) => {
    if (msg.role === "ai" && !msg.content.trim()) {
      return false;
    }
    return true;
  });

  useEffect(() => {
    if (!pendingTurn?.isFinalizing) {
      return;
    }
    // Clear pending state right after persisted history catches up (or 1500ms fallback if nothing persisted).
    const delayMs = visibleMessages.length >= pendingTurn.baseMessageCount + 2 ? 0 : 1500;
    const timer = window.setTimeout(() => {
      setPendingTurn((prev) => (prev?.isFinalizing ? null : prev));
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [pendingTurn, visibleMessages.length]);

  useEffect(() => {
    const el = transcriptRef.current;
    if (!el || !isPinnedToBottomRef.current) {
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [
    visibleMessages.length,
    pendingTurn?.assistantText,
    pendingTurn?.reasoningText,
    pendingTurn?.userMessage,
  ]);

  const handleTranscriptScroll = () => {
    const el = transcriptRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const pinned = distanceFromBottom <= BOTTOM_PIN_THRESHOLD_PX;
    isPinnedToBottomRef.current = pinned;
    setShowJumpToBottom(!pinned);
  };

  const scrollToLatest = () => {
    const el = transcriptRef.current;
    if (!el) return;
    isPinnedToBottomRef.current = true;
    setShowJumpToBottom(false);
    el.scrollTop = el.scrollHeight;
  };

  const toggleSidePanel = (panel: Exclude<RightPanelKind, null>) => {
    setActiveSidePanel((prev) => (prev === panel ? null : panel));
  };

  const handleToggleImageRef = (refValue: string) => {
    setSelectedImageRefs((prev) =>
      prev.includes(refValue) ? prev.filter((item) => item !== refValue) : [...prev, refValue],
    );
  };

  const isSending =
    isStreaming || sendChatMutation.isPending || isSyncingInterrupted;

  const handleNewChat = () => {
    if (isSending) {
      return;
    }
    const nextThreadId = generateThreadId();
    router.push(`/agents/${agentId}/playground/${nextThreadId}`);
  };

  const handleClearThread = async () => {
    if (isSending || deleteThreadMutation.isPending) {
      return;
    }
    setTurnError(null);
    setClearThreadFailed(false);
    try {
      await deleteThreadMutation.mutateAsync(threadId);
      removeRecentThread(identity.userId, threadId);
      setRecentThreads(readRecentThreads(identity.userId, agentId));
      setLatestSources([]);
      setConfirmClearThread(false);
      await historyQuery.refetch();
      announce("Cleared thread conversation history.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not clear thread memory.";
      // Keep the thread available for retry if external cleanup or lock acquisition failed (409/502).
      setClearThreadFailed(true);
      setTurnError(msg);
      announce(`Clear thread failed: ${msg}`);
    }
  };

  const commitCompletedTurnHistory = async () => {
    try {
      const freshHistory = await fetchThreadHistory(identity, threadId);
      queryClient.setQueryData(
        queryKeys.threadHistory(identity.userId, threadId),
        freshHistory,
      );
    } catch {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.threadHistory(identity.userId, threadId),
      });
    }
  };

  const handleSend = async () => {
    const trimmed = draftInput.trim();
    if (!trimmed || inFlightRef.current || !isReady) {
      return;
    }

    inFlightRef.current = true;
    isPinnedToBottomRef.current = true;
    setShowJumpToBottom(false);
    setTurnError(null);
    setClearThreadFailed(false);

    const requestBody = {
      agent_id: agentId,
      thread_id: threadId,
      user_id: identity.userId,
      message: trimmed,
      use_rag: useRag,
      rag_preset: useRag ? ragPreset : undefined,
      retrieval_mode: useRag ? retrievalMode : undefined,
      images: selectedImageRefs.length > 0 ? selectedImageRefs : undefined,
    };

    const baseMessageCount = visibleMessages.length;

    if (transportMode === "sync") {
      setPendingTurn({
        userMessage: trimmed,
        assistantText: "",
        reasoningText: "",
        modelLabel: agentQuery.data?.config?.model?.model_id ?? null,
        baseMessageCount,
      });
      setDraftInput("");

      try {
        const result = await sendChatMutation.mutateAsync(requestBody);
        setPendingTurn((prev) =>
          prev
            ? {
                ...prev,
                assistantText: result.response,
                modelLabel: result.model,
                isFinalizing: true,
              }
            : prev,
        );
        setLatestSources(Array.isArray(result.sources) ? (result.sources as RetrievedSourceItem[]) : []);
        setSelectedImageRefs([]);
        recordRecentThread(identity.userId, {
          threadId,
          agentId,
          preview: trimmed,
        });
        setRecentThreads(readRecentThreads(identity.userId, agentId));
        await commitCompletedTurnHistory();
        announce(`Reply received from ${result.model}.`);
      } catch (err) {
        setDraftInput(trimmed);
        setPendingTurn(null);
        const msg = err instanceof Error ? err.message : "Failed to send message.";
        setTurnError(msg);
        announce(`Message failed: ${msg}`);
      } finally {
        inFlightRef.current = false;
      }
      return;
    }

    const abortController = new AbortController();
    streamAbortRef.current = abortController;
    setIsStreaming(true);
    setDraftInput("");
    setPendingTurn({
      userMessage: trimmed,
      assistantText: "",
      reasoningText: "",
      modelLabel: agentQuery.data?.config?.model?.model_id ?? null,
      baseMessageCount,
    });

    let completedNormally = false;
    try {
      const endEvent = await streamChatMessage(
        identity,
        requestBody,
        {
          onReasoning(evt) {
            setPendingTurn((prev) =>
              prev ? { ...prev, reasoningText: prev.reasoningText + evt.delta } : prev,
            );
          },
          onToken(evt) {
            setPendingTurn((prev) =>
              prev ? { ...prev, assistantText: prev.assistantText + evt.delta } : prev,
            );
          },
          onEnd(evt) {
            setPendingTurn((prev) =>
              prev
                ? {
                    ...prev,
                    assistantText: evt.response || prev.assistantText,
                    modelLabel: evt.model || prev.modelLabel,
                    isFinalizing: true,
                  }
                : prev,
            );
          },
        },
        { signal: abortController.signal },
      );

      completedNormally = true;
      setLatestSources(
        Array.isArray(endEvent.sources) ? (endEvent.sources as RetrievedSourceItem[]) : [],
      );
      setSelectedImageRefs([]);
      recordRecentThread(identity.userId, {
        threadId,
        agentId,
        preview: trimmed,
      });
      setRecentThreads(readRecentThreads(identity.userId, agentId));
      await commitCompletedTurnHistory();
      announce(`Reply completed using ${endEvent.model || "configured model"}.`);
    } catch (err) {
      if (!abortController.signal.aborted && !completedNormally) {
        setIsSyncingInterrupted(true);
        try {
          await historyQuery.refetch();
        } finally {
          setIsSyncingInterrupted(false);
        }
        setDraftInput(trimmed);
        setPendingTurn(null);
        const msg = err instanceof Error ? err.message : "Streaming chat failed.";
        setTurnError(
          `${msg} Thread history was refreshed from the server—check above before resending.`,
        );
        announce(`Chat stream failed: ${msg}`);
      }
    } finally {
      if (streamAbortRef.current === abortController) {
        streamAbortRef.current = null;
      }
      setIsStreaming(false);
      inFlightRef.current = false;
    }
  };

  const turnCommitted = Boolean(
    pendingTurn?.isFinalizing &&
      visibleMessages.length >= pendingTurn.baseMessageCount + 2,
  );
  const activePendingTurn = pendingTurn && !turnCommitted ? pendingTurn : null;
  const displayedMessages = activePendingTurn
    ? visibleMessages.slice(0, activePendingTurn.baseMessageCount)
    : visibleMessages;
  const showPendingTurn = Boolean(activePendingTurn);

  const agent = agentQuery.data ?? null;
  const activeModel = agent?.config?.model?.model_id ?? "default";

  return (
    <AppShell
      title={agent ? `${agent.name} · Playground` : "Agent Playground"}
      breadcrumbs={[
        { label: "Workspace" },
        { label: "Agents", href: "/agents" },
        { label: agent?.name || "Agent", href: `/agents/${agentId}` },
        { label: "Playground" },
      ]}
      fullHeight
      fluid
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => toggleSidePanel("configure")}
            aria-pressed={activeSidePanel === "configure"}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
              activeSidePanel === "configure"
                ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            <span>Configure agent</span>
          </button>
          <button
            type="button"
            onClick={handleNewChat}
            disabled={isSending}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
          >
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            <span>New chat</span>
          </button>
        </div>
      }
    >
      <div className="relative flex min-h-0 flex-1 overflow-hidden bg-white">
        {/* Primary Fluid Chat Area */}
        <section className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-white">
          {agentQuery.isError && (
            <div
              role="alert"
              className="shrink-0 border-b border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-900"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
                  <span>
                    {agentQuery.error instanceof Error
                      ? agentQuery.error.message
                      : "Could not load agent details."}
                  </span>
                </div>
                <Link
                  href="/agents"
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Back to Agents</span>
                </Link>
              </div>
            </div>
          )}

          {/* Metadata Sub-header */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-800">{agent?.name ?? "Agent"}</span>
              <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-slate-700">
                {activeModel}
              </span>
              <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-slate-500">
                thread: {threadId.slice(0, 8)}...
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void historyQuery.refetch()}
                disabled={historyQuery.isFetching || isSending}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${historyQuery.isFetching ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </button>

              {persistedMessages.length > 0 && !confirmClearThread && (
                <button
                  type="button"
                  onClick={() => setConfirmClearThread(true)}
                  disabled={isSending}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Clear thread</span>
                </button>
              )}
            </div>
          </div>

          {confirmClearThread && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-900">
              <span>Delete server-stored conversation checkpoints for this thread?</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleClearThread()}
                  disabled={deleteThreadMutation.isPending}
                  className="rounded bg-red-600 px-2.5 py-1 font-medium text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {deleteThreadMutation.isPending ? "Clearing..." : "Confirm clear"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearThread(false)}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Internally Scrollable Transcript */}
          <div
            ref={transcriptRef}
            onScroll={handleTranscriptScroll}
            aria-label="Conversation transcript"
            className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6"
          >
            {historyQuery.isPending && !showPendingTurn && (
              <div aria-busy="true" className="space-y-3">
                <div className="h-12 w-2/3 animate-pulse rounded-lg bg-slate-100" />
                <div className="ml-auto h-16 w-3/4 animate-pulse rounded-lg bg-slate-100" />
              </div>
            )}

            {historyQuery.isError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900"
              >
                <span>
                  {historyQuery.error instanceof Error
                    ? historyQuery.error.message
                    : "Failed to fetch thread history."}
                </span>
                <button
                  type="button"
                  onClick={() => void historyQuery.refetch()}
                  className="rounded border border-red-300 bg-white px-2.5 py-1 font-medium text-red-800 hover:bg-red-100"
                >
                  Retry history
                </button>
              </div>
            )}

            {!historyQuery.isPending &&
              !historyQuery.isError &&
              displayedMessages.length === 0 &&
              !showPendingTurn && (
                <div className="mx-auto max-w-2xl rounded-lg border border-dashed border-slate-200 bg-slate-50/70 p-8 text-center">
                  <Bot className="mx-auto h-7 w-7 text-slate-400" aria-hidden="true" />
                  <p className="mt-2 text-sm font-medium text-slate-800">
                    Start a conversation with {agent?.name || "this agent"}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Messages persist against thread <span className="font-mono">{threadId}</span>{" "}
                    and survive page reloads.
                  </p>
                </div>
              )}

            {displayedMessages.map((msg, idx) => {
              const isLatestAssistant =
                msg.role === "ai" &&
                idx ===
                  displayedMessages.reduce(
                    (lastIdx, candidate, i) => (candidate.role === "ai" ? i : lastIdx),
                    -1,
                  );

              return (
                <TranscriptBubble
                  key={msg.id ?? `${msg.role}-${idx}`}
                  message={msg}
                  sources={isLatestAssistant ? latestSources : undefined}
                  agentId={agentId}
                  threadId={threadId}
                  onOpenSourcesPanel={() => setActiveSidePanel("knowledge")}
                />
              );
            })}

            {showPendingTurn && activePendingTurn && (
              <>
                <TranscriptBubble
                  message={{ role: "human", content: activePendingTurn.userMessage }}
                />
                <div className="flex items-start gap-3">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-indigo-200 bg-indigo-50 text-indigo-700">
                    <Bot className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 max-w-4xl flex-1 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-sm text-slate-900">
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-semibold text-slate-700">Assistant</span>
                      {activePendingTurn.modelLabel && (
                        <span className="font-mono">{activePendingTurn.modelLabel}</span>
                      )}
                      <StatusBadge
                        tone={activePendingTurn.isFinalizing ? "neutral" : "running"}
                        label={
                          activePendingTurn.isFinalizing
                            ? "Syncing"
                            : activePendingTurn.assistantText || activePendingTurn.reasoningText
                              ? "Streaming"
                              : "Connecting"
                        }
                        icon="spinner"
                      />
                    </div>

                    {activePendingTurn.reasoningText && (
                      <details className="rounded border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
                        <summary className="cursor-pointer font-medium text-slate-700">
                          Reasoning trace
                        </summary>
                        <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-slate-600">
                          {activePendingTurn.reasoningText}
                        </pre>
                      </details>
                    )}

                    {activePendingTurn.assistantText ? (
                      <MarkdownMessage content={activePendingTurn.assistantText} />
                    ) : (
                      <p className="text-sm text-slate-500">Waiting for model response...</p>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          {showJumpToBottom && (
            <button
              type="button"
              onClick={scrollToLatest}
              aria-label="Scroll to latest message"
              className="absolute right-6 bottom-36 z-10 inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-md hover:bg-slate-50"
            >
              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Latest</span>
            </button>
          )}

          {/* Turn Error Banner */}
          {turnError && (
            <div
              role="alert"
              className="mx-4 mb-2 flex shrink-0 items-start justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-900"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
                <span>{turnError}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {clearThreadFailed && (
                  <button
                    type="button"
                    onClick={() => void handleClearThread()}
                    disabled={deleteThreadMutation.isPending}
                    className="rounded border border-red-300 bg-white px-2 py-0.5 font-medium text-red-800 hover:bg-red-100"
                  >
                    Retry cleanup
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setTurnError(null);
                    setClearThreadFailed(false);
                  }}
                  className="rounded px-2 py-0.5 font-medium text-red-800 hover:bg-red-100"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Pinned Bottom Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6"
          >
            <label htmlFor="playground-message-input" className="sr-only">
              Message to agent
            </label>
            <textarea
              id="playground-message-input"
              rows={2}
              value={draftInput}
              onChange={(e) => setDraftInput(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="Write a prompt (Ctrl+Enter or Send)..."
              className="w-full resize-y rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
            />

            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                <label className="inline-flex items-center gap-1.5">
                  <span>Mode:</span>
                  <select
                    aria-label="Response mode"
                    value={transportMode}
                    disabled={isSending}
                    onChange={(e) => setTransportMode(e.target.value as TransportMode)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="stream">Stream (SSE)</option>
                    <option value="sync">Sync JSON</option>
                  </select>
                </label>

                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={useRag}
                    disabled={isSending}
                    onChange={(e) => setUseRag(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <span>Use RAG</span>
                </label>

                {useRag && (
                  <>
                    <label className="inline-flex items-center gap-1">
                      <span>Preset:</span>
                      <select
                        aria-label="RAG preset"
                        value={ragPreset}
                        disabled={isSending}
                        onChange={(e) => setRagPreset(e.target.value as RagPreset)}
                        className="rounded border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-800"
                      >
                        {RAG_PRESETS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="inline-flex items-center gap-1">
                      <span>Strategy:</span>
                      <select
                        aria-label="RAG retrieval mode"
                        value={retrievalMode}
                        disabled={isSending}
                        onChange={(e) => setRetrievalMode(e.target.value as RetrievalMode)}
                        className="rounded border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-800"
                      >
                        {RETRIEVAL_MODES.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}

                {selectedImageRefs.length > 0 && (
                  <span className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                    {selectedImageRefs.length} image(s) attached
                  </span>
                )}
              </div>

              <button
                type="submit"
                disabled={isSending || !draftInput.trim() || !isReady}
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white shadow-xs hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>{isSending ? "Sending..." : "Send"}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Collapsible Right Side Panel (VS Code Secondary Sidebar style) */}
        {activeSidePanel !== null && (
          <aside
            aria-label={
              activeSidePanel === "configure"
                ? "Configure agent side panel"
                : activeSidePanel === "knowledge"
                  ? "Knowledge and assets side panel"
                  : "Recent on this device"
            }
            className={`z-20 flex min-h-0 shrink-0 flex-col border-l border-slate-200 bg-white ${
              activeSidePanel === "threads" ? "w-68 sm:w-72" : "w-80 sm:w-96"
            } max-lg:fixed max-lg:inset-y-0 max-lg:right-11 max-lg:shadow-xl`}
          >
            {activeSidePanel === "configure" ? (
              <ConfigureAgentPanel
                agent={agent}
                isLoading={agentQuery.isPending}
                onClose={() => setActiveSidePanel(null)}
              />
            ) : activeSidePanel === "knowledge" ? (
              <ThreadKnowledgePanel
                agentId={agentId}
                threadId={threadId}
                sources={latestSources}
                selectedImageRefs={selectedImageRefs}
                onToggleImageRef={handleToggleImageRef}
                onClose={() => setActiveSidePanel(null)}
              />
            ) : (
              <div className="flex h-full min-h-0 flex-col">
                <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                      Recent on this device
                    </h2>
                    <p className="truncate text-[11px] text-slate-500">
                      Tenant: <span className="font-mono">{identity.userId}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleNewChat}
                      disabled={isSending}
                      className="rounded border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      + New
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveSidePanel(null)}
                      aria-label="Collapse threads panel"
                      className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 space-y-1 overflow-y-auto p-2.5">
                  <div className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-indigo-800">Active thread</span>
                      <StatusBadge tone="running" label="Open" icon="clock" />
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-indigo-700">{threadId}</p>
                  </div>

                  {recentThreads
                    .filter((entry) => entry.threadId !== threadId)
                    .map((entry) => (
                      <Link
                        key={entry.threadId}
                        href={`/agents/${agentId}/playground/${entry.threadId}`}
                        className="block rounded-md border border-transparent px-2.5 py-2 text-xs hover:border-slate-200 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                      >
                        <p className="truncate font-medium text-slate-800">{entry.preview}</p>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
                          {entry.threadId}
                        </p>
                      </Link>
                    ))}

                  {recentThreads.filter((entry) => entry.threadId !== threadId).length === 0 && (
                    <p className="px-2 py-3 text-xs text-slate-400">
                      Previous threads sent from this browser will appear here.
                    </p>
                  )}
                </div>
              </div>
            )}
          </aside>
        )}

        {/* Right VS Code-style Activity Strip */}
        <div
          role="toolbar"
          aria-label="Playground side panels"
          className="flex w-11 shrink-0 flex-col items-center gap-1.5 border-l border-slate-200 bg-slate-50 py-2.5"
        >
          <button
            type="button"
            onClick={() => toggleSidePanel("threads")}
            aria-label="Toggle threads panel"
            aria-pressed={activeSidePanel === "threads"}
            title="Recent threads on this device"
            className={`flex h-8 w-8 items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
              activeSidePanel === "threads"
                ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                : "border-transparent text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
            }`}
          >
            <History className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => toggleSidePanel("configure")}
            aria-label="Toggle configure agent panel"
            aria-pressed={activeSidePanel === "configure"}
            title="Configure agent"
            className={`flex h-8 w-8 items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
              activeSidePanel === "configure"
                ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                : "border-transparent text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
            }`}
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => toggleSidePanel("knowledge")}
            aria-label="Toggle knowledge and assets panel"
            aria-pressed={activeSidePanel === "knowledge"}
            title="Knowledge, attachments & citations"
            className={`flex h-8 w-8 items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
              activeSidePanel === "knowledge"
                ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                : "border-transparent text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
            }`}
          >
            <BookOpen className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </AppShell>
  );
}

function TranscriptBubble({
  message,
  sources,
  agentId,
  threadId,
  onOpenSourcesPanel,
}: {
  message: ChatMessage;
  sources?: RetrievedSourceItem[];
  agentId?: string;
  threadId?: string;
  onOpenSourcesPanel?: () => void;
}) {
  if (message.role === "tool") {
    return (
      <div className="flex items-start gap-3">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-slate-100 text-slate-600">
          <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
        </div>
        <details className="max-w-3xl rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-600">
          <summary className="cursor-pointer font-medium text-slate-700">
            Tool output
          </summary>
          <pre className="mt-1.5 whitespace-pre-wrap font-mono text-[11px] text-slate-600">
            {message.content}
          </pre>
        </details>
      </div>
    );
  }

  const isHuman = message.role === "human" || message.role === "user";
  const returnPath =
    agentId && threadId ? `/agents/${agentId}/playground/${threadId}` : undefined;

  return (
    <div className={`flex items-start gap-3 ${isHuman ? "flex-row-reverse" : ""}`}>
      <div
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${
          isHuman
            ? "border-slate-300 bg-white text-slate-700"
            : "border-indigo-200 bg-indigo-50 text-indigo-700"
        }`}
      >
        {isHuman ? (
          <User className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Bot className="h-4 w-4" aria-hidden="true" />
        )}
      </div>

      <div
        className={`min-w-0 max-w-4xl rounded-lg border px-3.5 py-2.5 text-sm leading-relaxed ${
          isHuman
            ? "border-indigo-200 bg-indigo-50 text-slate-900"
            : "border-slate-200 bg-slate-50 text-slate-900"
        }`}
      >
        <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
          {isHuman ? "You" : message.role === "system" ? "System" : "Assistant"}
        </p>
        {isHuman ? (
          <div className="whitespace-pre-wrap">{message.content}</div>
        ) : (
          <MarkdownMessage content={message.content} />
        )}

        {!isHuman && sources && sources.length > 0 && (
          <div className="mt-3 border-t border-slate-200 pt-2.5">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <span>Citations ({sources.length})</span>
              {onOpenSourcesPanel && (
                <button
                  type="button"
                  onClick={onOpenSourcesPanel}
                  className="font-medium normal-case text-indigo-700 hover:underline"
                >
                  Open sources drawer
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {sources.map((src, idx) => {
                const docId =
                  typeof src.document_id === "string" && src.document_id.trim()
                    ? src.document_id.trim()
                    : null;
                const chunkId =
                  typeof src.chunk_id === "string" && src.chunk_id.trim()
                    ? src.chunk_id.trim()
                    : null;
                const label = `[Source ${src.source_id ?? idx + 1}] ${src.filename || "Source"}${
                  src.section ? ` · ${src.section}` : ""
                }`;

                if (docId) {
                  return (
                    <Link
                      key={`${docId}-${chunkId ?? idx}`}
                      href={buildDocumentInspectHref(docId, { chunkId, returnTo: returnPath })}
                      className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-white px-2 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50"
                    >
                      <span>{label}</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  );
                }

                return (
                  <button
                    key={`inline-${idx}`}
                    type="button"
                    onClick={onOpenSourcesPanel}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function generateThreadId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `thread-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}
