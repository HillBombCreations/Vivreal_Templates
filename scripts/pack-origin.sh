#!/usr/bin/env bash
# The origin function's package (release E 9.2.9 B2, TPL-ZIP-LINKS), run by the release workflow on its Linux arm64
# runner after `npm run build` in the shared mode at the release commit. Prints sizes, counts and hashes only.
#   bash scripts/pack-origin.sh <40-hex commit> <out dir>
# Writes <out dir>/origin-<commit>.zip and <out dir>/origin-<commit>.sha256 (the CodeSha256 form, base64), each only
# after every check below passed, the start proof last.
set -euo pipefail
SHA="${1:-}"; OUT="${2:-}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "REFUSED: the commit must be 40 hex"; exit 2; }
[ -n "$OUT" ] || { echo "REFUSED: no out dir"; exit 2; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$ROOT/.next/standalone/server.js" ] || { echo "STOP: no standalone server (build in the shared mode first)"; exit 1; }
[ "$(uname -m)" = aarch64 ] || { echo "STOP: pack on arm64 (the function is arm64; native packages follow the build machine)"; exit 1; }
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
B="$W/bundle"
# 1. The bundle: standalone, the build's static files, public/, the handler wrapper and run.sh.
cp -a "$ROOT/.next/standalone" "$B"
mkdir -p "$B/.next"; cp -a "$ROOT/.next/static" "$B/.next/static"; cp -a "$ROOT/public" "$B/public"
cp "$ROOT/scripts/origin-serve.cjs" "$B/serve.cjs"
printf '#!/bin/sh\nexport HOSTNAME=127.0.0.1\nexec node serve.cjs\n' > "$B/run.sh"; chmod 755 "$B/run.sh"
# 2. Checks: no env file, arm64 natives where any native image package is present.
[ -z "$(find "$B" -maxdepth 2 -name '.env*' -print -quit)" ] || { echo "STOP: an .env file in the bundle"; exit 1; }
if [ -d "$B/node_modules/@img" ]; then
  ARM=$(find "$B/node_modules/@img" -maxdepth 1 -name '*linux-arm64*' | wc -l)
  echo "@img natives: linux-arm64 $ARM"; [ "$ARM" -ge 1 ] || { echo "STOP: no linux-arm64 natives"; exit 1; }
fi
# 3. The zip, links dereferenced (scripts/zip-bundle.py says why), then its size as Lambda unpacks it, with the pinned
#    Web Adapter layer (version 30: 1,565,018 bytes) against Lambda's 262,144,000; STOP above 240,000,000.
mkdir -p "$OUT"
Z="$W/origin-$SHA.zip"
python3 "$ROOT/scripts/zip-bundle.py" "$B" "$Z" || { echo "STOP: zip-bundle refused the bundle"; exit 1; }
STORED=$(python3 -c "import zipfile,sys;print(sum(i.file_size for i in zipfile.ZipFile(sys.argv[1]).infolist()))" "$Z")
TOTAL=$((STORED + 1565018))
echo "unzipped as stored $STORED bytes, with the layer $TOTAL of 262144000"
[ "$TOTAL" -le 240000000 ] || { echo "STOP: over 240,000,000 bytes"; exit 1; }
# 4. The start proof on the zip itself, before anything leaves this machine.
node "$ROOT/scripts/origin-start-proof.mjs" "$Z" || { echo "STOP: the start proof failed"; exit 1; }
CODE_SHA=$(openssl dgst -sha256 -binary "$Z" | base64)
cp "$Z" "$OUT/origin-$SHA.zip"; printf '%s\n' "$CODE_SHA" > "$OUT/origin-$SHA.sha256"
echo "zip $(stat -c %s "$OUT/origin-$SHA.zip") bytes, CodeSha256 $CODE_SHA"
