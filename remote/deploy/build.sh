#!/bin/sh
# Compiles the relay for the server. Needs Go 1.26 or newer. The same source and
# Go version give the same bytes, so the result can be checked by hash.
set -eu
cd "$(dirname "$0")"
mkdir -p out/data out/run
for arch in amd64 arm64; do
  (cd ../relay && CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -trimpath -buildvcs=false -ldflags="-s -w -buildid=" -o "../deploy/out/plexus-relay-linux-$arch" .)
done
(cd out && sha256sum plexus-relay-linux-*)
