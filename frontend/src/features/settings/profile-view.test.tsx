import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProfileView } from "./profile-view";
import { MockAuthProvider } from "@/features/auth/mock-auth-context";

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/profile",
}));

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ProfileView", () => {
  it("handles unprovisioned 404 mock user and provisions on click", async () => {
    let provisioned = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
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
      if (url.includes("/users/me")) {
        if (!provisioned) {
          return jsonResponse({ detail: "User 'ui-demo' not found." }, 404);
        }
        return jsonResponse({
          id: "ui-demo",
          email: "ui-demo@baseagent.local",
          name: "Demo User (ui-demo)",
          role: "user",
          is_active: true,
          metadata_json: {},
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
          stats: {
            agents_count: 1,
            workflows_count: 0,
            documents_count: 0,
            threads_count: 0,
            tools_count: 0,
            schemas_count: 0,
          },
        });
      }
      if (url.endsWith("/users") && init?.method === "POST") {
        provisioned = true;
        return jsonResponse(
          {
            id: "ui-demo",
            email: "ui-demo@baseagent.local",
            name: "Demo User (ui-demo)",
            role: "user",
            is_active: true,
            metadata_json: {},
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
          },
          201,
        );
      }
      return jsonResponse({}, 404);
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <MockAuthProvider>
          <ProfileView />
        </MockAuthProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("Local mock tenant is not yet persisted in PostgreSQL"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Provision user & default agent/i }));

    expect(await screen.findByText("ui-demo@baseagent.local")).toBeInTheDocument();
  });

  it("clears tenant-scoped caches when switching mock tenant", async () => {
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
      return jsonResponse({ detail: "not found" }, 404);
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(["tenant", "ui-demo", "agents", 1, 20, ""], { items: ["stale"] });
    const clearSpy = vi.spyOn(queryClient, "clear");

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <MockAuthProvider>
          <ProfileView />
        </MockAuthProvider>
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: /alice-demo/i }));

    await waitFor(() => {
      expect(clearSpy).toHaveBeenCalled();
    });
    expect(window.localStorage.getItem("base_agent_mock_identity_v1")).toContain("alice-demo");
  });
});
