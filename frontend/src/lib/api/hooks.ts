"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMockAuth } from "@/features/auth/mock-auth-context";
import { ApiError } from "./client";
import {
  createUserAccount,
  fetchAgents,
  fetchCapabilities,
  fetchCurrentUser,
  fetchHealth,
  fetchPing,
  type ListAgentsParams,
} from "./endpoints";
import type { UserCreate } from "./types";

export const queryKeys = {
  ping: () => ["system", "ping"] as const,
  health: () => ["system", "health"] as const,
  capabilities: (userId: string) => ["tenant", userId, "capabilities"] as const,
  me: (userId: string) => ["tenant", userId, "me"] as const,
  agents: (userId: string, params: ListAgentsParams) =>
    ["tenant", userId, "agents", params.page ?? 1, params.pageSize ?? 20, params.search ?? ""] as const,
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
