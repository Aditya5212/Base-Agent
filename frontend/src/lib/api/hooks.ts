"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMockAuth } from "@/features/auth/mock-auth-context";
import { ApiError } from "./client";
import {
  cloneAgent,
  createAgent,
  createUserAccount,
  deleteAgent,
  deleteDocument,
  deleteThread,
  fetchAgent,
  fetchAgents,
  fetchCapabilities,
  fetchCurrentUser,
  fetchDocumentChunks,
  fetchDocumentDetail,
  fetchDocuments,
  fetchHealth,
  fetchKnowledgeStats,
  fetchPing,
  fetchThreadAssets,
  fetchThreadDetails,
  fetchThreadHistory,
  fetchUserAssets,
  reindexDocument,
  retryDocument,
  searchDocuments,
  sendChatMessage,
  setDefaultAgent,
  updateAgent,
  updateThreadContext,
  uploadDocument,
  uploadThreadAsset,
  type ListAgentsParams,
  type ListDocumentsParams,
  type UploadDocumentParams,
} from "./endpoints";
import type {
  AgentCloneRequest,
  AgentCreate,
  AgentUpdate,
  ChatRequest,
  RAGSearchRequest,
  ReindexDocumentRequest,
  RetryDocumentRequest,
  ThreadContextUpdateRequest,
  UserCreate,
} from "./types";

const ACTIVE_INGESTION_POLL_MS = 2500;
const PROCESSING_STATUSES = new Set(["PENDING", "PARSING"]);

export const queryKeys = {
  ping: () => ["system", "ping"] as const,
  health: () => ["system", "health"] as const,
  capabilities: (userId: string) => ["tenant", userId, "capabilities"] as const,
  me: (userId: string) => ["tenant", userId, "me"] as const,
  agents: (userId: string, params: ListAgentsParams) =>
    ["tenant", userId, "agents", params.page ?? 1, params.pageSize ?? 20, params.search ?? ""] as const,
  agent: (userId: string, agentId: string) => ["tenant", userId, "agent", agentId] as const,
  threadHistory: (userId: string, threadId: string) =>
    ["tenant", userId, "thread", threadId, "history"] as const,
  threadDetails: (userId: string, threadId: string) =>
    ["tenant", userId, "thread", threadId, "details"] as const,
  threadAssets: (userId: string, threadId: string) =>
    ["tenant", userId, "thread", threadId, "assets"] as const,
  userAssets: (userId: string, assetType: string) =>
    ["tenant", userId, "assets", assetType] as const,
  knowledgeStats: (userId: string) => ["tenant", userId, "documents", "stats"] as const,
  documents: (userId: string, params: ListDocumentsParams) =>
    [
      "tenant",
      userId,
      "documents",
      "list",
      params.threadId ?? "all",
      params.search ?? "",
      params.statusFilter ?? "",
      params.limit ?? 50,
      params.offset ?? 0,
    ] as const,
  documentDetail: (userId: string, documentId: string) =>
    ["tenant", userId, "documents", "detail", documentId] as const,
  documentChunks: (userId: string, documentId: string, limit: number, offset: number) =>
    ["tenant", userId, "documents", "chunks", documentId, limit, offset] as const,
};

export function usePing() {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.ping(),
    queryFn: () => fetchPing(identity),
    enabled: isReady,
    retry: false,
    refetchInterval: 30_000,
  });
}

export function useHealth() {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.health(),
    queryFn: () => fetchHealth(identity),
    enabled: isReady,
    retry: false,
    refetchInterval: 30_000,
  });
}

export function useCapabilities() {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.capabilities(identity.userId),
    queryFn: () => fetchCapabilities(identity),
    enabled: isReady,
    retry: (count, error) => !(error instanceof ApiError && error.status > 0 && error.status < 500) && count < 1,
  });
}

export function useCurrentUser() {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.me(identity.userId),
    queryFn: () => fetchCurrentUser(identity),
    enabled: isReady,
    retry: (count, error) => !(error instanceof ApiError && error.status > 0 && error.status < 500) && count < 1,
  });
}

export function useProvisionDemoUser() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (override?: Partial<UserCreate>) =>
      createUserAccount(identity, {
        id: identity.userId,
        email: override?.email ?? identity.email,
        name: override?.name ?? `Demo User (${identity.userId})`,
        role: override?.role ?? identity.role,
        is_active: override?.is_active ?? true,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["tenant", identity.userId] });
    },
  });
}

export function useAgentsList(params: ListAgentsParams) {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.agents(identity.userId, params),
    queryFn: () => fetchAgents(identity, params),
    enabled: isReady,
    retry: false,
  });
}

export function useAgent(agentId: string) {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.agent(identity.userId, agentId),
    queryFn: () => fetchAgent(identity, agentId),
    enabled: isReady && Boolean(agentId),
    retry: false,
  });
}

export function useCreateAgent() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: AgentCreate) => createAgent(identity, payload),
    onSuccess: async (created) => {
      queryClient.setQueryData(queryKeys.agent(identity.userId, created.id), created);
      await queryClient.invalidateQueries({ queryKey: ["tenant", identity.userId, "agents"] });
    },
  });
}

export function useUpdateAgent(agentId: string) {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: AgentUpdate) => updateAgent(identity, agentId, payload),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.agent(identity.userId, agentId), updated);
      await queryClient.invalidateQueries({ queryKey: ["tenant", identity.userId, "agents"] });
    },
  });
}

export function useCloneAgent() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: { agentId: string; payload?: AgentCloneRequest }) =>
      cloneAgent(identity, params.agentId, params.payload),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["tenant", identity.userId, "agents"] });
    },
  });
}

export function useSetDefaultAgent() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (agentId: string) => setDefaultAgent(identity, agentId),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.agent(identity.userId, updated.id), updated);
      await queryClient.invalidateQueries({ queryKey: ["tenant", identity.userId, "agents"] });
    },
  });
}

export function useDeleteAgent() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (agentId: string) => deleteAgent(identity, agentId),
    onSuccess: async (_data, agentId) => {
      queryClient.removeQueries({ queryKey: queryKeys.agent(identity.userId, agentId) });
      await queryClient.invalidateQueries({ queryKey: ["tenant", identity.userId, "agents"] });
    },
  });
}

export function useThreadHistory(
  threadId: string,
  options?: { paused?: boolean },
) {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.threadHistory(identity.userId, threadId),
    queryFn: () => fetchThreadHistory(identity, threadId),
    enabled: isReady && Boolean(threadId) && !options?.paused,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useSendChat() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: (payload: ChatRequest) => sendChatMessage(identity, payload),
    onSuccess: async (response) => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.threadHistory(identity.userId, response.thread_id),
      });
    },
  });
}

export function useDeleteThread() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: (threadId: string) => deleteThread(identity, threadId),
    onSuccess: async (_res, threadId) => {
      queryClient.removeQueries({
        queryKey: queryKeys.threadHistory(identity.userId, threadId),
      });
      await queryClient.invalidateQueries({
        queryKey: ["tenant", identity.userId, "documents"],
      });
      await queryClient.invalidateQueries({
        queryKey: ["tenant", identity.userId, "thread", threadId],
      });
      await queryClient.invalidateQueries({
        queryKey: ["tenant", identity.userId, "assets"],
      });
    },
  });
}

export function useThreadDetails(threadId: string) {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.threadDetails(identity.userId, threadId),
    queryFn: () => fetchThreadDetails(identity, threadId),
    enabled: isReady && Boolean(threadId),
    retry: false,
  });
}

export function useUpdateThreadContext(threadId: string) {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: (payload: ThreadContextUpdateRequest) =>
      updateThreadContext(identity, threadId, payload),
    onSuccess: async (updated) => {
      queryClient.setQueryData(
        queryKeys.threadDetails(identity.userId, threadId),
        (prev: Awaited<ReturnType<typeof fetchThreadDetails>> | undefined) =>
          prev
            ? {
                ...prev,
                selected_document_ids: updated.selected_document_ids,
              }
            : prev,
      );
      await queryClient.invalidateQueries({
        queryKey: queryKeys.threadDetails(identity.userId, threadId),
      });
    },
  });
}

export function useThreadAssets(threadId: string) {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.threadAssets(identity.userId, threadId),
    queryFn: () => fetchThreadAssets(identity, threadId),
    enabled: isReady && Boolean(threadId),
    retry: false,
  });
}

export function useUserAssets(params: { assetType?: string; limit?: number; enabled?: boolean } = {}) {
  const { identity, isReady } = useMockAuth();
  const assetTypeKey = params.assetType ?? "all";
  return useQuery({
    queryKey: queryKeys.userAssets(identity.userId, assetTypeKey),
    queryFn: () =>
      fetchUserAssets(identity, {
        assetType: params.assetType,
        limit: params.limit ?? 100,
      }),
    enabled: isReady && (params.enabled ?? true),
    retry: false,
  });
}

export function useUploadThreadAsset(threadId: string) {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: (file: File) => uploadThreadAsset(identity, threadId, file),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.threadAssets(identity.userId, threadId),
      });
      await queryClient.invalidateQueries({
        queryKey: ["tenant", identity.userId, "assets"],
      });
    },
  });
}

export function useKnowledgeStats() {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.knowledgeStats(identity.userId),
    queryFn: () => fetchKnowledgeStats(identity),
    enabled: isReady,
    retry: false,
  });
}

export function useDocumentsList(params: ListDocumentsParams) {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.documents(identity.userId, params),
    queryFn: () => fetchDocuments(identity, params),
    enabled: isReady,
    retry: false,
    refetchInterval: (query) => {
      const docs = query.state.data?.documents ?? [];
      return docs.some((doc) => PROCESSING_STATUSES.has(doc.status.toUpperCase()))
        ? ACTIVE_INGESTION_POLL_MS
        : false;
    },
  });
}

export function useUploadDocument() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: (params: UploadDocumentParams) => uploadDocument(identity, params),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["tenant", identity.userId, "documents"],
      });
    },
  });
}

export function useDocumentDetail(documentId: string) {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.documentDetail(identity.userId, documentId),
    queryFn: () => fetchDocumentDetail(identity, documentId),
    enabled: isReady && Boolean(documentId),
    retry: false,
    refetchInterval: (query) => {
      const status = query.state.data?.status?.toUpperCase() ?? "";
      return PROCESSING_STATUSES.has(status) ? ACTIVE_INGESTION_POLL_MS : false;
    },
  });
}

export function useDocumentChunks(
  documentId: string,
  params: { limit?: number; offset?: number; enabled?: boolean } = {},
) {
  const { identity, isReady } = useMockAuth();
  const limit = params.limit ?? 50;
  const offset = params.offset ?? 0;

  return useQuery({
    queryKey: queryKeys.documentChunks(identity.userId, documentId, limit, offset),
    queryFn: () => fetchDocumentChunks(identity, documentId, { limit, offset }),
    enabled: isReady && Boolean(documentId) && (params.enabled ?? true),
    retry: false,
  });
}

export function useReindexDocument() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: (params: { documentId: string; payload: ReindexDocumentRequest }) =>
      reindexDocument(identity, params.documentId, params.payload),
    onSuccess: async (_res, params) => {
      await queryClient.invalidateQueries({
        queryKey: ["tenant", identity.userId, "documents"],
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.documentDetail(identity.userId, params.documentId),
      });
    },
  });
}

export function useRetryDocument() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: (params: { documentId: string; payload?: RetryDocumentRequest }) =>
      retryDocument(identity, params.documentId, params.payload),
    onSuccess: async (_res, params) => {
      await queryClient.invalidateQueries({
        queryKey: ["tenant", identity.userId, "documents"],
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.documentDetail(identity.userId, params.documentId),
      });
    },
  });
}

export function useDeleteDocument() {
  const { identity } = useMockAuth();
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: (documentId: string) => deleteDocument(identity, documentId),
    onSuccess: async (_res, documentId) => {
      queryClient.removeQueries({
        queryKey: queryKeys.documentDetail(identity.userId, documentId),
      });
      await queryClient.invalidateQueries({
        queryKey: ["tenant", identity.userId, "documents"],
      });
    },
  });
}

export function useSearchDocuments() {
  const { identity } = useMockAuth();
  return useMutation({
    retry: false,
    mutationFn: (payload: RAGSearchRequest) => searchDocuments(identity, payload),
  });
}
