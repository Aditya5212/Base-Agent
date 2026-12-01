# Frontend Phase 1 (`UI 0 · Connected Workspace`) — Plan & Completion Record

**Baseline:** Backend commit `e4e428d` · **Completed Commit:** `6a51b48` · **Roadmap:** [FRONTEND_SETUP_AND_MILESTONES_2026-11-29.md](../../FRONTEND_SETUP_AND_MILESTONES_2026-11-29.md)

---

## Goal

Establish a production-ready Next.js 16 (App Router, TypeScript, Tailwind CSS v4) workspace in `frontend/` and deliver **UI 0 (`Connected Workspace`)** with mock header-based authentication (`X-User-ID` / `X-User-Role`), typed OpenAPI contracts, TanStack Query state management, resilient backend health/error handling, `/agents` catalog, `/settings/profile`, multi-stage standalone Docker packaging, and Vitest + Playwright verification.

---

## Backend Alignment Notes

1. **Mock Auth Resolution ([auth.py](../../app/core/auth.py)):** Sending `X-User-ID: ui-demo` resolves an ordinary `user` context (`is_admin=False`), while omitted headers default to `root`.
2. **Unprovisioned Tenant on `GET /api/v1/users/me` ([user_service.py](../../app/services/user_service.py)):** `GET /agents` succeeds with an empty list for any new `X-User-ID`, whereas `GET /users/me` returns `404` until a row exists in `users`. `/settings/profile` treats `404` on `/users/me` as an unprovisioned local mock tenant and offers one-click provisioning via `POST /users`.
3. **CORS ([config.py](../../app/core/config.py)):** Backend permits `http://localhost:3000` and `http://127.0.0.1:3000` with `allow_headers=["*"]`.

---

## Completed Checklist

### Step 1 — Production Next.js Scaffold & Tooling
- [x] Initialized `frontend/` with Next.js `16.4.6` App Router, React `19.3.0`, TypeScript (`strict: true`), Tailwind CSS v4 (`@tailwindcss/postcss`), ESLint, `src/` directory, and `npm` (`package-lock.json` + `.nvmrc` `24`).
- [x] Configured `next.config.ts` with `output: "standalone"`, `poweredByHeader: false`, and baseline HTTP security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).
- [x] Added `frontend/.env.example` and `src/lib/env.ts` (`NEXT_PUBLIC_API_BASE_URL`, `NEXT_PUBLIC_DEFAULT_USER_ID`, `NEXT_PUBLIC_DEFAULT_USER_ROLE`).
- [x] Configured `Inter` + `IBM Plex Mono` fonts and visual design tokens in `src/app/layout.tsx` and `src/app/globals.css`.
- [x] Added scripts: `dev`, `build`, `start`, `lint`, `typecheck`, `test`, `test:watch`, `test:e2e`, `generate:api`.
- [x] Added multi-stage non-root `frontend/Dockerfile` (Node 24 Alpine, UID 1001 `nextjs`) and wired the `frontend` service into root `docker-compose.yml`.

### Step 2 — API Client, OpenAPI Types & Mock Auth Layer
- [x] Added `scripts/generate-api.mjs` + checked-in `openapi.snapshot.json` generating `src/lib/api/schema.d.ts` via `openapi-typescript`.
- [x] Built `src/lib/api/client.ts` with typed `ApiError` normalizing FastAPI string `detail`, 422 validation error arrays (`loc` + `msg`), `429`, `503` degraded readiness, and network failures, while preserving `FormData` uploads and injecting `X-User-ID` / `X-User-Role` / optional `X-User-Email`.
- [x] Built `src/features/auth/mock-auth-context.tsx` defaulting to `ui-demo` (`user`), persisting across reloads in `localStorage`, and cancelling + clearing TanStack Query caches (`queryClient.clear()`) on tenant switches.
- [x] Built `src/components/providers.tsx` with TanStack `QueryClient` and an accessible polite `aria-live="polite"` announcement region.

### Step 3 — Workspace Shell, Agents List & Settings/Profile
- [x] Built `src/components/layout/app-shell.tsx` (224px left rail, responsive mobile drawer with Escape & focus return, breadcrumbs, tenant badge, live connection badge).
- [x] Redirected `/` (`src/app/page.tsx`) to `/agents`.
- [x] Built `/agents` (`AgentsView`) fetching `GET /api/v1/agents` with debounced search, pagination, loading skeleton, populated rows, first-use empty state, filtered-empty state, and 503/offline recovery banner with Retry.
- [x] Built `/settings/profile` (`ProfileView`) with preset & custom mock tenant switcher, `/users/me` profile + resource stats (with one-click demo user provisioning on `404`), and live `/ping`, `/health`, `/workflows/capabilities` inspector.

### Step 4 — Verification Gate
- [x] `npm run typecheck` (`0` errors)
- [x] `npm run lint` (`0` errors/warnings)
- [x] `npm run test` (`3` Vitest files, `10` tests passed)
- [x] `npm run build` (`6/6` routes built cleanly with `output: "standalone"`)
- [x] `npm run test:e2e` (`2` Chromium Playwright tests passed)
