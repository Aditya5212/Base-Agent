"use client";

import React, { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { env, type MockUserRole } from "@/lib/env";
import type { MockIdentity } from "@/lib/api/types";

const STORAGE_KEY = "base_agent_mock_identity_v1";
const IDENTITY_EVENT = "base_agent_mock_identity_changed";

export const PRESET_IDENTITIES: Array<{
  label: string;
  description: string;
  identity: MockIdentity;
}> = [
  {
    label: "ui-demo (Builder)",
    description: "Default ordinary builder tenant",
    identity: { userId: "ui-demo", role: "user", email: "ui-demo@baseagent.local" },
  },
  {
    label: "alice-demo (Builder)",
    description: "Secondary ordinary builder tenant for isolation checks",
    identity: { userId: "alice-demo", role: "user", email: "alice-demo@baseagent.local" },
  },
  {
    label: "root (Admin)",
    description: "Seeded local root administrator",
    identity: { userId: "root", role: "root", email: "root@baseagent.ai" },
  },
];

export function defaultIdentity(): MockIdentity {
  return {
    userId: env.defaultUserId,
    role: env.defaultUserRole,
    email:
      env.defaultUserId === "root"
        ? "root@baseagent.ai"
        : `${env.defaultUserId}@baseagent.local`,
  };
}

const DEFAULT_IDENTITY: MockIdentity = defaultIdentity();
let cachedRaw: string | null | undefined;
let cachedIdentity: MockIdentity = DEFAULT_IDENTITY;

function normalizeIdentity(candidate: Partial<MockIdentity>): MockIdentity {
  const userId = (candidate.userId || "").trim() || env.defaultUserId;
  const rawRole = (candidate.role || (userId === "root" ? "root" : "user")).toLowerCase();
  const role: MockUserRole =
    rawRole === "root" || rawRole === "admin" ? rawRole : "user";
  const email =
    (candidate.email || "").trim() ||
    (userId === "root" ? "root@baseagent.ai" : `${userId}@baseagent.local`);
  return { userId, role, email };
}

function subscribeIdentity(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const handler = () => onStoreChange();
  window.addEventListener("storage", handler);
  window.addEventListener(IDENTITY_EVENT, handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener(IDENTITY_EVENT, handler);
  };
}

function getIdentitySnapshot(): MockIdentity {
  if (typeof window === "undefined") {
    return DEFAULT_IDENTITY;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) {
      return cachedIdentity;
    }
    cachedRaw = raw;
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MockIdentity>;
      if (parsed && typeof parsed.userId === "string" && parsed.userId.trim()) {
        cachedIdentity = normalizeIdentity(parsed);
        return cachedIdentity;
      }
    }
  } catch {
    // Ignore corrupt storage entries and fall back to default demo tenant.
  }
  cachedIdentity = DEFAULT_IDENTITY;
  return cachedIdentity;
}

function getServerIdentitySnapshot(): MockIdentity {
  return DEFAULT_IDENTITY;
}

const subscribeNoop = () => () => {};

interface MockAuthContextValue {
  identity: MockIdentity;
  isReady: boolean;
  switchIdentity: (next: Partial<MockIdentity> & { userId: string }) => void;
  resetIdentity: () => void;
}

const MockAuthContext = createContext<MockAuthContextValue | null>(null);

export function MockAuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const identity = useSyncExternalStore(
    subscribeIdentity,
    getIdentitySnapshot,
    getServerIdentitySnapshot,
  );
  const isReady = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );

  const persistAndNotify = useCallback(
    (next: MockIdentity) => {
      const serialized = JSON.stringify(next);
      cachedRaw = serialized;
      cachedIdentity = next;
      try {
        window.localStorage.setItem(STORAGE_KEY, serialized);
      } catch {
        // Ignore storage write errors in restricted browsing modes.
      }
      // Clear all tenant-scoped query caches immediately before notifying subscribers.
      queryClient.clear();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(IDENTITY_EVENT));
      }
    },
    [queryClient],
  );

  const switchIdentity = useCallback(
    (next: Partial<MockIdentity> & { userId: string }) => {
      persistAndNotify(normalizeIdentity(next));
    },
    [persistAndNotify],
  );

  const resetIdentity = useCallback(() => {
    persistAndNotify(DEFAULT_IDENTITY);
  }, [persistAndNotify]);

  const value = useMemo(
    () => ({
      identity,
      isReady,
      switchIdentity,
      resetIdentity,
    }),
    [identity, isReady, switchIdentity, resetIdentity],
  );

  return <MockAuthContext.Provider value={value}>{children}</MockAuthContext.Provider>;
}

export function useMockAuth(): MockAuthContextValue {
  const ctx = useContext(MockAuthContext);
  if (!ctx) {
    throw new Error("useMockAuth must be used inside MockAuthProvider");
  }
  return ctx;
}
