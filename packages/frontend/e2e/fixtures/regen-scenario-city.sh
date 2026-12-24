#!/usr/bin/env bash
# Rebuild scenario-city.ptb from scenario-city.mjs with the Rust producer.
#
#   cargo build --release -p pt-producer --bin pt-ptb-v2-stage
#   packages/frontend/e2e/fixtures/regen-scenario-city.sh
#
# The stager shifts the anchor back two days, so the window starts on the
# feed's first day, 2026-12-01, and covers both 2027 clock changes.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
FIX="$ROOT/packages/frontend/e2e/fixtures"
STAGE="${PT_PTB_V2_STAGE:-$ROOT/target/release/pt-ptb-v2-stage}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
node "$FIX/scenario-city.mjs" "$WORK/gtfs"
(cd "$WORK/gtfs" && zip -X -q ../feed.zip ./*.txt)
"$STAGE" --gtfs "$WORK/feed.zip" --timezone Europe/Vilnius \
  --anchor-date 20261203 --out-dir "$WORK/out" >/dev/null
cp "$WORK/out/bundle.ptb" "$FIX/scenario-city.ptb"
