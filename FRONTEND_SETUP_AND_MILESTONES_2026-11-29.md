# Base Agent Builder · Frontend setup, page map and testing milestones

## Long-term view

A builder should be able to create an agent, give it instructions and knowledge, try it in a real conversation, then use tools and workflows to do repeatable work. When a result surprises them, the same workspace should let them inspect the source passage, tool outcome, approval decision or workflow event that explains it. Eventually a builder should be able to publish a tested revision and identify exactly which revisions served a request.

Start with the shortest useful journey: **create an agent → talk to it → reload → continue the same conversation**. Add knowledge next, then workflow observation and control, then authoring. Each release should give you a new backend behavior you can exercise from a browser. Immutable dependency revisions, production identity, published endpoints and advanced orchestration remain separate backend milestones. A workflow run already captures its graph definition. Pinned tool revisions and rollback need their own contracts before they get UI controls.

**Baseline, 29 November 2026.** Repository review at `e4e428d`. The repository contains the FastAPI application, worker and tests. The frontend folder, browser routes and frontend test commands below are proposed. UI milestone numbers are local to this plan. Starting the playground now brings forward the frontend work in TODO.md while PostgreSQL recovery verification continues. [Delivery order](TODO.md) · [Product vision](Vision_and_Roadmap.md) · [Execution audit](PROJECT_AUDIT_2026-11-18.md)

## What the backend gives the UI today

API paths below are relative to `/api/v1`. Browser routes in the next section are separate. Read the running API contract at `/api/v1/openapi.json`; read feature flags from `GET /workflows/capabilities`. The flags describe supported features. Only executing a turn or run establishes that its provider or worker is available. [Router registration](app/api/v1/router.py) · [Capability endpoint](app/api/v1/endpoints/workflows.py)

| Area | Existing contract | UI consequence |
|---|---|---|
| Identity and readiness | `GET /users/me`, `/ping`, `/health`. Local identity can come from `X-User-ID`. Missing identity defaults to root. Health can return 503 while ping succeeds. | Bind one explicit ordinary demo user to requests. Distinguish API unavailable, backend initializing and empty workspace. User management, raw storage and maintenance get separate operator navigation. |
| Agents and chat | Agent CRUD, clone, default lookup/promotion. JSON chat and POST SSE chat. Thread details, history, assets and cascade deletion by ID. | Name and description appear in the catalog. Behavior comes from `config.identity.system_prompt`. Save the entire edited config when sending `config` on PUT. Chat has no server-side thread list route. |
| Knowledge | Document upload, inventory, stats, detail, chunks, download, reindex, retry, deletion and search. Thread assets have a separate upload/list endpoint. | Offer distinct actions for attaching media and indexing a document. “Global documents” inventory must send `thread_id=global`; omitting the inventory filter lists all the user's documents. Default unthreaded retrieval searches global knowledge. |
| Tools and schemas | Tool CRUD, built-in inventory and `POST /tools/{id}/execute` with `arguments`. Structured schema CRUD at `/structured-schemas`. | Use a saved tool's ID for direct execution. Render `success` and `error` from the response body. Schema validation on save and agent output enforcement are separate user actions. |
| Workflows | CRUD, dry-run validation, retrieve-node knowledge attachment, per-workflow run list, async start, run detail, ordered events, state and controls. | Open history from a workflow. Use run state and its supported controls for buttons. Render a historic graph from the run's snapshot. Global run search, revision history and run-event streaming need future APIs. |
| Operations | User CRUD and self profile, raw R2 object operations, admin dispatch retry and stale-run reconciliation. | Keep raw object management out of the builder's knowledge library. Local mock identity is a development aid. Production sign-in and authorization belong to the publishing phase. |

Source contracts: [agents](app/services/agent_service.py) · [chat](app/api/v1/endpoints/chat.py) · [documents](app/api/v1/endpoints/documents.py) · [tools](app/api/v1/endpoints/tools.py) · [schemas](app/api/v1/endpoints/structured_schemas.py) · [users](app/api/v1/endpoints/users.py) · [storage](app/api/v1/endpoints/storage.py) · [identity](app/core/auth.py)

## Page graph and navigation

The sidebar opens a resource list. A row opens a detail page with a stable URL. “Test agent” opens its playground. “Run workflow” opens the resulting run. Keep the parent resource and tenant in navigation and cache keys so Back, refresh and copied links have predictable behavior.

```mermaid
flowchart TD
    Home["/"] --> Agents["/agents"]
    Agents --> NewAgent["/agents/new"]
    NewAgent -->|Save| Editor["/agents/:agentId"]
    Agents --> Editor
    Editor -->|Test agent| Play["/agents/:agentId/playground/:threadId"]
    Play -->|Configure agent| Editor
    Play -->|Inspect indexed source| Doc["/knowledge/:documentId"]
    Home --> Knowledge["/knowledge"]
    Knowledge --> Doc
    Home --> Flows["/workflows"]
    Flows --> Flow["/workflows/:workflowId"]
    Flows --> NewFlow["/workflows/new"]
    NewFlow -->|Save| Flow
    Flow --> Canvas["/workflows/:workflowId/edit"]
    Canvas -->|Save| Flow
    Flow --> Runs["/workflows/:workflowId/runs"]
    Runs --> Run["/workflows/:workflowId/runs/:runId"]
    Flow -->|Start run| Run
    Run -->|Back to runs| Runs
    Home --> Tools["/tools"]
    Tools --> Tool["/tools/new or /tools/:toolId"]
    Home --> Schemas["/schemas"]
    Schemas --> Schema["/schemas/new or /schemas/:schemaId"]
    Editor -->|Choose tool or schema| Picker["Resource picker"]
    Picker -->|Apply selection| Editor
    Home --> Profile["/settings/profile"]
    Profile -->|Admin only| Ops["/admin/users and /admin/storage"]
```

**Entry and return rules.** Initially `/` redirects to `/agents`; Home in the diagram is the shared shell. Reveal destinations as they ship. “New chat” generates a fresh thread ID and opens the playground. A browser-local list can remember recent thread IDs and agent IDs per tenant. Hydrate messages from the history API, including on direct navigation. Label the list “Recent on this device.” Cross-device conversation discovery needs a paginated backend thread index. A source opens document detail only when metadata supplies a usable document ID; otherwise show filename, section and passage in place. Preserve the originating conversation when returning. On a run deep link, check its returned workflow ID against the URL. A missing or inaccessible resource gets a route back to its parent list.

## Visual specification

| Surface | Desktop layout | Small screens and interaction |
|---|---|---|
| Workspace shell and lists | A 224 px left navigation rail, breadcrumbs, page title and one primary action. Use a white work surface, slate text, subtle gray dividers and indigo for selection. Rows show the resource name, relevant status and last update. | Replace the rail with a labeled menu. Stack row metadata below the name. Restore focus to the initiating control when a drawer closes. |
| Agent editor and playground | Group Identity, Model, Knowledge, Tools and Output in the editor. Keep Save and Test agent visible. In chat, show agent name and thread switcher above a readable transcript, composer below, sources and assets in a right drawer. Keep the draft across a recoverable send error. | One panel at a time. Open sources from the answer that cited them. Show an explicit New chat button, a labeled Send button and visible keyboard focus. |
| Knowledge and tools | Tables for inventory, a detail panel for metadata, chunk previews or a test result. Put upload scope beside the file chooser. Label tool execution as an action with potential side effects. | Use full-width detail views. Wrap long filenames; let JSON samples scroll inside their panel. Put the failure reason beside Retry. |
| Workflow viewer and editor | Viewer opens with status, latest node and available action; ordered events below, selected event details alongside. Editor has a node palette, canvas and selected-node inspector. Use labeled branch edges. Keep the snapshot viewer read-only. | Collapse inspector and palette into drawers. Provide a keyboard-accessible node/edge list with source, target and branch fields for adding connections. Keep run controls available without interacting with the canvas. |

Use Inter for controls and body text, IBM Plex Mono for IDs, JSON and durations. Use text and an icon alongside status color: queued in gray, running in blue, waiting in amber, completed in green, failed in red. Reserve red buttons for destructive confirmation. Design loading, first-use empty, filtered-empty, permission, validation and service-failure states for each list. Announce completion and errors via a polite live region; announcing each streamed token makes a transcript difficult to follow. Keep input labels visible and restore scroll position when returning from detail.

## Local setup and test environments

1. **Prepare the API.** From the repository root run `uv sync`. Configure the backend environment from `.env.example` with a local development PostgreSQL/pgvector database. Apply `uv run alembic upgrade head`. For a live chat supply the configured LLM credentials; for indexed knowledge supply embeddings and a development R2 bucket. Keep all service credentials in the backend environment. [Environment template](.env.example) · [Backend setup](README.md)
2. **Run API and worker.** Use `docker compose up --build` with the configured database, or start `uv run uvicorn app.main:app --reload` and `uv run taskiq worker app.core.taskiq:broker app.tasks.document_tasks` in separate terminals. Compose defines API and worker services; supply PostgreSQL separately. Open `http://localhost:8000/api/v1/ping`, then `/api/v1/health`. Verify worker delivery with an actual queued run in UI 3. [Compose services](docker-compose.yml) · [Registered tasks](app/tasks/__init__.py)
3. **Scaffold the web app in UI 0.** Proposed folder `frontend/`, npm, Next.js App Router, TypeScript, Tailwind and ESLint. From the repository root run `npx create-next-app@latest frontend --ts --eslint --tailwind --app --src-dir --use-npm`. Record the chosen supported Node version and commit the npm lockfile. In that folder run `npm run dev`. Use `NEXT_PUBLIC_API_BASE_URL=http://localhost:8000/api/v1` in `frontend/.env.local`. The API already permits localhost port 3000. Check exact origin if using another port. [Next.js setup](https://nextjs.org/docs/app/getting-started/installation) · [CORS settings](app/core/config.py)
4. **Provide one API client.** Place browser routes in `src/app/`, domain components in `src/features/`, and transport, generated OpenAPI types, error handling and POST stream parsing in `src/lib/api/`. Use TanStack Query for server data. Keep form drafts local. Set an explicit development identity such as `X-User-ID: ui-demo`, use the same identity for every request, and clear tenant-scoped caches on a switch. Pass FormData directly for uploads so the browser sets the multipart boundary. Handle FastAPI string and validation-array errors, network failures, 429 and 503 centrally. Avoid automatic retries for mutations that send messages, execute tools or start runs.
5. **Make verification repeatable.** From UI 0 add npm scripts for type checking, linting, Vitest/Testing Library and Playwright, alongside the production build. Use Playwright role/label selectors, a fresh browser context and unique tenant/thread IDs per test. Install Chromium with `npx playwright install chromium`. Keep two browser suites: intercepted API responses for deterministic rendering failures, and browser → real FastAPI → disposable services for acceptance. For the latter, configure the API **and worker** to use the isolated database. The pytest fixture's `TEST_DATABASE_URL` applies to pytest processes. A separately launched API/worker reads its own `DATABASE_URL`. Stub the LLM or external HTTP recipient at the provider boundary for deterministic end-to-end assertions. [Playwright testing guidance](https://playwright.dev/docs/best-practices) · [Pytest environment](tests/conftest.py)

## Delivery milestones

### UI 0 · Connected workspace

**Build.** Ship the shell, connection states, tenant-aware client and an Agents list. Put the development identity in Settings. OpenAPI type generation should be repeatable against the checked-out backend. Configure the browser test runner to start the frontend and wait for the isolated API before live tests.

**Backend through the UI.** Open Agents as the seeded demo user. Confirm `GET /users/me` returns that identity, `GET /agents` supplies the rows and `GET /workflows/capabilities` supplies feature availability. Stop the isolated API, reload, then restart it and click Retry. The original rows should return without changing tenant.

**Frontend tests and exit.** Component-test empty, busy, populated and 503 states. Browser-test keyboard navigation, refresh and switching between two seeded tenants with distinct agents. Exit when a backend outage has its own recovery action and cannot look like “no agents.”

### UI 1 · Agent Playground — first usable release

**Build.** Agents list → New agent → saved editor → Test agent. Start with name, description, system prompt, locale, format and model. Preserve unsupported or unedited config fields when saving. Add clone and set-default from the list menu. Start with synchronous `POST /chat`, then add `POST /chat/stream` via fetch and a streaming decoder. Parse complete SSE frames across network chunk boundaries. Append token deltas, handle reasoning separately, reconcile the final answer with `end`, and surface an `error` even after HTTP 200. Protected answers can arrive buffered. [Stream envelope](app/schemas/chat.py) · [Execution implementation](app/services/agent.py)

**Backend through the UI.** Create an agent with the description “Support test agent” and a prompt asking it to prefix answers with “Support desk”. Save and re-open; verify the stored config. Test it with a new thread, recording the returned agent ID and model. A minimal chat body is `{"agent_id":"<saved UUID>","thread_id":"<new thread ID>","message":"Say hello","use_rag":false}`. Reload and confirm history via `GET /chat/{thread_id}/history`. Edit the prompt, test in a fresh thread and confirm the original history still opens. Use a deterministic provider fixture that records the effective system prompt for the automated assertion.

**Frontend tests and exit.** Unit-test draft round trips, split SSE frames, buffered answers, interrupted streams and duplicate submit prevention. Browser-test create → chat → refresh → second turn and Back to editor. On a dropped stream refetch history before offering another send. Exit when one operator can repeat the journey without Swagger. Backend companions: [agent tests](tests/test_agents.py) · [chat tests](tests/test_api.py) · [agent runtime contracts](tests/offline/test_agent_and_code_contracts.py).

### UI 2 · Knowledge library and thread attachments

**Build.** Add global library, document detail, searchable chunks and download. In an existing conversation expose “Attach file” for `POST /chat/{thread_id}/assets` and “Index for this chat” for `POST /documents/upload`. The latter takes multipart `file`, `thread_id`, `preset` and optional `index_graph`. Show upload completion immediately, then poll the document record for processing status. Present reindex for indexed content and retry for failures. Use current signed URLs from the API. [Document routes](app/api/v1/endpoints/documents.py) · [Thread routes](app/api/v1/endpoints/chat.py)

**Backend through the UI.** Create threads A and B with one chat turn each. Upload small text fixtures containing unique markers to A, B and global scope. Wait for INDEXED. Open the global library with `GET /documents?thread_id=global` and A's panel with `?thread_id=A`. Exercise `POST /documents/search` with `thread_only`, `thread_with_global` and `global_only`. Inspect source IDs and chunk text directly; use the generated answer as a separate smoke check. A plus global should exclude B. Confirm a media attachment appears in Assets. Simulate a cleanup failure during thread deletion, keep the row available to retry, then confirm B and global fixtures survive successful cleanup.

**Frontend tests and exit.** Test scope labels, file selection, multipart fields, processing → indexed/failed, expired download URL refresh and 409/502 recovery. Browser-test two-thread isolation, refresh during ingestion, source drawer and return to transcript. Exit when the operator can explain which uploaded file grounded an answer. Backend companions: [document contracts](tests/offline/test_document_contracts.py) · [thread reliability](tests/test_thread_reliability.py) · [index generations](tests/integration/test_index_generations.py).

### UI 3 · Workflow runs, inspection and control

**Build.** Ship Workflows → Overview → Runs → Run detail before the canvas. Seed a small workflow via the API for this phase. Start with `POST /workflows/{id}/run` and navigate using the returned run ID after 202. Poll detail and fetch `events?after_sequence=N` and `state` under `/workflows/runs/{run_id}`. Deduplicate by run and sequence, drain additional pages, slow polling on inactive tabs and stop after the terminal event history is fetched. Render `supported_controls`, `control_request`, `pending_approval`, elapsed active time and redacted variables. A pause request may take until the next node boundary.

**Backend through the UI.** Use two fixtures. For manual pause, have a controllable slow first node and a second observable step: start → request pause → release first node → see PAUSED → resume with `{"resume_data":{}}` → observe the second step exactly once. For approval, run START → human approval → END, inspect its message and submit a decision in `resume_data`. For a tool approval the decision must include `"approved":true` to proceed. Resume can return queued status before execution finishes. Exercise cancellation, expiration and an exhausted dispatch in the disposable stack. Reload run detail and verify event order, final output and absence of sensitive values. [Controls and events](app/api/v1/endpoints/workflows.py) · [Approval node](app/services/workflow/nodes/human.py)

**Frontend tests and exit.** Test pending control requests, a second tab changing state, invalid control responses, ordered cursor pages and polling cleanup on navigation. Browser-test approval after refresh and cancellation. Exit after a real Taskiq worker claims a UI-started run and the UI shows its final result. Keep the live migration, fencing and broker-interruption checks alongside this phase; a successful browser approval alone cannot demonstrate those properties. [Recovery regressions](tests/integration/test_workflow_execution_recovery.py)

### UI 4 · Tool testing, structured outputs and advanced agent configuration

**Build.** Add Tools and Schemas lists and detail forms. List built-ins separately via `GET /tools/built-in`. Offer HTTP, code and database forms from the discriminated tool config; keep code execution in the trusted development workspace. For variable schemas provide a labeled JSON editor with field-level errors. Test a saved tool with `POST /tools/{id}/execute` and `{"arguments":{...}}`. Surface result, duration when supplied and failure reason. For credential edits preserve masked values according to the update contract and omit untouched config on metadata-only edits. Integrate resource pickers into the agent editor, including schema selection, enforcement and guardrails. [Tool schemas](app/schemas/tool.py) · [Agent config](app/schemas/agent.py)

**Backend through the UI.** Create a deterministic calculator-style code tool, execute with known input, attach it to an agent and exercise a tool-enabled turn. Save a schema with a required field, enable enforcement and check valid and invalid provider fixtures. Check that secrets stay masked on reopen. Use a local HTTP recipient to simulate a write followed by a lost response, and verify recorded calls and uncertain outcomes through the workflow tool path. Keep the distinction between a direct tool result and a durable workflow invocation visible.

**Frontend tests and exit.** Component-test tool-type switching, JSON syntax errors, server-side schema rejection, masked-secret edits, and HTTP 200 with `success:false`. Browser-test tool → execute → agent attachment and schema → agent → validated response. Exit when both resources can be created and exercised through the UI. [Tool tests](tests/test_tools_api.py) · [Schema tests](tests/test_structured_schemas.py) · [Retry guarantees](tests/offline/test_recovery_guarantees.py)

### UI 5 · Visual workflow authoring

**Build.** Start New workflow with connected Start and End nodes. Use React Flow for interaction and a small adapter between its canvas model and the backend graph. Preserve stable node IDs, type/config, `position`, edge source/target/condition/label, input/output schemas and recursion limit. The palette follows capabilities: start, end, chat, retrieve, conditional, code, tool_call and human_approval. Build retrieve knowledge attachment, tool selection and labeled conditional branches. Keep parallel, subgraph and static fan-out unavailable until the API advertises executable support. [Workflow schema](app/schemas/workflow.py) · [Validator](app/services/workflow/validator.py) · [React Flow guide](https://reactflow.dev/learn)

**Backend through the UI.** Submit the full create-shaped draft to `POST /workflows/validate`. Handle both request validation errors and a successful HTTP response carrying `valid:false`. Save via workflow CRUD, reopen and compare the graph. Execute a conditional workflow with two inputs and inspect which branch ran. Attach knowledge to a retrieve node, run with a conversation thread and check its source. Edit the draft during a paused run and verify the historic view and resumed execution use the stored graph snapshot.

**Frontend tests and exit.** Unit-test API → canvas → API round trips, including positions, branch conditions and unedited config. Browser-test connection by keyboard, invalid edge feedback, validation → save → run, unsaved navigation and snapshot inspection. Exit when someone can author and diagnose a working workflow without writing graph JSON. [Compiler tests](tests/test_workflow_compiler.py) · [Execution contracts](tests/offline/test_execution_contracts.py)

### UI 6 · Operator views and future product expansion

**Build.** Show profile from `/users/me`. Add admin-only user inventory, storage stats/object details and deliberate maintenance actions as operational needs arise. Keep raw deletes behind a confirmation showing the exact target. A standard builder manages indexed documents through Knowledge. Follow the versioning backend with a revision picker and diff only after stable revision IDs and dependency pinning exist.

**Backend through the UI.** As an ordinary seeded user, check tenant isolation and direct-link denial. As an admin fixture, inspect another seeded user's permitted management views and a disposable bucket object. Verify actual API refusal for restricted actions independently of hidden menu entries. With versioning later, pause before a tool, edit its draft, resume and verify the pinned revision executed.

**Frontend tests and exit.** Browser-test role-specific navigation, forbidden deep links, keyboard confirmation and recovery after a rejected mutation. Keep public publishing, production login, billing and multi-agent orchestration as roadmap work. Exit this milestone when operators can diagnose the covered failures and builders see only actions they can use. [User API tests](tests/test_users_api.py) · [Storage API tests](tests/test_storage_api.py)

## How to call a milestone done

| Evidence | Run and record |
|---|---|
| Backend contracts | From root, `uv run pytest -q`. For service-backed evidence, supply a disposable pgvector `TEST_DATABASE_URL` and run `uv run pytest --run-integration`. Record skipped tests and reasons. For the recovery milestone include a populated upgrade from the prior schema and an actual API-to-worker run. |
| Frontend correctness | From `frontend/` after scaffolding, run the proposed `npm run typecheck`, `npm run lint`, `npm run test`, `npm run build` and `npx playwright test`. Keep an independent test for each phase's happy path and most consequential failure. |
| Human acceptance | Record commit, environment, tenant and fixture IDs, browser journey, expected versus observed result, and cleanup outcome. For failed browser runs keep the test trace in the test environment. Use sanitized fixture data. Distinguish simulated providers, live service checks and unexecuted cases. |

**First implementation ticket:** scaffold the connected workspace, open Agents as `ui-demo`, and prove refresh, empty state and API failure recovery. **First product demo:** save “My Test Agent”, open its playground, send a turn, reload and continue the same thread. That is the handoff from setup to a UI you can use for daily backend testing.
