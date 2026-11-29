# Stage 1: build server (tsc) and web PWA (vite)
FROM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.base.json tsconfig.json tsconfig.build.json vite.config.ts ./
COPY src ./src
RUN npm run build

# Stage 2: minimal production runtime
FROM node:24-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV DATA_DIR=/app/data
ENV STATIC_DIR=/app/dist/web
ENV SERVE_STATIC=true

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
RUN mkdir -p /app/data && chown -R node:node /app

USER node
CMD ["node", "dist/server/main.js"]
