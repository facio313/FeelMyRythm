# FeelMyRythm native shell

iPhone·iPad·Mac에서 SwiftUI로 실행하는 독립 앱은 [apps/apple](../apple/README.md)에 있습니다. 두 앱이 iOS의 `NativeClickQueue.swift`와 `NativeClickRenderer.swift`를 공유합니다. 이 파일을 바꿀 때는 루트의 `corepack pnpm test:apple`도 실행합니다.

독립 SwiftUI 앱은 중앙 로그인 창과 서버 연결을 앱 안에서 따로 유지한다. 이 문서의 Capacitor용 시스템 브라우저와 일회용 코드 교환 절차에는 변화가 없다. CI는 Capacitor 재생 검사를 마친 뒤 SwiftUI 앱을 별도의 iPhone과 iPad 시뮬레이터에 설치해 실행을 확인한다.

`ios/`와 `android/`는 모바일 전용 상대경로 빌드인 `web/`을 감싸는 Capacitor 8 네이티브 프로젝트다. `sync`는 Vite `mobile` 모드로 웹을 다시 빌드하고 자산 참조를 검증한 뒤 두 플랫폼에 동기화한다.

Android native compile에는 JDK 21, Android platform 36, NDK `27.3.13750724`, CMake `3.22.1`이 필요하다. GitHub `Validate`도 Temurin JDK 21과 이 Android 도구 버전을 명시적으로 설치한다. iOS compile은 `macos-15` runner의 Xcode를 기준으로 한다.

```sh
export PORTFOLIO_BRANCH=dev PORTFOLIO_AUTH_MODE=local
export FMR_MOBILE_DEV_ORIGIN=https://rehearsal.example.test:9443
corepack pnpm --filter @feelmyrythm/mobile run sync
```

예시 주소는 기기에서 접근 가능하고 인증서를 신뢰하는 격리 개발 서버의 HTTPS 원점으로 바꾼다. 경로·인증 정보·쿼리·끝의 슬래시를 붙이지 않는다. 서버가 해당 주소의 `/feelmyrythm/api`와 `/feelmyrythm/ws`를 제공해야 한다. 메일 링크와 파일 전송 주소에 쓰는 서버의 `FMR_WEB_APP_BASE_URL`, `FMR_PUBLIC_API_BASE_URL`은 같은 원점에 `/feelmyrythm`을 더한 값이다. 개발 서버는 `capacitor://dev.app.feelmyrythm.local`, `https://dev.app.feelmyrythm.local`에서 오는 요청을 허용한다. `FMR_CORS_ORIGINS`를 직접 지정할 때에도 이 값을 포함한다. CI 빌드 검사에서만 `https://localhost:5173`을 쓸 수 있다.

서버의 `tests/test_mobile_cors_flow.py`는 두 개발 앱 원점으로 사전 요청, 로그인, 그룹 조회, 서명된 로컬 파일 전송을 점검한다. 앱 원점 허용은 계정이나 서명 검증을 대체하지 않는다. 이 시험은 임시 서버에만 요청하므로 서명 앱과 실제 프록시·저장소의 응답은 출시 전에 별도로 확인한다.

동기화 명령은 인증 모드를 확인하고 공용 라이브러리를 먼저 빌드한다. `fmr-mobile.json`과 `fmr-mobile.xcconfig`에는 앱 대상 정보가 기록된다. `fmr-assets.json`을 기준으로 초기 코드, 지연 로드 코드와 PDF 작업 파일을 검사하고 네이티브 사본의 파일 내용을 대조한다. 플랫폼 기본 시작 화면을 사용한다.

지원 하한은 iOS·iPadOS 15와 Android 7.0(API 24)의 시스템 WebView 100이다. 앱은 첫 화면보다 먼저 박 표시와 마디 탐색에 쓰이는 배열 메서드 등 빠진 기능을 보완한다. 난수 생성, 화면 갱신, 크기 감지 등 핵심 기능을 제공할 수 없으면 네트워크 연결 없이 읽을 수 있는 업데이트 안내를 표시한다. 운영체제와 WebView 하한의 실제 기기에서 예비박, 마디 강조, 재생·정지까지 확인해야 한다.

| 대상             | 표시 이름       | 앱 식별자                        | 초대 스킴         |
| ---------------- | --------------- | -------------------------------- | ----------------- |
| dev · 로컬 인증  | FeelMyRythm Dev | `work.bonifacio.feelmyrythm.dev` | `feelmyrythm-dev` |
| main · 중앙 인증 | FeelMyRythm     | `work.bonifacio.feelmyrythm`     | `feelmyrythm`     |

## Deep links

두 플랫폼 모두 다음 방 초대 주소의 방 ID 한 개를 앱의 `/session/:roomId` 경로로 전달한다. 앱 시작 시 네이티브 링크 수신기를 먼저 등록한다. 인증 화면이 열려 있는 동안에는 마지막으로 받은 유효한 목적지 한 개를 메모리에 보관한다. 앱 본문이 준비되면 한 번만 이동한다. 같은 앱에서 인증 화면을 다시 열어도 처음 받은 주소를 다시 읽지 않는다. 로컬 인증용 메일의 HTTPS `/feelmyrythm/login#…` 링크와 탈퇴 확인 메일의 정확한 `/feelmyrythm/settings#accountDeleteToken=…` 링크는 각각 `/login#…`, `/settings#…`으로 전달한다. 인증 경로는 쿼리와 알 수 없는 키 또는 복수의 키가 들어 있는 조각을 거부한다.

시작 주소 조회가 끝나지 않아도 새 링크를 받는다. 늦게 도착한 시작 주소로 최신 초대를 바꾸지 않는다. 같은 방의 HTTPS 링크와 앱 전용 링크가 겹쳐 도착하면 한 번만 연다. 이미 열린 초대는 방문 기록에 다시 넣지 않는다. 경로가 `..` 등으로 바뀌는 주소, 가입·탈퇴·인증 정보가 섞인 방 초대는 거부한다.

- Custom URL: `feelmyrythm://session/<room-uuid>`
- Universal/App Link: `https://bonifacio.work/feelmyrythm/session/<room-uuid>`
- Auth completion: `https://bonifacio.work/feelmyrythm/login#<purpose-token>`
- Account deletion proof: `https://bonifacio.work/feelmyrythm/settings#accountDeleteToken=<token>`
- Custom deletion proof: `feelmyrythm://settings#accountDeleteToken=<token>`

위 주소는 출시 앱에서 등록한 경로다. 등록 정보가 있어도 중앙 로그인 빌드에서 앱 자체 가입·탈퇴 API는 열리지 않는다. 개발 앱의 링크는 지정한 개발 원점이나 `feelmyrythm-dev` 스킴을 사용한다. 두 앱은 서로의 링크를 처리하지 않는다. 값이 없는 일반 설정 링크는 설정을 연다. 잘못된 링크는 현재 화면에 주소나 인증 값을 노출하지 않고 다시 열도록 안내한다. 세션 초대·API·실시간 연결은 동일한 빌드 원점을 사용한다. 브라우저는 현재 원점을 보존한다.

로컬 인증에서 Google 계정의 탈퇴 확인 링크는 그 계정이 앱에 로그인돼 있을 때만 이어서 처리한다. 로그인하지 않았거나 다른 계정이면 확인값을 폐기하고, 메일을 요청한 Google 계정으로 브라우저에서 원본 링크를 다시 열도록 안내한다. 계정 전환용 주소로 확인값을 옮기지 않는다. 만료되거나 거절된 확인값은 다시 쓰지 않는다. 같은 계정으로 로그인한 상태에서 새 확인 메일을 요청하고 가장 최근의 메일 링크를 연다.

계정을 직접 삭제하던 중 연결이 끊기면 앱을 다시 열어 처리 결과를 확인한다. 다른 기기에서 삭제 범위를 다시 조회해 이전 확인 번호가 바뀌면 `/users/me`에서 같은 계정의 유지 여부를 확인한다. 갱신한 로그인 정보는 기기 보안 저장소에 보관하며, 조회가 일시적으로 실패하면 사본을 지우거나 삭제를 재전송하지 않는다.

앱 링크로 이동이 확정되면 더보기 메뉴를 닫는다. 저장 전 확인에서 이동을 취소하면 현재 메뉴를 유지한다. Android 시스템 뒤로 가기는 가장 위의 대화창, 탭 템포 입력판, 집중 화면 순으로 한 번에 하나씩 닫는다. 열린 도구가 없으면 이전 화면으로 이동하고, 방문 기록이 없으면 앱을 백그라운드로 보낸다.

iOS Universal Links가 검증되려면 `https://bonifacio.work/.well-known/apple-app-site-association`에 실제 Apple Team ID와 bundle ID `work.bonifacio.feelmyrythm`을 사용한 연결 정보가 있어야 한다. 경로 범위는 `/feelmyrythm/session/*`, 정확한 `/feelmyrythm/login`, 정확한 `/feelmyrythm/settings`로 제한한다. `/settings/*` 같은 확장 범위는 허용하지 않는다.

Android App Links가 검증되려면 `https://bonifacio.work/.well-known/assetlinks.json`에 package name `work.bonifacio.feelmyrythm`과 실제 release signing certificate SHA-256 fingerprint를 게시해야 한다. `assetlinks.json`은 그 앱 identity만 위임하고, manifest는 방 초대와 정확한 `/feelmyrythm/login`·`/feelmyrythm/settings`만 허용한다. 로컬 keystore와 인증서 fingerprint는 저장소에 커밋하지 않는다.

개발 앱이 설치된 시뮬레이터나 테스트 기기에서 다음과 같이 앱 열기와 잘못된 탈퇴 링크의 안내를 확인한다. 실제 인증 정보는 명령이나 로그에 넣지 않는다.

```sh
xcrun simctl openurl booted 'feelmyrythm-dev://session/test-room'
adb shell am start -W -a android.intent.action.VIEW -d 'feelmyrythm-dev://session/test-room' work.bonifacio.feelmyrythm.dev
adb shell am start -W -a android.intent.action.VIEW -d 'feelmyrythm-dev://settings#accountDeleteToken=invalid-example' work.bonifacio.feelmyrythm.dev
```

## Audio and wake behavior

- iOS·iPadOS는 실제 재생 때 `AVAudioSession.Category.playback`과 `AVAudioEngine`을 활성화해 무음 스위치와 독립적으로 재생하고, `UIBackgroundModes/audio`에서 예약을 이어 간다. 짧은 간격의 클릭은 여러 재생 노드에 나누고, 템포를 바꿀 때 아직 울리지 않은 예약만 교체한다.
- 설치 앱이 네이티브 클릭을 쓸 때 합주 준비만으로는 오디오 세션·알림·화면 유지를 시작하지 않는다. 실제 재생 요청에서 출력과 지연을 확인한다. 다음 마디에 다시 합류하려면 **소리 켜고 합류**를 누른다.
- iOS와 Android 모두 튜너용 마이크 권한을 선언한다. 권한은 WebView가 실제로 마이크를 요청할 때 사용자에게 표시된다.
- Android는 Oboe 1.10.0과 `mediaPlayback` 포그라운드 서비스로 재생한다. 오디오 포커스를 받은 뒤 시작하며, API 24·25에서는 알림 채널 없이 알림을 표시한다. 일시 음소거는 현재 재생에서만 유효하다. 포커스를 잃거나 출력이 닫히면 알림과 재생을 함께 정리한다. [Android 오디오 포커스 동작](https://developer.android.com/media/optimize/audio-focus)
- Android의 재생 시작·준비 완료·첫 출력 프레임·종료 판정은 모두 C++의 `CLOCK_MONOTONIC`을 기준으로 한다. 이전 재생의 포커스 대기 시간이 지나도 새 재생은 중단하지 않는다. 앱은 화면 잠금이나 화면 요소의 이벤트 구독 해제를 정지 명령으로 처리하지 않는다. 웹뷰에서 문서 전체를 다시 읽을 때는 이전 문서가 대기열에 넣은 시작 요청까지 정리한다.
- 두 플랫폼 모두 기기별 재생 번호로 늦은 정지 요청을 구별한다. 잠금 화면·이어폰의 정지 명령은 이 기기만 멈춘다. iOS에서는 출력 경로가 바뀌거나 통화 뒤 자동 복구가 허용되지 않으면 수동 재개가 필요하다. 앱 화면이 새로 만들어질 때 이전 출력은 종료한다. iOS에서 새 화면이 같은 번호를 재사용해도 이전 화면의 정지 명령이나 통화 종료 알림이 새 연주를 바꿀 수 없다.
- 예약이나 취소에 실패하면 해당 연주의 재생 상태와 화면 유지를 해제하고 다시 재생할 수 있다. 기기 정지 요청이 거절되면 정지 여부를 확인할 수 없다고 안내한다. 이전 연주의 실패는 새 연주나 다른 화면에 다시 알리지 않는다.
- `@capacitor-community/keep-awake`는 재생 중 화면 꺼짐을 막고 정지 시 다시 허용한다. Android 구현은 `FLAG_KEEP_SCREEN_ON`을 사용하므로 별도 `WAKE_LOCK` 권한이 필요하지 않다.
- 화면 유지 요청에 실패하면 앱이 다시 보일 때 현재 상태에 맞춰 재시도한다. 네이티브 출력을 쓸 수 없어 Web Audio로 재생하면 앱을 화면에 유지하라는 안내를 표시한다.
- 설정의 **주요 박에 맞춰 진동**은 기본으로 켜져 있다. 무음·분할 박, 화면이 숨겨진 동안 지난 박, 이미 늦은 박에는 진동하지 않는다. 진동 요청이 실패하면 현재 재생 동안 진동을 끄고 소리는 계속 재생한다.
- 단독 악보에서 음높이가 있는 파트나 지원하는 General MIDI 드럼·심벌 파트를 반주로 선택하면 전경의 Web Audio 엔진 하나에 반주와 클릭을 함께 예약한다. 이후 클릭만 재생할 때는 기존 네이티브 큐를 다시 사용한다. 엔진을 교체할 때는 이전 출력 세션의 종료를 기다리고, 새 엔진을 한 번 준비한 뒤 그 시계에 첫 박을 예약한다. 이때 정지하거나 악보를 닫으면 새 재생을 취소한다. 단독 악보의 예비박 길이는 저장된 템포맵을 따른다. 유음정 반주는 기기 튜너의 A4로 시작하며, 개인·그룹 연습 버전을 열면 그 버전에 저장한 A4를 쓴다. 반주를 선택한 상태의 앱 잠금·화면 꺼짐 재생은 실제 기기 검증 대상이다.

- Capacitor에서는 공용 스케줄러가 클릭 목록과 마지막 쉼표까지 포함한 종료 시각을 함께 보낸다. 전체가 무음인 구간도 같은 종료 기준을 쓴다. 템포를 바꾸면 취소 경계와 새 목록·종료 시각을 한 번에 적용한다. `corepack pnpm --filter @feelmyrythm/mobile verify:playback`은 Java의 재생 상태와 Android용 C++ 믹서를 검사한다. macOS에서는 Swift 예약 큐와 iOS용 AVAudioEngine의 오프라인 출력도 검사한다. C++17 컴파일러와 JDK가 필요하며 macOS의 Swift 검사는 Xcode 도구를 사용한다. [400 BPM 네 분할 시험](../../scripts/audio_quality/README.md#모바일-클릭의-네-분할-검사)은 소리를 밖으로 내지 않고 양쪽 채널의 클릭 간격과 겹친 잔향을 검사한다. 실제 소리 간격, 통화·이어폰 변경과 잠금 화면 제어는 실기기 검증 대상이다.

## 파일 저장

표시한 PDF, 추가 악장 ZIP, 인식 원본 MusicXML, 템포맵 JSON은 iOS·iPadOS의 파일 선택 창 또는 Android의 문서 만들기 화면에서 저장할 위치를 고른다. 앱은 192 KiB씩 기기 전용 임시 폴더로 전송하고 크기를 확인한 뒤 선택 창을 연다. 저장과 취소는 따로 표시한다. 취소·오류·완료 시 임시 사본을 정리하고, 중간에 앱이 종료된 경우 다음 실행 때 남은 임시 사본을 정리한다. 저장된 파일에는 선택한 개인 표시가 포함될 수 있다.

## Authentication storage

- 브라우저 빌드는 기존 `localStorage` 키를 유지한다.
- 네이티브 빌드는 인증 세션을 iOS Keychain의 `AfterFirstUnlockThisDeviceOnly` 항목과 Android Keystore AES-GCM 키로 암호화한 앱 전용 저장소에 보관한다. 잠금 등 일시적인 읽기 오류가 나면 저장값을 지우지 않고 오류를 앱에 알린다.
- Android 앱은 `allowBackup=false`와 Android 12+ `dataExtractionRules` 양쪽에서 cloud/D2D 전송을 차단하며, 네이티브 시작 시 이전 버전의 WebView `localStorage` 인증 키를 제거한다.
- 개발용 `dev`는 로컬 인증, 출시용 `main`은 중앙 인증을 사용한다. 웹뷰에 Google Identity Services 웹 버튼을 표시하지 않는다. 중앙 로그인과 로그아웃은 시스템 브라우저에서 수행한다.

## 설치 앱의 중앙 로그인

1. 로그인 버튼을 누르면 `CentralAuth`가 운영체제 난수로 32바이트씩 두 값을 만든다. 하나는 요청을 구별하는 `state`, 다른 하나는 일회용 코드의 교환을 보호하는 PKCE 검증값이다. 두 값 모두 메모리에만 두고 5분 뒤 폐기한다.
2. iOS·iPadOS는 `ASWebAuthenticationSession`, Android는 외부 브라우저로 `https://bonifacio.work/sso/mobile/authorize`를 연다. `client_id=feelmyrythm`, `state`, 검증값을 SHA-256으로 처리한 `code_challenge`, `code_challenge_method=S256`만 보낸다. 복귀 경로를 요청자가 바꿀 수 없다. iOS에서는 메인 스레드에서 세션을 생성하고 시작하는 동안 플러그인을 유지한다. 응답과 만료 콜백은 약한 참조를 사용한다. 앱 소스의 기기용·시뮬레이터용 컴파일과 서명한 기기의 로그인·취소·복귀 시험은 별도로 확인한다.
3. 전용 주소 `work.bonifacio.feelmyrythm:/sso/callback#code=…&state=…`에서 원래 요청과 일치하는 43자 코드와 상태값을 한 번만 받는다. 코드와 검증값은 앱의 교환 요청에만 전달한다. 취소·만료·앱 종료 뒤 도착한 주소로는 인증할 수 없다. 일반 초대나 메일 수신기는 이 주소를 처리하지 않는다.
4. 중앙 시스템은 `POST /sso/mobile/exchange`에서 코드와 PKCE 검증값을 확인한 뒤 앱의 `/api/auth/sso`와 내부에서 교환한다. 해당 기기 전용 중앙 세션 쿠키와 앱 토큰 쌍(`TokenPairOut`)을 받은 뒤, 앱은 `/users/me`로 계정을 확인한다. 로그아웃은 시스템 브라우저의 `https://bonifacio.work/sso/logout`을 열고, 돌아와서 로그인하려면 사용자가 다시 시작한다. 브라우저를 연 사실만으로 중앙 세션이 종료됐다고 판단하지 않는다.

복귀 코드를 받은 시점부터 교환 응답과 계정 조회는 각각 15초까지 기다린다. 기기 시각이 요청 시작 전으로 바뀌거나 유효 시간이 지난 요청은 다시 쓸 수 없다. 재시도 시 새 로그인을 요청한다. 기존 기기 세션도 계정 ID와 `hasPassword=false`를 확인하고 열며, 보안 저장소를 사용할 수 없을 때 일반 웹 저장소로 전환하지 않는다.

Android에서 로그인 중 뒤로 가면 현재 요청을 취소한다. 중앙 로그인 화면으로 돌아와 뒤로 가면 이전 계정의 방문 기록을 열지 않고 앱을 백그라운드로 보낸다. 로그아웃은 기기 정보 삭제와 중앙 로그아웃 창의 열림·실패·확인 지연을 구분한다. 시스템 브라우저에서 로그아웃을 끝내지 않았다면 `중앙 로그아웃 다시 열기`로 이어간다.

모바일 요청·복귀 계약은 `corepack pnpm --filter @feelmyrythm/mobile verify:central-auth`로 확인한다. Java 검사는 JDK가 필요하며 macOS에서는 Swift 검사도 실행한다. 이 검사는 외부 중앙 서비스와 통신하지 않는다. 중앙 서비스의 발급·교환, 이후 동일 계정으로의 REST·WebSocket 접근, 취소·로그아웃·재로그인과 첫 초대 복귀가 서명 앱에서 확인될 때까지 모바일 출시는 차단한다.

기기를 잠갔거나 일시적으로 저장소를 읽을 수 없을 때는 저장된 로그인을 유지하고 잠금 해제 후 다시 확인한다. 현재 형식의 세션을 읽을 수 있으면 이전 형식의 값을 열지 않는다. 저장값의 형식·무결성이 깨진 것으로 확인된 경우에만 손상된 로그인과 폐기된 이전 로그인 정보를 정리하고 다시 로그인하도록 안내한다. 중앙 인증 앱은 사용자가 버튼을 누른 뒤 시스템 브라우저를 연다.

## Release signing

서명 파일과 비밀번호는 저장소에 두지 않는다. 출시용 빌드는 검토된 `main`과 `PORTFOLIO_AUTH_MODE=sso`를 확인하고 개발 원점 변수를 제거한 상태에서만 만든다. 개발용 기기 검사는 `dev`에서 별도 앱 식별자로 수행한다. Android App Bundle은 다음 다섯 값을 모두 환경으로 주입해야 한다. 상위 명령과 Gradle 모두 `scripts/VerifyReleaseSignature.java`로 키 비밀번호, 키 별칭과 업로드 인증서를 검증한다. `bundleRelease`는 생성한 AAB의 내용과 각 항목의 서명을 대조하고 `assembleRelease`는 Android 빌드 도구의 `apksigner`로 각 APK를 검증한다. 인증서가 다르거나 서명을 확인할 수 없으면 빌드가 실패한다.

```sh
FMR_ANDROID_KEYSTORE_PATH=/absolute/path/to/release.keystore \
FMR_ANDROID_KEYSTORE_PASSWORD='…' \
FMR_ANDROID_KEY_ALIAS='…' \
FMR_ANDROID_KEY_PASSWORD='…' \
FMR_ANDROID_CERT_SHA256='AA:BB:…' \
corepack pnpm --filter @feelmyrythm/mobile run bundle:android
```

iOS archive는 Team ID를 환경으로 주입한다. 자동 provisioning 갱신이 필요한 CI에서만 `FMR_IOS_ALLOW_PROVISIONING_UPDATES=1`을 추가한다.

```sh
FMR_IOS_DEVELOPMENT_TEAM='XXXXXXXXXX' corepack pnpm --filter @feelmyrythm/mobile run archive:ios
```

실제 값, `.p12`, provisioning profile, keystore, `google-services.json`은 플랫폼 `.gitignore`로 차단한다.

링크 연결 파일에는 기기에 실제 설치되는 앱의 공개 인증서 지문 `FMR_ANDROID_APP_CERT_SHA256`을 넣는다. Play 앱 서명을 쓰면 Play의 앱 서명 인증서를 확인한다. 업로드용 지문을 자동으로 재사용하지 않는다. 교체 기간에만 이전 설치 인증서 지문을 `FMR_ANDROID_PREVIOUS_APP_CERT_SHA256`에 넣을 수 있다. 현재 브랜치와 일치하는 도메인의 `/.well-known/`에서 리디렉션 없이 `application/json`으로 제공한다.

`corepack pnpm --filter @feelmyrythm/mobile run test:android-signing`은 JDK로 임시 키 두 개를 만들고, 키 저장소 확인·시험용 번들 서명·변경된 항목 탐지와 링크용 지문 분리를 검사한다. 이 검사는 Android SDK의 실제 APK 검증, 스토어 배포 후 설치본의 서명과 연결 상태 확인을 대신하지 않는다.

```sh
FMR_IOS_DEVELOPMENT_TEAM='XXXXXXXXXX' \
FMR_ANDROID_APP_CERT_SHA256='AA:BB:…' \
corepack pnpm --filter @feelmyrythm/mobile run generate:association-files -- --output-dir /safe/staging/well-known
```

## Release checks

자동 검사는 단계별로 구분한다. `verify:playback`은 호스트에서 재생 상태·예약 로직과 믹서의 출력 파형을 검사한다. GitHub의 Android 작업은 단위 검사와 기기 시험 코드를 컴파일한 뒤 KVM이 허용된 에뮬레이터에서, iOS 작업은 별도 시뮬레이터에서 설치된 앱을 연다. 처음 여는 개발 앱에는 사용 가능한 메트로놈 재생 버튼이, 중앙 로그인 앱에는 브라우저 로그인 버튼이 나타나야 한다. 시작 안내만 보이는 동안에는 검사를 진행하지 않는다. 설치한 앱의 식별자와 웹뷰 주소가 빌드에 맞고 `CentralAuth`가 중앙 로그인 앱에만 등록됐는지 확인한다. 이어 실제 웹뷰에서 음량 0으로 예약한 클릭의 자연 종료 시점과 재생 번호, 재시작 후 수동 정지와 추가 예약 거절을 검사한다. Android에서는 같은 플러그인으로 다시 무음 재생을 시작하고, 이벤트 구독만 해제한 뒤에는 예약이 성공하고 웹뷰를 새로고침한 뒤에는 이전 재생에 예약할 수 없는지 확인한다. 이때 로그인 창을 열거나 인증 정보를 읽지 않는다. Android에서 KVM을 쓸 수 없으면 기기 검사를 실행하지 않았다고 작업 요약에 기록한다. 이 구성만으로 기기 검사가 통과했다고 판단하지 않는다. 실제 실행 로그와 아래 서명 기기 검증을 별도로 확인한다.

Apple 오프라인 파형 검사는 오디오 장치 대신 수동 렌더링 모드를 먼저 지정한다. 초기 클릭을 예약하고 첫 버퍼를 준비해 모든 재생 노드를 표본 0에서 함께 시작한 뒤 양쪽 채널의 모든 표본을 대조한다. 오차가 0.00002 이상이거나 수치가 유효하지 않으면 첫 불일치의 샘플레이트·프레임·채널·기대값·출력값과 최대 오차를 보고하고 실패한다.

무음과 예비박의 조합만 확인하려면 저장소 루트에서 `corepack pnpm build:workspace-libs`를 실행한 뒤 `sh apps/mobile/scripts/verify-playback.sh --offline-clicks`를 실행한다. 이 선택 모드는 믹서와 오프라인 렌더러만 빌드하고 앱이 예약한 목록으로 출력 파형을 검사한다. [검사 조건과 결과](../../scripts/audio_quality/README.md#무음-박과-예비박의-오프라인-파형-검사)를 참고한다.

iOS 작업은 설치 앱 재생과 호스트의 인증·파형 검사를 독립적으로 실행한다. 한 단계의 실패로 다른 검사 결과가 사라지지 않으며 어느 쪽이 실패해도 전체 작업은 실패한다.

Capacitor 시뮬레이터 검사는 Xcode 로컬 서명과 키체인용 앱 식별 권한, 재생 검사 파일의 일치 여부를 확인한다. 개발 팀의 실기기 서명은 사용하지 않는다. 앱 시작, 화면 생성, 웹뷰와 재생 단계는 고정된 상태 이름만 기록한다.

iOS 기기 선택기는 `simctl`이 보내는 목록의 마지막 조각까지 받은 뒤 JSON을 해석한다. Android에서는 동기화할 때마다 다시 만드는 Cordova 모듈의 기기 테스트에만 Kotlin BOM 1.8.22를 적용해 표준 라이브러리의 중복 클래스를 방지한다.

GitHub `Validate`의 iOS 작업은 PR과 push에서 기존대로 iPhone 한 대를 고른다. 수동 실행에서는 `ios_simulator`에서 iPhone 또는 iPad 한 종류를 선택한다. 두 기기는 같은 시뮬레이터용 빌드를 사용하며 한 번에 한 대만 검사한다. 앱이 선택한 기기를 지원하지 않거나, 실행 환경에 해당 종류의 iOS 15 이상 시뮬레이터가 없으면 다른 기기로 바꾸지 않고 실패한다. 선택한 종류와 런타임, 모델은 작업 로그에서 확인한다.

저장소 루트에서 아래 명령으로 가상의 기기 목록과 앱 정보를 이용해 선택 규칙 및 웹뷰 검사 코드를 시험할 수 있다. 이 명령은 시뮬레이터를 생성하거나 기기에서 앱을 실행하지 않는다.

```sh
corepack pnpm --filter @feelmyrythm/mobile exec vitest run scripts/checks/ios-simulator.test.mjs src/nativeSmoke.test.ts --maxWorkers=1
```

스토어 제출 전에는 실제 signing 설정을 로컬 또는 CI secret으로 주입하고 다음을 확인한다.

1. 실제 설치 앱에서 중앙 로그인과 일회용 코드 교환을 완료한다. REST와 실시간 연결의 계정 일치, 초대 복귀, 계정 변경과 로그아웃을 검증한다. 하나라도 확인하지 못하면 출시하지 않는다.
2. iOS/Android에서 custom link와 verified HTTPS link가 같은 방을 열고, `/login` 인증 링크와 `/settings` 탈퇴 proof 링크가 정확한 화면을 연 뒤 fragment를 즉시 제거한다.
3. iOS 무음 스위치가 켜져 있어도 클릭이 재생된다.
4. 재생 중 Keep-Awake가 화면 잠금을 막고 정지 후 원상 복구된다.
5. 잠금·백그라운드·전화 인터럽트 후 타임라인 동기 오차를 실기기에서 재측정한다.
6. 마이크 거부·허용 상태 모두에서 튜너가 안전하게 동작한다.
7. `https://bonifacio.work/feelmyrythm/legal/privacy.html`를 App Store·Play Console 개인정보 처리방침 URL로 등록하고 실제 운영자 연락처가 수신되는지 확인한다.
8. `https://bonifacio.work/feelmyrythm/legal/account-deletion.html`를 Play Console 외부 계정 삭제 URL로 등록하고 로컬 계정의 삭제와 중앙 계정의 운영자 접수·본인 확인·처리 결과를 각각 검증한다. 두 문서의 외부 익명 접근과 실제 수신이 확인되기 전에는 스토어에 제출하지 않는다.
9. iOS에서 제3자 로그인을 다시 제공하려면 App Review Guideline 4.8을 충족하는 동등 로그인(일반적으로 Sign in with Apple)을 먼저 추가한다.
