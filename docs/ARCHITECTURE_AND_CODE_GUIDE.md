# FeelMyRythm 아키텍처와 코드 읽기 가이드

**코드를 읽는 출발점 · [DashboardPage.createGroup 따라가기](#create-group-walkthrough)**

파일 이름을 먼저 외우기보다, **그룹 하나를 만드는 동작**을 따라 화면 → HTTP 요청 → 서버 → DB → 화면 순서로 읽어 보세요. 아래의 전체 구조 설명과 함께 볼 수 있도록 실제 호출 위치를 연결했습니다.

| 지금 알고 싶은 것 | 바로 읽을 곳 |
| --- | --- |
| 어떤 파일부터 열어야 하나요? | [파일별 역할과 읽는 순서](#create-group-files) |
| 버튼을 누르면 어떤 순서로 동작하나요? | [그룹 생성 16단계](#create-group-walkthrough) |
| 저장했는데 화면에 안 보이거나 요청이 실패하면요? | [실패 경로와 리뷰 질문](#create-group-failures) |

---

> 메트로놈에서 아래의 모바일/폰 레이아웃은 폭 599px 이하 또는 600–839px·높이 599px 이하를 뜻한다. 그 밖의 패드·데스크톱은 상시 설정을 가진 작업 공간을 사용한다. AppShell의 내비게이션 기준은 별도 840px이다.

> 대상: 이 저장소를 처음 열어 구조, 실행 경로, 핵심 불변 조건과 변경 지점을 빠르게 파악하려는 개발자

함께 읽을 문서:

- 구현된 사용자 기능: [FEATURES.md](FEATURES.md)
- 최종 사용자 조작법: [USER_GUIDE.md](USER_GUIDE.md)
- 구현 과정의 실패와 교훈: [IMPLEMENTATION_RETROSPECTIVE.md](IMPLEMENTATION_RETROSPECTIVE.md)
- 도메인 설계 원본: [DESIGN.md](DESIGN.md)
- 화면·반응형 계약: [UI_DESIGN.md](UI_DESIGN.md), [RESPONSIVE_UX.md](RESPONSIVE_UX.md)
- 에이전트·브랜치·운영 불변 조건: [AGENTS.md](../AGENTS.md)

## SwiftUI 실행 경로

[Apple 앱](../apps/apple/README.md)은 `FeelMyRythmApp`에서 `Studio` 한 개를 만들고 `Workspace`가 여덟 화면을 전환한다. `Timeline.swift`는 자유 연습 주기와 곡 재생 순서를 준비한다. 곡은 앱에 포함한 순수 코어 함수를 JavaScriptCore에서 호출해 웹과 마디 순서를 맞춘다. `Playback.swift`는 두 앱이 함께 사용하는 Swift 클릭 큐와 렌더러에 예약 시각을 넘긴다. `Ensemble.swift`는 근거리 합주의 참여 승인·시계·연주 버전을 관리한다.

`Studio`는 보관함에서 곡 재생에 성공하면 메트로놈으로 전환하고, 그 화면에서 정지·완주 시 보관함으로 돌아간다. 악보 재생과 독립 구간 연습은 화면을 바꾸지 않는다. `MetronomeSettings`와 `PieceEditor`가 `SectionEditor`를 공유한다. 선택 필드인 `Library.pattern`에 구간·예비박·사용 여부를 저장하며 기존 보관함에는 기본 모드를 적용한다.

`Clock/bridge.ts`는 각 박과 예비박에 실제 박 수와 원곡 박자표의 분자·분모를 따로 전달한다. `ScoreClock`은 이를 `Pulse`에 담고 `RoomTimeline`도 재시작과 늦은 합류에서 보존한다. `Metronome.swift`가 메트로놈의 더보기 메뉴와 재생 전환을 담당한다. `BeatDisplay.swift`는 한 프레임에 한 번 읽은 호스트 시각과 재생 계획에서 박 번호, 속도, 진행률을 구한다. `TempoDial.swift`가 눈금 회전과 숫자 끌기를 구분한다. 다이얼 확장률은 불투명도를 계산하기 전에 `Double`로 변환하며 화면 좌표와 선 굵기 계산은 `CGFloat`로 통일한다. `TempoDialScale`은 200 BPM에서 이어지는 두 구간의 각도와 속도를 양방향으로 변환한다. 조절점과 입력이 같은 변환을 사용하며 Mac의 스크롤은 다이얼이 열려 있을 때만 받는다. 3초 대기는 다이얼을 닫을 때만 쓰며 클릭 예약에는 관여하지 않는다.

`MetronomeStage`는 재생·정지 버튼의 길게 누르기와 화면 읽기 동작으로 탭 입력판을 열고, 이때 손을 떼도 재생 상태를 바꾸지 않는다. `TapTempoPad`는 버튼을 누른 시각을 기록하고 정상적으로 입력을 마칠 때만 `Studio.tap(at:)`에 전달한다. 키보드 단축키도 같은 측정과 편집 가능 여부를 사용한다. `Timeline.swift`의 `TapTempo`는 평균 속도를 구하는 최근 7개 표본과 화면에 표시할 전체 입력 횟수를 따로 관리한다.

`Library.swift`는 Application Support에 JSON과 PDF를 분리해 보관한다. `SheetRenderer.swift`가 PDFKit으로 표시와 필기 사본을 만들고, `InkInput.swift`가 UIKit 터치 한 개의 수명을 관리한다. SwiftUI 앱은 웹 번들이나 Capacitor 브리지를 로드하지 않는다.

운영 앱의 CentralSession은 WebKit의 독립 세션을 로그인과 네트워크에 사용한다. AppleSession이 앱 토큰과 갱신을 관리하고 AppleWireSocket이 실시간 연결을 제공한다. CloudBook과 CloudView가 그룹부터 곡까지 탐색하며 SharedMaterialsStore에서 악보·필기·일지·할 일을 처리한다. ServerRoom은 방의 고정 버전과 서버 시각을 RoomTimeline으로 변환해 Studio에 넘긴다.

## 1. 먼저 잡아야 할 정신 모델

FeelMyRythm은 “서버가 매 박자를 전송하는 앱”이 아니다. 서버는 **동일한 템포맵 revision, 시작 마디·pass, 절대 서버 시작 시각**에만 합의한다. 각 기기는 같은 템포맵을 결정론적으로 전개하고 자기 오디오 클럭에 클릭을 예약한다.

이 구분이 코드 전체를 설명한다.

1. [`packages/core`](../packages/core/src/index.ts)는 템포맵을 검증하고 연주 순서로 전개한다.
2. [`packages/audio`](../packages/audio/src/index.ts)는 전개된 타임라인을 Web Audio 클럭에 예약한다.
3. [`apps/server`](../apps/server/app/main.py)는 계정·공유 데이터·revision과 WS 시각 합의를 관리한다.
4. [`apps/web`](../apps/web/src/App.tsx)은 이 세 경계를 조합해 화면과 오프라인 동작을 제공한다.
5. [`apps/mobile`](../apps/mobile/src/nativeBridge.ts)은 같은 웹 앱에 네이티브 보안 저장소·딥링크·절전 방지·햅틱을 연결한다.

## 2. 시스템 한눈에 보기

```mermaid
flowchart LR
  User["연주자·리더"]

  subgraph Client["클라이언트"]
    Web["React 웹·PWA"]
    Mobile["Capacitor iOS·Android"]
    Core["packages/core\n템포맵·시계·보정"]
    Audio["packages/audio\nWeb Audio·튜너"]
    UI["packages/ui\n토큰·공용 UI"]
    IDB["IndexedDB v6\n로컬·사용자별 snapshot"]
  end

  subgraph Edge["운영 진입점"]
    Nginx["nginx\n/feelmyrythm prefix"]
  end

  subgraph Backend["서버"]
    API["FastAPI REST"]
    WS["FastAPI WebSocket"]
    Worker["메일·스토리지 lifecycle worker"]
  end

  PG[("PostgreSQL\ncksDB의 전용 DB")]
  S3[("객체 저장소\nexternal local volume / 선택적 S3")]
  SMTP["조건부 앱 SMTP"]

  User --> Web
  User --> Mobile
  Web --> Core
  Web --> Audio
  Web --> UI
  Web <--> IDB
  Mobile --> Web
  Web --> Nginx
  Mobile --> Nginx
  Nginx --> API
  Nginx --> WS
  API --> PG
  WS --> PG
  API --> Worker
  Worker --> S3
  Worker --> SMTP
```

## 3. 기술 스택

| 영역 | 기술 | 기준 위치 | 역할 |
|---|---|---|---|
| 모노레포 | pnpm workspace 10.34.9, Node.js 22+, TypeScript strict | [`package.json`](../package.json), [`pnpm-workspace.yaml`](../pnpm-workspace.yaml) | 웹·모바일·공용 패키지의 빌드와 검증 |
| 웹 | React 19, React Router 7 data router, Vite 8, Tailwind CSS 4 | [`apps/web`](../apps/web) | 화면, 라우팅, PWA, 오프라인 조합 |
| 공용 UI | Radix Dialog/Toast, lucide-react, CSS 토큰 | [`packages/ui`](../packages/ui/src/index.ts) | 접근 가능한 공용 primitive와 박 시각화 |
| 도메인 코어 | 순수 TypeScript | [`packages/core`](../packages/core/src/index.ts) | 템포맵 검증·전개, locate/seek, 시계·보정 수학 |
| 오디오 | Web Audio API, Worker lookahead, AudioWorklet, YIN | [`packages/audio`](../packages/audio/src/index.ts) | 클릭 예약, transport, 출력 지연 매핑, 튜너 |
| API 타입 | OpenAPI → openapi-typescript | [`apps/server/openapi.json`](../apps/server/openapi.json), [`packages/protocol`](../packages/protocol/src/openapi.ts) | 서버 계약을 웹 TypeScript에서 재사용 |
| 서버 | Python 3.13, FastAPI, Pydantic, SQLAlchemy 2, Alembic | [`apps/server`](../apps/server/app/main.py) | 인증, 그룹·악보·연습 데이터, WS 방, worker |
| 데이터 | PostgreSQL 운영, SQLite 로컬·테스트 | [`db.py`](../apps/server/app/db.py), [`models.py`](../apps/server/app/models.py) | 영속 데이터와 revision·outbox |
| 객체 저장 | 현재 single-server external local volume, 확장 시 선택적 S3 adapter | [`storage.py`](../apps/server/app/storage.py), [`docker-compose.prod.yml`](../docker-compose.prod.yml) | backend-neutral key의 악보 staging/final 객체 |
| 모바일 | Capacitor 8, Swift, Kotlin | [`apps/mobile`](../apps/mobile/README.md) | 웹 번들 래핑, Keychain/Keystore, 딥링크, 햅틱 |
| 엣지·배포 | nginx, Docker/Compose, GHCR ARM64, GitHub Actions | [`nginx.conf`](../nginx/nginx.conf), [`deploy.yml`](../.github/workflows/deploy.yml) | `/feelmyrythm` 라우팅, 이미지 검증·배포 |
| 검증 | Vitest, Testing Library, Playwright, pytest, Ruff, mypy | [`vitest.workspace.ts`](../vitest.workspace.ts), [`playwright.config.ts`](../playwright.config.ts) | 단위·계약·반응형·실브라우저·서버 검증 |

## 4. 실제 시작점과 부팅 순서

### 4.1 프론트엔드 시작점

이 저장소에는 `index.tsx`가 없다. 실제 시작 순서는 다음과 같다.

```text
apps/web/index.html
  → apps/web/src/main.tsx
    → apps/web/src/App.tsx
      → apps/web/src/components/AppShell.tsx
        → apps/web/src/pages/*.tsx
```

| 단계 | 파일·심볼 | 실제 책임 |
| ---: | --- | --- |
| 1 | [`index.html`](../apps/web/index.html) | `#root`에서 시작 안내, 자바스크립트 미지원 안내와 다시 열기 링크를 제공하고 `/src/main.tsx`를 불러온다. 빌드 때 필수 실행 파일의 경로를 문서에 기록한다. |
| 2 | [`main.tsx`의 `bootstrap`](../apps/web/src/main.tsx) | 저장 테마 적용 → React root 생성 → 보안 대기 화면 → 안전한 PWA 전환 확인 → `crypto.randomUUID` 지원 확인 → `App` 동적 import 순서로 실행한다. PWA 인증 cache 안전성을 증명하지 못하면 실제 앱을 mount하지 않는다. |
| 3 | [`App.tsx`의 `createAppRouter`](../apps/web/src/App.tsx) | `AuthProvider`, toast, native deep-link lifecycle, lazy page와 전체 route를 조립하는 composition root다. DOM mount entry는 아니다. |
| 4 | [`AppShell.tsx`의 `AppShell`](../apps/web/src/components/AppShell.tsx) | 폭 840px 이상 topbar·desktop sidebar와 839px 이하의 topbar 없는 mobile bottom navigation·더보기를 제공한다. 모바일 본문 상단 safe area, legal link, route별 focus·scroll 복원과 `<Outlet>`을 유지한다. |
| 5 | [`pages`](../apps/web/src/pages) | route 단위 UI와 화면 state를 소유한다. 인증·로컬·원격 모드 전환도 중앙 guard가 아니라 각 화면에서 처리한다. |

```mermaid
sequenceDiagram
  participant H as index.html
  participant B as main.tsx bootstrap
  participant P as PWA safety boundary
  participant A as App.tsx
  participant S as AppShell
  participant R as Route page

  H->>B: /src/main.tsx 로드
  B->>B: applyStoredTheme
  B->>B: SecurityStartup mount
  B->>P: establishSafePwaRuntime
  alt 안전한 worker와 민감 cache 부재 확인
    P-->>B: success
    B->>B: 필수 브라우저 기능 확인
    B->>A: dynamic import + StrictMode mount
    A->>S: RouterProvider와 provider 조립
    S->>R: Outlet에 lazy page 렌더
  else 전환을 증명하지 못함
    P-->>B: error
    B->>B: fail-closed 재시도 화면 유지
  end
```

저장소 정리·등록 조회·서비스 워커 등록·제어권 인수·구형 워커 종료·본문 import에는 각각 15초 제한을 적용한다. 등록 시간이 초과된 경우 그 작업의 성공을 나중에 받아도 앱을 표시하지 않는다. 여러 창의 정리가 겹치면 `delete()`가 false를 돌려줄 수 있으므로 실제 캐시 목록을 확인한다. 미지원 환경과 새로운 설치의 등록 실패에서 구형 제어권이 없는 것이 확인되면 온라인으로만 실행할 수 있다.

[설정의 파일 검사](../apps/web/src/lib/offlineApp.ts)는 문서의 `fmr-offline-assets`에 기록한 빌드 파일 경로를 이 앱 범위의 Workbox precache에서 찾고, 저장된 index에도 같은 목록이 있는지 확인한다. 합계가 같아도 파일명이 다르거나 제어권이 바뀌었으면 완료로 표시하지 않는다. 이 검사는 저장된 악보·계정 또는 브라우저 재시작 후 보존 여부를 보장하지 않는다. 후속 화면의 import에 실패하면 [App.tsx](../apps/web/src/App.tsx)의 `loadPage`가 같은 주소를 다시 여는 선택지를 제공한다.

중앙 로그인을 사용하는 웹의 [AuthProvider](../apps/web/src/lib/auth.tsx)는 실행 파일이 저장돼 있어도 새 문서가 열릴 때 서버에서 세션을 확인한다. [요청 경계](../apps/web/src/lib/requestTransport.ts)에서 확인한 연결 오류에만 온라인 시작 안내를 표시한다. 새로 열기와 달리 이미 인증한 창의 단순 연결 단절은 재인증을 시작하지 않는다.

`AuthProvider`는 route를 보이기 전에 플랫폼 인증 저장소에서 atomic session envelope를 복구한다. Browser SSO mode에서는 같은 tab의 StrictMode/remount가 공유 single-flight와 generation assertion을 사용한다. 저장된 token으로 `/api/users/me`와 필요 시 refresh를 호출해 현재 edge subject 아래 session을 먼저 검증하고, 성공하면 새 `/api/auth/sso` exchange 없이 재사용한다. 최종 권위 401이면 stale envelope를 제거한 뒤 현재 중앙 identity를 교환하며, 부팅 뒤 일반 API refresh 401도 app을 차단한 상태에서 같은 rebootstrap으로 전환한다. network/5xx/conflict는 기존 확인 가능한 session을 버리지 않고 재시도 화면에 머문다. SSO logout은 refresh revoke와 storage cleanup을 기다리고 3초 timeout에서 abort한 뒤 중앙 logout으로 이동한다. 구형 envelope에 현재 `UserOut` 필드가 없으면 같은 `/api/users/me` 경계에서 갱신한다. Production mobile SSO에는 중앙 browser session을 native app credential로 바꾸는 bridge가 아직 없으므로 signed release를 차단하며, local-auth 개발 build의 email flow로 우회하지 않는다. 브라우저와 네이티브의 저장 방식은 [11장](#11-인증오프라인캐시-경계)에서 설명한다.

### 4.2 백엔드 시작점

Spring Boot의 `MainApplication.java`에 해당하는 공개 ASGI 시작점은 [`apps/server/app/main.py`](../apps/server/app/main.py)의 `app = create_app()`이다.

| 단계 | 파일·심볼 | 실제 책임 |
| ---: | --- | --- |
| 1 | [`config.py`의 `load_settings`](../apps/server/app/config.py) | `FMR_` 환경변수와 `.env`를 Pydantic `Settings`로 파싱하고 운영 환경을 fail-fast 검증한다. |
| 2 | [`main.py`의 `create_app`](../apps/server/app/main.py) | FastAPI 객체, CORS, REST/WS router, health endpoint와 OpenAPI의 WS schema를 등록한다. |
| 3 | `create_app` 내부 `lifespan` | 실제 server startup에서 DB, mail queue, storage adapter·lifecycle worker, password/Google verifier, `RoomManager`를 만들고 `app.state`에 주입한다. |
| 4 | [`routers`](../apps/server/app/routers)와 [`ws.py`](../apps/server/app/ws.py) | HTTP·WebSocket 요청을 wire schema → 권한 → transaction/domain 처리로 연결한다. |
| 5 | lifespan shutdown | RoomManager → storage worker → mail queue drain → DB dispose 순서로 정리한다. |

```mermaid
flowchart TD
  Import["uvicorn이 app.main:app import"] --> Factory["app = create_app()"]
  Factory --> Settings["load_settings + production validation"]
  Factory --> Routes["CORS + REST/WS router + OpenAPI"]
  Routes --> Startup["FastAPI lifespan startup"]
  Startup --> DB["Database/session factory"]
  Startup --> Mail["MailDeliveryManager"]
  Startup --> Storage["StorageLifecycleWorker"]
  Startup --> Rooms["RoomManager"]
  DB --> Serve["요청 수신"]
  Mail --> Serve
  Storage --> Serve
  Rooms --> Serve
```

실행 방식은 환경에 따라 다르다.

- 로컬 checkout: `PORTFOLIO_AUTH_MODE=local scripts/portfolio-auth-mode.sh exec -- uv run --project apps/server uvicorn app.main:app --app-dir apps/server --reload`
- development image: [`Dockerfile`](../apps/server/Dockerfile)의 `development` target이 reload Uvicorn을 실행한다.
- production image: 같은 Dockerfile의 final target이 `/etc/portfolio-auth-build`의 immutable build branch/mode와 runtime canonical 계약을 공통 resolver와 server `Settings`에서 각각 대조하고, `load_settings()` 검증 뒤 `alembic upgrade head`와 `exec uvicorn app.main:app`을 순서대로 실행한다. 설정 또는 migration이 실패하면 API를 시작하지 않는다.

`create_app()` 호출만으로 DB 연결과 worker loop가 시작되는 것은 아니다. 이들은 ASGI lifespan startup 때 만들어진다. 따라서 app factory를 쓰는 테스트는 lifespan을 실제로 열었는지 구분해야 한다.

## 5. 메뉴·라우트와 기능별 코드 흐름

### 5.1 전체 route와 메뉴

route의 단일 선언 위치는 [`App.tsx`](../apps/web/src/App.tsx), 실제 메뉴 선언은 [`AppShell.tsx`](../apps/web/src/components/AppShell.tsx)다.

| 사용자 메뉴·경로 | React 시작 컴포넌트 | desktop | mobile | 인증 경계 |
| --- | --- | --- | --- | --- |
| 메트로놈 `/` | [`MetronomePage`](../apps/web/src/pages/MetronomePage.tsx) | sidebar | 하단 기본 | 로컬 사용 가능 |
| 템포맵 `/editor/:tempoMapId?` | [`EditorPage`](../apps/web/src/pages/EditorPage.tsx) | sidebar | 더보기 | 로컬 사용 가능, 원격 저장은 로그인 |
| 앙상블 `/session/:roomId?` | [`SessionPage`](../apps/web/src/pages/SessionPage.tsx) | sidebar | 하단 기본 | 로그인·멤버십 필요 |
| 악보 `/scores/:scoreId?` | [`ScoresPage`](../apps/web/src/pages/ScoresPage.tsx) | sidebar | 하단 기본 | 로컬 사용 가능 |
| 레퍼토리 악보 `/repertoire/:repertoireItemId/scores/:scoreId?` | `ScoresPage` | 악보 active | 하단 기본 | 해당 레퍼토리 멤버십 |
| 연습 `/practice/:repertoireItemId?` | [`PracticeRoute`](../apps/web/src/App.tsx) → [`PracticeHomePage`](../apps/web/src/pages/PracticeHomePage.tsx) 또는 [`PracticePage`](../apps/web/src/pages/PracticePage.tsx) | sidebar | 하단 기본 | 로그인하면 `/practice`에서 현재 조회된 곡으로 최근 일지와 목록을 구성한다. 비로그인 기본 화면과 명시적인 `/practice/local`은 기기 일지를 연다. |
| 튜너 `/tuner` | [`TunerPage`](../apps/web/src/pages/TunerPage.tsx) | sidebar | 더보기 | 로그인 불필요, 음높이 측정에만 마이크 권한 필요 |
| 출력 보정 `/calibration` | [`CalibrationPage`](../apps/web/src/pages/CalibrationPage.tsx) | top-level 메뉴 없음 | 더보기 | 로컬 저장 가능, 서버 동기화는 로그인 |
| 프로젝트 `/dashboard` | [`DashboardPage`](../apps/web/src/pages/DashboardPage.tsx) | sidebar | 더보기 | 공유 workspace는 로그인 필요 |
| 설정 `/settings` | [`SettingsPage`](../apps/web/src/pages/SettingsPage.tsx) | topbar | 더보기 | 기기 설정은 로컬, 계정 작업은 로그인 |
| 로그인 `/login` | [`LoginPage`](../apps/web/src/pages/LoginPage.tsx) | topbar 계정 | 더보기 계정 | 공개 |
| 개인정보 `/privacy` | [`PrivacyPage`](../apps/web/src/pages/PrivacyPage.tsx) | legal | 더보기 legal | 앱 내부 안내. 스토어용 공개 파일은 `/feelmyrythm/legal/privacy.html` |
| 계정 삭제 `/delete-account` | [`AccountDeletionPage`](../apps/web/src/pages/AccountDeletionPage.tsx) | 개인정보·설정 | 로컬 인증은 더보기에서도 제공 | 중앙 로그인은 운영자에게 접수·본인 확인을 요청하고, 직접 가입한 계정은 설정에서 재인증한다. 스토어용 공개 파일은 `/feelmyrythm/legal/account-deletion.html` |

별도의 전역 `ProtectedRoute`는 없다. Session은 비로그인 gate를 직접 표시하고, Dashboard는 로그인/로컬 상태를 나누며, Metronome·Editor·Scores·Practice는 route와 인증 문맥에 따라 로컬 또는 원격 모드를 고른다. 기능을 추가할 때 이 페이지별 경계를 무시하고 router에서 일괄 redirect하면 비로그인 로컬 기능을 깨뜨릴 수 있다.

[AppShell](../apps/web/src/components/AppShell.tsx)과 [shellViewport](../apps/web/src/lib/shellViewport.ts)는 방문 기록별 본문 위치를 복원한다. 지연된 목록은 크기 변화를 기다리고 사용자가 먼저 조작하면 복원을 멈춘다. `/settings#account`는 계정 영역으로 진입한다. [알림과 대화상자](../packages/ui/src/primitives.tsx)는 창이 열려 있는 동안 일반 알림을 보류하고 Escape가 해당 창을 닫게 한다.

### 5.2 화면에서 데이터까지 가는 공통 구조

```mermaid
flowchart LR
  Route["App.tsx route"] --> Page["pages/*Page.tsx"]
  Page --> Hook["hook 또는 lib orchestration"]
  Hook --> Local["localDb / localStorage"]
  Hook --> Client["ApiClient / typed adapter"]
  Client --> Router["FastAPI router"]
  Router --> Access["CurrentUser + access helper"]
  Access --> Schema["Pydantic schema/domain validation"]
  Schema --> Model["SQLAlchemy transaction"]
  Model --> External["S3/SMTP/WS worker"]
```

화면에서 `fetch`와 JSON cast를 직접 흩뿌리는 대신 공통 [`ApiClient`](../apps/web/src/lib/api.ts) 또는 `scoreApi` 같은 기능 adapter를 통과시키는 이유는 refresh, camelCase wire format, 오류 분류, revision과 cache 경계를 한곳에서 유지하기 위해서다.

### 5.3 기능별 상세 연결표

| 기능 | 화면·orchestration | client/core 흐름 | 서버·영속 흐름 |
| --- | --- | --- | --- |
| 메트로놈 | `MetronomePage`가 route의 `repertoire`·`tempoMap`·`measure`와 로컬 설정을 읽고 [`useMetronome`](../apps/web/src/lib/useMetronome.ts)에 `TempoMap`을 준다. | `validateTempoMap` → `expandTimeline` → `TimelineTransport` → `LookaheadScheduler` → `WebAudioEngine`; rAF는 오디오 클럭 기준 frame source를 읽는다. 표시 progress는 120ms 선예약 큐의 다음 박에 의존하지 않고 전개된 결정론적 타임라인의 박 경계로 계산한다. 예비박은 재생 전에 만든 계획의 경계를 사용하며 오디오 예약 시각·WS 동기화 계약은 유지한다. 폰 레이아웃의 일반 메트로놈은 `.metronome-number` 버튼 안에 같은 `BeatVisualizer`의 `variant="number"`를 기존 박 원 위에 표시하며 별도 타이머나 오디오를 만들지 않는다. 본박·페르마타의 박 번호와 숨 고르기 `쉼`을 숫자 canvas에 표시하며 대기에는 clearRect 이후 그리기를 생략해 빈 영역을 유지하고 숫자의 불투명도는 항상 1로 유지한다. 숫자 영역은 z-index 1로 진행 배경(-1)과 다른 표시 콘텐츠 위에 두고 dialog 계층은 보존한다. 예비박은 같은 영역의 비모달 팝업 카드로 구분한다. 큰 박 숫자 영역은 테두리·둥근 모서리와 박자표 없이 번호만 중앙에 표시한다. 실제 glyph로 계산한 기존 fit 글자 크기의 80%를 적용하며 panel 크기와 배치는 유지한다. 모바일 stage는 큰 박 번호 → 원형 박 → 현재 속도 숫자와 박자표 순으로 표시한다. 속도 옆 `BPM` 글자는 숨기며 박자표는 속도 숫자 옆에 둔다. 양쪽이 같은 폭인 grid로 속도 숫자의 중심을 고정하고 오른쪽 박자표와 baseline을 맞춘다. 본박 숫자는 `1..beatCount`의 최대 실측 폭을 기준으로 글꼴 크기를 고정하고 x 중심을 유지해 박마다 크기·위치가 흔들리지 않게 한다. 모바일 속도 숫자는 기존 직접 입력 button이며 20–400 dialog·오류·trigger focus 복원을 유지한다. 모바일에서는 속도 숫자를 눌러 기존 20–400 입력 dialog를 열고, 박자표를 눌러 2/4·3/4·4/4·5/4·6/8·9/8·12/8의 같은 7개 선택지를 가진 dialog를 연다. 박자표 변경 시 기존 앞 박 강세를 보존하고 초과분은 제거하며 추가 박은 보통 강세로 채운다. 모바일 일반 화면의 세부 설정은 테두리 없는 아이콘만 표시하며 44px, coarse pointer에서는 48px의 터치 영역과 `세부 설정` 접근성 이름을 유지한다. 설정의 중복 템포 버튼은 두지 않는다. 모바일 일반 화면은 진행 전용 `BeatVisualizer`의 `variant="progress"`를 Page 내부에 fixed로 렌더한다. 활성 `.app-shell`은 `isolation: isolate`, 진행 레이어는 `z-index: -1`로 앱 표면 바탕 위·모든 콘텐츠 아래에 둔다. 오디오 `frame.progress`를 따라 메뉴를 제외한 앱 영역을 `#f47a24`, opacity 0.3의 주황으로 좌→우 채운다. 상속된 `--mobile-nav-height`만큼 bottom을 제외하고 600–839px landscape에서는 `--rail-width`만큼 left를 제외하며 bottom은 0으로 둔다. 레이어는 `pointer-events: none`·`aria-hidden`이고 내비게이션은 기존 표면을 유지한다. 숫자 canvas는 `showProgress=false`로 채움을 제거하고 기존 `progressStyle="background"`의 fit 경로로 일정한 숫자 밝기와 fit 계산을 유지하며 `numberScale={0.8}`을 적용한다. `meterLabel`은 전달하지 않으며 원형 canvas도 `showProgress=false`다. 진행막대가 없는 원형 박 묶음은 canvas의 가로·세로 중앙에 정렬한다. 정지·예약 대기·reduced motion에서는 채움을 비우고 route 이탈·desktop·fullscreen 전환 때 장식 레이어를 제거한다. 모바일의 기존 radial 배경은 끄며 기본 bar·desktop/fullscreen·다른 사용처는 유지한다. 단일 `.performance-context` DOM은 모바일에서는 header 왼쪽, desktop/fullscreen에서는 기존 stage에 두며 예비박 중에도 마디 번호를 유지한다. 예비박 토글은 모든 폭에서 dialog와 인라인 panel이 공유하는 `settingsControls`에서 기존 저장 동작을 유지한다. 박자표 설정 변경은 새 박수에 맞춘 `accentPattern`을 함께 반영해 기존 앞 박 강세를 보존하고 초과분은 제거하며 추가 박은 보통 강세로 채운다. 모바일 일반 조작은 `−5 → 재생/정지 → +5 → 탭` 순서다. 모바일 `탭`은 기존 버튼 줄의 공간을 보존한 채 같은 크기의 입력판을 absolute로 겹치는 local UI 상태이며 매 진입 측정을 비운다. 원래 조작과 빠른 시작 마디는 visibility/inert로 공간을 보존하며 초점은 preventScroll로 이동해 위쪽 UI를 유지한다. 라벨은 입력판 전체의 중앙, ×는 오른쪽의 세로 중앙에 둔다. 실제 입력판 탭만 기존 BPM 계산에 사용하고 ×/Escape로 복귀해 trigger focus를 복원한다. 데스크톱 직접 탭과 fullscreen은 유지한다. 모바일 상단의 보면대 버튼은 제거하고 큰 박 번호를 누르면 인앱 집중 화면을 토글한다. 집중 화면은 메뉴를 숨기므로 진행 배경의 inset을 0으로 두되 콘텐츠 아래 레이어는 유지한다. 집중 화면에는 큰 번호·원형 박·속도/박자표·재생/정지만 남기고 상단·하단 메뉴, ±5·탭·설정을 숨긴다. 다시 큰 번호를 누르거나 입력 dialog가 닫힌 상태에서 Escape로 복귀하며 오디오 재생은 유지한다. 데스크톱의 기존 fullscreen 동작은 유지한다. 원격 network failure만 [`localDb`](../apps/web/src/lib/localDb.ts)의 user-scoped snapshot으로 대체한다. | 원격 map은 `GET /api/repertoire/{id}/tempomap` → [`repertoire.py`](../apps/server/app/routers/repertoire.py) → immutable `TempoMapRevision`. 서버는 beat를 보내지 않는다. 예비박 팝업과 앱의 상태 문구는 4/4 한 마디에서 `3 → 2 → 1 → 0`으로 표시하며, 마지막 `0`의 한 박이 끝나면 본박으로 들어간다. 팝업·접근성 안내는 `frame.countInValue - 1`, 페이지 상태는 `position.countdown - 1`을 표시하며 오디오 frame의 내부 값은 유지한다. |
| 템포맵 편집 | `EditorPage`가 `source=local`의 map ID 또는 원격 repertoire ID로 authoritative source를 고르고 dirty/blocker·충돌 modal을 소유한다. | core validation과 실제 timeline 전개가 모두 성공해야 저장한다. 원격 저장은 `{expectedRevision,data}`, 409는 [`tempoMapMerge`](../apps/web/src/lib/tempoMapMerge.ts)로 최신본/초안 rebase를 선택한다. | `PUT /api/repertoire/{id}/tempomap` → leader 권한 → current row lock → expected revision 비교 → 새 `TempoMapRevision` insert. 기존 revision은 수정하지 않는다. |
| 앙상블 | `SessionPage`가 workspace, 방 REST, [`RoomClient`](../apps/web/src/lib/roomClient.ts), `useMetronome.prepareAudio/startSynchronized`와 세션 내 `ScoresPage`를 연결한다. | `JOIN_ROOM` 후 PING 표본으로 offset을 추정하고 `TRANSPORT(serverStartTimeNs, revision, anchor)`를 server→performance→audio time으로 변환한다. | `POST /api/rooms`가 revision·anchor 집합을 고정한다. [`ws.py`](../apps/server/app/ws.py)는 first-frame bearer와 membership을 검증하고 [`RoomManager`](../apps/server/app/rooms.py)가 READY/START/STOP/SEEK와 roster를 관리한다. |
| 악보 목록·업로드 | `ScoresPage` → [`scoreApi`](../apps/web/src/lib/scoreApi.ts). PDF.js, image element, OSMD renderer를 형식별로 lazy 사용한다. | presign → 인증 header 없는 staging upload → complete 순서다. 목록·본문·MeasureMap·annotation snapshot은 user ID로 분리한다. | [`scores.py`](../apps/server/app/routers/scores.py)가 pending `Score`를 만들고 complete에서 staging을 final key로 promote한 뒤 ready와 staging deletion outbox를 commit한다. |
| 마디 매핑·필기 | `ScoresPage`의 pointer/keyboard mapping과 annotation 도구가 정규화 page 좌표·canonical measure를 만든다. | `scoreApi.putMeasureMap`, create/update/delete annotation. metadata+MeasureMap은 하나의 settings 요청으로 보낸다. | `MeasureMap`·`Annotation`은 expected revision을 검사한다. repertoire 전체 annotation 조회는 마디 필기를 다른 파트 map에 재투영하는 데 쓰인다. |
| MusicXML | `ScoresPage`에서 개인 악보는 인식된 템포맵과 경고를 기기에 함께 저장한다. 프로젝트는 초안의 구간·이동 지시·경고를 확인하고 명시적으로 저장한다. 반주에서 분석한 초안에는 검토 당시 파일명 또는 인식·교정 출처가 남는다. | 로컬 경로는 [`musicxml.ts`](../apps/web/src/lib/musicxml.ts), 원격은 multipart draft API를 쓴다. | `POST /api/repertoire/{id}/musicxml/draft` → [`musicxml.py`](../apps/server/app/musicxml.py)의 defused parser·MXL container의 첫 rootfile 선택·압축 제한 → 저장 전 `TempoMapData` 검증. |
| 연습일지·할일 | `PracticePage`가 Markdown, 마디 anchor, todo 담당자·기한을 조합한다. | [`practiceJournal`](../apps/web/src/lib/practiceJournal.ts)이 기기 일지를 읽고 쓴다. 팀 일지는 `ApiClient` 성공 응답으로 계정별 사본을 갱신한다. [`CopyPersonalNote`](../apps/web/src/components/CopyPersonalNote.tsx)는 대상과 계정·권한을 확인해 선택한 원문과 마디만 전송한다. | [`repertoire.py`](../apps/server/app/routers/repertoire.py)의 log/todo CRUD가 anchor score 소속, assignee membership과 작성자·role 권한을 검사한다. |
| 튜너 | `TunerPage`가 [`TunerEngine`](../packages/audio/src/tuner.ts)의 start/stop·reading 구독을 관리한다. | `getUserMedia` → AudioWorklet(48kHz 초과 입력은 필터 후 축소) → YIN → 중앙값 → 실제 음·목표 편차. A4 프리셋을 저장하고 페이지를 열 때 목표음은 자동으로 시작한다. 기준음 재생은 별도 Web Audio 출력 세션을 소유하고 마이크 트랙·분석을 잠시 멈춘다. | 서버 API가 없는 local-only 기능이다. |
| 출력 보정 | [CalibrationPage](../apps/web/src/pages/CalibrationPage.tsx)는 저장한 선택을 측정 대상에 반영하고 장치 변경 시 해제한다. 오디오와 입력 시계에 동일한 대기 시간을 더해 9회 탭을 판정한다. | 첫 표본을 제외한 중앙값과 측정 당시의 기준 지연을 [`localDb`](../apps/web/src/lib/localDb.ts)에 계정·설치·출력 이름별로 저장한다. 로그인하면 보정값을 서버에도 전송한다. | `/api/calibrations` → [`calibrations.py`](../apps/server/app/routers/calibrations.py) → `DeviceCalibration`. Session JOIN에 calibration ID·Bluetooth 상태를 포함한다. |
| 프로젝트 | `DashboardPage` → [`loadWorkspace`](../apps/web/src/lib/workspace.ts). 하위 요청은 동시에 최대 6개, 시작 후 각각 12초로 제한하고 먼저 완료한 그룹부터 표시한다. | `ApiClient`로 group/project/repertoire/member CRUD. 불완전한 branch의 관리 조작은 잠그고 retry한다. | [`groups.py`](../apps/server/app/routers/groups.py), `repertoire.py`와 [`access.py`](../apps/server/app/access.py)가 owner/leader/member 계층을 검사한다. |
| 설정·계정 | `SettingsPage`는 계정이 바뀌면 입력과 확인창을 새로 만든다. [`settingsRecovery.ts`](../apps/web/src/lib/settingsRecovery.ts)는 중앙 로그인 재확인 동안에만 편집 중인 기기 기본값을 메모리에 두고 같은 계정과 방문 항목에 복원한다. | [`theme.ts`](../apps/web/src/lib/theme.ts), `localDb.storageEstimate`, `AuthProvider.logout/deleteAccount`, memory-only deletion challenge. | `/api/users/me`, `/api/users/me/delete-challenge`, `DELETE /api/users/me` → [`auth.py`](../apps/server/app/routers/auth.py). 계정 tombstone과 storage deletion outbox를 같은 transaction에 기록한다. |
| 로그인·가입 | `LoginPage` → [`AuthProvider`](../apps/web/src/lib/auth.tsx) → `ApiClient`. fragment credential은 layout effect에서 URL에서 즉시 제거하고 component memory에서만 사용한다. | 가입 1단계에는 password가 없고, 메일 link에서 최초 password를 정한다. `/auth/register`가 미인증 사용자의 링크를 다시 발급하는 경우에만 표시 이름을 수정한다. 가입·재설정 화면에서 이동하면 이전 요청의 응답이 새 세션이나 화면을 바꾸지 못하도록 해당 화면의 `AbortController`로 완료 처리를 중단한다. login/refresh/logout session envelope는 플랫폼 저장소가 담당한다. | [`auth.py`](../apps/server/app/routers/auth.py) → [`security.py`](../apps/server/app/security.py) → `User`·`RefreshSession`; 자세한 상태 전이는 다음 장에 있다. |

Editor는 원격 access role을 먼저 읽고 member의 기존 맵을 읽기 전용으로 연다. 최신 맵 404와 빈 revision 목록을 함께 확인한 경우에만 owner/leader에게 revision 0의 첫 초안을 제공한다. 로컬 편집은 로그인 중에도 같은 IndexedDB 대상에 저장하며 JSON 가져오기로 대상 ID·repertoire·revision을 바꾸지 않는다. `메트로놈에서 열기`는 원격 repertoire 또는 정확한 로컬 `tempoMap` ID를 전달한다. 명시한 로컬 맵이 없거나 유효하지 않으면 다른 맵으로 대체하지 않는다.

`ScoresPage`는 독립 화면에서 자체 `useMetronome`을 사용하고, 세션 안에서는 `synchronizedPlayback`의 고정 TempoMap·playing·position·frameSource를 받는다. 이 경로는 자체 엔진을 생성하거나 최신 맵을 다시 읽지 않으며, 마디 선택은 화면 탐색만 바꾼다. 로컬 PDF·이미지는 저장된 맵을 `ScoreRecord.tempoMapId`로 연결하거나 첫 맵을 생성·연결해 편집기로 이동한다. `score` query가 저장 후 악보로 돌아갈 문맥을 유지한다.

<a id="create-group-walkthrough"></a>

### 5.4 실제 코드 따라 읽기 · DashboardPage.createGroup

> **이번에 따라갈 동작**
>
> 로그인한 사용자가 대시보드에서 **새 그룹 → 이름 입력 → 만들기**를 누른다.
>
> 서버는 그룹과 생성자의 `owner` 멤버십을 함께 저장한다. 프론트는 목록을 다시 조회해 새 그룹을 표시한다.

이 절의 기준은 **FeelMyRythm의 Codex 작업 폴더에 있는 실제 코드**다. 예시 이름 `주말 앙상블`과 아래의 식별자·시각은 설명용이며, 실제 계정이나 DB에서 가져온 값이 아니다. 코드 블록은 해당 파일의 핵심 부분을 발췌했고, 파일 링크는 발췌가 시작되는 줄로 연결했다.

**읽는 순서**

| 구간 | 단계 | 이 구간에서 확인할 것 |
| --- | --- | --- |
| [A · 화면과 요청](#create-group-browser) | 01–04 | 입력값이 어디에 저장되고 어떤 HTTP 요청이 되는가 |
| [B · 서버 진입과 검증](#create-group-server) | 05–08 | 어떤 함수가 요청을 받고, DB 세션·사용자·입력값을 어떻게 준비하는가 |
| [C · DB 저장과 응답](#create-group-database) | 09–11 | 어느 테이블에 무엇을 저장하고 무엇을 응답하는가 |
| [D · 재조회와 화면 표시](#create-group-refresh) | 12–16 | 응답 뒤 어떤 GET 요청을 보내고 화면을 다시 그리는가 |

```mermaid
sequenceDiagram
    actor U as 사용자
    participant P as DashboardPage
    participant C as ApiClient
    participant A as FastAPI
    participant D as DB
    U->>P: 이름 입력 후 만들기
    P->>C: post("/groups", {name})
    C->>A: POST /api/groups · 프록시 통과 후
    A->>D: 현재 사용자 조회
    Note over A,D: 입력 검증과 사용자 확인 후 생성 함수 실행
    A->>D: groups + group_members INSERT
    A->>D: COMMIT 후 객체 새로 읽기
    A-->>C: 201 · GroupOut
    C-->>P: post Promise 완료
    P->>P: 성공 알림 · 모달 닫기 · groups.reload()
    P->>C: loadWorkspace → GET /groups
    C->>A: GET /api/groups
    A->>D: 내 멤버십으로 그룹 목록 조회
    A-->>C: 그룹 목록
    Note over C,A: 그룹별 members·projects 조회, 프로젝트가 있으면 repertoire 조회
    C-->>P: 화면용 그룹 목록과 조회 실패 정보
    P-->>U: 그룹 이름 · owner · 멤버 수 표시
```

<a id="create-group-files"></a>

**먼저 열어 둘 파일**

아래 경로는 저장소 루트를 기준으로 한다. 이 기능은 서버의 별도 서비스나 DAO(데이터 접근 전용 계층)를 거치지 않고, **라우터가 SQLAlchemy의 DB 세션으로 직접 저장·조회**한다. SQLAlchemy는 파이썬 객체와 DB 테이블을 연결하는 ORM이다.

| 순서 | 파일·폴더 | 역할 | 이번에 볼 함수·정의 |
| --- | --- | --- | --- |
| 1 | [apps/web/src/pages/DashboardPage.tsx](../apps/web/src/pages/DashboardPage.tsx#L38) | 화면, 입력 상태, 생성 요청, 결과 표시 | `DashboardPage`, `createGroup` |
| 2 | [apps/web/src/lib/auth.tsx](../apps/web/src/lib/auth.tsx#L407) | 현재 사용자와 공용 API 클라이언트 제공 | `useAuth`, `new ApiClient(...)` |
| 3 | [apps/web/src/lib/api.ts](../apps/web/src/lib/api.ts#L69) · [paths.ts](../apps/web/src/lib/paths.ts#L3) | JSON 변환, 인증 헤더, 요청 주소, 오류 처리 | `post`, `request`, `API_BASE` |
| 4 | [apps/server/app/main.py](../apps/server/app/main.py#L146) · [routers/groups.py](../apps/server/app/routers/groups.py#L25) | API 등록과 그룹 생성·목록 조회 | `include_router`, `create_group`, `list_groups` |
| 5 | [dependencies.py](../apps/server/app/dependencies.py#L27) · [security.py](../apps/server/app/security.py#L146) | 요청에 사용할 DB 세션과 인증된 사용자 준비 | `DbSession`, `CurrentUser`, `authenticate_access_token` |
| 6 | [schemas.py](../apps/server/app/schemas.py#L158) · [serializers.py](../apps/server/app/serializers.py#L52) | 요청 검증과 응답 모양 정의 | `GroupCreate`, `GroupOut`, `group_out` |
| 7 | [db.py](../apps/server/app/db.py#L14) · [models.py](../apps/server/app/models.py#L85) | DB 연결·세션과 테이블 매핑 | `Database`, `Group`, `GroupMember` |
| 8 | [apps/web/src/lib/useWorkspace.ts](../apps/web/src/lib/useWorkspace.ts#L10) · [workspace.ts](../apps/web/src/lib/workspace.ts) | 생성 후 목록 재조회와 화면용 데이터 조합 | `reload`, `loadWorkspace` |

`apps/web`은 React 프론트엔드, `apps/server`는 FastAPI 백엔드다. `packages/ui`는 공용 화면 부품, `packages/protocol`은 서버 응답 등의 타입을 공유하는 곳이다. 이 흐름의 공유 그룹은 서버 DB에 저장된다. 같은 화면의 `localMaps`와 IndexedDB는 로컬 템포맵을 다루는 별도 경로다.

---

<a id="create-group-browser"></a>

**A · 화면에서 입력값을 받아 요청을 보낸다**

#### 01 · 새 그룹 모달을 열고 이름을 React 상태에 담는다

**읽을 코드:** [DashboardPage.tsx · 39–45행](../apps/web/src/pages/DashboardPage.tsx#L39) · [DashboardPage.tsx · 566–577행](../apps/web/src/pages/DashboardPage.tsx#L566)

```tsx
const { user, client } = useAuth();
const navigate = useNavigate();
const { notify } = useToast();
const [createOpen, setCreateOpen] = useState(false);
const createGroupInFlight = useRef(false);
const [creatingGroup, setCreatingGroup] = useState(false);
const [groupName, setGroupName] = useState('');
```

로그인한 사용자의 **새 그룹** 버튼은 [278행](../apps/web/src/pages/DashboardPage.tsx#L278)에서 `setCreateOpen(true)`를 호출한다. `createOpen`은 모달의 열림 상태, `groupName`은 입력 중인 이름, `creatingGroup`은 제출 버튼의 진행 상태다.

```tsx
<form className="stack" onSubmit={(event) => void createGroup(event)}>
  <Field
    label="그룹 이름"
    value={groupName}
    onChange={(event) => setGroupName(event.target.value)}
    autoFocus
    required
  />
  <Button variant="primary" type="submit" disabled={creatingGroup}>
    {creatingGroup ? '만드는 중…' : '만들기'}
  </Button>
</form>
```

입력할 때마다 `onChange`가 `groupName`을 갱신한다. 만들기 버튼은 `type="submit"`이므로 폼의 `onSubmit`을 거쳐 `createGroup(event)`가 호출된다. 이름 입력 뒤 Enter로 폼을 제출해도 같은 경로를 탄다.

`Field`는 [공용 input 컴포넌트](../packages/ui/src/primitives.tsx#L53)다. `required`를 실제 HTML `input`에 넘기므로 빈 입력은 브라우저가 막는다. 공백만 있는 이름의 검증은 뒤의 서버 단계에서 다시 확인한다.

#### 02 · createGroup이 기본 제출을 막고 중복 실행을 잠근다

**읽을 코드:** [DashboardPage.tsx · 64–70행](../apps/web/src/pages/DashboardPage.tsx#L64)

```tsx
async function createGroup(event: FormEvent) {
  event.preventDefault();
  if (createGroupInFlight.current) return;
  createGroupInFlight.current = true;
  setCreatingGroup(true);
  try {
    await client.post<GroupSummary>('/groups', { name: groupName });
```

`event.preventDefault()`는 브라우저의 기본 폼 제출과 페이지 이동을 막는다. 이어서 `createGroupInFlight.current`가 이미 `true`면 즉시 종료한다.

잠금은 `useRef`의 값을 즉시 바꿔 적용하고, 버튼의 **만드는 중…** 표시와 비활성화는 `setCreatingGroup(true)`로 처리한다. React가 다음 화면을 그리기 전에 제출이 다시 들어와도 ref 검사로 걸러낼 수 있다.

이 잠금은 **현재 컴포넌트에서 진행 중인 제출**을 막는 장치다. 다른 탭이나 새로고침 뒤의 재요청까지 같은 생성으로 취급하는 서버의 중복 처리 방지는 아니다.

#### 03 · ApiClient.post가 객체를 JSON 요청 본문으로 바꾼다

**읽을 코드:** [api.ts · 176–181행](../apps/web/src/lib/api.ts#L176)

```ts
post<T>(path: string, body?: unknown): Promise<T> {
  return this.request<T>(path, {
    method: 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
```

`client`는 [AuthProvider가 만든 ApiClient](../apps/web/src/lib/auth.tsx#L407)를 `useAuth()`로 받은 객체다. `createGroup`은 `{ name: groupName }`만 넘기고, `post`는 HTTP 메서드를 `POST`로 설정한 뒤 `JSON.stringify`로 JSON 본문을 만든다. JSON은 객체의 값을 서버와 주고받기 위한 텍스트 형식이다.

입력값이 앞뒤 공백을 포함한 `  주말 앙상블  `이라면 실제로 넘기는 JSON 모양은 다음과 같다. 프론트의 이 함수에는 `trim()`이 없다.

```json
{
  "name": "  주말 앙상블  "
}
```

현재 사용자 ID나 `owner` 역할은 본문에 넣지 않는다. 서버가 인증 결과로 결정한다.

#### 04 · request가 인증 헤더와 주소를 붙여 fetch를 실행한다

**읽을 코드:** [api.ts · 74–86행](../apps/web/src/lib/api.ts#L74) · [paths.ts · 3–8행](../apps/web/src/lib/paths.ts#L3)

```ts
const authenticated = options.authenticated ?? true;
const tokens = this.readTokens();
const headers = new Headers(init.headers);
if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
  headers.set('Content-Type', 'application/json');
}
headers.set('Accept', 'application/json');
if (authenticated && tokens) headers.set('Authorization', `Bearer ${tokens.accessToken}`);

const response = await fetch(`${API_BASE}${path.startsWith('/') ? path : `/${path}`}`, {
  ...init,
  headers,
});
```

`request`는 JSON을 주고받는다는 헤더를 붙이고, 저장된 토큰이 있으면 `Authorization: Bearer ...`를 추가한다. 그다음 `API_BASE`와 `/groups`를 이어 붙여 네트워크 요청을 보낸다.

| 확인 위치 | 이 요청의 주소 | 근거 |
| --- | --- | --- |
| 브라우저의 Network 탭 | `POST /feelmyrythm/api/groups` | `API_BASE = /feelmyrythm/api` |
| 개발 프록시가 서버에 전달할 때 | `POST /api/groups` | [vite.config.ts](../apps/web/vite.config.ts#L119)가 `/feelmyrythm`을 제거 |
| 배포 설정의 nginx가 전달할 때 | `POST /api/groups` | [nginx.conf](../nginx/nginx.conf#L27)의 API 위치와 `proxy_pass` |
| 모바일 빌드 | 설정된 서버 origin + `/feelmyrythm/api/groups` | [paths.ts](../apps/web/src/lib/paths.ts#L7)의 `serverOrigin` |

따라서 프론트 코드의 `/groups`와 백엔드 경로의 `/api/groups`는 이 요청의 서로 다른 지점이다. 위 주소는 코드와 설정의 연결을 설명한 것이며, 현재 운영 서버에서 호출해 확인한 기록은 아니다.

인증 오류인 401이 오면 [88–102행](../apps/web/src/lib/api.ts#L88)에서 조건에 따라 토큰을 갱신하거나 이미 바뀐 토큰을 사용해 **한 번 재요청**한다. 모든 네트워크 오류를 무조건 반복하는 코드는 없다.

---

<a id="create-group-server"></a>

**B · 서버가 요청을 받아 실행에 필요한 값을 준비한다**

#### 05 · POST /api/groups가 create_group에 연결된다

**읽을 코드:** [groups.py · 25–29행](../apps/server/app/routers/groups.py#L25) · [main.py · 146–158행](../apps/server/app/main.py#L146)

```python
router = APIRouter(prefix="/api", tags=["groups and projects"])


@router.post("/groups", response_model=GroupOut, status_code=status.HTTP_201_CREATED)
def create_group(body: GroupCreate, db: DbSession, user: CurrentUser) -> GroupOut:
```

`main.py`가 `groups.router`를 FastAPI 앱에 등록한다. 라우터의 `prefix="/api"`와 함수 위의 `"/groups"`가 합쳐져 `POST /api/groups`를 받는다.

함수 인자 세 개가 이 경로의 핵심이다.

| 인자 | 함수에 들어오는 값 | 준비하는 코드 |
| --- | --- | --- |
| `body: GroupCreate` | 검증된 그룹 이름과 설명 | `schemas.py` |
| `db: DbSession` | 이번 요청에서 사용하는 SQLAlchemy 세션 | `dependencies.py` → `db.py` |
| `user: CurrentUser` | 인증을 통과한 사용자 객체 | `dependencies.py` → `security.py` |

**06–08은 함수 본문 실행 전에 필요한 준비 과정을 읽는 순서다.** FastAPI의 의존성 처리와 본문 검증을 설명하기 위해 나눈 것이며, 아래 번호가 모든 내부 검사의 엄격한 실행 순서를 뜻하지는 않는다. 세 인자가 정상적으로 준비되어야 09의 생성 코드로 들어간다.

#### 06 · 요청에 사용할 DB 세션을 연다

**읽을 코드:** [dependencies.py · 27–31행](../apps/server/app/dependencies.py#L27) · [db.py · 40–45행](../apps/server/app/db.py#L40)

```python
def get_db(request: Request) -> Iterator[Session]:
    yield from request.app.state.database.sessions()


DbSession = Annotated[Session, Depends(get_db)]
```

`Depends(get_db)`는 “이 인자가 필요하면 `get_db`로 값을 준비해 달라”는 FastAPI의 의존성 선언이다. `get_db`는 앱에 준비된 `Database` 객체에 세션을 요청한다.

```python
def sessions(self) -> Iterator[Session]:
    session = self.session_factory()
    try:
        yield session
    finally:
        session.close()
```

세션은 DB 객체를 읽고 변경 사항을 모아 저장하는 작업 단위다. `yield`로 라우터와 인증 코드에 세션을 제공하고, 요청 처리가 끝나면 `finally`에서 닫는다. 이 함수가 매 요청마다 테이블을 새로 만드는 것은 아니다.

연결 엔진과 세션 팩토리는 [Database.__init__](../apps/server/app/db.py#L14)에 있다. `autoflush=False`라서 조회 전 자동 반영은 꺼져 있지만, 뒤에서 호출하는 `commit()`은 대기 중인 변경을 DB에 반영하고 확정한다.

#### 07 · 토큰을 확인하고 DB에서 현재 사용자를 찾는다

**읽을 코드:** [dependencies.py · 41–46행](../apps/server/app/dependencies.py#L41) · [security.py · 146–156행](../apps/server/app/security.py#L146)

```python
if credentials is None or credentials.scheme.casefold() != "bearer":
    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Bearer token required")
user = authenticate_access_token(db, settings, credentials.credentials)
request_subject = trusted_sso_subject(request, settings)
require_matching_sso_subject(user.sso_subject, request_subject)
return user
```

Bearer 토큰이 없으면 401로 끝난다. 토큰이 있으면 `authenticate_access_token`이 서명·만료·토큰 종류 등을 확인한 뒤 사용자 행을 조회한다.

```python
def authenticate_access_token(db: Session, settings: Settings, token: str) -> User:
    try:
        payload = decode_token(settings, token, "access")
    except TokenError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc
    user = db.get(User, str(payload["sub"]))
    if user is None or not user.is_active or user.email_verified_at is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="inactive or missing user")
    if payload.get("gen") != user.auth_generation:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="token generation is stale")
    return user
```

`db.get(User, ...)`의 ID는 토큰의 `sub` 값이다. 사용자가 없거나 비활성 상태이거나 이메일 확인이 안 되어 있으면 거부한다. `auth_generation`과 토큰의 `gen`도 비교해 이전 인증 세대의 토큰을 막는다. 토큰 자체의 검증은 [decode_token](../apps/server/app/security.py#L130)에서 읽을 수 있다.

통합 로그인(SSO)의 신뢰된 사용자 식별자가 전달된 경우에는 [require_matching_sso_subject](../apps/server/app/sso.py#L196)가 앱 사용자와의 일치도 검사한다. 이 과정을 통과한 `user.id`가 뒤에서 그룹 생성자의 ID가 된다.

#### 08 · GroupCreate가 이름과 설명을 검증한다

**읽을 코드:** [schemas.py · 158–160행](../apps/server/app/schemas.py#L158) · [schemas.py · 11–11행](../apps/server/app/schemas.py#L11)

```python
class GroupCreate(ApiModel):
    name: NonEmpty
    description: str = ""
```

```python
NonEmpty = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
```

`NonEmpty`는 문자열 앞뒤 공백을 제거하고, 제거 후에도 최소 한 글자가 남아야 한다는 조건이다. 예시의 이름은 `주말 앙상블`로 바뀐다. `description`을 보내지 않았으므로 설명은 기본값인 빈 문자열이 된다.

| 입력 | 이 단계의 결과 |
| --- | --- |
| `{"name": "  주말 앙상블  "}` | 이름을 `주말 앙상블`로 정리, 설명은 `""` |
| `{"name": "   "}` 또는 이름 누락 | 입력 검증 실패, 생성 함수 본문에 들어가지 않음 |
| 이름 외에 `userId`, `role` 등 미정의 필드 전달 | [ApiModel의 extra="forbid"](../apps/server/app/schemas.py#L15)에 따라 거부 |

여기서의 검증은 그룹 이름의 공백·최소 길이 등에 대한 것이다. `GroupCreate`에 최대 길이 검사는 없고, 모델의 이름 열은 `String(160)`이다. 이름 길이 제한을 리뷰할 때는 두 정의를 함께 봐야 한다.

---

<a id="create-group-database"></a>

**C · 그룹과 소유자 멤버십을 함께 저장하고 응답한다**

#### 09 · Group과 owner 멤버십 객체를 만든다

**읽을 코드:** [groups.py · 30–31행](../apps/server/app/routers/groups.py#L30) · [models.py · 85–104행](../apps/server/app/models.py#L85)

```python
group = Group(name=body.name, description=body.description)
membership = GroupMember(group=group, user_id=user.id, role="owner")
```

첫 줄은 그룹 객체를 만든다. 두 번째 줄은 인증된 사용자 `user.id`를 새 그룹의 `owner`로 연결한다. 클라이언트가 역할을 정하는 대신 서버 코드가 `role="owner"`를 직접 넣는다.

`GroupMember(group=group, ...)`처럼 **객체 관계**로 연결하기 때문에, 프론트가 새 그룹 ID를 미리 만들어 보내거나 별도의 멤버 추가 요청을 보낼 필요가 없다. SQLAlchemy가 저장 과정에서 그룹의 ID를 멤버십의 `group_id`에 연결한다.

<details>
<summary>DB 모델 펼쳐 보기 · 어떤 테이블과 열에 연결되는가</summary>

```python
class Group(TimestampMixin, Base):
    __tablename__ = "groups"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(160))
    description: Mapped[str] = mapped_column(Text, default="")
    members: Mapped[list[GroupMember]] = relationship(back_populates="group", cascade="all, delete-orphan")


class GroupMember(Base):
    __tablename__ = "group_members"
    __table_args__ = (UniqueConstraint("group_id", "user_id", name="uq_group_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    group_id: Mapped[str] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(16))
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    group: Mapped[Group] = relationship(back_populates="members")
    user: Mapped[User] = relationship()
```

`__tablename__`은 테이블 이름, `primary_key=True`는 각 행을 구별하는 기본 키, `ForeignKey(...)`는 다른 테이블의 행을 참조하는 관계다. `relationship`은 이 관계를 파이썬 객체로 다루도록 연결한다.

</details>

이번 요청으로 생기는 행은 다음 두 개다. `G`, `U`, `M`은 이해를 위한 기호이며 실제 ID 값은 아니다.

| 테이블 | 새 행의 핵심 값 | 의미 |
| --- | --- | --- |
| `groups` | `id=G`, `name="주말 앙상블"`, `description=""` | 새 그룹 자체 |
| `group_members` | `id=M`, `group_id=G`, `user_id=U`, `role="owner"` | 기존 사용자 U가 그룹 G의 소유자라는 관계 |

ID는 [new_id](../apps/server/app/models.py#L30)의 UUID 기본값으로 채워진다. 그룹의 생성·수정 시각은 [TimestampMixin](../apps/server/app/models.py#L38), 멤버십 가입 시각은 `GroupMember.joined_at`의 기본값으로 정해진다. 사용자 행을 새로 만들지는 않는다.

#### 10 · add_all → commit → refresh 순서로 저장을 확정한다

**읽을 코드:** [groups.py · 32–35행](../apps/server/app/routers/groups.py#L32)

```python
db.add_all([group, membership])
db.commit()
db.refresh(group)
db.refresh(membership)
```

| 코드 | 실제 역할 |
| --- | --- |
| `db.add_all([group, membership])` | 두 객체를 세션의 저장 대상으로 등록한다. 이 줄만으로 저장 완료가 되지는 않는다. |
| `db.commit()` | 대기 중인 변경을 DB에 반영하고, 그룹·멤버십을 같은 트랜잭션으로 확정한다. |
| `db.refresh(group)` | 저장된 그룹 값을 DB에서 다시 읽어 객체에 반영한다. |
| `db.refresh(membership)` | 저장된 멤버십도 다시 읽는다. |

트랜잭션은 관련 변경을 함께 확정하는 단위다. 정상적인 DB 트랜잭션 처리에서는 두 INSERT 중 하나가 실패하면 둘 다 확정되지 않는다. 이 라우터는 중간에 그룹만 따로 커밋하지 않는다.

다만 **`commit()`이 성공한 이후에는 저장이 이미 끝났다.** 그다음의 `refresh`, 응답 직렬화, 네트워크 전달에서 문제가 생겨도 앞의 커밋이 자동으로 취소되는 것은 아니다. 이 구분은 실패 알림 뒤 재시도할 때 중요하다.

#### 11 · group_out이 응답 필드를 골라 HTTP 201로 돌려준다

**읽을 코드:** [serializers.py · 52–60행](../apps/server/app/serializers.py#L52) · [schemas.py · 168–174행](../apps/server/app/schemas.py#L168)

```python
def group_out(group: Group, membership: GroupMember) -> GroupOut:
    return GroupOut(
        id=group.id,
        name=group.name,
        description=group.description,
        my_role=cast(Role, membership.role),
        created_at=group.created_at,
        updated_at=group.updated_at,
    )
```

라우터 마지막 줄의 `return group_out(group, membership)`이 이 함수를 호출한다. 그룹 정보와 생성자의 멤버십 역할을 `GroupOut`이라는 응답 형태로 조합한다.

```python
class GroupOut(ApiModel):
    id: str
    name: str
    description: str
    my_role: Role
    created_at: datetime
    updated_at: datetime
```

[ApiModel의 alias_generator=to_camel](../apps/server/app/schemas.py#L15)에 따라 파이썬의 `my_role`, `created_at`, `updated_at`은 응답 JSON에서 `myRole`, `createdAt`, `updatedAt`으로 표현된다. 라우터에 지정한 성공 상태 코드는 **201 Created**다.

응답의 모양을 설명하기 위한 예시다.

```json
{
  "id": "00000000-0000-4000-8000-000000000001",
  "name": "주말 앙상블",
  "description": "",
  "myRole": "owner",
  "createdAt": "2026-11-10T00:00:00Z",
  "updatedAt": "2026-11-10T00:00:00Z"
}
```

이 응답에는 멤버 목록, 멤버 수, 프로젝트 목록이 없다. 프론트 호출에 적힌 `post<GroupSummary>`는 TypeScript의 타입 지정일 뿐이고, [request의 JSON 반환](../apps/web/src/lib/api.ts#L112)이 없는 필드를 추가해 주지는 않는다. 현재 `createGroup`은 반환값을 변수에 담아 사용하지 않으며, 필요한 목록 정보는 뒤에서 재조회한다.

---

<a id="create-group-refresh"></a>

**D · 생성 결과를 처리하고 목록을 다시 읽어 화면을 그린다**

#### 12 · 생성 결과를 확인하고 목록을 새로 읽는다

[DashboardPage.tsx](../apps/web/src/pages/DashboardPage.tsx)의 `createGroup`은 생성 요청이 성공하면 알림을 보내고 창을 닫은 뒤 입력값을 비우고 `groups.reload()`를 호출한다. 실패하면 `setCreateError`로 오류를 폼에 남기고 입력과 연결한다. 새 이름을 입력하거나 재시도·닫기 전까지 이유를 확인할 수 있다. `finally`에서 제출 잠금과 진행 상태를 해제한다.

**`groups.reload()`는 목록 조회 완료를 기다리는 함수가 아니다.** 재조회를 시작하게 하는 상태 변경이므로, 성공 알림과 제출 잠금 해제 뒤에도 목록은 로딩 중일 수 있다.

#### 13 · reload가 그룹 목록을 다시 불러온다

**읽을 코드** [DashboardPage.tsx](../apps/web/src/pages/DashboardPage.tsx) · [useWorkspace.ts](../apps/web/src/lib/useWorkspace.ts) · [workspace.ts](../apps/web/src/lib/workspace.ts)

대시보드의 `useWorkspace(client, user?.id)`는 `data`, `error`, `loading`, `reload`를 반환한다. 계정·클라이언트 또는 재조회 번호가 바뀌면 이전 결과를 화면에서 제외하고 `AbortController`로 진행 중인 요청을 취소한다. 로그인하지 않은 경우에는 서버 그룹을 조회하지 않는다.

`loadWorkspace`는 완료한 그룹이 있을 때마다 `onProgress`로 중간 목록을 전달한다. 이때 `loading`이 참이어도 일부 그룹을 확인할 수 있다. 모든 그룹의 조회가 끝나면 마지막 결과와 함께 로딩 표시를 내린다.

#### 14 · GET /groups가 내 멤버십과 연결된 그룹을 DB에서 읽는다

**읽을 코드** [workspace.ts](../apps/web/src/lib/workspace.ts) · [groups.py](../apps/server/app/routers/groups.py)

`loadWorkspace`의 첫 네트워크 요청은 `GET /groups`다. 공용 클라이언트와 프록시를 통과하면 서버의 `GET /api/groups`로 들어간다. 서버는 다음 쿼리를 실행한다.

```python
@router.get("/groups", response_model=list[GroupOut])
def list_groups(db: DbSession, user: CurrentUser) -> list[GroupOut]:
    rows = db.execute(
        select(Group, GroupMember)
        .join(GroupMember, GroupMember.group_id == Group.id)
        .where(GroupMember.user_id == user.id)
        .order_by(Group.name)
    ).all()
    return [group_out(group, membership) for group, membership in rows]
```

`Group`과 `GroupMember`를 `group_id`로 연결하고, 멤버십의 `user_id`가 현재 사용자와 같은 행만 고른다. 그룹 이름순으로 정렬한 뒤, 생성 응답 때와 같은 `group_out`으로 목록을 만든다.

09–10에서 생성자의 멤버십을 같이 저장했기 때문에 **새 그룹도 이 조회 조건에 들어온다.** 그룹 행만 저장하고 멤버십을 빠뜨린다면, 이 목록 조회로는 생성자의 그룹이라고 판단할 근거가 없다.

#### 15 · 멤버·프로젝트를 읽어 화면용 GroupSummary를 완성한다

**읽을 코드** [workspace.ts](../apps/web/src/lib/workspace.ts) · [groups.py](../apps/server/app/routers/groups.py) · [serializers.py](../apps/server/app/serializers.py)

그룹마다 멤버 조회와 프로젝트 조회를 시작한다. 한 그룹의 프로젝트 목록이 도착하면 그 프로젝트들의 곡을 바로 요청한다. 하위 요청 수는 한 번에 여섯 개까지이며, 대기열에서 나와 요청을 시작한 뒤 12초가 지나면 해당 요청을 취소한다. 멤버와 프로젝트·곡 조회를 그룹별로 합쳐 성공한 항목과 실패 위치를 함께 보관한다.

| 추가 요청 | 서버에서 읽는 것 | 이 단계의 접근 확인 |
| --- | --- | --- |
| `GET /groups/{groupId}/members` | `group_members`와 연결된 사용자 정보 | `CurrentUser` + `require_group` |
| `GET /groups/{groupId}/projects` | 해당 `group_id`의 `projects` | `CurrentUser` + `require_group` |
| `GET /projects/{projectId}/repertoire` | 프로젝트가 있을 때 그 프로젝트의 레퍼토리 | [repertoire.py](../apps/server/app/routers/repertoire.py#L75)의 프로젝트 접근 확인 |

프로젝트의 곡마다 표시하는 악보 수, 템포맵 존재 여부, 미완료 할 일 수는 각각 곡별로 집계한 뒤 한 쿼리로 연결한다. [서버 회귀 시험](../apps/server/tests/test_workspace_groups.py)에서 곡이 1개일 때와 50개일 때의 전체 조회 수가 같고 목록 집계는 한 번씩 수행된다. 업로드 대기 중인 악보, 삭제한 악보와 완료한 과제는 집계에서 제외한다.

`DashboardPage`는 저장 대상의 API 경로로 중복 요청을 막고, 요청을 시작한 편집 창이 유지된 경우에만 해당 창에 응답을 반영한다. 이름이 같은 프로젝트의 표시 순번은 그룹별로 계산하며 수정·삭제 요청에는 해당 프로젝트 ID를 쓴다. 멤버 추가 오류의 계정 미등록·미인증·중복 여부는 서버의 상태 코드와 기존 사유에 따라 안내하고, 주소나 서버가 반환한 임의 문구를 알림에 옮기지 않는다.

멤버를 추가할 때에는 활성 상태와 이메일 인증을 확인한다. 상대가 따로 수락하는 단계는 없다. 소유자가 `POST /groups/{groupId}/ownership`에 기존 멤버의 `newOwnerId`를 보내면 서버가 권한을 다시 검증하고 한 트랜잭션에서 두 멤버의 역할과 소유자를 바꾼다. 이전 소유자는 리더가 된다. 리더·멤버는 `DELETE /groups/{groupId}/membership`으로 나갈 수 있다. 나가거나 제외되면 같은 그룹의 미완료 할 일 배정만 해제한다.

[할 일 편집](../apps/server/app/routers/repertoire.py)에서 담당자를 확인하는 PostgreSQL 요청은 먼저 편집 가능 여부를 확인한 뒤 담당자 계정과 멤버십을 잠근다. 할 일을 잠근 후 권한과 수정 시각을 다시 읽는다. [PostgreSQL 회귀 시험](../apps/server/tests/test_postgres_migration.py)은 담당자 변경과 멤버 제외가 겹치도록 실행한다. 완료한 과제를 다시 여는 동안 편집자의 권한이 사라지면 403, 담당자가 바뀌면 409로 중단하는지도 확인한다.

이 시점의 `GroupSummary`에는 `memberCount`, `members`, `projects`가 들어간다. 하위 조회가 실패한 경우에는 빈 배열과 함께 해당 영역의 오류 필드와 `failures`를 남긴다. 따라서 빈 배열만 보고 “원래 데이터가 없다”고 판단하지 않고 오류 표시도 함께 확인해야 한다.

#### 16 · React가 새 데이터로 그룹 이름·역할·멤버 수를 표시한다

**읽을 코드:** [DashboardPage.tsx · 384–395행](../apps/web/src/pages/DashboardPage.tsx#L384) · [로딩·오류 표시 · 347–368행](../apps/web/src/pages/DashboardPage.tsx#L347)

```tsx
<div className="dashboard-groups">
  {groups.data?.groups.map((group) => (
    <section key={group.id} className="group-section">
      <header className="group-section__header">
        <div>
          <div className="cluster">
            <h2>{group.name}</h2>
            <StatusBadge>{group.myRole}</StatusBadge>
          </div>
          <span className="subtle">
            {group.membersLoadError ? '멤버 정보를 불러오지 못함' : `${group.memberCount}명`}
          </span>
```

`loadWorkspace`의 결과를 `useWorkspace`가 상태에 저장하면 React가 대시보드를 다시 그린다. `groups.data.groups`의 각 항목이 그룹 영역이 되고, 이름은 `group.name`, 역할 배지는 `group.myRole`, 인원은 `group.memberCount`로 표시된다.

다른 사용자의 추가나 하위 조회 실패가 없는 예시에서는 **주말 앙상블 / owner / 1명**이 나타난다. 1명은 서버가 그룹 응답에 넣어 준 숫자가 아니라, 프론트가 조회한 멤버 배열의 길이로 계산한 값이다.

`/groups` 자체가 실패하면 전체 조회 오류와 **다시 시도** 버튼이 보인다. 멤버·프로젝트·레퍼토리 일부만 실패하면 성공한 데이터와 함께 **일부 프로젝트 정보를 불러오지 못했습니다**라는 안내를 표시한다. 멤버 조회가 실패한 그룹은 인원 대신 **멤버 정보를 불러오지 못함**을 보여 준다.

---

<a id="create-group-failures"></a>

**실패했을 때는 어느 단계로 돌아가야 할까?**

| 보이는 상황 | 코드상 의미 | 먼저 볼 곳 |
| --- | --- | --- |
| 빈 이름으로 폼 제출이 진행되지 않음 | HTML `required` 검사가 입력을 막음 | `DashboardPage`의 `Field`, 공용 `Field` |
| 공백만 있는 이름 등으로 서버가 검증 오류 반환 | `GroupCreate` 검증에 실패해 생성 본문에 도달하지 않음 | `schemas.py` → `ApiClient.request` → `createGroup.catch` |
| 인증 실패 | 토큰·사용자·SSO 일치 확인을 통과하지 못함. 클라이언트의 401 재시도 조건도 확인 필요 | `dependencies.py`, `security.py`, `api.ts` |
| 생성 실패 알림은 있는데 DB 저장 여부가 애매함 | 커밋 전에 실패했을 수도 있고, 커밋 후 응답 전달이 실패했을 수도 있음 | `create_group`의 `commit` 이후 경계 |
| 생성 성공 알림 뒤 목록 조회 오류 | 생성 요청은 성공했고, 이후 별도의 GET 흐름이 실패한 상태 | `useWorkspace`, `loadWorkspace`, 화면의 재조회 버튼 |
| 그룹은 보이는데 멤버·프로젝트 정보 일부가 없음 | 하위 조회의 부분 실패를 표시 중일 수 있음 | `failures`, `membersLoadError`, `projectsLoadError` |

응답을 못 받았다는 사실만으로 저장 실패를 단정해서는 안 된다. 현재 생성 경로에는 같은 요청을 다시 보내도 한 번만 생성되도록 하는 별도 키나 그룹 이름의 고유 제약이 없다. `group_members`의 `(group_id, user_id)` 고유 제약은 **한 그룹 안의 중복 가입**을 막을 뿐, 같은 이름의 새 그룹 생성을 막지는 않는다. 결과가 불명확한 경우 목록을 먼저 확인해야 하는 이유다.

**리뷰할 때 직접 답해 볼 질문**

1. 폼의 입력값이 HTTP 본문이 되는 경계는 어디인가? — `groupName` → `client.post` → `JSON.stringify`.
2. 생성자를 `owner`로 결정하는 권한은 어디에 있는가? — 인증된 `user`를 받아 멤버십을 만드는 서버의 `create_group`.
3. 두 DB 행이 함께 저장되는 지점은 어디인가? — 두 객체를 등록한 뒤 실행하는 한 번의 `db.commit()`.
4. 생성 응답과 화면 데이터의 모양이 같은가? — 응답은 `GroupOut`, 멤버 수·프로젝트까지 조합한 화면 데이터는 `GroupSummary`. 현재 POST의 타입 인자와 실제 응답 범위도 여기서 대조한다.
5. “생성 실패”와 “생성 후 재조회 실패”를 화면에서 구분하는가? — 생성 알림은 `createGroup`, 조회 오류는 `useWorkspace`와 대시보드의 별도 오류 영역이 담당한다.

**관련 테스트를 읽을 순서**

| 파일 | 소스에서 확인할 수 있는 범위 |
| --- | --- |
| [서버 테스트의 ensemble fixture](../apps/server/tests/conftest.py#L174) | `POST /api/groups`로 그룹을 만들고 그 그룹으로 멤버·프로젝트 테스트 데이터를 준비하는 사용 예 |
| [workspace.test.ts · 정상 조회](../apps/web/src/lib/workspace.test.ts#L55) | 그룹·멤버·프로젝트·레퍼토리를 화면용 구조로 조합하는지 |
| [workspace.test.ts · 부분 실패](../apps/web/src/lib/workspace.test.ts#L137) | 일부 레퍼토리 조회 실패 시 성공한 데이터와 오류 정보를 함께 유지하는지 |
| [workspace.test.ts · 그룹 목록 실패](../apps/web/src/lib/workspace.test.ts#L176) | 첫 `/groups` 요청 실패 시 전체 조회가 실패하는지 |
| [DashboardPage.test.tsx](../apps/web/src/pages/DashboardPage.test.tsx) | 그룹 추가·멤버 관리·소유권 이전·나가기의 확인과 결과를 화면에 표시하는지 |

위 서버 시험은 로컬의 격리된 SQLite에서, 웹 시험은 컴포넌트와 요청 모형으로 실행했다. 운영 데이터와 외부 로그인 서비스는 사용하지 않았다.

[↑ 이 흐름의 처음으로](#create-group-walkthrough) · [↑ 파일별 역할로](#create-group-files)

---

## 6. 인증·보안·배치·설정 전반

### 6.1 회원가입·로그인·비밀번호 상태 전이

```mermaid
stateDiagram-v2
  [*] --> Unverified: 이름·이메일 register
  Unverified --> Unverified: verification resend·이전 link gen 무효화
  Unverified --> Active: link 소유권 확인 + 최초 password 설정
  Active --> Active: email/password login 또는 Google login
  Active --> Active: access 15분·refresh rotation
  Active --> Active: password reset + auth generation 증가
  Active --> Deleted: fresh proof 후 account deletion
  Deleted --> [*]
```

가입 시 공격자가 먼저 넣은 password를 이메일 소유자가 물려받지 않도록 `RegisterIn`은 이름과 이메일만 받는다. 서버는 미검증 `User(password_hash=None)`를 만들고 메일 link의 `sub/email/gen/exp`를 확인한 뒤에만 새 password hash와 인증 session을 만든다.

| 사용자 흐름 | web 호출 | server endpoint·핵심 처리 |
| --- | --- | --- |
| 회원가입 시작 | `AuthProvider.register` | `POST /api/auth/register`: email casefold, generic 응답, verification attempt를 먼저 commit하고 bounded mail queue에 enqueue |
| 가입 완료 | `AuthProvider.verifyEmail` | `POST /api/auth/verify-email`: link의 identity/generation/expiry + password 8–128자/확인 일치, bcrypt hash, verified, token pair |
| 인증 메일 재전송 | `resendVerification` | `POST /api/auth/resend-verification`: cooldown과 새 generation으로 이전 link 무효화 |
| 이메일 로그인 | `login` | `POST /api/auth/login`: active·verified·password 계정, dummy hash를 포함한 일정한 검증 경로 |
| Google 로그인 | `loginWithGoogle` | `POST /api/auth/google`: Google audience·subject·verified email 검사, preclaim password 제거, 충돌 409 |
| Portfolio SSO | `AuthProvider`의 stored-session 검증 후 필요 시 exchange | `GET /api/users/me`로 현재 edge subject 아래 기존 session을 재사용하고 최종 401에만 `POST /api/auth/sso`: immutable subject 우선 조회, unique email legacy link 또는 storage profile과 무관한 verified user provision, 충돌 409 |
| access 갱신 | `ApiClient.refresh` | `POST /api/auth/refresh`: refresh row lock/revoke/rotate. 권위 있는 401만 client session 삭제 |
| 로그아웃 | `logout` | local auth는 `POST /api/auth/logout` best effort 후 client session을 제거하고, SSO는 app refresh revoke와 storage cleanup 완료 또는 3초 bounded abort를 기다린 뒤 중앙 `/sso/logout`으로 이동 |
| reset 요청 | `requestPasswordReset` | `POST /api/auth/request-password-reset`: 계정 존재를 숨기는 동일 응답과 cooldown |
| reset 완료 | `resetPassword` | `POST /api/auth/reset-password`: one-use generation link, 새 hash, 모든 refresh revoke |
| 탈퇴 proof | Settings/Google 또는 email challenge | `POST /api/users/me/delete-challenge`: 짧은 fresh proof link. URL 제거 뒤 web memory에만 둔다. |
| 계정 삭제 | `deleteAccount` | `DELETE /api/users/me`: proof·email·필요 시 current password 검증, 계정·소유 계층 정리와 outbox transaction |

### 6.2 password·JWT·session 보안

| 경계 | 구현과 설정 |
| --- | --- |
| password hash | UTF-8 password를 SHA-256 prehash한 뒤 bcrypt를 사용한다. 검증 동시성은 `FMR_PASSWORD_VERIFY_CONCURRENCY` 기본 4로 제한하고 포화 시 429/`Retry-After`를 반환한다. 없는 계정도 dummy bcrypt를 수행한다. |
| JWT | HS256, issuer, `sub`, `typ`, `jti`, `iat`, `exp`, `auth_generation`을 검사한다. access 기본 15분, refresh 기본 30일이다. |
| refresh 저장 | raw refresh token은 client에만 있고 DB에는 JTI의 SHA-256 hash만 둔다. 회전 때 row lock으로 기존 record를 revoke한다. |
| refresh race | `ApiClient`는 동일 session generation의 refresh를 single-flight로 공유하고 늦은 옛 session 응답이 새 로그인을 덮지 못하게 한다. network/5xx는 기존 token을 지우지 않는다. |
| 웹 저장 | access·refresh·user를 `fmr.auth.session.v1` 하나로 localStorage에 저장한다. HttpOnly cookie 모델이 아니므로 XSS 방어와 CSP가 중요하다. |
| 네이티브 저장 | 플랫폼 adapter가 iOS Keychain의 ThisDeviceOnly 계열과 Android Keystore AES-GCM을 사용한다. Android cloud·device-transfer backup은 차단한다. |
| REST 인증 | `Authorization: Bearer` → [`dependencies.py`](../apps/server/app/dependencies.py)의 `CurrentUser` → active·verified·현재 generation 확인. SSO mode에서는 앱별 edge secret, 현재 `Remote-User == User.sso_subject`, exact canonical `Remote-Groups`도 모든 bearer HTTP 요청에서 검사한다. |
| WS 인증 | query/cookie가 아니라 첫 `JOIN_ROOM`/`JOIN_ANNOTATIONS` frame의 access token을 검증하고 membership을 확인한다. SSO mode에서는 같은 handshake의 trusted edge secret, `Remote-User == User.sso_subject`, exact canonical `Remote-Groups`도 요구하며, transport 명령마다 현재 domain role을 다시 읽는다. |
| 역할 | 중앙 SSO는 `user < admin < chief-admin`이며 non-chief는 `access-feelmyrythm` grant가 있어야 앱에 들어온다. aggregate auth inventory와 credential/session cleanup은 admin 이상이다. 앱 도메인은 별도 `member < leader < owner`이고 중앙 admin도 이를 우회하지 않는다. owner는 그룹·멤버, leader 이상은 프로젝트·레퍼토리·템포맵·악보·방 transport를 관리한다. annotation은 작성자 또는 leader 이상의 별도 규칙을 적용한다. |

앱 내부에는 IP 기반 rate limiter, CAPTCHA, trusted proxy IP parser가 없다. email별 cooldown과 bcrypt semaphore는 애플리케이션 보호층이고, 대규모 abuse 제한은 신뢰 가능한 nginx/CDN·메일 provider에서 별도로 구성해야 한다.

### 6.3 CORS·HTTP·PWA 보안 설정

| 위치 | 적용 내용 | 주의점 |
| --- | --- | --- |
| [`main.py`](../apps/server/app/main.py) CORS | 설정된 origin, credentials, GET/POST/PUT/PATCH/DELETE/OPTIONS, Authorization/Content-Type만 허용 | WebSocket에는 CORSMiddleware가 적용되지 않는다. WS의 실질 경계는 first-frame bearer+membership이며 SSO mode에서는 edge subject+secret까지 포함한다. |
| [`nginx.conf`](../nginx/nginx.conf) | `nosniff`, frame deny, base/object/frame CSP, strict referrer, HSTS, API `no-store`, index no-cache, hash asset immutable | direct Uvicorn/Vite 개발 경로에는 같은 nginx header가 없다. 현재 CSP는 완전한 `script-src` allowlist가 아니다. |
| [`vite.config.ts`](../apps/web/vite.config.ts) PWA | `/api`를 navigation/runtime cache에서 제외하고 공개 image/font와 renderer만 cache | 인증 API를 Workbox Cache Storage에 넣지 않는다. |
| [`pwaCache.ts`](../apps/web/src/lib/pwaCache.ts) | 구형 `fmr-api` cache 삭제 → 안전 generation worker 제어권 → legacy worker 종료 → 재삭제 | 어느 단계든 증명할 수 없으면 `main.tsx`가 앱 mount를 거부한다. |

### 6.4 배치와 스케줄러: 무엇이 실제로 존재하는가

Celery, RQ, APScheduler, Kubernetes CronJob이나 OS cron은 없다. API process lifespan에 다음 세 worker가 붙는다.

| 구성요소 | 종류 | trigger·주기 | 내구성·다중 process 의미 |
| --- | --- | --- | --- |
| [`MailDeliveryManager`](../apps/server/app/mailer.py) | 이벤트성 bounded thread queue. 정기 batch가 아님 | 가입·reset·탈퇴 요청이 enqueue. worker 기본 2, queue 128, shutdown drain 5초 | memory queue라 process 재시작 후 복구·자동 retry가 없다. cooldown attempt는 enqueue 전에 DB commit한다. |
| [`StorageLifecycleWorker`](../apps/server/app/storage_lifecycle.py) | 주기 worker + 제한 batch | 기본 30초마다 stale pending reap, local temp cleanup, due deletion 최대 100개 claim | `StorageDeletionJob`, `FOR UPDATE SKIP LOCKED`, lease 300초, 5초→최대 3600초 backoff로 내구·다중 worker 안전 |
| [`RoomManager`](../apps/server/app/rooms.py) cleanup | 주기 in-process housekeeping | 기본 30초마다 빈 방·TTL 기본 1800초 확인 | room registry는 process memory다. 현재 realtime 방 상태는 단일 server process 전제이며 storage outbox처럼 replica 간 공유되지 않는다. |

브라우저의 [WorkerSchedulerTimer](../packages/audio/src/scheduler.ts)는 25ms 간격으로 예약을 갱신한다. 단독 120ms, 웹 합주 2초까지 예약하며 첫 tick 전에 Blob을 해제하지 않는다. 시작 시 로딩 실패에 한해 같은 코드를 data URL로 한 번 다시 시도한다. 20ms를 넘겨 놓친 가청 클릭은 [useMetronome](../apps/web/src/lib/useMetronome.ts)이 `fmr:missed-click`으로 알린다. [브라우저 클릭 측정](../scripts/audio_quality/README.md)에서 프레임 지연·예약 누락·출력 측정을 구분한다. `requestAnimationFrame`은 시각화 loop이고, WS `while True`는 연결별 receive loop다. GitHub Actions도 push/PR/manual/Validate 완료 event 기반이며 cron schedule은 없다.

### 6.5 설정 원본과 환경변수

서버 설정의 단일 원본은 [`Settings`](../apps/server/app/config.py)다. 환경변수 prefix는 `FMR_`, 기본 env file은 process CWD의 `.env`다.

| 설정군 | 주요 변수 | 기본·검증 의미 |
| --- | --- | --- |
| 환경·DB | `FMR_ENVIRONMENT`, `FMR_DATABASE_URL`, `FMR_AUTO_CREATE_SCHEMA` | 로컬 초기 설정은 SQLite와 Alembic을 사용한다. 명시적인 자동 생성은 일회성 시험에서 쓴다. 운영은 PostgreSQL과 `false`를 강제하고 Alembic만 사용 |
| Portfolio auth | `PORTFOLIO_BRANCH`, `PORTFOLIO_AUTH_MODE`, `FMR_DEPLOYMENT_PROFILE`, legacy `FMR_SSO_ENABLED`, `FMR_SSO_EDGE_SECRET_FILE` (`FMR_SSO_EDGE_SECRET` fallback) | 공통 resolver는 `dev → local`, `main → sso`를 강제하고 다른 브랜치는 거부한다. local checkout은 Git branch를 감지하고 CI/build/container는 branch와 mode를 명시한다. legacy SSO flag가 있으면 canonical mode와 정확히 일치해야 한다. SSO는 32–4096 printable byte 앱 전용 edge secret을 강제하고 app SMTP/public email workflow를 닫는다. `managed_local_sso`는 절대 local upload path를 추가하며 rootless host는 `cks:cks` mode-0640 secret file을 read-only bind하고 Compose는 UID 10001/GID 0을 사용한다. 서버는 container `root:root` mode 0640과 effective GID 0을 검증한다. |
| JWT | `FMR_JWT_SECRET`, `FMR_JWT_ISSUER`, `FMR_ACCESS_TOKEN_MINUTES`, `FMR_REFRESH_TOKEN_DAYS` | 운영 secret 32자 이상·알려진 placeholder 거부. 개발에서 생략하면 process-random이라 재시작 시 기존 token 만료 |
| Google | `FMR_GOOGLE_CLIENT_ID` | server ID-token audience. web build의 `VITE_GOOGLE_CLIENT_ID`와 같은 OAuth web client ID 사용 |
| link | `FMR_WEB_APP_BASE_URL`, verification/reset/delete 만료·재요청 초 | 운영 HTTPS·query/fragment 없음. 기본 link 만료 verification/reset 30분, delete 15분 |
| SMTP | host/port/from, username/password, STARTTLS/SSL | local-auth public email workflow에서만 host+from 필수. SSO mode에서는 중앙 account provider에 위임하고 app SMTP 설정을 거부한다. 인증 값은 쌍, 기본 587 STARTTLS |
| auth worker | mail worker count/capacity/shutdown, password verify concurrency | 기본 `2/128/5초/4` |
| network | `FMR_CORS_ORIGINS`, `FMR_PUBLIC_API_BASE_URL` | CORS는 JSON array. 운영 public API는 HTTPS absolute URL |
| storage | backend, local dir, max bytes, upload TTL, S3 bucket/region/endpoint | 현재 `managed_local_sso`는 절대 local dir과 사전 생성 external volume, standard는 S3 bucket·region을 강제한다. DB에는 어느 쪽도 물리 root가 아닌 상대 object key만 저장한다. boto3 자격증명은 표준 AWS provider chain 사용 |
| storage worker | enabled, interval, batch, lease, retry, pending grace, late guard, temp TTL | 운영 worker는 끌 수 없다. retry base≤max, redelete interval≤late guard 검증 |
| room | lead time, TTL, cleanup interval | 기본 `3000ms/1800초/30초` |

추가 설정 원본:

- Vite: [`vite.config.ts`](../apps/web/vite.config.ts). 웹 base `/feelmyrythm/`, mobile base `./`, dev API/WS proxy, PWA와 `VITE_GOOGLE_CLIENT_ID`를 담당한다.
- UI theme: [`tokens.css`](../packages/ui/src/tokens.css), [`theme.ts`](../apps/web/src/lib/theme.ts).
- 모바일: [`capacitor.config.ts`](../apps/mobile/capacitor.config.ts), iOS/Android manifest와 signing script.
- DB migration: [`alembic/env.py`](../apps/server/alembic/env.py)가 같은 `FMR_DATABASE_URL`을 사용한다.
- production runtime: [`docker-compose.prod.yml`](../docker-compose.prod.yml); secret 실제 값은 untracked `.env`와 provider credential store에 둔다.

## 7. 모노레포 지도

```text
FeelMyRythm/
├── AGENTS.md                     # 가장 높은 프로젝트 규칙과 구현 계약
├── docs/                         # 설계, UI, 반응형, 기능·회고·코드 가이드
├── packages/
│   ├── core/                     # 플랫폼 비의존 도메인 수학
│   ├── audio/                    # Web Audio·transport·tuner
│   ├── ui/                       # 토큰·primitive·BeatVisualizer
│   └── protocol/                 # OpenAPI 생성 TypeScript 타입
├── apps/
│   ├── web/                      # React 앱, IndexedDB, PWA
│   ├── mobile/                   # Capacitor, iOS/Android 프로젝트
│   └── server/                   # FastAPI, SQLAlchemy, Alembic, worker
├── e2e/                          # 사용자 흐름·반응형·PWA Playwright
├── scripts/audio_quality/        # 녹음 기반 drift·device offset 분석
├── nginx/nginx.conf              # 공개 prefix, SPA, API/WS proxy
├── docker-compose*.yml           # 개발·운영 컨테이너 토폴로지
└── .github/                      # CI, ARM64 이미지 smoke, 제한 배포
```

### 패키지 의존 방향

```mermaid
flowchart TD
  Core["packages/core"]
  Audio["packages/audio"]
  UI["packages/ui"]
  Protocol["packages/protocol"]
  Mobile["apps/mobile bridge"]
  Web["apps/web"]
  Server["apps/server"]
  OpenAPI["openapi.json"]

  Core --> Web
  Audio --> Web
  UI --> Web
  Protocol --> Web
  Mobile --> Web
  Server --> OpenAPI --> Protocol
```

`packages/core`에는 DOM, React, Web Audio, 네트워크 코드를 넣지 않는다. `packages/audio`도 서버 상태를 직접 알지 않고 이미 전개된 타임라인과 시간 매핑만 받는다.

## 8. 웹과 모바일의 실행 경로

### 브라우저 운영 경로

```mermaid
flowchart LR
  Browser["브라우저"] --> Public["https://bonifacio.work/feelmyrythm/"]
  Public --> Nginx["nginx"]
  Nginx -->|"/feelmyrythm/assets/*"| Static["해시 정적 자산\nimmutable"]
  Nginx -->|"/feelmyrythm/*"| SPA["index.html\nno-cache"]
  Nginx -->|"/feelmyrythm/api/*"| REST["FastAPI /api/*\nno-store"]
  Nginx -->|"/feelmyrythm/ws/*"| Socket["FastAPI /ws/*"]
```

- 브라우저 Vite `base`와 Router `basename`은 `/feelmyrythm/`이다: [`vite.config.ts`](../apps/web/vite.config.ts), [`paths.ts`](../apps/web/src/lib/paths.ts).
- [`main.tsx`](../apps/web/src/main.tsx)는 테마를 먼저 적용하고, 구형 Service Worker의 인증 API cache를 안전하게 제거한 뒤에만 앱을 마운트한다.
- [`App.tsx`](../apps/web/src/App.tsx)는 provider와 모든 화면 route의 출발점이다.

### Capacitor 경로

- `vite build --mode mobile`은 상대 경로 `./`를 사용해 [`apps/mobile/web`](../apps/mobile)로 출력한다.
- 네이티브 번들은 로컬 HTML을 열지만 REST/WS는 `https://bonifacio.work/feelmyrythm/api|ws`로 보낸다. [`paths.ts`](../apps/web/src/lib/paths.ts)의 `sessionInviteUrl`도 native에서는 `__FMR_MOBILE_SERVER_ORIGIN__`, browser에서는 현재 origin을 사용하고 공개 `APP_BASE`와 인코딩한 room ID를 결합한다.
- [`nativeAudio.ts`](../apps/mobile/src/nativeAudio.ts)가 Web Audio와 네이티브 오디오 clock 사이의 batch scheduling 경계를 제공하고, [`nativeBridge.ts`](../apps/mobile/src/nativeBridge.ts)가 keep-awake, haptics, system bar와 딥링크를 추상화한다.
- 설치 앱의 중앙 로그인은 시스템 브라우저에서 시작합니다. 앱은 한 번만 사용할 수 있는 확인 코드를 받으면 중앙 서비스와 교환하고, 보호된 계정 조회에서 같은 계정으로 확인된 뒤에만 로그인 정보를 기기에 저장합니다. 중앙 서비스의 기기 세션 발급과 서명된 iOS·iPadOS·Android 앱의 계정 전환, 초대, 로그아웃, 실시간 연결 검증을 마칠 때까지 출시는 보류합니다. 발급 전의 코드와 검증값은 메모리에서만 처리한다. 앱의 로그인 정보는 iOS Keychain 또는 Android Keystore에 보관한다.
- [기기 로그인](../apps/web/src/lib/mobileSso.ts)은 교환 코드가 돌아온 다음에만 응답 제한을 시작한다. 저장한 세션도 서버의 사용자 ID와 중앙 로그인 전용 상태를 대조한다. [앱 링크](../apps/mobile/src/deepLink.ts)는 첫 주소 확인과 실시간 수신을 분리하고, 이미 열린 방에 같은 초대가 들어와도 방문 기록을 추가하지 않는다.
- [`secureStorage.ts`](../apps/mobile/src/secureStorage.ts)는 브라우저 localStorage와 iOS Keychain/Android Keystore 경계를 분리한다.
- 웹 번들 변경 뒤에는 `corepack pnpm --filter @feelmyrythm/mobile sync`로 세 복사본과 동적 chunk까지 검증한다.

## 9. 핵심 도메인과 데이터 흐름

웹에서 개인 맵의 바로 재생과 구간 연습은 [MetronomePerformance](../apps/web/src/components/MetronomePerformance.tsx)를 공유한다. LocalTempoMaps는 검색 상태를 유지하며 선택한 기기 맵의 재생을 시작한다. MetronomePage는 곡을 지정하지 않은 홈에서 활성 구간 연습을 먼저 확인한다. EditorPage의 `practice=sections`는 곡 ID가 없는 경로에만 적용되고, [sectionPractice.ts](../apps/web/src/lib/sectionPractice.ts)는 연습 설정과 활성 여부를 별도 키로 저장한다.

### 템포맵


[validation.ts](../packages/core/src/validation.ts)의 저장 검증은 구간 BPM 20~400과 박자표 분자 최대 32, 도돌이표 총 연주 1~8회를 검사한다. [timeline.ts](../packages/core/src/timeline.ts)와 [tempo_limits.py](../apps/server/app/tempo_limits.py)는 반복·이동·분할·예비박까지 반영해 실제 전개 결과가 100,000마디와 250,000개 클릭 위치를 넘지 않는지 검사한다. 코어의 [전개 한도](../packages/core/src/timeline-limits.ts)는 앱에서 높일 수 없다. `assertPlayableTempoMap`과 `expandTimeline`은 같은 경로 검사에서 클릭 수를 확인한다. 전자는 이 단계에서 끝나고, 후자는 검사를 통과한 경우에만 마디별 박을 만든다. [연습 구간 안내](../apps/web/src/components/ScorePracticeLoop.tsx)는 `TimelineExpansionError.code`의 `range-order`(시작·끝 순서), `visit-limit`(마디 방문 한도), `click-limit`(클릭 한도)을 사용한다. 화면 문구가 번역되더라도 각 경우에 맞는 해결 방법을 유지한다.

[EditorPage](../apps/web/src/pages/EditorPage.tsx)는 승인된 원격 사본과 현재 탭의 임시 초안을 분리한다. 계정·곡·편집 권한을 확인한 뒤 임시 초안의 기준 버전과 최신본을 비교한다. 기기 원본을 메트로놈에서 바꾼 값은 [tempoRehearsal](../apps/web/src/lib/tempoRehearsal.ts)에서 연습 사본으로 저장한다. 원본 복귀는 `rehearsalMaps()`로 저장 대기열이 끝나면 기기 맵 목록을 다시 읽고, 재생할 수 있는 최신 원본만 선택한다. 화면을 나간 뒤 끝난 조회는 최근 사용 기록을 바꾸지 않는다. [outputCalibration](../apps/web/src/lib/outputCalibration.ts)은 계정·설치·출력 경로에 맞는 보정만 선택한다. 시각화 오프셋과 출력 보정은 따로 적용한다.
[`types.ts`](../packages/core/src/types.ts)의 `TempoMap`이 중심 타입이다.

```text
TempoMap
├── totalMeasures, anacrusis, countIn
├── sections[]
│   ├── measure 범위, meter, BPM, beat unit
│   ├── accent/subdivision
│   ├── rit./accel. target, aTempo immediate target
│   └── 기본 section-end fermata/breath
├── measureExpressions[]
│   ├── 고유 measure, tempoChange + optional endMeasure
│   ├── fermata.extraBeats + optional beat
│   └── breath.durationSec + countIn
└── jumps[]
    ├── repeat + volta endings
    ├── D.C. / D.S.
    └── Fine / Coda 이동
```

API 직렬화는 값이 없는 optional 필드를 `null` 대신 생략한다. [`schemas.py`](../apps/server/app/schemas.py)의 필드별 `exclude_if`가 저장 응답·최신본·revision 목록·특정 revision·MusicXML 초안에 함께 적용된다. 입력의 생략과 legacy `null`은 계속 받아들이고 유효한 `false`·`0`·빈 문자열은 보존한다.

마디별 표현은 같은 revision JSON의 `measureExpressions`에 저장하므로 별도 DB migration이나 WS 메시지가 필요하지 않다. Editor는 구간 분할 없이 임의의 마디를 편집한다. 마디 record가 있으면 그 마디의 페르마타·쉼표는 record만 사용하며 빈 `{ measure }`도 기존 section 끝 기본 표현을 해제하는 의미가 있다. record가 없는 마디만 기존 section 끝 표현을 사용한다.

rit./accel.은 해당 마디부터 optional `endMeasure`까지의 포함 범위에서 변화한다. span끼리 중복을 거부하고 구간 경계를 넘는 span도 우선 적용한다. 목표 BPM은 span이 끝난 뒤 시작되는 새 section 또는 다음 마디 템포 지시까지 유지한다. 서버와 코어는 앞선 mark·section의 박 위치별 템포·못갖춘마디를 반영해 방향을 검증한다. 아 템포는 `targetBpm`을 즉시 적용하고 끝 마디를 두지 않는다. 페르마타는 선택한 본박을 늘이며 optional `beat`를 생략하면 마지막 박이다. 쉼표는 해당 마디 뒤 무음 초와 필수 `countIn` boolean을 가진다. 유한한 양수·상한(추가 16박, 무음 300초)과 실제 존재하는 박을 검사하고 소수·`false`를 보존한다.

변환 흐름은 다음과 같다.

```mermaid
flowchart LR
  Map["TempoMap"] --> Validate["validateTempoMap"]
  Validate --> Expand["expandTimeline"]
  Expand --> Timeline["PerformanceTimeline"]
  Timeline --> Transport["TimelineTransport"]
  Transport --> Scheduler["LookaheadScheduler"]
  Scheduler --> Engine["WebAudioEngine"]
  Timeline --> Visual["audio-clock rAF 시각화"]
```

- 구조와 의미 검증: [`validation.ts`](../packages/core/src/validation.ts)
- 반복·볼타·D.C./D.S./Coda 전개: [`timeline.ts`](../packages/core/src/timeline.ts)
- 편집 화면: [`EditorPage.tsx`](../apps/web/src/pages/EditorPage.tsx)
- 웹 통합 transport: [`useMetronome.ts`](../apps/web/src/lib/useMetronome.ts)

`expandTimeline`은 해당 마디의 모든 방문에 페르마타·쉼표를 넣고 실제 다음 연주 항목의 박자·템포로 `resumeCountIn`을 만든다. 재진입 예비박은 기존 마디·pass를 추가하지 않으며 맵의 `countIn.measures`만큼 지속한다. 마지막 항목은 무음·늘임 꼬리만 유지한다. [`scheduler.ts`](../packages/audio/src/scheduler.ts)는 마지막 클릭을 처리한 뒤에도 전체 `totalDurationSec`까지 재생 수명을 유지한다. hook과 공용 visualizer는 같은 타임라인의 상태를 메트로놈·세션·악보에 전달하므로 표시용 타이머로 재개 시각을 만들지 않는다. 페르마타의 박 번호와 쉼표의 `쉼` 표시도 이 frame에서 구분한다.

### 결정론적 앙상블 동기화

```mermaid
sequenceDiagram
  participant L as 리더 웹
  participant S as FastAPI 방 서버
  participant M as 멤버 웹
  participant A as 각 기기의 오디오 엔진

  L->>S: 방 생성(repertoire, pinned revision)
  L->>S: WS clock=4, JOIN_ROOM, PING
  M->>S: WS clock=4, JOIN_ROOM, PING
  S-->>L: PONG(t0, serverReceiveTimeNs, serverSendTimeNs)
  S-->>M: PONG(t0, serverReceiveTimeNs, serverSendTimeNs)
  M->>A: 준비 클릭 → prepareAudio
  M->>S: READY
  L->>A: 시작 클릭 → prepareAudio
  L->>S: CMD_START(measure, pass, count-in)
  S->>S: 최신 권한·유효 anchor 검증
  S-->>L: TRANSPORT(serverStartTimeNs, pinned revision)
  S-->>M: TRANSPORT(serverStartTimeNs, pinned revision)
  L->>A: server→performance→audio 시간 변환 후 로컬 예약
  M->>A: server→performance→audio 시간 변환 후 로컬 예약
```

새 소켓이 열리면 이전 시계 추정과 방 상태를 비우고 입장 응답 뒤 80ms 간격으로 유효한 시계 표본 10개를 모은다. 서버 처리 시간을 뺀 왕복 시간이 가장 짧은 표본으로 시작하고 이후 10초마다 측정한다. 최신 표본을 지연으로 보류하면 300ms 뒤 같은 회차에서 한 번만 다시 측정한다. 다음 회차 이후의 재측정 응답은 무시한다. 옵션 없는 연결의 PONG은 수신 시각만 담으며, 새 클라이언트도 이 형식을 읽는다. 유효한 PONG은 시계 보정 채택 여부와 관계없이 32초 응답 기한을 갱신한다. `RoomSnapshot.rttMs`와 `clockUpdatedAtMs`는 시계 갱신에 사용한 표본과 갱신 시각이다. 이상치로 보류한 최신 왕복 시간은 `deferredRttMs`로 전달하며, 참가자 보고에는 이 최신 측정값을 사용한다. 수동 보정이 없는 웹 기기에서는 최근 출력 프레임과 단조 시계가 가리킨 같은 순간을 이용해 클릭 시각을 예약한다. 첫 프레임이 늦으면 보이는 탭에서만 시작 전 예약 여유 안에서 잠깐 재확인한다. 수동 보정값이 있거나 기한 안에 출력 프레임 쌍을 얻지 못하면 엔진의 출력 지연을 사용한다. 취소된 요청은 대기에서 돌아와도 재생을 예약하지 않는다. [시계 측정식](./DESIGN.md#62-시계-동기-ntp-유사-ws-위에서)

`prepareAudio(): Promise<void>`는 사용자 제스처에서 엔진 생성·시작을 공유하고 클릭 예약·rAF·Keep Awake·playing 상태를 시작하지 않는다. 중복 준비는 같은 startup을 기다리며 stop·unmount로 취소된 준비는 `AbortError`로 끝나고 새 재생 수명을 건드리지 않는다. 진행 중인 방의 미준비 참가자는 `소리 켜고 합류` 클릭 뒤 다음 마디 경계에 합류한다. `악보 보기`는 세션 route와 오디오 수명을 유지하며 방의 고정 revision을 소비하고, 편집본은 새 방에 적용한다.

`MetronomePosition`과 `BeatFrame`의 optional `isWaiting`은 예약 뒤 첫 오디오 전의 표시 상태다. 최종 재생 anchor의 마디·pass·section·박 수를 예약 대기와 예비박까지 유지하며, 첫 오디오 전에는 박 강조·announcement·반응 배경을 억제한다. 표시 anchor는 기존 오디오 예약 시각을 변경하지 않는다.

예비박 팝업은 [`BeatVisualizer`](../packages/ui/src/BeatVisualizer.tsx)의 공통 표시 경로에서 같은 오디오 frame/rAF를 읽는다. 별도 카운트다운 타이머·transport를 만들지 않고 시작·쉼표 뒤 재진입을 같은 비모달 카드로 표시하며, 본박 시작·정지 또는 예비박 off에서 제거한다. 카드의 라벨·`--count-in` 색·숫자·진입 마디는 표시 정보이며 focus나 정지·메뉴 조작을 변경하지 않는다. 메트로놈의 모바일 일반·집중 화면은 큰 숫자 visualizer만 카드를 표시하고 하단 원형·배경 progress의 예비박 중복을 억제한다. desktop/fullscreen·세션·단독 악보도 같은 표시를 쓰되 embedded score는 세션 카드만 사용한다. 기본 inline 모드는 기존 소비자와 호환 유지하고 짧은 악보 바는 가로형 카드를 사용한다.

중요한 코드:

- 순수 시계 추정: [`clock-sync.ts`](../packages/core/src/clock-sync.ts)
- server/performance/audio 매핑: [`clockMapping.ts`](../packages/audio/src/clockMapping.ts)
- WS 클라이언트와 재연결 정책은 [`roomClient.ts`](../apps/web/src/lib/roomClient.ts)에 있다. `SessionPage`는 방 정보와 템포맵 응답 및 본문에 있는 곡 ID·버전을 대조한 뒤 연결한다. 입장에 사용한 토큰이 거부되면 API 클라이언트가 현재 토큰을 확인한다. 네트워크가 돌아와도 갱신이 끝나기 전에 중복 입장하지 않으며 연결을 닫으면 그 갱신 결과를 무시한다.
- 서버 방·revision·anchor 고정: [`rooms.py`](../apps/server/app/rooms.py)
- WS envelope 처리: [`ws.py`](../apps/server/app/ws.py)

서버는 클릭 event를 스트리밍하지 않는다. 이 원칙을 깨면 네트워크 jitter가 곧 오디오 jitter가 된다.

## 10. 서버 도메인과 영속 데이터

```mermaid
flowchart TD
  User["User"] --> Membership["GroupMember + role"]
  Group["Group"] --> Membership
  Group --> Project["Project"]
  Project --> Repertoire["RepertoireItem"]
  Repertoire --> Tempo["TempoMapRevision"]
  Repertoire --> Score["Score"]
  Repertoire --> Log["PracticeLog"]
  Repertoire --> Todo["Todo"]
  Repertoire --> Session["PracticeSession"]
  Score --> Map["MeasureMap"]
  Score --> Annotation["Annotation"]
  User --> Calibration["DeviceCalibration"]
  Score -.->|삭제 outbox| DeleteJob["StorageDeletionJob"]
```

모델의 실제 선언은 [`models.py`](../apps/server/app/models.py), 입력·출력 검증은 [`schemas.py`](../apps/server/app/schemas.py)에서 본다. 주요 router는 다음과 같이 나뉜다.

| Router | 파일 | 책임 |
|---|---|---|
| 인증·사용자 | [`routers/auth.py`](../apps/server/app/routers/auth.py) | 이메일 completion/reset, Google, token rotation, 계정 삭제 |
| 그룹·프로젝트 | [`routers/groups.py`](../apps/server/app/routers/groups.py) | role 기반 CRUD와 멤버십 |
| 레퍼토리·템포맵·연습 | [`routers/repertoire.py`](../apps/server/app/routers/repertoire.py) | revision, access, log/todo |
| 악보 | [`routers/scores.py`](../apps/server/app/routers/scores.py) | 업로드, metadata/map, annotation, MusicXML |
| 방 | [`routers/rooms.py`](../apps/server/app/routers/rooms.py) | 방 생성·조회 |
| 캘리브레이션 | [`routers/calibrations.py`](../apps/server/app/routers/calibrations.py) | 기기·출력별 offset |

[`main.py`](../apps/server/app/main.py)의 lifespan이 DB, mail queue, storage lifecycle worker, RoomManager를 조립하고 종료 순서를 책임진다.

현재 Alembic chain은 [`alembic/versions`](../apps/server/alembic/versions)에서 확인한다.

```text
b881b6589baa  initial schema
  → 72d06f7d91c4  email verification + auth generation
    → b44b9e7c2d10  secure auth completion/reset/delete attempts
      → c7f2a9d4e6b1  staging upload + durable storage deletion outbox
        → e3a1f6c9b2d4  persistent OMR draft jobs
          → f4c8d1a2b3e5  immutable portfolio SSO subject
            → aa4c932fd127  accompaniment
            → b718c2d90ea4  saved practice versions
            → b86328a0c9d4  speed
            → c1389aec54d7  loop
            → e0a6b3df4281  file accompaniment without OMR
            → f159bd680cad  selected part names and beat clicks
            → bc48e5c7a1d2  version tags
            → d7c2e91a8b54  movement files
            → e63a7fb2d941  pinned score metadata
            → fa51c619d826  concert pitch
            → b18298af35e7  room transport version
            → ac7227211d38  account deletion review
            → c3704caf8df1  unresolved assignee and legacy metadata lengths (head)
```

[`alembic/env.py`](../apps/server/alembic/env.py)는 `Settings.database_url`로 Alembic URL을 덮어쓴다. 운영은 `AUTO_CREATE_SCHEMA=false`와 Alembic을 강제하고, 개발의 `create_all`은 fresh SQLite 편의를 위한 별도 경로다.

초기 운영판이 `Base.metadata.create_all()`로 만든 PostgreSQL DB에는 `alembic_version`이 없다. root revision은 이 상태에서 정확한 legacy table·column signature를 먼저 검사하고, 일치할 때만 기존 table을 `fmr_legacy` schema로 옮긴 뒤 새 revision schema를 만들고 사용자·그룹·곡·템포맵·악보 metadata·measure map·주석·연습 기록·할 일·calibration row를 같은 migration transaction에서 복사한다. 기존 `stored_name`은 backend-neutral object key로 유지하므로 local volume을 계속 쓰거나 선택적으로 S3에 같은 key로 이관할 수 있다. 변환이 끝나면 임시 schema를 제거하며, signature가 다르면 임의 stamp나 부분 변환 없이 실패한다. 실제 PostgreSQL 회귀 테스트는 별도 임시 DB에서 이 upgrade와 row 보존을 검증한다.

기존 PostgreSQL 구조의 전체 열·자료형·필수 여부·키는 [legacy_import.py](../apps/server/app/legacy_import.py)에서 대조한다. 중복 파일은 [운영 절차](OPERATIONS.md)에 따라 복구 사본에서 먼저 분리한다. PostgreSQL 이행은 현재 데이터베이스의 트랜잭션 잠금으로 직렬화한다. f159bd680cad의 반주 파트 이름은 구조 변경을 확정한 뒤 [migration_backfill.py](../apps/server/app/migration_backfill.py)에서 128행씩 처리한다. 중단된 위치와 해당 묶음의 변경을 같은 트랜잭션에 확정한다.

## 11. 인증·오프라인·캐시 경계

악보 변경이 403으로 거절되면 `ScoresPage`의 `recheckDeniedWrite`가 접근 정보를 다시 불러온다. 곡 접근 요청 자체가 403·404일 때 기존 무효화 경로를 사용한다. `EditorPage`는 원격 JSON 읽기와 교체 확인 후 `fetchProjectAccess`를 호출하고 `sourceGeneration`으로 이전 곡이나 계정의 응답을 버린다.

원격 마디 위치 저장 시각은 맵 행의 `mapSavedAt`에 넣는다. 정상적으로 맵이 없던 경우에는 같은 트랜잭션의 악보 행에 `emptyMapSavedAt`을 남긴다. 두 필드는 선택 사항이며 일반 악보·맵 객체로 내보내지 않는다. 필기 색인은 같은 세대의 저장을 마친 뒤에만 `ready`와 `savedAt`을 함께 공개한다.

### 인증

- 브라우저 인증 상태는 하나의 `fmr.auth.session.v1` envelope로 저장한다: [`auth.tsx`](../apps/web/src/lib/auth.tsx).
- browser SSO는 stable central subject로 앱 계정을 storage profile과 무관하게 자동 연결·생성한다. 저장된 atomic session은 먼저 현재 edge subject 아래 검증해 재사용하며 권위 있는 거부에만 exchange한다. access/refresh token만으로는 충분하지 않고 동일 요청의 trusted edge secret과 현재 subject가 token 사용자에 묶여야 한다: [`auth.tsx`](../apps/web/src/lib/auth.tsx), [`sso.py`](../apps/server/app/sso.py).
- access token 401은 refresh를 single-flight로 회전한다. 세대가 바뀐 늦은 응답은 새 로그인 세션을 덮지 못한다: [`api.ts`](../apps/web/src/lib/api.ts).
- refresh endpoint의 확정 401만 세션을 제거한다. 네트워크 오류와 5xx는 기존 신원을 유지하고 재시도 가능한 오류로 전달한다.
- 네이티브 refresh token은 Keychain/Keystore에 두며 브라우저 저장소와 섞지 않는다.
- 이메일 링크의 계정 삭제 증명은 URL fragment를 즉시 제거한 뒤 런타임 메모리에만 둔다: [`accountDeletionChallenge.ts`](../apps/web/src/lib/accountDeletionChallenge.ts).

### IndexedDB v6

[`localDb.ts`](../apps/web/src/lib/localDb.ts)는 두 데이터 계층을 분리한다.

악보 목록은 `scores`·`remoteScores`의 `scoreSummary`·`scoreInstrument` 인덱스 키를 같은 읽기 트랜잭션에서 읽는다. 같은 곡에서는 기존처럼 악보 ID 순서를 유지한다. 악기명이 없는 악보도 기본 목록에 포함된다. v5로 처음 열 때 브라우저가 기존 행을 색인하며 새 업로드·수정·삭제와 색인 변경은 같은 IndexedDB 쓰기에 포함된다. 원격 목록을 받은 뒤 만료된 캐시를 정리할 때는 사용자·곡 범위의 기본 키만 읽는다. 원본과 반주 파일은 선택한 악보를 열 때 복원한다.

| 계층 | key | 쓰임 |
|---|---|---|
| 익명 로컬 데이터 | 로컬 entity ID | 로그인 없이 만든 템포맵·악보·필기·보정 |
| 원격 snapshot | `[userId, entityId]` 복합 key | 마지막으로 성공한 서버 응답의 사용자별 읽기 전용 fallback |

원격 fallback은 `TypeError` 계열 실제 network failure에서만 허용한다. 401/403/404/409/422/5xx를 캐시로 숨기지 않는다. v1/v2의 소유자 없는 원격 row는 안전하게 귀속할 수 없으므로 v3 migration에서 폐기한다.

프로젝트 필기 사본은 [scoreAnnotationCache.ts](../apps/web/src/lib/scoreAnnotationCache.ts)에서 계정과 곡별로 관리한다. 쓰기를 시작하면 목록을 잠그고, IndexedDB의 `remoteAnnotations` 교체 트랜잭션에서 기존 키를 읽은 직후 해당 요청이 여전히 최신인지 확인한다. 새 사본의 각 필기에 넣는 `cacheGeneration`은 목록의 `generation`과 일치해야 한다. 기존 사본은 다음 동기화부터 이 검사를 적용한다. 이 식별자는 서버의 필기 버전이나 내보낼 필기 본문에 포함하지 않는다.

### PWA

- 인증 API 응답은 Workbox Cache Storage에 저장하지 않는다: [`vite.config.ts`](../apps/web/vite.config.ts).
- 구형 `fmr-api` cache 삭제와 안전한 Service Worker 제어권 전환을 확인하기 전에는 앱을 마운트하지 않는다: [`pwaCache.ts`](../apps/web/src/lib/pwaCache.ts), [`main.tsx`](../apps/web/src/main.tsx).
- 렌더러·공개 이미지 같은 비인증 정적 자산만 별도 cache한다.

### 라이브러리 비용과 수명 (2026-11-12)

| 라이브러리 | 실제 사용 경로와 판단 | 적용한 개선 |
|---|---|---|
| PDF.js 6.2.108 | PDF 해석·폰트·worker는 유지한다. 페이지마다 Blob 전체 읽기와 문서 생성을 반복하던 비용이 문제였다. | [`PdfPage`](../apps/web/src/components/PdfPage.tsx)가 문서 로드와 페이지 렌더를 분리한다. 폭/DPR/페이지 변경은 문서를 재사용하고 이전 RenderTask를 취소한다. 보기 모드는 현재 페이지 완료 후 최대 400만 픽셀의 임시 canvas 한 장을 준비한다. 자동 추적 중에는 오디오 타임라인의 다음 방문 마디를 해당 파트의 마디 맵으로 찾아 쪽이 바뀔 때 이를 우선한다. 합주 대기 중에는 다음 매핑 쪽을 우선한다. 예상한 쪽이 400만 픽셀을 넘으면 제한 안에서 축소해 준비한다. 쪽을 넘긴 뒤 더 높은 해상도로 그린 화면이 완성될 때까지 축소본을 유지하고 교체 직후 임시 비트맵을 해제한다. 그 밖에는 인접 쪽을 준비한다. 예상 쪽만 바뀌면 본문은 다시 그리지 않는다. 같은 문서·폭·DPR에서 해당 페이지로 이동하면 브라우저가 다음 화면을 그리기 전에 복사한다. 완료 페이지 graphics는 cleanup, 교체·이탈은 문서 task를 destroy한다. 고해상도 canvas 변환은 PDF.js의 `transform` 인수로 전달한다. |
| OSMD 2.1.2 | 최신 온라인 문서의 dispose는 이 설치 버전에 없다. 내장 autoResize는 제거할 수 없는 window listener를 붙인다. | [`renderMusicXml`](../apps/web/src/lib/musicxml.ts)는 autoResize를 끄고 폭 변경만 관찰한다. AbortSignal로 observer·예약 frame·sheet를 정리하고 인스턴스마다 별도 surface를 사용해 늦은 load가 새 악보를 덮지 않게 한다. |
| fflate 0.8.3 | 압축 알고리즘은 유지한다. 모든 항목을 동기 해제하던 호출을 바꾼다. | unzipSync의 filter=false로 목록만 조사한 뒤 container와 선택 XML만 unzip의 비동기 경로로 해제한다. 입력/선택 XML 50 MiB, container 64 KiB, 항목 2048개 제한과 중복 이름 검증을 적용한다. META-INF XML을 악보로 선택하지 않는다. |
| 브라우저 Blob URL | 렌더 중 URL을 생성하면 StrictMode에서 버려진 렌더의 URL이 남을 수 있다. | [`ScoreImage`](../apps/web/src/components/ScoreImage.tsx)의 effect가 이미지 src와 URL 수명을 함께 소유한다. 교체·이탈 시 revoke하며 별도 상태 갱신 없이 표시한다. |
| react-markdown 10.1.0 | Markdown 문법과 안전한 출력 처리는 유지한다. | [`MarkdownContent`](../apps/web/src/components/MarkdownContent.tsx)를 memo화해 문자열 내용이 같은 부모 갱신에서 재파싱을 생략한다. |
| zustand / Radix Tabs | 현재 소스의 런타임 import가 없다. 인증은 AuthProvider, 악보 탭은 기존 직접 구현을 사용한다. | 직접 의존성과 더 이상 필요한 곳이 없는 전이 의존성을 lockfile에서 제거한다. 기존 번들에서도 사용되지 않았으므로 브라우저 크기 절감으로 주장하지 않는다. |
| idb / Radix Dialog·Toast / React Router / Capacitor | IndexedDB transaction·접근성·탐색·플랫폼 경계를 담당한다. | 교체의 성능 이득이 확인되지 않아 유지한다. Python의 SQLAlchemy/FastAPI·bcrypt·JWT·defusedxml도 정확성·보안 계약을 보존한다. |

기존 미커밋 기능을 포함한 조사 시점 작업 트리의 production 빌드에서 `ScoresPage` chunk는 78.38 → 83.38 kB(gzip 24.52 → 26.36 kB)였다. 비동기 압축 해제와 수명 관리 코드가 추가된 비용이며 초기 entry 202.98 kB와 App 189.31 kB는 같은 크기다. 실제 Chromium의 2페이지 PDF에서 1→2페이지 이동과 폭 390px 변경 후 Blob 읽기·PDF worker 생성은 각각 1회였고 서로 다른 페이지 그림과 canvas 폭 변경을 확인했다. 큰 MXL의 실제 worker 해제와 OSMD SVG 표시/폭 재계산도 확인했다. 전체 표시 시간·실기기 메모리의 백분율 개선으로 해석하지 않는다.

웹 PWA는 Workbox 설치 시 PDF.js·PDF worker·OSMD 정적 파일을 미리 받는다. 자바스크립트 파싱과 실행은 해당 형식을 처음 열 때 dynamic import로 시작한다. 기존 탭이 요청하는 예전 렌더러의 런타임 캐시는 같은 원점의 공개 `/feelmyrythm/assets/` 안으로 제한한다. 회귀는 [PDF 수명 테스트](../apps/web/src/components/PdfPage.test.tsx), [OSMD 수명 테스트](../apps/web/src/lib/musicxml-renderer.test.ts), [MXL 선택 해제 테스트](../apps/web/src/test/musicxml.test.ts)로 확인한다. 호출 횟수 검증과 실기기에서의 전체 표시 시간·메모리 측정은 구분한다.

### 악보 반주와 연습 사본

[scoreAccompaniment.ts](../apps/web/src/lib/scoreAccompaniment.ts)의 `partEntries`는 파일의 마디 순서에서 처음 소리 나는 음과 같은 시점의 화음을 찾는다. `buildAccompanimentTones`와 붙임줄의 식별 기준을 공유하고 `expandTimeline`과 같은 마디별·구간 끝 쉼 규칙을 적용한다. `OmrMeasureReview`와 `ScoreAccompanimentControls`는 같은 결과를 사용한다. 붙임줄 중간의 마디에서 시작할 때만 들리는 파트는 시작 가능한 마디를 안내하며, 실제 선택 구간의 소리는 `playbackIssue`에서 다시 검사한다.

악보 진입 시 `GET /api/scores/{id}/settings`는 악보와 마디 맵을 한 쿼리로 읽고 `omrEnabled`를 반환한다. `measureMap: null`은 아직 매핑하지 않은 악보다. 번호만 저장된 구형 맵은 `unmappedNumbers`로 알리고 실제 좌표를 넣어 `replaceUnmapped`를 요청해야 교체한다. 조회 오류는 빈 맵의 근거로 삼지 않는다. 저장 중 충돌 시 맵 버전과 사용자의 입력을 함께 보관한다.

[scoreAnnotations.ts](../apps/web/src/lib/scoreAnnotations.ts)는 마디 필기를 쪽별로 투영한다. [legacyScorePen.ts](../apps/web/src/lib/legacyScorePen.ts)는 구형 `strokes`의 점 목록과 원문을 분리해 보관한다. 쪽이나 정규화된 위치를 알 수 없는 획은 건너뛰고 복원 여부를 안내한다. [annotatedPdf.ts](../apps/web/src/lib/annotatedPdf.ts)는 페이지의 보이는 영역과 회전을 반영해 그리며 필기 ID 기준 반영 수와 실제 배치 수를 구분한다.

개인 버전은 [PracticeLibrary](../apps/web/src/components/PracticeLibrary.tsx)와 [localDb](../apps/web/src/lib/localDb.ts)를 함께 읽는다. 생성·삭제 시 `practiceVersionSummaries`와 `practiceVersions`를 함께 처리한다. 이름·그룹·태그를 정리할 때는 요약만 갱신한다. [practiceLabels](../apps/web/src/lib/practiceLabels.ts)가 편집 시작값과 최신값을 비교해 겹치지 않는 변경을 합친다. 두 악보 보관함은 `practiceCopyLabels`로 검색·페이지 이동·활성 행 재배치 전에 동명 버전의 표시 번호를 계산한다. 삭제할 때는 확인창에 그 번호와 태그를 다시 보여 주고 선택한 ID만 삭제한다. 상세를 열 때 두 store를 같은 transaction으로 읽고 최신 요약의 분류를 적용하므로 이전 WebKit의 바이트·Blob 첨부를 다시 기록하지 않는다.

`musicxml-accompaniment.ts`는 음높이·시작·길이를 읽는다. `scoreAccompaniment.ts`가 공통 코어의 마디 시계를 이용해 반복과 표현을 반영하고 오디오 스케줄러가 클릭과 같은 시계에 합성음을 예약한다. `musicxml-layout.ts`의 화면 좌표는 저장된 수동 매핑이 없는 마디를 보완한다. PDF 인식 작업은 `omr_geometry.py`에서 이미지 폭·높이와 마디 경계, 음표 열을 읽는다. 작업 파일의 경로는 공유용 XML에서 제거한다.

`ScoreAccompaniment`는 악보당 검토본과 승인본 각 한 건을 압축해 보관한다. 상태 조회에서는 음표 본문을 읽지 않는다. `GET /api/scores/{id}/accompaniment`는 승인본을, 리더의 `draftJobId` 조회는 그 검토본을 반환한다. 승인·해제 PUT은 이전 승인 ID를 검증한다. 리더가 확인한 PDF·이미지용 파일은 `PUT /api/scores/{id}/accompaniment/file`에서 압축을 푼 MusicXML 본문과 원래 파일 이름을 받는다. 이 경로는 OMR 설정과 독립적으로 승인본을 만든다. 지연된 인식 작업은 초안만 갱신한다. 브라우저 IndexedDB v4에 추가한 `practiceVersionSummaries`와 `practiceVersions`는 로컬 악보 전용이다. 목록을 열면 요약 정보를 읽고 해당 버전을 선택할 때 전체 사본을 복원한다.

`RecognizedAccompaniment`는 승인 상태와 본문의 ID를 대조한다. 불일치 시 상태를 한 번 더 읽고 그래도 다르면 사용자가 상태와 본문을 함께 조회하도록 한다. 새 후보를 확인하다 연결에 실패한 경우에만 같은 사용자·악보에서 이미 선택한 승인본을 계속 쓴다. 접근 거부·서버 오류는 이전 응답으로 가리지 않는다. 공유 해제 성공은 상태 재조회 전에 선택을 지운다.

리더 이상의 `GET /scores/{id}/omr-drafts/latest`는 생성 시각과 ID 역순으로 최근 인식 작업을 반환한다. 이력이 없으면 본문은 `null`이다. 생성 요청은 마디 맵의 쓰기와 같은 악보 잠금 안에서 revision을 검사하고 대기·실행 중인 작업을 재사용한다. SQLite는 갱신 시각을 보존하는 쓰기로 직렬화하고 PostgreSQL은 부모 행 잠금을 사용한다. 동기 HTTP 처리 스레드는 커밋한 작업 ID를 작업자 이벤트 루프에서 큐에 넣는다. 종료 도중 남은 대기 행은 다음 기동 때 다시 읽는다. 클라이언트는 현재 사용자와 악보에 해당하는 작업만 폴링한다. 저장된 작업은 10초 간격으로 한 번에 64건까지 다시 확인하고 성공과 실패 모두 선점 당시 시각을 대조해 확정한다. 최근 작업이 실패해도 이전 후보의 추가 악장을 받을 수 있다면 `retainedMovementJobId`를 사용한다.

Audiveris의 큰 JPEG 입력은 `app/omr_image.py`에서 파일 시그니처로 확인한다. 2천만 픽셀까지는 원본을 그대로 전달한다. 더 큰 순차 JPEG는 압축 단계에서 먼저 축소하고 EXIF 표시 방향을 적용해 색과 비율을 보존한 임시 PNG로 인식한다. 이 파일은 작업이 끝날 때 폐기하고 PDF·이미지 다운로드 키는 원본을 가리킨다.

브라우저의 MusicXML 파서와 서버의 동반 파일 검증은 동일한 기본 General MIDI 드럼 키를 지원한다. 0부터 세는 키는 35–38, 40–53, 55–57, 59이다. `note/instrument@id`를 같은 `score-part`의 `score-instrument@id`와 `midi-instrument@id`에 연결하고 `midi-unpitched` 값에서 1을 뺀다. 음표의 참조가 생략된 경우 선언된 악기가 하나일 때만 연결한다. 채널·뱅크·프로그램이 명시되면 각각 10·1·1이어야 한다. 중복 선언이나 잘못된 참조가 있는 타격은 생략한다. 마디 중간에 매핑이 바뀌면 그 박 위치부터 새 키를 적용한다. 지원하는 설정으로 돌아오면 이후 타격을 다시 연주한다. 보표의 `display-step`·`display-octave`는 렌더링에만 쓰인다. 재생 타격은 `percussion: true`와 MIDI 키를 전달하며 음높이 조옮김을 적용하지 않는다. 동반 파일을 보관할 때는 일부 타격을 생략해도 원본 XML을 유지한다. [MusicXML 타악기 표기](https://www.w3.org/2021/06/musicxml40/tutorial/percussion/) · [MIDI 키 번호 규칙](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/midi-unpitched/)

리더가 후보 원본을 조회하면 `reviewMessages`에 파트·마디·성부·보표·음높이와 4분음표 단위의 시작·원래 길이·재생 길이가 들어간다. GET의 `draftJobId`와 `trimMeasureOverruns=true`는 교정한 비공개 미리듣기를 만든다. 같은 선택을 PUT으로 승인해야 멤버와 공유 버전의 응답도 `trimMeasureOverruns: true`와 같은 XML·교정 목록을 받는다. 마디 시작 위치나 종료 시간을 확정할 수 없으면 교정 요청은 422다. 같은 작업의 길이 처리를 바꿀 때는 `preserveVersions=true`로 새 승인본을 요청한다. 저장된 버전이 사용하는 원본을 덮는 요청은 409다. 검토 정보 `review`에는 `tempoMapRevision`, `measureMapRevision`과 XML 순서 기준의 `checkedParts`를 보낸다. 다른 사용자가 먼저 맵을 바꾸면 승인 전에 다시 확인한다. 명시적 공유 해제는 이전 버전의 반주 접근도 함께 해제한다. 원본은 이전 형식의 gzip XML을 유지한다. 교정 공개본은 기존 칼럼에 버전 표시, MusicXML, 교정 목록을 함께 압축해 고정한다. [서버 검토 및 저장 형식](../apps/server/app/omr_review.py)

## 12. 악보 객체의 생명주기

브라우저는 업로드 주소 요청과 원본 전송에 같은 취소 신호를 보낸다. 주소 응답 전 중단돼 식별자를 모르는 요청은 만료 정리기가 처리한다. 식별자가 있으면 확정 전까지 미완료 상태만 삭제하며 완료 요청과 결과 복구에는 취소 신호를 넘기지 않는다. 원본 전송의 413도 API 오류로 유지해 크기 안내를 통일한다.

외부 임시 객체는 `_process_claim`에서 삭제 시작 시각을 잡아 `_finalize_success`에 전달한다. 보호 기한 전에 시작한 삭제는 응답이 기한을 지나 도착해도 다시 예약한다. 작업 소유권 확인과 실패 시 재시도는 그대로 적용한다.

악보 metadata와 객체 저장소는 한 트랜잭션으로 묶을 수 없기 때문에 staging과 durable outbox를 사용한다. 악보 표시 이름은 최대 255자로 보존하고 임시·최종 객체에는 짧은 이름과 식별자를 사용한다. 네트워크가 끊겨 완료 응답을 받지 못한 경우에는 같은 식별자로 등록 결과를 확인한다. 취소는 `pendingOnly=true`로 대기 중인 악보에 한정한다.

로컬 요청은 본문을 비동기로 받아 제한된 작업자에게 디스크 쓰기와 잠금 대기를 맡긴다. 전송 전 조회 트랜잭션을 종료하고 업로드가 끝나면 다시 행을 잠가 만료·상태·바이트 수를 확인한 뒤에만 임시 파일을 교체한다. MusicXML은 권한 검사가 끝나면 DB 연결을 돌려주고 전용 작업자에서 읽고 분석한다.

```mermaid
stateDiagram-v2
  [*] --> Pending: presign + pending Score commit
  Pending --> Staging: client가 staging key에 업로드
  Staging --> Ready: complete가 final key로 promote 후 ready commit
  Pending --> ReapQueued: 만료 + grace 초과
  Ready --> DeleteQueued: score·parent·account 논리 삭제와 outbox commit
  ReapQueued --> Deleted: worker가 멱등 삭제
  DeleteQueued --> Deleted: lease·backoff worker가 멱등 삭제
  DeleteQueued --> DeleteQueued: 실패 시 무한 재시도
```

- 저장소 adapter: [`storage.py`](../apps/server/app/storage.py)
- outbox enqueue·stale pending reaper·lease worker: [`storage_lifecycle.py`](../apps/server/app/storage_lifecycle.py)
- 스키마 migration: [`c7f2a9d4e6b1_durable_storage_lifecycle.py`](../apps/server/alembic/versions/c7f2a9d4e6b1_durable_storage_lifecycle.py)

삭제 API의 `204`는 “DB의 논리 삭제와 물리 삭제 작업 등록이 원자적으로 끝났다”는 뜻이다. S3 삭제 완료를 동기적으로 뜻하지 않는다.

## 13. 처음 코드를 읽는 권장 순서

| 단계 | 읽을 파일 | 확인할 질문 |
|---:|---|---|
| 1 | [`AGENTS.md`](../AGENTS.md), [`README.md`](../README.md) | 절대 깨면 안 되는 운영·브랜치·동기화 규칙은 무엇인가? |
| 2 | [`DESIGN.md`](DESIGN.md), [`RESPONSIVE_UX.md`](RESPONSIVE_UX.md) | 제품의 도메인 모델과 화면 적응 계약은 무엇인가? |
| 3 | [`core/types.ts`](../packages/core/src/types.ts), [`validation.ts`](../packages/core/src/validation.ts) | 유효한 템포맵이란 무엇인가? |
| 4 | [`core/timeline.ts`](../packages/core/src/timeline.ts), [`clock-sync.ts`](../packages/core/src/clock-sync.ts) | 악보 순서와 서버 시간이 어떻게 결정론적으로 계산되는가? |
| 5 | [`audio/transport.ts`](../packages/audio/src/transport.ts), [`scheduler.ts`](../packages/audio/src/scheduler.ts), [`webAudioEngine.ts`](../packages/audio/src/webAudioEngine.ts) | 타임라인이 언제 실제 클릭으로 바뀌는가? |
| 6 | [`App.tsx`](../apps/web/src/App.tsx), [`AppShell.tsx`](../apps/web/src/components/AppShell.tsx) | provider, route, 포커스·내비게이션 경계는 어디인가? |
| 7 | [`useMetronome.ts`](../apps/web/src/lib/useMetronome.ts), [`roomClient.ts`](../apps/web/src/lib/roomClient.ts) | 로컬 재생과 동기 재생이 어디서 합쳐지는가? |
| 8 | 관심 화면의 [`pages`](../apps/web/src/pages)와 대응 [`lib`](../apps/web/src/lib) | 화면 state와 API/cache 책임이 잘 분리됐는가? |
| 9 | [`models.py`](../apps/server/app/models.py), [`schemas.py`](../apps/server/app/schemas.py), [`main.py`](../apps/server/app/main.py) | DB, wire schema, runtime 조립이 어떻게 연결되는가? |
| 10 | 관련 server router와 테스트 | 권한·revision·rollback·409 계약은 어디서 보장되는가? |
| 11 | [`nginx.conf`](../nginx/nginx.conf), [`docker-compose.prod.yml`](../docker-compose.prod.yml), [CI](../.github/workflows/ci.yml), [deploy](../.github/workflows/deploy.yml) | 코드가 실제 운영 경로로 어떻게 나가는가? |

## 14. 자주 하는 변경의 안전한 경로

### 템포맵 필드를 추가할 때

1. `packages/core/src/types.ts`
2. `packages/core/src/validation.ts`와 `timeline.ts`
3. core fixture·단위 테스트
4. `apps/server/app/schemas.py`의 동등한 wire 검증
5. OpenAPI 재생성: `corepack pnpm protocol:generate`
6. Editor와 API serialization
7. server·web·Playwright 회귀

코어 타입만 바꾸거나 서버의 `dict`만 넓게 허용하면 저장은 되지만 재생할 수 없는 데이터가 생긴다.

### REST 계약을 바꿀 때

1. server schema와 router를 함께 수정한다.
2. 권한·409·rollback 테스트를 먼저 추가한다.
3. OpenAPI와 `packages/protocol`을 재생성한다.
4. 웹 API adapter를 수정하고 raw response cast를 피한다.
5. `protocol:check`, server test, web test를 실행한다.

### WS 동작을 바꿀 때

1. `schemas.py`의 discriminated message를 수정한다.
2. `rooms.py`에서 권한·anchor·revision 상태 전이를 정의한다.
3. `ws.py`는 envelope 입출력과 close code만 조정한다.
4. `roomClient.ts`, `SessionPage.tsx`, `useMetronome.ts`를 순서대로 연결한다.
5. server WS test와 mock WS Playwright를 모두 실행한다.

### UI·반응형을 바꿀 때

1. 색·간격·터치 크기는 [`tokens.css`](../packages/ui/src/tokens.css)와 [`primitives.css`](../packages/ui/src/primitives.css)부터 확인한다.
2. 전역 layout은 [`index.css`](../apps/web/src/index.css), 화면 state는 해당 page에 둔다.
3. 256/320/390/667×375/768/1440/2560과 `any-pointer: coarse`, 큰 글자, 키보드, reduced motion을 확인한다.
4. [`responsive.spec.ts`](../e2e/responsive.spec.ts)와 [`ux-accessibility.spec.ts`](../e2e/ux-accessibility.spec.ts)를 실행한다.

### DB·객체 생명주기를 바꿀 때

1. `models.py`와 새 Alembic head를 만든다.
2. DB commit 전에 외부 객체를 지우지 않는다.
3. 삭제는 outbox, 업로드는 staging→promote 원칙을 유지한다.
4. SQLite migration과 실제 PostgreSQL concurrency test를 모두 실행한다.

### 모바일 경계를 바꿀 때

1. 브라우저 fallback과 native 구현을 `nativeBridge`/`secureStorage` 뒤에 둔다.
2. 딥링크는 허용 host·path·fragment를 정확히 검증한다.
3. `sync` 뒤 웹·iOS·Android 세 자산 그래프를 검증한다.
4. 마지막 판단은 서명된 실기기 빌드에서 한다.

## 15. 구현과 로컬 개발 설정 순서

### 15.1 준비물과 기준 위치

필수 도구는 Node.js 22+, pnpm 10.34.9, Python 3.13, uv다. 모든 아래 명령은 별도 표시가 없으면 저장소 root에서 실행한다.

```bash
node --version
corepack pnpm --version
python3 --version
uv --version
```

먼저 [`AGENTS.md`](../AGENTS.md)의 브랜치·운영 DB 경계를 읽는다. `.env`, 실제 DB/S3/SMTP credential, mobile signing 자산은 커밋하지 않는다. 개발 편의를 위해 공용 `cksDB`를 로컬 stack에서 만들거나 지우지 않는다. `scripts/portfolio-auth-mode.sh print`로 현재 mode를 확인한다. 개발과 독립적인 가입·로그인·직접 접근은 `dev/local`에서만 가능하다. `main/sso`는 중앙 로그인과 edge secret이 필요한 출시 기준이다. 명시적 `PORTFOLIO_AUTH_MODE`로 이 매핑을 뒤집을 수 없다.

### 15.2 의존성 설치

```bash
corepack pnpm install --frozen-lockfile
uv sync --project apps/server --frozen --all-groups
```

`pnpm-lock.yaml`과 `apps/server/uv.lock`이 authoritative lockfile이다. 의존성을 의도적으로 바꿀 때만 lockfile을 갱신하고, 변경하지 않는 일반 설치에서는 `--frozen-lockfile`/`--frozen` 실패를 그대로 해결한다.

### 15.3 최소 개발용 `.env`

`dev`에서 `corepack pnpm dev:db init`을 실행한다. 이 명령은 루트 `.env`가 없을 때 다음 개발 설정을 쓴다. 기존 파일이 있으면 그대로 두므로 아래 값과 비교하고 셸에서 지정한 환경변수도 확인한다. [`.env.example`](../.env.example)은 운영용이라 개발용 계정 링크와 악보 전송에 사용할 수 없다.

```dotenv
FMR_ENVIRONMENT=development
FMR_DATABASE_URL=sqlite:///./apps/server/.data/local/dev.db
FMR_AUTO_CREATE_SCHEMA=false
FMR_STORAGE_BACKEND=local
FMR_LOCAL_UPLOADS_DIR=./apps/server/.data/local/uploads
FMR_WEB_APP_BASE_URL=http://localhost:5173/feelmyrythm
FMR_PUBLIC_API_BASE_URL=http://localhost:8000
FMR_OMR_ENABLED=false
```

- 웹과 공개 API 주소는 인증 링크와 원본 파일 전송에 각각 쓰인다. 로컬에서는 서버와 이행 명령 모두 루트의 같은 상대 경로를 사용한다. 악보 인식은 로컬 Audiveris를 설치하고 실행 경로를 확인한 뒤 켠다.
- 개발에서 `FMR_JWT_SECRET`을 생략하면 process마다 임시 secret이 만들어져 server 재시작 시 기존 token이 모두 무효화된다. session 지속이 필요하면 저장소 밖의 충분히 긴 개발 secret을 `.env`에 둔다.
- SMTP를 설정하지 않으면 [`DevelopmentMailSender`](../apps/server/app/mailer.py)가 가입·reset·탈퇴 link를 server log에 출력한다. 실제 메일 발송이 아니다.
- 운영용 S3, SMTP, PostgreSQL 설정을 로컬 기능 확인을 위해 억지로 채우지 않는다.

Google 로그인을 로컬에서 시험하려면 두 process에 같은 OAuth web client ID가 필요하다.

- server: root `.env`의 `FMR_GOOGLE_CLIENT_ID`
- Vite: `apps/web/.env.local` 또는 Vite process 환경의 `VITE_GOOGLE_CLIENT_ID`

Vite의 project root는 `apps/web`이므로 root `.env`의 `VITE_*`가 자동 주입된다고 가정하지 않는다.

### 15.4 개발 SQLite 초기화와 이전

최초 설치와 이후 버전 갱신 시 서버를 먼저 종료한다. 이미 사용 중인 자료가 있다면 데이터베이스와 같은 시점의 업로드 폴더를 백업한다. 저장소 루트에서 다음 두 명령으로 대상 SQLite 파일과 Alembic 버전을 대조한다.

```bash
corepack pnpm dev:db migrate
corepack pnpm dev:db check
```

`migrate`는 새 파일과 Alembic 이력이 있는 SQLite 파일에만 적용한다. `check`는 빈 파일을 만들지 않으며 서버 시작 전에도 자동 실행된다. `FMR_AUTO_CREATE_SCHEMA=true`는 일회성 시험에서만 사용한다. 기존 테이블에는 새 열이 추가되지 않으므로 구형 자동 생성 DB의 자료를 계속 사용할 때는 다음 절차를 따른다.

1. 서버와 DB를 연 프로그램을 모두 닫는다. 이전 DB와 업로드 폴더를 함께 보관하고, 저널이 남아 있다면 SQLite에서 정상 종료를 확인한다. 저널 파일을 임의로 지우지 않는다.
2. 아래 두 인자를 실제 이전 **개발용** 파일과 폴더로 바꿔 실행한다. 이 예의 옛 경로는 저장소 루트 기준이다.

   ```bash
   corepack pnpm dev:db copy ./dev.db ./apps/server/uploads
   ```

3. 명령은 이전 SQLite를 읽기 전용으로 열고 매번 새로운 `apps/server/.data/copy-…/` 폴더에 최신 이력을 갖춘 DB와 업로드 사본을 만든다. 과거 기준음 열이 없는 버전은 당시 기준인 440Hz로 복원한다. 지원하는 테이블·열, 행 수, 참조 관계, 준비된 원본 파일 유무와 기록된 크기를 확인한다. 알 수 없는 구조, 기존 이행 이력, 기호 링크 또는 파일 누락이 있으면 변환을 중단한다. [허용하는 이전 열](../apps/server/scripts/dev_database.py)을 확인하고 차이가 있으면 원본을 유지한 채 별도 변환을 준비한다.
4. 성공하면 출력된 `FMR_DATABASE_URL`과 `FMR_LOCAL_UPLOADS_DIR`을 함께 루트 `.env`에 반영하고 `FMR_AUTO_CREATE_SCHEMA=false`로 지정한다. `corepack pnpm dev:db check`를 실행한 뒤 서버에서 기존 연습 버전과 원본 악보를 다시 연다. 검증할 때까지 이전 파일은 모두 보관한다.

새 모델 필드를 추가할 때는 `models.py` 수정과 새 Alembic revision을 함께 만든다. SQLite 통과만으로 PostgreSQL row lock·`SKIP LOCKED`·경합 동작을 증명하지 말고 [`test_postgres_migration.py`](../apps/server/tests/test_postgres_migration.py)를 실제 PostgreSQL URL로 실행한다.

### 15.5 서버와 웹 실행

루트의 두 터미널에서 각각 한 줄씩 실행한다. 두 명령은 실제 체크아웃이 `dev`인지 확인하고 `local` 인증으로 시작한다.

```bash
corepack pnpm dev:server
corepack pnpm dev
```

- 브라우저는 `http://localhost:5173/feelmyrythm/`, 서버 상태는 `http://localhost:8000/api/health`에서 확인한다. Vite가 `/feelmyrythm/api`와 `/feelmyrythm/ws`를 로컬 서버로 전달한다. 5173번을 다른 프로그램이 쓰고 있으면 해당 포트를 비운 뒤 다시 시작한다.
- 웹 시작 직전 `build:workspace-libs`가 코어와 오디오를 순서대로 빌드한다. 개발 중 두 패키지의 원본이 바뀌면 Vite가 화면 전체를 새로 읽어 새 오디오 엔진과 상태를 함께 사용한다. 저장하지 않은 입력과 재생은 중단될 수 있다.

첫 회원가입을 시험할 때는 server log의 development verification URL을 복사해 같은 브라우저에서 연다. API schema는 `http://localhost:8000/docs`, raw OpenAPI는 `http://localhost:8000/openapi.json`에서 확인할 수 있다.

### 15.6 기능 구현 순서

일반적인 변경은 다음 순서가 가장 안전하다.

1. `AGENTS.md`와 관련 design/UI contract에서 불변 조건과 권한을 확인한다.
2. 플랫폼 비의존 도메인이면 `packages/core` 타입·validation·timeline과 단위 테스트부터 수정한다.
3. DB/wire 변경이면 `models.py` → Alembic → `schemas.py` → router/권한·경합 테스트 순서로 수정한다.
4. OpenAPI를 재생성하고 생성 diff를 검토한다.
5. web의 typed adapter와 page/hook을 연결한다. local/remote, offline-read-only, request ownership과 409 상태를 함께 설계한다.
6. route·접근성·반응형·실브라우저 회귀를 추가한다.
7. format, lint, type, unit, server, protocol, build, E2E 순으로 넓혀 검증한다.

```bash
corepack pnpm protocol:generate
git diff -- apps/server/openapi.json packages/protocol/src/openapi.ts
corepack pnpm protocol:check
```

`corepack pnpm check`에는 protocol regeneration diff 검사가 포함되지 않으므로 `protocol:check`는 별도로 실행한다.

### 15.7 Docker 개발 환경의 성격

[`docker-compose.yml`](../docker-compose.yml)은 `dev/local`에서 컨테이너 경계를 확인하기 위한 별도 개발 환경이다. 먼저 8000번 서버를 정지한 뒤 아래 명령을 실행한다. 웹과 개발 인증 링크는 `http://localhost:5175/feelmyrythm/`을 사용한다. 악보 원본은 `http://localhost:8000`에서 전송하며 이 서버는 5175번 로컬 웹의 직접 요청을 허용한다. 컨테이너 내부의 시험용 SQLite와 업로드는 컨테이너를 재생성하면 사라질 수 있다.

```bash
PORTFOLIO_AUTH_MODE=local scripts/portfolio-auth-mode.sh exec -- docker compose up --build
```

현재 Compose에는 source volume이 없다. 따라서 server CMD에 `--reload`가 있어도 host code 변경이 container에 들어가지 않으며, web도 Vite HMR가 아니라 build된 nginx image다. 일상 코딩에는 위의 Uvicorn+Vite 두 terminal 방식을 사용하고, container 경계 확인 때 Compose를 rebuild한다.

### 15.8 모바일 개발 순서

```bash
scripts/portfolio-auth-mode.sh exec -- corepack pnpm --filter @feelmyrythm/mobile sync
corepack pnpm --filter @feelmyrythm/mobile open:ios
# 또는
corepack pnpm --filter @feelmyrythm/mobile open:android
```

`sync`는 Vite mobile mode의 상대 base로 `apps/mobile/web`을 만들고 iOS·Android native public에 복사한 뒤 code-split 자산과 native audio plugin 계약까지 검증한다. signing archive/bundle은 별도 환경변수와 실제 Xcode/Android SDK가 필요하며 자세한 내용은 [`apps/mobile/README.md`](../apps/mobile/README.md)를 따른다.

## 16. 검증 명령과 테스트 배치

| 목적 | 명령 | 범위 |
|---|---|---|
| 정적·단위·빌드 | `corepack pnpm check` | Prettier, ESLint, TS, Vitest, Ruff, mypy, pytest, build |
| API 타입 일치 | `corepack pnpm protocol:check` | OpenAPI와 생성 TypeScript |
| 일반 브라우저 | `corepack pnpm test:e2e` | route, editor, score, session, 반응형, 접근성 |
| 실제 PWA 전환 | `corepack pnpm test:e2e:pwa` | legacy API cache 제거와 manifest icon |
| 모바일 자산 | `corepack pnpm --filter @feelmyrythm/mobile sync` | mobile build와 iOS/Android 복사본 |
| 녹음 품질 | [`scripts/audio_quality/README.md`](../scripts/audio_quality/README.md) | 30분 click drift와 두 기기 offset |

테스트 위치:

- core/audio/ui 단위: `packages/*/test`
- 웹 단위: [`apps/web/src`](../apps/web/src)의 `*.test.*`
- 서버: [`apps/server/tests`](../apps/server/tests)
- 사용자 흐름: [`e2e`](../e2e)

## 17. 운영 토폴로지와 책임

```mermaid
flowchart LR
  Git["main의 검증된 SHA"] --> CI["Validate workflow"]
  CI --> Build["native ARM64 image build"]
  Build --> Smoke["PostgreSQL + server + nginx smoke"]
  Smoke --> GHCR["GHCR immutable SHA tags"]
  GHCR --> SSH["forced-command SSH"]
  SSH --> RPi["RPi Compose"]
  RPi --> Net["외부 cksDB network"]
  Net --> DB[("전용 PostgreSQL DB/user")]
```

- 운영 Compose는 DB container나 volume을 만들지 않는다.
- server root filesystem은 read-only이고 `/tmp`만 제한된 tmpfs다.
- server는 non-root UID/GID로 실행하고 시작 시 Alembic head를 적용한다.
- 배포 이미지는 40자 commit SHA 태그이며 RPi에서 소스를 빌드하지 않는다.
- 제한 SSH 명령은 `deploy feelmyrythm <sha>`만 허용한다.

운영자가 외부에서 준비해야 할 설정 범주는 다음과 같다. 실제 값은 저장소에 넣지 않는다.

| 범주 | 책임 |
|---|---|
| PostgreSQL | 전용 DB/user, `cksDB` network, backup/restore |
| JWT·OAuth | 충분히 긴 JWT secret, Google client ID |
| 메일 | local-auth public email workflow를 선택할 때만 HTTPS web base URL, SMTP host/from, TLS와 선택 인증. 현재 SSO account mail은 중앙 provider 책임 |
| 객체 저장 | 현재 external local volume 사전 생성·권한·보존. S3를 선택할 때만 bucket/region/credentials, CORS, staging lifecycle |
| 모바일 | signed mobile 출시를 선택할 때 signing, AASA/assetlinks, store metadata와 privacy URL |
| 배포 | GHCR access, 제한 deploy key, rollback·post-health 절차 |

실제 값을 주입한 뒤에는 [운영 preflight와 release runbook](./OPERATIONS.md)을 따른다. 기본 preflight는 read-only이며 선택한 provider만 검사한다. S3 canary와 test mail은 각각 명시적인 opt-in flag가 있어야만 실행한다.

## 18. 반드시 지킬 불변 조건

1. 박을 네트워크로 스트리밍하지 않는다.
2. 클릭 예약과 시각화의 기준은 `AudioContext` clock이다. 클릭에 `setTimeout`을 쓰지 않는다.
3. `packages/core`는 플랫폼 비의존 순수 함수로 유지한다.
4. 템포맵 수정은 immutable revision을 만들고 충돌은 409로 노출한다.
5. 동기 방은 생성 시 revision과 유효 anchor 집합을 고정한다.
6. 원격 cache는 사용자별이며 실제 network failure에서만 읽기 전용으로 연다.
7. Service Worker에 인증 API 응답을 저장하지 않는다.
8. 외부 객체 삭제를 DB commit보다 먼저 수행하지 않는다.
9. 운영 DB·volume·공용 `cksDB`를 앱 배포가 생성하거나 삭제하지 않는다.
10. 기능 완료와 실기기·실운영 검증 완료를 같은 의미로 보고하지 않는다.

### 반응형 작업 공간의 코드 경계

`MetronomePage.tsx`의 `isMobileMetronomeViewport()`는 폭 599px 이하 또는 600–839px·높이 599px 이하를 폰 표시로 선택한다. 나머지는 `.metronome-page--workspace`이며 `index.css`에서 1000px부터 설정을 옆 열로 배치한다. 기존 오디오 hook과 canvas를 공유하고 resize로 재생 엔진을 다시 만들지 않는다. `practice-page`, `settings-page`는 1000px부터 두 열을 쓴다. AppShell의 내비게이션 기준은 840px로 유지하며 좁은 rail의 법적 안내는 이름과 tooltip을 가진 아이콘으로 표시한다. 웹 `ROUTER_BASENAME`은 `/feelmyrythm/`의 마지막 slash를 보존해 홈 이동 후 새로고침도 Vite의 정상 기본 경로를 연다.

프로젝트 화면의 그룹별 버전 검색은 `GET /groups/{group_id}/practice-versions`를 사용한다. 검색 화면의 동명 번호는 해당 응답 페이지의 항목을 기준으로 표시한다. 악보 안에서 매기는 번호는 해당 악보의 버전 목록을 기준으로 한다. 멤버십을 확인한 뒤 ready 악보에 연결된 버전의 이름·프로젝트·곡·악보·저장 당시 악기·선택 파트 ID와 표시 이름 및 `startMeasure`·`practiceLoop`·`practiceSpeedPercent`·`createdAt`을 한 번에 조회한다. 생성 시 잠근 Score의 kind와 instrument를 버전에 함께 저장한다. 그룹 목록은 기존 행의 NULL만 현재 원본 분류로 보완하고 hasSavedScoreMetadata=false를 반환한다. 버전 자체의 목록과 상세는 과거에 미기록된 kind·instrument를 null로 유지한다. 생성 시 원본 MusicXML은 리더의 선택 목록에서 `selectedPartNames`(ID → 표시 이름)를 받고, PDF·이미지는 고정한 승인 소스의 `part-list`에서 선택 ID에 대응하는 이름만 저장한다. 그룹 목록은 악보 파일이나 압축 XML을 읽지 않는다. 명시적 공유 해제로 보관 소스가 사라진 버전에는 반주 이름을 반환하지 않으며 이 이름으로 검색할 수도 없다. 검색어 `q`는 부분 일치이며 `%`와 `_`도 글자 그대로 찾는다. `#`으로 시작한 검색어는 태그에서만 첫 `#`을 뺀 경우도 찾는다. `kind=full|part`로 악보 구분을 좁힌다. 최근 저장 시각과 버전 ID 순서로 25개씩 반환한다. 다음 목록은 응답의 `nextCursor`를 `cursor`로 넘긴다. 결과에서 버전을 열 때 해당 악보의 개별 버전과 고정된 템포 revision을 읽는다. 악보별 `GET /scores/{score_id}/practice-versions`는 파트 ID·이름과 마디 영역을 제외한 요약을 한 번에 받는다. 화면에서는 10개씩 더 표시하며 해당 악보의 전체 요약을 검색한다. 버전 생성·태그 수정·삭제는 PostgreSQL에서 대상 사용자 행에 공유 잠금을 잡은 뒤 멤버십의 현재 역할을 직접 읽는다. SQLite는 먼저 악보 쓰기 잠금을 잡는다. 원본 파일 확인 도중 강등된 사용자의 요청은 403으로 종료한다.

그룹 구성원은 선택 파트와 같은 검색창에서 태그도 부분 검색한다. `tag` 매개변수는 대소문자를 구분한 전체 태그를 비교하며, `q`·`kind`·커서와 함께 적용한 뒤 페이지를 자른다. `availableTags`는 현재 필터·페이지와 관계없이 해당 그룹의 ready 악보 버전 수를 기준으로 많이 쓰인 순서로 최대 24개를 돌려준다. 같은 빈도는 태그 문자열의 UTF-8 순서로 정렬한다. 그룹 권한 확인 후 결과와 태그를 같은 SQL 문에서 조회하므로 검색 결과가 비어도 태그를 선택할 수 있다. 각 버전의 `tags`에는 전체 태그가 들어간다.

리더와 소유자는 버전 생성 시 `tags`를 보내거나, 저장된 버전의 `PUT /scores/{score_id}/practice-versions/{version_id}/tags`에 `{tags, expectedTagRevision}`을 보낸다. 앞뒤 공백·빈 항목·완전 중복을 정리한 뒤 최대 8개·각 32자를 허용하고 순서를 유지한다. 현재 revision에서 정리한 태그 값이 같으면 revision을 유지한다. 실제 변경 시에만 하나 늘린다. 오래된 revision은 409이며 버전명·생성 시각·템포·마디·반주 소스는 그대로 유지한다.

그룹 PDF·사진의 동반 파일 공유는 리더 이상의 `PUT /scores/{id}/accompaniment/file`이다. `filename`에는 원래 이름을 URL 인코딩하고 현재 승인본이 있으면 `expectedApprovedJobId`를 보낸다. 본문은 브라우저가 압축을 푼 UTF-8 MusicXML이며 미디어 타입은 `application/vnd.recordare.musicxml+xml`이다. 서버는 전송량 8 MiB, 문서 구조와 유음 음표를 검증한다. 수신·검증 뒤 멤버십을 다시 확인하고 승인 ID가 일치할 때만 악보별로 교체한다. 앱 안에서 현재 인식 원본의 음높이를 교정한 복사본은 선택적 쿼리 `expectedDraftJobId`도 전송한다. 서버는 OMR 완료 처리와 같은 악보 행을 잠근 뒤 후보 ID를 비교하며, 후보나 승인본이 교체되면 409를 반환하고 이전 승인을 보존한다. 일반 파일 선택에는 후보 ID가 필요 없다. 성공 응답은 `{draftJobId, approvedJobId}`이며 새 파일에는 고유한 승인 ID를 부여한다. 구성원의 승인본 조회와 보관 버전 조회에는 `sourceKind: "file"`, `fileName`, 원문 `musicXml`이 함께 온다. 기존 인식 결과에서 `sourceKind` 생략은 OMR을 뜻한다. 인식 결과의 보정은 파일에 적용하지 않는다. 인식으로 얻은 추가 악장은 현재 후보의 `GET /scores/{id}/omr-drafts/{jobId}/movement-files`에서 owner/leader에게만 `application/zip`으로 반환한다. 악보·현재 후보가 일치하고 `hasAdditionalMovementFiles`가 참일 때 버튼을 보인다. 추가 파일은 최대 7개이고 입력 파일·해제한 XML·다시 직렬화한 XML은 각각 전체 8 MiB까지다. 검토 후보가 바뀌면 이전 다운로드 경로도 닫힌다.

프로젝트 악보의 공유 연습 버전은 `/scores/{id}/practice-versions`의 목록·생성과 개별 조회·삭제를 사용한다. 목록은 이름·시작 마디·연습 속도·템포 버전 등 요약만 전송한다. 생성 요청의 선택 필드 `practiceSpeedPercent`는 생략하면 100이고 25~100 범위 정수만 허용한다. 개별 조회와 목록은 저장된 값을 반환한다. 같은 요청의 `concertAHz`는 415·430·440·442·443 중 하나이며 이전 클라이언트가 생략하면 440을 기록한다. 개인 버전 저장소도 이 필드를 보존한다. 유음정 음표를 Web Audio로 예약할 때만 실음 MIDI를 이 기준의 주파수로 바꾼다. 개별 조회에 저장한 마디 맵과 현재 공개 가능한 당시의 반주를 포함한다. 웹은 기록된 번호로 서버의 불변 템포 버전을 조회한 후 재생을 연다. 악보가 삭제되면 버전과 승인 음표 사본을 함께 삭제한다. [서버 구현](../apps/server/app/routers/practice_versions.py) · [공유 버전 UI](../apps/web/src/components/SharedPracticeLibrary.tsx)

생성 시 선택한 반주 파트 ID는 악보 본문과 대조한다. 원본 MusicXML은 쓰기 잠금 전 임시 디렉터리에서 확인하고 PDF·이미지의 반주는 잠근 승인 소스로 검사한다. 악보마다 `POST`의 `requestId`(UUIDv4)와 사용자 ID를 함께 써서 같은 저장 시도의 버전 ID를 결정한다. 목록 조회나 과거 버전 이름 이행에는 원본 다운로드가 없다. `practice_mapping_changed`, `practice_tempo_changed`, `practice_audio_changed` 응답은 각각 원본 설정, 템포맵, 승인 반주를 다시 확인하게 한다. 승인 반주 원본을 추가할 때의 충돌은 `practice_source_changed`로 알려 반주를 다시 확인하고, 버전 행 자체의 충돌은 `practice_version_conflict`로 알려 버전 목록을 갱신한다. `practice_request_changed`는 같은 ID의 저장 내용이 다르다는 뜻이다. 입력은 유지하며 사용자가 별도 저장을 선택한 경우에만 새 ID를 발급한다. 저장한 버전에서 원본으로 돌아갈 때는 현재 URL을 교체하고 역할과 설정을 갱신한다.

[PDF 내보내기](../apps/web/src/lib/annotatedPdf.ts)는 필요할 때만 `pdf-lib`를 로드해 원본 페이지에 벡터 펜과 투명한 한글·기호 이미지를 추가한다. 화면에서는 확대 시에도 PDF의 CSS 크기를 정규화 필기 표면과 일치시키고 비트맵 해상도만 제한한다. 표시한 CropBox와 회전에 맞춰 좌표를 PDF 공간으로 변환하고, 마디 앵커는 악보 화면과 공통 함수를 사용한다. 프로젝트의 읽기 범위는 다운로드 버튼을 누를 때 기존 REST 악보·곡 주석 API에서 다시 확인한다.

`useMetronome.getRoomAudioEngine`은 브라우저의 합주 준비와 직접 시작에 같은 선택 기준을 쓴다. 유효한 수동 보정이 없는 경우에만 `createPlatformAudioEngine`을 통해 `WebAudioEngineOptions.latencyHint`에 `playback`을 전달한다. 나머지 웹 경로의 기본값은 `interactive`다. 준비와 실제 시작 사이에 설정이 달라지면 기존 엔진을 해제한다. 외부 컨텍스트·생성 함수를 주입한 경우에는 소유자의 설정을 유지한다.

Web Audio의 `WorkerSchedulerTimer`는 Blob 워커에 25ms 주기의 재예약 신호를 맡긴다. 오프라인에서 시작한 워커가 첫 신호 전에 비동기 오류를 보내면 같은 고정 코드를 data URL 워커로 한 번 재시도한다. 메시지에는 박·악보·계정 데이터가 들어가지 않으며 음을 예약하는 기준은 계속 오디오 시계다.

OSMD가 여러 원본 마디를 쉼표 하나로 그리면 첫 마디만 그래픽 상자를 갖는다. `renderedMusicXmlRegions`는 원본 마디의 연속된 묶음 번호를 확인하고 그 상자를 나눈다. 따라서 재생·탐색·마디 앵커는 원래 마디 번호를 유지한다. [MusicXML의 여러 마디 쉼표 정의](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/multiple-rest/)

### 독립 악보의 마디 반복과 강약

`expandTimeline(map, { practiceLoop })`가 구간의 유한 연주 순서와 회차를 생성한다. 선택 반주는 그 결과의 각 마디를 같은 시간 단위로 읽고 속도 비율을 마지막에 적용한다. 서버는 공유 버전의 nullable `practiceLoop`를 해당 템포맵 revision과 함께 검증하고 개인 버전은 IndexedDB에 같은 값을 저장한다. 일반 정지와 자연 종료 모두 해당 재생 요청의 오디오 엔진을 정지한다.

[ScorePracticeLoop.tsx](../apps/web/src/components/ScorePracticeLoop.tsx)는 `practiceIteration === 1`인 마디 순서를 요약한다. 예상 시간은 전개된 전체 시간과 [연습 속도 비율](../apps/web/src/lib/scorePracticeSpeed.ts)을 사용한다. 두 경계를 순서대로 방문하지 못한 경우에만 전곡 순서에서 도달 가능한 조합을 찾는다. 반복 후 마디 수와 클릭 수의 상한은 코어의 검증 결과를 각각 표시한다.

`parseMusicXmlAccompaniment`에서 읽은 선택적 MIDI `velocity`는 `TimelineTone`과 스케줄러를 거쳐 합성음의 진폭에 적용된다. 음표의 시작 시각과 음높이는 이 값의 영향을 받지 않는다.

## 응답 유실 복구 경로

`roomClient.ts`와 `SessionPage.tsx`가 방·템포맵 버전·재생 버전·요청 번호를 대조한다. 서버의 `rooms.py`, `redis_rooms.py`와 `ws.py`가 새 명령과 참가 상태를 중재한다. 시작 명령의 `durationMs`에는 예비박을 포함한다.

방 등록은 템포맵과 마디 전개 한도를 확인한 뒤 같은 생성 요청이 경합하지 않도록 DB 행을 확보하고 Redis에 방을 등록한 다음 커밋한다. 연주를 변경할 때는 예상 버전과 실제 버전이 같은지 확인한다. DB에 저장한 뒤 Redis 갱신만 실패하면 다음 시계 요청이 DB의 시작 시각·위치·예비박·예정 종료 시각을 같은 버전으로 다시 읽는다. 반복 전개 결과는 각 런타임에 보관하므로 시계 요청마다 Redis로 전송하지 않는다.

명단 버전은 Redis가 참가자 정보를 읽는 시점에 함께 발급한다. 새 서버가 구형 서버의 번호 없는 명단 알림을 받으면 Redis에서 새 명단을 읽는다. 브라우저는 연결마다 첫 번호 있는 명단을 받은 뒤에는 번호가 없거나 이전 번호인 명단으로 돌아가지 않는다. 같은 요청 번호의 늦은 준비 응답은 처리한다. 현재 연결 식별자는 방 수명 동안 보관하고, 45초간 신호가 없는 참석 정보는 별도로 만료한다. 자동 복귀는 그 사이 다른 기기가 직접 참여했는지 확인한다.

재생 상태와 명단 알림은 연결별로 최대 32건씩 순서대로 전송한다. 대기열이 가득 차거나 한 번의 전송에 750ms를 넘기면 그 연결만 재접속 대상으로 돌린다. 이전 연결의 정리 작업은 같은 사용자의 새 연결을 제거할 수 없다. 저장 뒤 알림 발행 오류와 구독 측 개별 DB 조회 오류는 다음 알림 수신을 막지 않으며 다음 시계 요청으로 권위 상태를 복원한다.

방 생성과 개별 조회 시 멤버십을 확인한 후 그 곡의 그룹·프로젝트·곡 이름을 한 번에 읽는다. 초대로 입장하는 클라이언트는 그룹 전체를 불러오지 않는다. `JOINED.outputReports`가 있는 서버는 기존 연결의 `REPORT_RTT`에 선택 사항인 `locallyCalibrated`, `bluetooth`를 받아 명단에 반영한다. 필드가 없을 때는 이전 상태를 유지한다. 보정·무선 표시는 해당 기기가 직접 보고하며 무선 장치가 목록에 있다는 이유만으로 사용 중으로 추정하지 않는다.

로컬 계정의 `POST /api/users/me/deletion-review`가 그룹과 검토 번호를 반환한다. `DELETE /api/users/me`에 해당 `reviewId`를 보내고, 범위가 달라진 409 응답은 다시 검토한다. `POST /api/users/deletion-resolution`은 세션이 만료된 경우에도 번호로 완료, 취소, 확인 불가를 구분한다. 저장소 정리 재시도는 `sessionCleanup.ts`에 있다. IndexedDB v6의 `legacyRecovery`는 이전 개인 자료의 수동 복구용이며 사용자별 원격 캐시와 공유하지 않는다.

## 연습 기록과 저장 공간 처리

- 웹 `practiceJournal.ts`는 구형 `fmr.practice.<곡 ID>` 사본을 검증한다. `localDb.ts`가 IndexedDB v6의 `practiceLogs`에서 `personalJournal`을 원자적으로 갱신한다. 확정 뒤 구형 저장소로 복사하고 BroadcastChannel과 storage 이벤트로 갱신한다. 공유 일지용 `remotePracticeLogs`는 사용자별로 격리한다.
- `JournalItemEditor.tsx`는 일지와 할 일 편집을 맡는다. 서버 `routers/repertoire.py`는 권한·변경 전 시각을 검사한다. `serializers.py`는 시간대가 없는 DB 값도 UTC로 내보낸다.
- `TodoOut.assigneeDisplayName`은 선택 필드다. 곡의 그룹에서 활성 단원인 담당자만 표시하며 목록은 한 번의 외부 조인으로 읽는다. 탈퇴한 단원의 완료 이력에 ID가 남아 있어도 현재 이름은 보내지 않는다. `PracticePage`는 담당자 이름과 두 종류의 할 일을 같은 사본에 저장한다. 일지·할 일·접근 권한 조회 중 서버가 멤버십 상실이나 대상 삭제를 확인하면 네트워크 오류보다 이를 우선한다. `localDb`는 계정·곡과 이전 갱신 시각을 한 트랜잭션에서 대조해 다른 탭의 새 사본을 보호한다.
- 기기 할당량 오류는 `StoragePressureNotice.tsx`를 통해 `/settings#offline`으로 연결한다. 서버는 `app/storage_capacity.py`에서 로컬 임시 파일과 확정 작업 여유 공간을 계산한다. `scripts.production_preflight`와 상태 확인, 전송 경로에서 같은 예산을 사용한다. `scripts.verify_release`는 배포 버전과 웹 진입 파일을 대조한다.

## 초안과 계정의 수명

`practiceJournal.ts`가 미제출 팀 일지를 탭 메모리에 보관한다. `auth.tsx`는 자동 만료와 명시적 종료를 구분해 복구 범위를 정한다. `browserSession.test.tsx`와 `auth.test.tsx`에서 다른 탭의 종료, 재로그인, 갱신 저장 재시도와 사용자 전환 순서를 바꿔 검사한다. 일지 삭제·할 일 제출과 설정 이동은 `PracticePage`, `SettingsPage`의 화면 시험 및 `e2e/journal-recovery.spec.ts`로 확인한다.

## 삭제 검토 수량과 저장 경계의 통합 검사

`DeletionGroup`의 `privateAnnotations`, `sharedAnnotations`, `practiceLogs`, `detachedTodos`는 소유권이 없는 참여 그룹의 계정 삭제 영향 수량이다. 미지원 응답에 대해서는 그룹 이름만 표시한다. 서버의 삭제 검토와 확인에서 같은 집계를 사용한다. 하나의 일지에 할 일이 여럿 연결되어 있어도 일지는 한 번만 센다.

`e2e/score-commit.mjs`가 로컬 테스트 서버를 시작하고 서명된 전송 주소와 세션은 프로세스 내에서만 사용한다. `e2e/retained-work.mjs`는 해당 서버의 합성 사용자와 확정한 악보만 사용한다. 브라우저의 파일 업로드, 서버 처리와 결과 수신을 분리해 전송 실패·중복 완료·응답 유실 시 실제 DB 및 파일 결과를 확인한다.

### 개인 사본과 그룹 반주의 재열기 검사

[e2e/music-library.mjs](../e2e/music-library.mjs)는 `tests.browser_audio score`로 임시 SQLite 서버를 열고 개인, 리더, 단원용 브라우저 저장소를 각각 분리한다. 첫 마디 길이가 잘못된 파트를 둘째 마디부터 선택해 보면서 구간 적용, 재생, 저장의 판정이 일치하는지 확인한다. 개인 버전의 본문과 검색 요약은 IndexedDB에서 읽고, 그룹 버전은 서버의 저장 결과를 조회한다.

공유를 해제한 뒤 단원이 같은 탭에서 다시 열 때, 새로고침할 때, 다른 버전을 거쳐 돌아올 때를 검사한다. 웹 오디오의 음과 클릭 예약 수·간격, 합성 반주의 주파수, 출력 신호, 마지막 회차와 자연 정지를 확인한다. 물리적인 스피커 도달 시각은 측정하지 않는다.

### 로그인 화면 취소와 세션 기록

LoginPage는 방문 기록 키가 바뀌거나 화면이 해제될 때 AbortController로 인증 요청을 취소한다. AuthProvider의 finishLogin은 저장 대기열 안에서 이전 값과 시도 세대를 확인한다. 저장 중 취소된 경우 자신이 쓴 값만 되돌리며, 새 세션은 검사를 통과한 뒤에만 메모리에 반영한다.

### 계정 재확인과 메일 복구

`ApiClient.onConnectionFailure`는 인증 세대가 같은 요청의 전송 실패만 확인한다. 로컬 `AuthProvider`는 연결 복귀 이벤트가 없어도 실패 후 계정 확인만 다시 수행하고, 숨겨진 화면에서 대기 중이던 확인은 복귀 후 진행한다. `accountDeletionChallenge`는 서버에서 발급한 링크의 구조와 사용자 전환에 필요한 필드만 읽는다. 잘린 확인 정보는 보관하지 않는다. 실제 유효성은 삭제 요청 시 서버가 확인한다.

### 예약한 박을 화면과 정지에 반영하는 경로

`packages/audio/src/ensembleClock.ts`의 `followEnsembleOutput`은 다음 예약에 쓸 추정 보정값과 실제 예약한 클릭별 보정값을 구분한다. 지난 마지막 클릭과 앞으로 예약된 클릭만 남겨 두고, 두 시각 사이를 보간해 화면에 사용할 악보 시각을 구한다. 취소 경계는 반대 방향으로 변환한다. `scripts/audio_quality/browser_pair.py`에서 예약 간격과 출력 추정 시차를 각각 집계한다.

### 대화상자 초점 처리

`Modal`은 대화상자 내용이 연결될 때 호출 요소를 기록한다. `DashboardPage`에서는 입력의 React `autoFocus`를 먼저 실행하면 이미 초점이 입력칸에 있어 호출 버튼을 기억하지 못한다. 첫 입력 초점은 대화상자에 맡긴다. `watchDialogTrigger`는 WebKit에서 버튼을 눌러도 초점이 움직이지 않는 경우를 위해 실제 포인터로 누른 요소를 다음 프레임까지만 보존한다. 스크립트 클릭은 제외한다.

### 악보 화면과 대화상자의 수명

`ScoresPage.trackMarkAspect`는 표시층의 부모 크기만 관찰하고 요소가 제거되면 관찰을 끝낸다. `markStyle`은 원점에서 세로 좌표를 보정해 글자 기준점의 이동을 상쇄한다. `packages/ui/src/primitives.tsx`는 닫기 시점에 아직 열린 대화상자를 확인해 다른 창으로 넘어간 초점을 보존한다.

## 계정 삭제 결과의 동시 확인

`routers/auth.py`의 검토 번호 생성, 결과 확인, 실제 삭제는 하나의 계정 상태에 연결된다. PostgreSQL은 `FOR UPDATE`를 사용한다. SQLite에서는 `_reserve_deletion_write`가 수정 시각을 유지하는 갱신으로 쓰기 순서를 확보한 뒤 계정을 다시 읽는다. 삭제는 본인 확인 후 인증 세대·이메일·인증 수단과 확인 번호가 유지됐는지 확인한 뒤에만 하위 자료를 처리한다. 결과 조회는 번호가 그 사이 교체된 경우 `unknown`을 반환하고 새 번호의 요청을 취소하지 않는다.

`tests/test_account_deletion.py`는 비밀번호 검증이 끝난 시점에 응답을 보류하고 다른 요청으로 취소·교체·인증 세대 변경을 각각 발생시킨다. 남은 계정과 그룹·악보, 파일 삭제 대기열로 결과를 확인한다.
