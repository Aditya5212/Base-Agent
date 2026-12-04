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
  FileText,
  FileUp,
  Globe,
  History,
  ImagePlus,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  Plus,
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
import { InfoHint } from "@/components/ui/info-hint";
import { useMockAuth } from "@/features/auth/mock-auth-context";
import {
  buildDocumentInspectHref,
  RAG_PRESETS,
  RETRIEVAL_MODES,
  validateDocumentFile,
  validateThreadAssetFile,
} from "@/features/knowledge/knowledge-helpers";
import { fetchThreadHistory } from "@/lib/api/endpoints";
import {
  queryKeys,
  useAgent,
  useDeleteThread,
  useDocumentsList,
  useSendChat,
  useThreadDetails,
  useThreadHistory,
  useUpdateThreadContext,
  useUploadDocument,
  useUploadThreadAsset,
} from "@/lib/api/hooks";
import type {
  ChatMessage,
  DocumentItemResponse,
  RagPreset,
  RetrievalMode,
  RetrievedSourceItem,
  ThreadAssetItem,
  TurnAttachmentItem,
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
const PLAYGROUND_DOCS_LIMIT = 50; // Max indexed documents loaded into context chip lookup

// ---- Types ---------------------------------------------------------------

export interface PlaygroundViewProps {
  agentId: string;
  threadId: string;
}

interface ToolCallBadgeItem {
  id: string;
  name: string;
  args?: Record<string, unknown>;
  status: "running" | "completed" | "error";
}

interface PendingTurnState {
  userMessage: string;
  assistantText: string;
  reasoningText: string;
  modelLabel: string | null;
  baseMessageCount: number;
  attachments?: TurnAttachmentItem[];
  toolCalls?: ToolCallBadgeItem[];
  activePhase?: "connecting" | "reasoning" | "tools" | "responding";
  isFinalizing?: boolean;
}

interface PendingAttachmentItem {
  id: string;
  fileName: string;
  assetType: string;
  ref: string | null;
  previewUrl: string | null;
  mimeType?: string | null;
  documentId?: string | null;
  assetId?: string | null;
  r2Key?: string | null;
  scope?: string | null;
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
  const threadDetailsQuery = useThreadDetails(threadId);
  const updateThreadContextMutation = useUpdateThreadContext(threadId);
  const threadDocsQuery = useDocumentsList({ threadId, limit: PLAYGROUND_DOCS_LIMIT, offset: 0 });
  const registryDocsQuery = useDocumentsList({
    statusFilter: "INDEXED",
    limit: PLAYGROUND_DOCS_LIMIT,
    offset: 0,
  });
  const sendChatMutation = useSendChat();
  const deleteThreadMutation = useDeleteThread();
  const uploadAssetMutation = useUploadThreadAsset(threadId);
  const uploadDocMutation = useUploadDocument();
  const [draftInput, setDraftInput] = useState("");
  const [transportMode, setTransportMode] = useState<TransportMode>("stream");
  const [useRag, setUseRag] = useState(false);
  const [ragPreset, setRagPreset] = useState<RagPreset>("balanced");
  const [retrievalMode, setRetrievalMode] = useState<RetrievalMode>("hybrid");
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachmentItem[]>([]);
  const [selectedDocIdsOverride, setSelectedDocIdsOverride] = useState<string[] | null>(null);
  const [selectedDocsCache, setSelectedDocsCache] = useState<Record<string, DocumentItemResponse>>({});
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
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
  const composerMediaInputRef = useRef<HTMLInputElement | null>(null);
  const composerDocInputRef = useRef<HTMLInputElement | null>(null);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!attachMenuOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(event.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAttachMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [attachMenuOpen]);

  const persistedSelectedDocIds = threadDetailsQuery.data?.selected_document_ids ?? [];
  const selectedDocumentIds = selectedDocIdsOverride ?? persistedSelectedDocIds;
  const threadDocsList = threadDocsQuery.data?.documents ?? [];
  const registryDocsList = registryDocsQuery.data?.documents ?? [];

  const docLookup = new Map<string, DocumentItemResponse>();
  for (const doc of registryDocsList) {
    docLookup.set(doc.id, doc);
  }
  for (const doc of threadDocsList) {
    docLookup.set(doc.id, doc);
  }
  for (const [docId, doc] of Object.entries(selectedDocsCache)) {
    if (!docLookup.has(docId)) {
      docLookup.set(docId, doc);
    }
  }

  const threadDocIdSet = new Set(threadDocsList.map((d) => d.id));
  const selectedContextDocs = selectedDocumentIds
    .filter((docId) => !threadDocIdSet.has(docId))
    .map((docId) => ({
      id: docId,
      fileName: docLookup.get(docId)?.file_name || `Document ${docId.slice(0, 8)}`,
      doc: docLookup.get(docId) ?? null,
    }));

  const handleToggleSelectDocument = async (doc: DocumentItemResponse) => {
    setTurnError(null);
    const exists = selectedDocumentIds.includes(doc.id);
    const nextIds = exists
      ? selectedDocumentIds.filter((id) => id !== doc.id)
      : [...selectedDocumentIds, doc.id];

    setSelectedDocsCache((prev) => ({ ...prev, [doc.id]: doc }));
    setSelectedDocIdsOverride(nextIds);
    if (!exists) {
      setUseRag(true);
    }

    try {
      const updated = await updateThreadContextMutation.mutateAsync({
        selected_document_ids: nextIds,
      });
      setSelectedDocIdsOverride(updated.selected_document_ids ?? nextIds);
      if (!exists) {
        recordRecentThread(identity.userId, {
          threadId,
          agentId,
          preview: draftInput.trim() || `Context: ${doc.file_name}`,
        });
        setRecentThreads(readRecentThreads(identity.userId, agentId));
        setComposerNotice(`Added "${doc.file_name}" to thread RAG context.`);
        announce(`Added ${doc.file_name} to thread context.`);
      } else {
        setComposerNotice(`Removed "${doc.file_name}" from thread RAG context.`);
        announce(`Removed ${doc.file_name} from thread context.`);
      }
    } catch (err) {
      // Keep local override if offline/mocked without PUT /context, or surface error only if unexpected
      const msg = err instanceof Error ? err.message : "Could not persist thread context.";
      setTurnError(msg);
    }
  };

  const handleToggleImageAsset = (asset: ThreadAssetItem) => {
    const refValue = asset.r2_key || asset.presigned_url || null;
    if (!refValue) {
      return;
    }
    setPendingAttachments((prev) => {
      const exists = prev.some(
        (item) =>
          item.id === asset.id ||
          item.assetId === asset.id ||
          item.ref === refValue ||
          (asset.presigned_url && item.previewUrl === asset.presigned_url),
      );
      if (exists) {
        return prev.filter(
          (item) =>
            item.id !== asset.id &&
            item.assetId !== asset.id &&
            item.ref !== refValue &&
            item.previewUrl !== asset.presigned_url,
        );
      }
      return [
        ...prev,
        {
          id: asset.id,
          fileName: asset.file_name,
          assetType: asset.asset_type,
          ref: refValue,
          previewUrl: asset.presigned_url ?? null,
          mimeType: asset.mime_type ?? null,
          assetId: asset.id,
          r2Key: asset.r2_key ?? null,
          scope: asset.thread_id === threadId ? "thread" : "global",
        },
      ];
    });
  };

  const handleComposerMediaUpload = async (file: File | null) => {
    setAttachMenuOpen(false);
    setTurnError(null);
    setComposerNotice(null);
    const errMsg = validateThreadAssetFile(file);
    if (errMsg) {
      setTurnError(errMsg);
      return;
    }

    try {
      const res = await uploadAssetMutation.mutateAsync(file as File);
      const refValue = res.r2_key || res.presigned_url || null;
      setPendingAttachments((prev) => [
        ...prev.filter((item) => item.id !== res.id),
        {
          id: res.id,
          fileName: res.file_name,
          assetType: res.asset_type,
          ref: refValue,
          previewUrl: res.presigned_url ?? null,
          mimeType: file?.type || null,
          assetId: res.id,
          r2Key: res.r2_key ?? null,
          scope: "uploaded",
        },
      ]);
      recordRecentThread(identity.userId, {
        threadId,
        agentId,
        preview: draftInput.trim() || `Attachment: ${res.file_name}`,
      });
      setRecentThreads(readRecentThreads(identity.userId, agentId));
      setComposerNotice(`Attached "${res.file_name}" (${res.asset_type}).`);
      announce(`Attached ${res.file_name} to prompt.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not attach media file.";
      setTurnError(msg);
      announce(`Attachment failed: ${msg}`);
    } finally {
      if (composerMediaInputRef.current) {
        composerMediaInputRef.current.value = "";
      }
    }
  };

  const handleComposerDocUpload = async (file: File | null) => {
    setAttachMenuOpen(false);
    setTurnError(null);
    setComposerNotice(null);
    const errMsg = validateDocumentFile(file);
    if (errMsg) {
      setTurnError(errMsg);
      return;
    }

    try {
      const res = await uploadDocMutation.mutateAsync({
        file: file as File,
        threadId,
        preset: ragPreset,
        indexGraph: false,
      });
      setUseRag(true);
      setActiveSidePanel("knowledge");
      setPendingAttachments((prev) => [
        ...prev.filter((item) => item.id !== res.id),
        {
          id: res.id,
          fileName: res.file_name,
          assetType: "document",
          ref: null,
          previewUrl: `/api/v1/documents/${encodeURIComponent(res.id)}/download?inline=true`,
          mimeType: file?.type || null,
          documentId: res.id,
          r2Key: res.r2_key ?? null,
          scope: "uploaded",
        },
      ]);
      recordRecentThread(identity.userId, {
        threadId,
        agentId,
        preview: draftInput.trim() || `Document: ${res.file_name}`,
      });
      setRecentThreads(readRecentThreads(identity.userId, agentId));
      setComposerNotice(`Indexing "${res.file_name}" (${res.status}) for this chat.`);
      announce(`Queued thread document ${res.file_name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not index document.";
      setTurnError(msg);
      announce(`Document indexing failed: ${msg}`);
    } finally {
      if (composerDocInputRef.current) {
        composerDocInputRef.current.value = "";
      }
    }
  };

  const selectedImageRefs = pendingAttachments
    .filter((item) => item.assetType === "image" && Boolean(item.ref))
    .map((item) => item.ref as string);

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
      setSelectedDocIdsOverride([]);
      setPendingAttachments([]);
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

    const turnAttachmentsPayload: TurnAttachmentItem[] = pendingAttachments.map((item) => ({
      kind: item.assetType === "image" ? "image" : "document",
      id: item.id,
      file_name: item.fileName,
      mime_type: item.mimeType ?? undefined,
      url: item.previewUrl ?? undefined,
      document_id: item.documentId ?? undefined,
      asset_id: item.assetId ?? undefined,
      r2_key: item.r2Key ?? undefined,
      scope: item.scope ?? "uploaded",
    }));

    const effectiveUseRag = useRag || selectedDocumentIds.length > 0;
    const requestBody = {
      agent_id: agentId,
      thread_id: threadId,
      user_id: identity.userId,
      message: trimmed,
      use_rag: effectiveUseRag,
      rag_preset: effectiveUseRag ? ragPreset : undefined,
      retrieval_mode: effectiveUseRag ? retrievalMode : undefined,
      images: selectedImageRefs.length > 0 ? selectedImageRefs : undefined,
      document_ids: selectedDocumentIds.length > 0 ? selectedDocumentIds : undefined,
      attachments: turnAttachmentsPayload.length > 0 ? turnAttachmentsPayload : undefined,
    };

    const baseMessageCount = visibleMessages.length;

    if (transportMode === "sync") {
      setPendingTurn({
        userMessage: trimmed,
        assistantText: "",
        reasoningText: "",
        modelLabel: agentQuery.data?.config?.model?.model_id ?? null,
        baseMessageCount,
        attachments: turnAttachmentsPayload,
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
        setPendingAttachments([]);
        setComposerNotice(null);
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
      attachments: turnAttachmentsPayload,
      activePhase: "connecting",
    });

    let completedNormally = false;
    try {
      const endEvent = await streamChatMessage(
        identity,
        requestBody,
        {
          onReasoning(evt) {
            setPendingTurn((prev) =>
              prev
                ? {
                    ...prev,
                    reasoningText: prev.reasoningText + evt.delta,
                    activePhase: "reasoning",
                  }
                : prev,
            );
          },
          onToolCallStart(evt) {
            setPendingTurn((prev) => {
              if (!prev) return prev;
              const existing = prev.toolCalls ?? [];
              const callId = evt.call_id || `tool-${existing.length + 1}-${evt.name}`;
              return {
                ...prev,
                activePhase: "tools",
                assistantText:
                  prev.assistantText && !prev.assistantText.endsWith("\n")
                    ? `${prev.assistantText}\n\n`
                    : prev.assistantText,
                toolCalls: [
                  ...existing,
                  {
                    id: callId,
                    name: evt.name,
                    args: evt.args,
                    status: "running",
                  },
                ],
              };
            });
          },
          onToolCallEnd(evt) {
            setPendingTurn((prev) => {
              if (!prev) return prev;
              const existing = prev.toolCalls ?? [];
              let updated = false;
              const nextCalls = existing.map((item) => {
                const matchesId = evt.call_id && item.id === evt.call_id;
                const matchesPending =
                  !evt.call_id && item.name === evt.name && item.status === "running";
                if (!updated && (matchesId || matchesPending)) {
                  updated = true;
                  return {
                    ...item,
                    status: (evt.status === "error" ? "error" : "completed") as
                      | "completed"
                      | "error",
                  };
                }
                return item;
              });
              if (!updated) {
                nextCalls.push({
                  id: evt.call_id || `tool-${existing.length + 1}-${evt.name}`,
                  name: evt.name,
                  args: {},
                  status: evt.status === "error" ? "error" : "completed",
                });
              }
              const stillRunning = nextCalls.some((tc) => tc.status === "running");
              return {
                ...prev,
                activePhase: stillRunning ? "tools" : "connecting",
                toolCalls: nextCalls,
              };
            });
          },
          onToken(evt) {
            setPendingTurn((prev) =>
              prev
                ? {
                    ...prev,
                    assistantText: prev.assistantText + evt.delta,
                    activePhase: "responding",
                  }
                : prev,
            );
          },
          onEnd(evt) {
            setPendingTurn((prev) =>
              prev
                ? {
                    ...prev,
                    assistantText:
                      (prev.toolCalls?.length ?? 0) > 0 && prev.assistantText.trim()
                        ? prev.assistantText
                        : evt.response || prev.assistantText,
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
      setPendingAttachments([]);
      setComposerNotice(null);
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

  const canClearThread =
    persistedMessages.length > 0 ||
    clearThreadFailed ||
    recentThreads.some((entry) => entry.threadId === threadId) ||
    selectedDocumentIds.length > 0;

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

              {canClearThread && !confirmClearThread && (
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
              <span>
                Delete this thread, its conversation checkpoints, and any thread-scoped documents or media?
              </span>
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
                  message={{
                    role: "human",
                    content: activePendingTurn.userMessage,
                    attachments: activePendingTurn.attachments,
                  }}
                  agentId={agentId}
                  threadId={threadId}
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
                            : activePendingTurn.toolCalls?.some((tc) => tc.status === "running")
                              ? "Using tools"
                              : activePendingTurn.activePhase === "reasoning"
                                ? "Reasoning..."
                                : activePendingTurn.assistantText ||
                                    activePendingTurn.reasoningText ||
                                    (activePendingTurn.toolCalls?.length ?? 0) > 0
                                  ? "Streaming"
                                  : "Connecting"
                        }
                        icon="spinner"
                      />
                    </div>

                    {activePendingTurn.toolCalls && activePendingTurn.toolCalls.length > 0 && (
                      <ToolCallBadges items={activePendingTurn.toolCalls} />
                    )}

                    {activePendingTurn.reasoningText && (
                      <details
                        open={!activePendingTurn.isFinalizing && activePendingTurn.activePhase === "reasoning"}
                        className="rounded border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600"
                      >
                        <summary className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
                          {!activePendingTurn.isFinalizing && activePendingTurn.activePhase === "reasoning" ? (
                            <>
                              <Loader2
                                className="h-3 w-3 animate-spin text-indigo-600"
                                aria-hidden="true"
                              />
                              <span>Reasoning...</span>
                            </>
                          ) : (
                            <span>Reasoning trace</span>
                          )}
                        </summary>
                        <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-slate-600">
                          {activePendingTurn.reasoningText}
                        </pre>
                      </details>
                    )}

                    {activePendingTurn.assistantText ? (
                      <MarkdownMessage content={activePendingTurn.assistantText} />
                    ) : (
                      <p className="inline-flex items-center gap-1.5 text-sm text-slate-500">
                        <Loader2
                          className="h-3.5 w-3.5 animate-spin text-indigo-600"
                          aria-hidden="true"
                        />
                        <span>
                          {activePendingTurn.activePhase === "reasoning"
                            ? "Reasoning..."
                            : activePendingTurn.toolCalls?.some((tc) => tc.status === "running")
                              ? "Running tools..."
                              : "Waiting for model response..."}
                        </span>
                      </p>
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
            {/* Hidden file inputs triggered from the sleek composer '+' menu */}
            <input
              ref={composerMediaInputRef}
              id="composer-media-upload-input"
              aria-label="Attach photos and files"
              type="file"
              disabled={isSending || uploadAssetMutation.isPending}
              onChange={(e) => void handleComposerMediaUpload(e.target.files?.[0] ?? null)}
              className="sr-only"
            />
            <input
              ref={composerDocInputRef}
              id="composer-doc-upload-input"
              aria-label="Index document for chat"
              type="file"
              disabled={isSending || uploadDocMutation.isPending}
              onChange={(e) => void handleComposerDocUpload(e.target.files?.[0] ?? null)}
              className="sr-only"
            />

            {composerNotice && (
              <div
                role="status"
                className="mb-2 flex items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-900"
              >
                <span>{composerNotice}</span>
                <button
                  type="button"
                  onClick={() => setComposerNotice(null)}
                  className="font-medium text-emerald-800 hover:underline"
                >
                  Dismiss
                </button>
              </div>
            )}

            <div className="overflow-hidden rounded-lg border border-slate-300 bg-white focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-600/20">
              {(selectedContextDocs.length > 0 ||
                threadDocsList.length > 0 ||
                pendingAttachments.length > 0 ||
                uploadAssetMutation.isPending ||
                uploadDocMutation.isPending) && (
                <div
                  aria-label="Selected context and prompt attachments"
                  className="space-y-1.5 border-b border-slate-100 bg-slate-50/70 px-3 py-2"
                >
                  {(selectedContextDocs.length > 0 || threadDocsList.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        In context:
                      </span>
                      {selectedContextDocs.map((entry) => (
                        <span
                          key={`ctx-doc-${entry.id}`}
                          className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 py-0.5 pr-1 pl-2 text-xs text-indigo-900"
                        >
                          <Globe className="h-3 w-3 shrink-0 text-indigo-600" aria-hidden="true" />
                          <span className="max-w-44 truncate font-medium">{entry.fileName}</span>
                          <span className="rounded bg-white px-1 text-[10px] font-medium text-indigo-700">
                            Selected
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              if (entry.doc) {
                                void handleToggleSelectDocument(entry.doc);
                              } else {
                                const next = selectedDocumentIds.filter((id) => id !== entry.id);
                                setSelectedDocIdsOverride(next);
                                void updateThreadContextMutation.mutateAsync({
                                  selected_document_ids: next,
                                });
                              }
                            }}
                            aria-label={`Remove context document ${entry.fileName}`}
                            className="rounded p-0.5 text-indigo-500 hover:bg-indigo-100 hover:text-indigo-900"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </span>
                      ))}
                      {threadDocsList.map((doc) => (
                        <span
                          key={`thread-doc-${doc.id}`}
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white py-0.5 px-2 text-xs text-slate-700"
                        >
                          <FileText className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                          <span className="max-w-40 truncate font-medium">{doc.file_name}</span>
                          <span className="text-[10px] text-slate-500">
                            {doc.status === "INDEXED" ? "Thread RAG" : doc.status}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}

                  {(pendingAttachments.length > 0 ||
                    uploadAssetMutation.isPending ||
                    uploadDocMutation.isPending) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        Attached:
                      </span>
                      {pendingAttachments.map((item) => (
                        <span
                          key={item.id}
                          className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white py-1 pr-1.5 pl-2 text-xs text-slate-800 shadow-2xs"
                        >
                          {item.assetType === "image" && item.previewUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={item.previewUrl}
                              alt={item.fileName}
                              className="h-5 w-5 rounded object-cover"
                            />
                          ) : item.assetType === "document" ? (
                            <FileText className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
                          ) : (
                            <Paperclip className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                          )}
                          <span className="max-w-44 truncate font-medium">{item.fileName}</span>
                          <span className="rounded bg-slate-100 px-1 text-[10px] text-slate-600">
                            {item.scope === "global"
                              ? "Global"
                              : item.assetType === "document"
                                ? "Doc"
                                : "Image"}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setPendingAttachments((prev) =>
                                prev.filter((candidate) => candidate.id !== item.id),
                              )
                            }
                            aria-label={`Remove attachment ${item.fileName}`}
                            className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </span>
                      ))}
                      {(uploadAssetMutation.isPending || uploadDocMutation.isPending) && (
                        <span className="inline-flex items-center gap-1 text-xs text-indigo-700">
                          <Paperclip className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
                          <span>
                            {uploadDocMutation.isPending
                              ? "Uploading document..."
                              : "Uploading attachment..."}
                          </span>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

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
                className="block w-full resize-y border-0 bg-transparent px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
              />
            </div>

            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                {/* ChatGPT-style '+' attachment & RAG action menu */}
                <div ref={attachMenuRef} className="relative">
                  <button
                    type="button"
                    disabled={
                      isSending || uploadAssetMutation.isPending || uploadDocMutation.isPending
                    }
                    onClick={() => setAttachMenuOpen((prev) => !prev)}
                    aria-label="Attach files or knowledge"
                    aria-expanded={attachMenuOpen}
                    title="Add photos, files, or thread documents"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-700 transition-colors hover:bg-slate-100 hover:text-indigo-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </button>

                  {attachMenuOpen && (
                    <div
                      role="menu"
                      aria-label="Composer attachment options"
                      className="absolute bottom-full left-0 z-30 mb-2 w-72 rounded-lg border border-slate-200 bg-white p-1.5 shadow-xl"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setAttachMenuOpen(false);
                          composerMediaInputRef.current?.click();
                        }}
                        className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-slate-100"
                      >
                        <ImagePlus
                          className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600"
                          aria-hidden="true"
                        />
                        <span>
                          <span className="block text-xs font-medium text-slate-900">
                            Add photos &amp; files
                          </span>
                          <span className="block text-[11px] text-slate-500">
                            Attach to this prompt (up to 10 MB, not indexed)
                          </span>
                        </span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setAttachMenuOpen(false);
                          composerDocInputRef.current?.click();
                        }}
                        className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-slate-100"
                      >
                        <FileUp
                          className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600"
                          aria-hidden="true"
                        />
                        <span>
                          <span className="block text-xs font-medium text-slate-900">
                            Index document for chat
                          </span>
                          <span className="block text-[11px] text-slate-500">
                            Embed PDF/Markdown into thread RAG (up to 25 MB)
                          </span>
                        </span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setAttachMenuOpen(false);
                          setActiveSidePanel("knowledge");
                        }}
                        className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-slate-100"
                      >
                        <BookOpen
                          className="mt-0.5 h-4 w-4 shrink-0 text-slate-600"
                          aria-hidden="true"
                        />
                        <span>
                          <span className="block text-xs font-medium text-slate-900">
                            Browse thread media &amp; docs
                          </span>
                          <span className="block text-[11px] text-slate-500">
                            Open Knowledge &amp; Assets drawer
                          </span>
                        </span>
                      </button>
                    </div>
                  )}
                </div>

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

                <div className="inline-flex items-center gap-1">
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
                  <InfoHint
                    label="Grounding and citations help"
                    description="Retrieves relevant chunks from your thread and global documents before generating a reply, attaching clickable source citations."
                    side="top"
                  />
                </div>

                {useRag && (
                  <>
                    <div className="inline-flex items-center gap-1">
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
                      <InfoHint
                        label="Precision vs recall balance"
                        description="Balanced mixes speed and depth; High precision favors stricter exact matches; High recall casts a wider candidate net."
                        side="top"
                      />
                    </div>

                    <div className="inline-flex items-center gap-1">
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
                      <InfoHint
                        label="Query engine help"
                        description="Hybrid blends dense vectors + FTS keywords via RRF; LightRAG queries the entity/relationship graph; Multi-query expands your prompt into sub-queries."
                        side="top"
                      />
                    </div>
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
                selectedDocumentIds={selectedDocumentIds}
                onToggleImageAsset={handleToggleImageAsset}
                onToggleSelectDocument={(doc) => {
                  void handleToggleSelectDocument(doc);
                }}
                onThreadActivity={(label) => {
                  recordRecentThread(identity.userId, {
                    threadId,
                    agentId,
                    preview: draftInput.trim() || label,
                  });
                  setRecentThreads(readRecentThreads(identity.userId, agentId));
                }}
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

        {!isHuman && Array.isArray(message.tool_calls) && message.tool_calls.length > 0 && (
          <div className="mb-2">
            <ToolCallBadges
              items={message.tool_calls.map((tc, tcIdx) => ({
                id: tc.id || `${tc.name}-${tcIdx}`,
                name: tc.name,
                args: tc.args,
                status: tc.status === "error" ? "error" : "completed",
              }))}
            />
          </div>
        )}

        {!isHuman && message.reasoning && (
          <details className="mb-2 rounded border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
            <summary className="cursor-pointer font-medium text-slate-700">
              Reasoning trace
            </summary>
            <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-slate-600">
              {message.reasoning}
            </pre>
          </details>
        )}

        {isHuman && Array.isArray(message.attachments) && message.attachments.length > 0 && (
          <div
            aria-label="Turn attachments"
            className="mb-2 flex flex-wrap gap-2"
          >
            {message.attachments.map((att, attIdx) => {
              if (att.kind === "image") {
                return (
                  <div
                    key={`${att.id}-${attIdx}`}
                    className="overflow-hidden rounded-md border border-indigo-200 bg-white shadow-2xs"
                  >
                    {att.url ? (
                      <a
                        href={att.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={att.url}
                          alt={att.file_name}
                          className="h-24 w-32 object-cover"
                        />
                        <span className="block max-w-32 truncate border-t border-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                          {att.file_name}
                        </span>
                      </a>
                    ) : (
                      <div className="flex items-center gap-1.5 px-2 py-1 text-xs text-slate-700">
                        <ImagePlus className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
                        <span className="max-w-44 truncate font-medium">{att.file_name}</span>
                      </div>
                    )}
                  </div>
                );
              }

              if (att.document_id) {
                return (
                  <Link
                    key={`${att.id}-${attIdx}`}
                    href={buildDocumentInspectHref(att.document_id, { returnTo: returnPath })}
                    className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-white px-2.5 py-1 text-xs font-medium text-indigo-800 hover:bg-indigo-100/60"
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0 text-indigo-600" aria-hidden="true" />
                    <span className="max-w-48 truncate">{att.file_name}</span>
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </Link>
                );
              }

              return (
                <span
                  key={`${att.id}-${attIdx}`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                >
                  <FileText className="h-3.5 w-3.5 shrink-0 text-indigo-600" aria-hidden="true" />
                  <span className="max-w-48 truncate">{att.file_name}</span>
                </span>
              );
            })}
          </div>
        )}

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

const MAX_TOOL_SUMMARY_CHARS = 90;
const DEFAULT_READ_CHUNK_LIMIT = 10;

function truncateToolSummary(text: string): string {
  return text.length > MAX_TOOL_SUMMARY_CHARS
    ? `${text.slice(0, MAX_TOOL_SUMMARY_CHARS - 3)}...`
    : text;
}

/** Formats concise argument context (such as search queries or chunk ranges) for tool badges. */
function formatToolCallSummary(name: string, args?: Record<string, unknown>): string | null {
  if (!args || Object.keys(args).length === 0) {
    return null;
  }
  const singleQuery = args.query;
  if (typeof singleQuery === "string" && singleQuery.trim()) {
    return truncateToolSummary(`"${singleQuery.trim()}"`);
  }
  if (Array.isArray(args.queries) && args.queries.length > 0) {
    const list = args.queries.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    if (list.length > 0) {
      const shown = list.slice(0, 2).map((q) => `"${q.trim()}"`).join(", ");
      return list.length > 2 ? `${shown} (+${list.length - 2})` : shown;
    }
  }
  if (name === "read_document_chunks") {
    const start = typeof args.start_chunk === "number" ? args.start_chunk : 0;
    const limit = typeof args.limit === "number" ? args.limit : DEFAULT_READ_CHUNK_LIMIT;
    return `chunks ${start}..${start + Math.max(1, limit) - 1}`;
  }
  const summary = Object.entries(args)
    .slice(0, 2)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(", ");
  return truncateToolSummary(summary);
}

function ToolCallBadges({ items }: { items: ToolCallBadgeItem[] }) {
  return (
    <div aria-label="Tool calls" className="flex flex-wrap gap-1.5">
      {items.map((tc) => {
        const querySummary = formatToolCallSummary(tc.name, tc.args);
        return (
          <span
            key={tc.id}
            className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 shadow-2xs"
          >
            <Wrench
              className={`h-3.5 w-3.5 shrink-0 ${
                tc.status === "running"
                  ? "animate-pulse text-indigo-600"
                  : tc.status === "error"
                    ? "text-red-600"
                    : "text-emerald-600"
              }`}
              aria-hidden="true"
            />
            <span className="shrink-0 font-mono font-medium text-slate-800">{tc.name}</span>
            {querySummary && (
              <span className="max-w-72 truncate text-[11px] text-slate-500" title={querySummary}>
                · {querySummary}
              </span>
            )}
            <StatusBadge
              tone={
                tc.status === "running"
                  ? "running"
                  : tc.status === "error"
                    ? "failed"
                    : "success"
              }
              label={
                tc.status === "running"
                  ? "Running"
                  : tc.status === "error"
                    ? "Error"
                    : "Done"
              }
              icon={tc.status === "running" ? "spinner" : undefined}
            />
          </span>
        );
      })}
    </div>
  );
}

function generateThreadId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `thread-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}
