# FeelMyRythm for Apple

SwiftUI로 만든 macOS 14 이상, iOS 17 이상, iPadOS 17 이상 앱입니다. [FeelMyRythm.xcodeproj](FeelMyRythm.xcodeproj)에서 실행 기기만 바꾸면 공용 화면과 오디오 엔진을 빌드합니다. Mac에서는 AppKit, 모바일에서는 UIKit을 사용합니다. 웹 서버나 로그인이 없어도 연습할 수 있습니다.

## 시작하기

저장소의 dev 브랜치에서 Xcode와 Node 22 이상을 준비하고 루트에서 아래 명령을 사용합니다. JavaScript 의존성을 처음 준비한다면 먼저 `corepack pnpm install --frozen-lockfile`을 실행합니다. Xcode에서 직접 빌드할 때는 저장소에 있는 계산 파일과 공용 Swift 파일을 그대로 사용합니다.

| 명령                                                   | 결과                                                                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `corepack pnpm dev:mac`                                | Mac 디버그 앱을 빌드하고 엽니다.                                                                               |
| `corepack pnpm dev:ios` 또는 `corepack pnpm dev:apple` | Xcode 프로젝트를 엽니다.                                                                                       |
| `corepack pnpm build:app`                              | Mac 실행본과 `apps/apple/build/Release/FeelMyRythm-macOS.zip`을 만들고 압축 해제한 복사본의 서명을 확인합니다. |
| `corepack pnpm build:ios`                              | iPhone과 iPad용 무서명 앱을 `apps/apple/build/Release-iphoneos/`에 만듭니다.                                   |
| `corepack pnpm build:ios:sim`                          | 시뮬레이터용 앱을 `apps/apple/build/Release-iphonesimulator/`에 만듭니다.                                      |
| `corepack pnpm test:apple`                             | 템포 계산 파일의 동기화, 타입, 오프라인 오디오, Swift 동작을 검사합니다.                                       |

Mac 앱은 로컬 서명으로 빌드합니다. 동기화 서비스의 Finder 메타데이터가 서명 검사에 영향을 주지 않도록 실행본은 `~/Library/Developer/Xcode/DerivedData/FeelMyRythm-Local/Build/Products/Release/FeelMyRythm.app`에 둡니다. 개발 빌드는 같은 위치의 Debug 폴더에 둡니다. 스토어 배포와 공증은 별도 절차입니다.

iPhone과 iPad에서 직접 실행할 때는 Xcode에서 FeelMyRythm 대상의 Signing & Capabilities를 열어 개발 팀과 기기에 맞는 프로파일을 선택합니다. Run 대상으로 해당 기기를 선택합니다. 무서명 산출물을 기기에 그대로 설치할 수는 없습니다. 시뮬레이터 실행에는 Xcode에 설치된 iOS 런타임이 필요합니다.

## 첫 연습

1. 메트로놈의 숫자를 위아래로 끌거나 −와 +로 바꿉니다. 탭을 일정하게 두 번 이상 눌러 속도를 맞출 수도 있습니다. 박의 번호를 누를 때마다 강세, 보통, 무음 순으로 바뀝니다. 북마크로 자주 쓰는 설정을 저장합니다.
2. 곡 보관함에서 새 곡을 만들고 구간마다 마디 수와 템포를 정합니다. 설정을 펼치면 박자와 세분 박, 점진적인 템포 변화, 마지막 박 늘이기, 다음 구간 전 쉼을 지정할 수 있습니다. 기존 FeelMyRythm 템포맵 JSON을 열면 원본 편집과 재생 검사를 거쳐 저장할 수 있습니다.
3. 곡을 고른 뒤 시작 마디나 구간 반복, 연습 속도를 고르고 재생합니다. 메트로놈 탭의 재생은 자유 연습을 시작합니다. 다른 화면에서 진행 중인 재생은 먼저 정지합니다.
4. 악보에서 PDF 또는 이미지를 가져옵니다. 페이지 메뉴에서 첫 마디를 지정하면 곡 재생 중에 페이지를 따라갑니다. 직접 넘기거나 필기를 시작하면 자동 이동을 멈춥니다. 따라가기를 누르면 필기를 닫고 다시 이동합니다. 확대 후에는 필기 모드를 꺼야 화면을 움직일 수 있습니다. 메뉴에서 필기한 PDF 사본을 내보낼 수 있습니다.
5. 연습 일지에서 시간을 재고 메모를 저장하거나 다음 연습을 할 일로 추가합니다. 튜너는 마이크를 켰을 때만 음높이를 기기에서 계산합니다. 화면을 벗어나면 마이크를 끕니다.

## 근거리 합주

리더는 곡을 선택하거나 자유 연습을 설정한 다음 합주를 엽니다. 같은 네트워크의 단원은 주변 합주 찾기에서 리더 번호를 선택합니다. 리더가 요청자의 화면에 표시된 번호와 대조한 뒤 승인합니다. 한 번에 리더와 단원 최대 7명까지 연결할 수 있습니다. 합주 설정은 방을 열 때 고정됩니다. 변경하려면 나갔다가 새로 여세요.

단원은 시계 맞추기를 마친 뒤 준비 완료를 누릅니다. 모두 준비하면 리더가 함께 시작을 누릅니다. 연주 중에는 새 요청을 받지 않습니다. 단원 연결이 끊어져도 이미 시작한 연주는 계속됩니다. 나가기를 누르면 이 기기의 재생이 멈춥니다. 다시 참여하려면 다음 연주 전에 새로 연결합니다.

기기끼리 암호화된 연결로 제목과 템포맵 또는 자유 연습 설정을 공유합니다. 가져온 JSON의 추가 필드도 포함되므로 공유할 파일을 확인하세요. 악보, 필기, 일지, 마이크 소리는 전송하지 않습니다. 서버 합주 방, 중앙 로그인, 클라우드 보관함과 연결되지 않으며 각 기기에 저장한 자료는 자동 동기화되지 않습니다.

## 개발과 검증

- `Sources/Workspace.swift`는 화면 전환, `Studio.swift`는 재생·선택·저장 상태를 관리합니다. `Library.swift`가 앱 전용 Application Support 폴더에 보관함과 PDF를 저장합니다. 손상된 보관함은 덮어쓰지 않습니다.
- `Clock/bridge.ts`는 순수 TypeScript 코어의 마디 전개와 예비박 계산만 묶습니다. 코어 변경 후 루트에서 `apps/apple/Clock/build.sh --write`를 실행하고 생성된 `Resources/ScoreClock.js`를 함께 관리합니다. JavaScriptCore는 앱에 포함된 코드만 실행합니다. 가져온 파일은 JSON 인자로 전달합니다.
- `Sources/Playback.swift`는 공용 `../mobile/ios/App/App/NativeClickQueue.swift`와 `NativeClickRenderer.swift`를 직접 컴파일합니다. 배경 큐는 예정된 소리를 미리 채웁니다. 실제 클릭은 AVAudioEngine의 호스트 시각에 맞춰 출력합니다. SwiftUI 화면도 같은 시계를 읽습니다.
- 수동 검증에는 실제 기기에서의 세로·가로 전환, 화면 분할, 필기와 손바닥 접촉, 마이크 및 로컬 네트워크 권한 거부·재시도, 잠금·오디오 경로 변경, 두 기기의 합주 녹음 비교가 포함됩니다. 무서명 빌드 또는 한 기기의 오프라인 검사로 대체할 수 없는 항목입니다.
