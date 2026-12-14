#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root/jarshelf"
exec node test/compat/run.mjs "$@"
