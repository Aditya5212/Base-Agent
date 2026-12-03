/**
 * document-detail-view.test.tsx
 * Component tests for Document & Chunk Inspector page/modal, highlighted citation chunk,
 * keyword filtering, signed URL refresh, and safe `returnTo` conversation navigation.
 */

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { MockAuthProvider } from "@/features/auth/mock-auth-context";

import { DocumentDetailView } from "./document-detail-view";

vi.mock("next/navigation", () => ({
  usePathname: () => "/knowledge/doc-123",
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

function renderDetail(props: Partial<React.ComponentProps<typeof DocumentDetailView>> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MockAuthProvider>
        <DocumentDetailView documentId="doc-123" {...props} />
      </MockAuthProvider>
    </QueryClientProvider>,
  );
}

describe("DocumentDetailView", () => {
  it("renders metadata, chunks, cited highlight, keyword filter, and returnTo back link", async () => {
    let downloadSignCount = 0;
    let reindexBody: Record<string, unknown> | null = null;
    let inlinePreviewRequested = false;

    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    if (!URL.createObjectURL) {
      Object.defineProperty(URL, "createObjectURL", {
        writable: true,
        value: vi.fn(() => "blob:preview-1"),
      });
    } else {
      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview-1");
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, "revokeObjectURL", {
        writable: true,
        value: vi.fn(),
      });
    }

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
      if (url.endsWith("/documents/doc-123/chunks?limit=50&offset=0")) {
        return jsonResponse({
          document_id: "doc-123",
          file_name: "handbook.md",
          total_chunks: 2,
          chunks: [
            {
              id: "chunk-0",
              chunk_index: 0,
              token_count: 42,
              section_header: "Intro",
              content: "General welcome overview.",
              preview: "General welcome overview.",
              metadata: {},
            },
            {
              id: "chunk-1",
              chunk_index: 1,
              token_count: 64,
              section_header: "Warranty > Returns",
              content: "Returns are accepted within 30 days with receipt.",
              preview: "Returns are accepted within 30 days...",
              metadata: {},
            },
          ],
        });
      }
      if (url.endsWith("/documents/doc-123")) {
        downloadSignCount += 1;
        return jsonResponse({
          id: "doc-123",
          thread_id: "thread-a",
          file_name: "handbook.md",
          mime_type: "text/markdown",
          file_size: 2048,
          formatted_size: "2.00 KB",
          status: "INDEXED",
          error_message: null,
          indexing_config: { preset: "balanced", index_graph: false },
          provider_status: { hybrid: "INDEXED", lightrag: "SKIPPED" },
          chunks_count: 2,
          r2_key: "documents/ui-demo/threads/thread-a/doc-123_handbook.md",
          download_url: `https://r2.example/signed-${downloadSignCount}`,
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:01:00Z",
        });
      }
      if (url.endsWith("/documents/doc-123/reindex") && init?.method === "POST") {
        reindexBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({
          document_id: "doc-123",
          thread_id: "thread-a",
          file_name: "handbook.md",
          previous_chunks: 2,
          new_chunks: 0,
          preset: String(reindexBody.preset ?? "balanced"),
          status: "PARSING",
          error_message: null,
          message: "Queued reindex",
        }, 202);
      }
      if (url.includes("/documents/doc-123/download?inline=true")) {
        inlinePreviewRequested = true;
        return new Response("hello preview", {
          status: 200,
          headers: { "content-type": "text/markdown" },
        });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderDetail({
      highlightedChunkId: "chunk-1",
      returnTo: "/agents/agent-1/playground/thread-a",
    });

    expect(await screen.findByText("handbook.md")).toBeInTheDocument();
    expect(await screen.findByText("Cited source")).toBeInTheDocument();
    expect(screen.getByText("Warranty > Returns")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to conversation" })).toHaveAttribute(
      "href",
      "/agents/agent-1/playground/thread-a",
    );

    const signedLink = screen.getByRole("link", { name: /Signed R2 link/i });
    expect(signedLink).toHaveAttribute("href", "https://r2.example/signed-1");

    await user.click(screen.getByRole("button", { name: /Refresh URL & status/i }));
    await vi.waitFor(() => {
      expect(screen.getByRole("link", { name: /Signed R2 link/i })).toHaveAttribute(
        "href",
        "https://r2.example/signed-2",
      );
    });

    await user.type(screen.getByLabelText("Filter loaded chunks"), "30 days");
    expect(screen.queryByText("General welcome overview.")).not.toBeInTheDocument();
    expect(
      screen.getByText("Returns are accepted within 30 days with receipt."),
    ).toBeInTheDocument();

    // Provider status & inline preview (?inline=true) + reindex graph option
    expect(screen.getByText("hybrid: INDEXED")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await vi.waitFor(() => expect(inlinePreviewRequested).toBe(true));
    expect(openSpy).toHaveBeenCalled();

    await user.selectOptions(screen.getByLabelText("Reindex preset:"), "high_precision");
    await user.click(screen.getByLabelText("Graph index"));
    await user.click(screen.getByRole("button", { name: "Reindex" }));
    await vi.waitFor(() => expect(reindexBody).not.toBeNull());
    expect(reindexBody).toEqual({ preset: "high_precision", index_graph: true });
  });
});
