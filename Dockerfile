# Multi-stage Docker build for Mídia Indoor (Render, Railway, Fly.io, Cloud Run, VPS)
FROM node:22-alpine AS builder

WORKDIR /app

# Install build dependencies
COPY package*.json ./
RUN npm ci

# Copy source files
COPY . .

# Build Vite frontend and bundle Node server into dist/
RUN npm run build

# --- Production Runner Stage ---
FROM node:22-alpine AS runner

WORKDIR /app

# Install ffmpeg/ffprobe for video faststart optimization & transcoding
RUN apk add --no-cache ffmpeg

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

# Install production runtime dependencies only
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy compiled frontend & server bundle, plus static public assets & Firebase config
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public
COPY --from=builder /app/firebase-applet-config.json ./firebase-applet-config.json

# Create data & uploads directories with persistence permissions
RUN mkdir -p /app/data /app/uploads && chmod 777 /app/data /app/uploads

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
