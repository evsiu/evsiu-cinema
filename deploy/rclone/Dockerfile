# evsiu's rclone: upstream rclone v1.76.1 (MIT) at UPSTREAM + evsiu.patch. The patch makes a read end with an error when the
# source stops sending before the end of the file. Without it, rclone's side-by-side reading (--vfs-read-chunk-streams) waits
# for ever after such a cut: every program that reads the file hangs and can't even be killed, so one damaged copy froze
# Sonarr's file check and every new episode behind it (Dexter, 1 Jan 2027). Upstream's newest code has the same fault.
# CI (.github/workflows/rclone.yml) publishes it as ghcr.io/evsiu/evsiu-cinema-rclone:<EVSIU_RCLONE_TAG>; a home install
# without a GitHub key builds this same file (deploy/home/compose.yml `build:`), like AltMount.
ARG UPSTREAM=90b51bb9bccc1df9ab0edb9524b30345315ab00b
ARG VERSION=1.76.1-evsiu.1

# the same Go image as deploy/altmount, so a home install that builds both downloads it once
FROM golang:1.27-bookworm AS go
COPY source.sh evsiu.patch /tmp/evsiu/
WORKDIR /src

# only CI builds this one (`target: test`): the patch's own test plus upstream's for the reader and the cache on top of it
FROM go AS test
ARG UPSTREAM
RUN sh /tmp/evsiu/source.sh "$UPSTREAM" && go test -count=1 ./fs/chunkedreader/ ./vfs/vfscache/...

# one step that leaves only the program: rclone's source, modules and build cache are 2.7 GB, and would stay on a friend's disk
FROM go AS build
ARG UPSTREAM
ARG VERSION
RUN sh /tmp/evsiu/source.sh "$UPSTREAM" \
 && CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags "-s -X github.com/rclone/rclone/fs.Version=v${VERSION}" -o /rclone . \
 && go clean -cache -modcache && rm -rf /src/* /src/.git

FROM rclone/rclone:1.76.1
COPY --from=build /rclone /usr/local/bin/rclone
LABEL org.opencontainers.image.source="https://github.com/evsiu/evsiu-cinema" \
      org.opencontainers.image.description="rclone v1.76.1 + evsiu fix (deploy/rclone/evsiu.patch)"
