# evsiu Media — single image: built SPA + Node BFF (Fastify). MODE=mock|live.
# syntax=docker/dockerfile:1.7
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# a Docker build has no repo metadata: the commit is passed in (docker build --build-arg BUILD_SHA=<short sha>); Settings > About and /healthz show it
ARG BUILD_SHA=
ENV BUILD_SHA=$BUILD_SHA
# media for MockSource is committed (scripts/gen-media.sh regenerates it with ffmpeg)
# VITE_SOURCE=live: this SPA is always served by its BFF, so it never guesses "demo" from a slow or failing
# /api/config — it retries ("Reconnecting to evsiu…") and the BFF's MODE decides (web/src/app/boot.ts)
RUN VITE_SOURCE=live npm run build && npm prune --omit=dev

# whisper.cpp's own small server: subtitles made from the sound (server/src/playback/speechsubs.ts). Built from its sources, version 1.8.5,
# as PyPI's pywhispercpp 1.5.3 carries them (a file there never changes), checked against its hash. On x86 it brings one build of its
# arithmetic per kind of processor and picks the best at the start, so an old computer runs it too.
FROM node:22-alpine AS whisper
ARG WHISPER_URL=https://files.pythonhosted.org/packages/da/12/d7a608a39bfce8838481288896e79cfc5510a9f3d6f8cb13959c2f149f75/pywhispercpp-1.5.3.tar.gz
ARG WHISPER_SHA256=0f87758e81e9e4d5232d483d58cec13fc3a431e0d1734131db9f9c1b2269c35d
ARG TARGETARCH
RUN set -eu; \
    apk add --no-cache build-base cmake linux-headers; \
    mkdir -p /src /out; \
    wget -qO /tmp/w.tgz "$WHISPER_URL"; \
    echo "$WHISPER_SHA256  /tmp/w.tgz" | sha256sum -c -; \
    tar xzf /tmp/w.tgz -C /src --strip-components 1; \
    case "${TARGETARCH:-$(uname -m)}" in amd64|x86_64) kinds="-DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON" ;; *) kinds="" ;; esac; \
    cmake -S /src/whisper.cpp -B /b -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=ON -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF $kinds \
      -DWHISPER_BUILD_TESTS=OFF -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON -DCMAKE_INSTALL_RPATH='$ORIGIN' -DCMAKE_EXE_LINKER_FLAGS=-Wl,-z,stack-size=8388608 >/dev/null; \
    cmake --build /b -j"$(nproc)" --target whisper-server >/dev/null; \
    cp /b/bin/whisper-server /out/; \
    find /b -name '*.so*' -exec cp -P {} /out/ \;; \
    find /out -type f ! -name '*.txt' -exec strip {} \;; \
    cp /src/whisper.cpp/LICENSE /out/

FROM node:22-alpine
# ffprobe: per-packet sizes of the cached head of a file (real VBR for smart start)
# ffmpeg: round 11 trailer previews (copy-mux of YouTube's H.264 + AAC into a fragmented MP4, no transcode)
# tini: the server isn't process 1, which Linux won't let anything inside the container end (server/src/hang-watch.ts)
RUN apk add --no-cache ffmpeg ca-certificates tini libstdc++
# Round 11: yt-dlp resolves trailer URLs for the server-direct previews (server/src/playback/previews.ts). A PINNED release,
# verified against that release's SHA2-256SUMS *and* the hash pinned here — the build fails on any mismatch. The server
# self-updates it daily into /cache/bin (verified the same way; PREVIEW_YTDLP_AUTOUPDATE=0 disables).
ARG YTDLP_VERSION=2026.08.19
ARG YTDLP_SHA256_AMD64=f3dec9cfeaf304cec98290fe41c6ad465d4b747d302473559643e7af24929722
ARG YTDLP_SHA256_ARM64=17b164c4d258be92bb1ad146cb7c336b783aedb380814aabbcb7d52937f77e57
ARG TARGETARCH
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      arm64) asset=yt-dlp_musllinux_aarch64; pinned="$YTDLP_SHA256_ARM64" ;; \
      *) asset=yt-dlp_musllinux; pinned="$YTDLP_SHA256_AMD64" ;; \
    esac; \
    base="https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}"; \
    wget -qO /tmp/SHA2-256SUMS "$base/SHA2-256SUMS"; \
    wget -qO /usr/local/bin/yt-dlp "$base/$asset"; \
    listed="$(awk -v a="$asset" '$2 == a { print $1 }' /tmp/SHA2-256SUMS)"; \
    [ -n "$listed" ] || { echo "yt-dlp: $asset not in SHA2-256SUMS" >&2; exit 1; }; \
    [ "$listed" = "$pinned" ] || { echo "yt-dlp: SHA2-256SUMS ($listed) != pinned ($pinned)" >&2; exit 1; }; \
    echo "$pinned  /usr/local/bin/yt-dlp" | sha256sum -c -; \
    chmod 755 /usr/local/bin/yt-dlp; \
    rm -f /tmp/SHA2-256SUMS; \
    /usr/local/bin/yt-dlp --version
ENV NODE_ENV=production \
    MODE=mock \
    PORT=8080 \
    HOST=0.0.0.0 \
    WEB_DIR=/app/dist/web \
    CACHE_DIR=/cache \
    YTDLP_BIN=/usr/local/bin/yt-dlp
WORKDIR /app
COPY --from=whisper /out /usr/local/lib/whisper
# fail the build if it can't load (a library missing on Alpine)
RUN /usr/local/lib/whisper/whisper-server --help >/dev/null 2>&1
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/dist/web ./dist/web
# the setup tool, for a server that runs its TV app fetcher from this image (deploy/truenas/compose.yml, apk-fetch)
COPY --from=build /app/deploy/setup/package.json ./setup/package.json
COPY --from=build /app/deploy/setup/dist ./setup/dist
RUN mkdir -p /cache && chown -R node:node /cache
# the image proxy needs sharp's linux-musl binary (resize + AVIF/WebP): fail the build if it can't load and encode
RUN node -e "import('sharp').then(({default:s})=>s({create:{width:8,height:8,channels:3,background:'#123'}}).avif().toBuffer()).then(b=>console.log('sharp ok',b.length)).catch(e=>{console.error('sharp broken:',e.message);process.exit(1)})"
RUN node -e "import('@dicebear/core').then(async({Avatar,Style})=>{const r=(await import('node:module')).createRequire('/app/x.js');const d=JSON.parse(require('fs').readFileSync(r.resolve('@dicebear/styles/marbles.json'),'utf8'));console.log('dicebear ok',new Avatar(new Style(d),{seed:'a'}).toString().length)}).catch(e=>{console.error('dicebear broken:',e.message);process.exit(1)})"
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1
# node:sqlite (progress ledger) is stable enough on Node 22.13+ but still prints an ExperimentalWarning
ENTRYPOINT ["/sbin/tini", "-s", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "server/dist/index.js"]
