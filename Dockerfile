# syntax=docker/dockerfile:1
#
# ArchiMap image: a Next.js standalone server. One image, two modes, chosen at
# RUNTIME by environment, never at build time:
#
#   database:  -e POSTGREST_URL=… -e POSTGREST_SERVICE_JWT=…   (self-hosted)
#   fixture:   -e ARCHIMAP_FIXTURE=1   (serves public/fixtures/, no database)
#
#   docker build -t archimap .
#   docker run --rm -p 3000:3000 -e ARCHIMAP_FIXTURE=1 archimap
#
# No secret and no database URL enters the image. See
# docs/development/SELF_HOSTING.md for the deployed target.

# ---------------------------------------------------------------------------
# deps — install once, cached until bun.lock changes.
# ---------------------------------------------------------------------------
FROM oven/bun:1.3-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
# --frozen-lockfile so a drifted lockfile fails the build rather than silently
# resolving different versions than the ones the gates were run against.
RUN bun install --frozen-lockfile

# ---------------------------------------------------------------------------
# builder — `next build`.
# ---------------------------------------------------------------------------
FROM oven/bun:1.3-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# No mode flag here. The data routes run on the Node runtime, which reads
# process.env per request, so the same build serves either mode.
ENV NEXT_TELEMETRY_DISABLED=1
RUN bun run build

# ---------------------------------------------------------------------------
# runner — Node, not bun: `output: 'standalone'` emits a Node server.
# ---------------------------------------------------------------------------
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# Non-root: the container has no reason to run as uid 0.
RUN addgroup --system --gid 1001 nodejs \
 && adduser --system --uid 1001 --ingroup nodejs nextjs

# `output: 'standalone'` bundles the server and the modules it imports, but it
# copies NEITHER public/ NOR .next/static. Both are copied explicitly below.
# Dropping either yields a running server with no assets and no error.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public

USER nextjs

# HOSTNAME must be 0.0.0.0: the standalone server binds localhost by default,
# which inside a container is reachable only from the container itself.
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
EXPOSE 3000

CMD ["node", "server.js"]
