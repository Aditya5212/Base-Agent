# Frontend Phase 2 (`UI 1 · Agent Playground — First Usable Release`) Plan

**Baseline:** Commit `6a51b48` (`UI 0` complete) · **Roadmap:** [FRONTEND_SETUP_AND_MILESTONES_2026-11-29.md](../../FRONTEND_SETUP_AND_MILESTONES_2026-11-29.md) · **UI 0 Plan:** [ui0-connected-workspace.md](ui0-connected-workspace.md)

---

## Goal

Deliver the shortest complete end-to-end builder loop in the browser:

> **Create or edit an agent → Open its playground → Chat (sync & live SSE stream) → Reload → Continue the same thread**

When UI 1 completes, a developer or operator can create, configure, clone, promote, and conversationally test custom agents entirely from the workspace without opening Swagger UI.

---

## Backend Contracts & Critical Invariants

Verified directly against backend schemas and endpoints:

1. **Agent CRUD & Actions ([agents.py](../../app/api/v1/endpoints/agents.py), [agent.py](../../app/schemas/agent.py), [llm.py](../../app/core/llm.py)):**
   - `POST /api/v1/agents` (`201`): accepts `AgentCreate` (`name`, `description?`, `config: AgentConfig`, `is_default`, `is_published`).
   - `GET /api/v1/agents/{agent_id}` (`200`): returns full `AgentResponse` including version and full JSONB `config`.
   - `PUT /api/v1/agents/{agent_id}` (`200`): **Config preservation rule** — when sending `config` in `AgentUpdate`, the UI must merge edited `identity` and `model` fields into the loaded `agent.config` object so unedited sub-configs (`knowledge_providers`, `tools`, `structured_output`, `guardrails`, `memory`, `advanced`, `custom_settings`) are never dropped.
   - `IdentityConfig.system_prompt` requires `min_length=10` in Pydantic; enforce inline client guidance and map backend `422` validation arrays cleanly to fields.
   - `POST /api/v1/agents/{agent_id}/clone` (`201`): accepts `{ name?, description? }` (`AgentCloneRequest`).
   - `POST /api/v1/agents/{agent_id}/set-default` (`200`): promotes agent to tenant default.
   - `DELETE /api/v1/agents/{agent_id}` (`204`): deletes non-default agent (`400`/`409` if default).
   - Default DeepSeek presets in [llm.py](../../app/core/llm.py): `deepseek-flash` (default) and `deepseek-v4-pro`, plus custom `model_id` entry when needed (`provider`: `"deepseek" | "openai" | "anthropic" | "custom"`, `response_format`: `"markdown" | "text" | "json"`).

2. **Chat, Streaming & Thread History ([chat.py](../../app/api/v1/endpoints/chat.py), [chat.py schema](../../app/schemas/chat.py), [agent.py service](../../app/services/agent.py)):**
   - `POST /api/v1/chat`: synchronous JSON turn (`ChatRequest` -> `ChatResponse` with `thread_id`, `user_id`, `agent_id`, `response`, `model`, `history_length`, `sources`, `tool_calls`). Minimal payload: `{ agent_id, thread_id, message, use_rag: false }`.
   - `POST /api/v1/chat/stream`: `fetch`-based `text/event-stream` (`StreamEvent`):
     - `event: reasoning` -> `data: {"type":"reasoning","delta":"...","node":"chat_node"}`
     - `event: token` -> `data: {"type":"token","delta":"...","node":"chat_node"}`
     - `event: end` -> `data: {"type":"end","thread_id":"...","user_id":"...","response":"...","model":"...","history_length":N,"sources"?:[...],"agent_id"?: "..."}`
     - `event: error` -> `data: {"type":"error","error":"..."}`
   - **Important streaming edge cases:**
     - Errors after HTTP `200` headers arrive inside `event: error` frames; the SSE decoder must surface these as stream errors rather than assuming `res.ok` guarantees success.
     - Protected answers (structured JSON / tools / guardrails) buffer on the server and arrive via `end.response` without preceding `token` frames; the UI must reconcile the final assistant bubble from `end.response`.
     - Server buffers can split multi-byte UTF-8 characters or `event:`/`data:` lines across arbitrary `ReadableStream` chunks; decoding must buffer incomplete frames until the double-newline (`\n\n` or `\r\n\r\n`) boundary.
   - `GET /api/v1/chat/{thread_id}/history` -> `ThreadHistoryResponse` (`thread_id`, `total_messages`, `messages: [{ role, content, id? }]`). Backend does not expose a global thread list endpoint yet; store `"Recent on this device"` thread pointers in `localStorage` scoped by `tenantId`, and always hydrate the message transcript from `/chat/{thread_id}/history`.
   - `DELETE /api/v1/chat/{thread_id}` -> optional thread reset / clear confirmation.

---

## Code Quality & Single-File Standards (`.agents/skills/clean-file-format/SKILL.md`)

All new TypeScript and React modules created in UI 1 will follow `clean-file-format` ordering and production hygiene from the first draft:
- **Consistent Top-to-Bottom File Layout:**
  1. Concise 2–6 line module header comment (purpose + non-obvious invariants/constraints)
  2. Grouped imports (`node`/React/Next built-ins -> third-party libraries -> internal `@/` imports)
  3. Named module constants & limits (`SSE_TIMEOUT_MS`, `RECENT_THREADS_STORAGE_PREFIX`, `MIN_SYSTEM_PROMPT_LENGTH`, `MODEL_OPTIONS`)
  4. Types / interfaces / error classes (`SseStreamError`, `PlaygroundTurnState`, `RecentThreadEntry`)
  5. Public API / exported React components and functions first
  6. Internal helpers below public functions
  7. Named exports consistently (default exports reserved strictly for Next.js App Router `page.tsx` routes)
- **Responsibility & Modularity:** Keep files focused (roughly 200–400 lines soft ceiling) by separating pure logic (`sse-decoder.ts`, `agent-config-mapper.ts`, `recent-threads.ts`), API transport (`endpoints.ts`, `hooks.ts`), and UI views (`agent-editor-view.tsx`, `playground-view.tsx`).
- **Production Boundaries:** Validate form inputs & parsed SSE JSON frames safely, use typed contextual errors (`ApiError`, `SseStreamError`), enforce explicit `AbortController` + timeout handling on streams, and prevent duplicate turn submissions.

---

## Planned Directory & Route Additions

```text
frontend/src/
├── app/
│   └── agents/
│       ├── new/page.tsx                          # Create agent page -> AgentEditorView(mode="create")
│       └── [agentId]/
│           ├── page.tsx                          # Edit agent page -> AgentEditorView(mode="edit")
│           └── playground/
│               ├── page.tsx                      # Entry helper redirecting to new thread UUID
│               └── [threadId]/page.tsx           # Agent playground -> PlaygroundView
├── features/
│   └── agents/
│       ├── agents-view.tsx                       # Enhanced: New Agent CTA, Clone, Set Default, Delete, Test Agent
│       ├── agent-config-mapper.ts                # Pure form <-> AgentConfig merge & field validation helpers
│       ├── agent-editor-view.tsx                 # Create/Edit form (Identity, Model, preserved config note, Save & Test)
│       ├── sse-decoder.ts                        # Pure incremental SSE parser + fetch stream wrapper
│       ├── recent-threads.ts                     # Tenant-scoped localStorage "Recent on this device" store
│       ├── playground-view.tsx                   # Transcript, reasoning drawer/toggle, composer, sync/stream mode, thread switcher
│       ├── sse-decoder.test.ts                   # Vitest: split chunks, CRLF, buffered `end`, mid-stream `error`, abort
│       ├── agent-editor-view.test.tsx            # Vitest: config merge preservation, 422 field errors, save & clone
│       └── playground-view.test.tsx              # Vitest: sync/stream send, history reload, dropped-stream refetch, duplicate submit guard
├── lib/api/
│   ├── types.ts                                  # Export AgentCreate, AgentUpdate, AgentCloneRequest, ChatRequest, ChatResponse, ThreadHistoryResponse
│   ├── endpoints.ts                              # CRUD + clone + setDefault + sendChat + fetchThreadHistory + deleteThread
│   └── hooks.ts                                  # Queries & mutations with tenant-scoped cache invalidation & polite announcements
└── e2e/
    ├── ui0-workspace.spec.ts                     # Existing UI 0 checks
    └── ui1-agent-playground.spec.ts              # UI 1 flow: create -> test agent -> chat -> reload -> second turn -> back to editor
```

---

## Detailed UI 1 Checklist

### Step 1 — Extend Typed API Contracts, Endpoints & TanStack Hooks
- [x] Export generated OpenAPI types in `src/lib/api/types.ts` (`AgentCreate`, `AgentUpdate`, `AgentCloneRequest`, `ChatRequest`, `ChatResponse`, `ChatMessage`, `ThreadHistoryResponse`, `DeleteThreadResponse`).
- [x] Extend `src/lib/api/endpoints.ts` with:
  - `fetchAgent`, `createAgent`, `updateAgent`, `deleteAgent`, `cloneAgent`, `setDefaultAgent`
  - `sendChatMessage` (`POST /chat`), `fetchThreadHistory` (`GET /chat/{thread_id}/history`), `deleteThread` (`DELETE /chat/{thread_id}`)
- [x] Extend `src/lib/api/hooks.ts` with `useAgent`, `useCreateAgent`, `useUpdateAgent`, `useDeleteAgent`, `useCloneAgent`, `useSetDefaultAgent`, `useThreadHistory`, and `useSendChat` (with zero blind retries on chat/mutation calls and clean `["tenant", userId, "agents"]` cache invalidation).
- [x] Build pure `src/features/agents/sse-decoder.ts`:
  - `decodeSseChunk` / `streamChatMessage`: parses `event:` and `data:` across chunk boundaries (`\n\n` & `\r\n\r\n`), emits typed `token`, `reasoning`, `end`, and `error` events, throws `SseStreamError` on mid-stream `error` or abnormal stream EOF without `end`, and wires `AbortController` + explicit request timeout.

### Step 2 — Agent List Actions & Agent Editor (`/agents/new`, `/agents/:agentId`)
- [x] Enhance `src/features/agents/agents-view.tsx`:
  - Add primary **`New agent`** button in page actions linking to `/agents/new`.
  - Add per-row actions: **`Test agent`** (opens `/agents/:agentId/playground/<uuid>`), **`Edit`** (`/agents/:agentId`), **`Clone`** (inline clone form using `POST /agents/{id}/clone`), **`Set default`** (for non-default agents), and **`Delete`** (inline confirmation guard for non-default agents).
- [x] Build `src/features/agents/agent-config-mapper.ts` & `src/features/agents/agent-editor-view.tsx`:
  - Editable fields for UI 1: `name`, `description`, `is_default`, `identity.system_prompt` (`min_length=10` indicator), `identity.locale`, `identity.response_format`, `model.provider`, `model.model_id` (preset selector `deepseek-flash`, `deepseek-v4-pro`, plus custom option), `model.temperature`, `model.max_tokens`, `model.enable_thinking`.
  - Merge edits onto the loaded `agent.config` so existing `knowledge_providers`, `tools`, `structured_output`, `guardrails`, `memory`, `advanced`, and `custom_settings` are preserved intact on save.
  - Display server `422` field errors inline and show version increment badge + **`Save`** and **`Test agent`** actions.

### Step 3 — Agent Playground (`/agents/:agentId/playground/:threadId`)
- [x] Build `src/features/agents/recent-threads.ts`:
  - Stores tenant-scoped `"Recent on this device"` thread entries (`threadId`, `agentId`, `preview`, `updatedAt`) in `localStorage`; handles corrupt JSON gracefully and isolates per `identity.userId`.
- [x] Build `src/features/agents/playground-view.tsx` & App Router pages:
  - Top bar showing Agent name, active model badge, **`Configure agent`** link (`/agents/:agentId`), **`New chat`** button (mints fresh UUID thread), and mobile-friendly drawer/panel for **"Recent on this device"** threads.
  - Hydrates existing messages via `GET /chat/{thread_id}/history` on mount and after page reload; shows clean loading, empty, and error states.
  - Composer with **`Send`** button, `Ctrl+Enter` submit option, streaming vs. sync mode toggle (defaulting to streaming `POST /chat/stream`, with toggle for sync `POST /chat`), and `use_rag: false` default toggle until UI 2 adds knowledge controls.
  - Live transcript: appends streamed `token` deltas, renders collapsible `reasoning` block when emitted, reconciles final text/model/history length on `end` (supporting buffered guarded replies seamlessly), prevents duplicate sends while in-flight, preserves user draft on recoverable errors, and automatically refetches `/chat/{thread_id}/history` if a stream drops mid-turn before re-enabling send.
  - Uses polite `aria-live="polite"` announcements only for completion/errors (never per-token spam).

### Step 4 — Verification Gate (Unit, Component, Build & Playwright E2E)
- [x] Add `src/features/agents/sse-decoder.test.ts` (split frames across chunks, CRLF boundaries, buffered answer on `end`, HTTP 200 `event: error` failure, premature EOF).
- [x] Add `src/features/agents/agent-editor-view.test.tsx` (config preservation on `PUT`, `min_length=10` validation display, Create & Test redirect, clone & set-default).
- [x] Add `src/features/agents/playground-view.test.tsx` (streaming token + reasoning + end reconciliation, history hydration on load, duplicate submit prevention, dropped-stream history refetch & draft restore).
- [x] Add `frontend/e2e/ui1-agent-playground.spec.ts` verifying **create agent -> open playground -> send message -> reload page -> continue second turn -> return to editor** with mocked deterministic responses.
- [x] Checked-in `frontend/openapi.snapshot.json` / `schema.d.ts` already covered all UI 1 schemas; full gate passed after implementation:
  - `npm run typecheck` (`0` errors)
  - `npm run lint` (`0` errors/warnings)
  - `npm run test` (`6` Vitest files, `20` tests passed)
  - `npm run build` (`8` App Router routes compiled with `output: "standalone"`)
  - `npm run test:e2e` (`3` Chromium Playwright tests passed)
