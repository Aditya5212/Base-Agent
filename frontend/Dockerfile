# ==============================================================================
# Base Agent Frontend — Production Multi-Stage Next.js Standalone Dockerfile
# ==============================================================================

# ------------------------------------------------------------------------------
# Stage 1: Install production & build dependencies deterministically
# ------------------------------------------------------------------------------
FROM node:24-alpine AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

# ------------------------------------------------------------------------------
# Stage 2: Build standalone Next.js bundle
# ------------------------------------------------------------------------------
FROM node:24-alpine AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ARG NEXT_PUBLIC_API_BASE_URL=http://localhost:8000/api/v1
ARG NEXT_PUBLIC_DEFAULT_USER_ID=ui-demo
ARG NEXT_PUBLIC_DEFAULT_USER_ROLE=user

ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_PUBLIC_API_BASE_URL=${NEXT_PUBLIC_API_BASE_URL} \
    NEXT_PUBLIC_DEFAULT_USER_ID=${NEXT_PUBLIC_DEFAULT_USER_ID} \
    NEXT_PUBLIC_DEFAULT_USER_ROLE=${NEXT_PUBLIC_DEFAULT_USER_ROLE}

RUN npm run build

# ------------------------------------------------------------------------------
# Stage 3: Minimal non-root production runtime
# ------------------------------------------------------------------------------
FROM node:24-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
    && adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/agents').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
