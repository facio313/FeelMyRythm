#!/bin/bash
set -euo pipefail
[[ $CI == true && $GITHUB_ACTIONS == true && $FMR_RUNNER == github-hosted ]]
app=apps/apple/build/Release-iphonesimulator/FeelMyRythm.app
bundle=dev.cks.feelmyrythm.apple
test "$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")" = "$bundle"
test "$(plutil -extract FMRAppleAuthMode raw "$app/Info.plist")" = "$PORTFOLIO_AUTH_MODE"
families="$(plutil -extract UIDeviceFamily json -o - "$app/Info.plist")"
for family in iPhone iPad; do
    (
        template="$(xcrun simctl list devices available -j |
            node apps/mobile/scripts/checks/ios-simulator.mjs "$family" "$families")"
        read -r runtime model <<< "$template"
        echo "Checking SwiftUI startup on $family ($runtime, $model)"
        device="$(xcrun simctl create "FMR SwiftUI CI $family" "$model" "$runtime")"
        [[ $device =~ ^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$ ]]
        trap 'xcrun simctl delete "$device"' EXIT
        xcrun simctl boot "$device"
        xcrun simctl bootstatus "$device" -b
        xcrun simctl install "$device" "$app"
        launch="$(xcrun simctl launch "$device" "$bundle")"
        pid="$(awk 'END {print $NF}' <<< "$launch")"
        [[ $pid =~ ^[1-9][0-9]*$ ]]
        sleep 5
        kill -0 "$pid"
        xcrun simctl terminate "$device" "$bundle"
        echo "SwiftUI startup confirmed on $family"
    )
done
