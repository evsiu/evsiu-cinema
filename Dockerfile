# evsiu Cinema — single image: built SPA + Node BFF (Fastify). MODE=mock|live.
# syntax=docker/dockerfile:1.7
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# media for MockSource is committed (scripts/gen-media.sh regenerates it with ffmpeg)
# VITE_SOURCE=live: this SPA is always served by its BFF, so it never guesses "demo" from a slow or failing
# /api/config — it retries ("Reconnecting to evsiu…") and the BFF's MODE decides (web/src/app/boot.ts)
RUN VITE_SOURCE=live npm run build && npm prune --omit=dev

FROM node:22-alpine
# ffprobe: per-packet sizes of the cached head of a file (real VBR for smart start)
RUN apk add --no-cache ffmpeg
ENV NODE_ENV=production \
    MODE=mock \
    PORT=8080 \
    HOST=0.0.0.0 \
    WEB_DIR=/app/dist/web \
    CACHE_DIR=/cache
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/dist/web ./dist/web
RUN mkdir -p /cache && chown -R node:node /cache
# the image proxy needs sharp's linux-musl binary (resize + AVIF/WebP): fail the build if it can't load and encode
RUN node -e "import('sharp').then(({default:s})=>s({create:{width:8,height:8,channels:3,background:'#123'}}).avif().toBuffer()).then(b=>console.log('sharp ok',b.length)).catch(e=>{console.error('sharp broken:',e.message);process.exit(1)})"
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1
# node:sqlite (progress ledger) is stable enough on Node 22.13+ but still prints an ExperimentalWarning
CMD ["node", "--disable-warning=ExperimentalWarning", "server/dist/index.js"]
