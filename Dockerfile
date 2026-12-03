ARG NODE_IMAGE=node:24-alpine

FROM ${NODE_IMAGE} AS build
WORKDIR /opt/agent-workflow
ENV NODE_ENV=development

COPY package.json package-lock.json ./
COPY apps/control-panel/package.json apps/control-panel/
COPY apps/server/package.json apps/server/
COPY packages/core/package.json packages/core/
COPY packages/mcp/package.json packages/mcp/
COPY packages/runtime/package.json packages/runtime/
COPY packages/storage/package.json packages/storage/

RUN npm ci --ignore-scripts --include=dev

COPY . .
RUN npm run build

FROM ${NODE_IMAGE} AS runtime
WORKDIR /opt/agent-workflow
ENV NODE_ENV=production
ENV AWF_HOST=0.0.0.0
ENV AWF_PORT=7390
ENV AWF_DATA_DIR=/data
ENV AWF_WORKFLOWS_DIR=/opt/agent-workflow/workflows

COPY --from=build /opt/agent-workflow /opt/agent-workflow
RUN mkdir -p /data

EXPOSE 7390
CMD ["node", "apps/server/dist/index.js"]
