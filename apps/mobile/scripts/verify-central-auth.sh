#!/bin/sh
# Compile the production request types with host-only contract tests. No network or device.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
javac --release 17 -d "$work" \
    android/app/src/main/java/work/bonifacio/feelmyrythm/CentralLoginRequest.java \
    scripts/checks/CentralLoginRequestTest.java
java -ea -cp "$work" work.bonifacio.feelmyrythm.CentralLoginRequestTest
if [ "$(uname -s)" = Darwin ]; then
    swiftc ios/App/App/CentralLoginRequest.swift scripts/checks/main.swift -o "$work/central-login-checks"
    "$work/central-login-checks"
    plutil -lint ios/App/App/Info.plist ios/App/App.xcodeproj/project.pbxproj
    swiftc -frontend -parse ios/App/App/*.swift
else
    echo 'Swift and Xcode checks require macOS and are not run here.'
fi
