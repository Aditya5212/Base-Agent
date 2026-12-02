# Base Agent Frontend Implementation Plans

This directory stores phase-by-phase frontend plans and checklists aligned with [FRONTEND_SETUP_AND_MILESTONES_2026-11-29.md](../../FRONTEND_SETUP_AND_MILESTONES_2026-11-29.md) so architecture decisions, backend contracts, and exit criteria stay versioned alongside the codebase.

## Milestone Index

| Phase | Document | Status | Summary |
|---|---|---|---|
| **UI 0** | [ui0-connected-workspace.md](ui0-connected-workspace.md) | Complete (`6a51b48`) | Next.js 16 production setup, mock `X-User-*` tenant switcher, OpenAPI client, TanStack Query, `/agents` catalog, `/settings/profile`, Vitest + Playwright suite, standalone `Dockerfile` |
| **UI 1** | [ui1-agent-playground.md](ui1-agent-playground.md) | Complete (`a286abd`) | Agent editor (`/agents/new`, `/agents/:agentId`), list Clone / Set-Default / Delete actions, Playground (`/agents/:agentId/playground/:threadId`), `POST /chat` + `POST /chat/stream` SSE decoder, Markdown/KaTeX renderer, right-hand VS Code drawers, Vitest + Playwright gates |
| **UI 2** | [ui2-knowledge-and-thread-assets.md](ui2-knowledge-and-thread-assets.md) | Complete (pending commit) | Centralized Knowledge Library (`/knowledge`, `/knowledge/:documentId` with modal & standalone inspection), scoped uploads (`global` vs `thread_id`), status polling, chunk inspector, reindex/retry/delete, Playground Thread Knowledge & Assets drawer, per-chunk citations, scoped search sandbox, Vitest + Playwright gates |
| **UI 3–UI 6** | [FRONTEND_SETUP_AND_MILESTONES_2026-11-29.md](../../FRONTEND_SETUP_AND_MILESTONES_2026-11-29.md) | Planned | Workflow runs viewer/controls, tools & schemas lab, visual React Flow DAG canvas, and operator views |
