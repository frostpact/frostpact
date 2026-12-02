# Node 26 runs the .ts files directly: the bot has no build step, the image holds the sources and the production dependencies.
FROM node:26-slim AS deps
WORKDIR /app
# Node 25 and later ship without corepack: pnpm is installed at the version of packageManager.
RUN npm install -g pnpm@9.15.4
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod

# The staff panel and the portal (web/): a pnpm package of their own, with the type files of the bot (panel, portal) and the error keys, which hold values that the web uses only as types.
FROM node:26-slim AS web
WORKDIR /build
RUN npm install -g pnpm@9.15.4
COPY web/package.json web/pnpm-lock.yaml ./web/
RUN pnpm --dir web install --frozen-lockfile
COPY web ./web
COPY src/core/web/apiTypes.ts ./src/core/web/apiTypes.ts
COPY src/modules/admin/api/types.ts ./src/modules/admin/api/types.ts
COPY src/modules/portal/api/types.ts ./src/modules/portal/api/types.ts
COPY src/core/errorKeys.ts ./src/core/errorKeys.ts
RUN pnpm --dir web build

FROM node:26-slim
WORKDIR /app
ARG GIT_SHA=dev
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production GIT_SHA=$GIT_SHA CONFIG_DIR=/app/config
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY LICENSE NOTICE ./
COPY src ./src
COPY drizzle ./drizzle
# Font of the donations GIF (OFL licence in assets/fonts/OFL.txt).
COPY assets ./assets
# The build of the web, served by the admin module (src/modules/admin/deps.ts: web/dist).
COPY --from=web /build/web/dist ./web/dist
# config/ is NOT in the image: in production the host mounts it on /app/config (CONFIG_DIR).
# The media cache and the uploads of the portal's chat (a volume in production): a new volume takes its owner and
# permissions from here, and the bot runs as node.
RUN mkdir -p /var/cache/frostpact-media && chown node:node /var/cache/frostpact-media
USER node
CMD ["node", "src/index.ts"]
