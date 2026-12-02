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

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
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
          indexing_config: { preset: "balanced" },
          provider_status: {},
          chunks_count: 2,
          r2_key: "documents/ui-demo/threads/thread-a/doc-123_handbook.md",
          download_url: `https://r2.example/signed-${downloadSignCount}`,
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:01:00Z",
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
  });
});
