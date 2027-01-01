#!/bin/bash
set -Eeuo pipefail
[[ $CI == true && $GITHUB_ACTIONS == true && $FMR_RUNNER == github-hosted ]]
family="${FMR_IOS_SIMULATOR-iPhone}"
case "$family" in
    iPhone|iPad) ;;
    *) echo '::error::Expected iPhone or iPad'; exit 1 ;;
esac
app="$RUNNER_TEMP/fmr-ios/Build/Products/Debug-iphonesimulator/App.app"
bundle_id="$(node -p "require('./apps/mobile/web/fmr-mobile.json').id")"
test "$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")" = "$bundle_id"
cmp apps/mobile/scripts/smoke/playback.mjs "$app/public/playback.mjs"
# The app reads Keychain even on first launch. Simulator entitlements are embedded
# in the executable by Xcode's local signing step, separate from device signing.
codesign --verify --deep --strict "$app"
if ! xcrun otool -arch "$(uname -m)" -l "$app/App" | grep 'sectname __entitlements' >/dev/null; then
    echo '::error::Simulator executable is missing the application entitlements needed for Keychain'
    exit 1
fi
supported="$(plutil -extract UIDeviceFamily json -o - "$app/Info.plist")"
template="$(xcrun simctl list devices available -j |
    node apps/mobile/scripts/checks/ios-simulator.mjs "$family" "$supported")"
read -r runtime model <<< "$template"
echo "Checking the iOS app on $family ($runtime, $model)"
udid="$(xcrun simctl create "FMR playback CI $family" "$model" "$runtime")"
[[ $udid =~ ^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$ ]]
trap 'xcrun simctl delete "$udid"' EXIT
xcrun simctl boot "$udid"
xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" "$app"
data="$(xcrun simctl get_app_container "$udid" "$bundle_id" data)"
report="$data/Library/Caches/fmr-playback-result"
stage="$data/Library/Caches/fmr-playback-stage"
test ! -f "$report" && test ! -f "$stage" || exit 1
launch="$(xcrun simctl launch "$udid" "$bundle_id")"
pid="${launch##*: }"
[[ $pid =~ ^[0-9]+$ ]]
last=not-started
for attempt in {1..60}; do
    if [[ -f $stage ]]; then
        current="$(cat "$stage")"
        case "$current" in
            launched|scene|bridge|appeared|empty-response|javascript-error|booting|\
            booting:placeholder|booting:startup|booting:session|booting:map|booting:bridge|\
            running:identity|running:origin|running:central-auth|running:startup|running:listener|\
            running:start|running:schedule|running:natural-end|running:restart|running:stop)
                last="$current" ;;
            *) last=unknown ;;
        esac
    fi
    if [[ -f $report ]]; then
        result="$(cat "$report")"
        if [[ $result == passed ]]; then
            echo "The $family app completed bridge, playback and stop checks"
            exit 0
        fi
        case "$result" in
            failed:fixture|failed:webview|failed:keychain-entitlement|failed:keychain-read|\
            failed:session-screen|failed:startup-screen|failed:plugin|failed:identity|failed:origin|\
            failed:central-auth|failed:startup|failed:listener|failed:start|failed:schedule|\
            failed:natural-end|failed:restart|failed:stop) ;;
            *) result=invalid-report ;;
        esac
        echo "::error::$family simulator playback $result (last stage $last)"
        exit 1
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
        echo "::error::$family simulator app exited during playback check (last stage $last)"
        exit 1
    fi
    sleep 1
done
echo "::error::The $family app did not complete its playback check (last stage $last)"
exit 1
