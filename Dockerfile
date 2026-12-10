# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS deps
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    ffmpeg \
    tini \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    HELLFIRE_DATA_DIR=/app/data \
    MEDIA_INBOX_DIR=/app/media

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src

RUN mkdir -p /app/data /app/media \
  && chown -R node:node /app

USER node

VOLUME ["/app/data", "/app/media"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const fs=require('fs'); fs.accessSync('/app/data', fs.constants.W_OK);"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/index.js"]
