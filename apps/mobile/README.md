# FeelMyRythm native shell

`ios/`와 `android/`는 모바일 전용 상대경로 빌드인 `web/`을 감싸는 Capacitor 8 네이티브 프로젝트다. `sync`는 Vite `mobile` 모드로 웹을 다시 빌드하고 자산 참조를 검증한 뒤 두 플랫폼에 동기화한다.

Android native compile에는 JDK 21, Android platform 36, NDK `27.3.13750724`, CMake `3.22.1`이 필요하다. GitHub `Validate`도 Temurin JDK 21과 이 Android 도구 버전을 명시적으로 설치한다. iOS compile은 `macos-15` runner의 Xcode를 기준으로 한다.

```sh
pnpm sync
```

## Deep links

두 플랫폼 모두 다음 방 초대 주소를 앱의 `/session/:roomId` 경로로 전달한다. 인증·비밀번호 재설정 메일의 HTTPS `/feelmyrythm/login#…` 링크와 Google-only 탈퇴 확인 메일의 정확한 `/feelmyrythm/settings#accountDeleteToken=…` 링크도 앱이 설치되어 있으면 각각 `/login#…`, `/settings#…`으로 전달하고, 설치되어 있지 않으면 웹에서 그대로 완료한다. credential route는 query와 알 수 없는/복수 fragment key를 거부한다.

- Custom URL: `feelmyrythm://session/<room-uuid>`
- Universal/App Link: `https://bonifacio.work/feelmyrythm/session/<room-uuid>`
- Auth completion: `https://bonifacio.work/feelmyrythm/login#<purpose-token>`
- Account deletion proof: `https://bonifacio.work/feelmyrythm/settings#accountDeleteToken=<token>`
- Custom deletion proof: `feelmyrythm://settings#accountDeleteToken=<token>`

세션 화면에서 복사하는 링크는 WebView의 로컬 origin 대신 `__FMR_MOBILE_SERVER_ORIGIN__`과 공개 `/feelmyrythm/session/` 경로로 만든다. 브라우저에서는 현재 origin을 보존한다. 클립보드를 사용할 수 없으면 선택 가능한 공개 URL을 표시한다.

iOS Universal Links가 검증되려면 `https://bonifacio.work/.well-known/apple-app-site-association`에 실제 Apple Team ID와 bundle ID `work.bonifacio.feelmyrythm`을 사용한 연결 정보가 있어야 한다. 경로 범위는 `/feelmyrythm/session/*`, 정확한 `/feelmyrythm/login`, 정확한 `/feelmyrythm/settings`로 제한한다. `/settings/*` 같은 확장 범위는 허용하지 않는다.

Android App Links가 검증되려면 `https://bonifacio.work/.well-known/assetlinks.json`에 package name `work.bonifacio.feelmyrythm`과 실제 release signing certificate SHA-256 fingerprint를 게시해야 한다. `assetlinks.json`은 그 앱 identity만 위임하고, manifest는 방 초대와 정확한 `/feelmyrythm/login`·`/feelmyrythm/settings`만 허용한다. 로컬 keystore와 인증서 fingerprint는 저장소에 커밋하지 않는다.

시뮬레이터 또는 연결된 테스트 기기에서는 다음과 같이 custom URL을 확인할 수 있다.

```sh
xcrun simctl openurl booted 'feelmyrythm://session/test-room'
adb shell am start -W -a android.intent.action.VIEW -d 'feelmyrythm://session/test-room' work.bonifacio.feelmyrythm
adb shell am start -W -a android.intent.action.VIEW -d 'https://bonifacio.work/feelmyrythm/settings#accountDeleteToken=test-token' work.bonifacio.feelmyrythm
```

## Audio and wake behavior

- iOS `NativeAudioEngine`은 사용자의 재생·세션 준비·합류 제스처에서 `AVAudioSession.Category.playback`과 `AVAudioEngine`을 활성화해 무음 스위치와 독립적으로 재생하고, `UIBackgroundModes/audio`에서 native queue를 계속 소비한다.
- 세션의 `prepareAudio()`는 엔진만 준비하고 클릭 예약·시각화·Keep Awake는 시작하지 않는다. 준비 완료 뒤 READY/START를 보내며 진행 중인 방의 미준비 사용자는 `소리 켜고 합류`를 눌러 다음 마디 경계에 합류한다.
- iOS와 Android 모두 튜너용 마이크 권한을 선언한다. 권한은 WebView가 실제로 마이크를 요청할 때 사용자에게 표시된다.
- Android `NativeAudioEngine`은 Gradle Prefab이 CMake에 제공하는 Oboe 1.10.0 low-latency float stream으로 전체 타임라인을 재생한다. `mediaPlayback` foreground service는 audio focus, MediaStyle 정지 action, 자연 종료를 관리하며 하드웨어 볼륨 키는 music stream을 제어한다. Android가 오디오 재생 권한을 완전히 회수하면 서비스가 이 기기의 출력을 멈춘다. 합주 중에는 **소리 켜고 합류**로 다음 마디 첫 박에 복귀한다. 알림에서 직접 정지하거나 곡이 끝났을 때는 정지 처리를 따른다. [Android 오디오 포커스 동작](https://developer.android.com/media/optimize/audio-focus)
- `@capacitor-community/keep-awake`는 재생 중 화면 꺼짐을 막고 정지 시 다시 허용한다. Android 구현은 `FLAG_KEEP_SCREEN_ON`을 사용하므로 별도 `WAKE_LOCK` 권한이 필요하지 않다.
- 단독 악보에서 음높이가 있는 파트나 지원하는 General MIDI 드럼·심벌 파트를 반주로 선택하면 전경의 Web Audio 엔진 하나에 반주와 클릭을 함께 예약한다. 이후 클릭만 재생할 때는 기존 네이티브 큐를 다시 사용한다. 엔진을 교체할 때는 이전 출력 세션의 종료를 기다리고, 새 엔진을 한 번 준비한 뒤 그 시계에 첫 박을 예약한다. 이때 정지하거나 악보를 닫으면 새 재생을 취소한다. 단독 악보의 예비박 길이는 저장된 템포맵을 따른다. 유음정 반주는 기기 튜너의 A4로 시작하며, 개인·그룹 연습 버전을 열면 그 버전에 저장한 A4를 쓴다. 반주를 선택한 상태의 앱 잠금·화면 꺼짐 재생은 실제 기기 검증 대상이다.

- 브라우저는 Web Audio 120ms lookahead를 유지한다. Capacitor에서는 공용 TS 스케줄러가 결정론적 전체 클릭 목록을 native batch로 넘기므로 WebView Worker가 suspend되어도 재생이 지속된다. 템포맵 교체와 stop은 `cancelScheduledFrom`으로 native queue를 원자적으로 자른다.

## Authentication storage

- 브라우저 빌드는 기존 `localStorage` 키를 유지한다.
- 네이티브 빌드는 인증 세션을 iOS Keychain의 `AfterFirstUnlockThisDeviceOnly` 항목과 Android Keystore AES-GCM 키로 암호화한 앱 전용 저장소에 보관한다.
- Android 앱은 `allowBackup=false`와 Android 12+ `dataExtractionRules` 양쪽에서 cloud/D2D 전송을 차단하며, 네이티브 시작 시 이전 버전의 WebView `localStorage` 인증 키를 제거한다.
- Capacitor WebView에서는 Google Identity Services 웹 버튼을 노출하지 않는다. local-auth tool/feature build에서만 이메일 소유권 인증을 사용한다. `main`/`dev` production SSO server는 local login을 닫고 있으며 WebView가 browser의 중앙 cookie를 공유하지도 않으므로, system-browser login → 일회용 app credential → native callback 교환 bridge를 구현하기 전에는 signed mobile release를 승인하지 않는다.

## Release signing

서명 파일과 비밀번호는 저장소에 두지 않는다. Android App Bundle은 다음 다섯 값을 모두 환경으로 주입해야 한다. 공개 SHA-256 fingerprint가 실제 keystore alias와 다르면 `bundleRelease` 전에 실패한다.

```sh
FMR_ANDROID_KEYSTORE_PATH=/absolute/path/to/release.keystore \
FMR_ANDROID_KEYSTORE_PASSWORD='…' \
FMR_ANDROID_KEY_ALIAS='…' \
FMR_ANDROID_KEY_PASSWORD='…' \
FMR_ANDROID_CERT_SHA256='AA:BB:…' \
pnpm bundle:android
```

iOS archive는 Team ID를 환경으로 주입한다. 자동 provisioning 갱신이 필요한 CI에서만 `FMR_IOS_ALLOW_PROVISIONING_UPDATES=1`을 추가한다.

```sh
FMR_IOS_DEVELOPMENT_TEAM='XXXXXXXXXX' pnpm archive:ios
```

실제 값, `.p12`, provisioning profile, keystore, `google-services.json`은 플랫폼 `.gitignore`로 차단한다.

같은 Team ID와 Android fingerprint로 운영 프록시에 게시할 두 파일을 생성한다. 출력물은 반드시 도메인 root의 `/.well-known/`에 redirect 없이 `application/json`으로 제공한다.

```sh
FMR_IOS_DEVELOPMENT_TEAM='XXXXXXXXXX' \
FMR_ANDROID_CERT_SHA256='AA:BB:…' \
pnpm generate:association-files -- --output-dir /safe/staging/well-known
```

## Release checks

스토어 제출 전에는 실제 signing 설정을 로컬 또는 CI secret으로 주입하고 다음을 확인한다.

1. production 중앙 SSO를 system browser에서 완료하고 일회용 credential callback으로 app session을 만든 뒤 account switch·logout까지 실제 설치 앱에서 검증한다. 이 bridge가 없으면 아래 항목과 무관하게 release하지 않는다.
2. iOS/Android에서 custom link와 verified HTTPS link가 같은 방을 열고, `/login` 인증 링크와 `/settings` 탈퇴 proof 링크가 정확한 화면을 연 뒤 fragment를 즉시 제거한다.
3. iOS 무음 스위치가 켜져 있어도 클릭이 재생된다.
4. 재생 중 Keep-Awake가 화면 잠금을 막고 정지 후 원상 복구된다.
5. 잠금·백그라운드·전화 인터럽트 후 타임라인 동기 오차를 실기기에서 재측정한다.
6. 마이크 거부·허용 상태 모두에서 튜너가 안전하게 동작한다.
7. `https://bonifacio.work/feelmyrythm/privacy`를 App Store·Play Console 개인정보 처리방침 URL로 등록하고 실제 운영자 연락처가 수신되는지 확인한다.
8. `https://bonifacio.work/feelmyrythm/delete-account`를 Play Console 외부 계정 삭제 URL로 등록하고 앱 안의 설정 경로와 웹 경로 모두에서 삭제를 완료한다.
9. iOS에서 제3자 로그인을 다시 제공하려면 App Review Guideline 4.8을 충족하는 동등 로그인(일반적으로 Sign in with Apple)을 먼저 추가한다.
