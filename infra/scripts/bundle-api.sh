#!/usr/bin/env bash
# Builds the agent service's Lambda bundle (Linux arm64, Python 3.13) into infra/build/api.
# Uses prebuilt wheels only, so it needs no Docker and runs the same in a codespace and CI.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="$root/infra/build/api"
rm -rf "$out" && mkdir -p "$out"
cd "$root"
uv export --package agent-service --no-dev --no-hashes --frozen --no-emit-workspace \
  --quiet -o "$out/requirements.txt"
uv pip install --quiet --target "$out" -r "$out/requirements.txt" \
  --python-platform aarch64-manylinux_2_28 --python-version 3.13 --only-binary :all:
cp -r services/agent/src/agent_service "$out/"
rm -f "$out/requirements.txt"
find "$out" -name __pycache__ -type d -prune -exec rm -rf {} +
echo "API bundle: $(du -sh "$out" | cut -f1) in infra/build/api"
