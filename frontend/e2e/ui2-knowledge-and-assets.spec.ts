/**
 * ui2-knowledge-and-assets.spec.ts
 * Playwright browser E2E verifying UI 2 Knowledge Library, two-thread isolation,
 * reload-during-ingestion polling, media assets, RAG chunk citations -> Detail -> Back,
 * and 502 thread-cleanup retry preservation.
 */

import { expect, test, type Page } from "@playwright/test";

interface StoredDocument {
  id: string;
  thread_id: string | null;
  file_name: string;
  mime_type: string;
  file_size: number;
  status: string;
  error_message: string | null;
  chunks: Array<{
    id: string;
    chunk_index: number;
    token_count: number;
    section_header: string | null;
    content: string;
  }>;
  created_at: string;
}

async function installUi2MockBackend(page: Page) {
  const docs = new Map<string, StoredDocument>();
  docs.set("doc-global", {
    id: "doc-global",
    thread_id: null,
    file_name: "global-handbook.md",
    mime_type: "text/markdown",
    file_size: 420,
    status: "INDEXED",
    error_message: null,
    chunks: [
      {
        id: "chunk-g0",
        chunk_index: 0,
        token_count: 35,
        section_header: "Company Rules",
        content: "GLOBAL_MARKER: Shared baseline policy applies to all threads.",
      },
    ],
    created_at: "2026-12-01T09:00:00Z",
  });
  docs.set("doc-thread-a", {
    id: "doc-thread-a",
    thread_id: "thread-alpha",
    file_name: "alpha-notes.md",
    mime_type: "text/markdown",
    file_size: 512,
    status: "INDEXED",
    error_message: null,
    chunks: [
      {
        id: "chunk-a0",
        chunk_index: 0,
        token_count: 40,
        section_header: "Alpha Architecture",
        content: "ALPHA_MARKER: Thread alpha uses custom rate limit 99/min.",
      },
    ],
    created_at: "2026-12-01T09:05:00Z",
  });
  docs.set("doc-thread-b", {
    id: "doc-thread-b",
    thread_id: "thread-beta",
    file_name: "beta-secret.md",
    mime_type: "text/markdown",
    file_size: 512,
    status: "INDEXED",
    error_message: null,
    chunks: [
      {
        id: "chunk-b0",
        chunk_index: 0,
        token_count: 40,
        section_header: "Beta Secret",
        content: "BETA_MARKER: Confidential thread beta secret.",
      },
    ],
    created_at: "2026-12-01T09:06:00Z",
  });

  const assetsByThread = new Map<
    string,
    Array<{
      id: string;
      thread_id: string;
      asset_type: string;
      file_name: string;
      mime_type: string;
      file_size: number;
      presigned_url: string;
    }>
  >();
  const histories = new Map<
    string,
    Array<{ role: string; content: string; attachments?: unknown[] }>
  >();
  const selectedContextByThread = new Map<string, string[]>();
  const globalRegistryAsset = {
    id: "asset-global-1",
    thread_id: "thread-beta",
    asset_type: "image",
    file_name: "architecture.png",
    mime_type: "image/png",
    file_size: 4096,
    r2_key: "threads/thread-beta/architecture.png",
    presigned_url: "https://r2.example/architecture.png",
  };
  let alphaUploadPolls = 0;
  let alphaDeleteFailsRemaining = 1;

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

    if (url.pathname.endsWith("/agents/agent-1")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "agent-1",
          user_id: userId,
          name: "Knowledge Assistant",
          description: "UI 2 test assistant",
          config: { model: { model_id: "deepseek-flash" } },
          is_default: true,
          is_published: false,
          version: 1,
          created_at: "2026-12-01T09:00:00Z",
          updated_at: "2026-12-01T09:00:00Z",
        }),
      });
    }

    if (url.pathname.endsWith("/documents/stats")) {
      const all = [...docs.values()];
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          total_documents: all.length,
          total_chunks: all.reduce((acc, d) => acc + d.chunks.length, 0),
          total_storage_bytes: all.reduce((acc, d) => acc + d.file_size, 0),
          formatted_storage: "1.41 KB",
          status_breakdown: { INDEXED: all.filter((d) => d.status === "INDEXED").length },
          active_preset_default: "balanced",
        }),
      });
    }

    if (url.pathname.endsWith("/documents/upload") && req.method() === "POST") {
      const id = "doc-uploaded";
      docs.set(id, {
        id,
        thread_id: null,
        file_name: "late-arrival.md",
        mime_type: "text/markdown",
        file_size: 256,
        status: "PARSING",
        error_message: null,
        chunks: [
          {
            id: "chunk-up0",
            chunk_index: 0,
            token_count: 20,
            section_header: "Uploaded",
            content: "Late arrival document content.",
          },
        ],
        created_at: "2026-12-01T12:00:00Z",
      });
      return route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({
          id,
          thread_id: null,
          file_name: "late-arrival.md",
          file_size: 256,
          status: "PARSING",
          chunks_count: 0,
          r2_key: "documents/ui-demo/global/doc-uploaded_late-arrival.md",
          message: "Queued",
        }),
      });
    }

    if (url.pathname.endsWith("/documents") && req.method() === "GET") {
      const uploading = docs.get("doc-uploaded");
      if (uploading && uploading.status === "PARSING") {
        alphaUploadPolls += 1;
        if (alphaUploadPolls >= 2) {
          uploading.status = "INDEXED";
        }
      }

      const threadParam = url.searchParams.get("thread_id");
      const items = [...docs.values()].filter((d) => {
        if (threadParam === "global") return d.thread_id === null;
        if (threadParam) return d.thread_id === threadParam;
        return true;
      });
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          total: items.length,
          documents: items.map((d) => ({
            id: d.id,
            thread_id: d.thread_id,
            file_name: d.file_name,
            mime_type: d.mime_type,
            file_size: d.file_size,
            status: d.status,
            error_message: d.error_message,
            created_at: d.created_at,
            download_url: `https://r2.example/${d.id}`,
          })),
        }),
      });
    }

    if (url.pathname.endsWith("/documents/search") && req.method() === "POST") {
      const body = req.postDataJSON() as { scope?: string; thread_id?: string };
      const all = [...docs.values()];
      const scopedDocs = all.filter((d) => {
        if (body.scope === "global_only") return d.thread_id === null;
        if (body.scope === "thread_only") return d.thread_id === body.thread_id;
        if (body.scope === "thread_with_global") {
          return d.thread_id === body.thread_id || d.thread_id === null;
        }
        return true;
      });
      const results = scopedDocs.flatMap((d) =>
        d.chunks.map((c) => ({
          content: c.content,
          source: d.file_name,
          chunk_index: c.chunk_index,
          rrf_score: 0.04,
          metadata: { document_id: d.id, chunk_id: c.id, thread_id: d.thread_id },
        })),
      );
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          query: "MARKER",
          preset: "balanced",
          total_results: results.length,
          results,
        }),
      });
    }

    const chunksMatch = url.pathname.match(/\/documents\/([^/]+)\/chunks$/);
    if (chunksMatch) {
      const doc = docs.get(chunksMatch[1]);
      if (!doc) {
        return route.fulfill({ status: 404, body: JSON.stringify({ detail: "Not found" }) });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          document_id: doc.id,
          file_name: doc.file_name,
          total_chunks: doc.chunks.length,
          chunks: doc.chunks.map((c) => ({
            ...c,
            preview: c.content,
            metadata: {},
          })),
        }),
      });
    }

    const docDetailMatch = url.pathname.match(/\/documents\/([^/]+)$/);
    if (docDetailMatch && req.method() === "GET") {
      const doc = docs.get(docDetailMatch[1]);
      if (!doc) {
        return route.fulfill({ status: 404, body: JSON.stringify({ detail: "Not found" }) });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: doc.id,
          thread_id: doc.thread_id,
          file_name: doc.file_name,
          mime_type: doc.mime_type,
          file_size: doc.file_size,
          formatted_size: `${doc.file_size} B`,
          status: doc.status,
          error_message: doc.error_message,
          indexing_config: { preset: "balanced" },
          provider_status: {},
          chunks_count: doc.chunks.length,
          r2_key: `documents/ui-demo/${doc.id}`,
          download_url: `https://r2.example/${doc.id}`,
          created_at: doc.created_at,
          updated_at: doc.created_at,
        }),
      });
    }

    const detailsMatch = url.pathname.match(/\/chat\/([^/]+)\/details$/);
    if (detailsMatch) {
      const tid = detailsMatch[1];
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: tid,
          user_id: userId,
          title: "Conversation",
          metadata: {},
          is_pinned: false,
          is_archived: false,
          selected_document_ids: selectedContextByThread.get(tid) ?? [],
          assets: [],
        }),
      });
    }

    const contextMatch = url.pathname.match(/\/chat\/([^/]+)\/context$/);
    if (contextMatch && req.method() === "PUT") {
      const tid = contextMatch[1];
      const body = req.postDataJSON() as { selected_document_ids: string[] };
      selectedContextByThread.set(tid, body.selected_document_ids);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          thread_id: tid,
          selected_document_ids: body.selected_document_ids,
        }),
      });
    }

    if (url.pathname.endsWith("/chat/assets") && req.method() === "GET") {
      const allAssets = [...assetsByThread.values()].flat();
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([...allAssets, globalRegistryAsset]),
      });
    }

    const assetsMatch = url.pathname.match(/\/chat\/([^/]+)\/assets$/);
    if (assetsMatch) {
      const tid = assetsMatch[1];
      if (req.method() === "POST") {
        const asset = {
          id: "asset-alpha-1",
          thread_id: tid,
          asset_type: "image",
          file_name: "mockup.png",
          mime_type: "image/png",
          file_size: 2048,
          presigned_url: "https://r2.example/mockup.png",
        };
        const list = assetsByThread.get(tid) ?? [];
        assetsByThread.set(tid, [...list, asset]);
        return route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            id: asset.id,
            thread_id: tid,
            file_name: asset.file_name,
            asset_type: asset.asset_type,
            r2_key: `threads/${tid}/mockup.png`,
            presigned_url: asset.presigned_url,
            message: "Uploaded",
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(assetsByThread.get(tid) ?? []),
      });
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
      const body = req.postDataJSON() as {
        thread_id: string;
        message: string;
        attachments?: unknown[];
      };
      const existing = histories.get(body.thread_id) ?? [];
      const reply = "Alpha uses 99/min rate limit [Source 1].";
      histories.set(body.thread_id, [
        ...existing,
        {
          role: "human",
          content: body.message,
          attachments: body.attachments ?? [],
        },
        { role: "ai", content: reply },
      ]);
      const sseBody = [
        `event: token\ndata: ${JSON.stringify({ type: "token", delta: reply })}\n\n`,
        `event: end\ndata: ${JSON.stringify({
          type: "end",
          thread_id: body.thread_id,
          user_id: userId,
          response: reply,
          model: "deepseek-flash",
          history_length: existing.length + 2,
          sources: [
            {
              source_id: 1,
              document_id: "doc-thread-a",
              chunk_id: "chunk-a0",
              filename: "alpha-notes.md",
              section: "Alpha Architecture",
              content: "ALPHA_MARKER: Thread alpha uses custom rate limit 99/min.",
            },
          ],
        })}\n\n`,
      ].join("");

      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: sseBody,
      });
    }

    const deleteThreadMatch = url.pathname.match(/\/chat\/([^/]+)$/);
    if (deleteThreadMatch && req.method() === "DELETE") {
      const tid = deleteThreadMatch[1];
      if (alphaDeleteFailsRemaining > 0) {
        alphaDeleteFailsRemaining -= 1;
        return route.fulfill({
          status: 502,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Temporary R2 cleanup failure" }),
        });
      }
      docs.forEach((doc, key) => {
        if (doc.thread_id === tid) docs.delete(key);
      });
      histories.delete(tid);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ thread_id: tid, deleted: true, message: "Deleted" }),
      });
    }

    return route.fulfill({ status: 404, body: JSON.stringify({ detail: url.pathname }) });
  });
}

test.describe("UI 2 Knowledge Library & Thread Attachments", () => {
  test("verifies thread isolation, reload polling, media attachment, chunk citation -> detail -> back, and 502 retry", async ({
    page,
  }) => {
    await installUi2MockBackend(page);

    // 1. Open Knowledge Library -> "All documents" shows tenant docs -> switch to "Global library" to isolate global-only
    await page.goto("/knowledge");
    await expect(page.getByText("global-handbook.md")).toBeVisible();
    await expect(page.getByText("alpha-notes.md")).toBeVisible();
    await page.getByRole("tab", { name: "Global library" }).click();
    await expect(page.getByText("global-handbook.md")).toBeVisible();
    await expect(page.getByText("alpha-notes.md")).not.toBeVisible();

    // Test Search Sandbox scope isolation (thread_with_global excludes thread-beta)
    await page.getByRole("button", { name: "Search sandbox" }).click();
    await page.getByLabel("Search query").fill("MARKER");
    await page.getByLabel("Retrieval scope").selectOption("thread_with_global");
    await page.getByLabel("Thread ID").fill("thread-alpha");
    await page.getByRole("button", { name: "Search", exact: true }).click();

    await expect(page.getByText(/ALPHA_MARKER:/)).toBeVisible();
    await expect(page.getByText(/GLOBAL_MARKER:/)).toBeVisible();
    await expect(page.getByText(/BETA_MARKER:/)).not.toBeVisible();

    // Upload document (starts PARSING) then reload and watch polling transition to INDEXED
    await page
      .getByLabel("Document file")
      .setInputFiles({ name: "late-arrival.md", mimeType: "text/markdown", buffer: Buffer.from("# Late") });
    await page.getByRole("button", { name: /Upload & Index/i }).click();
    await expect(page.getByText(/Queued "late-arrival\.md"/)).toBeVisible();

    await page.reload();
    await expect(page.getByText("late-arrival.md")).toBeVisible();
    await expect(page.getByText("INDEXED").first()).toBeVisible({ timeout: 8000 });

    // 2. Open Playground for thread-alpha -> attach media from composer '+' menu -> verify gallery -> RAG turn -> click cited chunk -> Back
    await page.goto("/agents/agent-1/playground/thread-alpha");
    await page.getByRole("button", { name: "Attach files or knowledge" }).click();
    await expect(page.getByRole("menuitem", { name: /Add photos & files/i })).toBeVisible();
    await page
      .getByLabel("Attach photos and files")
      .setInputFiles({ name: "mockup.png", mimeType: "image/png", buffer: Buffer.from("png") });
    await expect(page.getByRole("button", { name: "Remove attachment mockup.png" })).toBeVisible();

    await page.getByRole("button", { name: "Toggle knowledge and assets panel" }).click();
    await expect(page.getByText("Thread Media (1)")).toBeVisible();
    await expect(page.getByText("architecture.png")).toBeVisible();

    // Select global document into thread context & select global image into prompt context
    await page
      .getByRole("region", { name: "Documents section" })
      .getByRole("button", { name: "Add to thread" })
      .first()
      .click();
    await expect(
      page.getByRole("button", { name: "Remove context document global-handbook.md" }),
    ).toBeVisible();

    await page.getByLabel("Message to agent").fill("What is the alpha rate limit?");
    await page.getByRole("button", { name: "Send" }).click();

    await expect(page.getByLabel("Turn attachments")).toBeVisible();
    await expect(page.getByLabel("Turn attachments").getByText("mockup.png")).toBeVisible();

    const citationLink = page.getByRole("link", {
      name: /\[Source 1\] alpha-notes\.md · Alpha Architecture/,
    });
    await expect(citationLink).toBeVisible();
    await citationLink.click();

    await expect(page).toHaveURL(/\/knowledge\/doc-thread-a\?chunkId=chunk-a0/);
    await expect(page.getByText("Cited source")).toBeVisible();
    await expect(page.getByText(/ALPHA_MARKER:/)).toBeVisible();

    await page.getByRole("link", { name: "Back to conversation" }).click();
    await expect(page).toHaveURL(/\/agents\/agent-1\/playground\/thread-alpha$/);
    await expect(page.getByText("What is the alpha rate limit?")).toBeVisible();

    // 3. Simulate 502 cleanup failure -> Retry cleanup succeeds & preserves B/Global docs
    await page.getByRole("button", { name: /Clear thread/i }).click();
    await page.getByRole("button", { name: /Confirm clear/i }).click();
    await expect(page.getByText("Temporary R2 cleanup failure", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Retry cleanup" }).click();

    await page.goto("/knowledge");
    await expect(page.getByText("global-handbook.md")).toBeVisible();
    await expect(page.getByText("beta-secret.md")).toBeVisible();
    await expect(page.getByText("alpha-notes.md")).not.toBeVisible();
  });
});
