/**
 * recent-threads.ts
 * Device-local thread index ("Recent on this device") scoped per mock tenant in localStorage.
 *
 * Backend provides message history per thread_id but no server-side thread list endpoint yet.
 * Transcript content always hydrates from GET /chat/{thread_id}/history; this store tracks
 * only lightweight navigation pointers and prompt previews on the current browser.
 */

// ---- Constants -----------------------------------------------------------

const STORAGE_PREFIX = "base_agent.recent_threads.";
const MAX_RECENT_THREADS = 25;
const PREVIEW_MAX_LENGTH = 72;

// ---- Types ---------------------------------------------------------------

export interface RecentThreadEntry {
  threadId: string;
  agentId: string;
  preview: string;
  updatedAt: string;
}

// ---- Public API ----------------------------------------------------------

/**
 * Returns recent device-local threads for a tenant, optionally filtered to one agent.
 */
export function readRecentThreads(
  userId: string,
  agentId?: string,
): RecentThreadEntry[] {
  const entries = readRawList(userId);
  const filtered = agentId
    ? entries.filter((entry) => entry.agentId === agentId)
    : entries;
  return [...filtered].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Upserts a thread entry for `(userId, threadId)` and caps history size cleanly.
 */
export function recordRecentThread(
  userId: string,
  entry: Omit<RecentThreadEntry, "updatedAt"> & { updatedAt?: string },
): RecentThreadEntry[] {
  const normalizedPreview = collapsePreview(entry.preview);
  const nextItem: RecentThreadEntry = {
    threadId: entry.threadId,
    agentId: entry.agentId,
    preview: normalizedPreview,
    updatedAt: entry.updatedAt ?? new Date().toISOString(),
  };

  const existing = readRawList(userId).filter(
    (item) => item.threadId !== nextItem.threadId,
  );
  const nextList = [nextItem, ...existing].slice(0, MAX_RECENT_THREADS);
  writeRawList(userId, nextList);
  return nextList;
}

/**
 * Removes a single thread pointer from device-local storage (for example after DELETE /chat/{id}).
 */
export function removeRecentThread(userId: string, threadId: string): void {
  const remaining = readRawList(userId).filter((item) => item.threadId !== threadId);
  writeRawList(userId, remaining);
}

// ---- Internal helpers ----------------------------------------------------

function storageKey(userId: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(userId || "ui-demo")}`;
}

function collapsePreview(text: string): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (!singleLine) {
    return "Untitled conversation";
  }
  if (singleLine.length <= PREVIEW_MAX_LENGTH) {
    return singleLine;
  }
  return `${singleLine.slice(0, PREVIEW_MAX_LENGTH - 3)}...`;
}

function readRawList(userId: string): RecentThreadEntry[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isValidEntry);
  } catch {
    return [];
  }
}

function writeRawList(userId: string, entries: RecentThreadEntry[]): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(entries));
  } catch {
    // Ignore storage quota or private-browsing exceptions.
  }
}

function isValidEntry(value: unknown): value is RecentThreadEntry {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.threadId === "string" &&
    candidate.threadId.length > 0 &&
    typeof candidate.agentId === "string" &&
    typeof candidate.preview === "string" &&
    typeof candidate.updatedAt === "string"
  );
}
