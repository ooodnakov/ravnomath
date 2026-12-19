# syntax=docker/dockerfile:1

FROM oven/bun:1-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1-alpine AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV UPLOAD_DIR=/data/uploads
ENV CONTENT_DIR=/app/content
RUN mkdir -p /data/uploads /app/content
COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY server ./server
COPY shared ./shared
COPY lib.ts ./
COPY src/math/frontmatter.ts ./src/math/frontmatter.ts
COPY src/math/markdown.ts ./src/math/markdown.ts
COPY src/math/expression.ts ./src/math/expression.ts
COPY src/math/interactive.ts ./src/math/interactive.ts
COPY src/math/interactive ./src/math/interactive
COPY src/math/geometry.ts ./src/math/geometry.ts
COPY src/math/interval.ts ./src/math/interval.ts
COPY src/math/diagram.ts ./src/math/diagram.ts
COPY src/math/diagram ./src/math/diagram
COPY scripts/schema.sql ./scripts/schema.sql
COPY scripts/s3-smoke.ts ./scripts/s3-smoke.ts
COPY scripts/seed-bank.ts ./scripts/seed-bank.ts
COPY scripts/seed-courses.ts ./scripts/seed-courses.ts
COPY scripts/lessons/env.ts ./scripts/lessons/env.ts
COPY scripts/bank/import.ts ./scripts/bank/import.ts
EXPOSE 8095
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:8095/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "server/app.ts"]
