#!/usr/bin/env bash
# Check the accessible startup UI before the JavaScript bundle takes over.
set -euo pipefail
html="$1"
for marker in '<div id="root">' '<main class="startup-placeholder"' \
    '<h1 id="startup-title">' '<p role="status">' '<a href="">'; do
  if ! grep -Fq "$marker" "$html"; then
    echo "Missing startup element in web entry: $marker" >&2
    exit 1
  fi
done
