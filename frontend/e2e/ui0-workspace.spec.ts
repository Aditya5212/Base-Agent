import { expect, test, type Page } from "@playwright/test";

interface MockBackendState {
  outage: boolean;
  agentsByTenant: Record<string, Array<{ id: string; name: string; model: string }>>;
}

async function installMockBackend(page: Page, state: MockBackendState) {
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const userId = req.headers()["x-user-id"] || "root";

    if (url.pathname.endsWith("/ping")) {
      if (state.outage) {
        return route.abort("connectionrefused");
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ status: "pong" }),
      });
    }

    if (url.pathname.endsWith("/health")) {
      if (state.outage) {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            status: "degraded",
            environment: "test",
            version: "0.1.0",
            database: { connected: false, details: "Database unreachable" },
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          status: "healthy",
          environment: "test",
          version: "0.1.0",
          database: { connected: true, details: null },
        }),
      });
    }

    if (url.pathname.endsWith("/workflows/capabilities")) {
      if (state.outage) {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Service initializing" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          node_types: ["start", "chat", "retrieve", "end"],
          knowledge_providers: ["hybrid", "lightrag", "multi_query"],
        }),
      });
    }

    if (url.pathname.endsWith("/users/me")) {
      if (state.outage) {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Service unavailable" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: userId,
          email: `${userId}@baseagent.local`,
          name: `Demo ${userId}`,
          role: userId === "root" ? "root" : "user",
          is_active: true,
          metadata_json: {},
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
          stats: {
            agents_count: (state.agentsByTenant[userId] || []).length,
            workflows_count: 0,
            documents_count: 0,
            threads_count: 0,
            tools_count: 0,
            schemas_count: 0,
          },
        }),
      });
    }

    if (url.pathname.endsWith("/agents")) {
      if (state.outage) {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Backend database unreachable" }),
        });
      }
      const rows = (state.agentsByTenant[userId] || []).map((item, idx) => ({
        id: item.id,
        user_id: userId,
        name: item.name,
        description: `${item.name} for ${userId}`,
        config: { model: { model_id: item.model } },
        is_default: idx === 0,
        is_published: false,
        version: 1,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      }));
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: rows,
          total: rows.length,
          page: 1,
          page_size: 20,
        }),
      });
    }

    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
}

test("redirects root to /agents and supports keyboard navigation and tenant isolation across reload", async ({
  page,
}) => {
  const state: MockBackendState = {
    outage: false,
    agentsByTenant: {
      "ui-demo": [
        { id: "10000000-0000-0000-0000-000000000001", name: "Demo Research Agent", model: "deepseek-flash" },
      ],
      "alice-demo": [
        { id: "20000000-0000-0000-0000-000000000002", name: "Alice Ops Agent", model: "deepseek-pro" },
      ],
    },
  };

  await installMockBackend(page, state);
  await page.goto("/");

  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.getByRole("heading", { name: "Agents" })).toBeVisible();
  await expect(page.getByText("Demo Research Agent", { exact: true })).toBeVisible();
  await expect(page.getByText("API connected")).toBeVisible();

  // Keyboard navigation to Settings & Profile
  const settingsLink = page.getByRole("link", { name: "Settings & Profile" });
  await settingsLink.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/settings\/profile$/);
  await expect(page.getByRole("heading", { name: "Settings & Profile" })).toBeVisible();

  // Switch tenant to alice-demo and reload; tenant must persist across refresh
  await page.getByRole("button", { name: /alice-demo/i }).click();
  await page.reload();
  await expect(page.getByLabel(/Active User ID/i)).toHaveValue("alice-demo");

  // Navigate back to Agents via keyboard and confirm alice-demo's distinct agent renders
  const agentsLink = page.getByRole("link", { name: "Agents", exact: true });
  await agentsLink.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.getByText("Alice Ops Agent", { exact: true })).toBeVisible();
  await expect(page.getByText("Demo Research Agent", { exact: true })).toHaveCount(0);
});

test("shows outage recovery banner during backend failure and restores original rows on Retry", async ({
  page,
}) => {
  const state: MockBackendState = {
    outage: true,
    agentsByTenant: {
      "ui-demo": [
        { id: "10000000-0000-0000-0000-000000000001", name: "Demo Research Agent", model: "deepseek-flash" },
      ],
    },
  };

  await installMockBackend(page, state);
  await page.goto("/agents");

  const alert = page.getByRole("alert", { name: "Backend connection issue" });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("503");
  await expect(page.getByText(/No agents found/i)).toHaveCount(0);

  // Recover backend and click Retry without switching tenant
  state.outage = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Demo Research Agent", { exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
});
