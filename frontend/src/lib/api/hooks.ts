"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMockAuth } from "@/features/auth/mock-auth-context";
import { ApiError } from "./client";
import {
  cloneAgent,
  createAgent,
  createUserAccount,
  deleteAgent,
  deleteThread,
  fetchAgent,
  fetchAgents,
  fetchCapabilities,
  fetchCurrentUser,
  fetchHealth,
  fetchPing,
  fetchThreadHistory,
  sendChatMessage,
  setDefaultAgent,
  updateAgent,
  type ListAgentsParams,
} from "./endpoints";
import type {
  AgentCloneRequest,
  AgentCreate,
  AgentUpdate,
  ChatRequest,
  UserCreate,
} from "./types";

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

export function useThreadHistory(threadId: string) {
  const { identity, isReady } = useMockAuth();
  return useQuery({
    queryKey: queryKeys.threadHistory(identity.userId, threadId),
    queryFn: () => fetchThreadHistory(identity, threadId),
    enabled: isReady && Boolean(threadId),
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
    },
  });
}
