#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $(uname -s) != Darwin ]]; then
    echo 'Apple builds require macOS and Xcode.' >&2
    exit 1
fi
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
action=$1
case "$action" in
    run|xcode)
        scripts/require-dev.sh
        scripts/portfolio-auth-mode.sh check
        if [[ $action = xcode ]]; then
            mkdir -p apps/apple/build
            printf '%s\n' 'FMR_APPLE_MODE_Debug = local' > apps/apple/build/Development.xcconfig
            open apps/apple/FeelMyRythm.xcodeproj
            exit
        fi
        ;;
    test|mac|ios|simulator) scripts/portfolio-auth-mode.sh check ;;
    *) echo 'Use run, xcode, test, mac, ios or simulator.' >&2; exit 1 ;;
esac

mode=$(scripts/portfolio-auth-mode.sh print)
local_origin=''
if [[ $mode = local ]]; then local_origin=${FMR_APPLE_LOCAL_ORIGIN:-}; fi
apps/apple/Clock/build.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
shared=apps/mobile/ios/App/App
if [[ $action = test ]]; then
    node_modules/.bin/tsc -p apps/apple/Clock
    files=()
    for file in apps/apple/Sources/*.swift; do
        if [[ $file != */FeelMyRythmApp.swift ]]; then files+=("$file"); fi
    done
    cp apps/apple/Resources/ScoreClock.js "$work"
    xcrun swiftc -target "$(uname -m)-apple-macos14.0" -swift-version 5 -parse-as-library -whole-module-optimization -Onone \
        "$shared"/NativeClick{Renderer,Queue}.swift apps/mobile/scripts/checks/NativeClickRenderTest.swift \
        -o "$work/mix"
    "$work/mix"
    xcrun swiftc -target "$(uname -m)-apple-macos14.0" -swift-version 5 -parse-as-library -whole-module-optimization -Onone \
        -D APPLE_CHECKS "$shared"/NativeClick{Renderer,Queue}.swift \
        "${files[@]}" apps/apple/Tests/*.swift -o "$work/checks"
    "$work/checks" "$work"
    exit
fi

# Isolate Xcode file coordination and indexing from cloud-backed source trees.
mkdir -p "$work/apps/apple" "$work/$shared"
cp -R apps/apple/{Sources,Resources,FeelMyRythm.xcodeproj,FeelMyRythm.xcconfig,Info.plist,FeelMyRythm.entitlements} "$work/apps/apple/"
cp "$shared"/NativeClick{Renderer,Queue}.swift "$work/$shared/"
configuration=Release
signing=(CODE_SIGNING_ALLOWED=NO)
case "$action" in
    run|mac)
        destination="platform=macOS,arch=$(uname -m)"
        suffix=''
        signing=(CODE_SIGN_IDENTITY=-)
        if [[ "$action" = run ]]; then configuration=Debug; fi
        ;;
    ios) destination='generic/platform=iOS'; suffix=-iphoneos ;;
    simulator) destination='generic/platform=iOS Simulator'; suffix=-iphonesimulator ;;
esac
(
    cd "$work/apps/apple"
    xcodebuild -quiet -project FeelMyRythm.xcodeproj -scheme FeelMyRythm \
        -configuration "$configuration" -destination "$destination" \
        FMR_APPLE_AUTH_MODE="$mode" FMR_APPLE_LOCAL_ORIGIN="$local_origin" \
        -derivedDataPath "$work/dd" "${signing[@]}" build
)
product="$configuration$suffix"
plist="$work/dd/Build/Products/$product/FeelMyRythm.app/Info.plist"
if [[ -z "$suffix" ]]; then plist="$work/dd/Build/Products/$product/FeelMyRythm.app/Contents/Info.plist"; fi
[[ $(plutil -extract FMRAppleAuthMode raw "$plist") = "$mode" ]] || {
    echo 'App authentication does not match the branch.' >&2
    exit 1
}
archive="$PWD/apps/apple/build/$product"
out="$archive"
if [[ -z "$suffix" ]]; then
    # A File Provider may attach FinderInfo to .app directories on Desktop after
    # signing. Keep the executable in DerivedData and an attribute-free archive here.
    out="$HOME/Library/Developer/Xcode/DerivedData/FeelMyRythm-Local/Build/Products/$product"
fi
mkdir -p "$out" "$archive"
staged=$(mktemp -d "$out/.package-XXXXXX")
ditto --noextattr --noqtn "$work/dd/Build/Products/$product/FeelMyRythm.app" "$staged/FeelMyRythm.app"
if [[ -z "$suffix" ]]; then
    codesign --verify --deep --strict "$staged/FeelMyRythm.app"
    ditto -c -k --keepParent --norsrc --noextattr --noqtn "$staged/FeelMyRythm.app" "$work/FeelMyRythm-macOS.zip"
    ditto -x -k "$work/FeelMyRythm-macOS.zip" "$work/unpacked"
    codesign --verify --deep --strict "$work/unpacked/FeelMyRythm.app"
    mv "$work/FeelMyRythm-macOS.zip" "$archive/"
fi
if [[ -e "$out/FeelMyRythm.app" ]]; then mv "$out/FeelMyRythm.app" "$staged/previous.app"; fi
mv "$staged/FeelMyRythm.app" "$out/"
if [[ -d "$staged/previous.app" ]]; then rm -rf "$staged/previous.app"; fi
rmdir "$staged"
echo "$out/FeelMyRythm.app"
if [[ "$action" = run ]]; then open "$out/FeelMyRythm.app"; fi
