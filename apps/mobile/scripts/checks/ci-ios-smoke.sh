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
test ! -f "$report"
xcrun simctl launch "$udid" "$bundle_id"
for attempt in {1..60}; do
    if [[ -f $report ]]; then
        result="$(cat "$report")"
        if [[ $result == passed ]]; then
            echo "The $family app completed bridge, playback and stop checks"
            exit 0
        fi
        echo "::error::$family simulator playback $result"
        exit 1
    fi
    sleep 1
done
echo "::error::The $family app did not complete its playback check"
exit 1
