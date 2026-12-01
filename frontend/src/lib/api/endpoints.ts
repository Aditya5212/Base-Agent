import { ApiError, apiFetch } from "./client";
import type {
  AgentCloneRequest,
  AgentCreate,
  AgentListResponse,
  AgentResponse,
  AgentUpdate,
  ChatRequest,
  ChatResponse,
  DeleteThreadResponse,
  HealthResponse,
  MockIdentity,
  PingResponse,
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
