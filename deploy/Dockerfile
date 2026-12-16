ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS build
WORKDIR /opt/pwiki
# better-sqlite3 may compile from source on a new Node ABI.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
ENV npm_config_nodedir=/usr/local ONNXRUNTIME_NODE_INSTALL_CUDA=skip
COPY package.json package-lock.json ./
COPY api/package.json api/
COPY cli/package.json cli/
COPY webpage/package.json webpage/
COPY core/package.json core/
COPY mcp/package.json mcp/
RUN npm ci --no-audit --no-fund
COPY core/tsconfig.json core/
COPY core/src/ core/src/
COPY mcp/tsconfig.json mcp/
COPY mcp/src/ mcp/src/
RUN ./node_modules/.bin/tsc -b mcp && npm prune --omit=dev --no-audit --no-fund

FROM ${NODE_IMAGE} AS runtime
WORKDIR /opt/pwiki
COPY --from=build /opt/pwiki/node_modules/ ./node_modules/
COPY core/package.json core/
COPY core/resources/ core/resources/
COPY --from=build /opt/pwiki/core/dist/ core/dist/
COPY mcp/package.json mcp/
COPY --from=build /opt/pwiki/mcp/dist/ mcp/dist/
COPY mcp/remote/auth.mjs mcp/remote/project.mjs mcp/remote/server.mjs mcp/remote/
COPY deploy/entry.mjs deploy/
ENV NODE_ENV=production
USER node
ENTRYPOINT ["node", "/opt/pwiki/deploy/entry.mjs"]
