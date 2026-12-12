FROM node:24.18.0-bookworm-slim AS dependencies
WORKDIR /app
RUN npm install -g pnpm@9.15.9
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/ packages/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY cloudfunctions/sencheWarehouse/package.json cloudfunctions/sencheWarehouse/
COPY tools/package.json tools/
RUN pnpm install --frozen-lockfile --ignore-scripts

FROM dependencies AS build
COPY . .
RUN pnpm build:web && pnpm build:server

FROM node:24.18.0-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=9000
COPY --from=build --chown=node:node /app /app
RUN rm -f .env .env.* apps/miniprogram/config.json
USER node
EXPOSE 9000
CMD ["node","apps/server/dist/main.js"]

# Intentional Dockerfile mismatch on the disposable release-gate probe only.
