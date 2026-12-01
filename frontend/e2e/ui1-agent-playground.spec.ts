/**
 * ui1-agent-playground.spec.ts
 * Playwright browser E2E verifying the full UI 1 builder loop:
 * Create agent -> open playground -> stream message -> reload -> continue second turn -> back to editor.
 */

import { expect, test, type Page } from "@playwright/test";

interface StoredAgent {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  config: Record<string, unknown>;
  is_default: boolean;
  is_published: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

async function installUi1MockBackend(page: Page) {
  const agents = new Map<string, StoredAgent>();
  const histories = new Map<string, Array<{ role: string; content: string }>>();

  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const userId = req.headers()["x-user-id"] || "ui-demo";

    if (url.pathname.endsWith("/ping")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ status: "pong" }),
      });
    }

    if (url.pathname.endsWith("/health")) {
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
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          node_types: ["start", "chat", "retrieve", "end"],
          knowledge_providers: ["hybrid"],
        }),
      });
    }

    if (url.pathname.endsWith("/agents") && req.method() === "GET") {
      const items = [...agents.values()].filter((a) => a.user_id === userId);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items,
          total: items.length,
          page: 1,
          page_size: 20,
        }),
      });
    }

    if (url.pathname.endsWith("/agents") && req.method() === "POST") {
      const body = req.postDataJSON() as Record<string, unknown>;
      const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const created: StoredAgent = {
        id,
        user_id: userId,
        name: String(body.name ?? "Untitled"),
        description: (body.description as string | null) ?? null,
        config: (body.config as Record<string, unknown>) ?? {},
        is_default: Boolean(body.is_default),
        is_published: false,
        version: 1,
        created_at: "2026-12-01T11:00:00Z",
        updated_at: "2026-12-01T11:00:00Z",
      };
      agents.set(id, created);
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify(created),
      });
    }

    const agentMatch = url.pathname.match(/\/agents\/([^/]+)$/);
    if (agentMatch) {
      const agent = agents.get(agentMatch[1]);
      if (!agent) {
        return route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Agent not found" }),
        });
      }
      if (req.method() === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(agent),
        });
      }
      if (req.method() === "PUT") {
        const body = req.postDataJSON() as Record<string, unknown>;
        const updated: StoredAgent = {
          ...agent,
          name: typeof body.name === "string" ? body.name : agent.name,
          description:
            body.description !== undefined
              ? (body.description as string | null)
              : agent.description,
          config: (body.config as Record<string, unknown>) ?? agent.config,
          version: agent.version + 1,
          updated_at: "2026-12-01T11:05:00Z",
        };
        agents.set(agent.id, updated);
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(updated),
        });
      }
    }

    const historyMatch = url.pathname.match(/\/chat\/([^/]+)\/history$/);
    if (historyMatch && req.method() === "GET") {
      const list = histories.get(historyMatch[1]) ?? [];
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          thread_id: historyMatch[1],
          total_messages: list.length,
          messages: list,
        }),
      });
    }

    if (url.pathname.endsWith("/chat/stream") && req.method() === "POST") {
      const body = req.postDataJSON() as { thread_id: string; message: string };
      const existing = histories.get(body.thread_id) ?? [];
      const reply = `Support desk: Echoing "${body.message}" with $$Ax = 0$$`;
      histories.set(body.thread_id, [
        ...existing,
        { role: "human", content: body.message },
        { role: "ai", content: reply },
      ]);

      const sseBody = [
        `event: token\ndata: ${JSON.stringify({ type: "token", delta: "Support desk: " })}\n\n`,
        `event: token\ndata: ${JSON.stringify({ type: "token", delta: `Echoing "${body.message}" with $$Ax = 0$$` })}\n\n`,
        `event: end\ndata: ${JSON.stringify({
          type: "end",
          thread_id: body.thread_id,
          user_id: userId,
          response: reply,
          model: "deepseek-flash",
          history_length: existing.length + 2,
        })}\n\n`,
      ].join("");

      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: sseBody,
      });
    }

    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ detail: `Unhandled route ${url.pathname}` }),
    });
  });
}

test.describe("UI 1 Agent Playground", () => {
  test("creates an agent, chats, reloads transcript, continues turn, and returns to editor", async ({
    page,
  }) => {
    await installUi1MockBackend(page);

    await page.goto("/agents");
    await page.getByRole("link", { name: "New agent" }).click();

    await expect(page).toHaveURL(/\/agents\/new$/);
    await page.getByLabel(/Agent name/i).fill("Support Test Agent");
    await page.getByLabel("Description").fill("Support test agent");
    const promptInput = page.getByLabel(/System prompt/i);
    await promptInput.fill("Always prefix every response with Support desk.");

    await page.getByRole("button", { name: "Create & Test" }).click();

    await expect(page).toHaveURL(/\/agents\/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\/playground\/.+$/);
    const threadUrl = page.url();

    await page.getByLabel("Message to agent").fill("Say hello");
    await page.getByRole("button", { name: "Send" }).click();

    await expect(page.getByText(/Support desk: Echoing "Say hello"/)).toBeVisible();
    await expect(page.locator(".katex").first()).toBeVisible();

    await page.reload();
    await expect(page).toHaveURL(threadUrl);
    await expect(page.getByText("Say hello", { exact: true })).toBeVisible();
    await expect(page.getByText(/Support desk: Echoing "Say hello"/)).toBeVisible();

    await page.getByLabel("Message to agent").fill("Second turn check");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText(/Support desk: Echoing "Second turn check"/)).toBeVisible();

    // Open VS Code-style Configure agent left side panel without leaving Playground
    await page.getByRole("button", { name: "Configure agent", exact: true }).click();
    await expect(page.getByLabel("Configure agent side panel")).toBeVisible();
    await page.getByLabel("Name").fill("Support Test Agent v2");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Saved v2")).toBeVisible();

    await page.getByRole("link", { name: "Open full configuration page" }).click();
    await expect(page).toHaveURL(/\/agents\/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa$/);
    await expect(page.getByLabel(/Agent name/i)).toHaveValue("Support Test Agent v2");
  });
});
