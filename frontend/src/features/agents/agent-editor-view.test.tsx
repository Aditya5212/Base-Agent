/**
 * agent-editor-view.test.tsx
 * Component tests for Agent creation, validation, AgentConfig preservation on save,
 * and catalog Clone / Set Default actions.
 */

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { MockAuthProvider } from "@/features/auth/mock-auth-context";

import { AgentEditorView } from "./agent-editor-view";
import { AgentsView } from "./agents-view";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents",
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

function renderWithProviders(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MockAuthProvider>{ui}</MockAuthProvider>
    </QueryClientProvider>,
  );
}

describe("AgentEditorView & AgentsView actions", () => {
  it("preserves untouched AgentConfig subsections when saving edits via PUT", async () => {
    const existingAgent = {
      id: "11111111-1111-1111-1111-111111111111",
      user_id: "ui-demo",
      name: "Support Desk Agent",
      description: "Support test agent",
      is_default: false,
      is_published: false,
      version: 2,
      created_at: "2026-11-29T10:00:00Z",
      updated_at: "2026-11-29T10:30:00Z",
      config: {
        identity: {
          system_prompt: "Prefix every reply with Support desk:",
          response_format: "markdown",
          locale: "English",
        },
        model: {
          provider: "deepseek",
          model_id: "deepseek-flash",
          temperature: 0.4,
          max_tokens: 2048,
          enable_thinking: false,
          base_url: "https://custom.example/v1",
        },
        knowledge_providers: [
          { name: "hybrid", mode: "high_precision", weight: 0.8, top_k: 8, enabled: true },
        ],
        tools: [{ tool_id: "calculator", enabled: true }],
        structured_output: { enabled: true, schema_id: "schema-123" },
        guardrails: { block_pii: true, max_input_chars: 5000 },
        custom_settings: { ui_note: "preserve-me" },
      },
    };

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
      if (url.endsWith(`/agents/${existingAgent.id}`) && (!init?.method || init.method === "GET")) {
        return jsonResponse(existingAgent);
      }
      if (url.endsWith(`/agents/${existingAgent.id}`) && init?.method === "PUT") {
        putBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({
          ...existingAgent,
          ...putBody,
          version: 3,
        });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderWithProviders(<AgentEditorView mode="edit" agentId={existingAgent.id} />);

    const promptBox = await screen.findByLabelText(/System prompt/i);
    await user.clear(promptBox);
    await user.type(promptBox, "Updated support instructions with details.");

    await user.click(screen.getByRole("button", { name: /Save changes/i }));

    await waitFor(() => expect(putBody).not.toBeNull());
    const savedConfig = putBody!.config as Record<string, unknown>;
    expect(savedConfig.tools).toEqual([{ tool_id: "calculator", enabled: true }]);
    expect(savedConfig.structured_output).toEqual({ enabled: true, schema_id: "schema-123" });
    expect(savedConfig.guardrails).toEqual({ block_pii: true, max_input_chars: 5000 });
    expect(savedConfig.custom_settings).toEqual({ ui_note: "preserve-me" });
    expect((savedConfig.model as Record<string, unknown>).base_url).toBe(
      "https://custom.example/v1",
    );
    expect((savedConfig.identity as Record<string, unknown>).system_prompt).toBe(
      "Updated support instructions with details.",
    );
  });

  it("enforces minimum system prompt length and supports Create & Test redirect", async () => {
    pushMock.mockReset();
    const createdId = "22222222-2222-2222-2222-222222222222";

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
      if (url.endsWith("/agents") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse(
          {
            id: createdId,
            user_id: "ui-demo",
            name: body.name,
            description: body.description ?? null,
            config: body.config,
            is_default: false,
            is_published: false,
            version: 1,
            created_at: "2026-12-01T10:00:00Z",
            updated_at: "2026-12-01T10:00:00Z",
          },
          201,
        );
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderWithProviders(<AgentEditorView mode="create" />);

    await user.type(await screen.findByLabelText(/Agent name/i), "Support Bot");
    const promptBox = screen.getByLabelText(/System prompt/i);
    await user.clear(promptBox);
    await user.type(promptBox, "Too short");

    await user.click(screen.getByRole("button", { name: /Create agent/i }));
    expect(
      await screen.findByText(/System prompt must be at least 10 characters/i),
    ).toBeInTheDocument();

    await user.clear(promptBox);
    await user.type(promptBox, "Prefix all replies with Support desk:");
    await user.click(screen.getByRole("button", { name: /Create & Test/i }));

    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith(`/agents/${createdId}/playground`),
    );
  });

  it("supports Clone and Set default actions from the catalog table", async () => {
    let items = [
      {
        id: "11111111-1111-1111-1111-111111111111",
        user_id: "ui-demo",
        name: "Alpha Agent",
        description: "First agent",
        config: { model: { model_id: "deepseek-flash" } },
        is_default: false,
        is_published: false,
        version: 1,
        created_at: "2026-12-01T10:00:00Z",
        updated_at: "2026-12-01T10:00:00Z",
      },
    ];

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
      if (url.endsWith("/workflows/capabilities")) {
        return jsonResponse({ node_types: ["start", "end"], knowledge_providers: ["hybrid"] });
      }
      if (url.endsWith("/clone") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { name?: string };
        const cloned = {
          ...items[0],
          id: "33333333-3333-3333-3333-333333333333",
          name: body.name || "Alpha Agent (Copy)",
        };
        items = [...items, cloned];
        return jsonResponse(cloned, 201);
      }
      if (url.endsWith("/set-default") && init?.method === "POST") {
        items = items.map((item) => ({
          ...item,
          is_default: item.id === "11111111-1111-1111-1111-111111111111",
        }));
        return jsonResponse(items[0]);
      }
      if (url.includes("/agents")) {
        return jsonResponse({ items, total: items.length, page: 1, page_size: 20 });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderWithProviders(<AgentsView />);

    expect(await screen.findByText("Alpha Agent")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clone Alpha Agent" }));
    await user.click(screen.getByRole("button", { name: "Confirm clone" }));

    expect(await screen.findByText("Alpha Agent (Copy)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Set Alpha Agent as default" }));
    expect(await screen.findByText("Default")).toBeInTheDocument();
  });
});
