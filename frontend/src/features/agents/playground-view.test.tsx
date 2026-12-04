/**
 * playground-view.test.tsx
 * Component tests for Agent Playground sync & SSE chat turns, reload hydration,
 * dropped-stream history recovery, and duplicate submit prevention.
 */

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { MockAuthProvider } from "@/features/auth/mock-auth-context";

import { PlaygroundView } from "./playground-view";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents/agent-1/playground/thread-1",
  useRouter: () => ({
    push: pushMock,
    replace: pushMock,
  }),
}));

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderPlayground(agentId = "agent-1", threadId = "thread-1") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MockAuthProvider>
        <PlaygroundView agentId={agentId} threadId={threadId} />
      </MockAuthProvider>
    </QueryClientProvider>,
  );
}

describe("PlaygroundView", () => {
  it("hydrates history on load and supports streaming SSE responses with reasoning", async () => {
    const messages: Array<{
      role: string;
      content: string;
      tool_calls?: Array<{ id: string; name: string; args: Record<string, unknown>; status: string }>;
    }> = [
      { role: "human", content: "Earlier prompt" },
      { role: "ai", content: "Earlier persisted answer" },
    ];
    let finishStream!: () => void;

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
      if (url.endsWith("/agents/agent-1")) {
        return jsonResponse({
          id: "agent-1",
          user_id: "ui-demo",
          name: "Support Bot",
          description: "Support test agent",
          config: { model: { model_id: "deepseek-flash" } },
          is_default: true,
          is_published: false,
          version: 1,
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
        });
      }
      if (url.endsWith("/chat/thread-1/history")) {
        return jsonResponse({
          thread_id: "thread-1",
          total_messages: messages.length,
          messages: [...messages],
        });
      }
      if (url.endsWith("/chat/stream") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { message: string };
        messages.push({ role: "human", content: body.message });
        messages.push({
          role: "ai",
          content: "Support desk: Hello!",
          tool_calls: [
            {
              id: "tc-hello",
              name: "hybrid_document_search",
              args: { query: "support policy" },
              status: "completed",
            },
          ],
        });

        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: tool_call_start\ndata: {"type":"tool_call_start","call_id":"tc-hello","name":"hybrid_document_search","args":{"query":"support policy"}}\n\n',
              ),
            );
            controller.enqueue(
              encoder.encode(
                'event: tool_call_end\ndata: {"type":"tool_call_end","call_id":"tc-hello","name":"hybrid_document_search","status":"completed","preview":"RAW_CHUNK_SHOULD_NOT_SHOW"}\n\n',
              ),
            );
            controller.enqueue(
              encoder.encode(
                'event: reasoning\ndata: {"type":"reasoning","delta":"Checking policy"}\n\n',
              ),
            );
            finishStream = () => {
              controller.enqueue(
                encoder.encode(
                  'event: end\ndata: {"type":"end","thread_id":"thread-1","user_id":"ui-demo","response":"Support desk: Hello!","model":"deepseek-flash","history_length":4}\n\n',
                ),
              );
              controller.close();
            };
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderPlayground();

    expect(await screen.findByText("Earlier persisted answer")).toBeInTheDocument();

    const input = screen.getByLabelText("Message to agent");
    await user.type(input, "Say hello");
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect((await screen.findAllByText("Reasoning...")).length).toBeGreaterThan(0);
    finishStream();

    expect(await screen.findByText("Support desk: Hello!")).toBeInTheDocument();
    expect(screen.getAllByText("Say hello")).toHaveLength(1);
    expect(screen.getAllByText("Support desk: Hello!")).toHaveLength(1);
    expect(screen.getByText("hybrid_document_search")).toBeInTheDocument();
    expect(screen.getByText(/support policy/)).toBeInTheDocument();
    expect(screen.queryByText(/RAW_CHUNK_SHOULD_NOT_SHOW/)).not.toBeInTheDocument();
  });

  it("renders Markdown tables, KaTeX math equations, and opens inline Configure Agent side panel", async () => {
    const messages = [
      { role: "human", content: "Explain null space" },
      { role: "ai", content: "" },
      { role: "tool", content: "No relevant documents found" },
      {
        role: "ai",
        content:
          "## Null Space\n\nFor matrix $A$, the null space satisfies:\n\n$$Ax = 0$$\n\n| Space | Rule |\n| --- | --- |\n| Null | Ax=0 |",
      },
    ];

    let putBody: Record<string, unknown> | null = null;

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
      if (url.endsWith("/agents/agent-1") && init?.method === "PUT") {
        putBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({
          id: "agent-1",
          user_id: "ui-demo",
          name: "Linear Algebra Tutor",
          description: null,
          config: putBody.config,
          is_default: true,
          is_published: false,
          version: 2,
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:05:00Z",
        });
      }
      if (url.endsWith("/agents/agent-1")) {
        return jsonResponse({
          id: "agent-1",
          user_id: "ui-demo",
          name: "Support Bot",
          description: null,
          config: {
            identity: {
              system_prompt: "You are a helpful math tutor.",
              locale: "English",
              response_format: "markdown",
            },
            model: { model_id: "deepseek-flash", provider: "deepseek", temperature: 0.7, max_tokens: 4096 },
            tools: [{ tool_id: "calculator", enabled: true }],
          },
          is_default: true,
          is_published: false,
          version: 1,
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
        });
      }
      if (url.endsWith("/chat/thread-math/history")) {
        return jsonResponse({
          thread_id: "thread-math",
          total_messages: messages.length,
          messages,
        });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    const { container } = renderPlayground("agent-1", "thread-math");

    expect(await screen.findByRole("heading", { name: "Null Space" })).toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(container.querySelector(".katex")).not.toBeNull();
    expect(screen.getByText("Tool output")).toBeInTheDocument();

    // Open Configure Agent left side panel without leaving Playground
    await user.click(screen.getByRole("button", { name: "Configure agent" }));
    const nameInput = await screen.findByLabelText("Name");
    await user.clear(nameInput);
    await user.type(nameInput, "Linear Algebra Tutor");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(putBody).not.toBeNull());
    expect((putBody!.config as Record<string, unknown>).tools).toEqual([
      { tool_id: "calculator", enabled: true },
    ]);
  });

  it("prevents duplicate submissions while a synchronous turn is in flight", async () => {
    let chatPostCount = 0;
    let resolveChat!: (res: Response) => void;

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith("/ping")) return Promise.resolve(jsonResponse({ status: "pong" }));
      if (url.endsWith("/health")) {
        return Promise.resolve(
          jsonResponse({
            status: "healthy",
            environment: "test",
            version: "0.1.0",
            database: { connected: true, details: null },
          }),
        );
      }
      if (url.endsWith("/agents/agent-1")) {
        return Promise.resolve(
          jsonResponse({
            id: "agent-1",
            user_id: "ui-demo",
            name: "Support Bot",
            description: null,
            config: { model: { model_id: "deepseek-flash" } },
            is_default: true,
            is_published: false,
            version: 1,
            created_at: "2026-12-01T10:00:00Z",
            updated_at: "2026-12-01T10:00:00Z",
          }),
        );
      }
      if (url.endsWith("/chat/thread-2/history")) {
        return Promise.resolve(
          jsonResponse({ thread_id: "thread-2", total_messages: 0, messages: [] }),
        );
      }
      if (url.endsWith("/chat") && init?.method === "POST") {
        chatPostCount += 1;
        return new Promise<Response>((resolve) => {
          resolveChat = resolve;
        });
      }
      return Promise.resolve(jsonResponse({}, 404));
    });

    const user = userEvent.setup();
    renderPlayground("agent-1", "thread-2");

    await screen.findByText(/Start a conversation/i);
    await user.selectOptions(screen.getByLabelText("Response mode"), "sync");

    const input = screen.getByLabelText("Message to agent");
    await user.type(input, "Ping once");

    const sendButton = screen.getByRole("button", { name: "Send" });
    await user.click(sendButton);
    await user.click(sendButton);

    expect(chatPostCount).toBe(1);

    resolveChat(
      jsonResponse({
        thread_id: "thread-2",
        user_id: "ui-demo",
        agent_id: "agent-1",
        response: "Pong",
        model: "deepseek-flash",
        history_length: 2,
      }),
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send" })).toBeDisabled(),
    );
  });

  it("refetches history and restores draft when a stream interrupts mid-turn", async () => {
    let historyFetches = 0;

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
      if (url.endsWith("/agents/agent-1")) {
        return jsonResponse({
          id: "agent-1",
          user_id: "ui-demo",
          name: "Support Bot",
          description: null,
          config: { model: { model_id: "deepseek-flash" } },
          is_default: true,
          is_published: false,
          version: 1,
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
        });
      }
      if (url.endsWith("/chat/thread-drop/history")) {
        historyFetches += 1;
        return jsonResponse({
          thread_id: "thread-drop",
          total_messages: historyFetches > 1 ? 1 : 0,
          messages:
            historyFetches > 1
              ? [{ role: "human", content: "Saved before drop" }]
              : [],
        });
      }
      if (url.endsWith("/chat/stream") && init?.method === "POST") {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: error\ndata: {"type":"error","error":"Stream dropped mid-turn"}\n\n',
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderPlayground("agent-1", "thread-drop");

    await screen.findByText(/Start a conversation/i);
    const input = screen.getByLabelText("Message to agent");
    await user.type(input, "Saved before drop");
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText(/Stream dropped mid-turn/i),
    ).toBeInTheDocument();
    expect(historyFetches).toBeGreaterThanOrEqual(2);
    expect(screen.getByLabelText("Message to agent")).toHaveValue("Saved before drop");
  });

  it("supports thread documents, media assets, RAG citations with chunk links, and 502 cleanup retry", async () => {
    const messages: Array<{ role: string; content: string; attachments?: unknown[] }> = [];
    let selectedDocIds: string[] = [];
    let deleteAttempts = 0;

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
      if (url.endsWith("/agents/agent-1")) {
        return jsonResponse({
          id: "agent-1",
          user_id: "ui-demo",
          name: "Knowledge Bot",
          description: null,
          config: { model: { model_id: "deepseek-flash" } },
          is_default: true,
          is_published: false,
          version: 1,
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
        });
      }
      if (url.endsWith("/chat/thread-rag/details")) {
        return jsonResponse({
          id: "thread-rag",
          user_id: "ui-demo",
          title: "Conversation",
          metadata: {},
          is_pinned: false,
          is_archived: false,
          selected_document_ids: selectedDocIds,
          assets: [],
        });
      }
      if (url.endsWith("/chat/thread-rag/context") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { selected_document_ids: string[] };
        selectedDocIds = body.selected_document_ids;
        return jsonResponse({
          thread_id: "thread-rag",
          selected_document_ids: selectedDocIds,
        });
      }
      if (url.endsWith("/chat/thread-rag/history")) {
        return jsonResponse({
          thread_id: "thread-rag",
          total_messages: messages.length,
          messages: [...messages],
        });
      }
      if (url.includes("/chat/assets")) {
        return jsonResponse([
          {
            id: "asset-global-img",
            thread_id: "other-thread",
            asset_type: "image",
            file_name: "global-arch.png",
            mime_type: "image/png",
            file_size: 2048,
            r2_key: "threads/other-thread/global-arch.png",
            presigned_url: "https://r2.example/global-arch.png",
          },
        ]);
      }
      if (url.endsWith("/chat/thread-rag/assets") && (!init?.method || init.method === "GET")) {
        return jsonResponse([
          {
            id: "asset-1",
            thread_id: "thread-rag",
            asset_type: "image",
            file_name: "diagram.png",
            mime_type: "image/png",
            file_size: 1024,
            presigned_url: "https://r2.example/diagram.png",
          },
        ]);
      }
      if (url.includes("/documents?") && url.includes("thread_id=thread-rag")) {
        return jsonResponse({
          total: 1,
          documents: [
            {
              id: "doc-t1",
              thread_id: "thread-rag",
              file_name: "thread-spec.md",
              mime_type: "text/markdown",
              file_size: 400,
              status: "INDEXED",
              error_message: null,
              created_at: "2026-12-01T10:00:00Z",
              download_url: null,
            },
          ],
        });
      }
      if (url.includes("/documents?") && url.includes("status_filter=INDEXED")) {
        return jsonResponse({
          total: 2,
          documents: [
            {
              id: "doc-t1",
              thread_id: "thread-rag",
              file_name: "thread-spec.md",
              mime_type: "text/markdown",
              file_size: 400,
              status: "INDEXED",
              error_message: null,
              created_at: "2026-12-01T10:00:00Z",
              download_url: null,
            },
            {
              id: "doc-g1",
              thread_id: null,
              file_name: "global-handbook.md",
              mime_type: "text/markdown",
              file_size: 800,
              status: "INDEXED",
              error_message: null,
              created_at: "2026-12-01T09:00:00Z",
              download_url: null,
            },
          ],
        });
      }
      if (url.endsWith("/chat/stream") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as {
          message: string;
          attachments?: unknown[];
        };
        messages.push({
          role: "human",
          content: body.message,
          attachments: body.attachments ?? [],
        });
        messages.push({ role: "ai", content: "Grounded answer from [Source 1]." });

        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `event: end\ndata: ${JSON.stringify({
                  type: "end",
                  thread_id: "thread-rag",
                  user_id: "ui-demo",
                  response: "Grounded answer from [Source 1].",
                  model: "deepseek-flash",
                  history_length: 2,
                  sources: [
                    {
                      source_id: 1,
                      document_id: "doc-t1",
                      chunk_id: "chunk-9",
                      filename: "thread-spec.md",
                      section: "Scope Isolation",
                      content: "Thread documents stay isolated to thread-rag.",
                    },
                    {
                      source_id: 2,
                      document_id: null,
                      chunk_id: null,
                      filename: "legacy-note.txt",
                      section: "Appendix",
                      content: "Inline passage without document ID.",
                    },
                  ],
                })}\n\n`,
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (url.endsWith("/chat/thread-rag") && init?.method === "DELETE") {
        deleteAttempts += 1;
        if (deleteAttempts === 1) {
          return jsonResponse({ detail: "Lock busy during ingestion" }, 502);
        }
        messages.length = 0;
        return jsonResponse({ thread_id: "thread-rag", deleted: true, message: "Cleared" });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderPlayground("agent-1", "thread-rag");

    await screen.findByText(/Start a conversation/i);

    // Open Knowledge & Assets right drawer (shows separated Documents & Thread Media + Global registries)
    await user.click(screen.getByRole("button", { name: "Toggle knowledge and assets panel" }));
    expect(await screen.findByText("global-handbook.md")).toBeInTheDocument();
    expect(screen.getByText("diagram.png")).toBeInTheDocument();
    expect(await screen.findByText("global-arch.png")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Media or file attachment/i)).not.toBeInTheDocument();

    // Select a Global document into thread context -> shows in context strip above prompt bar
    await user.click(screen.getByRole("button", { name: "Add to thread" }));
    expect(
      await screen.findByRole("button", { name: "Remove context document global-handbook.md" }),
    ).toBeInTheDocument();

    // Reuse image from Thread Media gallery -> attaches to composer strip
    await user.click(screen.getByRole("button", { name: "Use in prompt" }));
    expect(
      screen.getByRole("button", { name: "Remove attachment diagram.png" }),
    ).toBeInTheDocument();

    // Open composer '+' attachment menu
    await user.click(screen.getByRole("button", { name: "Attach files or knowledge" }));
    expect(screen.getByRole("menuitem", { name: /Add photos & files/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Index document for chat/i })).toBeInTheDocument();

    // Use RAG is already checked by adding doc; verify preset dropdown + send prompt
    expect(screen.getByLabelText("RAG preset")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Message to agent"), "What does thread-spec say?");
    await user.click(screen.getByRole("button", { name: "Send" }));

    // Attached image appears right on the human message turn bubble
    expect(await screen.findByLabelText("Turn attachments")).toBeInTheDocument();

    // Cited chunk link (when document_id exists) + fallback inline button (when missing)
    const citedLink = await screen.findByRole("link", {
      name: /\[Source 1\] thread-spec\.md · Scope Isolation/,
    });
    expect(citedLink).toHaveAttribute(
      "href",
      "/knowledge/doc-t1?chunkId=chunk-9&returnTo=%2Fagents%2Fagent-1%2Fplayground%2Fthread-rag",
    );
    expect(
      screen.getByRole("button", { name: /\[Source 2\] legacy-note\.txt · Appendix/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Inline passage without document ID."),
    ).toBeInTheDocument();

    // 502 cleanup failure keeps retry action available, then succeeds on retry
    await user.click(screen.getByRole("button", { name: /Clear thread/i }));
    await user.click(screen.getByRole("button", { name: /Confirm clear/i }));
    expect(await screen.findByText("Lock busy during ingestion")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry cleanup" }));
    await waitFor(() => expect(deleteAttempts).toBe(2));
  });
});
