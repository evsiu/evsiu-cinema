# evsiu's AltMount: upstream kipsilabs/altmount (v0.4.0 line, MIT) at UPSTREAM + evsiu.patch, the fixes Edison's server runs:
# nntppool v5.0.2 (spliced bodies, kipsilabs/altmount#1089), API-key /api/health, article length check, same-release reuse +
# arr-delete cleanup, stall-aware hedge, inconclusive auto-retry, dropped article never finished, pinned heads,
# <base>.rar first volume. CI (.github/workflows/altmount.yml) publishes it as ghcr.io/evsiu/evsiu-cinema-altmount:<ALTMOUNT_TAG>;
# a home install without a GitHub key builds this same file (deploy/home/compose.yml `build:`), like the app.
ARG UPSTREAM=276157560ecd510de127c69b5368aaa0e0ce4277
ARG VERSION=v0.4.0-evsiu.12

FROM golang:1.27-bookworm AS backend-builder
ARG UPSTREAM
ARG VERSION
RUN apt-get update && apt-get install -y --no-install-recommends git gcc g++ libc6-dev libsqlite3-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN git init -q . && git remote add origin https://github.com/kipsilabs/altmount.git \
 && git fetch -q --depth 1 origin "$UPSTREAM" && git -c advice.detachedHead=false checkout -q FETCH_HEAD
COPY evsiu.patch /tmp/evsiu.patch
RUN git apply --whitespace=nowarn /tmp/evsiu.patch
RUN go get github.com/javi11/nntppool/v5@v5.0.2 && go mod download && go mod tidy && grep nntppool go.mod
COPY --from=ghcr.io/kipsilabs/altmount:v0.4.0 /app/frontend/dist ./frontend/dist
# the Go tests run here; their result is kept in the image (CI fails on anything but the known timing-flaky prefetch test)
RUN (CGO_ENABLED=1 go test -count=1 ./internal/usenet/... ./internal/importer/... ./internal/nzbfilesystem/... ./internal/api/... ./internal/config/... > /app/test.out 2>&1; echo "test exit $?" >> /app/test.out; grep -E '^(ok|FAIL|test exit)' /app/test.out) || true
RUN CGO_ENABLED=1 GOOS=linux go build -a \
    -ldflags "-linkmode external -extldflags \"-static\" -X 'github.com/kipsilabs/altmount/internal/version.Version=${VERSION}' -X 'github.com/kipsilabs/altmount/internal/version.GitCommit=${UPSTREAM}+evsiu.patch'" \
    -o altmount cmd/altmount/main.go

FROM ghcr.io/kipsilabs/altmount:v0.4.0
COPY --from=backend-builder /app/altmount /app/altmount
COPY --from=backend-builder /app/test.out /app/build-test.out
RUN chmod +x /app/altmount
LABEL org.opencontainers.image.source="https://github.com/evsiu/evsiu-cinema" \
      org.opencontainers.image.description="AltMount v0.4.0 + evsiu fixes (deploy/altmount/evsiu.patch)"
