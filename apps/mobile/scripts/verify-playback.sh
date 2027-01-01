#!/bin/sh
# Exercise the same queue and playback-state types as the iOS and Android players.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
c++ -std=c++17 -Wall -Wextra -Werror -Iandroid/app/src/main/cpp \
    scripts/checks/NativeClickMixerTest.cpp -o "$work/mixer-checks"
"$work/mixer-checks"
if [ "$(uname -s)" = Darwin ]; then
    swiftc ios/App/App/NativeClickQueue.swift ios/App/App/NativeClickRenderer.swift \
        scripts/checks/NativeClickRenderTest.swift -o "$work/render-checks"
    "$work/render-checks"
else
    echo 'Swift playback checks require macOS and are not run here.'
fi

if [ "${1:-}" = "--offline-clicks" ]; then
    set -- "$work/mixer-checks"
    if [ -x "$work/render-checks" ]; then set -- "$@" "$work/render-checks"; fi
    node ../../scripts/audio_quality/offline-clicks.mjs "$@"
    exit 0
fi

javac --release 17 -d "$work" \
    android/app/src/main/java/work/bonifacio/feelmyrythm/NativePlayback.java \
    scripts/checks/NativePlaybackTest.java
java -ea -cp "$work" work.bonifacio.feelmyrythm.NativePlaybackTest
if [ "$(uname -s)" = Darwin ]; then
    swiftc ios/App/App/NativePlaybackSession.swift scripts/checks/NativePlaybackSessionTest.swift -o "$work/session-checks"
    "$work/session-checks"
    swiftc ios/App/App/NativeClickQueue.swift scripts/checks/NativeClickQueueTest.swift -o "$work/queue-checks"
    "$work/queue-checks"
    swiftc ios/App/App/FileExportDraft.swift scripts/checks/FileExportDraftTest.swift -o "$work/file-checks"
    "$work/file-checks"
fi
