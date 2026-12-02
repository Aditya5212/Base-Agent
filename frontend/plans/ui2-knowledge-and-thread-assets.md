# Frontend Phase 3 (`UI 2 · Knowledge Library & Thread Attachments`) Plan

**Baseline:** Commits `f317295` + `a286abd` (`UI 1` complete) · **Roadmap:** [FRONTEND_SETUP_AND_MILESTONES_2026-11-29.md](../../FRONTEND_SETUP_AND_MILESTONES_2026-11-29.md) · **Previous Plan:** [ui1-agent-playground.md](ui1-agent-playground.md)

---

## Goal

Build the centralized **Knowledge Base Library** (`/knowledge`, `/knowledge/:documentId`) and integrate **Thread-Scoped Knowledge & Media Attachments** directly into the Playground right-hand drawer so a builder can upload global or conversation-isolated documents, attach media files, monitor asynchronous ingestion (`PARSING -> INDEXED / FAILED`), test scoped hybrid retrieval (`global_only`, `thread_only`, `thread_with_global`, `all_user`), inspect chunk evidence, and trace any cited source in a chat answer back to its uploaded document.

---

## Backend Contracts & Critical Invariants

Verified directly against [documents.py](../../app/api/v1/endpoints/documents.py), [document.py schema](../../app/schemas/document.py), [chat.py](../../app/api/v1/endpoints/chat.py), and [chat.py schema](../../app/schemas/chat.py):

1. **Inventory Filtering ([documents.py](../../app/api/v1/endpoints/documents.py#L251-L310)):**
   - `GET /api/v1/documents`:
     - `thread_id="global"` returns **Global documents only** (`Document.thread_id IS NULL`).
     - `thread_id="<uuid>"` returns **Thread-scoped documents only** (`Document.thread_id == thread_id`).
     - Omitting `thread_id` returns **all tenant documents** across global and all threads.
     - Supports `search`, `status_filter` (`PENDING`, `PARSING`, `INDEXED`, `FAILED`), `limit`, `offset`.
   - `GET /api/v1/documents/stats` returns `total_documents`, `total_chunks`, `total_storage_bytes`, `formatted_storage`, `status_breakdown`, and `active_preset_default`.

2. **Upload Admission & Lifecycle Polling ([documents.py](../../app/api/v1/endpoints/documents.py#L93-L249)):**
   - `POST /api/v1/documents/upload` (`202 Accepted`) accepts `FormData`: `file` (non-empty, max `25 MB`), optional `thread_id`, `preset` (`balanced | high_precision | high_recall`), `index_graph` (`boolean`).
   - **Important admission invariant:** When `thread_id` is provided, `upload_document` calls `verify_thread_ownership(db, thread_id=thread_id)` **without** `allow_missing=True` before acquiring the `FOR SHARE` lock. If the user uploads a thread-scoped document on a newly minted Playground thread UUID that has not yet sent a message, the UI should transparently ensure the thread row exists first via `GET /api/v1/chat/{thread_id}/details` (`get_or_create_thread`).
   - Returns `409 Conflict` if the target thread is currently marked `DELETING`.
   - Immediately returns `DocumentUploadResponse` (`PARSING`), after which the UI polls visible `PENDING` / `PARSING` items until every visible document settles to `INDEXED` or `FAILED`.

3. **Document Inspection, Download, Reindex, Retry & Delete ([documents.py](../../app/api/v1/endpoints/documents.py#L313-L800)):**
   - `GET /api/v1/documents/{document_id}` returns `DocumentDetailResponse` (`formatted_size`, `indexing_config`, `provider_status`, `chunks_count`, `r2_key`, `download_url`, `error_message`).
   - `GET /api/v1/documents/{document_id}/chunks` (`limit`, `offset`) returns `DocumentChunksListResponse` (`total_chunks`, `chunks` with `chunk_index`, `token_count`, `section_header`, `content`, `preview`, `metadata`).
   - `GET /api/v1/documents/{document_id}/download?inline=true|false` streams binary directly with `X-User-ID` enforcement; authenticated `apiBlobFetch` avoids anonymous `<a href>` tenant mismatches and refreshes expired signed `download_url`s via detail refetch.
   - `POST /api/v1/documents/{document_id}/reindex` (`202 Accepted`): accepts `{ preset, index_graph? }`; returns `409` when locked by an active worker.
   - `POST /api/v1/documents/{document_id}/retry` (`202 Accepted`): accepts `{ preset?, index_graph? }` for `FAILED` or stuck docs; returns `409` when locked.
   - `DELETE /api/v1/documents/{document_id}` returns `DeleteDocumentResponse`; handles `409` (processing in progress) and `500` (R2 purge failed -> DB row preserved for retry).

4. **Scoped Search & Chat Grounding ([documents.py](../../app/api/v1/endpoints/documents.py#L800-L850), [agent.py](../../app/services/agent.py#L312-L324)):**
   - `POST /api/v1/documents/search` accepts `{ query, preset, top_k?, thread_id?, scope? }` with explicit `scope`: `"global_only" | "thread_only" | "thread_with_global" | "all_user"`, returning ranked `RAGSearchChunkResponse` items (`rrf_score`, `dense_rank`, `sparse_rank`, `source`, `content`, `metadata`).
   - Chat `POST /chat` (`ChatResponse.sources` / `thread_assets`) and `POST /chat/stream` (`SseEndEvent.sources`) attach retrieved citations (`source_id`, `document_id`, `chunk_id`, `filename`, `section`, `preview`, `content`, `view_url`, `download_url`, `metadata`).
   - **Citation navigation rule:** Link to `/knowledge/:documentId?returnTo=...` only when `document_id` is a valid non-empty ID; otherwise display `filename`, `section`, and `content` inline.

5. **Thread Media Attachments & Durable Thread Deletion ([chat.py](../../app/api/v1/endpoints/chat.py#L262-L498)):**
   - `POST /api/v1/chat/{thread_id}/assets` (`201 Created`): multipart `file` (max `10 MB`) bound to `thread_id` (returns `r2_key` and signed `presigned_url`; does not trigger vector ingestion).
   - `GET /api/v1/chat/{thread_id}/assets`: returns `ThreadAssetItem[]` with fresh signed `presigned_url`s (re-fetchable on expiry).
   - `DELETE /api/v1/chat/{thread_id}`: durable cascade deletion (`FOR UPDATE` + `DELETING`). On `409 Conflict` (concurrent upload rejected) or `502 Bad Gateway` (external cleanup/lock contention), keep the thread row & error message visible with a **Retry deletion** action.

---

## Code Quality & `clean-file-format` Standards

Every new file and refactored module in UI 2 follows [.agents/skills/clean-file-format/SKILL.md](../../.agents/skills/clean-file-format/SKILL.md) and global modularity standards:
- **Single-File Section Order:** 2–6 line module header comment (purpose + invariants) -> grouped imports (React/Next -> third-party -> `@/` internal) -> named constants (`MAX_DOCUMENT_BYTES`, `MAX_ASSET_BYTES`, `POLL_INTERVAL_MS`, `RAG_PRESETS`, `RETRIEVAL_SCOPES`) -> types/schemas -> exported public API/components -> internal helpers -> named exports (default exports reserved strictly for Next.js `page.tsx` routes).
- **Soft ~200–400 Line File Ceiling:** Separate API helpers/hooks (`src/lib/api/`), pure knowledge utilities (`src/features/knowledge/knowledge-helpers.ts`), Knowledge Library (`knowledge-library-view.tsx`, `knowledge-upload-form.tsx`, `knowledge-search-panel.tsx`), Document Detail (`document-detail-view.tsx`), and Playground Thread Knowledge & Sources drawer (`thread-knowledge-panel.tsx`).
- **Boundary & Failure Resilience:** Client-side size/empty guards before multipart upload, `FormData` untouched headers, `409`/`502`/`422`/`503` recovery banners, explicit upload-in-progress disabling, and polite `aria-live="polite"` announcements.

---

## Planned Directory & Route Additions

```text
frontend/src/
├── app/
│   └── knowledge/
│       ├── page.tsx                               # Knowledge Library route -> KnowledgeLibraryView
│       └── [documentId]/page.tsx                  # Document Detail & Chunk Inspector -> DocumentDetailView
├── components/layout/
│   └── app-shell.tsx                              # Reveal "Knowledge" (/knowledge) in left navigation rail
├── features/
│   ├── knowledge/
│   │   ├── knowledge-helpers.ts                   # Pure file validation, status helpers, citation guards, formatting
│   │   ├── knowledge-upload-form.tsx              # Scope-aware multipart upload form (Global vs Thread)
│   │   ├── knowledge-search-panel.tsx             # Scoped Hybrid RAG Search explorer (`POST /documents/search`)
│   │   ├── knowledge-library-view.tsx             # Stats cards, scope tabs, polling table, reindex/retry/delete
│   │   ├── document-detail-view.tsx               # Metadata, provider status, chunk inspector, download/retry/reindex
│   │   ├── knowledge-library-view.test.tsx        # Vitest: scopes, polling PARSING->INDEXED, retry/409/502 handling
│   │   └── document-detail-view.test.tsx          # Vitest: chunks pagination/filter, URL refresh, returnTo navigation
│   └── agents/
│       ├── thread-knowledge-panel.tsx             # Playground right drawer tab: Index doc, Attach media, Sources
│       ├── playground-view.tsx                    # Add RAG preset/mode options, per-turn sources & 3rd right panel tab
│       └── playground-view.test.tsx               # Extended Vitest: citations drawer, missing doc_id fallback, assets, 502 retry
├── lib/api/
│   ├── types.ts                                   # Export Document* / Knowledge* / RAGSearch* / ThreadAsset* OpenAPI types
│   ├── client.ts                                  # Add `apiBlobFetch` for authenticated binary download
│   ├── endpoints.ts                               # Documents + search + thread assets + thread details endpoints
│   └── hooks.ts                                   # Query keys, conditional polling (`PENDING`/`PARSING`), mutations
└── e2e/
    └── ui2-knowledge-and-assets.spec.ts           # E2E: two-thread isolation, reload during ingestion, search, source->detail->back
```

---

## Detailed UI 2 Checklist

### Step 1 — Extend Typed API Client, Endpoints & Hooks (`src/lib/api/`)
- [x] Export `DocumentUploadResponse`, `DocumentItemResponse`, `DocumentListResponse`, `DocumentDetailResponse`, `DocumentChunksListResponse`, `DocumentChunkItem`, `ReindexDocumentRequest`, `ReindexDocumentResponse`, `RetryDocumentRequest`, `DocumentRetryResponse`, `DeleteDocumentResponse`, `KnowledgeBaseStatsResponse`, `RAGSearchRequest`, `RAGSearchChunkResponse`, `RAGSearchResponse`, `ThreadAssetItem`, `ThreadAssetUploadResponse`, `ThreadDetailsResponse` in `src/lib/api/types.ts`.
- [x] Add `apiBlobFetch(path, { identity, query })` to `src/lib/api/client.ts` sharing `buildPreparedRequest` and `parseFastApiErrors` for authenticated browser downloads.
- [x] Add document & asset API functions in `src/lib/api/endpoints.ts`:
  - `fetchKnowledgeStats`, `fetchDocuments` (strictly passing `thread_id: "global"` for global scope), `uploadDocument` (`FormData`, ensuring thread exists via `fetchThreadDetails` first when `threadId` is set), `fetchDocumentDetail`, `fetchDocumentChunks`, `reindexDocument`, `retryDocument`, `deleteDocument`, `downloadDocumentBlob`, `searchDocuments`.
  - `fetchThreadDetails`, `fetchThreadAssets`, `uploadThreadAsset` (`FormData`).
- [x] Add TanStack Query hooks in `src/lib/api/hooks.ts` with tenant-scoped keys (`["tenant", userId, "documents", ...]`, `["tenant", userId, "thread", threadId, "assets"]`), automatic conditional polling (`refetchInterval: 2500`) while any document is `PENDING`/`PARSING`, and clean invalidation across stats/lists/detail/assets.

### Step 2 — Knowledge Library & Document Detail Routes (`/knowledge`, `/knowledge/:documentId`)
- [x] Reveal **Knowledge** (`/knowledge`) in `AppShell` navigation rail (`NAV_ITEMS`).
- [x] Build `src/features/knowledge/knowledge-helpers.ts` (`MAX_DOCUMENT_BYTES`, `MAX_ASSET_BYTES`, client validation, scope/status labels, `canNavigateToDocumentDetail` guard).
- [x] Build `knowledge-upload-form.tsx`, `knowledge-search-panel.tsx`, and `knowledge-library-view.tsx`:
  - Stats summary (`total_documents`, `total_chunks`, `formatted_storage`, status breakdown).
  - Scope tabs (`Global Library` -> `thread_id="global"`, `All Tenant Docs` -> omitted, `Thread Scoped` -> selected thread ID), filename search, status filter.
  - Upload form placing scope (`Global` vs `Thread`), `preset`, and `index_graph` right beside the file input; rejects empty or oversized (`> 25 MB`) files immediately; displays upload status and polls until `INDEXED`/`FAILED`.
  - Inline **Retry** button beside failure message for `FAILED` rows; **Reindex** selector (`balanced | high_precision | high_recall`) for existing rows; **Delete** confirmation bar surfacing `409` lock busy / `500` R2 errors clearly.
  - **Search Scope Tester** executing `POST /documents/search` across `global_only`, `thread_only`, `thread_with_global`, and `all_user` and inspecting returned ranked chunks & metadata (`document_id`, `thread_id`, `rrf_score`, `dense_rank`, `sparse_rank`).
- [x] Build `document-detail-view.tsx` and App Router pages (`/knowledge`, `/knowledge/[documentId]`):
  - Full metadata card, `provider_status` & `indexing_config`, authenticated **Download**, **Refresh URL**, **Reindex**, **Retry**, and **Delete** controls (in both full-screen modal on `/knowledge` and bookmarkable `/knowledge/[documentId]` page).
  - Paginated **Chunk Inspector** with client-side keyword filtering across chunk text/headers and clear `section_header` + `token_count` + `Cited source` badges.
  - Honors `?returnTo=...` safe internal path (only relative `/` paths) so opening a document from Playground chat provides a one-click **Back to conversation**.

### Step 3 — Playground Thread Knowledge, Media Assets & Citations Drawer
- [x] Build `src/features/agents/thread-knowledge-panel.tsx` and wire it as the 3rd VS Code right-side drawer tab (`Knowledge & Assets`) in `playground-view.tsx`:
  - **Index for this chat** (`POST /documents/upload` with `thread_id`) + automatic polling (`PARSING -> INDEXED / FAILED`) + Retry/Reindex/Delete controls.
  - **Attach file** (`POST /chat/{thread_id}/assets` up to `10 MB`) + `Thread Assets` list with thumbnails/signed URLs, **Refresh URLs** action, and toggle to include attached image URLs/keys in the next multimodal turn (`ChatRequest.images`).
  - **Retrieved Sources** section displaying citations captured from the latest turn's `ChatResponse.sources` / `SseEndEvent.sources` AND clickable `[Source N]` citations directly on assistant turns:
    - Links to `/knowledge/:documentId?chunkId=...&returnTo=/agents/:agentId/playground/:threadId` when `source.document_id` is present;
    - Renders `filename`, `section`, and `content`/`preview` in place when `document_id` is absent.
- [x] Expose `rag_preset` and `retrieval_mode` selectors in Playground composer cleanly whenever `Use RAG` is checked.
- [x] Upgrade Playground **Clear thread** error handling so `409` or `502` on `DELETE /chat/{thread_id}` keeps the thread accessible in `"Recent on this device"` and surfaces a clear **Retry cleanup** button alongside the failure reason.

### Step 4 — Verification Gate (Vitest, Build & Playwright E2E)
- [x] Add `src/features/knowledge/knowledge-library-view.test.tsx`:
  - `thread_id=global` vs omitted vs specific thread filter queries;
  - Upload multipart `FormData` fields (`file`, `thread_id`, `preset`, `index_graph`) without forcing `Content-Type`;
  - `PARSING -> INDEXED` and `PARSING -> FAILED` polling transitions + Retry action;
  - Scoped search requests (`thread_only`, `thread_with_global`, `global_only`) and `409` error handling.
- [x] Add `src/features/knowledge/document-detail-view.test.tsx`:
  - Metadata + paginated chunk inspection + `Cited source` highlight + `returnTo` link preservation + authenticated blob download + expired URL refresh.
- [x] Extend `src/features/agents/playground-view.test.tsx`:
  - Index-for-chat vs Attach-file controls, citation link vs fallback inline passage when `document_id` is missing, and `502` thread-delete failure keeping retry action available.
- [x] Add `frontend/e2e/ui2-knowledge-and-assets.spec.ts`:
  - **Two-thread isolation** (`Thread A`, `Thread B`, `Global` fixtures; `thread_with_global` includes `A` + `Global` and excludes `B`), **page reload mid-ingestion** continuing status polling to `INDEXED`, **source drawer -> `/knowledge/:docId` -> back to transcript**, **media attachment listing**, and **502 failed thread cleanup -> retry -> surviving B & global documents**.
- [x] Run full verification gate from `frontend/`:
  - `npm run typecheck`
  - `npm run lint`
  - `npm run test`
  - `npm run build`
  - `npm run test:e2e`
