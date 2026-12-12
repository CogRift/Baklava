#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node ./tools/build-web-entry.mjs
exec python3 ./serve.py
