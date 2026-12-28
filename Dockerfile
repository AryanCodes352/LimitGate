# Multi-stage image: no source secrets, local test data, or user-generated artifacts.
FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/ apps/
COPY packages/ packages/
RUN npm ci --ignore-scripts --no-audit --no-fund
# Generate explicitly; never pass the actual database secret during a build.
RUN DATABASE_URL=postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
# Local Redis is optional, explicit and bounded. No OS services run during build.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl redis-server tini && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /app /app
COPY --chown=node:node scripts/start-release.sh /app/scripts/start-release.sh
USER node
ENV NODE_ENV=production PORT=10000 LIMITGATE_UPSTREAM_ORIGINS=http://127.0.0.1:4101
EXPOSE 10000
ENTRYPOINT ["/usr/bin/tini","--"]
CMD ["/bin/sh","/app/scripts/start-release.sh"]
