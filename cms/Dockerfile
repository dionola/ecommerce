FROM node:22-bookworm-slim AS builder
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@10.27.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY cms/package.json cms/package.json
COPY client/package.json client/package.json
COPY infra/package.json infra/package.json
RUN pnpm install --frozen-lockfile

COPY cms ./cms
COPY client ./client
COPY infra ./infra
ARG NEXT_PUBLIC_SERVER_URL
ENV NEXT_PUBLIC_SERVER_URL=$NEXT_PUBLIC_SERVER_URL
ENV NEXT_OUTPUT=standalone
RUN pnpm --dir cms build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=builder /repo/cms/.next/standalone ./
COPY --from=builder /repo/cms/.next/static ./cms/.next/static
RUN chown -R node:node /app
EXPOSE 3000
USER node
CMD ["node", "cms/server.js"]
