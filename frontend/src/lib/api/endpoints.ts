import { ApiError, apiBlobFetch, apiFetch } from "./client";
import type {
  AgentCloneRequest,
  AgentCreate,
  AgentListResponse,
  AgentResponse,
  AgentUpdate,
  ChatRequest,
  ChatResponse,
  DeleteDocumentResponse,
  DeleteThreadResponse,
  DocumentChunksListResponse,
  DocumentDetailResponse,
  DocumentListResponse,
  DocumentRetryResponse,
  DocumentUploadResponse,
  HealthResponse,
  KnowledgeBaseStatsResponse,
  MockIdentity,
  PingResponse,
  RAGSearchRequest,
  RAGSearchResponse,
  RagPreset,
  ReindexDocumentRequest,
  ReindexDocumentResponse,
  RetryDocumentRequest,
  ThreadAssetItem,
  ThreadAssetUploadResponse,
  ThreadContextResponse,
  ThreadContextUpdateRequest,
  ThreadDetailsResponse,
  ThreadHistoryResponse,
  UserCreate,
  UserResponse,
  WorkflowCapabilities,
} from "./types";

export interface ListAgentsParams {
  page?: number;
  pageSize?: number;
  search?: string;
}

export async function fetchPing(identity: MockIdentity): Promise<PingResponse> {
  return apiFetch<PingResponse>("/ping", { identity, method: "GET" });
}

export async function fetchHealth(identity: MockIdentity): Promise<HealthResponse> {
  try {
    return await apiFetch<HealthResponse>("/health", { identity, method: "GET" });
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.status === 503 &&
      err.payload &&
      typeof err.payload === "object" &&
      "status" in err.payload
    ) {
      return err.payload as HealthResponse;
    }
    throw err;
  }
}

export async function fetchCapabilities(identity: MockIdentity): Promise<WorkflowCapabilities> {
  return apiFetch<WorkflowCapabilities>("/workflows/capabilities", { identity, method: "GET" });
}

export async function fetchCurrentUser(identity: MockIdentity): Promise<UserResponse> {
  return apiFetch<UserResponse>("/users/me", {
    identity,
    method: "GET",
    query: { include_stats: true },
  });
}

export async function createUserAccount(
  identity: MockIdentity,
  payload: UserCreate,
): Promise<UserResponse> {
  return apiFetch<UserResponse>("/users", {
    identity,
    method: "POST",
    json: payload,
  });
}

export async function fetchAgents(
  identity: MockIdentity,
  params: ListAgentsParams = {},
): Promise<AgentListResponse> {
  return apiFetch<AgentListResponse>("/agents", {
    identity,
    method: "GET",
    query: {
      page: params.page ?? 1,
      page_size: params.pageSize ?? 20,
      search: params.search?.trim() || undefined,
    },
  });
}

export async function fetchAgent(
  identity: MockIdentity,
  agentId: string,
): Promise<AgentResponse> {
  return apiFetch<AgentResponse>(`/agents/${encodeURIComponent(agentId)}`, {
    identity,
    method: "GET",
  });
}

export async function createAgent(
  identity: MockIdentity,
  payload: AgentCreate,
): Promise<AgentResponse> {
  return apiFetch<AgentResponse>("/agents", {
    identity,
    method: "POST",
    json: payload,
  });
}

export async function updateAgent(
  identity: MockIdentity,
  agentId: string,
  payload: AgentUpdate,
): Promise<AgentResponse> {
  return apiFetch<AgentResponse>(`/agents/${encodeURIComponent(agentId)}`, {
    identity,
    method: "PUT",
    json: payload,
  });
}

export async function deleteAgent(identity: MockIdentity, agentId: string): Promise<void> {
  return apiFetch<void>(`/agents/${encodeURIComponent(agentId)}`, {
    identity,
    method: "DELETE",
  });
}

export async function cloneAgent(
  identity: MockIdentity,
  agentId: string,
  payload: AgentCloneRequest = {},
): Promise<AgentResponse> {
  return apiFetch<AgentResponse>(`/agents/${encodeURIComponent(agentId)}/clone`, {
    identity,
    method: "POST",
    json: payload,
  });
}

export async function setDefaultAgent(
  identity: MockIdentity,
  agentId: string,
): Promise<AgentResponse> {
  return apiFetch<AgentResponse>(`/agents/${encodeURIComponent(agentId)}/set-default`, {
    identity,
    method: "POST",
  });
}

export async function sendChatMessage(
  identity: MockIdentity,
  payload: ChatRequest,
  signal?: AbortSignal,
): Promise<ChatResponse> {
  return apiFetch<ChatResponse>("/chat", {
    identity,
    method: "POST",
    json: payload,
    signal,
  });
}

export async function fetchThreadHistory(
  identity: MockIdentity,
  threadId: string,
): Promise<ThreadHistoryResponse> {
  return apiFetch<ThreadHistoryResponse>(`/chat/${encodeURIComponent(threadId)}/history`, {
    identity,
    method: "GET",
  });
}

export async function deleteThread(
  identity: MockIdentity,
  threadId: string,
): Promise<DeleteThreadResponse> {
  return apiFetch<DeleteThreadResponse>(`/chat/${encodeURIComponent(threadId)}`, {
    identity,
    method: "DELETE",
  });
}

export async function fetchThreadDetails(
  identity: MockIdentity,
  threadId: string,
): Promise<ThreadDetailsResponse> {
  return apiFetch<ThreadDetailsResponse>(`/chat/${encodeURIComponent(threadId)}/details`, {
    identity,
    method: "GET",
  });
}

export async function fetchThreadAssets(
  identity: MockIdentity,
  threadId: string,
): Promise<ThreadAssetItem[]> {
  return apiFetch<ThreadAssetItem[]>(`/chat/${encodeURIComponent(threadId)}/assets`, {
    identity,
    method: "GET",
  });
}

export async function fetchUserAssets(
  identity: MockIdentity,
  params: { assetType?: string; limit?: number; offset?: number } = {},
): Promise<ThreadAssetItem[]> {
  return apiFetch<ThreadAssetItem[]>("/chat/assets", {
    identity,
    method: "GET",
    query: {
      asset_type: params.assetType || undefined,
      limit: params.limit ?? 100,
      offset: params.offset ?? 0,
    },
  });
}

export async function updateThreadContext(
  identity: MockIdentity,
  threadId: string,
  payload: ThreadContextUpdateRequest,
): Promise<ThreadContextResponse> {
  return apiFetch<ThreadContextResponse>(`/chat/${encodeURIComponent(threadId)}/context`, {
    identity,
    method: "PUT",
    json: payload,
  });
}

export async function uploadThreadAsset(
  identity: MockIdentity,
  threadId: string,
  file: File,
): Promise<ThreadAssetUploadResponse> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("user_id", identity.userId);

  return apiFetch<ThreadAssetUploadResponse>(`/chat/${encodeURIComponent(threadId)}/assets`, {
    identity,
    method: "POST",
    body: formData,
  });
}

export interface ListDocumentsParams {
  threadId?: string | null;
  search?: string;
  statusFilter?: string;
  limit?: number;
  offset?: number;
}

export async function fetchKnowledgeStats(
  identity: MockIdentity,
): Promise<KnowledgeBaseStatsResponse> {
  return apiFetch<KnowledgeBaseStatsResponse>("/documents/stats", {
    identity,
    method: "GET",
  });
}

export async function fetchDocuments(
  identity: MockIdentity,
  params: ListDocumentsParams = {},
): Promise<DocumentListResponse> {
  return apiFetch<DocumentListResponse>("/documents", {
    identity,
    method: "GET",
    query: {
      thread_id: params.threadId || undefined,
      search: params.search?.trim() || undefined,
      status_filter: params.statusFilter?.trim() || undefined,
      limit: params.limit ?? 50,
      offset: params.offset ?? 0,
    },
  });
}

export interface UploadDocumentParams {
  file: File;
  threadId?: string | null;
  preset?: RagPreset;
  indexGraph?: boolean;
}

export async function uploadDocument(
  identity: MockIdentity,
  params: UploadDocumentParams,
): Promise<DocumentUploadResponse> {
  const targetThreadId =
    params.threadId && params.threadId !== "global" ? params.threadId.trim() : "";

  if (targetThreadId) {
    // Ensure a fresh Playground thread exists in PostgreSQL before thread-scoped document admission.
    await fetchThreadDetails(identity, targetThreadId);
  }

  const formData = new FormData();
  formData.append("file", params.file);
  if (targetThreadId) {
    formData.append("thread_id", targetThreadId);
  }
  formData.append("preset", params.preset ?? "balanced");
  formData.append("index_graph", String(Boolean(params.indexGraph)));

  return apiFetch<DocumentUploadResponse>("/documents/upload", {
    identity,
    method: "POST",
    body: formData,
  });
}

export async function fetchDocumentDetail(
  identity: MockIdentity,
  documentId: string,
): Promise<DocumentDetailResponse> {
  return apiFetch<DocumentDetailResponse>(`/documents/${encodeURIComponent(documentId)}`, {
    identity,
    method: "GET",
  });
}

export async function fetchDocumentChunks(
  identity: MockIdentity,
  documentId: string,
  params: { limit?: number; offset?: number } = {},
): Promise<DocumentChunksListResponse> {
  return apiFetch<DocumentChunksListResponse>(
    `/documents/${encodeURIComponent(documentId)}/chunks`,
    {
      identity,
      method: "GET",
      query: {
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
      },
    },
  );
}

export async function reindexDocument(
  identity: MockIdentity,
  documentId: string,
  payload: ReindexDocumentRequest,
): Promise<ReindexDocumentResponse> {
  return apiFetch<ReindexDocumentResponse>(
    `/documents/${encodeURIComponent(documentId)}/reindex`,
    {
      identity,
      method: "POST",
      json: payload,
    },
  );
}

export async function retryDocument(
  identity: MockIdentity,
  documentId: string,
  payload: RetryDocumentRequest = {},
): Promise<DocumentRetryResponse> {
  return apiFetch<DocumentRetryResponse>(
    `/documents/${encodeURIComponent(documentId)}/retry`,
    {
      identity,
      method: "POST",
      json: payload,
    },
  );
}

export async function deleteDocument(
  identity: MockIdentity,
  documentId: string,
): Promise<DeleteDocumentResponse> {
  return apiFetch<DeleteDocumentResponse>(`/documents/${encodeURIComponent(documentId)}`, {
    identity,
    method: "DELETE",
  });
}

export async function downloadDocumentBlob(
  identity: MockIdentity,
  documentId: string,
  inline = false,
): Promise<{ blob: Blob; filename: string | null; contentType: string }> {
  return apiBlobFetch(`/documents/${encodeURIComponent(documentId)}/download`, {
    identity,
    method: "GET",
    query: { inline },
  });
}

export async function searchDocuments(
  identity: MockIdentity,
  payload: RAGSearchRequest,
): Promise<RAGSearchResponse> {
  return apiFetch<RAGSearchResponse>("/documents/search", {
    identity,
    method: "POST",
    json: payload,
  });
}
