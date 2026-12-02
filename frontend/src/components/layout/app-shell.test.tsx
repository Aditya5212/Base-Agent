/**
 * app-shell.test.tsx
 * Tests AppShell desktop sidebar collapse into an icon-only rail preserving logo and navigation links.
 */

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { MockAuthProvider } from "@/features/auth/mock-auth-context";
import { AppShell } from "./app-shell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents",
}));

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderAppShell(defaultSidebarCollapsed = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MockAuthProvider>
        <AppShell
          title="Agents"
          breadcrumbs={[{ label: "Workspace" }, { label: "Agents" }]}
          defaultSidebarCollapsed={defaultSidebarCollapsed}
        >
          <div>Main content</div>
        </AppShell>
      </MockAuthProvider>
    </QueryClientProvider>,
  );
}

describe("AppShell", () => {
  it("collapses desktop sidebar into an icon-only strip keeping logo and accessible navigation links", async () => {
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
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    renderAppShell(false);

    const rail = screen.getByRole("complementary");
    expect(rail).toHaveAttribute("data-collapsed", "false");
    expect(screen.getByText("Base Agent")).toBeInTheDocument();
    expect(screen.getByText("Demo identity")).toBeInTheDocument();

    // Collapse desktop sidebar -> converts to icon-only strip rather than disappearing
    await user.click(screen.getByRole("button", { name: "Collapse workspace sidebar" }));

    expect(rail).toHaveAttribute("data-collapsed", "true");
    expect(screen.getByText("BA")).toBeInTheDocument();
    expect(screen.queryByText("Base Agent")).not.toBeInTheDocument();
    expect(screen.queryByText("Demo identity")).not.toBeInTheDocument();

    expect(screen.getByRole("link", { name: "Agents" })).toHaveAttribute("href", "/agents");
    expect(screen.getByRole("link", { name: "Knowledge" })).toHaveAttribute("href", "/knowledge");
    expect(screen.getByRole("link", { name: "Settings & Profile" })).toHaveAttribute(
      "href",
      "/settings/profile",
    );

    // Expand back -> full sidebar labels return
    await user.click(screen.getByRole("button", { name: "Expand workspace sidebar" }));
    expect(rail).toHaveAttribute("data-collapsed", "false");
    expect(screen.getByText("Base Agent")).toBeInTheDocument();
  });
});
