#!/bin/sh
set -eu
cd "$(dirname "$0")/../../web"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
node_modules/.bin/vite build --config ../apple/Clock/vite.config.ts --outDir "$tmp"
target=../apple/Resources/ScoreClock.js
{
  printf '%s\n' '// Generated from packages/core by apps/apple/Clock/build.sh.'
  cat "$tmp/ScoreClock.js"
} > "$tmp/clock"
if [ "$#" -eq 1 ] && [ "$1" = --write ]; then
  cp "$tmp/clock" "$target"
elif ! cmp -s "$tmp/clock" "$target"; then
  echo 'Regenerate the timeline with apps/apple/Clock/build.sh --write.' >&2
  exit 1
fi
