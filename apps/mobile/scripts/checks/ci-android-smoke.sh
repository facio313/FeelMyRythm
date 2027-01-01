#!/bin/bash
set -Eeuo pipefail
[[ $CI == true && $GITHUB_ACTIONS == true && $FMR_RUNNER == github-hosted ]]
if [[ ! -r /dev/kvm || ! -w /dev/kvm ]]; then
    echo '::warning::No accessible KVM. The Android playback check has not run.'
    echo 'Android playback **not verified**. This runner lacks KVM.' >> "$GITHUB_STEP_SUMMARY"
    exit 0
fi
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
export ANDROID_SERIAL=emulator-5580
image='system-images;android-35;google_apis;x86_64'
sdkmanager 'emulator' "$image"
avdmanager create avd --name FmrPlayback --package "$image" --device pixel <<< 'no'
emulator @FmrPlayback -port 5580 -no-snapshot -no-window -no-boot-anim -gpu swiftshader_indirect -no-audio > "$RUNNER_TEMP/fmr-emulator.log" 2>&1 &
emulator_pid=$!
trap 'kill "$emulator_pid" 2>/dev/null || true' EXIT
timeout 180 adb wait-for-device
for attempt in {1..180}; do
    if [[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]; then
        adb shell input keyevent 82
        cd apps/mobile/android
        ./gradlew connectedDebugAndroidTest --stacktrace
        exit 0
    fi
    sleep 1
done
echo '::error::The Android emulator did not boot'
exit 1
