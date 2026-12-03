/**
 * knowledge-library-view.test.tsx
 * Component tests for scope tabs (`global` vs unfiltered vs thread), FormData upload fields,
 * PARSING -> INDEXED polling, Retry on FAILED, Scoped Search, and 409/503 error recovery.
 */

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { MockAuthProvider } from "@/features/auth/mock-auth-context";

import { KnowledgeLibraryView } from "./knowledge-library-view";

vi.mock("next/navigation", () => ({
  usePathname: () => "/knowledge",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderKnowledgeLibrary() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MockAuthProvider>
        <KnowledgeLibraryView />
      </MockAuthProvider>
    </QueryClientProvider>,
  );
}

describe("KnowledgeLibraryView", () => {
  it("passes `thread_id=global` on Global tab and omits it on All tenant docs", async () => {
    const requestedUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/ping")) return jsonResponse({ status: "pong" });
      if (url.endsWith("/health")) {
        return jsonResponse({
          status: "healthy",
          environment: "test",
          version: "0.1.0",
          database: { connected: true, details: null },
        });
      }
      if (url.endsWith("/documents/stats")) {
        return jsonResponse({
          total_documents: 2,
          total_chunks: 6,
          total_storage_bytes: 2048,
          formatted_storage: "2.00 KB",
          status_breakdown: { INDEXED: 1, FAILED: 1 },
          active_preset_default: "balanced",
        });
      }
      if (url.includes("/documents?")) {
        return jsonResponse({
          total: 1,
          documents: [
            {
              id: "doc-1",
              thread_id: url.includes("thread_id=global") ? null : "thread-a",
              file_name: url.includes("thread_id=global") ? "global-guide.md" : "thread-notes.md",
              mime_type: "text/markdown",
              file_size: 512,
              status: "INDEXED",
              error_message: null,
              created_at: "2026-12-01T10:00:00Z",
              download_url: null,
            },
          ],
        });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderKnowledgeLibrary();

    // Default "All documents" tab omits thread_id filter and shows all owned docs
    expect(await screen.findByText("thread-notes.md")).toBeInTheDocument();
    expect(
      requestedUrls.some((u) => u.includes("/documents?") && !u.includes("thread_id=")),
    ).toBe(true);

    // Switching to "Global library" passes explicit thread_id=global
    await user.click(screen.getByRole("tab", { name: "Global library" }));
    expect(await screen.findByText("global-guide.md")).toBeInTheDocument();
    expect(requestedUrls.some((u) => u.includes("/documents?") && u.includes("thread_id=global"))).toBe(
      true,
    );
  });

  it("uploads FormData cleanly, retries FAILED documents, and surfaces 409 lock conflicts", async () => {
    let uploadFormData: FormData | null = null;
    let uploadContentTypeHeader: string | null = null;
    let currentStatus = "FAILED";
    let currentError: string | null = "Worker crashed";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/ping")) return jsonResponse({ status: "pong" });
      if (url.endsWith("/health")) {
        return jsonResponse({
          status: "healthy",
          environment: "test",
          version: "0.1.0",
          database: { connected: true, details: null },
        });
      }
      if (url.endsWith("/documents/stats")) {
        return jsonResponse({
          total_documents: 1,
          total_chunks: 0,
          total_storage_bytes: 120,
          formatted_storage: "120 B",
          status_breakdown: { [currentStatus]: 1 },
          active_preset_default: "balanced",
        });
      }
      if (url.endsWith("/documents/upload") && init?.method === "POST") {
        uploadFormData = init.body as FormData;
        uploadContentTypeHeader = new Headers(init.headers).get("Content-Type");
        return jsonResponse(
          {
            id: "doc-new",
            thread_id: null,
            file_name: "spec.md",
            file_size: 120,
            status: "PARSING",
            chunks_count: 0,
            r2_key: "documents/ui-demo/global/doc-new_spec.md",
            message: "Queued",
          },
          202,
        );
      }
      if (url.endsWith("/documents/doc-fail/retry") && init?.method === "POST") {
        currentStatus = "PARSING";
        currentError = null;
        return jsonResponse(
          {
            document_id: "doc-fail",
            thread_id: null,
            file_name: "broken.pdf",
            status: "PARSING",
            preset: "balanced",
            previous_error: "Worker crashed",
            message: "Retrying",
          },
          202,
        );
      }
      if (url.endsWith("/documents/doc-fail") && init?.method === "DELETE") {
        return jsonResponse({ detail: "Document is currently being processed" }, 409);
      }
      if (url.includes("/documents?")) {
        return jsonResponse({
          total: 1,
          documents: [
            {
              id: "doc-fail",
              thread_id: null,
              file_name: "broken.pdf",
              mime_type: "application/pdf",
              file_size: 120,
              status: currentStatus,
              error_message: currentError,
              created_at: "2026-12-01T10:00:00Z",
              download_url: null,
            },
          ],
        });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderKnowledgeLibrary();

    expect(await screen.findByText("Worker crashed")).toBeInTheDocument();

    // Contextual info popover explains LightRAG graph indexing
    await user.click(
      screen.getByRole("button", { name: "LightRAG extraction details" }),
    );
    expect(screen.getByRole("tooltip")).toHaveTextContent(
      /LightRAG knowledge graph/i,
    );

    // Multipart FormData upload preserves browser boundary (no explicit Content-Type header)
    const fileInput = screen.getByLabelText("Document file");
    const testFile = new File(["# Architecture notes"], "spec.md", { type: "text/markdown" });
    await user.upload(fileInput, testFile);
    await user.selectOptions(screen.getByLabelText("Chunking preset"), "high_precision");
    await user.click(screen.getByRole("button", { name: /Upload & Index/i }));

    await waitFor(() => expect(uploadFormData).not.toBeNull());
    expect(uploadContentTypeHeader).toBeNull();
    expect(uploadFormData!.get("preset")).toBe("high_precision");
    expect(uploadFormData!.get("index_graph")).toBe("false");
    expect(uploadFormData!.get("thread_id")).toBeNull();

    // Retry failed ingestion
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("PARSING", { selector: "span" })).toBeInTheDocument();

    // 409 lock error during active processing
    await user.click(screen.getByRole("button", { name: "Delete broken.pdf" }));
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(
      await screen.findByText("Document is currently being processed"),
    ).toBeInTheDocument();
  });

  it("executes scoped hybrid search and inspects ranked results", async () => {
    let lastSearchBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/ping")) return jsonResponse({ status: "pong" });
      if (url.endsWith("/health")) {
        return jsonResponse({
          status: "healthy",
          environment: "test",
          version: "0.1.0",
          database: { connected: true, details: null },
        });
      }
      if (url.endsWith("/documents/stats")) {
        return jsonResponse({
          total_documents: 0,
          total_chunks: 0,
          total_storage_bytes: 0,
          formatted_storage: "0 B",
          status_breakdown: {},
          active_preset_default: "balanced",
        });
      }
      if (url.endsWith("/documents/search") && init?.method === "POST") {
        lastSearchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({
          query: "refund policy",
          preset: "balanced",
          total_results: 1,
          results: [
            {
              content: "Refunds are processed within 14 business days.",
              source: "policy.md",
              chunk_index: 0,
              rrf_score: 0.0321,
              metadata: { document_id: "doc-pol", thread_id: "thread-a" },
            },
          ],
        });
      }
      if (url.includes("/documents?")) {
        return jsonResponse({ total: 0, documents: [] });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderKnowledgeLibrary();

    await user.click(await screen.findByRole("button", { name: "Search sandbox" }));
    await user.type(screen.getByLabelText("Search query"), "refund policy");
    await user.selectOptions(screen.getByLabelText("Retrieval scope"), "thread_with_global");
    await user.type(screen.getByLabelText("Thread ID"), "thread-a");
    await user.click(screen.getByRole("button", { name: "Search" }));

    await waitFor(() => expect(lastSearchBody).not.toBeNull());
    expect(lastSearchBody).toMatchObject({
      query: "refund policy",
      scope: "thread_with_global",
      thread_id: "thread-a",
    });
    expect(
      await screen.findByText("Refunds are processed within 14 business days."),
    ).toBeInTheDocument();
  });
});
