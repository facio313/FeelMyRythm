# FeelMyRythm 구현 기능 카탈로그

> 메트로놈에서 아래의 모바일/폰 레이아웃은 폭 599px 이하 또는 600–839px·높이 599px 이하를 뜻한다. 그 밖의 패드·데스크톱은 상시 설정을 가진 작업 공간을 사용한다. AppShell의 내비게이션 기준은 별도 840px이다.

함께 읽을 문서: [사용자 지침서](./USER_GUIDE.md) · [아키텍처와 코드 읽기 가이드](./ARCHITECTURE_AND_CODE_GUIDE.md) · [구현 회고](./IMPLEMENTATION_RETROSPECTIVE.md) · [운영 준비와 검증](./OPERATIONS.md)

이 문서는 현재 저장소에 실제로 구현된 기능을 사용자 화면, 핵심 동작, 구현 근거로 연결한
목록이다. [DESIGN.md](./DESIGN.md)나 [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md)의
계획 전체를 완료 목록으로 간주하지 않으며, 코드와 공개 테스트에서 확인되는 범위만 기록한다.

## 상태 표기

| 표기 | 의미 |
| --- | --- |
| **구현** | 현재 코드에 사용자 또는 API가 사용할 수 있는 경로가 있고 관련 테스트나 검증 코드가 있다. |
| **설정 필요** | 기능은 구현됐지만 선택한 profile에서 OAuth, SMTP, S3 같은 외부 provider를 실제로 사용할 때 해당 설정이 필요하다. |
| **외부 검증 필요** | 앱 선언·빌드·분석 도구는 있으나 실기기나 실제 운영 인프라에서 최종 판정해야 한다. |
| **의도적 비범위** | 현재 아키텍처가 명시적으로 제공하지 않는 기능이다. 미완료 구현으로 오해하지 않는다. |

`구현`은 현재 소스의 구현 상태를 뜻한다. 실제 스토어 배포, 운영 계정 연결, 실기기 성능
기준까지 자동으로 보증한다는 뜻은 아니다.

## 한눈에 보기

| 영역 | 사용자가 얻는 기능 | 대표 화면·진입점 | 상태 |
| --- | --- | --- | --- |
| 메트로놈·오디오 | 템포맵을 오디오 시계로 정확하게 재생하고 BPM·박자·강세를 즉시 조절 | `/`, [MetronomePage.tsx](../apps/web/src/pages/MetronomePage.tsx) | 구현 |
| 템포맵 편집 | 구간, 박자, 템포 변화, 반복·이동 지시를 편집하고 revision 충돌을 해결 | `/editor`, [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx) | 구현 |
| 앙상블 동기 | 방 생성·참가, 준비 상태, 리더 시작·정지, 시계 오프셋 기반 로컬 동기 재생·표본의 왕복 지연과 시계 차이 범위 표시 | `/session`, [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx) | 구현 |
| 악보 | PDF·이미지·MusicXML 보기, 파트 전환, 마디 매핑, 필기, 재생 추적 | `/scores`, [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx) | 구현 |
| 연습 관리 | Markdown 일지, 마디 앵커, 담당자·마감일이 있는 할일 | `/practice`, [PracticePage.tsx](../apps/web/src/pages/PracticePage.tsx) | 구현 |
| 튜너·출력 보정 | 크로매틱 튜너와 장치별 클릭 출력 지연 측정·보정 | `/tuner`, `/calibration` | 구현 |
| 계정·협업 공간 | 이메일·Google 인증, 계정 삭제, 그룹·역할·프로젝트·레퍼토리 관리 | `/login`, `/dashboard`, `/settings` | 구현 / 설정 필요 |
| 오프라인·PWA | 로컬 연습 데이터, 계정별 서버 snapshot, 설치형 PWA와 안전한 캐시 이행 | 앱 시작 및 설정 | 구현 |
| 모바일 | 같은 웹 앱의 iOS·Android 래핑, 네이티브 저지연 오디오, 보안 저장소, 딥 링크, Keep Awake·햅틱 | [apps/mobile](../apps/mobile) | 구현 / 외부 검증 필요 |
| 반응형·접근성 | 256px부터 초광폭까지 재배치, 키보드·터치·펜·스크린 리더 경로 | 모든 화면 | 구현 |
| 서버·배포·검증 | REST/WS, PostgreSQL migration, 객체 생명주기, immutable ARM64 배포 게이트 | [apps/server](../apps/server), [.github](../.github) | 구현 / 외부 검증 필요 |

## 1. 메트로놈과 오디오 엔진

| 기능 | 사용자에게 보이는 동작 | 구현 내용 | 근거 |
| --- | --- | --- | --- |
| 로컬 메트로놈 | 로그인하지 않아도 바로 재생하고 마지막 로컬 템포맵을 다시 사용한다. | `tempoMap` query가 있으면 해당 IndexedDB 맵을 명시적으로 열고 없거나 잘못된 맵은 오류로 표시한다. 지정하지 않은 진입은 활성 로컬 맵을 복원하며 로컬 설정 변경을 다시 저장한다. | [MetronomePage.tsx](../apps/web/src/pages/MetronomePage.tsx), [localDb.ts](../apps/web/src/lib/localDb.ts) |
| 즉시 템포 조절 | 모바일 일반 화면은 원형 박 아래에 현재 속도 숫자와 박자표를 표시하고 `BPM` 글자는 숨긴다. 속도 숫자를 눌러 직접 입력한다. 기존 20–400 dialog·입력 오류·trigger focus 복원은 유지한다. 데스크톱은 큰 BPM 직접 입력과 하단 단위/박자표 표시를 유지한다. 데스크톱은 `-5/-1/+1/+5`와 직접 탭 템포를 제공한다. 모바일 일반 화면은 한 줄 중앙의 `−5 → 재생/정지 → +5`와 오른쪽 끝의 작고 은은한 `탭`을 같은 시각·키보드 DOM 순서로 제공한다. 세로 여유가 있는 Medium·긴 phone의 빠른 시작 마디는 유지한다. BPM 범위는 20–400이다. | 범위 오류를 입력에 연결하고 성공·취소 뒤 원래 조작으로 focus를 돌린다. 단계 조작은 20/400으로 clamp하고 끝값에서 해당 방향을 비활성화해 무반응을 없앤다. 탭은 첫 입력 뒤 `다시 탭`, 이후 누적 횟수를 시각 라벨과 polite status에 표시하고 기본 방식은 포인터를 누른 시각 간격의 중앙값으로 20–400 BPM을 설정한다. 2초보다 긴 느린 탭을 지원하며 설정에서 종전의 클릭 시각·2초 제한으로 복귀할 수 있다. | [MetronomePage.tsx](../apps/web/src/pages/MetronomePage.tsx), [MetronomePage.test.tsx](../apps/web/src/pages/MetronomePage.test.tsx) |
| 모바일 탭 입력판 | `탭`은 BPM을 직접 바꾸지 않고 기존 버튼 줄과 같은 크기의 입력판을 그 자리에 겹쳐 표시한다. 열고 닫아도 위쪽 박 숫자·원형 박·속도·박자표의 크기와 위치는 유지한다. 입력판을 박자에 맞춰 두드려 BPM을 계산하고 오른쪽 세로 중앙의 × 또는 Escape로 원래 조작에 돌아간다. | 전체 화면 modal을 만들지 않는다. 첫 탭은 기준 시각이며 열기/닫기는 횟수에 포함하지 않고 매 진입 새 측정으로 시작한다. ×는 48px touch target을 확보하며 닫을 때 탭 버튼으로 focus를 복원한다. 데스크톱 직접 탭과 fullscreen은 유지한다. | [MetronomePage.tsx](../apps/web/src/pages/MetronomePage.tsx), [index.css](../apps/web/src/index.css) |
| 박자·강세·분할 클릭 | 박자, 각 박의 무음/보통/강박, 볼륨과 분할 클릭이 실제 클릭에 반영된다. 모바일 속도 옆 박자표를 누르면 같은 7개 박자표 선택 dialog를 연다. 메트로놈에서 박자표를 바꾸면 기존 강세를 앞 박부터 보존하고 새 박수에 맞춰 초과분을 잘라내거나 추가 박을 보통 강세로 채운다. | 템포 구간의 박 단위·강세 패턴·subdivision을 결정론적 beat 목록으로 전개한다. 강세 버튼은 내부 숫자 대신 현재·다음 상태를 이름으로 알리고 순환 legend를 제공한다. | [types.ts](../packages/core/src/types.ts), [timeline.ts](../packages/core/src/timeline.ts), [MetronomePage.tsx](../apps/web/src/pages/MetronomePage.tsx) |
| 예비박과 위치 시작 | 예비박은 모든 폭에서 메인 controls 대신 세부 설정 dialog나 인라인 설정에서 켜거나 끄며 기기에 선택을 저장한다. 특정 마디와 반복 pass에서 시작할 수 있다. 예비박은 라벨·구별되는 색·큰 카운트다운·진입 마디를 담은 팝업 카드로 표시한다. 설정의 예비박 상태는 이름과 켬/끔을 색·글자로 함께 보인다. | 템포맵을 먼저 완전 전개하고 `seekPoint`와 `buildCountIn`으로 같은 진입점을 계산한다. 예약 대기·예비박의 표시도 최종 anchor를 사용하고 첫 오디오 전에는 박 강조·announcement·반응 배경을 억제하며 예약 시각은 유지한다. 빠른 시작 입력을 숨기는 compact/짧은 화면에는 `세부 설정` dialog 안에 동일한 `시작 마디` field를 제공한다. dialog가 열린 동안 높이 경계를 넘어 trigger가 숨으면 닫을 때 새로 보이는 인라인 시작 마디로 focus를 복원한다. | [timeline.ts](../packages/core/src/timeline.ts), [useMetronome.ts](../apps/web/src/lib/useMetronome.ts), [MetronomePage.tsx](../apps/web/src/pages/MetronomePage.tsx) 예비박 팝업과 앱의 상태 문구는 4/4 한 마디에서 `3 → 2 → 1 → 0`으로 표시하며, 마지막 `0`의 한 박이 끝나면 본박으로 들어간다. |
| 예비박 팝업 | 시작·쉼표 뒤 재진입 예비박을 라벨·구별되는 색·큰 숫자·진입 마디가 있는 비모달 카드로 보여 준다. off이면 나오지 않고 본박 시작·정지 때 바로 사라진다. | 같은 audio frame/rAF를 사용하며 박 영역 안에서 정지·메뉴·focus를 보존한다. 모바일 일반·집중은 큰 숫자 영역에만 표시하고 하단 countdown·예비박 배경 progress는 끈다. desktop/fullscreen·세션·단독 악보도 같은 규칙을 쓰며 embedded score에는 세션 표시만 한 번 둔다. 짧은 악보 바는 가로형, reduced motion은 숫자 변화만 사용한다. 공용 기본 inline 모드는 호환 유지한다. | [BeatVisualizer.tsx](../packages/ui/src/BeatVisualizer.tsx), [MetronomePage.tsx](../apps/web/src/pages/MetronomePage.tsx), [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx), [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx) |
| 결정론적 진행 | rit./accel., 아 템포, 페르마타·쉼표, 못갖춘마디, 반복·volta, D.C., D.S., Fine, Coda를 실제 연주 순서로 재생한다. | 순수 TypeScript 코어가 마디 방문 순서와 절대 타임라인을 만들고 무한 진행을 상한으로 차단한다. 마디별 표현은 방문할 때마다 적용하며 아 템포는 지정 BPM으로 즉시 복귀한다. | [timeline.ts](../packages/core/src/timeline.ts), [timeline.test.ts](../packages/core/test/timeline.test.ts) |
| 늘임·숨 고르기와 자동 재개 | 페르마타는 선택한 마디의 지정 본박을 늘이고 그 박 번호를 고정한다. 쉼표는 마디 뒤에 설정한 초만큼 `쉼`을 표시한 뒤 자동으로 이어진다. 쉼표마다 재개 전 예비박을 켜거나 끈다. | 지정 본박의 분할 클릭을 억제하고 늘임·무음 시간을 공용 타임라인에 포함한다. 재진입 예비박은 실제 다음 연주 마디의 박자·템포와 맵의 1–2마디 설정을 따른다. 무음·늘임 중 진행 배경 움직임을 끈다. 마지막 연주 항목에는 재진입 예비박을 만들지 않는다. | [timeline.ts](../packages/core/src/timeline.ts), [useMetronome.ts](../apps/web/src/lib/useMetronome.ts), [scheduler.ts](../packages/audio/src/scheduler.ts) |
| 오디오 우선 스케줄링 | UI 부하가 있어도 클릭을 Web Audio 시각에 미리 예약한다. 강박·평박·분할·예비박 음색이 구분된다. | 미리 만든 `AudioBuffer`와 Worker tick 기반 lookahead scheduler를 사용하며 예약된 source를 정지·교체할 수 있다. | [scheduler.ts](../packages/audio/src/scheduler.ts), [webAudioEngine.ts](../packages/audio/src/webAudioEngine.ts), [scheduler.test.ts](../packages/audio/test/scheduler.test.ts) |
| 모바일 숫자 패널 | 폰 레이아웃의 일반 메트로놈에서 기존 박 원 위의 넓은 숫자 영역에 현재 본박만 표시한다. 큰 박 숫자 영역은 테두리·둥근 모서리와 박자표 없이 번호만 중앙에 표시한다. 실제 glyph로 계산한 기존 fit 글자 크기의 80%를 적용하며 panel 크기와 배치는 유지한다. 현재 속도 숫자와 박자표는 원형 박 아래에 나란히 두고 `BPM` 글자는 숨긴다. 본박 숫자는 `1..beatCount`의 최대 실측 폭을 기준으로 글꼴 크기를 고정하고 x 중심을 유지해 박마다 크기·위치가 흔들리지 않게 한다. 599px 이하는 본문 가용 높이에서 header·원형 박·속도·박자표·조작·상태를 제외한 남는 높이를 숫자 panel에 배분하고, 짧은 화면·200% 확대는 최소 높이와 스크롤로 조작을 보존한다. 예비박은 팝업 카드의 countdown, 페르마타는 고정된 해당 박 번호, 무음은 `쉼`, 예약 대기에는 숫자 영역을 비워 둔다. 현재 마디·시작 대기·예비박 문맥은 header 왼쪽에 한 번만 표시하고 예비박 중에도 마디 번호를 유지한다. 개인 연습/Section과 다음 구간이 없을 때의 `다음: 마지막 구간`은 숨기되 접근 가능한 제목은 유지한다. | 모바일 큰 박 숫자는 200px 상한 없이 가용 공간으로 계산한 fit 크기의 80%를 쓴다. 같은 오디오 frame source의 rAF로 실제 박 번호만 갱신한다. 큰 박 숫자는 테마 text 단색을 불투명도 1로 유지하고 진행도·세분박에 따른 밝기 변화를 주지 않는다. 모바일 일반·집중 화면의 숫자 영역은 z-index 1로 진행 배경(-1)과 다른 표시 콘텐츠 위에 두며 설정 dialog와 내비게이션은 기존 계층을 유지한다. 모바일 일반 메트로놈의 진행 배경은 오디오 `frame.progress`에 따라 하단 메뉴 위까지의 앱 영역을 가장 낮은 배경 레이어에서 진한 주황 `#f47a24`, opacity 0.3으로 왼쪽에서 오른쪽으로 채운다. 600–839px 가로 화면에서는 왼쪽 rail을 제외하며 메뉴는 원래 표면을 유지한다. 큰 숫자 영역에는 별도 배경 채움을 두지 않고 숫자의 일정한 밝기와 fit 계산을 유지한다. 정지·예약 대기·예비박·무음·늘임·reduced motion에서는 채움을 비우며 route 이탈·desktop·fullscreen 전환 때 장식 레이어를 제거한다. 모바일의 기존 radial 배경 반응은 끄고 원형 canvas에도 bar를 중복하지 않는다. 기본 bar·desktop/fullscreen·다른 BeatVisualizer 사용처는 기존 bar와 reduced-motion 고정 track을 유지한다. | [MetronomePage.tsx](../apps/web/src/pages/MetronomePage.tsx), [index.css](../apps/web/src/index.css) |
| 오디오 기준 시각화 | 번호가 있는 박 슬롯과 현재 마디가 오디오 시계에 맞춰 움직이고 시각 오프셋만 별도 보정할 수 있다. 현재 박은 색·윤곽·크기로 구분되며 창을 좁히거나 높여도 정지·재생 상태 모두 원과 진행 바가 새 크기에 맞는다. 고박자에서는 현재 박을 포함한 번호 window와 생략 표시로 바뀌어 원이 잘리거나 판독 불가능하게 줄지 않는다. | 오디오 클럭 기준 frame source를 `requestAnimationFrame`에서 읽고, idle 상태는 `ResizeObserver`/viewport resize와 테마 변경에 다시 그린다. 기본·비활성 반지름은 최대 72px, 현재 일반박은 최대 79px, 현재 다운비트는 최대 82px, track은 최대 14px로 보간한다. canvas backing store를 실제 CSS 크기와 device pixel ratio에 맞추며 시각 오프셋은 클릭 시각을 바꾸지 않는다. 진행막대가 없는 원형 박 묶음은 canvas의 가로·세로 중앙에 정렬한다. | [useMetronome.ts](../apps/web/src/lib/useMetronome.ts), [BeatVisualizer.tsx](../packages/ui/src/BeatVisualizer.tsx), [BeatVisualizer.test.tsx](../packages/ui/test/BeatVisualizer.test.tsx) |
| 집중/보면대 모드 | 모바일 상단의 보면대 버튼은 제거하고 큰 박 번호를 누르면 인앱 집중 화면을 토글한다. 집중 화면에는 큰 번호·원형 박·속도/박자표·재생/정지만 남기고 상단·하단 메뉴, ±5·탭·설정을 숨긴다. 다시 큰 번호를 누르거나 입력 dialog가 닫힌 상태에서 Escape로 복귀하며 오디오 재생은 유지한다. 데스크톱의 기존 fullscreen 동작은 유지한다. | 모바일 집중 화면은 앱 내부 표시를 전환하며 오디오 수명을 유지한다. 모바일 일반 화면의 세부 설정은 테두리 없는 아이콘이며 44px/coarse pointer 48px 터치 영역과 `세부 설정` 접근성 이름을 유지한다. 데스크톱에서는 Fullscreen API 오류를 사용자에게 알리고 터치 대상 위의 더블 탭은 종료 제스처로 오인하지 않는다. 데스크톱 fullscreen의 BPM 입력·편집·설정·보조 문맥과 뒤 AppShell chrome은 `inert`/`aria-hidden`으로 포커스에서 제외하고 설정 panel은 grid flow에서도 제거한다. 템포맵 상태에는 별도 row를 사용하며 배경 tone은 실제 재생 중에만 반응한다. | [MetronomePage.tsx](../apps/web/src/pages/MetronomePage.tsx), [ux-accessibility.spec.ts](../e2e/ux-accessibility.spec.ts) |
| 재생 전원 생명주기 | 재생 중 화면 꺼짐을 억제하고 정지·자연 종료·화면 이탈 때 해제한다. 네이티브에서는 박 햅틱도 제공한다. | 브라우저 Wake Lock과 native bridge를 하나의 재생 생명주기로 묶고 중복 해제를 방지한다. | [wakeLock.ts](../packages/audio/src/wakeLock.ts), [useMetronome.ts](../apps/web/src/lib/useMetronome.ts), [nativeBridge.ts](../apps/mobile/src/nativeBridge.ts) |

## 2. 템포맵 편집기

| 기능 | 사용자에게 보이는 동작 | 구현 내용 | 근거 |
| --- | --- | --- | --- |
| 로컬·프로젝트 맵 편집 | 로컬 맵은 기기에, 프로젝트 맵은 서버 revision으로 저장한다. | `source=local`은 로그인 상태에서도 로컬 map ID를 유지한다. 원격은 access role을 먼저 확인하고 최신 맵 404와 빈 revision 목록이 함께 확인된 새 곡에서만 owner/leader의 첫 초안을 연다. member의 기존 맵은 읽기 전용이다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [repertoire.py](../apps/server/app/routers/repertoire.py) |
| 저장 후 연습 연결 | `메트로놈에서 열기`로 저장한 맵을 재생하고 악보에서 왔다면 `악보로 돌아가기`를 사용한다. | 로컬 재생은 정확한 `tempoMap` ID, 원격은 repertoire ID를 전달하고 dirty 상태는 기존 저장·이탈 선택으로 보호한다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [MetronomePage.tsx](../apps/web/src/pages/MetronomePage.tsx) |
| 곡 전체 설정 | 총 마디 수, 예비박 1·2마디, 못갖춘마디와 박 수를 편집한다. | 전체 구간의 연속 범위를 유지하며 마디 수 변경 시 구간과 이동 지시를 재검증한다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [validation.ts](../packages/core/src/validation.ts) |
| 구간 편집 | 구간 이름, 기본 BPM, 시작·끝 마디, 박자, 박 단위, 분할 클릭과 강세를 편집하고 기존 구간 템포 변화·끝 기본 표현도 유지한다. | 구간의 탭 템포는 누른 간격으로 20–400 BPM을 입력하고 구간 전환 시 새로 측정한다. 설정에서 기존 편집기의 평균 간격 방식으로 복귀할 수 있다. 구간은 기본값이고 마디별 템포 지시가 우선한다. 필드별 오류를 코어 validation path에 연결하고 유효한 맵만 저장·전개한다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [validation.ts](../packages/core/src/validation.ts) |
| 마디별 연주 표현 | 임의의 마디를 직접 골라 rit./accel.의 변화 끝 마디·도착 BPM, 아 템포 복귀 BPM, 페르마타의 늘일 박·추가 길이, 쉼표 초·재개 전 예비박을 설정한다. | 구간 분할 없이 한 구간에 여러 표현을 저장한다. 마디 record가 있으면 페르마타·쉼표는 그 record만 사용하며 빈 record는 구간 끝 기본 표현을 해제한다. 추가 박 수는 0 초과 16 이하, 무음 초는 0 초과 300 이하로 소수를 허용한다. 저장·JSON·revision 이력에서 소수와 `false`를 보존한다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [schemas.py](../apps/server/app/schemas.py), [test_permissions_revision.py](../apps/server/tests/test_permissions_revision.py) |
| 구간 구조 조작 | 구간 순서 변경, 나누기, 이전 구간과 합치기, 삭제 후 실행 취소를 제공한다. | 마디 범위의 빈틈·중복을 막고 마디별 표현은 절대 마디 번호에 유지한다. 나누기는 기존 구간 끝 기본 표현을 뒤 구간에 보존하며 그 기본 표현이 사라지는 병합은 해제 안내와 함께 막는다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [EditorPage.test.tsx](../apps/web/src/pages/EditorPage.test.tsx) |
| 반복·이동 지시 | 반복 횟수와 volta pass, D.C./D.S., al Fine, al Coda, To Coda를 폼으로 편집한다. | jump directive를 타입별 필드로 입력받아 실제 타임라인까지 전개한 뒤 오류를 표시한다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [types.ts](../packages/core/src/types.ts) |
| 타임라인·표 보기 | 마디 타임라인 확대·축소와 native table 기반 구간 목록을 제공한다. | 표의 행·열 header와 선택 버튼을 유지해 키보드 및 화면 읽기 도구가 구조를 인식한다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [ux-accessibility.spec.ts](../e2e/ux-accessibility.spec.ts) |
| JSON 이동성 | 검증된 템포맵 JSON을 가져오고 현재 맵을 파일로 내보낸다. | 가져오기 때 schema와 실제 timeline 전개를 모두 확인하며 현재 맵의 ID·레퍼토리·revision은 유지한다. member와 오프라인 원격 사본에서는 가져오기를 잠근다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx) |
| revision 충돌 해결 | 다른 사용자가 먼저 저장하면 서버 최신본 사용 또는 내 초안 재기준을 명시적으로 선택한다. 같은 revision의 다른 내용도 자동 덮어쓰지 않는다. | `expectedRevision` 불일치는 409이며, 로컬·서버 내용 fingerprint를 비교해 사용자 선택 전까지 충돌 상태를 보존한다. | [tempoMapMerge.ts](../apps/web/src/lib/tempoMapMerge.ts), [repertoire.py](../apps/server/app/routers/repertoire.py), [tempoMapMerge.test.ts](../apps/web/src/lib/tempoMapMerge.test.ts) |
| 저장 전 이탈 보호 | 변경 중 다른 화면이나 브라우저 종료로 이동하면 계속 편집, 버리고 이동, 저장 후 이동을 선택한다. | React Router blocker와 `beforeunload`를 함께 사용하고 저장 성공 뒤에만 이동한다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [EditorPage.test.tsx](../apps/web/src/pages/EditorPage.test.tsx) |
| 안전한 오프라인 fallback | 네트워크 실패 때만 현재 계정의 마지막 서버 사본을 읽기 전용으로 열고, 편집·가져오기·저장은 잠근다. | 인증·권한·404·409·검증·서버 오류는 캐시로 숨기지 않는다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [localDb.ts](../apps/web/src/lib/localDb.ts) |

## 3. 앙상블 동기 세션

| 기능 | 사용자에게 보이는 동작 | 구현 내용 | 근거 |
| --- | --- | --- | --- |
| 방 생성·참가 | owner/leader가 템포맵이 있는 레퍼토리로 방을 열고, 다른 멤버는 UUID나 초대 링크로 참가한다. | 방 생성 시 최신 템포맵 revision과 총 마디 수를 고정한다. 모든 REST·WS 참가에 멤버십을 다시 검사한다. | [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx), [rooms.py](../apps/server/app/routers/rooms.py) |
| 초대 링크 fallback | 클립보드 복사가 불가능하거나 거부되면 선택 가능한 읽기 전용 URL과 재시도를 표시한다. | 브라우저 origin 또는 native의 공개 서버 origin에 `/feelmyrythm/session/:roomId`를 붙인다. Clipboard API 성공·실패를 분리하고 실패를 성공 알림으로 위장하지 않는다. | [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx), [SessionPage.test.tsx](../apps/web/src/pages/SessionPage.test.tsx) |
| 참가자·준비 상태 | 이름, 역할, RTT, 보정 여부, Bluetooth 여부, ready 상태를 보고 자신의 준비 상태를 전환한다. | roster의 준비/대기 상태와 무대의 준비 인원수를 표시한다. 작은 화면에서는 참가자 목록을 dialog로 열고 박자·준비·리더 시작/정지를 일반 문서 흐름 안에 먼저 배치한다. | [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx), [rooms.py](../apps/server/app/rooms.py) |
| 리더 transport | 리더가 `재생 설정`에서 시작 마디·pass·예비박을 정해 시작하거나 정지한다. 멤버는 자신의 준비 상태를 바꾸고 방의 재생 상태를 확인한다. | 서버가 역할을 매 명령마다 갱신하고 `armed/playing/stopped` transport anchor를 broadcast한다. | [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx), [ws.py](../apps/server/app/ws.py) |
| 사용자 제스처로 오디오 준비 | `준비` 켜기 또는 리더의 `시작`을 누르면 소리 엔진을 먼저 준비한다. 진행 중인 방에 새로 들어온 사용자는 `소리 켜고 합류`를 누른다. 리더·단원의 브라우저 출력이 중단된 경우도 같은 버튼으로 다음 마디에 재합류한다. 합주 연결만 끊겼다가 복구되면 소리가 준비된 상태에서 최신 방 지시를 자동으로 따른다. | `prepareAudio()`는 재생·시각화·Keep Awake를 시작하지 않으며 준비 완료 뒤 READY/START를 보낸다. 미준비 상태는 `합류 대기`, 예약 뒤 첫 오디오 전은 `시작 대기`로 표시한다. | [useMetronome.ts](../apps/web/src/lib/useMetronome.ts), [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx) |
| 세션 안의 악보 | `악보 보기`로 합주를 유지하며 파트보를 보고 `박자 크게`로 돌아온다. | 세션 route와 오디오 수명을 유지하고, 악보는 방의 고정 revision·현재 position·frame source를 받는다. 자체 재생과 seek, 최신 맵 교체는 하지 않으며 편집 결과는 새 방에 적용한다. | [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx), [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx) |
| 중복 명령 방지 | ready/start/stop을 누른 뒤 서버 응답 또는 5초 timeout 전까지 관련 조작을 잠근다. | roster/transport 변화가 보낸 명령과 일치할 때 pending을 해제한다. | [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx), [SessionPage.test.tsx](../apps/web/src/pages/SessionPage.test.tsx) |
| 시계 동기 | 접는 연결 정보에서 RTT와 고정 revision을 확인하고 합의한 서버 시작 시각을 각 기기의 performance/audio clock으로 변환한다. | 서버 수신·송신 시각을 지원하는 방은 서버의 처리 시간을 왕복 시간에서 뺀다. 초기 유효 표본 10개 중 왕복 시간이 가장 짧은 값을 선택하고, 이후 10초마다 한 번 측정한다. 최근 8개 표본을 기준으로 갑자기 늦은 응답을 거른다. | [clock-sync.ts](../packages/core/src/clock-sync.ts), [roomClient.ts](../apps/web/src/lib/roomClient.ts), [clock-sync.test.ts](../packages/core/test/clock-sync.test.ts) |
| 박 비스트리밍 | 서버가 각 박을 보내지 않아도 모든 기기가 고정 revision을 내려받아 같은 로컬 타임라인을 전개한다. | 서버는 악보 버전, 시작 마디와 시작 시각을 알린다. 클릭은 각 기기의 오디오 엔진이 예약한다. 수동 보정값이 없는 웹 기기는 브라우저가 제공하는 최근 출력 프레임 시각을 우선 사용한다. 유효한 출력 시각이 있으면 연주 중에도 오디오·서버 시계 차이를 확인해 다음 박을 서서히 보정한다. | [main.py](../apps/server/app/main.py), [useMetronome.ts](../apps/web/src/lib/useMetronome.ts) |
| 재연결·늦은 합류 | 네트워크 단절 중 이미 시작한 로컬 오디오는 계속되고, 복구 후 다음 마디 경계에서 다시 합류한다. 인증 거부는 토큰을 한 번만 갱신한다. | terminal close code와 network reconnect를 분리하고 ClockSync를 재초기화한다. | [roomClient.ts](../apps/web/src/lib/roomClient.ts), [roomClient.test.ts](../apps/web/src/lib/roomClient.test.ts) |
| 자연 종료 정리 | 템포맵의 마지막 박과 페르마타·쉼표 꼬리가 모두 끝나면 로컬 전원을 해제하고 리더는 서버 transport도 정지시킨다. | scheduler는 마지막 클릭 뒤에도 `totalDurationSec`까지 유지하며 `onEnded`와 세션 리더의 transport 상태 감시를 연결한다. | [useMetronome.ts](../apps/web/src/lib/useMetronome.ts), [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx) |

## 4. 악보, MusicXML, 마디 매핑과 필기

| 기능 | 사용자에게 보이는 동작 | 구현 내용 | 근거 |
| --- | --- | --- | --- |
| 악보 형식 | PDF, 일반 이미지, MusicXML/XML/MXL을 가져와 화면에서 본다. `.musicmxl` 파일은 내용에 따라 XML 또는 압축 MXL로 읽는다. | PDF.js 문서를 페이지 간 재사용하며 전환 시 렌더를 취소하고 폭·화면 배율에 맞춰 다시 그린다. 이미지 element와 lazy-loaded OSMD를 사용하며 OSMD observer·sheet는 이탈 시 해제한다. 렌더 오류는 명시적 재시도를 제공한다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [musicxml.ts](../apps/web/src/lib/musicxml.ts), [scores.spec.ts](../e2e/scores.spec.ts) |
| 로컬·프로젝트 저장 | 비로그인 악보는 IndexedDB에, 프로젝트 악보는 서버 객체 저장소에 저장한다. 업로드·삭제·정보 수정은 leader 이상만 가능하다. | UI의 access role 제한과 서버의 권한 검사를 모두 적용한다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [scores.py](../apps/server/app/routers/scores.py) |
| 로컬 악보의 구간별 재생 준비 | PDF·이미지에도 `저장한 템포맵 연결` 또는 `구간 편집`으로 구간별 BPM·박자를 연결한다. | 로컬 Score의 `tempoMapId`를 저장하며 첫 편집은 기본 맵을 만들어 연결한다. Editor에 score 문맥을 전달해 저장 후 같은 악보로 돌아온다. 누락되거나 유효하지 않은 연결 맵은 오류를 보인다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx) |
| 안전한 원격 업로드 | 프로젝트 업로드는 staging URL에 직접 전송한 뒤 complete하고, 준비 완료 전 악보는 목록에서 숨긴다. | complete가 staging 객체를 final key로 promote하고 DB 상태와 staging 삭제 outbox를 transaction으로 확정한다. | [scoreApi.ts](../apps/web/src/lib/scoreApi.ts), [scores.py](../apps/server/app/routers/scores.py), [storage_lifecycle.py](../apps/server/app/storage_lifecycle.py) |
| MusicXML 템포맵 초안 | MusicXML에서 제목, 마디 수, 박자, 템포, 못갖춘마디, 반복·volta·D.C./D.S./Fine/Coda를 분석하고 경고와 함께 검토 후 저장한다. | 원격 파일은 defused XML parser와 MXL 크기·압축비 제한을 거치며, 개인 악보와 프로젝트 악보 모두 중첩 반복·회차별 괄호·이름이 있는 Segno/Coda를 해석한다. 회차 조건이 붙은 이동과 목적지를 확정할 수 없는 지시는 경고와 함께 생략한다. 브라우저는 MXL의 container와 선택한 악보만 비동기로 해제한다. 입력/악보 XML 50 MiB·container 64 KiB·ZIP 항목 2048개 제한을 적용한다. 초안과 저장된 템포맵의 응답은 값이 없는 optional 필드를 `null` 대신 생략한다. | [musicxml.py](../apps/server/app/musicxml.py), [scoreApi.ts](../apps/web/src/lib/scoreApi.ts), [test_musicxml_parser.py](../apps/server/tests/test_musicxml_parser.py) |
| PDF·이미지 OMR 초안 | 큰 휴대전화 JPEG의 방향·색을 보존한 분석 사본 생성, 악보를 다시 열어 최근 작업 복구, 같은 revision의 진행 작업 재사용, 실패 시 수동 매핑과 그룹 반주 열기. 운영에서 OMR을 활성화한 경우 Audiveris 결과로 마디 영역 초안을 만들고 사용자가 미리보기 후 명시적으로 저장한다. | persistent bounded job과 시작 revision 충돌 검사를 사용하며 기존 MeasureMap을 자동으로 덮어쓰지 않는다. 현재 RPi profile은 Audiveris를 설치하지 않고 OMR을 비활성화한다. | [omr.py](../apps/server/app/omr.py), [scores.py](../apps/server/app/routers/scores.py), [test_omr.py](../apps/server/tests/test_omr.py) |
| 총보·파트보 | 총보/파트 종류와 악기 이름을 저장하고 tablist에서 화살표·Home·End로 파트를 전환한다. | roving tab index와 tabpanel 관계를 제공하고 현재 canonical 마디를 파트 간 유지한다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [scores.spec.ts](../e2e/scores.spec.ts) |
| 마디 매핑 | PDF·이미지의 한 단을 드래그하고 마디 경계를 찍거나, 키보드로 정규화 좌표를 입력해 영역을 만든다. | 좌표를 확대율과 무관한 0–1 page surface로 저장하고 현재 `pointerId`만 pointer capture한다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [scoreApi.ts](../apps/web/src/lib/scoreApi.ts) |
| 마디 번호 보정 | 파트보의 인쇄 마디와 곡의 canonical 마디가 다르면 공통 offset을 저장한다. | Score metadata와 MeasureMap을 하나의 `/settings` 요청과 transaction으로 revision 검증해 저장한다. | [scoreApi.ts](../apps/web/src/lib/scoreApi.ts), [scores.py](../apps/server/app/routers/scores.py), [test_permissions_revision.py](../apps/server/tests/test_permissions_revision.py) |
| 필기 | 펜, 텍스트, 기호를 페이지 또는 마디에 두고 나만 보기/프로젝트 공유 범위를 선택한다. | 필기별 revision 충돌을 검사하며 작성자 또는 리더 권한에 따라 수정·삭제한다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [scores.py](../apps/server/app/routers/scores.py) |
| 마디 필기 재투영 | 한 파트에 만든 마디 앵커 텍스트·기호를 다른 파트의 같은 canonical 마디 위치에도 표시한다. 페이지 좌표 필기는 원래 악보에만 보인다. | 레퍼토리 전체 annotation을 읽고 대상 파트의 MeasureMap으로 좌표를 다시 계산한다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [scoreApi.ts](../apps/web/src/lib/scoreApi.ts) |
| 악보에서 재생 | 독립 악보 화면의 재생 카드에서 현재 마디·BPM·박자·박을 확인하고 `재생`/`정지`, `구간 편집`을 사용한다. 세션의 박·재생 조작은 스크롤해도 상단에 남고 독립 재생 바는 재생 중이며 보기 모드일 때만 상단에 남는다. | 독립 재생 바는 정지·매핑·필기 중 일반 흐름으로 배치하고 600px 이상에서는 2열로 압축하며 재생 중 템포맵 연결 상세를 숨긴다. 세션 악보 보기의 520px 이상 무대는 2열로 배치한다. 세션 내 악보는 외부 transport를 표시하며 마디 선택은 탐색만 바꾼다. 수동 페이지 이동은 자동 추종을 멈춘다. 재생 바 또는 합주 조작의 `재생 위치로 돌아가기`를 누르면 현재 마디를 다시 따라간다. 휴대폰에서는 페이지 버튼과 마디가 하단 악보 도구 위에 보이도록 공간을 확보한다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [useMetronome.ts](../apps/web/src/lib/useMetronome.ts) |
| 연습 메모 연계 | 악보 위에서 연습일지 앵커를 보고 현재 마디의 Markdown 메모를 읽는다. | 레퍼토리 로그의 score/page/measure anchor를 현재 MeasureMap에 투영한다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [PracticePage.tsx](../apps/web/src/pages/PracticePage.tsx) |
| 원격 오프라인 읽기 | network failure 때 마지막으로 성공한 악보·마디맵·필기를 열어 연습할 수 있지만 서버 데이터 수정은 잠긴다. | 계정별 IndexedDB snapshot을 사용하며 HTTP 오류는 오래된 사본으로 대체하지 않는다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [localDb.ts](../apps/web/src/lib/localDb.ts) |

### 파트 반주와 연습 버전

| 조작 | 동작 |
| --- | --- |
| 악보에서 마디를 선택하고 연주 | MusicXML/MXL은 렌더링된 마디를 바로 선택한다. 음표 열이 있으면 세로선으로 해당 박을 가리키고, 수동 매핑한 PDF에선 현재 마디 아래 박 구간을 표시한다. PDF 자동 넘김은 다음 연주 마디가 있는 쪽을 미리 그려 반복과 도약에 대비한다. 직접 스크롤하면 자동 추종을 멈추고 재개 버튼을 제공한다. |
| 표시한 PDF 내보내기 | 독립 악보 화면에서 페이지별 펜·글자·기호를 담은 PDF 사본을 내려받는다. 기본은 공유 표시이며 자신의 비공개 표시는 선택할 수 있다. 기존 개인 표시 하나를 기본 내보내기에 포함하거나, 그룹 악보에서 작성자가 해당 표시의 실시간 공유를 켜고 끌 수 있다. 프로젝트는 현재 읽기 권한을 확인한다. |
| 마디 구간 연습 | 독립 악보에서 시작·끝 마디와 1~8회를 지정한다. 설정한 속도로 클릭, 선택 반주, 악보가 함께 반복되고 마지막 회차에서 자동 정지한다. 원래 악보 설정으로 돌아가거나 연습 버전에 구간을 저장할 수 있다. |
| 여러 마디 쉼표 | MusicXML/MXL 파트보의 묶음 쉼표 안에서 원하는 마디를 선택해 재생한다. 현재 쉼 마디와 다음 연주 진입이 악보에 표시된다. |
| 반주 기준음 | 유음정 파트는 기기 튜너의 A4로 시작하고 원본 악보에서 415·430·440·442·443 Hz를 고를 수 있다. 개인·그룹 버전은 저장한 A4로 연주하며 기존 버전은 440 Hz를 사용한다. |
| 반주 강약 | 원본 MusicXML이나 PDF 인식본에 수치 강약이 있으면 해당 박에서 소리 크기를 바꾼다. 개별 음표의 강약, 무음, 박 안의 지시 위치를 반영한다. |
| 악보 연습 속도 | 정지 중 25~100%를 1%씩 선택하고 **원속도로**를 눌러 100%로 복귀한다. 원곡·재생 BPM을 함께 표시한다. |
| 그룹 연습 버전 | 리더가 프로젝트 악보의 당시 악기·종류와 시작 마디·예비박·속도·파트·마디 매핑을 이름과 태그로 저장한다. 리더는 저장 후 태그만 다시 정리할 수 있다. 구성원은 저장 시점의 템포 버전과 승인 반주로 다시 열 수 있다. 반주 공개를 해제하면 보관한 반주도 해제된다. |
| 그룹 연습 버전 찾기 | 프로젝트 화면의 그룹 카드에서 버전·프로젝트·곡·악보 이름, 저장 당시 악기, 선택한 반주 파트 이름과 ID 및 태그를 검색한다. 분류 기록이 없는 예전 버전은 현재 원본의 악기·종류로 검색하고 결과에 출처를 표시한다. 태그 탭과 총보·파트보 필터를 조합해 저장 버전을 바로 연다. |
| 반주 파트 선택 | 단독 악보에서 원하는 파트를 선택한다. 다른 파트의 고유한 마디 번호로 위치를 확인할 수 있을 때 누락한 마디만 무음으로 둔다. 기본값은 클릭만이며, 선택하면 합성음과 클릭이 같은 시계에서 재생된다. 지원하는 기본 General MIDI 드럼 키가 적힌 타격도 킥·스네어·하이햇 등의 음색으로 들을 수 있다. 로컬 PDF·사진에는 같은 편곡의 MusicXML/MXL을 연결할 수 있다. 선택한 반주와 함께 본박 클릭을 들을지 정한다. 클릭을 꺼도 예비박과 악보의 마디 안내를 유지한다. |
| 악보가 여러 악장으로 인식된 경우 | 리더는 첫 악장의 반주를 미리 듣고, 보관된 추가 악장을 ZIP으로 내려받아 파트보와 대조할 수 있다. 추가 파일 다운로드는 그룹에 공유한 판본을 바꾸지 않는다. |
| PDF·사진의 그룹 반주 파일 | 리더가 같은 곡의 MusicXML 또는 MXL을 기기에서 미리 듣고 명시적으로 공유하면 단원이 파트를 선택해 연주한다. 저장한 그룹 버전은 교체 전 반주를 유지하며 공유 해제는 이전 버전에도 적용된다. |
| PDF 인식 결과 공유 | 리더가 악보의 마디 영역을 저장하고 인식한 박자·마디를 검토해 첫 템포맵을 만든다. 파트의 파일 범위와 전체 연습 마디를 대조해 일부만 인식한 경우를 표시한다. 검토할 파트의 첫 음표 위치와 실음을 표시하고 저장된 영역 또는 인식 초안의 원본 위치로 이동한다. 리더는 악보의 마디·성부·보표로 음 하나를 골라 기보 음높이를 고쳐 미리 듣거나 마디 경계를 넘은 음의 길이를 검토한다. 여러 음을 고칠 때는 원본 인식 MusicXML을 내려받아 외부 교정본을 미리 듣고 공유할 수 있다. 연결한 템포맵 전체에서 선택한 파트를 재생할 수 있어야 그 조합으로 승인할 수 있다. 확인된 빈 곡은 맵 없이도 반주를 공유할 수 있다. 단원은 승인된 파일 안의 파트를 직접 고르며, 현재 구간에서 추가할 수 없는 파트는 이유를 알리고 기존 선택을 유지한다. 기존 승인본은 명시적으로 교체하거나 해제할 때까지 유지한다. 저장한 템포맵 버전으로 합주방을 열 수 있다. |
| 내 연습 라이브러리 | 개인 악보의 연습 설정을 이름·그룹·태그와 함께 저장한다. 악보명·저장 당시 악기·총보/파트보·선택한 반주 파트명·버전명으로 검색하고 그룹과 태그 탭을 조합한다. 전체 버전에서 검색하고 일치한 결과를 25개씩 넘겨 본다. 정리에서 이름·그룹·태그를 바꾼다. 버전을 열면 저장된 악보 종류·악기와 적용 중인 마디 번호 보정을 읽을 수 있다. 원래 설정으로 돌아갈 수 있다. 기기 악보 목록은 파일 정보만 읽고 원본은 선택한 악보만 연다. |
| 프로젝트 버전 기록 | 저장한 버전의 마디·박자·템포·연주 표현을 비교하고 선택한 버전으로 연습한다. 리더는 그 버전의 합주방을 열거나 복원 초안을 검토해 새 버전으로 저장한다. |

## 5. 연습일지와 할일

| 기능 | 사용자에게 보이는 동작 | 구현 내용 | 근거 |
| --- | --- | --- | --- |
| Markdown 일지 | 작성/미리보기를 전환해 연습 메모를 저장하고 작성자와 시간을 본다. | 비로그인은 localStorage, 로그인 프로젝트는 REST와 DB에 저장한다. Markdown 내용이 같으면 부모의 재생 상태 갱신으로 다시 파싱하지 않는다. | [PracticePage.tsx](../apps/web/src/pages/PracticePage.tsx), [MarkdownContent.tsx](../apps/web/src/components/MarkdownContent.tsx) |
| 마디 앵커 | 일지에 선택적으로 마디 번호를 연결하고 한 번에 해당 악보·마디로 이동한다. | 앵커가 같은 레퍼토리의 score만 참조하도록 서버가 검증하며, query parameter로 악보와 메트로놈 진입점을 전달한다. | [PracticePage.tsx](../apps/web/src/pages/PracticePage.tsx), [repertoire.py](../apps/server/app/routers/repertoire.py) |
| 팀 할일 | 일지마다 내용, 담당자, 마감일을 추가하고 완료/미완료를 전환한다. | owner/leader 또는 생성자·담당자 권한을 UI와 API에서 검사한다. | [PracticePage.tsx](../apps/web/src/pages/PracticePage.tsx), [practiceApi.ts](../apps/web/src/lib/practiceApi.ts), [repertoire.py](../apps/server/app/routers/repertoire.py) |
| 안전한 삭제 | 자신이 쓴 일지 또는 리더 권한이 있는 일지를 확인 dialog 뒤 삭제한다. | 일지 삭제 시 하위 todo 관계도 DB 모델의 생명주기를 따른다. | [PracticePage.tsx](../apps/web/src/pages/PracticePage.tsx), [models.py](../apps/server/app/models.py) |
| 오프라인 snapshot | network failure 때 현재 계정의 마지막 일지·할일을 읽기 전용으로 표시하고 재연결을 제공한다. | 서버 성공 응답을 userId별 IndexedDB store에 함께 snapshot한다. | [PracticePage.tsx](../apps/web/src/pages/PracticePage.tsx), [localDb.ts](../apps/web/src/lib/localDb.ts) |

## 6. 튜너와 출력 지연 보정

| 기능 | 사용자에게 보이는 동작 | 구현 내용 | 근거 |
| --- | --- | --- | --- |
| 크로매틱 튜너 | 자동·고정 목표음에 대해 조정 방향, 음이름·옥타브, 센트 편차를 보여준다. 화면 읽기는 안정된 음·방향 변화를 안내하고 정확한 편차는 별도로 탐색한다. 상세에서는 Hz와 신호 주기성을 확인한다. | AudioWorklet이 높은 입력률을 48kHz 이하로 낮춰 4096샘플씩 수집한다. YIN 검출 범위는 27–2000Hz이고 5개 중앙값으로 안정화한다. 급격한 음 변화는 연속된 창에서 확인한다. 약한 옥타브 후보의 진폭이 확인 중 절반 이하로 줄면 현재 레벨에서 다시 확인하고, 그동안 바늘을 숨긴다. 유효한 음에서만 ±50센트 바늘을 표시한다. | [TunerPage.tsx](../apps/web/src/pages/TunerPage.tsx), [tuner.ts](../packages/audio/src/tuner.ts), [tuner.test.ts](../packages/audio/test/tuner.test.ts) |
| 튜너 기준음 듣기 | 마이크 권한 없이 자동 모드의 A4 또는 고정한 줄의 음을 4초간 듣는다. 듣는 중에 목표 및 기준 피치를 바꿀 수 있다. | 사용 중인 마이크 트랙과 검출을 함께 멈추고, 출력 종료 뒤 그 트랙만 다시 활성화한다. 수동 정지·백그라운드·페이지 이탈 시 출력 자원을 해제한다. | [referenceTone.ts](../packages/audio/src/referenceTone.ts), [브라우저 검증](../e2e/tuner-reference.spec.ts) |
| 이조악기 기보음 | 자동 모드에서 클라리넷·트럼펫, 호른, 알토·테너 색소폰 파트보 음을 표시하고 선택을 기기에 저장한다. | 음이름을 올림표·내림표 중에서 골라 화면과 음성 안내에 적용한다. 입력 Hz, 센트 편차와 A4 기준음 재생은 실음을 사용한다. | [튜너 사용법](USER_GUIDE.md#튜너) |
| 기준음 선택 | A4 415·430·440·442·443Hz를 버튼과 키보드 화살표/Home/End로 선택하고 기기에 기억한다. | ARIA radiogroup과 roving tab index를 사용하며 기준 변경 시 안정화 window를 초기화한다. | [TunerPage.tsx](../apps/web/src/pages/TunerPage.tsx), [TunerPage.test.tsx](../apps/web/src/pages/TunerPage.test.tsx) |
| 마이크 오류 복구 | 권한 거부·미지원 상태를 안내하고 같은 화면에서 다시 시도한다. | start generation으로 늦게 도착한 권한 응답이 이미 중지한 engine을 되살리지 못하게 한다. | [TunerPage.tsx](../apps/web/src/pages/TunerPage.tsx), [tuner.ts](../packages/audio/src/tuner.ts) |
| 탭 캘리브레이션 | 9번의 클릭을 듣고 탭하며 첫 적응 표본을 제외한 8개의 중앙값으로 지연을 계산한다. | AudioContext output latency를 고려한 예상 audible time과 `performance.now()` 차이를 저장한다. | [CalibrationPage.tsx](../apps/web/src/pages/CalibrationPage.tsx), [calibration.ts](../packages/core/src/calibration.ts) |
| 장치별 보정 | 출력 이름과 기기 fingerprint별 보정값을 로컬에 저장하고, 로그인 시 서버와 병합한다. 재생 예약 시 양수 offset만큼 앞당긴다. | 서버 calibration CRUD와 IndexedDB 사본을 제공하며 서버 sync 실패에도 로컬 저장을 유지한다. | [CalibrationPage.tsx](../apps/web/src/pages/CalibrationPage.tsx), [calibrations.py](../apps/server/app/routers/calibrations.py) |
| 무선 출력 경고 | 출력 장치 이름으로 Bluetooth 가능성을 감지하고 이름이 가려지면 사용자가 직접 무선 출력을 표시한다. 세션에도 상태를 보낸다. | `enumerateDevices`, permission 재확인, `devicechange`를 처리하고 감지 불가와 미감지를 구분한다. | [CalibrationPage.tsx](../apps/web/src/pages/CalibrationPage.tsx), [SessionPage.tsx](../apps/web/src/pages/SessionPage.tsx) |

## 7. 인증, 계정과 협업 공간

### 인증과 계정

| 기능 | 사용자에게 보이는 동작 | 구현 내용 | 근거 |
| --- | --- | --- | --- |
| 이메일 가입 | 첫 화면에서는 이름·이메일만 제출하고, 메일 링크를 연 뒤 새 비밀번호를 정해야 계정이 완성된다. 인증 메일 재전송도 제공한다. | 인증 전 password hash를 만들지 않고 최신 generation의 만료 token만 허용한다. cooldown 시각은 SMTP enqueue 전에 commit한다. | [LoginPage.tsx](../apps/web/src/pages/LoginPage.tsx), [auth.py](../apps/server/app/routers/auth.py), [test_auth.py](../apps/server/tests/test_auth.py) |
| 이메일·비밀번호 로그인 | 검증된 계정으로 로그인하고 원래 요청한 화면으로 돌아간다. | 존재하지 않음·미검증·Google-only 경로에도 dummy bcrypt를 수행하고 동시 verifier 수를 제한한다. | [LoginPage.tsx](../apps/web/src/pages/LoginPage.tsx), [security.py](../apps/server/app/security.py) |
| 비밀번호 재설정 | 계정 존재 여부를 노출하지 않는 요청 화면과 만료 링크의 새 비밀번호 설정 화면을 제공한다. | 재설정 성공 시 auth generation을 올리고 기존 refresh session을 모두 폐기한다. | [LoginPage.tsx](../apps/web/src/pages/LoginPage.tsx), [auth.py](../apps/server/app/routers/auth.py) |
| Google 로그인 | 설정된 웹 배포에서는 Google ID credential로 로그인·가입한다. 미검증 password 선점 계정은 확인된 Google identity가 안전하게 인수한다. | Google subject·정규화 email 충돌은 409이며 Capacitor WebView에서는 웹 GIS 버튼을 숨긴다. | [GoogleSignInButton.tsx](../apps/web/src/components/GoogleSignInButton.tsx), [auth.py](../apps/server/app/routers/auth.py) |
| 토큰 갱신 | access token 만료 시 요청을 한 번 갱신해 재시도하며 동시 refresh를 합친다. 일시적 network/5xx 오류는 현재 로그인 정보를 지우지 않는다. | access/refresh JWT, refresh rotation, 사용자 auth generation, client single-flight와 generation guard를 함께 사용한다. refresh endpoint의 401만 세션을 폐기한다. | [api.ts](../apps/web/src/lib/api.ts), [security.py](../apps/server/app/security.py), [api.test.ts](../apps/web/src/lib/api.test.ts) |
| 원자적 client session | token과 user가 한 envelope로 저장돼 한쪽만 이전 계정 값인 상태를 만들지 않는다. | browser는 localStorage, native는 platform secure storage를 같은 비동기 인터페이스로 사용한다. | [auth.tsx](../apps/web/src/lib/auth.tsx), [secureStorage.ts](../apps/mobile/src/secureStorage.ts) |
| 계정 삭제 | 설정에서 이메일과 현재 비밀번호 또는 fresh Google/email proof를 확인한 뒤 영구 삭제한다. 앱 밖에서도 `/delete-account`에서 절차를 시작할 수 있다. | 이메일 proof는 URL fragment에서 즉시 제거해 메모리에만 두고 올바른 계정 id·email이 맞은 경우에만 modal을 재개한다. | [SettingsPage.tsx](../apps/web/src/pages/SettingsPage.tsx), [AccountDeletionPage.tsx](../apps/web/src/pages/AccountDeletionPage.tsx), [accountDeletionChallenge.ts](../apps/web/src/lib/accountDeletionChallenge.ts) |
| 삭제 생명주기 | 소유 그룹·프로젝트·악보와 개인 데이터를 삭제하고, 공유 감사 참조에는 `Deleted user` tombstone만 남긴다. | 탈퇴 transaction이 score 객체 삭제 outbox를 함께 기록하고 refresh session, 멤버십, 개인 필기·일지·보정을 정리한다. | [auth.py](../apps/server/app/routers/auth.py), [test_account_deletion.py](../apps/server/tests/test_account_deletion.py) |
| 메일 전달 경계 | 인증·reset·탈퇴 메일을 요청 thread 밖에서 전송한다. | 고정 worker 수와 bounded queue, STARTTLS/SSL SMTP adapter를 사용하고 실패 로그에 이메일·서명 URL을 남기지 않는다. | [mailer.py](../apps/server/app/mailer.py), [test_mail_delivery.py](../apps/server/tests/test_mail_delivery.py) |

Google 로그인과 실제 메일 발송은 각각 OAuth client ID와 SMTP 설정이 필요한 **설정 필요**
기능이다.

### 그룹, 프로젝트와 레퍼토리

| 기능 | 사용자에게 보이는 동작 | 구현 내용 | 근거 |
| --- | --- | --- | --- |
| 협업 계층 | 그룹 아래 프로젝트, 프로젝트 아래 레퍼토리를 만들고 이름·작곡가를 수정하거나 삭제한다. | REST CRUD와 DB 관계를 제공하며 삭제되는 하위 악보 객체를 outbox에 함께 기록한다. | [DashboardPage.tsx](../apps/web/src/pages/DashboardPage.tsx), [groups.py](../apps/server/app/routers/groups.py), [repertoire.py](../apps/server/app/routers/repertoire.py) |
| 역할 | owner, leader, member를 구분한다. owner는 그룹·멤버, leader 이상은 프로젝트·레퍼토리·악보·템포맵·세션을 관리한다. | 공용 access helper를 모든 서버 route에서 사용하고 UI도 `/access`와 `myRole`로 관리 조작을 선제 제한한다. | [access.py](../apps/server/app/access.py), [DashboardPage.tsx](../apps/web/src/pages/DashboardPage.tsx) |
| 멤버 초대·관리 | owner가 가입·이메일 검증을 마친 사용자 이메일로 초대하고 leader/member 역할을 변경하거나 내보낸다. owner 자신은 변경·제거할 수 없다. | email 정규화와 중복 membership, verified/active 상태를 서버에서 검증한다. | [DashboardPage.tsx](../apps/web/src/pages/DashboardPage.tsx), [groups.py](../apps/server/app/routers/groups.py) |
| 부분 실패 workspace | 일부 그룹의 멤버·프로젝트·레퍼토리 요청이 실패해도 성공한 항목은 유지하고 누락 영역 재시도를 제공한다. | `/groups`만 root 권위 요청으로 두고 leaf 요청을 최대 6개 동시 실행해 `allSettled` 결과를 조립한다. | [workspace.ts](../apps/web/src/lib/workspace.ts), [workspace.test.ts](../apps/web/src/lib/workspace.test.ts) |
| 비로그인 프로젝트 안내 | 로컬 템포맵과 로컬 연습은 유지하면서 로그인 시 열리는 공유 기능을 별도 CTA로 설명한다. | 인증 여부에 따라 remote workspace를 요청하지 않고 local IndexedDB 목록을 표시한다. | [DashboardPage.tsx](../apps/web/src/pages/DashboardPage.tsx) |

## 8. 오프라인, PWA와 모바일

### 오프라인·PWA

| 기능 | 사용자에게 보이는 동작 | 구현 내용 | 근거 |
| --- | --- | --- | --- |
| 로컬 연습 데이터 | 비로그인 템포맵·악보·마디맵·필기·보정을 기기에 보존한다. | IndexedDB schema와 practice localStorage를 사용하며 서버 없이 CRUD할 수 있다. | [localDb.ts](../apps/web/src/lib/localDb.ts), [PracticePage.tsx](../apps/web/src/pages/PracticePage.tsx) |
| 계정별 remote snapshot | 마지막 성공한 템포맵·악보·마디맵·필기·연습일지를 `userId`별로 분리한다. | IndexedDB v3 복합 키를 사용하고 소유자를 알 수 없는 v1/v2 원격 행은 migration에서 폐기한다. | [localDb.ts](../apps/web/src/lib/localDb.ts), [localDb.test.ts](../apps/web/src/test/localDb.test.ts) |
| 보수적 fallback | 실제 network failure에서만 snapshot을 읽고 편집은 잠근다. | 권한·인증·404·409·422·5xx를 cache hit로 숨기지 않는 화면별 분기를 둔다. | [EditorPage.tsx](../apps/web/src/pages/EditorPage.tsx), [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [PracticePage.tsx](../apps/web/src/pages/PracticePage.tsx) |
| 설치형 PWA | 고정 app id/scope/start URL, 한국어 metadata, 일반·maskable icon, Apple touch icon으로 설치한다. | Vite PWA manifest와 Workbox precache/runtime cache를 생성한다. PDF.js·PDF worker·OSMD를 설치 시 확보해 오프라인에서 처음 여는 파일도 그린다. 공개 이미지·글꼴은 필요할 때 캐시한다. | [vite.config.ts](../apps/web/vite.config.ts), [public](../apps/web/public) |
| 인증 API 비캐시 | Service Worker와 nginx가 `/api/*` 응답을 저장하지 않는다. | navigation fallback denylist와 origin/path runtime filter, nginx `no-store` 정책을 함께 둔다. | [vite.config.ts](../apps/web/vite.config.ts), [nginx.conf](../nginx/nginx.conf) |
| 구형 PWA 안전 이행 | 앱을 보여주기 전에 과거 `fmr-api` 캐시를 삭제하고 안전 generation worker의 제어권과 구형 worker 종료를 확인한다. 증명할 수 없으면 시작을 중단하고 재시도 화면만 보인다. | 교체 전·후 두 번 민감 cache 부재를 확인하는 fail-closed bootstrap을 사용한다. | [pwaCache.ts](../apps/web/src/lib/pwaCache.ts), [main.tsx](../apps/web/src/main.tsx), [pwa-upgrade.pwa.ts](../e2e/pwa-upgrade.pwa.ts) |
| 테마·저장 공간 | 모바일 `더보기`나 폭 840px 이상 topbar의 해/달 버튼에서 다크/라이트를 즉시 바꾸고 설정 화면에서도 같은 값을 선택한다. 메트로놈 기본값, 시각 오프셋, 브라우저 저장 공간 사용량도 설정한다. | `data-theme`, 고정 하단 UI, theme-color, native SystemBars와 localStorage를 함께 갱신하고 Storage Estimate 미지원·오류를 구분한다. | [AppShell.tsx](../apps/web/src/components/AppShell.tsx), [SettingsPage.tsx](../apps/web/src/pages/SettingsPage.tsx), [theme.ts](../apps/web/src/lib/theme.ts) |

### Capacitor 모바일 경계

| 기능 | 사용자에게 보이는 동작 | 구현 내용 | 근거 |
| --- | --- | --- | --- |
| iOS·Android shell | 같은 React 앱이 iOS·Android 네이티브 프로젝트에서 실행된다. | Capacitor 8 프로젝트와 mobile 전용 상대 base 빌드, 동기화 후 참조 자산 검증 script가 있다. | [capacitor.config.ts](../apps/mobile/capacitor.config.ts), [package.json](../apps/mobile/package.json), [verify-web-assets.mjs](../apps/mobile/scripts/verify-web-assets.mjs) |
| 웹·API 원점 분리 | WebView local origin에서는 상대 UI 자산을 쓰되 REST/WS는 운영 `https://bonifacio.work`로 연결한다. | Vite mobile mode와 path helper가 UI base와 server origin을 별도 계산한다. | [vite.config.ts](../apps/web/vite.config.ts), [paths.ts](../apps/web/src/lib/paths.ts) |
| 네이티브 보안 저장 | native 인증 envelope는 WebView localStorage가 아니라 iOS Keychain 또는 Android Keystore 보호 저장소에 둔다. | 공용 TypeScript plugin contract와 Swift/Java 구현이 있으며 Android backup·data extraction을 차단한다. | [secureStorage.ts](../apps/mobile/src/secureStorage.ts), [SecureStoragePlugin.swift](../apps/mobile/ios/App/App/SecureStoragePlugin.swift), [SecureStoragePlugin.java](../apps/mobile/android/app/src/main/java/work/bonifacio/feelmyrythm/SecureStoragePlugin.java) |
| 딥 링크 | custom URL과 제한된 HTTPS 링크로 방, 가입 완료, reset, 탈퇴 proof 화면을 연다. | 허용 host·정확한 route·fragment key를 allowlist하고 query, 복수 credential, 신뢰하지 않는 origin을 거부한다. | [deepLink.ts](../apps/mobile/src/deepLink.ts), [deepLink.test.ts](../apps/mobile/src/deepLink.test.ts) |
| 네이티브 저지연 오디오 | 재생을 시작하면 WebView가 중단돼도 전체 클릭 타임라인이 네이티브 오디오 clock에서 계속된다. | iOS는 AVAudioEngine queue와 playback session을, Android는 Oboe low-latency stream과 mediaPlayback foreground service를 사용한다. 정지·교체·자연 종료를 공용 adapter로 되돌린다. | [nativeAudio.ts](../apps/mobile/src/nativeAudio.ts), [NativeAudioPlugin.swift](../apps/mobile/ios/App/App/NativeAudioPlugin.swift), [NativeAudioPlugin.java](../apps/mobile/android/app/src/main/java/work/bonifacio/feelmyrythm/NativeAudioPlugin.java) |
| 네이티브 기능 bridge | 재생 중 Keep Awake, 박별 햅틱, 테마별 system bar, cold/live deep link를 웹 코드가 한 인터페이스로 호출한다. | 플랫폼 지원 실패가 웹 UI 전체를 막지 않도록 best-effort 경계를 둔다. | [nativeBridge.ts](../apps/mobile/src/nativeBridge.ts) |
| 서명 빌드 진입점 | 환경변수가 없으면 실패하는 iOS archive와 Android App Bundle script를 제공한다. | signing asset과 password를 저장소 밖에 두고 플랫폼별 검증 뒤 sync/build한다. | [archive-ios.sh](../apps/mobile/scripts/archive-ios.sh), [verify-android-signing.mjs](../apps/mobile/scripts/verify-android-signing.mjs), [README.md](../apps/mobile/README.md) |

네이티브 shell과 빌드 경계는 구현됐지만 서명 archive 설치, Universal/App Link 검증,
무음·잠금·백그라운드 동작은 **외부 검증 필요** 항목이다.

## 9. 반응형 UX와 접근성

| 기능 | 구현된 동작 | 근거 |
| --- | --- | --- |
| 폭·높이 적응 | 256px 유효 폭부터 2560px 초광폭, 짧은 가로 화면, safe area와 `dvh`에 맞춰 1열·rail·sidebar 구조를 전환한다. 긴 화면의 메트로놈은 박 원·진행 바를 키우되 표시 묶음 내부의 과도한 빈 공간을 없애고, compact stage는 내용 높이보다 작아지지 않는다. | [RESPONSIVE_UX.md](./RESPONSIVE_UX.md), [index.css](../apps/web/src/index.css), [responsive.spec.ts](../e2e/responsive.spec.ts) |
| 모바일 내비게이션 | 폭 839px 이하에서는 topbar를 제거하고 메트로놈·악보·앙상블·연습·더보기의 하단 내비게이션을 제공한다. 더보기에는 Bonifacio 복귀·테마·설정·계정/로그인·managed SSO 운영 안내와 편집기·튜너·프로젝트·보정을 둔다. 본문 상단 safe area와 별도 하단 nav row는 유지한다. 840px 이상은 topbar를 유지한다. | [AppShell.tsx](../apps/web/src/components/AppShell.tsx) |
| 포트폴리오 복귀 | 브라우저의 데스크톱 topbar와 모바일 `더보기`에서 같은 탭의 Bonifacio 홈으로 돌아간다. lazy route를 불러오는 동안에도 AppShell과 링크를 유지하며, Capacitor 네이티브 shell에서는 외부 웹 링크를 숨긴다. | [AppShell.tsx](../apps/web/src/components/AppShell.tsx), [AppShell.test.tsx](../apps/web/src/components/AppShell.test.tsx) |
| 터치 타깃과 overflow | 핵심 조작은 최소 44px, `any-pointer: coarse`의 공용 input/select와 핵심 타깃은 48px이다. 문서 전체 가로 overflow는 허용하지 않고 넓은 편집 영역만 자체 스크롤한다. | [primitives.css](../packages/ui/src/primitives.css), [responsive.spec.ts](../e2e/responsive.spec.ts) |
| 대비와 원거리 판독 | 다크·라이트의 primary/secondary/muted text는 실제 background/surface/surface-raised 조합, accent는 background/surface 조합에서 4.5:1 이상이다. 입력·보조 버튼·비활성 박 윤곽은 인접 surface 대비, 고정 진행 track은 background 대비 3:1 이상이다. Micro 하단 탭은 11px 이상을 유지한다. | [tokens.css](../packages/ui/src/tokens.css), [primitives.css](../packages/ui/src/primitives.css), [ux-accessibility.spec.ts](../e2e/ux-accessibility.spec.ts) |
| 키보드 위젯 | 테마·튜너는 radiogroup, 악보 파트는 tablist, 편집기는 native table, dialog는 focus trap을 사용한다. 화살표/Home/End/Escape 경로를 제공한다. | [primitives.tsx](../packages/ui/src/primitives.tsx), [ux-accessibility.spec.ts](../e2e/ux-accessibility.spec.ts) |
| 포커스·스크롤 | skip link를 제공하고 새 route의 `h1`으로 초점을 옮긴다. history POP은 entry별 본문 scroll을 복원하고 모바일 더보기 dialog를 닫는다. | [AppShell.tsx](../apps/web/src/components/AppShell.tsx), [AppShell.test.tsx](../apps/web/src/components/AppShell.test.tsx), [navigation.spec.ts](../e2e/navigation.spec.ts) |
| 상태 전달 | loading은 status/`aria-busy`, 오류는 alert와 재시도, 동적 값은 필요한 범위에 `aria-live`를 사용한다. 색 외에 text·icon·badge로 상태를 구분한다. | [PageHeader.tsx](../apps/web/src/components/PageHeader.tsx), [primitives.tsx](../packages/ui/src/primitives.tsx), [responsive.spec.ts](../e2e/responsive.spec.ts) |
| 펜·멀티포인터 안전 | 악보 매핑·펜 입력은 capture한 하나의 `pointerId`만 처리하고 `pointercancel`에서 초안을 버린다. | [ScoresPage.tsx](../apps/web/src/pages/ScoresPage.tsx), [scores.spec.ts](../e2e/scores.spec.ts) |
| 사용자 모션·테마 | fullscreen의 재생 배경은 마디당 한 번인 다운비트와 연속 상태인 예비박에만 낮은 채도로 반응한다. 모바일 일반 메트로놈은 이 radial 반응 대신 메뉴를 제외한 앱 영역의 가장 낮은 배경 레이어에서 진행 채움을 사용하며 일반박별 flash는 만들지 않는다. `prefers-reduced-motion`에서는 배경 반응과 연속 진행 채움을 끄되 현재 박 번호·기본 bar의 고정 track·기능 박 원은 유지한다. 다크·라이트는 본문뿐 아니라 고정 하단 UI, browser/PWA chrome과 native SystemBars까지 같은 상태로 맞춘다. | [index.css](../apps/web/src/index.css), [tokens.css](../packages/ui/src/tokens.css), [theme.ts](../apps/web/src/lib/theme.ts) |

## 10. 백엔드, 저장소와 데이터 무결성

| 기능 | 구현 내용 | 근거 |
| --- | --- | --- |
| REST 계약 | FastAPI Pydantic schema가 camelCase JSON/OpenAPI의 단일 원본이고 TypeScript client 타입을 생성한다. | [schemas.py](../apps/server/app/schemas.py), [export_openapi.py](../apps/server/scripts/export_openapi.py), [openapi.ts](../packages/protocol/src/openapi.ts) |
| DB와 migration | SQLAlchemy 2 모델과 Alembic migration을 사용한다. 개발·test는 SQLite를 쓸 수 있고 운영·CI migration은 PostgreSQL을 대상으로 한다. | [models.py](../apps/server/app/models.py), [alembic](../apps/server/alembic), [test_postgres_migration.py](../apps/server/tests/test_postgres_migration.py) |
| 권한 경계 | 그룹 역할과 객체 소유 관계를 공통 helper에서 검사하고 존재하지 않음과 접근 불가를 안전하게 처리한다. | [access.py](../apps/server/app/access.py), [test_permissions_revision.py](../apps/server/tests/test_permissions_revision.py) |
| revision·원자성 | 템포맵, MeasureMap, annotation은 `expectedRevision`으로 낙관적 동시성을 적용한다. Score metadata+MeasureMap은 한 transaction으로 저장한다. | [repertoire.py](../apps/server/app/routers/repertoire.py), [scores.py](../apps/server/app/routers/scores.py) |
| 로컬·S3 객체 저장 | 개발/test와 현재 단일 서버 managed-local SSO 운영에서는 external local volume과 서명된 local upload URL을 쓴다. 다중 서버·off-host object storage가 필요해 standard/S3를 선택하면 presigned staging upload와 download URL을 사용한다. 두 backend 모두 같은 DB object key 계약을 쓴다. | [storage.py](../apps/server/app/storage.py), [config.py](../apps/server/app/config.py), [docker-compose.prod.yml](../docker-compose.prod.yml) |
| DB 파일 관리 계약 | `Score`가 filename/content type/size/final·staging key/pending·ready 상태를 보관하고 `StorageDeletionJob`이 lease·retry 가능한 삭제 outbox를 맡는다. Host/container 절대 경로는 DB에 저장하지 않는다. | [models.py](../apps/server/app/models.py), [storage_lifecycle.py](../apps/server/app/storage_lifecycle.py) |
| durable 객체 삭제 | Score·레퍼토리·프로젝트·그룹·계정 삭제 transaction이 객체 키를 outbox에 기록하고 worker가 lease·멱등 삭제·지수 backoff로 계속 재시도한다. | [storage_lifecycle.py](../apps/server/app/storage_lifecycle.py), [storage_cleanup.py](../apps/server/app/routers/storage_cleanup.py), [test_storage_lifecycle.py](../apps/server/tests/test_storage_lifecycle.py) |
| 미완료 업로드 회수 | 만료 pending upload와 staging 객체를 reaper가 회수하며 late upload guard가 삭제 뒤 늦게 도착한 객체도 다시 제거한다. | [storage_lifecycle.py](../apps/server/app/storage_lifecycle.py), [test_storage_lifecycle.py](../apps/server/tests/test_storage_lifecycle.py) |
| 실시간 프로토콜 | 첫 frame의 access-token `JOIN_ROOM`, PING/PONG, READY, START/STOP/SEEK와 typed server envelope를 제공한다. | [ws.py](../apps/server/app/ws.py), [schemas.py](../apps/server/app/schemas.py), [test_websocket.py](../apps/server/tests/test_websocket.py) |
| 서버 생명주기 | 앱 시작·종료 때 DB, bounded mail workers, storage lifecycle worker, room manager를 순서대로 시작하고 정리한다. | [main.py](../apps/server/app/main.py) |
| 운영 fail-fast | production에서 storage worker, JWT·웹 URL 등 공통 설정을 검사한다. 선택한 S3 backend는 bucket/region을, 앱이 local account email workflow를 소유할 때만 SMTP를 요구하며 SSO mode에서는 app SMTP를 거부한다. | [config.py](../apps/server/app/config.py), [production_preflight.py](../apps/server/scripts/production_preflight.py) |
| 중앙 계정·로컬 저장 운영 | `managed_local_sso` production은 external persistent local volume을 유지하고 public email/local credential workflow를 닫는다. 중앙 SSO subject를 우선 연결하고 unique email legacy owner를 한 번 link하거나 새 verified app user를 storage profile과 무관하게 provision하며 충돌은 409로 닫는다. 웹은 같은 tab bootstrap을 single-flight로 실행하고 저장된 app session을 현재 edge subject 아래 먼저 검증해 재사용한다. 권위 있는 부팅·일반 API refresh 거부에만 blocking exchange하며 transient 실패는 session을 보존한다. 모든 bearer HTTP·refresh·logout과 room·annotation WebSocket join은 subject와 앱별 edge secret을 재검증한다. | [auth.tsx](../apps/web/src/lib/auth.tsx), [auth.py](../apps/server/app/routers/auth.py), [sso.py](../apps/server/app/sso.py), [TemporaryOperationsNotice.tsx](../apps/web/src/components/TemporaryOperationsNotice.tsx) |

## 11. 빌드, 배포와 자동 검증

| 기능 | 구현 내용 | 근거 |
| --- | --- | --- |
| monorepo 게이트 | Prettier, ESLint, TypeScript, Vitest, Ruff, mypy, pytest, audio-quality test와 production build를 한 명령으로 실행한다. | [package.json](../package.json), [vitest.workspace.ts](../vitest.workspace.ts) |
| 계약 재생성 검증 | 서버 OpenAPI와 생성된 TypeScript 타입을 다시 만든 뒤 git diff로 불일치를 실패시킨다. | [package.json](../package.json), [ci.yml](../.github/workflows/ci.yml) |
| 브라우저 E2E | navigation, 템포맵 충돌·오프라인, 동기 세션, 악보·필기와 접근성을 검사한다. 반응형 기본 matrix는 52개 viewport × 12개 주요 route이며 fullscreen·coarse pointer·200% 확대·테마 대비를 별도 검증한다. | [e2e](../e2e), [playwright.config.ts](../playwright.config.ts) |
| 실제 PWA upgrade E2E | 구형 worker와 `fmr-api` cache를 만든 뒤 새 worker 교체 도중의 마지막 write까지 제거되는지 별도 브라우저 server로 검사한다. | [pwa-upgrade.pwa.ts](../e2e/pwa-upgrade.pwa.ts), [pwa.config.ts](../e2e/pwa.config.ts) |
| PostgreSQL migration smoke | pinned PostgreSQL service에 Alembic upgrade를 적용하고 실제 DB에서 두 storage worker가 outbox batch를 중복 없이 claim하는지 검사한다. | [ci.yml](../.github/workflows/ci.yml), [test_postgres_migration.py](../apps/server/tests/test_postgres_migration.py) |
| 오디오 품질 분석 | 30분 click recording과 여러 기기 recording에서 간격, drift, 누락·중복, 기기 간 오차를 계산하는 도구와 test fixture가 있다. | [audio_quality](../scripts/audio_quality), [README.md](../scripts/audio_quality/README.md) |
| immutable ARM64 이미지 | 검증 성공한 `main`의 정확한 40자 SHA로 server/web ARM64 이미지를 만들고 그 태그를 실행해 migration, health, non-root, nginx SPA·header·API proxy를 smoke한 뒤 GHCR에 push한다. | [deploy.yml](../.github/workflows/deploy.yml), [smoke-runtime-images.sh](../.github/scripts/smoke-runtime-images.sh) |
| 제한 배포 | RPi에는 소스를 보내 빌드하지 않고 forced-command SSH로 `deploy feelmyrythm <sha>`만 요청한다. publish와 deploy job 권한도 분리한다. | [deploy.yml](../.github/workflows/deploy.yml), [docker-compose.prod.yml](../docker-compose.prod.yml) |
| 운영 container 경계 | server는 non-root, read-only root filesystem과 `/tmp` tmpfs로 실행하며 앱 stack이 공용 `cksDB`를 생성·재시작·삭제하지 않는다. | [Dockerfile](../apps/server/Dockerfile), [docker-compose.prod.yml](../docker-compose.prod.yml) |

## 12. 아직 “완료 기능”으로 세지 않는 경계

| 항목 | 상태 | 현재 제공되는 것 | 완료 판정에 필요한 것 |
| --- | --- | --- | --- |
| iOS 무음 스위치·잠금·백그라운드 오디오 | 외부 검증 필요 | AVAudioEngine 전체-timeline queue, playback session/background mode, interruption resume, Keep Awake | 서명된 실제 iPhone에서 무음·잠금·전화/오디오 인터럽트 장시간 측정 |
| Android 백그라운드·제조사 절전 | 외부 검증 필요 | Oboe low-latency stream, mediaPlayback foreground service/audio focus/notification stop, Keep Awake | 서명된 실제 Android 기기와 제조사별 절전 상태 검증 |
| 기기 간 ±10ms 동기 기준 | 외부 검증 필요 | 시계 estimator, server anchor, calibration, 파형 분석 도구 | 2–3대 실제 기기의 동시 녹음 파형과 장시간 drift 측정 |
| Universal Links·Android App Links | 외부 검증 필요 | 제한된 associated-domain/intent-filter·URL parser, signed identity 기반 association generator와 public preflight | 운영 게시 후 실제 설치 기기 검증 |
| 스토어 archive·제출 | 외부 검증 필요 | signing 값을 요구하는 archive/bundle script와 개인정보·탈퇴 공개 화면 | 실제 인증서·provisioning·keystore, 설치·스토어 심사 |
| local-auth SMTP·Google OAuth 운영 | 조건부 설정 / 외부 검증 필요 | provider adapter, token 검증, bounded queue, TLS/auth 및 opt-in delivery preflight | SSO가 아닌 local account profile을 선택할 때만 실제 client ID·도메인·SMTP quota/반송/전달률 및 abuse 정책 |
| 선택적 S3 운영 | 조건부 설정 / 외부 검증 필요 | S3 backend/outbox, CORS·lifecycle/canary preflight | 다중 서버·off-host object storage를 선택할 때 실제 bucket policy와 이관 검증 |
| 서버 local-volume 복구 | 권장 / 현재 비차단 | external named volume, backend-neutral DB key와 durable deletion outbox | 데이터 보존을 약속하기 전에 DB와 같은 시점의 off-host backup·restore·key/size/hash 대조 실연 |
| 공용 cksDB·RPi 배포 | 설정 필요 / 외부 검증 필요 | Alembic-head 검사, immutable deploy workflow, 제한 SSH 배포 | 실제 DB backup/restore, forced deploy와 rollback rehearsal |
| Audiveris OMR 운영 | 선택 기능 / 외부 검증 필요 | persistent bounded OMR job, revision 고정, preview·명시적 저장 | 기능을 켤 때 ARM64 실행 환경·version/license·resource limit·실제 악보 정확도 검증 |
| CDN/IP abuse 제한 | 의도적 외부 경계 | 앱 내부 cooldown, dummy bcrypt, bounded verifier | trusted proxy/CDN에서 IP rate limit, CAPTCHA와 provider quota 설정 |
| production mobile SSO 로그인 | 미구현 / 출시 차단 | browser SSO와 local-auth mobile build를 fail-closed로 구분 | system browser 중앙 session → 일회용 app credential → native callback/secure session 교환을 구현하고 실제 설치 앱에서 검증 |
| native Google/Apple 로그인 | 의도적 비범위 | Google web SDK를 WebView에서 숨김 | 제3자 native 로그인이 필요하면 스토어 정책과 native SDK를 별도 설계·구현 |
| 서버의 beat 스트리밍 | 의도적 비범위 | revision·anchor·서버 시각만 합의 | 추가 구현 대상이 아니라 결정론적 로컬 전개를 지키기 위한 설계 원칙 |
| 원격 snapshot 오프라인 편집·자동 merge | 의도적 비범위 | 검증된 마지막 응답의 읽기 전용 fallback | 명시적 충돌·동기화 모델을 새로 설계하기 전에는 쓰기를 허용하지 않음 |
| RPi 소스 빌드·별도 운영 DB 생성 | 의도적 비범위 | smoke한 immutable image와 외부 `cksDB` 연결 | 운영 안전 경계를 깨므로 배포 경로에서 제공하지 않음 |

이 표의 외부 검증 항목은 관련 선언이나 도구가 없다는 뜻이 아니다. 저장소 안에서 증명할 수
있는 범위까지는 구현돼 있지만, 실제 기기·계정·인프라를 사용하지 않은 상태에서 성능과 운영
완료를 선언하지 않는다는 뜻이다.

### 넓은 화면 작업 공간

폭·높이가 각각 600px 이상이거나 폭이 840px 이상이면 메트로놈의 박자·시작 마디·강세·볼륨·예비박을 상시 표시한다. 1000px부터 재생 카드와 설정이 좌우로 나뉜다. 글자가 있는 48px 재생 버튼과 ±1/±5·직접 탭 조작을 제공하며 폰의 큰 박 번호·탭 입력판·집중 화면은 유지한다. 연습일지는 넓은 작성란과 기록을, 설정은 테마/저장 공간과 기본값을 1000px부터 두 열로 배치한다.
