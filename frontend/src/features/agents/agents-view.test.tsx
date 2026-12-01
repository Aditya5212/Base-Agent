import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AgentsView } from "./agents-view";
import { MockAuthProvider } from "@/features/auth/mock-auth-context";

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents",
}));

function renderAgentsView() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MockAuthProvider>
        <AgentsView />
      </MockAuthProvider>
    </QueryClientProvider>,
  );
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("AgentsView", () => {
  it("renders loading skeletons before API resolves", () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
    renderAgentsView();
    expect(screen.getByLabelText("Loading agents")).toHaveAttribute("aria-busy", "true");
  });

  it("renders populated agent rows", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/ping")) return jsonResponse({ status: "pong" });
      if (url.endsWith("/health")) {
        return jsonResponse({
          status: "healthy",
          environment: "development",
          version: "0.1.0",
          database: { connected: true, details: null },
        });
      }
      if (url.endsWith("/workflows/capabilities")) {
        return jsonResponse({ node_types: ["start", "end"], knowledge_providers: ["hybrid"] });
      }
      if (url.includes("/agents")) {
        return jsonResponse({
          items: [
            {
              id: "11111111-1111-1111-1111-111111111111",
              user_id: "ui-demo",
              name: "Support Desk Agent",
              description: "Handles Tier-1 customer inquiries",
              config: { model: { model_id: "deepseek-flash" } },
              is_default: true,
              is_published: false,
              version: 2,
              created_at: "2026-11-29T10:00:00Z",
              updated_at: "2026-11-29T10:30:00Z",
            },
          ],
          total: 1,
          page: 1,
          page_size: 20,
        });
      }
      return jsonResponse({}, 404);
    });

    renderAgentsView();

    expect(await screen.findByText("Support Desk Agent")).toBeInTheDocument();
    expect(screen.getByText("Handles Tier-1 customer inquiries")).toBeInTheDocument();
    expect(screen.getByText("deepseek-flash")).toBeInTheDocument();
    expect(screen.getByText("Default")).toBeInTheDocument();
    expect(screen.getByText("v2")).toBeInTheDocument();
  });

  it("renders distinct first-use empty and filtered-empty states", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/ping")) return jsonResponse({ status: "pong" });
      if (url.endsWith("/health")) {
        return jsonResponse({
          status: "healthy",
          environment: "development",
          version: "0.1.0",
          database: { connected: true, details: null },
        });
      }
      if (url.endsWith("/workflows/capabilities")) {
        return jsonResponse({ node_types: ["start", "end"], knowledge_providers: ["hybrid"] });
      }
      return jsonResponse({ items: [], total: 0, page: 1, page_size: 20 });
    });

    const user = userEvent.setup();
    renderAgentsView();

    expect(await screen.findByText(/No agents found for/i)).toBeInTheDocument();

    const searchInput = screen.getByLabelText("Search agents");
    await user.type(searchInput, "nonexistent");

    await waitFor(() => {
      expect(screen.getByText(/No agents match/i)).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Clear search" })).toBeInTheDocument();
  });

  it("distinguishes 503 outage from empty list and recovers on Retry", async () => {
    let failAgents = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/ping")) return jsonResponse({ status: "pong" });
      if (url.endsWith("/health")) {
        return jsonResponse(
          {
            status: failAgents ? "degraded" : "healthy",
            environment: "development",
            version: "0.1.0",
            database: { connected: !failAgents, details: failAgents ? "DB warming up" : null },
          },
          failAgents ? 503 : 200,
        );
      }
      if (url.endsWith("/workflows/capabilities")) {
        return jsonResponse({ node_types: ["start", "end"], knowledge_providers: ["hybrid"] });
      }
      if (url.includes("/agents")) {
        if (failAgents) {
          return jsonResponse({ detail: "Service unavailable while database initializes" }, 503);
        }
        return jsonResponse({
          items: [
            {
              id: "22222222-2222-2222-2222-222222222222",
              user_id: "ui-demo",
              name: "Recovered Agent",
              description: "Visible after retry",
              config: { model: { model_id: "deepseek-flash" } },
              is_default: false,
              is_published: true,
              version: 1,
              created_at: "2026-11-29T10:00:00Z",
              updated_at: "2026-11-29T10:30:00Z",
            },
          ],
          total: 1,
          page: 1,
          page_size: 20,
        });
      }
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderAgentsView();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Backend initializing or degraded (HTTP 503)");
    expect(screen.queryByText(/No agents found/i)).not.toBeInTheDocument();

    failAgents = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Recovered Agent")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
