import { ApiError, apiFetch } from "./client";
import type {
  AgentListResponse,
  HealthResponse,
  MockIdentity,
  PingResponse,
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
