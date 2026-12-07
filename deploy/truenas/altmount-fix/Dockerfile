# AltMount v0.4.0 rebuilt with nntppool v5.0.2. v0.4.0 pins nntppool v5.0.0, whose attempt race can hand back a segment as
# "first few KB + the whole article again" with a passing CRC; AltMount caches it and serves it on every read
# (kipsilabs/altmount#1089, fixed upstream in nntppool #104, tagged v5.0.1/v5.0.2). Drop this once an AltMount release ships the fix.
# Build context: a checkout of https://github.com/kipsilabs/altmount at tag v0.4.0 (build.sh does it). Same recipe as upstream's
# docker/Dockerfile.ci (glibc builder: the gopar-turbo static library does not link against musl).
FROM golang:1.27-bookworm AS backend-builder
RUN apt-get update && apt-get install -y --no-install-recommends git gcc g++ libc6-dev libsqlite3-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY go.mod go.sum ./
RUN go get github.com/javi11/nntppool/v5@v5.0.2 && go mod download
COPY ./pkg ./pkg
COPY ./internal ./internal
COPY ./cmd ./cmd
COPY ./frontend/embed_cli.go ./frontend/embed_cli.go
COPY ./frontend/embed_docker.go ./frontend/embed_docker.go
COPY --from=ghcr.io/kipsilabs/altmount:v0.4.0 /app/frontend/dist ./frontend/dist
RUN go mod tidy && grep nntppool go.mod
RUN CGO_ENABLED=1 GOOS=linux go build -a \
    -ldflags "-linkmode external -extldflags \"-static\" -X 'github.com/kipsilabs/altmount/internal/version.Version=v0.4.0-evsiu.1' -X 'github.com/kipsilabs/altmount/internal/version.GitCommit=2761575+nntppool-v5.0.2'" \
    -o altmount cmd/altmount/main.go

FROM ghcr.io/kipsilabs/altmount:v0.4.0
COPY --from=backend-builder /app/altmount /app/altmount
RUN chmod +x /app/altmount
LABEL org.opencontainers.image.description="AltMount v0.4.0 + nntppool v5.0.2 (spliced-body fix, kipsilabs/altmount#1089)"
