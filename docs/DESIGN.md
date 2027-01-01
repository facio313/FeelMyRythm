# FeelMyRythm 설계문서

> 메트로놈에서 아래의 모바일/폰 레이아웃은 폭 599px 이하 또는 600–839px·높이 599px 이하를 뜻한다. 그 밖의 패드·데스크톱은 상시 설정을 가진 작업 공간을 사용한다. AppShell의 내비게이션 기준은 별도 840px이다.

앙상블 연습을 위한 **동기화 메트로놈 + 악보/연습 관리** 애플리케이션.

- 작성일: 2026-08-04
- 상태: 초안 v1.1 (서버 스택을 Python으로 변경)
- 함께 볼 문서: [구현 로드맵](./IMPLEMENTATION_PLAN.md) · [UI 디자인 시스템](./UI_DESIGN.md)

---

## Apple 근거리 연주와 저장 경계

[SwiftUI 앱](../apps/apple/README.md)은 로그인 없이 기기에서 사용한다. 승인된 단원에게 리더가 고정한 템포맵 또는 자유 연습 설정을 보낸다. 각 단원은 네 시각으로 통신 지연을 계산한 뒤 최근 표본 중 왕복 시간이 가장 짧은 표본으로 리더 시각을 변환한다. 시작 신호는 리더의 호스트 시각과 버전을 전달한다. 각 기기가 같은 지도를 전개하고 AVAudioEngine에 미리 예약한다. 연결이 끊겨도 이미 예약된 연주는 유지하며 새 연결은 다음 연주 전에 맺는다.

메트로놈은 재생 계획의 본박 위치에서 박 번호·박자표·BPM과 배경 진행률을 함께 구한다. 박자표는 악보의 분자와 분모이고 원의 수는 기준 음표에 따른 박 수다. 예를 들어 점4분음표로 세는 6/8박자는 원 두 개와 6/8을 표시한다. 자유 연습 오디오를 준비하는 짧은 구간에는 정지 화면의 첫 박을 유지한다. 합주나 곡의 예약 대기에는 박 번호를 비우고 시작 대기를 표시한다. 세분 박은 소리만 나누며 배경은 다음 본박에서 다시 시작한다.

곡 보관함에서 시작한 곡은 시작 마디, 구간 반복, 예비박, 연습 속도를 적용한 후 큰 메트로놈에서 재생한다. 메트로놈의 별도 구간 연습은 기기에 저장한 첫 구간부터 한 번 재생하며 선택한 곡이나 그 곡의 연습 설정을 바꾸지 않는다. 설정을 적용하기 전에 곡과 같은 계산기로 전체 순서를 검증한다. 기본 모드로 전환할 때는 구간을 지우지 않고 비활성화한다.

기본 자유 연습에서 재생·정지 버튼을 길게 눌러 탭 입력판을 열거나 입력판을 닫으면 측정 기록만 초기화한다. 여는 동작은 재생 상태를 바꾸거나 박자로 세지 않는다. 첫 탭은 기준 시각을 정하고 두 번째부터 최근 탭 간격으로 속도를 구한다. 취소한 입력은 계산에서 제외한다. 합주로 속도가 잠기거나 메트로놈을 벗어나면 진행 중인 측정을 비운다.

개인 악보와 필기, 연습 기록은 기기에 남는다. 악보 좌표는 페이지 기준 0~1이다. 별도 그룹 화면은 로그인한 계정의 자료를 요청한다. 변경 권한은 서버가 확인하며 템포맵·악보 설정은 읽은 버전으로 저장한다.

운영 앱은 비영구 WebKit으로 Bonifacio의 중앙 로그인을 마친 뒤 전용 페이지에서 같은 원점의 FeelMyRythm API와 소켓을 연다. 페이지에 인증 코드를 심거나 쿠키를 복사하지 않는다. 앱 토큰을 메모리에 두고 프로필까지 확인한 뒤 자료를 표시한다. 로그아웃과 계정 전환 때 이전 세대의 응답을 무시하고 해당 온라인 합주를 종료한다. 온라인 합주는 근거리 합주와 동시에 실행하지 않는다. 방에 고정한 버전으로 재생하며 연결이 끊어져도 시작한 연주를 유지하고 복귀 시 다음 마디를 찾는다.

## 1. 개요와 목표

### 1.1 한 줄 정의

곡의 템포 구조(박자·BPM 변화·반복)를 "템포맵"으로 정의하고, 앙상블 멤버 전원이 **같은 시각에 같은 박**을 듣고 보게 하는 메트로놈.

### 1.2 기능 우선순위

| 순위 | 기능 | 비고 |
|---|---|---|
| **P0** | 2. 박자 세기 상세 (템포맵: 구간·박자 변화·반복) | 핵심 도메인 |
| **P0** | 3. 박자 공유 (그룹/프로젝트, 실시간 동기 시작, 예비박) | 핵심 차별점 |
| P1 | 1. 메트로놈 기본 (박자 소리, 튜너) | 튜너는 독립 모듈 |
| P1 | 6. 박자 시각화 (공학심리학 기반) | P0와 함께 개발 |
| P2 | 4. 악보 저장 (마디 인식, 총보/파트보 이동, 필기) | |
| P2 | 5. 연습일지 (메모, 지시사항, 할일) | |

### 1.3 설계 전체를 관통하는 원칙

1. **결정론(Determinism)**: 같은 템포맵 + 같은 시작 시각이 주어지면 모든 기기에서 모든 박의 절대 시각이 동일하게 계산된다. 실시간 동기화는 "박 신호를 스트리밍"하는 것이 아니라 **"시계를 맞추고 시작 시각만 합의"** 하는 방식으로 구현한다. (네트워크 지터에 면역)
2. **코어 로직의 순수성**: 템포맵 해석·타임라인 전개·시계 동기화 수학은 DOM/플랫폼 의존성이 없는 순수 TypeScript 패키지로 분리한다. → 테스트 용이, 웹/모바일/서버 재사용.
3. **오디오 우선, 시각은 오디오 시계에 종속**: 화면 갱신은 오디오 클럭을 읽어 렌더링한다. `setTimeout` 기반 시각화 금지.
4. **플랫폼 어댑터 패턴**: 소리 출력·햅틱·파일 접근 등 플랫폼 의존 기능은 인터페이스 뒤에 숨긴다. 웹 구현이 기본, 모바일에서 문제가 생기는 지점만 네이티브 플러그인으로 교체.

---

## 2. 기술 스택 결정

### 2.1 결론 (추천)

| 영역 | 선택 | 
|---|---|
| 언어 | 클라이언트: TypeScript / 서버: **Python 3.13+** |
| 코어/오디오 | 순수 TS 타임라인·시계동기 + 웹 Web Audio / 모바일 AVAudioEngine·Oboe 어댑터 |
| 웹 프론트 | **React 19 (최신) + Vite**, PWA |
| UI 스타일 | Tailwind CSS 4 + Radix UI 프리미티브 — 상세는 [UI 디자인 시스템](./UI_DESIGN.md) |
| 모바일 포팅 | **Capacitor** (웹 빌드를 그대로 래핑 + 네이티브 플러그인) |
| 서버 | **Python + FastAPI** (uvicorn/uvloop) — REST + WebSocket 단일 앱. Flask 대비 근거는 §2.3 |
| ORM/마이그레이션 | SQLAlchemy 2 + Alembic |
| DB | **PostgreSQL** (+ Redis: 실시간 세션 상태, 멀티 인스턴스 시) |
| 파일 저장 | `ObjectStorage` adapter: 현재 single-server external local volume, 확장 시 선택적 S3 호환 스토리지 |
| 모노레포 | pnpm workspaces (JS 측) + uv (Python 서버) |
| 테스트 | Vitest (코어 단위 테스트), pytest (서버), Playwright (E2E) |

### 2.2 왜 Capacitor인가 (대안 비교)

| 기준 | 웹+Capacitor ✅ | React Native | Flutter | PWA만 |
|---|---|---|---|---|
| 웹 개발자 역량 재사용 | 100% | 부분 (RN 학습 필요) | 낮음 (Dart) | 100% |
| 코드 공유율 (웹↔앱) | UI까지 거의 전부 | 로직만, UI 재작업 | 웹은 canvas 렌더로 별도 세계 | 전부 |
| 오디오 정밀 타이밍 | Web Audio + 네이티브 플러그인 구현 | 네이티브 모듈 필수 | 플러그인 필수 | Web Audio |
| iOS 백그라운드/오디오 세션 제어 | 플러그인으로 가능 | 가능 | 가능 | **불가/제한** (탈락 사유) |
| 스토어 배포 | O | O | O | X (iOS 설치 UX 열악) |

- **PWA만으로는 부족한 이유**: iOS Safari는 화면 잠금/백그라운드에서 오디오·타이머를 강하게 제한한다. 연습 중 화면이 꺼지면 메트로놈이 멈추는 것은 치명적. → 네이티브 셸 필요.
- **React Native가 아닌 이유**: 이 앱의 성능 민감 지점은 UI가 아니라 **오디오 스케줄링**이다. RN을 써도 오디오는 결국 네이티브 모듈을 짜야 하므로, UI까지 재작업하는 RN보다 웹 UI를 그대로 쓰고 오디오만 필요시 플러그인화하는 Capacitor가 유리하다.
- **알려진 리스크와 대응**: WKWebView 타이머 중단을 오디오 경로에서 제거하기 위해 `AudioEngine` 인터페이스 뒤에 AVAudioEngine/Oboe 구현을 둔다(§5.1). 기기별 출력 지연은 §6.5 캘리브레이션으로 흡수하고 실제 파형으로 최종 검증한다. 코어 로직은 플랫폼과 무관하다.
- **네이티브 인증 경계** — 설치 앱의 중앙 로그인은 시스템 브라우저에서 시작합니다. 앱은 한 번만 사용할 수 있는 확인 코드를 받으면 중앙 서비스와 교환하고, 보호된 계정 조회에서 같은 계정으로 확인된 뒤에만 로그인 정보를 기기에 저장합니다. 중앙 서비스의 기기 세션 발급과 서명된 iOS·iPadOS·Android 앱의 계정 전환, 초대, 로그아웃, 실시간 연결 검증을 마칠 때까지 출시는 보류합니다. WebView의 Google 로그인은 비활성화한다. 중앙 프록시가 모든 요청에서 확인하는 사용자와 권한을 앱이 대신 생성하지 않는다.
- 중앙 로그인의 유효 기간은 발급 요청부터 5분이다. 만료를 확인한 요청은 시계가 바뀌어도 다시 사용할 수 없다. 기존 세션 재개 시에도 계정 ID와 중앙 로그인 전용 상태를 모두 확인한다. 로그아웃은 기기 저장소 정리와 외부 창을 여는 절차를 별도로 처리하며, 사용자가 다시 로그인을 요청할 때까지 기다린다.

### 2.3 서버 스택 근거 — Python은 적합, 프레임워크는 Flask보다 FastAPI

**Python 백엔드 자체는 이 앱에 잘 맞는다.** 박 계산·오디오 스케줄링 같은 시간 민감 로직은 전부 클라이언트(TS)에서 돌고, 서버는 CRUD와 WS 중계·타임스탬프만 담당하므로 언어 성능이 병목이 아니다.

단, 실시간 동기화(§6)가 **서버가 타임스탬프를 직접 찍는 NTP 유사 프로토콜**을 요구하므로 프레임워크는 가려 쓴다:

| 기준 | FastAPI ✅ | Flask |
|---|---|---|
| WebSocket | ASGI 네이티브 — 표준 기능 | WSGI라 불가 → Flask-SocketIO + eventlet/gevent 몽키패칭 필요 |
| 비동기 모델 | async/await, 최신 Python 문법 그대로 | 동기 기본. async 지원이 제한적 |
| 시계동기 타임스탬프 품질 | 이벤트 루프(uvloop)에서 수신 즉시 기록 → 지터 작고 예측 가능 | eventlet 협력 스케줄링 아래서 지터 예측이 어려움 |
| 타입·검증 | Pydantic 내장 → OpenAPI 자동 생성 → **프론트 TS 타입 자동 생성** | 별도 라이브러리 조합 필요 |

- Flask로 불가능한 것은 아니다(Flask-SocketIO로 구현 사례 많음). 하지만 이 서버의 핵심이 WS 게이트웨이인 이상, WS가 1급 기능인 FastAPI가 구조적으로 맞다. CRUD 작성 경험도 Flask와 거의 동일한 난이도.
- BaaS 실시간 기능(Firebase RTDB, Supabase Realtime)은 지연 제어가 안 되므로 배제 — 자체 WS 게이트웨이 필수라는 결론은 동일.
- 운영 형태: FastAPI 앱이 REST + WS를 함께 서빙한다. production은 공유 Redis에 room metadata·participant presence·분산 lock을 두고 pub/sub으로 각 인스턴스의 로컬 WebSocket에 transport/roster/replacement를 fan-out한다. 서버 시각은 epoch 기준 `time.time_ns()`를 ms로 변환해 사용한다.

---

## 3. 시스템 아키텍처

### 3.1 모노레포 구조

```
feelmyrythm/
├── packages/
│   ├── core/          # 순수 TS. 템포맵 모델, 타임라인 전개, 시계동기 수학. 의존성 0
│   ├── audio/         # AudioEngine 인터페이스 + WebAudioEngine, TunerEngine(피치 검출)
│   ├── ui/            # React 공용 컴포넌트 (비주얼 메트로놈, 템포맵 에디터, 악보 뷰어)
│   └── protocol/      # 생성된 TS 타입 (원천은 서버 Pydantic 모델 → OpenAPI/JSON Schema)
├── apps/
│   ├── web/           # React 19 + Vite. PWA
│   ├── mobile/        # Capacitor 셸 (web 빌드 래핑) + 네이티브 플러그인
│   └── server/        # Python + FastAPI (uv 관리). REST API + WS 동기화 게이트웨이
└── docs/
```

### 3.2 컴포넌트 다이어그램

```mermaid
graph TB
    subgraph Client["클라이언트 (웹 / Capacitor 앱)"]
        UI["UI 레이어<br/>비주얼 메트로놈 · 에디터 · 악보뷰어"]
        CORE["core<br/>TempoMap → PerformanceTimeline<br/>ClockSync 추정기"]
        AE["AudioEngine<br/>Web Audio lookahead / AVAudioEngine / Oboe"]
        TUNER["TunerEngine<br/>(마이크 → 피치 검출)"]
        UI --> CORE
        CORE --> AE
        UI --> TUNER
    end
    subgraph Server["서버 (Python · FastAPI)"]
        REST["REST API<br/>인증 · 그룹 · 곡 · 템포맵 · 악보 · 일지"]
        WS["WS Gateway<br/>시계동기(PING/PONG) · 트랜스포트(START/STOP/SEEK)"]
        DB[("PostgreSQL")]
        S3[("객체 스토리지<br/>external local volume / 선택적 S3")]
        REST --> DB
        REST --> S3
        WS --> DB
    end
    Client -- HTTPS --> REST
    Client -- WebSocket --> WS
```

### 3.3 데이터 흐름 (앙상블 동기 재생)

1. 리더가 곡을 선택하고 연습 세션(방)을 연다. 멤버들이 방에 입장.
2. 모든 클라이언트가 WS로 시계 동기(§6.2)를 수행해 서버 시계와의 오프셋을 추정.
3. 모든 클라이언트가 같은 revision의 템포맵을 내려받아 **동일한 PerformanceTimeline을 로컬에서 전개**.
4. 각 참가자는 `준비` 클릭의 사용자 제스처에서 오디오 엔진을 준비하고 READY를 보낸다. 이 단계는 클릭 예약·시각화·Keep Awake를 시작하지 않는다.
5. 리더가 "26마디부터 시작" 누름 → 리더의 오디오 준비를 기다린 뒤 CMD_START를 보내고 서버가 `TRANSPORT{measure:26, serverStartTime: now+3s}` 브로드캐스트.
6. 준비된 클라이언트는 serverStartTime을 자기 오디오 클럭 시각으로 변환하고 예비박부터 스케줄한다. 진행 중인 방에 오디오 준비 없이 들어온 사용자는 `소리 켜고 합류` 클릭 뒤 다음 마디 경계에 합류한다. Android 네이티브 서비스가 보고한 영구 오디오 포커스 상실도 해당 기기의 합류 대기로 전달한다. 일시적인 포커스 상실은 기존 네이티브 큐를 음소거한다. 합주용 웹 오디오가 준비된 뒤 외부에서 중단되면 해당 브라우저의 클릭 예약을 취소하고 소리 준비 상태를 해제한다. 리더의 로컬 중단도 방의 STOP으로 전파하지 않는다. 재합류는 기존 방의 시작 시각·마디·pass와 최신 유효 시계 표본을 다시 사용한다.
7. 이후 네트워크가 끊겨도 재생은 로컬에서 결정론적으로 지속된다.

### 3.4 인증·계정 보안 흐름

- `bonifacio.work` browser production의 SSO mode는 edge가 덮어쓴 `Remote-User`를 nullable unique `User.sso_subject`에 한 번 연결하고 이후 변경을 금지한다. 교환은 subject를 먼저 찾고, 아직 subject가 없는 unique email row만 legacy owner로 한 번 연결한다. 둘 다 없으면 storage profile과 무관하게 verified active 앱 사용자를 만들며 subject와 email이 서로 다른 row를 가리키는 모든 경우는 409로 닫는다. 웹 bootstrap은 저장된 atomic app session을 먼저 `/users/me`와 필요 시 refresh로 현재 edge subject 아래 검증하고, 최종 401일 때만 SSO exchange한다. network/5xx/conflict에서는 app child를 노출하지 않고 재시도 상태에 머문다. edge는 client 입력을 덮어쓴 앱 전용 `X-Portfolio-Edge-Secret`과 v2 `Remote-Groups`를 주입한다. 서버는 SSO exchange뿐 아니라 모든 bearer HTTP API와 refresh/logout, room·annotation WebSocket의 first-frame token 인증에서 secret, token 사용자의 subject, ordered `user < admin < chief-admin` 역할과 `access-feelmyrythm` entitlement를 함께 확인한다. chief는 별도 grant 없이 전역 접근하고, 정확한 v1 세 문자열만 전환 호환하며 역할과 entitlement는 매 요청 다시 계산한다.
- 이메일 가입 첫 요청은 이름과 이메일만 저장하고 password hash나 세션을 만들지 않는다. 메일 링크의 `verificationToken`은 purpose·email·`auth_generation`·만료에 묶이며, 재발급 전에 generation을 올려 이전 링크를 무효화한다. 링크 소유자가 별도 화면에서 새 password와 확인값을 제출한 때에만 legacy 미검증 hash를 덮어쓰고 검증 시각·새 generation·세션 발급을 한 transaction 흐름으로 완료한다.
- 비밀번호 재설정 요청은 등록 여부와 무관하게 같은 202 응답을 보낸다. reset token은 purpose·email·generation·만료에 묶고, 성공 시 generation 증가와 모든 refresh session 삭제로 한 번만 쓸 수 있게 한다. 브라우저/앱은 verification/reset token을 URL fragment에서 즉시 지우고 메모리에만 두며, 새로고침 뒤에는 메일 링크를 다시 열도록 안내한다.
- local-auth profile에서 가입·재발급·reset·Google-only 탈퇴 확인 메일을 제공할 때는 SMTP enqueue **전에** 사용자별 last-attempt를 commit한다. provider timeout과 bounded queue overflow도 `Retry-After` cooldown을 유지한다. SMTP I/O는 고정 worker 수·bounded queue의 비동기 delivery manager로 요청 밖에서 수행하고, queue full/provider 오류 로그에는 recipient나 서명 URL을 남기지 않는다. shutdown은 제한 시간까지 drain한 뒤 아직 시작하지 않은 job을 취소한다. 이 profile은 SMTP와 absolute HTTPS URL이 유효하지 않으면 시작하지 않는다. SSO mode는 이 앱의 public email workflow와 SMTP sender를 닫고 중앙 identity provider에 account mail을 위임한다.
- password login은 계정 없음·비활성·미검증·Google-only에도 고정 dummy bcrypt를 실행하고, bounded 전역 verifier로 동시 bcrypt CPU 작업을 제한한다. client IP/CAPTCHA/provider quota 제한은 trusted CDN/nginx/provider에서 수행하며 앱은 임의 `X-Forwarded-For`를 신뢰하지 않는다.
- 검증된 Google 이메일이 미검증 선점 row와 같으면 그 row에 subject를 연결하고 legacy password·refresh session을 제거하며 generation을 올린다. 이미 다른 Google subject나 별도 계정에 연결된 충돌은 409다.
- password 계정 탈퇴는 현재 password를 다시 검증한다. Google-only 계정은 브라우저에서 audience·verified email·subject를 다시 검증한 Google ID token을 쓰거나, native에서도 열 수 있는 purpose=`account_delete` 만료 메일 token을 쓴다. 후자는 email·Google subject·generation에 묶고 fragment에서 즉시 제거해 메모리에만 보관한다.

### 3.5 웹 런타임·화면 상태 경계

- 초기 HTML은 첫 모듈을 받지 못하거나 자바스크립트가 꺼져도 재시도와 브라우저 도움말을 제공한다. 안전 검사 뒤에는 자료 식별자를 만들 수 있는지(`crypto.randomUUID`) 확인한다. 기능 미지원 시 기존 데이터는 유지하고 같은 브라우저의 업데이트를 안내한다.
- 웹 bootstrap은 React App을 import·mount하기 전 Cache Storage의 구형 `fmr-api`를 fail-closed로 purge한다. 그런 다음 `sw.js?fmr-safety=v1`을 `updateViaCache: none`으로 등록해 제어권 이관과 구형 same-scope worker의 `redundant`를 확인하고, 전환 중 마지막 legacy fetch가 캐시를 다시 만든 경우까지 마지막 purge로 제거한다. 캐시 상태·삭제·제어권을 증명하지 못하면 보안 시작 화면에 머물고 재시도만 허용한다.
- 다른 창이 먼저 `fmr-api`를 지워 삭제 결과가 false라면 저장소 목록을 다시 조회한다. 목록에 남아 있거나 다시 조회할 수 없으면 계속 차단한다. 정리·등록 상태 조회·등록·제어권 이관·구형 워커 종료·앱 본문 불러오기마다 15초를 넘겨 기다리지 않는다. 시간이 지나 도착한 성공은 앱을 열지 않는다.
- 현재 창의 제어권은 오프라인 실행 파일 확인과 별개다. 중앙 로그인을 쓰는 웹은 이미 확인한 탭의 연결이 끊겨도 그 이유만으로 세션을 지우지 않는다. 새 문서나 새로고침에서는 저장한 로그인 정보가 있어도 서버 확인이 필요하며, 연결 실패 시 재시도 방법을 안내한다. 설정에서는 같은 앱 범위의 Workbox 사전 저장소에 현재 빌드에서 생성한 스크립트·스타일·워커와 같은 파일 목록을 가진 시작 문서가 있는지 확인한다. 확인 실패, 현재 창 미제어, 미지원, 일부 누락을 나눠 표시한다. 제어권 변경 시 작업을 지키기 위해 자동으로 창을 새로고침하지 않는다.
- Workbox는 `/feelmyrythm/api/*`를 navigation fallback과 runtime cache에서 제외하고, nginx API proxy는 `Cache-Control: no-store`를 항상 부여한다. 오프라인 데이터는 Service Worker 응답 캐시가 아니라 계정별 IndexedDB snapshot만 사용한다.
- AppShell은 단일 본문 scroller의 좌표를 history entry key별로 보존해 POP에서만 복원하고 새 탐색은 맨 위에서 시작한다. 탐색 후 새 `h1`에 focus하며 browser POP은 모바일 더보기 overlay를 닫는다.
- 폭 839px 이하 AppShell은 topbar를 제거하고 Bonifacio 복귀·테마·설정·계정/로그인·managed SSO 운영 안내를 하단 `더보기`에 모은다. 840px 이상은 topbar를 유지한다. 모바일 본문은 상단 safe area를 보존하며 하단 내비게이션은 별도 grid row를 사용한다. Bonifacio 복귀 링크는 Capacitor에서는 숨긴다.
- 합주 방에 들어갈 때 방 ID, 고정한 곡 ID와 템포맵 버전을 확인한다. 템포맵 응답의 본문까지 동일한 곡과 버전이어야 방의 소켓을 연결할 수 있다. 일치하지 않으면 입장과 재생을 보류하고 방 정보부터 다시 확인할 수 있게 한다.
- 세션의 `악보 보기`는 route를 바꾸지 않고 같은 재생 controller 아래 악보를 표시한다. 악보는 방에 고정된 TempoMap과 position·frame source를 받아 현재 마디를 추적하며 별도 오디오 엔진을 만들지 않는다. 파트 전환과 악보 탐색은 세션 transport를 변경하지 않는다. 박자 화면에서 돌아오면 접근과 원본을 다시 확인한다. 같은 파트는 배율과 수동 탐색 여부를 유지한다. 자동 추적 중이면 최신 마디로 이동한다. 같은 연주에 재접속해도 수동 탐색 상태는 유지하며 새 연주에서 추적을 재개한다.
- `/groups` 응답이 내 그룹의 기준이다. 이후 멤버·프로젝트·곡 요청은 동시 6개, 실행 후 각 12초로 제한한다. 완료한 그룹부터 목록에 표시하며 하위 요청 실패는 해당 영역에만 표시한다. 프로젝트의 악보 수, 미완료 할 일 수, 템포맵 존재 여부는 곡마다 각각 조회하지 않고 프로젝트별 단일 쿼리에서 집계한다.
- 그룹 멤버 즉시 추가·역할 변경·제외·나가기·소유권 이전은 변경 시점의 계정과 멤버십, 그룹을 잠근 뒤 권한을 확인한다. 소유권 이전은 그룹 소유자와 두 멤버의 역할을 동시에 바꾸며 기존 소유자는 리더로 남는다. 그룹에서 나가거나 제외되면 이 그룹의 미완료 과제 배정만 해제한다. 완료한 과제를 다시 열 때 담당자가 그룹에 없으면 배정을 해제한다. PostgreSQL에서는 멤버 제외와 담당자 변경이 서로 기다리지 않도록 담당자 계정, 멤버십, 과제 순으로 잠근다. 대기 중에 바뀐 편집 권한과 수정 시각을 다시 확인한다. 다시 열 과제의 담당자가 바뀌었으면 409를 반환한다. SQLite는 쓰기 예약 후 현재 상태를 읽는다.
- PWA manifest는 `/feelmyrythm/` `id`·scope·start URL, `ko-KR`·category·standalone metadata, 별도의 `any`/`maskable` PNG와 180px Apple touch icon을 제공한다. theme 변경은 페이지 `data-theme`과 `theme-color`, Capacitor SystemBars를 함께 갱신하며 storage·native 실패는 웹 UI를 중단하지 않는다.

---

## 4. 핵심 도메인 모델: 템포맵 (기능 2)

웹의 구간 연습은 곡과 같은 전개 규칙을 따르는 개인 템포맵이다. 적용할 때 실행 가능성과 기존 설정의 버전을 확인하고 `fmr.sectionPractice.v1`에 맵과 사용 여부를 함께 기록한다. 기본 모드로 돌아갈 때 구간을 보존한다. 개인 맵 목록의 바로 재생은 선택한 저장본을 읽어 사용하며 최근 맵이나 악보 연결을 변경하지 않는다.

### 4.1 개념

곡 전체의 시간 구조를 마디 단위로 기술한 것. "몇 마디부터 몇 마디까지 어떤 박자·어떤 템포이고, 어디서 반복하는가"의 선언적 데이터.

### 4.2 타입 정의 (packages/core)

```ts
/** 곡 하나의 템포 구조 전체 */
interface TempoMap {
  id: string;
  repertoireItemId: string;
  revision: number;            // 동기화 시 전원 동일 revision 보장용
  totalMeasures: number;
  anacrusis?: Anacrusis;       // 못갖춘마디 (박 수)
  sections: TempoSection[];    // startMeasure 오름차순, 구간은 서로 겹치지 않음
  measureExpressions?: MeasureExpression[]; // 임의 마디에 직접 지정하는 연주 표현
  jumps: JumpDirective[];      // 반복 구조
  countIn: CountInPolicy;      // 예비박 정책
}

/** 균질한 구간: 이 안에서는 박자·템포가 일정 (또는 선형 변화) */
interface TempoSection {
  id: string;
  label?: string;              // "Intro", "A", "Coda" 등
  startMeasure: number;        // 1-base, 포함
  endMeasure: number;          // 포함
  timeSignature: { num: number; denom: number };   // 4/4, 6/8 ...
  bpm: number;
  beatUnit: NoteValue;         // 무엇을 1박으로 셀지: quarter, dottedQuarter(6/8용) ...
  tempoChange?: { type: 'rit' | 'accel' | 'aTempo'; targetBpm: number };
  fermata?: { extraBeats: number; beat?: number }; // 구간 끝 마디의 기본 표현
  breath?: { durationSec: number; countIn: boolean }; // 구간 끝 마디의 기본 표현
  accentPattern?: number[];    // 박별 강세 0~2 (기본: 첫박 강)
  subdivision?: 1 | 2 | 3 | 4; // 분할 클릭 (8분·셋잇단 등)
}

interface MeasureExpression {
  measure: number;             // 고유한 악보 마디 번호, 1..totalMeasures
  tempoChange?: { type: 'rit' | 'accel' | 'aTempo'; targetBpm: number; endMeasure?: number };
  fermata?: { extraBeats: number; beat?: number }; // beat는 1-based, 생략 시 마지막 본박
  breath?: { durationSec: number; countIn: boolean }; // 해당 마디 뒤 무음과 재진입 예비박
}

/** 반복·도돌이 구조 — 악보의 진행 지시를 데이터로 표현 */
type JumpDirective =
  | { type: 'repeat';  startMeasure: number; endMeasure: number; times: number;
      endings?: { measures: [number, number]; forPass: number[] }[] }  // 1st/2nd 엔딩(볼타)
  | { type: 'dc'; atMeasure: number; alFine?: number; alCoda?: boolean }   // 다카포
  | { type: 'ds'; atMeasure: number; segnoMeasure: number; alFine?: number; alCoda?: boolean }
  | { type: 'coda'; toCodaMeasure: number; codaMeasure: number };

interface CountInPolicy {
  measures: 1 | 2;             // 예비박 마디 수
  useSectionMeter: true;       // 시작 지점 구간의 박자·템포를 따름
}
```

메트로놈의 박자표 설정을 바꿀 때는 새 박 수에 맞는 `accentPattern`을 함께 반영한다. 기존 강세는 앞 박부터 보존하고, 초과한 박은 제거하며 새로 늘어난 박은 보통 강세(`1`)로 채운다. 무음(`0`) 본박도 타임라인과 시각화에는 남기되 그 시각의 클릭과 진동은 생략한다. 별도의 분할 클릭이나 재진입 예비박은 각 설정을 따른다.

- `measureExpressions`는 구간 분할과 독립적이며 중복 마디를 거부하고 입력 순서는 허용한다. record가 있으면 그 마디의 페르마타·쉼표는 record만 사용하므로 빈 `{ measure }`는 기존 구간 끝 기본 표현을 해제한다. record가 없을 때만 기존 section 끝 표현을 사용한다. 마디 record의 템포 지시 생략은 현재 유효 템포를 유지한다.
- 마디 `rit`/`accel`은 시작 마디부터 `endMeasure`까지 포함해 BPM을 선형 변화시킨다. 끝 마디를 생략하면 한 마디 변화이며 tempo span끼리는 겹칠 수 없다. span 안에 페르마타·쉼표만 있는 record는 허용한다. 변화는 구간 경계를 지나도 우선하고, 도착 BPM은 그 범위 종료 뒤 시작되는 다음 section 또는 후속 마디 템포 지시까지 유지한다. 방향은 앞선 지시와 section의 박 위치별 기본 템포를 반영한 실제 시작 BPM으로 검증한다. 서버와 코어는 시작 BPM의 곱셈·나눗셈 순서까지 일치시켜 같은 목표 BPM의 경계에서 저장과 재생의 허용 여부가 달라지지 않게 한다.
- `aTempo`는 지정 마디 첫 박부터 유한한 양수 `targetBpm`을 즉시 적용하며 `endMeasure`를 허용하지 않는다. 기존 section의 rit./accel./아 템포는 마디 지시가 없을 때의 기본 템포로 유지한다.
- `fermata.extraBeats`는 0 초과 16 이하의 소수를 허용한다. `beat`로 지정한 본박의 원래 길이를 해당 배수만큼 추가하고 그 본박 안의 분할 클릭을 생략한다. 박 번호를 생략하면 마지막 본박이며 못갖춘마디의 앞쪽 생략된 박은 선택할 수 없다. 예를 들어 한 박이 0.6초이고 추가 길이가 1박이면 그 박 전체는 1.2초다.
- `breath.durationSec`는 해당 마디 뒤의 0 초과 300 이하 무음 초다. 무음 시간이 끝나면 자동으로 재개하며 `countIn`이 켜진 쉼표는 무음 뒤에 재진입 예비박을 추가한다. 이 boolean은 필수이며 곡 시작의 예비박 켬/끔과 별도로 저장한다. 페르마타를 함께 쓰면 늘인 박을 포함해 그 마디의 모든 박을 연주한 뒤 쉼표가 시작된다.

### 4.3 PerformanceTimeline: 전개(컴파일) 결과

반복 구조가 있는 템포맵은 그대로 재생할 수 없으므로, **연주 순서대로 펼친 선형 타임라인**으로 컴파일한다. 이것이 재생·동기화·악보 하이라이트의 단일 기준이다.

```ts
interface PerformanceTimeline {
  tempoMapRevision: number;
  entries: TimelineMeasure[];  // 연주 순서. 반복되는 마디는 여러 번 등장
  totalDurationSec: number;
}

interface TimelineMeasure {
  measureNumber: number;       // 악보상 마디 번호
  pass: number;                // 몇 번째로 지나가는가 (1st/2nd 엔딩 구분)
  sectionId: string;
  startTimeSec: number;        // 타임라인 시작(t=0) 기준 절대 오프셋
  beats: { timeSec: number; accent: 0 | 1 | 2; isSubdivision: boolean }[];
  fermata?: { startTimeSec: number; endTimeSec: number };
  breath?: { startTimeSec: number; endTimeSec: number };
  resumeCountIn?: (Beat & { countdown: number })[];
}
```

마디별 페르마타·쉼표는 반복·이동 지시를 펼친 뒤 해당 마디에 실제로 도달하는 모든 방문에 적용한다. 재진입 예비박은 악보의 단순 다음 마디가 아니라 **다음 연주 항목**의 박자·첫 박 템포와 맵의 `countIn.measures`를 사용하며, 악보 마디·pass를 새로 만들지 않는다. 늘임·무음·재진입 예비박은 `totalDurationSec`와 이후 마디의 절대 시각에 포함된다. 마지막 연주 항목의 페르마타·쉼표도 끝까지 유지하되 다음 항목이 없으면 재진입 예비박은 생략한다. 같은 immutable revision에서 전개하므로 기존 seek와 동기 transport anchor 계약을 유지한다.

**핵심 함수 (모두 순수 함수 → 단위 테스트 대상)**

```ts
expandTimeline(map: TempoMap): PerformanceTimeline
locate(tl: PerformanceTimeline, elapsedSec: number): { entryIndex; beatIndex }  // 이진 탐색
seekPoint(tl: PerformanceTimeline, measure: number, pass?: number): number      // 시작 오프셋(초)
buildCountIn(map: TempoMap, from: seekPoint): Beat[]                            // 예비박 생성
```

사용자 예시 검증: "4/4 ♩=100으로 시작, 26마디에서 ♩=130으로 변경, 반복·2번 엔딩" →
`sections: [{1–25, 4/4, 100}, {26–…, 4/4, 130}]` + `jumps: [{repeat, …, endings: […]}]` 로 표현 가능.

### 4.4 편집기 UX 요건 (요약)

- 템포맵의 값이 없는 optional 필드는 canonical JSON에서 생략한다. 서버는 입력의 생략/`null`을 받아도 저장 응답·최신본·revision 목록·특정 revision·MusicXML 초안에 `null`을 되살리지 않으며, 유효한 `false`·`0`·빈 문자열은 보존한다.
- 새로 저장할 때 웹과 서버는 BPM 20~400, 박자표 분자 1~32, 도돌이표 총 연주 1~8회를 확인한다. 실제로 전개되는 마디는 최대 100,000개다. 분할·못갖춘마디·시작 예비박·쉼 뒤 예비박을 반영한 클릭 위치는 250,000개까지 허용한다. 파일 검증·미리보기·연습 구간 전개는 개별 박을 만들기 전에 한도를 검사한다. 초과할 경우 반복·이동으로 늘어난 연주 마디 수와 분할·예비박을 포함한 클릭 수를 구분해서 안내한다. 구간의 시작·끝 마디를 지날 수 없는 경우까지 포함해 오류 코드에 따라 복구 방법을 고른다. 반복 중첩 깊이는 32, 순회 단계는 1,000,000으로 제한해 결과에 나타나지 않는 회차도 검사한다. Fine·코다의 적용 조건이나 도착 마디가 불명확한 경우 전개 오류를 표시한다.
- 메트로놈은 실제 방문하는 시작 마디를 확인하고 연주 중 표시할 BPM과 바꿀 구간 기본값을 구분한다. 기기 원본에서 바꾼 값은 연습 사본으로 저장하고 성공한 뒤 활성화한다. 원본으로 돌아갈 때는 사본 저장 처리가 끝난 뒤 기기 원본의 최신 버전을 다시 검증한다. 읽기나 검증에 실패하면 연습을 유지하고, 화면 이동 뒤에 도착한 응답은 이전 선택을 복구하지 않는다. 프로젝트 곡의 조절은 현재 연습에만 적용하며 **개인 사본 저장**을 제공한다. 기기 목록에서 버전, 연결 악보와 저장 시각을 확인하고 미연결 맵만 삭제할 수 있다.
- 개인 템포맵은 본문과 버전을 기기 데이터베이스에 확정한 뒤 최근 사용 기록을 갱신한다. 최근 기록만 실패하면 저장 버전을 유지한다. 처음 저장한 맵으로 주소가 바뀔 때도 경고를 전달하고, 다음 갱신이 성공하면 이전 경고를 남기지 않는다.
- 구간 리스트 편집(표 형태) + 마디 눈금 타임라인 뷰(구간을 색 블록으로 시각화) 병행.
- `마디별 연주 표현`에서 마디 번호를 선택하고 rit./accel. 변화 끝 마디·도착 BPM, 아 템포 복귀 BPM, 페르마타의 늘일 박·추가 길이, 쉼표 초·재개 전 예비박을 편집한다. 기존 `구간 끝 기본 표현`은 기본값으로 남기고 같은 마디에 record가 있으면 마디별 페르마타·쉼표가 우선함을 명시한다.
- 마디 아 템포의 복귀 기본값은 앞선 마디·구간 중 시작이 가장 가까운 rit./accel.의 실제 시작 BPM이다. 앞선 변화가 없으면 직전 마디의 BPM을 쓰고, 첫 마디이면 그 마디의 BPM을 제안한다. 사용자가 직접 수정할 수 있다.
- 표 모드는 스크린 리더에 행·열 관계를 유지하는 native `table`, column header, row header를 사용한다.
- 홈과 편집기는 같은 탭 시각과 간격 계산을 사용한다. 구간 경계를 바꾸면 인접 경계도 움직인다. 총 마디 수를 줄이거나 앞 구간 설정으로 합치기 전 영향을 알리고, 연주 순서와 회차를 24개씩 제공한다. JSON 파일은 UTF-8 기준 가져오기·내보내기 각각 8 MiB까지 지원한다.
- 기기 맵을 수정할 때는 같은 IndexedDB 쓰기 transaction 안에서 revision을 검사한다. 프로젝트와 기기 모두 충돌 시 최신본과 초안을 보여 준다. 겹치지 않는 변경을 합치거나 내 초안을 최신 revision 기준으로 옮겨도 명시적인 다음 저장 전에는 최신본을 덮어쓰지 않는다. 구형 `segments`는 의미가 확인된 경우만 읽기 변환한다. 불명확하면 `tempo_map_recovery_required`와 원래 버전 번호를 반환하고, 편집 권한 확인 후 새 버전을 작성한다.
- 원격 Editor는 access role을 먼저 확인하고 member의 기존 맵은 읽기 전용으로 연다. 최신 맵 404와 빈 revision 목록이 함께 확인된 새 곡에서만 owner/leader에게 첫 revision 0 초안을 제공한다.
- 로컬 편집은 `/editor/:mapId?source=local`로 원격 repertoire와 구분한다. 로그인 중에도 같은 IndexedDB 맵을 유지하고 JSON 가져오기는 현재 맵의 식별자·revision을 보존한다. 저장 후 `메트로놈에서 열기`는 정확한 로컬 map ID 또는 원격 repertoire를 전달하며, 악보의 `score` 문맥은 돌아가기 경로로 보존한다.
- 로그인한 사용자의 원격 템포맵은 network failure에서만 현재 `userId`의 schema v6 snapshot으로 연다. 편집·가져오기·저장은 잠그고 보기·연결 재확인·JSON 내보내기는 유지한다. 서버가 승인한 사본과 사용자의 편집 초안을 분리한다. 프로젝트의 마지막 유효 초안은 탭의 `sessionStorage`에 계정·곡별로 두고 서버에서 편집 권한과 최신 버전을 확인한 뒤 복구를 제안한다.

---

## 5. 오디오·타이밍 엔진

### 5.1 AudioEngine 인터페이스 (플랫폼 어댑터)

```ts
interface AudioEngine {
  readonly schedulingStrategy?: 'lookahead' | 'entireTimeline';
  /** 절대 시각(오디오 클럭 기준)에 클릭음 예약 */
  scheduleClick(atAudioTime: number, kind: 'downbeat' | 'beat' | 'sub' | 'countIn'): void;
  now(): number;                    // 오디오 클럭 현재 시각 (초)
  outputLatency(): number;          // 추정 출력 지연
  start(): Promise<void>; stop(): void;
}
```

- 일괄 예약 엔진은 [BatchAudioEngine](../packages/audio/src/engine.ts)의 `scheduleClicks(clicks, endAudioTime?)`을 구현한다. 무음 마디만 남는 빈 배열에도 종료 시각을 함께 전달해 마지막 클릭 뒤 페르마타와 쉼표를 보존한다.
- 브라우저의 `WebAudioEngine`은 단독 연습에서 120ms 앞까지 클릭과 악보 반주를 같은 오디오 시각에 예약한다. 웹 합주의 클릭은 2초 앞까지 예약한다. 음정 악기는 삼각파, 지원하는 GM 드럼 키는 킥·스네어·림·톰·하이햇·심벌·벨의 합성 타격음을 사용한다. 악보에서 선택한 드럼 키의 24kHz 모노 PCM을 첫 예약 전에 한 번 생성하고 같은 출력 컨텍스트에서 재사용한다.
- 드럼은 강약을 반영하고 무음(velocity 0)을 건너뛴다. 타격은 기보 길이와 고유 감쇠 시간 중 먼저 끝나는 시점에 멈춘다. 예약이 늦거나 중간 시각에서 진입하면 이미 지난 어택을 건너뛴다. 붙임줄은 같은 파트·성부·보표·MIDI 키와 소리 종류가 일치하는 연속된 음끼리 잇는다. 결과적으로 같은 번호의 드럼과 음정 악기를 함께 울릴 수 있다. 재생 정지는 예약한 타격과 울리는 감쇠음을 함께 끊고 연결을 해제한다.
- Capacitor 구현: `NativeAudioEngine`. 전체 타임라인을 한 native batch로 넘겨 WebView가 suspend되어도 iOS `AVAudioEngine` 또는 Android Oboe callback이 절대 monotonic 시각에 클릭을 재생한다.

- iOS의 `NativeClickQueue`는 한 음원에 가장 긴 클릭이 끝날 때까지 다른 소리를 배정하지 않는다. `NativeClickRenderer`가 여덟 재생 노드를 한 믹서에 연결해 다음 클릭을 정확한 시각에 겹쳐 울린다. Android의 `mixClicks`는 같은 프레임에 걸친 클릭을 채널별로 더한다. [모바일 클릭의 네 분할 검사](../scripts/audio_quality/README.md#모바일-클릭의-네-분할-검사)에서 두 경로의 출력과 예상 파형을 대조한다.
- `cancelScheduledFrom()`은 다음 마디 revision 전환과 stop에서 경계 이후 native queue를 제거한다. Android는 `mediaPlayback` foreground service, audio focus, MediaStyle stop action, 자연 종료 deadline을 함께 관리한다.
- Android는 출력 준비 전후 시각과 종료 판정에 Oboe 첫 프레임과 같은 C++ `CLOCK_MONOTONIC`을 쓴다. 포커스 대기 시간 초과는 같은 재생 번호가 아직 시작 중일 때만 적용한다. 웹뷰의 주 문서를 교체하면 `onPageStarted`에서 기존 플러그인 요청과 같은 순서로 이전 출력을 정리한다. 구독 해제나 백그라운드 전환만으로는 이 정리를 실행하지 않는다.
- 네이티브 예약·취소 실패는 해당 재생에서 즉시 처리한다. 명시한 정지 요청의 거절은 다른 재생이 출력을 넘겨받기 전까지 `stopError`로 전달한다. 해제 중인 엔진은 해제 호출자에게 오류를 반환한다. 정지 신호의 수신 확인은 방의 통신 상태이며, 기기의 출력 종료 확인은 별도로 처리한다.

### 5.2 룩어헤드 스케줄러 (Two Clocks 패턴)

JS 타이머(`setTimeout`)는 수십 ms 지터가 있으므로 소리 발생 자체에 쓰지 않는다.

```
[Web Worker 타이머, 25ms 주기]
  └─ tick(): 예약 범위(단독 120ms, 합주 2초)에 들어온 박을 타임라인에서 찾아
             audioCtx 절대시각으로 AudioBufferSourceNode.start(t) 예약
             → 예약된 박을 beatQueue에 push (예약된 박 metadata 추적)

[메인 스레드 rAF 루프]
  └─ audioTime = engine.now() 를 읽어 transport anchor 기준 타임라인 시각 계산
     → locate()와 결정론적 박 경계로 현재 위치·progress 렌더
     → 예비박의 progress는 재생 전에 만든 예비박 계획의 경계로 계산
```

- 표시 progress는 선예약 큐에 다음 박이 들어오는 시점에 의존하지 않는다. 오디오 클럭과 전개된 타임라인 또는 예비박 계획으로 박 구간 전체의 진행률을 계산하며 오디오 예약 시각과 WS 동기화 계약은 유지한다.
- 타이머를 **Web Worker**에서 돌리는 이유: 백그라운드 탭에서 메인 스레드 타이머가 1s+로 스로틀되는 것을 회피.
- 클릭음은 실시간 합성(oscillator) 대신 **미리 디코드한 짧은 샘플 버퍼** 사용 (다운비트/일반박/분할박/예비박 4종, 음높이·음색 구분).
- scheduler는 무음 구간에도 타임라인의 오디오 시각을 계속 추적하며, 마지막 클릭을 예약했다는 이유로 종료하지 않는다. 페르마타·쉼표 꼬리를 포함한 `totalDurationSec`에서 자연 종료해 조기 정지와 불필요한 마지막 예비박을 막는다.
- 재생 중 템포를 바꾸면 안전하게 예약할 수 있는 같은 마디·회차 경계에 맞춰 새 타임라인으로 전환한다. 첫 예비박 중에는 진입 마디를 기준으로 한다. 교체 입력을 검증한 뒤에만 기존 예약을 취소한다. 더 이상 적용할 경계가 없으면 다음 재생에서 반영한다.
- 예약용 Worker의 Blob URL은 첫 tick과 오류, 정지 중 가장 먼저 발생한 시점에 반납한다. 첫 tick 전 로드 실패에는 같은 내장 코드를 data URL로 한 번 시도하고 이후 오류는 재생을 멈추고 알린다. 예약 시점을 20ms 넘겨 놓친 가청 클릭은 뒤늦게 울리지 않고 `fmr:missed-click`으로 알린다. 이 수치와 화면 프레임 지연, 실제 출력 파형의 차이는 별도로 측정한다.

### 5.3 예비박 (Count-in)

- `seekPoint` 시각 앞에 시작 구간의 박자·템포로 1–2마디의 예비박을 삽입.
- 쉼표의 `countIn`이 켜져 있으면 설정한 무음 초가 끝난 뒤 실제 다음 연주 마디의 박자·템포로 같은 `countIn.measures`만큼 예비박을 넣는다. 예비박 시간은 `durationSec`에 포함되지 않으며 반복이나 D.C./D.S. 뒤의 복귀 마디도 같은 규칙을 따른다.
- 소리: 본 박과 구별되는 음색(높은 우드블록 등). 시각: 기존 오디오 frame/rAF에서 자동 갱신하는 비모달 팝업 카드로 `예비박` 라벨, `--count-in` 색, 큰 카운트다운, 진입할 마디를 표시한다. 시작 예비박과 쉼표 뒤 재진입 예비박은 같은 표현을 사용한다. 해당 예비박을 끄면 표시하지 않고 본박 시작·정지 시 즉시 제거한다. 표시 변경은 클릭 예약 시각을 바꾸지 않는다. 예비박 팝업과 앱의 상태 문구는 4/4 한 마디에서 `3 → 2 → 1 → 0`으로 표시하며, 각 `0`을 한 박 유지한다. 두 마디일 때는 첫 마디와 마지막 마디를 구분하고 마지막 `0` 뒤에 본박으로 들어간다.
- 카드는 박 시각화 영역 위에 한정하고 정지·메뉴 조작과 focus를 보존한다. 모바일 일반·집중 화면에서는 큰 숫자 영역에만 표시하며 하단 원형 영역의 중복 countdown과 예비박 배경 progress를 억제한다. desktop/fullscreen·세션·단독 악보도 같은 규칙을 사용하고 embedded score는 세션 표시만 한 번 둔다. 짧은 악보 바는 가로형 카드로 맞추고 reduced motion에서는 숫자 변화만 유지한다.
- 공용 `BeatVisualizer`의 기본 inline 모드는 호환 유지한다. 그 모드의 예비박은 일반 박 원을 생략한 단독 카운트다운과 기본 bar의 진행 track을 사용하며, 기존 beats variant 숫자의 24–160px 제한도 유지한다. 앱의 팝업 표시와 기본 inline 표시를 동시에 중복 렌더하지 않는다.
- 예약 대기와 예비박의 화면 문맥은 최종 anchor의 마디·pass·구간·박 수를 유지한다. optional `isWaiting`은 첫 오디오 전의 대기를 나타내며 이때 박 강조·접근성 announcement·반응 배경을 억제한다. 표시 상태는 오디오 예약 시각에 영향을 주지 않는다.
- 동기 세션에서는 `serverStartTime`이 **예비박의 첫 박** 시각이 되도록 정의한다 (전원 같은 예비박을 들음).

---

## 6. 실시간 동기화 프로토콜 (기능 3)

### 6.1 목표와 접근

- 같은 방에서 보정된 내장·유선 출력의 클릭 차이는 ±10ms 이내, 최악 30ms 이내를 목표로 한다. 두 실제 기기의 클릭을 함께 녹음해 파형으로 확인한다.
- 서버가 고정한 템포맵 버전, 시작 마디, 미래 시작 시각을 모든 참가자에게 보낸다. 각 기기는 로컬 오디오 시계로 클릭을 미리 예약한다. 시작 뒤 한동안 회선이 끊겨도 이미 시작한 타임라인은 진행하며, 새 시작·정지 명령과 복구에는 서버 연결이 필요하다.

| 연결 후보 | 적용 범위와 선택 근거 |
|---|---|
| 서버 웹소켓(WSS) | **현재 합주방에서 사용한다.** Wi-Fi·유선·셀룰러·인터넷을 공유하는 핫스팟에서 같은 서버에 접속한다. 웹과 iOS·Android 앱이 같은 합주방 클라이언트를 재사용하며, 각 기기는 별도 네트워크로 접속할 수 있다. [WebSocket 규격](https://www.rfc-editor.org/rfc/rfc6455) |
| WebRTC 데이터 채널 | 웹 기기 간 직접 경로를 구성할 수 있다. 연결 정보를 교환해야 하고 일부 망에서는 TURN 중계가 필요하다. 각 기기의 시계·출력 지연 보정은 여전히 필요하다. [WebRTC 연결 절차](https://webrtc.org/getting-started/peer-connections) |
| WebTransport | 호환되는 브라우저와 서버 사이에 데이터그램·스트림을 제공한다. 서버와 프록시를 추가로 구성해야 하며 짧은 제어 메시지만 보내는 현재 합주에서 클릭 오차가 개선된다는 기기 실측은 없다. [W3C WebTransport](https://www.w3.org/TR/webtransport/) |
| 인터넷 없는 연습실 | 로컬 방 서버를 배치해 인증과 방 접속까지 제공하면 같은 네트워크에서 서버 방식도 가능하다. 휴대폰끼리 방을 만들려면 Nearby나 지원 기기의 Wi-Fi 직접 연결, 같은 LAN에서 음악 앱들의 템포·박 위치를 맞추려면 Ableton Link가 후보다. 현재 앱에는 오프라인 방 호스트나 이 네이티브 연동이 없다. [Nearby Connections](https://developers.google.com/nearby/connections/overview) · [Ableton Link](https://ableton.github.io/link/) |
| Bluetooth LE·NFC·USB/MIDI | 저전력 블루투스는 호환 주변 장치와의 데이터 통신, NFC 태그는 방 링크 전달, USB·블루투스 MIDI Clock은 호환 악기 동기화에 쓸 수 있다. 현재 방의 블루투스 표시는 무선 오디오 출력 상태다. [Web Bluetooth](https://developer.chrome.com/docs/capabilities/bluetooth) · [Web NFC](https://developer.chrome.com/docs/capabilities/nfc) · [MIDI 메시지 규격](https://midi.org/summary-of-midi-1-0-messages) |

### 6.2 시계 동기 (NTP 유사, WS 위에서)

새 클라이언트는 방 소켓 URL에 `?clock=4`를 붙인다. 기기가 보낸 PING의 정수 `t0`는 응답 식별용이고, 계산에는 브라우저의 단조 시계로 기록한 실제 송신·수신 시각을 사용한다. 서버는 수신 직후와 참가자 확인 후 PONG 송신 직전에 읽은 두 시각을 나노초로 보낸다. 클라이언트가 밀리초로 환산하면 다음과 같이 계산할 수 있다. [NTP 네 시각 공식](https://www.rfc-editor.org/rfc/rfc5905.html#section-8)

```text
T0 기기 송신 → T1 서버 수신 … T2 서버 송신 → T3 기기 수신
네트워크 RTT = (T3 − T0) − (T2 − T1)
서버와 기기의 시계 차이 = T1 − (T0 + 네트워크 RTT / 2)
```

- 구 클라이언트가 옵션을 생략하면 서버는 송신 시각 필드를 생략한다. 새 클라이언트가 구 서버에 접속해 필드가 없을 때는 기존 세 시각 계산을 쓴다. 필드가 있으나 값이 잘못됐거나 네트워크 RTT가 음수가 되면 해당 표본을 제외한다.
- 입장·재접속 때 80ms 간격으로 측정해 유효 표본 10개 중 네트워크 RTT가 가장 짧은 표본으로 시작한다. 그 후 10초마다 측정한다. 가장 최근의 정규 응답이 지연 급증으로 보류되면 300ms 뒤 한 번만 재측정한다. 다음 정규 측정의 간격은 그대로 유지하고 다음 회차에 도착한 재측정 응답은 버린다. 재측정과 원래 측정 중 더 짧은 RTT 하나만 해당 회차에 남긴다. 최근 8회차의 최소 RTT로 지연 급증을 거르고, 채택한 측정값을 20%씩 반영한다. 회선이 지속적으로 바뀌면 이전 최솟값도 이 범위에서 빠진다.
- 소켓을 열 때 15초, 입장 확인 후 첫 유효 시계 응답을 기다릴 때 20초의 기한을 둔다. 현재 연결에 한 번만 대응하는 PONG의 시각 관계를 확인하면 다음 응답 기한을 32초로 갱신한다. 왕복 시간이 길어 오프셋 계산에서 제외한 표본도 서버 응답을 확인한 것이다. 중복·미요청 응답과 잘못된 시각은 인정하지 않는다.
- 초기 측정 뒤에는 참가자에게 알리는 최신 RTT를 시계 갱신에 사용한 RTT와 구분한다. 갱신을 보류해도 참가자 목록과 정지 수신 확인에는 이번에 받은 유효한 RTT를 보고한다. 기기 시각으로 표시하는 갱신 시각은 예약 계산에 쓰지 않는다.
- 서버에서 머문 시간은 네 시각으로 분리할 수 있다. 상향 18ms·하향 6ms처럼 경로가 비대칭이면 시계 차이는 여전히 6ms 크게 추정된다. 동일 Wi-Fi에서 시계 추정 오차 1–5ms는 설계상의 기대치다. 스피커가 실제로 울리는 시각에는 §6.5의 출력 지연도 관여한다.

### 6.3 세션(방)과 트랜스포트 상태

```ts
// 서버가 방마다 유지하는 단일 진실
interface TransportState {
  roomId: string;
  repertoireId: string; revision: number;
  status: 'idle' | 'armed' | 'playing' | 'stopped';
  anchor?: { measure: number; pass: number };
  serverStartTimeNs?: number; // 예비박 첫 박의 서버 시각 (epoch ns)
}
```

**WS 메시지 (packages/protocol)**

| 방향 | 메시지 | 내용 |
|---|---|---|
| C→S | `JOIN_ROOM` | roomId, 인증 토큰 |
| C↔S | `PING`/`PONG` | 시계 동기 (§6.2) |
| C→S | `CMD_START` | anchor(마디), 리더/권한자만 |
| C→S | `CMD_STOP`, `CMD_SEEK` | |
| S→C | `TRANSPORT` | TransportState 전체 (모든 변경 시 + 입장 시) |
| S→C | `TEMPOMAP_UPDATED` | 예약된 revision 알림. 현재 서버는 활성 방의 고정 revision을 바꾸거나 편집 결과를 broadcast하지 않음 |
| S→C | `ROOM_ROSTER` | 참가자·준비 상태 표시용 |

- `CMD_START` 처리: 서버는 `serverStartTime = serverNow + lead`(기본 3초, 최악 RTT·재생준비 여유) 를 찍어 `TRANSPORT` 브로드캐스트.
- 방 생성 시 `TempoMap` revision과 유효 `(measure, pass)` anchor 집합을 고정한다. 이후 템포맵 편집은 활성 방 revision을 바꾸거나 참가자에게 새 타임라인을 밀어 넣지 않는다.
- **늦게 합류/재접속**: 타임라인이 결정론적이므로 `elapsed = serverNow - serverStartTime` 으로 현재 위치를 계산해 **다음 마디 경계부터** 합류(중간부터 소리 냄). 시퀀스 재전송 불필요.
- 로컬 타임라인 자연 종료 시 리더가 `CMD_STOP`을 보내 서버를 `stopped`로 정리한다. `4000/4400/4403/4404` close는 terminal, `4401`은 해당 소켓이 입장 때 사용한 토큰으로 갱신을 요청한다. 다른 API가 이미 교체했으면 그 값을 재사용하고, 갱신 중 네트워크가 복구되어도 새 소켓은 결과를 기다린다. 이전 연결의 갱신 결과는 폐기한다. 인증 API의 일시 오류는 재시도하고 401 또는 갱신 뒤 두 번째 거부는 종료한다.
- 준비 변경과 시작·정지는 별도로 응답을 기다린다. 같은 `requestId`의 명단 또는 재생 상태가 명령을 확인하며, 5초가 지나면 재시도를 안내한다. 다른 리더의 응답이나 주기 신호는 대기 중인 내 명령을 확인하지 않는다. 준비 응답이 없어도 리더는 수동·자동 정지를 보낼 수 있다.
- 참가자의 소리 준비에는 10초 제한과 명시적 취소가 있다. 준비를 취소하면 자동 참여를 해제하고, 직접 합류의 재생 예약이 성공하면 새 준비 상태를 보낸다. 출력 경로 변경을 감지한 기기는 `JOINED.outputReports`가 참인 경우 `REPORT_RTT`에 보정과 무선 지정의 현재 상태를 포함한다.
- 재생 명령은 현재 `expectedVersion`과 일치할 때만 반영한다. 시작 위치·예비박·시작 시각·예정 종료 시각을 같은 버전으로 저장한다. 명단은 별도의 `ROOM_ROSTER.payload.version`을 사용하며, 늦은 준비 확인은 대기만 풀고 새 명단을 되돌리지 않는다. 권한을 잃으면 리더 설정과 아직 준비 중인 명령을 폐기한다.
- 초대 링크 복사가 Clipboard API 미지원·권한 거부로 실패하면 같은 URL을 선택 가능한 read-only input과 재시도 조작으로 제공한다.
- production 서버 상태는 PostgreSQL `PracticeSession` + Redis room state를 권위 경계로 삼고, 프로세스 메모리에는 해당 인스턴스의 socket만 둔다. presence는 heartbeat TTL, room은 logical expiry sorted set으로 회수하며 PING 응답 뒤 최신 transport를 다시 보내 pub/sub 유실을 복구한다.

### 6.4 동기 시작 시퀀스

```mermaid
sequenceDiagram
    participant L as 리더
    participant S as 서버
    participant M as 멤버들
    L->>S: JOIN_ROOM / 멤버들도 입장
    par 각자
        M->>S: PING×10 → offset 추정
        L->>S: PING×10 → offset 추정
    end
    Note over L,M: 사용자 준비 클릭 → prepareAudio, 아직 재생하지 않음
    M->>S: READY
    Note over L: 시작 클릭 → prepareAudio 완료
    L->>S: CMD_START {measure: 26}
    S->>L: TRANSPORT {serverStartTime = now+3s, anchor 26}
    S->>M: TRANSPORT {동일}
    Note over L,M: 각자 로컬 변환: localAudioTime = f(serverStartTime, offset, 캘리브레이션)
    Note over L,M: 예비박 1~2마디 → 26마디 본 재생 (이후 네트워크 무관)
```

독립 악보의 유한 구간 연습은 원본 마디 번호와 첫 시작→첫 끝 방문을 기준으로 연주 경로를 자른다. 구간 내 도돌이는 보존하고 범위 밖 마디는 생략한다. 박자·못갖춘마디·도착 템포·페르마타·마디 뒤 쉼을 해당 마디의 동일 규칙으로 전개한다. 쉼에 예비박이 지정되면 다음 회차에서도 실제 다음 시작 마디의 템포·박자를 사용한다. 클릭·반주·화면에 같은 타임라인을 넘기며 최종 무음이 끝나면 정지한다. 원본 맵과 합주방의 revision은 그대로다.

### 6.5 출력 지연 캘리브레이션 (실사용 품질의 핵심)

- 기기·출력장치별 오디오 파이프라인 지연이 수십~수백 ms 편차 (특히 **블루투스 스피커/이어폰 100–300ms**).
- 웹 합주의 준비와 직접 합류 시 사용 중인 계정·출력 장치에 유효한 보정이 없으면 `latencyHint: playback`으로 오디오 컨텍스트를 생성한다. 연속 재생을 위해 여유를 요청하므로 기기에서 실제로 소리가 나거나 멎기까지 더 걸릴 수 있다. 기본 독립 연습과 반주, 보정 측정 및 저장한 보정 적용 시에는 `interactive`를 유지한다. 준비와 다음 시작 사이에 적용 조건이 바뀌면 먼저 이전 엔진의 종료를 기다린다.
- 수동 보정값이 없는 웹 기기는 실행 중인 오디오 엔진에서 최근 출력 프레임의 `contextTime`과 `performanceTime`을 얻어 목표 시각을 오디오 시각으로 바꾼다. 이 쌍에 장치 출력 지연이 이미 반영돼 있다. [W3C Web Audio 출력 타임스탬프](https://www.w3.org/TR/webaudio/#dom-audiocontext-getoutputtimestamp)
- 웹 오디오를 갓 재개하면 첫 출력 프레임이 늦게 제공될 수 있다. 유효한 쌍이 이미 있으면 즉시 사용한다. 쌍이 없을 때는 지원 브라우저의 보이는 탭에서만 12ms마다 최대 144ms 재확인한다. 대기 마감 시각은 목표 첫 박보다 적어도 `120ms 사전 예약 시간 + 엔진의 추정 출력 지연`만큼 이르다. 진행 중인 방에 합류할 때 예비박이 진행 중이면 지정 마디의 첫 박, 그 뒤라면 고정된 타임라인에서 실제로 다음에 방문할 마디의 첫 박을 목표로 삼는다. 그 경계까지 예약 여유가 부족하거나 남은 마디가 없으면 추가 대기를 생략한다. 대기 중 정지·페이지 이동·새로운 시작으로 요청이 취소되면 이전 요청은 예약하지 않는다. 서로 다른 브라우저에서 같은 박의 출력 추정과 실물 기기의 음향 도착 시간은 별도로 검증한다. [교차 브라우저 30분 결과와 실측 방법](../scripts/audio_quality/README.md#수정-전후-교차-브라우저-30분-측정)
- 기한 안에 유효한 출력 프레임을 얻지 못한 웹 기기와 네이티브 엔진은 엔진 시계와 추정 출력 지연을 쓴다. 사용자가 테스트 클릭에 맞춰 탭해 수동 보정값을 저장하면(0ms 포함), 탭을 측정할 때 사용한 엔진 출력 지연에 그 보정값을 더해 적용한다.
- 웹 합주는 2초 앞까지 클릭을 예약한다. 유효한 출력 프레임으로 시작했다면 연주 중 최소 250ms 간격으로 출력 프레임과 방의 최신 시계 오프셋을 읽고 최근 세 표본의 중앙값을 사용한다. 0.5ms를 넘는 차이를 초당 최대 8ms씩 다음 예약에 반영한다. 예약할 때도 직전 클릭과의 악보상 간격을 기준으로 초당 8ms 상한을 다시 적용한다. 예를 들어 120 BPM의 4분음표는 4ms, 16분음표는 1ms 이내다. 이미 예약한 박은 유지한다. 화면과 햅틱은 두 클릭의 실제 예약 시각 사이에서 악보 시각을 구하고 예약 취소는 같은 관계를 역으로 적용한다. 수동 보정과 네이티브 일괄 재생은 시작 시점의 매핑을 쓴다.
- 클릭을 1초 간격으로 아홉 번 예약한다. 예상 출력 시점 200ms 전부터 450ms 뒤까지 양 끝을 포함해 클릭별로 한 번 받는다. 클릭 예약과 입력 판정은 같은 대기 시간을 쓰며, 초 단위 예약 시각에서 대기 시간을 역산하지 않는다. 첫 탭을 제외한 여덟 잔차의 중앙값을 보정값으로 사용한다. 누락·중단 또는 여덟 값의 범위가 200ms보다 크면 다시 측정한다. 사람의 반응 시간이 포함된 값이다.
- 기기에는 계정·설치·출력 이름별로 기록하고 로그인한 사람은 서버 전송을 재시도할 수 있다. 수동값 선택은 현재 계정·설치·출력 경로와 일치할 때만 유효하다. 측정 화면을 다시 열면 현재 적용한 출력 이름을 표시한다. 장치 목록 변경을 감지하면 자동으로 복귀하고 열려 있는 측정 화면에서는 출력 이름을 다시 받는다. 이전 설치의 기록은 이름과 측정일을 확인한 뒤 연결한다.
- 합주방은 각 참가자의 RTT와 출력 보정 여부를 표시한다. 무선 장치 목록은 후보로 안내하고 실제 사용 여부는 사용자가 지정한다.
- 합주방의 가입 확인은 ‘방 연결됨’으로 표시한다. 연결 정보는 최근 채택한 왕복 표본에 대해 서버 수신·송신 및 클라이언트 송신·수신 시각을 사용한다. 서버 처리 시간을 뺀 왕복 지연을 R이라 할 때, 방향별 지연이 음수가 아니고 표본 도중 시계 속도 차이가 무시 가능하면 가능한 서버−클라이언트 시계 차이 구간은 [서버 송신−클라이언트 수신, 서버 수신−클라이언트 송신]이다. 따라서 표본의 중간 추정값에서 ±R/2를 소수 첫째 자리까지 바깥쪽으로 표시한다. 구형 응답에 서버 송신 시각이 없으면 처리 시간까지 포함한 보수적인 왕복 폭을 쓴다. 이 표본 범위로 필터 추정값의 미래 오차나 기기 간 실제 음향 차이를 보장할 수 없다. [RFC 5905 §8](https://datatracker.ietf.org/doc/html/rfc5905#section-8)
- 새 방 소켓은 기존 시계 표본을 초기화한다. 최초 10개 유효 표본 전에 시계 차이는 미확정이다. 복구한 방의 시작 시각이 같으면 기존 연주와 출력 보정량을 유지한다. 서버가 다른 시작 시각이나 정지를 보내면 기기는 이전 예약을 즉시 취소한다. 새 시작은 유효한 시계 표본을 얻어 다음 마디 첫 박에 합류하며, 로컬 예약 취소가 방 전체를 정지시키지 않는다. 아직 재생하지 않은 기기는 시각 측정 전 소리를 준비할 수 있으며, 실제 예약은 새 표본으로 시계 차이를 계산한 뒤 시작한다. 측정 결과 0 ms도 유효하다.
- 시각 표시는 오디오보다 별도 오프셋(디스플레이 지연 ~1프레임)을 둔다.

---

## 7. 악보 처리 (기능 2의 마디 세기 + 기능 4)

원본과 주석 요청이 끝난 시점에 `GET /scores/{id}`로 접근 권한·곡 소속·ready 상태를 다시 확인한다. 이때 설정과 마디 맵 쌍은 처음 읽은 revision을 유지한다. 저장소 서명 링크의 403·404·410만으로 사본을 지우지 않는다. 앱 API에서 삭제가 확인되면 선택한 사본을 비우고 목록과 접근 권한을 다시 읽는다.

원격 악보를 열 때는 악보 정보와 마디 맵을 한 번에 읽는다. 마디 맵이 없다는 응답과 요청 실패는 구분한다. 실패한 상태에서는 원본을 볼 수 있어도 기존 마디 맵을 덮어쓸 수 없다. 저장은 같은 버전을 전제로 하며 충돌하면 현재 서버 값과 작성 중인 값을 함께 제시한다. 기기 안의 악보 정보와 마디 맵, 맵의 생성과 최초 연결도 각 변경을 하나의 IndexedDB 트랜잭션으로 처리한다.

마디에 연결한 표시는 다른 파트의 해당 마디에 투영한다. 필기 원본을 열 때 독립 악보 화면은 주소의 `measure`에 공통 마디 번호를 지정하고 과거 페이지 좌표를 전달하지 않는다. 합주에서는 대상 파트가 로드되면 개인 열람 위치만 설정하고 재생 시계와 합주방 주소를 유지한다. 페이지 위치를 사용하는 표시는 그 악보에만 속한다. MusicXML은 폭 960 기준의 배치에서 좌표를 저장하고, 기존의 가변 폭 위치는 이전 배치로 다시 열어 확인할 수 있다. 구형 펜 획은 쪽과 정규화 좌표를 알아낼 수 있을 때만 그린다. PDF 사본은 공유 범위를 먼저 확정하고 해당 범위의 표시 수, 그릴 수 있는 위치 수와 누락 번호를 구분한다. 프로젝트 원본은 내보내기 전후 마디 맵 버전을 검사한다. 저장한 연습 버전은 해당 버전의 위치를 따른다.

MusicXML의 수치 강약은 `sound@dynamics`를 파트의 현재 연주 위치에 적용하고, `note@dynamics`는 해당 음만 덮어쓴다. `backup`으로 앞 시간에 돌아가 적은 성부도 실제 마디 안의 시작점 순서로 해결한다. 지시의 일반 offset은 시각 위치이고 `sound="yes"`가 있을 때 소리에도 적용하며, `sound` 자식의 offset이 우선한다. MusicXML의 100%는 MIDI 세기 90이다. 정수로 반올림해 0~127 범위를 사용하고, 기존 기본 세기 90에서의 합성 진폭을 0.08로 유지한다. 0은 새 음을 울리지 않는다. 붙임줄은 첫 음의 세기를 유지한다. 검토 화면의 첫 소리와 화음 수에서도 강약 0으로 시작해 같은 성부·보표·실음·타악기 여부·옥타브 중복 여부로 끊김 없이 이어지는 음을 제외한다. 뒷마디에서 직접 시작하거나 마디 사이에 쉼이 있으면 붙임줄을 끊고 그 마디의 음을 다시 판단한다. 마디별 표현이 있으면 해당 마디의 설정이 구간 끝의 쉼보다 우선한다. 회차별 지시와 수치 없는 시각 기호는 현재 수치 합성 범위 밖이다. [MusicXML sound](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/sound/) · [note](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/note/) · [offset](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/offset/)

단독 악보의 선택 반주는 `createScoreMeasureClock`으로 음표의 4분음표 단위 위치를 해당 마디의 실제 시간에 대응시킨다. 반복 방문 때 다시 전개하고, 이어지는 붙임줄은 합치며 무음·예비박을 넘어 소리가 이어지지 않도록 한다. 같은 Web Audio 시계로 클릭과 합성음을 예약하고 악보 위 박 표시는 그 시계에서 읽은 위치를 사용한다. MusicXML은 OSMD 배치, Audiveris PDF는 실제 마디 경계와 음표 열을 우선 사용한다. 페이지 크기·단·마디 수를 확인할 수 없는 PDF는 추정 영역과 경고를 제공한다.

PDF·이미지에서 리더가 고른 외부 반주 파일은 브라우저에서 압축을 풀어 미리 듣는다. 명시적으로 공유하면 서버가 최대 8 MiB의 UTF-8 MusicXML을 확인하고 기존 승인 ID를 대조해 새 승인본을 저장한다. 앱 안에서 인식 원본의 음높이를 바꾼 복사본을 공유할 때는 악보 잠금 안에서 원본 작업 ID도 대조한다. 검토한 원본 또는 승인본이 먼저 바뀌면 409를 반환하고 최신 결과를 다시 검토한다. 검토에 사용한 마디 맵 버전과 템포맵 버전도 함께 비교한다. 새 승인본에 검토한 파트의 순번이 기록되며, 단원은 승인한 파일의 전체 파트 중에서 고른다. 기기에서만 듣던 파일을 박자 분석에 사용하려면 별도의 서버 전송을 선택한다. 원본 음 길이 검토에서는 owner/leader에게 현재 검토 작업 ID와 일치하는 원본 XML의 다운로드를 제공한다. 검토 응답의 Blob을 그대로 사용하며 다운로드와 교정 파일 미리듣기는 원본 PDF·인식 초안·승인본을 변경하지 않는다. 각 파일은 독립된 ID를 얻는다. OMR 작업 없이도 파일을 공유할 수 있고 같은 악보의 인식 초안은 별도로 검토할 수 있다. 인식기가 여러 악장을 내보내면 현재 후보의 후속 악장 원본을 ZIP으로 받는 별도 읽기 경로가 있다. 파일을 합치거나 승인하기 전에 리더가 원본과 마디를 대조한다.

프로젝트의 악보 가져오기, 저장된 MusicXML 재분석, 반주에서 만드는 템포맵 초안은 같은 곡의 검토 화면을 공유한다. 초안 저장이 끝날 때까지 다른 초안 생성·버리기를 잠그고, 새 분석 결과를 기다리는 동안 기존 초안을 저장·폐기하지 않는다. 작업이 실패하면 기존 검토 내용을 유지한다.

자동 인식 요청은 악보 행을 잠근 뒤 현재 마디 맵 revision을 검사한다. 그 revision에서 아직 대기·실행 중인 작업이 있으면 그 ID를 반환한다. 악보를 다시 열 때는 최근 작업을 조회하며, 실패한 작업이 남긴 임시 파일에서 마디나 음표를 읽지 않는다. 성공한 검토본도 기존 공유본을 바꾸려면 리더의 승인이 필요하다. 대기 작업과 중단 후 회수할 후보를 주기적으로 찾는다. 먼저 처리하던 작업자의 뒤늦은 결과는 현재 선점 시각과 다르면 버린다. 마디 초안은 검토한 작업·버전·쪽 선택을 확인한 뒤 적용하고 기존 번호 보정을 유지한다.

파트별 음높이 결과는 압축된 검토본과 승인본으로 분리한다. 멤버는 승인본만 열 수 있다. 인식 마디 영역 저장, 반주 승인, 인식 템포맵 저장은 독립적이다. 템포맵은 초안 검토 전 확인한 revision을 검사하고 그 사이 변경이 있으면 409를 반환한다.

마디를 골라 연주하면 해당 위치부터 남은 실제 방문 순서에서 음 길이를 검사한다. 반복으로 앞 마디에 다시 가면 그 마디도 검사한다. 리더는 인식 후보에서 박자표·못갖춘마디·성부 위치에 비춰 마디 끝을 넘는 음과 종료 변경량을 검토할 수 있다. 교정본은 표준 `note@release` 값으로 연주 종료만 앞당긴다. XML의 `duration`, 화음·다른 성부의 시작 위치, 템포맵과 원본 초안은 보존한다. 마디 끝에서 이미 시작한 음이나 새 붙임줄을 여는 음은 직접 교정해야 한다. 원래 길이와 마디 끝 교정 사이에서 전환할 때는 별도의 승인본으로 교체할 수 있다. 이미 저장한 연습 버전은 당시 승인본에 남는다. 반주 공유 해제를 확정하면 그 악보의 저장 버전 전체에서 반주가 제외된다. [W3C MusicXML 4.0 음표의 종료 지시](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/note/)

악보 열람 실험에서 지속적인 스크롤보다 페이지 교체가 더 나았던 결과를 참고해 현재 마디가 보이는 동안 악보를 고정하고 필요할 때만 위치를 바꾸도록 했다. 악기별 실제 연주에서의 효과는 별도 비교가 필요하다. [Bell 등, 2005](https://researchcommons.waikato.ac.nz/items/921242c4-41c4-4cbc-a130-989da1517138)

### 7.1 입력 포맷별 전략

| 포맷 | 마디 인식 | 렌더링 | 비고 |
|---|---|---|---|
| **MusicXML** (.musicxml/.mxl) | **자동·정확** — 마디 수, 박자표, 템포 지시, 도돌이까지 파싱 → **템포맵 초안 자동 생성** | OSMD(OpenSheetMusicDisplay) 또는 Verovio | 최우선 지원 경로 |
| PDF/이미지 | 수동 매핑 기본 + 서버측 OMR(Audiveris) 초안 보조 | PDF.js | persistent job·bounded worker·원자 claim/orphan 복구, revision 고정, OMR은 베스트 에포트로 고지하고 자동 저장 금지 |
| 이미지 (스캔/사진) | PDF와 동일 | 이미지 뷰어 | |

MusicXML 로컬·서버 초안은 첫 파트에서 반복 시작점을 중첩 순서로 짝짓고, 반복 끝 바로 뒤의 다음 괄호까지 회차별 경로에 포함한다. Segno와 Coda의 이름, 마디 직속 `sound`, 마디선의 기호를 해석하며 대상이 하나로 결정되는 경우에만 이동을 만든다. 회차가 지정된 `time-only` 이동, 짝이 없는 괄호·목적지, 해석할 수 없는 이동 문구는 경고로 남긴다. 실제 클릭·반주·악보 이동은 같은 템포맵 방문 순서를 사용한다. [MusicXML 4.0의 반복·괄호](https://www.w3.org/2021/06/musicxml40/tutorial/midi-compatible-part/) · [sound 요소](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/sound/) · [공용 악보를 사용한 순서 검증](../apps/web/src/lib/musicxml-navigation.test.ts)

파트별 MusicXML에서 길이가 다른 파트를 고유한 마디 번호로 정렬할 수 있으면 개인·프로젝트 모두 같은 위치의 속도·반복·이동 지시만 비교한다. 마디별 MusicXML에서 일부 파트가 비면 첫 다섯 위치와 누락 수를 파트별로 알린다. 뒤에 나오는 음의 시작 마디는 유지한다. 어느 파트도 없는 마디는 건너뛰지 않고 해당 순번에서 분석을 중단한다.

개인과 프로젝트는 `work-title`을 첫 구간 이름으로 쓰고, 없으면 `movement-title`을 사용한다. 프로젝트 검토 화면은 선택한 파일명 또는 인식·교정 출처를 초안에 남기며, 현재 확인 중인 반주가 바뀌면 함께 보여 준다. 파일의 기기 미리듣기, 초안 분석 POST, 그룹 공유 PUT은 별도 동작이다. 승인본 상태와 본문이 다르면 파트를 선택할 수 없다. 명시적으로 공유를 해제한 뒤에는 후속 조회가 지연돼도 기존 선택을 복원하지 않는다.

PDF.js 문서는 선택한 Blob의 수명 동안 재사용하며 페이지 이동은 현재 렌더만 취소한다. 폭·device pixel ratio 변경은 같은 문서로 다시 그린다. 보기 모드에서는 현재 페이지가 완성된 뒤 다음 페이지 한 장을 준비한다. 마지막 페이지에서는 바로 앞 페이지를 준비한다. 별도 비트맵은 최대 400만 픽셀이고, 문서·폭·픽셀 비율이 바뀌면 해제한다. 합주 대기 중에는 마디가 없는 삽입지를 건너뛰고 매핑된 다음 쪽을 준비한다. 자동 추적 중에는 실제 다음 연주 마디가 가리키는 쪽을 우선한다. 예상한 쪽이 400만 픽셀을 넘으면 한도 안에서 축소본을 준비하고 이동 시 축소본 위로 상세 화면이 완성된 다음 교체한다. 미리 그리지 못한 쪽은 이동할 때 별도로 그려 완성 직후 교체한다. 그 사이에는 이전 쪽의 이미지와 접근성용 쪽 이름을 유지하고 새 쪽의 강조나 필기를 이전 악보 위에 그리지 않는다. OSMD 2.1.2는 `autoResize: false`로 생성하고 앱 소유 ResizeObserver가 실제 폭 변경만 묶어 그린다. 이탈·악보 교체 시 observer·예약 frame·sheet를 정리하고 늦게 끝난 load는 새 표면을 덮지 않는다. 브라우저 MXL은 ZIP 목록만 먼저 읽어 container와 선택한 XML만 비동기로 해제하며, 입력/악보 XML 50 MiB·container 64 KiB·항목 2048개 제한을 적용한다. 서버는 container(64 KiB 이하)에 지정된 첫 rootfile을 사용하며 ZIP 항목 수(2048개)와 압축비를 검사한다. 브라우저와 서버 모두 `.musicmxl` 별칭은 파일 앞의 ZIP 서명으로 XML과 MXL을 구분한다.

- **수동 마디 매핑 도구**: 시스템(단) 단위로 드래그 → 마디 경계선 클릭으로 분할 → 마디 번호 자동 부여(시작 번호·못갖춘마디 보정 가능). 페이지당 1분 내 작업이 목표. 결과물이 `MeasureMap`.

```ts
interface MeasureMap {
  scoreId: string;
  regions: { page: number; measureNumber: number;
             rect: { x: number; y: number; w: number; h: number } }[]; // 페이지 정규화 좌표
  measureNumberOffset: number;  // 파트보별 번호 어긋남 보정
}
```

저장·업로드 일관성:

- `Score.kind`·`instrument`와 `MeasureMap.regions`·`measureNumberOffset`은 `PUT /scores/:id/settings`에 `expectedMeasureMapRevision`을 함께 보내 한 transaction으로 저장한다. revision이 오래됐으면 metadata와 map 어느 쪽도 바꾸지 않고 409를 반환한다.
- `PUT /scores/:id/settings`와 `PUT /scores/:id/measure-map`은 map 조회 전에 같은 `Score` parent row를 잠근다. 아직 map이 없는 최초 생성도 직렬화하며, 방어적으로 발생한 unique insert 경합은 rollback 후 409로 변환한다.
- presign은 server-only final key와 client-visible staging key를 분리해 `pending` Score와 정확한 upload 만료 시각을 먼저 저장한다. local PUT도 token뿐 아니라 해당 pending row·만료·선언 크기를 업로드 전후에 다시 검증하고 임시 파일을 atomic publish한다.
- complete는 `Score FOR UPDATE`로 reaper·parent delete와 직렬화하고 staging을 final로 멱등 promote한다. 객체 copy 뒤 DB commit이 실패해도 다음 complete가 final의 정확한 크기를 확인해 복구하며, `ready` 전에는 목록·GET에서 pending을 숨긴다.
- Score·Repertoire·Project·Group·계정 삭제는 객체 저장소를 먼저 호출하지 않는다. 논리 삭제와 final/staging key의 durable outbox enqueue를 같은 DB transaction으로 commit하고 204를 반환한다. 다중 worker는 `SKIP LOCKED` lease로 claim해 객체를 멱등 삭제하고 bounded exponential backoff로 포기 없이 재시도한다.
- stale pending reaper는 만료+grace 뒤 잠근 Score와 outbox를 원자 정리한다. presigned 요청이 늦게 도착해 삭제 후 staging object를 다시 만들 수 있으므로 worker는 `guard_until`까지 staging key를 주기적으로 재삭제한다. S3 lifecycle rule은 방어층일 뿐 correctness를 대신하지 않는다. 목록 배지의 `scoreCount`는 `ready`만 집계한다.

### 7.2 마디 기반 내비게이션

- 곡(RepertoireItem)에 속한 모든 악보(총보·파트보들)는 **마디 번호라는 공통 좌표계**를 공유한다.
- 독립 악보 화면은 선택 마디에서 시작하는 자체 재생을 제공하고, 재생 카드에 현재 마디·BPM·박자·박을 표시한다. 로컬 PDF·이미지에는 저장된 템포맵을 연결하거나 `구간 편집`에서 첫 맵을 만들어 연결할 수 있다.
- 세션 안의 악보는 방의 고정 revision과 외부 transport만 사용한다. 마디 탭은 악보 탐색만 바꾸고 시작·정지는 세션 리더 조작으로 수행한다. 템포맵을 편집한 뒤 변경본으로 합주하려면 새 방을 만든다.
- 재생 중: 현재 `TimelineMeasure.measureNumber` 에 해당하는 region 하이라이트 + 자동 페이지 넘김.
- 총보↔파트보 전환: 현재 마디 번호 유지한 채 다른 Score의 같은 마디로 점프 (`measureNumberOffset` 적용).
- 가져오기 설정에서 선택한 종류와 악기 이름을 개인 악보의 최초 저장 또는 프로젝트 악보의 업로드 준비 요청에 함께 전달한다. 프로젝트 악기 이름은 앞뒤 공백을 뺀 120자까지이며 입력하지 않아도 된다.
- 총보·파트보 선택기는 `tablist`/`tab`/`tabpanel`로 연결하고 선택 tab만 tab stop으로 두며, 화살표와 Home/End로 파트를 순환한다.
- 마디 region과 page anchor의 `x/y/w/h`는 viewport나 카드가 아니라 실제 score page surface를 기준으로 0–1 정규화한다. zoom은 표시 크기만 바꾸며 저장 좌표를 바꾸지 않는다.
- 재생 중 사용자가 이전/다음 페이지를 직접 선택하면 auto-follow를 일시 중지한다. 현재 재생 마디로 이동하며 다시 추적하는 명시적 resume CTA를 계속 제공한다.
- 독립 악보의 재생 바는 재생 중이며 보기 모드일 때만 본문 상단 sticky를 적용하고 정지·매핑·필기 중에는 일반 흐름에 둔다. 폭 600px 이상은 2열로 압축하고 재생 중 템포맵 연결 상세는 숨긴다. 세션 악보의 박·재생 조작은 상단 sticky를 유지하며 520px 이상 무대는 2열로 배치한다. 독립 악보 화면의 compact 필기·매핑 도구는 `top: auto`로 상단 위치를 해제한 safe-area 하단 overlay로 띄운다. 세션에 포함된 악보 도구는 일반 문서 흐름에 두어 세션 조작·하단 내비게이션과 겹치지 않게 한다.

### 7.3 필기·주석 레이어

- 악보 위 벡터 오버레이(SVG/캔버스): 펜 스트로크, 텍스트, 셈여림·기호 스탬프.
- 펜·시스템 매핑은 pointer down에서 현재 `pointerId`를 capture하고 move/up에서 그 pointer만 반영한다. 스타일러스 필기 중 다른 손가락이 닿아도 스트로크에 섞지 않으며 `pointercancel`은 임시 상태를 폐기한다.
- page anchor는 원본 `scoreId`·page의 정규화 좌표에 고정한다. measure anchor는 곡의 canonical 마디 번호를 저장하고, 파트 전환 시 대상 `MeasureMap`과 `measureNumberOffset`으로 다시 배치한다.
- `GET /repertoire/:id/annotations`는 그 곡의 모든 Score에서 현재 사용자가 볼 수 있는 project 주석과 본인의 private 주석을 반환해 measure anchor의 파트 간 이동을 지원한다. 기존 `GET /scores/:id/annotations`는 score별 조회 경로로 유지한다.
- 저장은 JSON(원본 파일 불변). 공유 범위는 개인 / 프로젝트 공유다. mutation은 revision을 검사하는 REST commit만 수행하고, `/ws/repertoires/:id/annotations`는 commit 이후의 upsert/delete만 fan-out한다. 브라우저는 전체 목록 또는 직전 요청과 일치하는 응답을 받은 뒤 15초 후 연결을 확인하고 10초 동안 응답을 기다린다. 타이머가 정지했던 창이 다시 보일 때 마지막 확인 후 25초 이상이 지났거나 기기 시간이 뒤로 바뀌었으면 기존 연결을 닫고 새 목록을 요청한다. 첫 `JOIN_ANNOTATIONS`와 모든 재접속에서 가시 주석의 DB snapshot을 보내 누락 이벤트를 복구하며, 작성자가 기존 주석의 공유 범위를 전환할 수 있다. 리더는 다른 작성자의 프로젝트 주석을 수정·삭제할 수 있으며 개인 주석을 직접 조회·수정·삭제하면 404를 받는다. PUT은 기존 revision과 권한을 검사하고, DELETE는 선택적 `expectedRevision`이 있으면 이를 확인하며 생략하더라도 서버가 읽은 revision을 원자적으로 비교한다. 프로젝트에서 개인으로 전환하면 작성자는 갱신된 비공개 필기를 받고 다른 접속자는 내용·좌표 없는 삭제 알림을 받는다. 공개 철회 이후 합류한 단원에게 과거 이벤트가 새 개인 주석의 존재나 내용을 전달하지 않도록 전송 시 DB와 연결별 가시 상태를 확인한다. 실시간 필기 알림은 한 서버 프로세스의 연결에 전파하며 재접속 시 DB 상태를 다시 받는다. client는 `(annotationId, revision, delete tombstone)`으로 중복·역순 이벤트를 무시한다.

### 7.4 권한·오프라인 snapshot

악보 쓰기의 403만으로 열람 권한까지 사라졌다고 판단할 수 없다. 곡 접근 요청으로 일반 단원 전환과 멤버십 해제를 구분한다. 원격 템포맵의 파일 읽기와 초안 교체 확인 사이에도 역할이 바뀔 수 있다. 두 시점에 접근 권한을 다시 조회하고 요청이 시작된 편집 화면이 여전히 유효할 때만 결과를 반영한다. 서버 저장 시의 권한과 버전 검사도 유지한다.

곡의 연습일지 목록도 멤버십 확인에 해당한다. 현재 곡 요청이 403 또는 404이면 열려 있는 악보를 닫고 사본을 무효화한다. 500 응답으로는 과거 메모를 열지 않는다. 정상 조회 후 기기 저장만 실패하면 방금 받은 본문과 마디 표식을 유지한다.

마디 위치는 악보별, 필기는 같은 곡 전체를 기준으로 개수와 저장 시각을 표시한다. 정상 조회 당시 비어 있던 자료와 저장한 적이 없는 자료를 구분한다. 이전 사본에는 저장 시각 미상을 표시한다. 필기만 네트워크 오류가 나면 필기 사본만 읽고 실시간 전체 목록이 도착하면 필기 안내를 지운다. 원본을 복구할 때도 파트와 곡의 일치 여부를 먼저 확인한다.

- `GET /repertoire/:id/access`는 현재 사용자의 `owner | leader | member` role을 반환한다. client는 upload·metadata·map 편집 UI를 선제 제한하고, 서버는 모든 쓰기 요청에서 권한을 다시 검사한다.
- IndexedDB schema v6는 마지막으로 성공한 원격 템포맵, 악보 blob, `MeasureMap`, visible annotations, repertoire practice logs를 `userId` 복합 키 store에 각각 snapshot한다. 성공한 서버 응답만 현재 사용자의 snapshot을 교체한다. 필기 사본을 교체할 때는 계정과 곡별로 새 식별자를 만들고, 다른 탭이 먼저 갱신했다면 지연된 쓰기나 재시도를 중단한다. 필기 목록과 본문의 식별자가 다르면 동기화할 때까지 그 사본 전체를 숨긴다.
- v1/v2에서 소유자를 판별할 수 없는 원격 snapshot은 v3 migration에서 폐기하고 명시적 local 데이터와 기기 보정은 보존한다.
- browser offline이나 fetch transport 실패 같은 **network failure**일 때만 현재 사용자의 snapshot을 읽기 전용 fallback으로 사용한다. HTTP 4xx/5xx, 권한·revision·payload 오류는 server-authoritative error로 표시하며 캐시로 성공처럼 대체하지 않는다. Service Worker는 인증 API 응답을 runtime cache하지 않는다. 악보 목록이나 권한을 조회하다가 화면을 떠나거나 새로 요청하면 이전 조회를 취소한다. 서버 목록을 받은 뒤 기기 저장소에서 악보 키를 찾는 중에도 취소 여부를 확인해 이전 조회가 사본을 삭제하지 않도록 한다.

---

## 8. 데이터 모델

```mermaid
erDiagram
    User ||--o{ GroupMember : ""
    Group ||--o{ GroupMember : ""
    Group ||--o{ Project : "공연/시즌"
    Project ||--o{ RepertoireItem : "곡"
    RepertoireItem ||--o{ TempoMap : "revision 관리"
    RepertoireItem ||--o{ Score : "총보/파트보"
    Score ||--o| MeasureMap : ""
    Score ||--o{ Annotation : "필기"
    RepertoireItem ||--o{ PracticeLog : "연습일지"
    PracticeLog ||--o{ Todo : ""
    RepertoireItem ||--o{ PracticeSession : "실시간 세션 기록"
    User ||--o{ DeviceCalibration : "기기별 지연 오프셋"
```

주요 컬럼 메모:

- `GroupMember.role`: owner / leader / member — leader 이상만 동기 세션에서 트랜스포트 조작.
- `TempoMap`: JSON 컬럼(sections, measureExpressions, jumps) + `revision` 정수. 수정 시 revision 증가 (동기화 일관성 근거).
- `Score.kind`: full(총보) | part, `instrument`, 파일은 backend-neutral object key 참조. 현재 local backend는 `/data/uploads` 아래에, 선택적 S3 backend는 bucket 안에 같은 key를 해석하며 DB에는 물리 root를 저장하지 않는다.
- `Annotation.scope`: private | project.
- `PracticeLog`: 마크다운 본문 + 마디/악보 위치 앵커 참조 가능. `Todo`: 내용, 담당자, 기한, 완료 여부.
- `DeviceCalibration`은 사용자별 설치 식별자(`deviceFingerprint`)·출력 이름에 보정값을 연결한다. 설치 식별자는 임의 UUID로 발급한다.

---

## 9. 박자 시각화 설계 (기능 6, 공학심리학 근거)

| 설계 결정 | 근거 |
|---|---|
| 연속 진자(펜듈럼) 대신 **이산 플래시 + 채움(fill) 예측 큐** | 움직이는 진자의 위상 판독은 시각 추적 부하가 큼. 반면 "다음 박까지 차오르는" 채움 애니메이션은 지휘자의 예비 동작처럼 **박 도래 시점을 예측**하게 해줌 (앙상블 진입에 필수) |
| 다운비트와 현재 박은 **색 + 크기 + 윤곽 + 위치**로 중복 부호화 | 전주의적(preattentive) 속성을 겹쳐 원거리와 색각 차이에서도 색 하나에 의존하지 않음 |
| 강세는 `무음·보통·강박`, 예비박은 압축 화면에서도 `예비 켬·끔`을 색과 함께 명시 | 내부 enum이나 색 의미를 기억하게 하지 않고 현재 상태·다음 행동의 mental model을 UI 안에서 완성 |
| 일시적 탭 템포 feedback은 시각 라벨과 polite status에 동시에 제공 | 안정적인 버튼 이름을 유지하면서 첫 입력 인식과 누적 횟수를 화면 읽기 도구에도 전달 |
| dialog trigger가 반응형 전환으로 사라지면 새로 보이는 동등 조작으로 focus 복구 | viewport 변경 중 모달을 닫아도 focus가 `body`로 유실되는 mode/context 오류를 방지 |
| 일반 박자에서는 마디 내 박 위치를 번호가 있는 고정 슬롯(4/4면 4칸), 고박자에서는 현재 박을 포함한 번호 window와 생략 표시로 표현 | 공간적 위치와 숫자 라벨은 순간 판독이 빠른 채널. "지금 몇 박인지"를 세거나 색을 추론하지 않고 보되, 좁은 폭에서 원을 판독 불가능하게 축소하거나 잘리는 문제를 피함 |
| 일반 모바일은 기존 박 원 위에 넓은 숫자 panel 추가, 조작은 한 줄 중앙 −5·재생/정지·+5와 오른쪽 작은 탭 | 큰 박 숫자 영역은 테두리·둥근 모서리와 박자표 없이 번호만 중앙에 표시한다. 실제 glyph로 계산한 기존 fit 글자 크기의 80%를 적용하며 panel 크기와 배치는 유지한다. 모바일 stage는 큰 박 번호 → 원형 박 → 현재 속도 숫자와 박자표 순으로 표시한다. 속도 옆 `BPM` 글자는 숨기며 박자표는 속도 숫자 옆에 둔다. 양쪽이 같은 폭인 grid로 속도 숫자의 중심을 고정하고 오른쪽 박자표와 baseline을 맞춘다. 본박 숫자는 `1..beatCount`의 최대 실측 폭을 기준으로 글꼴 크기를 고정하고 x 중심을 유지해 박마다 크기·위치가 흔들리지 않게 한다. 모바일 BPM 직접 입력은 원형 박 아래 속도 숫자를 눌러 연다. 599px 이하 page는 본문 가용 높이에서 header·원형 박·속도·박자표·조작·상태를 제외한 남는 높이를 숫자 panel에 쓰며 짧은 화면·200% 확대는 최소 높이와 스크롤로 조작을 보존한다. 예비박은 팝업 카드의 countdown, 페르마타는 고정된 해당 박 번호, 무음은 `쉼`, 예약 대기에는 숫자 영역을 비워 두며 같은 오디오 frame rAF로 실제 박 번호만 갱신한다. 큰 박 숫자는 테마 text 단색을 불투명도 1로 유지하고 진행도·세분박에 따른 밝기 변화를 주지 않는다. 모바일 일반·집중 화면의 숫자 영역은 z-index 1로 진행 배경(-1)과 다른 표시 콘텐츠 위에 두며 설정 dialog와 내비게이션은 기존 계층을 유지한다. 모바일 시각·키보드 DOM 순서는 −5 → 재생/정지 → +5 → 탭으로 일치시키며 예비박은 세부 설정 dialog/인라인 panel에서 저장한다. Medium의 2열 틀과 세로 여유가 있는 화면의 빠른 시작 마디는 유지한다. 모바일 일반 메트로놈의 진행 배경은 오디오 `frame.progress`에 따라 하단 메뉴 위까지의 앱 영역을 가장 낮은 배경 레이어에서 진한 주황 `#f47a24`, opacity 0.3으로 왼쪽에서 오른쪽으로 채운다. 600–839px 가로 화면에서는 왼쪽 rail을 제외하며 메뉴는 원래 표면을 유지한다. 큰 숫자 영역에는 별도 배경 채움을 두지 않고 숫자의 일정한 밝기와 fit 계산을 유지한다. 정지·예약 대기·예비박·무음·늘임·reduced motion에서는 채움을 비우며 route 이탈·desktop·fullscreen 전환 때 장식 레이어를 제거한다. 모바일의 기존 radial 배경 반응은 끄고 원형 canvas에도 bar를 중복하지 않는다. 기본 bar·desktop/fullscreen·다른 BeatVisualizer 사용처는 기존 bar와 reduced-motion 고정 track을 유지한다. |
| 모바일 큰 박 번호로 집중 화면 전환 | 모바일 상단의 보면대 버튼은 제거하고 큰 박 번호를 누르면 인앱 집중 화면을 토글한다. 집중 화면에는 큰 번호·원형 박·속도/박자표·재생/정지만 남기고 상단·하단 메뉴, ±5·탭·설정을 숨긴다. 다시 큰 번호를 누르거나 입력 dialog가 닫힌 상태에서 Escape로 복귀하며 오디오 재생은 유지한다. 데스크톱의 기존 fullscreen 동작은 유지한다. 모바일 일반 화면의 세부 설정은 테두리 없는 아이콘만 표시하며 44px, coarse pointer에서는 48px의 터치 영역과 `세부 설정` 접근성 이름을 유지한다. |
| 모바일 탭은 기존 버튼 줄과 같은 공간에 입력판 표시 | 작은 진입 버튼은 BPM을 직접 바꾸지 않고 입력판의 실제 탭 간격만 측정한다. 기존 버튼 줄의 공간을 보존하므로 열고 닫아도 위쪽 박 숫자·원형 박·속도·박자표가 움직이거나 축소되지 않는다. 첫 탭은 기준 시각이며 열기/닫기는 미집계, 매 진입 새 측정을 사용한다. 전체 화면 modal 없이 48px target의 오른쪽 세로 중앙의 ×·Escape로 복귀하고 탭 버튼 focus를 복원한다. 데스크톱 직접 탭과 fullscreen 조작은 유지한다. |
| 모바일 메뉴 위 배경의 진행 채움과 기존 보면대 배경 신호 | 주변시의 움직임 인지를 보조 신호로 사용한다. 모바일 일반 화면은 메뉴를 제외한 가장 낮은 배경 레이어의 `#f47a24`·opacity 0.3 좌→우 진행 채움, desktop/fullscreen은 기존 다운비트·예비박 배경 반응을 유지하며 화면 전체를 번쩍이는 신호로 바꾸지 않는다. |
| 앱 예비박은 `예비박` 라벨·구별되는 색·큰 카운트다운·진입 마디를 가진 팝업 카드 | 본박과 구분하면서 정지·메뉴 조작과 focus를 보존한다. 모바일은 큰 숫자 영역에 한 번만 표시하고 짧은 악보 바는 가로형을 사용한다. |
| BPM 단계는 20/400으로 clamp하고 끝 방향을 잠금 | 범위 근처에서 버튼이 무반응인 것처럼 보이는 gulf of execution을 없애고 조작 결과를 예측 가능하게 함 |
| 폭·높이별로 숨긴 `시작 마디`는 설정 sheet에 동일하게 제공 | 공간 절약이 과업 기능 손실로 이어지지 않게 하고 잘못된 마디에서 연주를 시작하는 slip을 예방 |
| fullscreen은 화면 뒤 AppShell chrome까지 focus에서 격리 | 보이지 않는 내비게이션으로 Tab focus가 이동하는 mode error를 막고 나가기·재생이라는 안전 조작만 남김 |
| 고대비·대형 요소, 원거리 가독 기준 | 합주실에서 수 m 거리 시인성. 일반 4/4 박 원은 micro·짧은 landscape에서도 약 40px급, Wide에서는 128px 이상 지름을 목표로 한다. 기본 반지름은 최대 72px이고 현재 다운비트는 최대 82px까지 커지며, 고박자는 현재 박이 든 번호 window로 전환한다. 진행막대가 없는 원형 박 묶음은 canvas의 가로·세로 중앙에 정렬한다. |
| 렌더링은 오디오 클럭 기준 rAF | 시각-청각 어긋남(>20ms)은 즉시 위화감 유발. §5.2 |
| 모바일: 햅틱 채널 추가 (Capacitor Haptics) | 다중 감각 중복 부호화, 소음 환경 대응 |
| 모바일 현재 마디·대기·예비박 문맥은 header 왼쪽, desktop/fullscreen은 기존 stage에 표시 | 모바일 개인 연습/Section 문맥을 숨겨 현재 재생 위치를 먼저 읽게 하되 접근 가능한 화면 제목은 유지한다. 모바일 stage는 큰 박 번호 → 원형 박 → 현재 속도 숫자와 박자표 순으로 표시한다. 속도 옆 `BPM` 글자는 숨기며 박자표는 속도 숫자 옆에 둔다. 양쪽이 같은 폭인 grid로 속도 숫자의 중심을 고정하고 오른쪽 박자표와 baseline을 맞춘다. 큰 박 번호 영역에는 박자표를 함께 그리지 않는다. BPM 직접 입력은 원형 박 아래 속도 숫자에서 기존 20–400 dialog·입력 오류·해당 숫자로의 focus 복원을 유지한다. 모바일에서는 속도 숫자를 눌러 기존 20–400 입력 dialog를 열고, 박자표를 눌러 2/4·3/4·4/4·5/4·6/8·9/8·12/8의 같은 7개 선택지를 가진 dialog를 연다. 박자표 변경 시 기존 앞 박 강세를 보존하고 초과분은 제거하며 추가 박은 보통 강세로 채운다. 설정에는 중복 템포 버튼을 두지 않는다. desktop/fullscreen은 기존 표시를 유지한다. |

---

## 10. 튜너 (기능 1)

마이크 시료는 기기 안의 AudioWorklet에서만 분석한다. 설치한 앱에서 오프라인으로 측정을 시작할 때 로컬 Blob 모듈 로딩이 실패하면, 현재 입력 세대와 오디오 컨텍스트가 유효한 경우 같은 내장 수집기를 data URL로 한 번 불러온다. 권한 또는 보안 거부는 그대로 전달한다. 정지 이후에는 마이크 연결을 되살리지 않는다.

- 튜너 기준음은 선택한 A4에 대해 `A4 × 2^((목표 MIDI − 69)/12)` Hz 삼각파를 연주한다. 자동 모드는 MIDI 69다. Web Audio 시계에서 25ms로 시작해 최대 선형 게인 0.06, 4초 음의 마지막 45ms에서 0으로 내린다. 수동 정지도 45ms로 줄인다. 일반 종료에서 짧은 출력 여음 150ms 뒤 마이크 트랙과 검출을 복원한다. 게인은 디지털 신호 크기이며 실제 음압과 잔향 길이는 기기·공간에 따라 다르다. 숨김과 이탈은 즉시 출력을 해제하고, 다시 보이면 이전에 사용 중이던 마이크만 연다.

- 마이크의 단음을 AudioWorklet에서 모아 YIN으로 분석한다. 앱은 4096샘플 창과 최근 5개 주파수의 중앙값을 사용한다. 48kHz를 넘는 입력은 두 번의 이동평균 필터를 거쳐 48kHz 이하로 낮춘다. 44.1·48kHz뿐 아니라 높은 입력률을 쓰는 기기에서도 5현 베이스 B0와 4현 E1의 주기를 포함하도록 한다. 검출기는 양쪽 이웃이 있는 주기 후보만 선택하고 허용 주파수 밖의 결과를 버린다. [YIN 원 논문](https://doi.org/10.1121/1.1458024)
- 선명한 첫 음은 즉시 표시한다. 약한 주기성으로 산출한 첫 음은 반음 이내 추정이 두 창 이어져야 표시한다. 기존 음에서 반음보다 크게 바뀌면 세 창, 약한 추정이 섞이면 네 창의 일치를 기다린 뒤 중앙값 기록을 교체한다. 확인 중에는 바늘을 숨긴다. 옥타브 후보의 마지막 창도 주기성이 약하고 확인 중 RMS 진폭이 절반 이하로 감소하면 현재 레벨부터 재확인한다. 여음에서 높은 배음 하나가 남아도 바늘이 그 음으로 튀는 것을 줄이고, 작아진 실제 음이 유지되면 다시 받아들인다. 44.1kHz·2048샘플 간격에서 정상적인 큰 음 이동은 첫 후보 뒤 약 93ms, 약한 후보가 섞이면 약 139ms가 걸린다. 필하모니아의 실제 녹음 14개에서는 발음·여음 오표시가 줄었으며 대기 창도 늘었다. [표본·파일·재현 방법](../scripts/audio_quality/README.md#단음-악기-녹음으로-튜너-검증)
- 자동 모드는 가장 가까운 실음, 고정 모드는 선택한 개방현이나 A4를 기준으로 비교한다. 바늘은 ±50센트까지 움직이고 수치는 실제 편차를 유지한다. ±3센트 이내에 일치 상태를 표시하며 측정값이 있을 때만 바늘을 그린다.
- 초심자 47명이 참여한 음정 맞추기 실험에서는 목표와 연주 음정을 함께 보여 주고 결과를 알려 준 집단이 도움 없이 진행한 후속 과제에서도 개선을 보였다. 반면 초급 바이올린 연주자 12명의 수업 연구에서는 실시간 피드백이 일부 연주자의 주의를 분산시켰다. 이에 조율 화면은 한 번에 목표·편차·조정 방향을 보여 주고, 주파수와 신호 주기성은 상세에서 확인한다. 이 배치와 ±3센트 기준은 앱의 설계 선택이며 실제 연주자의 사용성 평가는 별도로 남는다. [Blanco 외, 2021](https://doi.org/10.3389/fpsyg.2021.684693) · [Pardue·McPherson, 2019](https://doi.org/10.3389/fpsyg.2019.00627)
- 기준음 A4 조절 가능: 440 기본, 415/430/442/443 프리셋 (고악기·오케스트라 대응).
- 수집기는 한 번에 한 프레임만 전달하고 처리 완료 신호가 오면 최신 창을 보낸다. 오디오 시각에서 측정한 경과 시간이 150ms와 두 분석 간격 중 큰 값을 넘는 시료는 버린다. 트랙 종료, 처리 오류, 1.5초간 입력 부재 시 이전 측정값을 지우고 다시 연결하도록 안내한다. 권한 확인 중에는 마이크 요청을 취소하거나 기준음을 들을 수 있다.
- 마이크 시작은 single-flight이며, 권한·worklet 준비 중 stop/route 이탈 시 lifecycle generation이 늦게 도착한 stream과 graph를 즉시 정리한다.
- 완전 독립 모듈 — 다른 기능과 의존성 없음.

---

## 11. API 개요

### REST (FastAPI, JWT 인증)

```
POST /api/auth/register            # 이름+이메일만 저장, password/session 없음, generic 메일 응답
POST /api/auth/verify-email        # email token + 새 password/확인 → 검증 완료와 session 발급
POST /api/auth/resend-verification # 이전 verification token 무효화 + generic 재발급
POST /api/auth/request-password-reset, /api/auth/reset-password
POST /api/auth/login, /api/auth/google, /api/auth/refresh, /api/auth/logout
POST /api/users/me/delete-challenge # Google-only 계정의 만료 이메일 proof 요청
DELETE /api/users/me               # fresh proof, tombstone+outbox commit; 204 뒤 객체 정리는 eventual
CRUD /groups, /groups/:id/members
CRUD /projects, /projects/:id/repertoire
CRUD /repertoire/:id/tempomap     # PUT 시 revision++
POST /repertoire/:id/scores/presign # pending Score + staging-only presigned target
POST /scores/:id/complete         # staging→final 멱등 promote + ready/outbox atomic commit
DELETE /scores/:id                # 논리 삭제+객체 outbox commit; 204 뒤 eventual cleanup
GET  /repertoire/:id/access       # 현재 owner | leader | member role
PUT  /scores/:id/settings         # Score metadata + MeasureMap atomic revision write
CRUD /scores/:id/measure-map, /scores/:id/annotations
GET  /repertoire/:id/annotations  # 곡 전체 visible annotation
CRUD /repertoire/:id/logs, /repertoire/:id/todos, /todos/:id
POST /rooms                       # 연습 세션 개설 → roomId
```

### WebSocket

§6.3의 메시지 표 참조.

**타입 단일 원천 전략**: 서버의 Pydantic 모델(REST DTO + WS 메시지)이 원천이다. FastAPI가 내보내는 OpenAPI/JSON Schema에서 `openapi-typescript`로 TS 타입을 생성해 `packages/protocol`에 커밋 → 클라(TS)와 서버(Python)가 항상 같은 스키마로 검증한다. 스키마 변경 시 CI에서 생성물 불일치를 검출.

---

## 12. 비기능 요구사항 · 리스크

| 항목 | 기준 / 대응 |
|---|---|
| 박 타이밍 정밀도 (로컬) | 오디오 클럭 예약 기준 지터 < 1ms (룩어헤드 스케줄링으로 보장) |
| 동기 오차 (기기 간) | 목표 ±10ms. 지배 요인은 출력 지연 → 캘리브레이션 필수 UX로 |
| 백그라운드 동작 | 모바일 앱: 오디오 세션 유지 + 화면 꺼짐 방지 옵션. 웹: Worker 타이머 + Wake Lock API |
| 블루투스 출력 | 100–300ms 지연. 감지 시 경고 + 캘리브레이션 유도. 앙상블 모드에선 유선/내장 스피커 권장 안내 |
| OMR 정확도 | 자동 인식은 초안 생성 보조로 포지셔닝. 수동 매핑 도구가 항상 기본 경로 |
| 오프라인 | IndexedDB v6에 원격 템포맵·악보·map·주석·연습일지를 `userId`별로 snapshot. Editor를 포함해 network failure에만 현재 사용자의 읽기 전용 fallback을 허용하고 server-authoritative error는 숨기지 않음. 동기 세션은 온라인 필수 |
| PWA 보안 이행 | App mount 전 `fmr-api` fail-closed purge + versioned worker 제어권 + 전환 후 재-purge. Service Worker와 nginx의 API cache 금지. 실제 legacy worker/cache upgrade E2E로 검증 |
| 공급망·런타임 | Python·Node·nginx·uv·PostgreSQL image를 tag+digest로 고정. 생성한 ARM64 server/web image의 default CMD, migration, non-root/read-only 경계, nginx SPA/header/API proxy를 push 전 실제 container smoke |
| 확장 | Redis shared room state + participant TTL + distributed lock + pub/sub fan-out. Redis 없는 development/test만 단일 인스턴스 메모리 fallback |

### 패드·데스크톱 표시 경계

메트로놈의 폰 레이아웃은 폭 599px 이하 또는 600–839px·높이 599px 이하이다. 그 밖의 패드/데스크톱은 재생 카드와 상시 설정을 가진 작업 공간으로 표시한다. 이 분기는 `MetronomePage`의 표시만 바꾸며 같은 `useMetronome` 오디오 수명·frame source·표현 타임라인을 유지한다. 일반 작업 공간의 배경은 고정하고 fullscreen의 보조 반응만 유지한다. 상세 크기와 조작은 [반응형 계약](RESPONSIVE_UX.md)을 따른다.

개인 악보를 가져오면 파일과 인식한 템포맵을 IndexedDB의 한 트랜잭션으로 저장한다. 기본 저장 형식은 Blob이다. WebKit에서 Blob/File 저장 준비가 실패한 경우에만 파일의 바이트와 MIME 형식으로 다시 저장하고, 해당 페이지에서는 다음 파일에도 같은 방식을 쓴다. 이전 Blob 행과 바이트 행을 모두 읽으며, 반주가 첨부된 연습 버전과 계정별 악보 캐시에도 같은 규칙을 적용한다. 저장 공간·권한·중복 키 오류는 호출자에게 전달한다.

### 독립 악보의 연습 속도

반복 구간의 적용 전 예상 시간은 전체 반복을 전개한 결과의 `totalDurationSec`를 연습 속도 비율로 나눈다. 시작할 때 별도로 예약하는 첫 예비박은 제외하고, 페르마타·쉼과 다음 회차로 이어지는 재진입 예비박은 포함한다. 마지막 회차에 다음 마디가 없으면 재진입 예비박도 없다. 마디 순서는 첫 회만 요약하므로 이 시간을 단순히 첫 회의 길이에 횟수를 곱해 계산하지 않는다.

독립 악보에서 임시로 선택한 구간은 악보와 템포맵의 식별자·판이 같은 동안 유지한다. 새 맵을 확인하면 이전 구간과 횟수를 버리고 속도 비율만 남긴다. 다시 원래 맵에 연결해도 직전 구간을 복구하지 않는다. 보고 있던 마디가 새 맵보다 뒤라면 그 위치를 표시하고 첫 마디 이동을 제공한다. 사용자가 저장한 연습 버전의 구간은 그대로 남는다.

악보의 25~100% 정수 속도는 시작할 때 적용한다. 코어가 원본 템포맵의 BPM·박자·반복·이동·표현을 검증하고 전개한 뒤 각 이벤트 시각과 반주 음의 길이를 배율로 나눈다. 박 BPM에는 같은 배율을 곱한다. 페르마타, 초 단위의 쉼, 재진입 예비박과 시작 예비박을 포함하며 음높이를 보존한다. 커서는 전개된 연습 타임라인의 오디오 시계를 읽는다. 100%는 원본 타임라인을 그대로 사용한다. 악보의 정지 상태에서 속도를 변경하며 그룹·개인 연습 버전에는 배율의 정수 백분율만 추가 저장한다.

유음정 반주는 이조된 실음 MIDI를 얻은 뒤 `f = A4 × 2^((midi − 69)/12)` Hz로 연주한다. 원본 악보의 초기 A4는 이 기기의 튜너에서 가져오고 멈춘 동안 따로 선택할 수 있다. 새 연습 버전은 그 수치를 고정한다. 기존 버전은 이전의 440 Hz로 연주한다. 드럼 키·클릭 예약·마디의 시각은 같은 값을 유지한다. 기준음을 일치시키는 이유는 442 Hz로 맞춘 악기에 440 Hz 반주를 들려주면 A4가 약 7.85센트 낮아지기 때문이다. 캐나다 교향악단 연주자들의 조사에는 440 Hz와 442 Hz를 사용하는 악단이 각각 기록돼 있다. [Alexander Lerch, ISMIR 2006](https://archives.ismir.net/ismir2006/paper/000115.pdf) · [캐나다 교향악단 연주자 단체의 악단별 응답](https://www.ocsm-omosc.org/index.php/en/news/138-ask-an-ocsm-delegate-whats-your-tuning-pitch)

그룹 버전 생성은 한 계정에서 같은 악보에 보낸 같은 요청 ID와 설정을 한 번만 저장한다. 전송이 끊겨 같은 내용으로 다시 시도하면 그 버전을 반환하며 중간에 다른 리더가 수정한 태그는 유지한다. 다른 내용이 그 요청 ID로 이미 저장됐다면 사용자에게 알리고 별도 사본 저장을 선택하게 한다.

공유 연습 버전의 태그는 재생 설정과 별도로 수정한다. 악기와 총보·파트보는 버전 생성 시 원본에서 복사해 보존한다. 이전 버전의 미기록 값은 그룹 검색 화면에서만 현재 원본으로 보완하고 출처를 표시한다. 리더·소유자가 태그를 저장하면 서버가 태그의 현재 revision을 비교해 동시에 제출한 수정 중 하나만 반영한다. 구성원은 그룹의 준비된 악보에서 태그로 버전을 찾고 같은 템포 revision·마디·파트를 다시 연다. 태그 수정은 버전의 생성 시각과 검색 목록의 최근순 위치에도 영향을 주지 않는다.

### 기기의 개인 연습 버전

생성할 때 악보 종류·악기, 마디 지도와 번호 보정, 템포맵, 시작 마디·구간·속도·예비박, 선택한 반주와 기준음을 함께 보존한다. 버전에서 다시 저장할 때는 그 버전의 종류와 악기를 사용한다. 구형 사본에 빠진 정보만 사용자 확인을 받아 현재 악보에서 채운다. 필기는 같은 악보와 모든 연습 버전이 공유한다.

목록은 요약만 읽는다. 분류 편집은 이름·그룹·태그만 요약에 기록하므로 PDF와 반주 첨부 파일을 다시 쓸 필요가 없다. 같은 필드를 동시에 편집하면 최신값과 내 입력 중 하나를 선택한다. 열 때는 상세와 요약을 한 transaction에서 읽어 최신 분류를 표시하고, 삭제할 때는 두 기록을 함께 제거한다.

### 프로젝트 악보별 연습 버전

리더가 연주한 템포맵 revision을 요청에 넣으면 서버가 악보의 레퍼토리와 실제 마디 범위를 확인한다. 악보를 잠가 현재 마디 맵 ID와 revision이 화면에서 본 값과 모두 일치할 때만 영역·번호 보정을 복사한다. 승인 전 PDF 인식 초안은 저장할 수 없다. 버전들이 참조하는 동일한 승인 음표는 한 벌만 보관한다. 승인본 교체 후에도 이전 버전은 원래 음표를 재생한다. 공개 해제 시 해당 악보의 과거 음표 사본까지 삭제해 이후 읽는 버전에 음표를 제공하지 않는다. 미리 내려받아 열어 둔 브라우저의 재생은 다음 조회에서 반영된다.

독립 악보의 선택 파트에는 본박 클릭을 끄는 듣기 설정이 있다. 예약기는 본박·분할박을 화면용 큐에 유지하고 해당 클릭의 오디오 출력만 생략한다. 시작과 쉼 뒤의 재진입 예비박은 기존 설정을 따른다. 예전 버전은 클릭 켬으로 열고, 반주가 해제된 버전이나 파트를 하나도 선택하지 않은 악보는 클릭을 재생한다. 앙상블 방은 공통 템포맵의 클릭을 따른다.

표시한 PDF 사본에는 앱 필기 중 공유 범위와 선택한 작성자 본인의 비공개 범위만 포함한다. 프로젝트의 페이지 고정 필기는 현재 score ID, 마디 고정 필기는 같은 레퍼토리와 현재 마디 맵으로 범위를 정한다. 클라이언트는 파일 저장 전에 기존 서버의 읽기 권한을 확인하며 필기 사본을 서버에 재업로드하지 않는다.

## 공유 자료와 연습일지의 보존

다른 사람이 소유한 그룹에서는 탈퇴자의 개인 필기와 연습일지를 삭제합니다. 공유 주석과 할 일은 작성자를 익명으로 표시해 보존합니다. 탈퇴자의 일지에 달린 할 일은 곡의 독립 목록으로 옮기며, 탈퇴자에게 배정된 업무의 담당자를 비웁니다. 본인이 소유한 그룹은 하위 자료와 함께 삭제됩니다.

개인 일지를 바꿀 때는 IndexedDB 쓰기 트랜잭션 안에서 최신 목록을 읽어 변경한다. 읽을 수 없는 원본은 그대로 둔다. 악보의 마디 응답에는 할 일이 없으므로 기기의 계정별 사본을 갱신할 때 기존 할 일을 유지한다. 연습일지 화면이 받은 명시적인 빈 목록만 이전 목록을 비운다. 서버는 SQLite의 시간대가 없는 연습일지와 할 일 시각을 UTC로 복원한다.

기기 일지는 계정과 독립적이다. `/practice/local`은 로그인 중에도 읽기·쓰기 모두 기기 저장소를 사용한다. 팀 일지에서 사용자가 직접 가져오기를 열어야 기기 메모를 읽는다. 선택한 한 건을 복사하기 전에 현재 계정과 그룹 권한, 프로젝트·곡, 원문과 마디를 대조한다. 팀 일지 생성 요청에는 본문과 마디만 보내며 전송 결과를 확인하지 못하면 자동 재전송하지 않는다.

## 연주 순서와 탈퇴 처리의 일관성

방의 각 재생 명령은 현재 version을 전제로 한다. 서버는 시작 시각과 예비박 여부, 기준 마디, 반복 차수 및 예상 종료 시각을 함께 보관한다. 다른 리더의 명령으로 version이 바뀌면 실패한 요청을 자동 재전송하지 않는다. 소켓이 끊기면 명단은 비우고 이미 예약한 소리를 유지한다. 복귀 후 같은 연주라면 중복 예약하지 않고 다른 연주라면 이전 예약을 취소한다. 준비 응답을 기다리는 동안에도 정지할 수 있다.

계정 삭제 전 그룹 목록과 자료 수를 조회한다. 소유 그룹은 구성원·프로젝트·악보를, 그 밖의 참여 그룹은 본인이 작성한 개인 필기·공유 주석·일지와 해당 일지에서 분리되는 할 일을 그룹별로 집계한다. 다른 단원의 개인 필기와 업무 내용은 포함하지 않는다. 서버는 검토 번호와 대상 목록의 요약값을 보관하고 실제 삭제 시 다시 비교한다. 응답이 유실된 경우 클라이언트는 해당 번호의 처리 결과만 조회한다. PostgreSQL은 같은 계정 행을 잠근다. SQLite에서는 검토·결과 조회·삭제 각각에서 쓰기 순서를 확보하고 계정을 다시 읽는다. 비밀번호 또는 외부 본인 확인을 기다리는 동안에는 SQLite의 다른 쓰기를 막지 않는다. 그 사이 취소되거나 교체된 확인 번호에는 409, 계정이 비활성화되거나 인증 정보가 바뀐 요청에는 401을 반환한다. 어느 경우에도 그룹·자료 삭제나 파일 정리 예약을 실행하지 않는다. 중앙 인증 환경은 이 로컬 탈퇴 절차를 제공하지 않는다.

## 초대 복귀와 삭제 대기열의 경계

외부 저장소에서 삭제가 적용된 뒤 응답을 기다리는 동안 지연된 전송이 완료될 수 있다. 따라서 삭제 요청을 시작한 시각이 임시 키 보호 기한보다 앞서면 기한에 다시 삭제하도록 예약한다. 이미 기한이 지났으면 바로 재시도할 수 있다.

가입 화면은 확인 링크의 비밀을 주소에서 제거한다. `POST /api/auth/email-link`는 가입 또는 재설정 용도와 현재 유효성을 확인한다. 초대 복귀는 확인 요청별 식별자와 같은 브라우저에서 한 시간 이내에 기록한 합주 경로만 허용한다. 같은 주소로 가입을 다시 신청하면 대기 시간이 지나 새 링크를 발급할 때 메일과 확인 화면에 바꾼 이름을 사용한다. 대기 중인 요청과 기존 회원의 이름은 유지한다. 서버는 가입 완료 시 이름과 비밀번호를 확정한다. 완료 요청을 보낸 탭에서 화면을 떠나거나 다른 링크를 열면 늦게 도착한 응답으로 앱 계정을 바꾸지 않는다. 서버에 이미 적용한 변경은 유지한다. 새 계정을 만들거나 비밀번호를 바꿀 때는 확인 요청과 별도로 최종 검사를 한다.

악보 업로드 완료 허용 구간은 유예 종료 시각을 포함하지 않는다. 만료 시각이 없는 이전 전송의 기준은 생성 시각에 이전 형식의 유효 시간을 더한 값이다. 로컬 전송은 파일 게시 직전 잠금과 전송 기한을 확인한다. 외부 직접 전송은 보호 기간 동안 반복 정리한다. 같은 트랜잭션에서 객체 키를 정렬하여 최대 400개씩 대조하고 중복 제거한 작업을 저장한다. 한 작업자가 한 번에 삭제하는 파일은 한 개다.

## 요청 취소와 합주 수신 확인

`requestTransport.ts`는 실제 fetch 호출에서 발생한 연결 실패를 표시한다. 취소, 응답 제한 시간 초과, HTTP 거절과 본문 해석 실패를 구별한다. 화면 전환이나 재시도 때 이전 요청의 응답으로 화면을 덮어쓰지 않는다. 읽기 요청은 기본 15초, 파일 본문은 60초까지 기다린다.

`JOINED.stopReceipts`가 참인 연결은 정지 상태를 적용한 뒤 해당 버전을 지연 측정 보고에 포함한다. 첫 수신 후와 이후 지연 보고에 같은 버전을 보낼 수 있다. 방의 현재 정지 버전과 일치할 때만 접속자 명단에 반영한다. 접속자별 수신 확인은 명령 판정이나 다음 연주 시작을 막지 않는다. 현재 연주의 버전이 바뀌면 대기 중 악보 탐색 상태를 정리한다.

## 연습일지와 할 일의 일관성

개인 일지는 `practiceLogs`의 `personal:<곡 ID>` 행에서 한 번의 읽기·쓰기 트랜잭션으로 목록을 갱신한다. 같은 기기에서 여러 탭을 열어도 방금 쓴 행을 다시 읽고 해당 항목만 합친다. 이전 형식의 자료를 해석할 수 없으면 덮어쓰지 않는다. 다른 탭에는 갱신 사실만 알리고 본문은 저장소에서 다시 읽는다.

개인 일지 변경마다 대기열에 들어가기 전부터 IndexedDB 트랜잭션이 끝날 때까지 `beforeunload`를 독립적으로 등록한다. 빠르게 저장·삭제해도 `updatedAt`이 한 번 쓸 때마다 증가한다. 비로그인 개인 메모를 새로 저장하는 중 문서가 폐기되면 `pagehide`에서만 본문·마디와 읽었던 `updatedAt`을 `sessionStorage`에 임시로 남긴다. 다음에 개인 일지를 읽을 때 임시 값을 한 번 꺼내고, 로그인하지 않았고 저장 시각이 같고 입력란이 비어 있을 때만 초안으로 표시한다. 이미 저장됐거나 삭제된 항목을 자동으로 다시 쓰지 않는다. 임시 저장소 오류는 원본 트랜잭션에 영향을 주지 않는다.

공유 기록은 일지와 할 일의 수정 시각을 별도로 관리한다. 부분 수정 시 `expectedUpdatedAt`을 보낸 경우 UTC로 잠근 행의 현재 값과 비교해 다르면 409를 반환한다. 할 일 담당자에게 허용한 수정과 삭제 권한을 분리한다. 삭제 확인창은 열었을 때의 행을 유지한다. 웹에서 일지를 삭제할 때는 원래 시각과 연결된 할 일별 수정 시각을 담은 `expectedTodos`를 전송한다. 서버에서 부모와 하위 행을 잠근 뒤 할 일의 추가·삭제·수정도 대조한다. 할 일 한 건 삭제는 자신의 수정 시각만 보낸다. 본문이 없는 구형 삭제 요청은 기존 방식으로 처리한다. 이전 담당자 이름만 남은 항목은 명시적 변경 전까지 유지한다. 담당자를 바꾸거나 비우면 예전 이름을 지운다. 담당자의 현재 이름은 곡의 그룹에 남아 있는 활성 단원만 조회한다. 오프라인 일지에는 저장 시점의 이름임을 표시한다. 마디 앵커 또는 페이지의 0과 1을 포함한 정규화 좌표를 순서대로 보존한다.

## 로그인 만료와 명시적인 로그아웃

설정은 로그인 계정 단위로 새로 연다. 중앙 인증 갱신이 거절된 순간 편집 중인 탭 템포 방식·예비박·음량·진동·시각 오프셋만 같은 탭의 메모리에 둔다. 중앙 확인을 다시 시도할 동안에는 이를 보여 주지 않는다. 같은 사용자와 같은 라우터 방문 항목에 복귀한 첫 화면에서만 이 값을 읽고, 사용자가 저장할 때까지 기기 설정은 바꾸지 않는다. 비밀번호, 표시 이름, 탈퇴 및 로그아웃 확인은 복구 대상에서 제외한다. 다른 탭의 명시적 로그아웃이 도착하면 아직 처리 중인 중앙 확인의 결과를 무시하고 계정 초안을 지운다. 서버 계정 확인을 다시 요청하려면 사용자가 직접 재시도해야 한다.

자동 갱신을 서버가 거절하면 내려받은 사용자 사본은 숨기고 미제출 팀 일지 초안은 같은 탭의 메모리에 사용자·곡별로 둔다. 같은 사용자로 확인되면 복구할 수 있다. 다른 계정 로그인, 명시적인 로그아웃, 계정 삭제는 초안을 폐기한다. 저장소에 갱신된 세션을 쓰지 못하면 한 번 다시 시도한다. 연속 실패 시 사용자에게 알리고, 화면 복귀 때 낡은 저장 정보를 더 최근의 메모리 세션 위에 덮지 않는다. 사용자 전환 중 도착한 이전 쓰기 결과가 현재 세션을 바꾸면 안 된다.

### 로그인 시도와 화면의 수명

로그인 화면은 현재 방문 기록에 속한 인증 시도 하나만 소유한다. 이메일과 브라우저 Google 요청은 같은 잠금과 취소 신호를 쓴다. 세션 저장 전후에 요청 세대와 취소 상태를 검사한다. 저장을 기다리는 동안 취소되면 방금 기록한 값과 현재 저장소를 대조하고, 그대로일 때만 직전 내용을 복구한다. 완료된 가입의 비밀번호 검증은 별도 절차를 유지한다.

### 연결 복구 알림이 없는 로컬 계정 확인

`ApiClient.inSession`은 같은 로그인에서 실제 통신 오류로 실패한 요청만 해당 인스턴스의 구독자에게 전달한다. `AuthProvider`는 보이는 온라인 화면에서 `GET /users/me` 한 건으로 합쳐 재확인한다. 첫 대기는 2초이고 연결 오류·읽기 시간 초과·서버 5xx에만 두 배씩 최대 60초까지 늘린다. 숨겨진 화면에서 대기한 확인은 다시 보이면 수행한다. 복구 안내가 오면 대기 중인 타이머를 취소하고 즉시 확인한다. 자동 확인은 이전 요청의 본문을 보유하지 않는다. 인증 갱신 401에 한해 저장된 로컬 계정과 그 사본을 정리한다. 중앙 인증 초기화는 따로 수행한다.

### 정규화된 좌표와 표시 배율

마디 사각형과 펜은 두 축을 독립적으로 변환한다. 문자, 스탬프, 메모 표시는 세로 배율을 페이지 너비/높이로 보정하고 기준 y 좌표의 이동량을 상쇄한다. 크기가 달라져도 저장 데이터는 변경하지 않는다. 새 필기와 기존 식별자에 대한 수정은 별개의 동작이다.
