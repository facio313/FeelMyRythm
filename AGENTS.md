# FeelMyRythm — AGENTS.md

> 앙상블 동기화 메트로놈 + 악보/연습 관리
> 설계: [docs/DESIGN.md](docs/DESIGN.md) · 구현: [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) · UI: [docs/UI_DESIGN.md](docs/UI_DESIGN.md)

---

## ⚠️ Agent Authority Boundaries — MUST READ FIRST

### 1. Shared main/dev workflow

- `dev` is the shared development branch for every tool. Local app execution and implementation use `dev`.
- `main` is the production baseline. Promote validated `dev` changes only when release is authorized.
- Before work, fetch the latest `origin/main`, inspect and preserve local changes, and integrate main into dev.
- Keep only `main` and `dev`; do not recreate codex/cursor/anthropic or feature branches. Preserve old unique history and dirty/untracked/ignored files before cleanup.

### 2. Shared Project Information → Always Update `AGENTS.md`

프로젝트 전역 규칙·아키텍처·제약이 바뀌면 **`AGENTS.md`를 갱신**한다.
개별 툴 설정만 고치면 다른 에이전트가 놓친다.

| Type of change                                | Where to update                         |
| --------------------------------------------- | --------------------------------------- |
| Project rules, domain logic, API, constraints | `AGENTS.md` ✅                          |
| Claude Code-only settings                     | `.claude/`                              |
| Cursor rule formatting                        | `.cursor/rules/`                        |
| Codex-only instructions                       | `AGENTS.md` (Codex reads this directly) |

개별 파일(`CLAUDE.md`, `.cursor/rules/`)은 `AGENTS.md`를 가리키는 thin wrapper다.

### 3. App Changes → Always Update Related Documentation

앱의 코드·설정·스키마·UI·빌드·배포 동작을 변경할 때는 **그 내용을 설명하는 기존 관련 문서를 같은 작업에서 반드시 수정**한다. 코드만 바꾸고 문서를 이전 상태로 남긴 작업은 완료로 간주하지 않는다.

| App change                          | Documents to update when they cover the changed surface                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------- |
| 사용자 기능·화면·조작 흐름          | `docs/FEATURES.md`, `docs/USER_GUIDE.md`, root/app `README.md`                            |
| 도메인 규칙·동기화·오디오·보안 계약 | `docs/DESIGN.md`, `AGENTS.md`                                                             |
| 구현 상태·단계·완료 기준            | `docs/IMPLEMENTATION_PLAN.md`, `docs/IMPLEMENTATION_RETROSPECTIVE.md`                     |
| UI·반응형·접근성 계약               | `docs/UI_DESIGN.md`, `docs/RESPONSIVE_UX.md`                                              |
| 패키지 구조·API·런타임 경계         | `docs/ARCHITECTURE_AND_CODE_GUIDE.md`, 해당 app/package `README.md`, 생성된 protocol 계약 |
| 환경변수·빌드·운영·배포 절차        | `.env.example`, `docs/OPERATIONS.md`, root/app `README.md`                                |
| 모바일 네이티브 동작·서명·딥링크    | `apps/mobile/README.md`, 관련 설계·운영 문서                                              |

- 변경된 동작을 실제로 설명하는 문서가 여러 개면 한 문서만 고르지 말고 모두 동기화한다.
- 관련 기존 문서가 없는 영역은 이 규칙만으로 새 문서 생성을 강제하지 않지만, 전역 계약이 새로 생기면 `AGENTS.md`에 기록한다.
- 완료 보고에는 함께 수정한 문서를 명시한다.

---

## Vowline

<!-- vowline:start -->

Always use the skill `vowline` consistently, including for all sub-agents.
<!-- vowline:end -->

| 에이전트    | 전역 스킬 경로              | 활성화 방식                               |
| ----------- | --------------------------- | ----------------------------------------- |
| Claude Code | `~/.claude/skills/vowline/` | `~/.claude/CLAUDE.md` 마커 블록           |
| Codex       | `~/.agents/skills/vowline/` | `~/.codex/AGENTS.md` 마커 블록            |
| Cursor      | `~/.cursor/skills/vowline/` | `.cursor/rules/vowline.mdc` (alwaysApply) |

---

## Memento MCP

- **엔드포인트**: `http://localhost:57332/mcp`
- Claude Code / Cursor / Codex 모두 동일 서버에 연결
- 세션 시작: `context` → 작업 중 `recall`/`remember` → 종료 `reflect`

---

## Stack

| 영역   | 선택                                                                  |
| ------ | --------------------------------------------------------------------- |
| 웹     | React 19 + Vite + Tailwind 4                                          |
| 서버   | Python 3.13 + FastAPI + SQLAlchemy 2                                  |
| DB     | PostgreSQL (운영은 공용 `cksDB`, 로컬 개발은 SQLite 가능)             |
| 코어   | `packages/core` 순수 TS (템포맵·시계동기)                             |
| 오디오 | 웹 Web Audio 룩어헤드 + 모바일 AVAudioEngine/Oboe 네이티브 큐         |
| 모바일 | Capacitor (웹 빌드 래핑)                                              |
| 배포   | GitHub-hosted ARM64 Actions → GHCR immutable images → RPi 제한 배포기 |

### Apple SwiftUI app

- `apps/apple/FeelMyRythm.xcodeproj`는 macOS와 iOS·iPadOS 공용 대상이다. 개인 보관함과 근거리 합주는 로그인 없이 사용하며 서버와 자동 병합하지 않는다. 그룹 자료와 온라인 합주는 FeelMyRythm REST·WebSocket에서 동기화한다. 운영은 Bonifacio 중앙 로그인만, 개발은 별도 local 서버만 사용한다.
- SwiftUI 메트로놈 첫 화면은 큰 현재 박 번호·원형 박·속도와 박자표·재생 조작을 우선한다. 원형 박은 모두 테두리 없이 채우고, 속도 숫자의 오른쪽 아래에 박자표를 맞춘다. 더보기는 정지할 때만 흐리게 표시한다. 재생 준비·예비박·재생 중에는 더보기와 터치 영역을 제거하되 상단 높이를 유지한다. 다이얼은 속도를 누를 때만 펼친다. 회색 `BPM` 표시는 다이얼이 열린 동안만 속도 숫자 위에 둔다. 금색 기본 눈금은 20에서 200 BPM까지다. 아래쪽 추가 안내선과 눈금은 150 BPM까지 숨긴다. 150을 지나면 200 쪽부터 연속해서 길어지며 160·175·190일 때 각각 220·250·280에서 투명해진다. 200에서는 300까지 선명해진다. 현재 속도부터 안내선 끝까지 하나의 호로 그려 200 눈금 양쪽의 굵기와 색이 이어지도록 한다. 300과 시작점이 만나는 곳에서도 색을 부드럽게 잇는다. 같은 방향으로 계속 돌리면 300에서 멈춘다. 200을 넘으면 속도가 높아질수록 이 구간의 호·활성 눈금·현재 속도 표시가 점차 짙어지고 속도를 낮추면 옅어진다. 마지막 조작 뒤 3초 또는 재생 시작 시 접는다. 재생 중 속도는 아래로 작게 옮긴다. 박 번호와 화면 전체 진행 배경은 오디오 호스트 시각에서 같은 본박을 읽고, 세분 박마다 배경을 초기화하지 않는다. 동작 줄이기와 깜박이는 조명 흐리기에서는 배경 효과를 끈다.
- Apple 곡 보관함에서 재생을 시작하면 큰 메트로놈으로 이동하고 정지·완주 시 보관함으로 돌아간다. 악보에서 시작한 재생은 악보에 남는다. 원의 수는 실제 박 수를, 박자표는 원곡의 분자·분모를 사용한다. 메트로놈의 구간별 설정은 새 곡과 구간 편집기와 재생 계산을 공유하고 보관함 선택·곡·기본 박자와 분리해 기기에 저장한다.
- SwiftUI 자유 연습에서 가운데 재생·정지 버튼을 짧게 누르면 재생 상태를 전환한다. 0.45초간 누르면 재생 상태를 유지하고 하단 조작 줄만 탭 입력판으로 교체한다. 열기·닫기는 탭 횟수에 넣지 않고 입력판과 키보드가 같은 측정을 사용한다. 재생 중 정지는 유지하며 합주 잠금, 화면 이탈, 입력판 닫기 때 측정만 초기화한다.
- 독립 SwiftUI 앱은 로그인 전용 비영구 WebKit에서 Bonifacio에 접속한다. 인증 후 보호된 /feelmyrythm/apple-session.html의 표시와 원점을 확인하고 같은 세션에서 /api/auth/sso 교환과 앱 API·소켓을 실행한다. 비밀번호와 쿠키를 추출하지 않는다. 앱 토큰은 메모리에만 두고 요청·편집·재생을 사용자와 로그인 세대에 묶는다. 로그아웃은 앱 세션 폐기와 중앙 로그아웃을 각각 시도하고 기기 연결을 닫는다. 이 방식은 별도 Capacitor 앱의 시스템 브라우저 교환 요구사항을 변경하지 않는다.
- `apps/apple/Clock/bridge.ts`는 `packages/core`의 템포 전개와 예비박 함수를 호출한다. 변경 시 `apps/apple/Clock/build.sh --write`로 앱 자원을 갱신하고 `corepack pnpm test:apple`로 원본과 비교한다. JSON은 인자로만 전달한다.
- Apple 앱과 Capacitor가 공용 클릭 큐·렌더러를 직접 컴파일한다. Mac에서는 `corepack pnpm build:app`, iPhone·iPad 기기와 시뮬레이터용으로는 각각 `corepack pnpm build:ios`, `corepack pnpm build:ios:sim`을 사용한다. 서명과 기기 설치는 빌드와 별도로 확인한다.

### Production Routing and Deployment

- 공개 URL은 `https://bonifacio.work/feelmyrythm/`이며 Vite `base`와 React Router `basename`은 `/feelmyrythm/`을 기준으로 한다.
- 브라우저의 REST/WS 경로는 각각 `/feelmyrythm/api/*`, `/feelmyrythm/ws/*`이다. 이미지 내부 nginx가 prefix를 제거해 FastAPI의 기존 `/api/*`, `/ws/*`로 전달한다.
- 운영 이미지는 `ghcr.io/facio313/feelmyrythm-server:<commit-sha>`와 `ghcr.io/facio313/feelmyrythm-web:<commit-sha>`이다. RPi에서 소스를 빌드하지 않는다.
- 운영 Compose는 별도 DB를 생성하지 않는다. `fmrServer`를 외부 `cksDB` Docker 네트워크에 연결하고, `.env`의 `FMR_DATABASE_URL`로 공용 `cksDB` 안의 전용 DB/계정에 접속한다.
- `bonifacio.work` RPi 배포는 host port가 없는 전용 `fmrRedis`를 내부 backend network에 두고 `FMR_REDIS_URL=redis://fmrRedis:6379/0`을 Compose에서 고정한다. 다른 앱의 Redis를 공유하거나 public network에 노출하지 않는다.
- 현재 RPi의 단일 서버 운영 프로필은 `FMR_DEPLOYMENT_PROFILE=managed_local_sso`다. UID 10001이 쓰는 사전 생성된 external persistent upload volume만 사용하며, 중앙 관리자가 만든 SSO identity를 앱 사용자로 자동 provision한다. 공개 가입·로컬 로그인·Google·인증 재전송·비밀번호 reset·메일 기반 탈퇴 challenge는 닫고 SMTP는 중앙 계정 시스템의 책임으로 둔다. 이 프로필은 S3·앱 SMTP가 없다는 이유만으로 미완료 상태가 아니며, 일반 `production` 또는 암묵적 development fallback으로 제한을 우회하지 않는다.
- 배포 이미지의 첫 HTML과 진입 자원, Apple 연결 페이지는 격리된 nginx에서 직접 검증한다. 웹 기동 전 정적 파일 검사를 거친다. 운영 공개 상태 경로에서 X-FMR-Revision과 X-FMR-Web-Revision이 각각 대상 커밋과 일치해야 하며 앱과 Apple 연결 페이지는 중앙 로그인 및 각자의 원래 주소로 연결되어야 한다. 로그인 뒤의 자료는 공개 검사 범위에 포함되지 않는다.
- 배포 요청은 forced-command SSH 키를 통해 `deploy feelmyrythm <40-character-sha>`만 허용한다. 배포 과정에서 전역 image prune, stack-wide `down`, DB/volume 삭제를 실행하지 않는다.
- GitHub deploy job timeout은 host의 최대 20분 전역 배포 lock 대기와 target 검증 시간을 모두 포함해야 하며 현재 40분보다 짧게 줄이지 않는다.
- 배포기는 target image에서 설정·provider와 현재 Alembic revision이 target의 정확한 알려진 조상인지 pre-migration 검증하고 DB backup을 완료한 뒤 loopback canary를 먼저 기동한다. canary migration 뒤에는 strict target-head preflight를 다시 통과해야 한다. migration이 실행된 뒤 server health가 실패해도 schema와 맞지 않을 수 있는 이전 server image로 자동 복귀하지 않고 forward-fix를 요구한다. 독립적인 web image만 이전 web image로 복귀할 수 있다.

---

## Branch Strategy

### Development and release

All tools share `dev`; `main` holds the production baseline. Directory names left from earlier tool worktrees do not determine the branch. Old worktrees with uncommitted data are preserved as archives and must not be used to run the app.

```bash
git fetch origin refs/heads/main:refs/remotes/origin/main
git switch dev
git merge origin/main
# Implement and validate on dev, then push it.
git push origin dev
```

Promote reviewed changes from dev to main only within release authorization. `scripts/setup-worktrees.sh` prepares dev without deleting directories or resetting branches.

### Branch-bound authentication

- 저장소 공통 계약은 `PORTFOLIO_BRANCH`와 `PORTFOLIO_AUTH_MODE=sso|local`이다. `main`은 반드시 `sso`, `dev`는 반드시 `local`이며 다른 branch는 거부한다. 명시값이 이 매핑과 다르면 시작·빌드·배포를 실패시킨다.
- canonical resolver는 byte-pinned [`scripts/portfolio-auth-mode.sh`](scripts/portfolio-auth-mode.sh)이다. branch source 우선순위는 명시적 `PORTFOLIO_BRANCH` → `GITHUB_REF_NAME` → 현재 Git branch이고, `print`, `check`, `exec -- <command>` 인터페이스를 유지한다. detached checkout과 packaged/container build는 branch를 명시적으로 주입한다.
- 로컬 checkout의 server, Vite, Compose 명령은 resolver의 `exec`를 통하거나 root package script를 사용한다. root `pnpm dev`와 `pnpm dev:server`는 실제 Git checkout이 `dev`인지 먼저 검사한다. 환경변수로 main checkout의 로컬 실행을 우회하지 않는다. 독립적인 local 가입·로그인·직접 접근은 dev에서 검증하고, main은 중앙 edge와 앱 전용 secret을 준비한 운영 경로에서만 실행한다.

- 개발 기동은 저장소 루트의 `corepack pnpm dev:db init`(기존 `.env` 보존), `dev:db migrate`(SQLite 이력 관리), `dev:server`(시작 전 같은 파일·버전 검증)와 `dev`(코어·오디오 빌드 뒤 5173번 웹)로 진행한다. 기존 자동 생성 SQLite는 `dev:db copy`로 읽기 전용 원본에서 새 폴더의 DB와 업로드를 함께 복원한다. [개발 환경 안내](docs/ARCHITECTURE_AND_CODE_GUIDE.md#154-개발-sqlite-초기화와-이전)를 따른다. 개발용 Compose의 웹과 인증 링크는 5175번, 원본 전송은 8000번이며 운영 설정과 분리한다.
- `FMR_SSO_ENABLED`와 `VITE_FMR_SSO_ENABLED`는 canonical mode의 호환 adapter일 뿐이다. 생략하면 canonical mode를 따르고, 명시하면 정확히 일치해야 한다. `FMR_DEPLOYMENT_PROFILE=managed_local_sso`와 `VITE_FMR_MANAGED_LOCAL_SSO=true`는 SSO mode에서만 허용한다.
- CI는 checkout 이후 실제 source branch를 resolver에 명시하고, server/web image build arg와 runtime Compose 환경에도 branch와 resolved mode를 모두 전달한다.

### Branch names

Use only `main` and `dev` unless the user explicitly changes this policy.

---

## Critical Constraints

- **결정론적 동기화** — 박을 스트리밍하지 않는다. 시계 합의(`serverStartTime`) + 로컬 타임라인 전개. 설계문서 §6.
- **오디오 우선** — 시각화는 오디오 클럭 기준 rAF. `setTimeout`으로 클릭/시각 금지. 설계문서 §5.
- **코어 순수성** — `packages/core`에 DOM/플랫폼 의존성 넣지 말 것.
- **템포맵 revision** — 수정 시 revision 증가. 동시 수정은 409. 동기 세션은 동일 revision 보장.
- **악보 설정 원자성** — `Score` metadata와 `MeasureMap`은 `/scores/{id}/settings`에서 revision 검증 후 한 transaction으로 저장한다. 최초 map 생성도 `Score` parent row를 잠그며 경합은 409다. `GET /scores/{id}/settings`는 같은 SQL 문으로 악보와 마디 맵을 읽고 서버의 `omrEnabled`도 반환한다. 위치가 빠진 구형 마디는 `unmappedNumbers`로 알린다. 새 좌표와 명시적 `replaceUnmapped` 없이는 이전 기록을 덮어쓰지 않는다.
- **서버 권위와 캐시 경계** — 원격 악보 캐시는 network failure에만 fallback한다. 인증·권한·404·409·검증 오류·서버 오류를 오래된 IndexedDB 데이터로 숨기지 않는다.
- **인증·오프라인 데이터 격리** — Service Worker는 인증 API 응답을 Cache Storage에 저장하지 않는다. 원격 IndexedDB snapshot은 schema v6의 `userId` 복합 키로 격리하며, 소유자를 알 수 없는 구형 원격 cache는 마이그레이션에서 폐기한다.
- **PWA 시작·보관 상태** — 사전 안전 검사와 앱 모듈 읽기에는 단계별 15초 한도를 둔다. 다른 탭이 먼저 삭제한 `fmr-api`는 목록을 다시 읽어 실제 부재가 확인된 경우만 허용한다. 첫 실행과 설정의 오프라인 준비 확인은 다르다. 현재 문서의 필수 실행 파일과 같은 범위의 Workbox 사전 저장 목록, 해당 문서 및 안전한 제어권을 확인해야 준비 상태를 표시한다. 앱 설치, 개인 자료 보존, 중앙 로그인 가능성은 별도 확인한다. 중앙 로그인을 쓰는 웹은 새 창·새로고침 때마다 계정을 확인하고, 네트워크 오류가 나면 온라인 시작 조건과 재시도를 안내한다. 업데이트 시 재생·편집 중 새로고침을 강제하지 않는다.
- **PWA 인증 캐시 이행** — App을 mount하기 전 구형 `fmr-api` 캐시를 fail-closed로 삭제하고, 보안 generation이 표시된 `sw.js?fmr-safety=v1`의 제어권과 구형 worker 종료를 확인한 뒤 다시 purge한다. 캐시 확인·삭제·worker 전환을 증명하지 못하면 앱을 시작하지 않는다. Service Worker와 nginx는 `/api/*`를 캐시하지 않는다. 웹 PWA 설치에는 공개 PDF.js·PDF worker·OSMD 스크립트를 포함한다. 로컬 악보를 처음 여는 동안에도 네트워크가 필요하지 않으며 브라우저의 악보 원본은 IndexedDB에 보관한다. Workbox에는 공개 앱 자산만 저장한다.
- **`.env` 커밋 금지**. `FMR_*` / DB 자격증명 / `DEPLOY_*` 하드코딩 금지.
- **배포 시크릿** — GitHub Repository Secret `DEPLOY_KEY`만 사용한다. 호스트·포트·사용자·서버 공개 host key는 워크플로에 고정되어 있다.
- **공용 DB 보호** — 앱 배포에서 `cksDB` 컨테이너·네트워크·데이터를 생성, 재시작, 삭제하지 않는다.
- **스키마 배포 복구** — migration 이후 server image-only rollback을 금지한다. schema 변경은 expand/contract 호환성을 유지하고, 실패하면 forward-fix를 우선한다. DB restore는 검증된 backup과 명시적 outage 절차가 있을 때만 수행한다.
- **운영 객체 저장소** — standard production은 `FMR_STORAGE_BACKEND=s3`, 비어 있지 않은 bucket/region, 활성화된 storage lifecycle worker 없이는 시작하지 않는다. 현재 단일 서버 `managed_local_sso`는 절대 `FMR_LOCAL_UPLOADS_DIR`와 사전 생성된 external volume을 정식 지원한다. DB에는 host/container 절대 경로가 아니라 backend-neutral `Score.storage_key`/`staging_key`를 저장하고 `StorageDeletionJob`을 durable 삭제 outbox로 사용한다. S3 호환 저장소는 다중 서버·off-host 내구성·직접 전송이 필요할 때 선택하며, 서버 volume 백업은 S3 선택과 별개인 데이터 보존 정책이다.
- **악보 객체 생명주기** — Score·Repertoire·Project·Group 삭제는 DB transaction에서 하위 Score를 논리 삭제하고 객체 키를 durable outbox에 함께 기록한다. 204는 이 transaction의 commit을 뜻하며, lease worker가 모든 키를 멱등 삭제하고 실패를 포기 없이 backoff 재시도한다.
- **계정 삭제 생명주기** — password 계정은 현재 비밀번호를, Google-only 계정은 브라우저의 새 Google ID credential 또는 native에서도 열 수 있는 만료·1회용 확인 메일을 검증한다. 탈퇴 transaction은 소유 그룹의 모든 Score 객체 키를 같은 durable outbox에 기록하고 다른 그룹의 개인 데이터·멤버십을 제거하며, RESTRICT 감사 참조는 비활성 비식별 tombstone User로 보존한다.
- **반응형 UX 계약** — 모든 화면은 [docs/RESPONSIVE_UX.md](docs/RESPONSIVE_UX.md)의 폭·높이·입력 방식·접근성 매트릭스를 따른다. 페이지 자체의 가로 overflow, 고정 내비게이션에 가려진 조작, 44px 미만 핵심 터치 타깃을 허용하지 않으며 `any-pointer: coarse`인 기기의 핵심 타겟과 공용 input/select는 `--fmr-touch-target`으로 48px을 확보한다. 모바일 AppShell grid는 하단 내비게이션 row를 본문 scrollport 밖에 따로 예약하고, 200% 글자 확대에서 내비게이션 높이는 Compact 64–96px·Micro 60–88px로 제한한다. 본문은 별도 24px 하단 여유와 focus-scroll 경로를 두어 내비게이션 높이를 padding으로 다시 더하지 않는다.
- **모바일/웹 원점 분리** — 웹의 `/feelmyrythm/` basename과 Capacitor 로컬 자산 base/API·WS 원점을 빌드 모드별로 명시한다. WebView localhost를 운영 API로 간주하지 않는다.
- 사용자 응답 **한국어**. 코드·식별자·커밋은 **영문**.

---

## Implemented Contracts

### Monorepo and verification

- JavaScript 패키지는 pnpm workspace의 `packages/{core,audio,ui,protocol}`과 `apps/{web,mobile}`로 구성한다. Python 서버는 `apps/server`의 독립 uv 프로젝트다.
- 서버 Pydantic schema가 REST 계약의 단일 원본이다. `apps/server/openapi.json`을 내보낸 뒤 `openapi-typescript`로 `packages/protocol/src/openapi.ts`를 생성한다. JSON 필드명은 camelCase다.
- 전체 로컬 게이트는 `corepack pnpm check`, 계약 동기화는 `corepack pnpm protocol:check`, 일반 브라우저 시나리오는 `corepack pnpm test:e2e`, Service Worker 교체 시나리오는 `corepack pnpm test:e2e:pwa`로 검증한다. 실제 로컬 서버에서 합주 중 단절과 재합류를 검증할 때는 `dev/local` 웹 빌드 후 `corepack pnpm test:e2e:rejoin`을 사용한다.

### Tempo map, scores, and offline data

- 템포맵의 신규 저장은 구간 BPM 20–400, 박자표 분자 1–32, 도돌이표 총 연주 1–8회이며 전개 결과는 100,000마디와 250,000개 클릭 위치 이내다. 분할과 예비박도 계산한다. 미리보기·반복 연습·파일 가져오기에서 박 목록을 만들기 전에 같은 한도를 검사하고 초과한 항목과 줄이는 방법을 알린다. 연습 구간의 복구 안내는 `TimelineExpansionError.code`로 마디 순서·방문 수·클릭 수를 구분한다. 구형 `segments`는 의미가 명확할 때만 변환한다. `tempo_map_recovery_required` 422는 이전 revision을 보존하고 새 초안 또는 백업으로 복구한다.
- 기기 맵은 저장 transaction에서 revision을 대조하고 원본에서 시작한 메트로놈 변경은 별도 연습 사본으로 보관한다. 기기 원본으로 복귀할 때는 대기 중인 사본 쓰기가 끝난 뒤 최신 저장본을 다시 검증한다. 원본이 없거나 열리지 않으면 현재 연습을 유지한다. 프로젝트의 유효한 편집 초안은 사용자·곡별로 현재 탭의 `sessionStorage`에만 임시 보관한다. 같은 사용자와 편집 권한을 다시 확인하고 최신 revision이 다르면 충돌 해결을 거친다. 서버 승인본과 초안을 섞지 않는다.

- 템포맵 저장 요청은 `{ expectedRevision, data }`, 응답은 revision metadata와 `data`를 포함한다. 서버는 revision을 immutable row로 보관하며 오래된 `expectedRevision`에는 409를 반환한다. 값이 없는 optional 필드는 `null`로 복원하지 않고 JSON에서 생략한다. 이 직렬화는 저장 응답·최신본·revision 목록·특정 revision과 MusicXML 초안에 동일하게 적용하며, 유효한 `false`·`0`·빈 문자열은 보존한다.
- 표현 편집의 기본 단위는 `TempoMap.measureExpressions[]`의 악보 마디 번호다. `measure`는 1부터 `totalMeasures`까지의 고유 정수이며 입력 순서는 자유다. 각 마디에 `tempoChange`, `fermata`, `breath`를 선택적으로 두고, 구간을 나누지 않고 편집한다. 마디 record가 존재하면 그 마디의 페르마타·쉼표는 해당 record만 따른다. 빈 `{ measure }`도 유효하며 기존 구간 끝 기본 표현을 해제한다. record가 없을 때만 기존 section 끝의 페르마타·쉼표를 적용한다.
- 마디의 `tempoChange.type`은 `rit|accel|aTempo`다. rit./accel.의 optional `endMeasure`는 생략하면 해당 마디, 명시하면 시작 이상·전체 마디 이하이며 포함 범위끼리 겹칠 수 없다. 해당 범위의 tempo 지시가 없는 페르마타·쉼표 record는 허용한다. 변화가 구간 경계를 지나도 우선하며, 도착 BPM은 범위 종료 뒤 시작되는 다음 구간 또는 다음 마디 템포 지시까지 유지한다. 방향 검증은 앞선 지시·구간 기준·못갖춘마디를 반영한 실제 시작 BPM을 쓴다. 서버와 코어는 구간 변화의 시작 BPM을 계산할 때 같은 연산 순서를 사용해 경계값의 저장·재생 판정을 일치시킨다. `aTempo`는 해당 마디 첫 박부터 `targetBpm`을 즉시 적용하며 `endMeasure`를 두지 않는다. 기존 section 템포 설정은 기본값으로 유지한다.
- `fermata.extraBeats`는 0 초과 16 이하의 추가 박 길이이고 optional `beat`는 해당 마디에 실제 존재하는 1부터 시작하는 본박 번호다. 생략하면 마지막 본박이며 못갖춘마디에서는 실제 연주하는 뒤쪽 박 번호만 허용한다. 지정 본박의 원래 길이를 `extraBeats`배만큼 더하고 그 본박의 분할 클릭을 생략한다. `breath.durationSec`는 0 초과 300 이하의 마디 뒤 무음 초이고 `countIn`은 필수 boolean이다. 소수와 `false`를 저장·직렬화에서 보존한다.
- 마디별 표현은 반복·이동 후 해당 마디를 방문할 때마다 적용한다. 쉼표의 무음 시간이 끝나면 자동 재개하며, 그 쉼표의 `countIn`이 켜져 있으면 실제 다음 연주 마디의 박자·템포로 맵의 `countIn.measures`만큼 예비박을 먼저 넣는다. 마지막 연주 항목에는 페르마타·무음 꼬리를 유지하되 재진입 예비박은 만들지 않는다. 모든 시간은 공용 코어 타임라인에 포함하며 별도 수동 재개 명령·WS transport·DB migration을 추가하지 않는다.
- 악보 반주의 수치 강약은 MusicXML 100%=MIDI 90을 따른다. 동일 파트에서 실제 음표 시작 시각 순으로 지시를 적용하고 음표별 값은 해당 음만 덮어쓴다. 웹 출력은 기존 기본 음량을 유지하며 0이면 발음을 생략한다.
- 무음정 타악기는 같은 파트에서 악기가 식별되고 지원하는 General MIDI 드럼 키가 명시된 타격만 합성한다. 타악기의 오선상 위치로 음높이를 추정하지 않는다. 팀파니 등 음높이가 적힌 악기는 기존 유음정 경로를 따른다. 브라우저와 서버가 같은 키 집합을 검증한다.
- 개인·그룹 연습 버전은 optional `practiceLoop = { startMeasure, endMeasure, times }`를 저장한다. 독립 악보에서만 재생하며 두 경계는 템포맵 안의 마디 번호, 횟수는 1~8 정수다. 범위가 있으면 버전의 시작 마디와 구간 시작이 같아야 한다. 구형 버전은 전체 악보 흐름으로 연다. 코어의 마디별 반복 회차는 `practiceIteration`, 누적 마디 방문은 `pass`다. 구간 미리보기는 첫 회의 실제 마디 방문과 전체 재생 시간을 표시한다. 처음 예비박을 제외하고 쉼과 재진입 예비박을 포함한 전체 시간을 연습 속도 비율로 나눈다. 같은 악보에서 템포맵 ID 또는 판이 실제로 변경되면 임시 구간과 횟수만 해제한다. 악기명만 바꿔서는 해제하지 않는다.
- 합주곡은 곡 ID와 선택한 템포맵 revision으로 구분한다. 그룹·프로젝트·제목·판이 같으면 작곡가와 악보·열린 할 일 수를 함께 표시하고, 계속 겹치면 서로 다른 지점까지 곡 ID를 표시한다. 목록 갱신으로 선택한 곡이나 판이 사라지면 재선택을 요구한다.
- 동기 룸은 생성 시 템포맵 revision을 고정하고, 모든 참가자는 그 정확한 revision을 내려받아 로컬에서 같은 타임라인을 전개한다. 방 정보와 고정판 응답 및 본문의 곡 ID·revision을 대조하고, 불일치하면 본문 식별자를 덮어쓰지 않고 소켓 입장 전에 재확인한다. 세션 안의 악보는 route를 유지한 채 같은 map·position·frame source를 받아 표시하며 독립 오디오 엔진을 만들거나 최신 revision으로 교체하지 않는다. 편집 결과로 합주하려면 새 방을 만든다.
- `GET /repertoire/{id}/access`의 `role`로 leader/owner 전용 악보 UI를 선제 제한하되, 서버 권한 검사를 대체하지 않는다. `groupId`는 같은 멤버십에서 얻으며 원본이 사라진 그룹 버전의 검색 복귀 경로에 쓴다.
- 원격 Editor는 access role을 먼저 확인한다. 최신 맵의 404와 빈 revision 목록을 함께 확인한 새 곡에서만 owner/leader에게 revision 0의 첫 초안을 제공하며, member는 기존 맵을 읽기 전용으로 열고 첫 저장은 리더에게 요청한다. 로컬 Editor는 `/editor/:mapId?source=local`로 로그인 여부와 무관하게 같은 IndexedDB 맵을 유지한다. 저장 뒤 `/?tempoMap=:mapId`로 정확한 로컬 맵을 재생하고, 지정 맵이 없으면 다른 맵으로 대체하지 않는다.
- 로컬 PDF·이미지 악보는 저장한 템포맵을 `tempoMapId`로 연결하거나 `구간 편집`에서 첫 맵을 만들어 연결한다. Editor의 `score` 문맥으로 저장 후 악보에 돌아가며, JSON 가져오기는 현재 대상 맵의 ID·레퍼토리·revision을 보존한다.
- 마디 앵커 주석은 `GET /repertoire/{id}/annotations`로 곡의 모든 파트에서 조회하고 대상 파트의 `MeasureMap`에 재투영한다. 페이지 좌표 앵커는 생성한 `scoreId`에만 표시한다. 다른 파트의 필기 원본을 열 때 독립 연습은 공통 마디를 시작 위치로 지정하고 합주에서는 읽는 위치만 바꾸며 전송 상태를 바꾸지 않는다. MusicXML의 새 마디·위치 필기는 `layout=fixed-960`을 기록한다. 구형 좌표는 이전 배치에서 대조할 수 있게 보관한다. 구형 `strokes`는 쪽과 정규화된 점이 확인된 획만 원위치에서 읽기 전용으로 표시한다. REST·WS 작성자명은 현재 권한으로 조회한 필기에만 포함한다.
- 공동 주석은 REST 저장을 유일한 mutation 경계로 유지하고 `/ws/repertoires/{id}/annotations`에서 commit 이후 upsert/delete 이벤트만 전송한다. 첫 frame은 `JOIN_ANNOTATIONS`이며 접속·재접속마다 현재 사용자가 볼 수 있는 전체 DB snapshot을 먼저 보내 누락·중복 이벤트를 복구한다. 창 복귀 시 마지막 전체 목록 또는 유효한 연결 확인 응답에서 25초 이상 지났으면 실시간 표시를 해제하고 새 목록을 기다린다. 작성자만 자신의 주석을 개인/프로젝트 사이에 전환한다. 비공개 필기의 본문은 작성자 연결에만 전송하며, 공개를 철회하면 그때 접속 중인 다른 단원에게 좌표·내용 없는 삭제 알림을 보낸다. 지연된 이벤트는 현재 DB 가시성과 revision을 다시 확인한다. 저장·삭제는 revision과 멤버십을 조건으로 원자 처리한다. 각 이벤트/keepalive에서 멤버십을 다시 확인한다. 기기 사본은 계정·곡별로 관리하고, 쓰기와 재시도 때 이전 탭의 갱신이 철회된 필기를 되살리지 않도록 한다. 저장 시점이 다른 목록과 필기 본문은 함께 표시하지 않는다.
- 비로그인 웹 데이터는 기존 local IndexedDB/localStorage store에 남고, 로그인한 공유 데이터만 REST API를 사용한다. IndexedDB schema v6는 원격 템포맵·악보 원본·`MeasureMap`·주석·연습일지를 `userId`별 store에 마지막 성공 응답으로 snapshot한다. network failure일 때만 현재 사용자의 snapshot을 읽기 전용으로 사용하며, 이 규칙은 Editor의 원격 템포맵에도 동일하게 적용되어 편집·가져오기·저장을 잠근다.
- 악보 표시 이름은 확장자 포함 최대 255자다. 객체 경로에는 식별자와 허용된 짧은 확장자를 쓴다. 로컬 파일 쓰기·최종 잠금은 앱당 작업자 4개, MusicXML 분석은 2개로 제한하고 실시간 이벤트 루프에서 분리한다. 전송 후에도 크기·유효 기한·대기 상태를 잠금 안에서 대조한다.
- 원본과 공동 주석 응답 뒤 표시·저장 전에 `GET /scores/{id}`로 파일과 권한을 재확인한다. 서명 링크 거절만으로 파일 삭제로 판단하지 않는다. 원본 삭제가 확인되면 목록을 갱신하고 자동으로 다른 파트를 열지 않는다.
- 악보 원본은 final key와 분리된 presigned staging key에 인증 헤더 없이 업로드한다. 취소는 `pendingOnly=true`로 대기 상태에만 적용한다. 완료 응답을 잃으면 같은 악보 ID로 다시 확인한다. complete는 잠근 pending `Score`를 기준으로 staging을 final로 멱등 promote한 뒤 `ready`와 staging 삭제 outbox를 한 transaction으로 확정한다. pending은 목록·GET에서 숨기고, 만료 reaper가 client 정리 실패를 회수하며 레파토리 악보 수는 `ready`만 집계한다.
- OMR 작업자는 재기동 시와 이후 10초 간격으로 한 번에 최대 64개 후보를 조회한다. 성공·실패·반주 기록 전에 선점 시각이 여전히 같은지 확인한다. 마지막 작업과 현재 받을 수 있는 추가 악장 ZIP의 작업 ID(`retainedMovementJobId`)는 다를 수 있다.
- PDF·이미지 OMR은 revision에 묶인 persistent `OmrDraftJob`으로 Audiveris를 headless batch 자식 프로세스에서 실행한다. 리더의 같은 악보·revision에 대기/실행 중인 작업이 있으면 새 작업을 만들지 않고 해당 ID를 반환한다. 악보 재진입은 최근 작업을 조회하며 시간 초과 시 부분 산출물을 승인 후보로 사용하지 않는다. worker는 pending job을 원자 claim하고 timeout을 넘긴 orphan만 복구해 rolling startup이 다른 인스턴스의 정상 작업을 되돌리지 않는다. 결과는 정규화된 마디 영역의 best-effort 초안이며 기존 `MeasureMap`을 자동으로 덮어쓰지 않는다. 사용자가 미리보기 후 명시적으로 저장할 때도 시작 시점 revision으로 충돌을 검사한다. 큰 순차 JPEG는 원본의 첫 프레임을 저장 방향에서 표시 방향으로 돌려 읽는다. 2천만 픽셀 초과 시 분석용 임시 이미지만 긴 변 3,000px 이하로 저장하고, 원본 악보·페이지 좌표·승인본을 보존한다.
- 악보 좌표는 zoom과 무관한 score page surface 기준 0–1 정규화 값이다. 펜의 저장 좌표는 0–1로 유지하되 표시 선은 `non-scaling-stroke`로 zoom과 무관한 3 CSS px 두께를 사용한다. 재생 중 수동 페이지 이동은 auto-follow를 멈추고 재생 바 또는 세션 조작에 복귀 버튼을 제공한다. PDF 크기가 바뀌면 현재 마디를 고정 조작 사이에 다시 표시하고, 단독 악보 하단에 도구 높이만큼 공간을 확보한다. 독립 악보 화면의 compact 도구는 `top: auto`로 상단 위치를 해제한 고정 하단 overlay이고, 세션 안에 표시한 악보 도구는 일반 문서 흐름에 둔다. 독립 악보 재생 바는 재생 중이며 보기 모드일 때만 본문 상단 sticky이고, 정지·매핑·필기 중에는 일반 흐름에 둔다. 폭 600px 이상은 압축된 2열로 배치하고 재생 중에는 템포맵 연결 상세를 숨긴다. 세션 악보의 박·조작은 상단 sticky를 유지하며 520px 이상 무대는 압축된 2열을 사용한다. 세션 악보의 마디 선택은 화면 탐색만 바꾸며 방의 transport를 바꾸지 않는다.

- 개인 악보 가져오기는 파일과 인식한 템포맵을 원자적으로 저장한다. WebKit이 Blob/File 저장을 거부하는 경우에만 바이트와 MIME으로 재시도하며 원격 악보 캐시의 계정 격리를 유지한다.
- 단독 악보 연습은 정지 상태에서 25~100% 속도를 선택한다. 원본을 전개한 뒤 클릭·반주·쉼·예비박·커서의 재생 시각을 함께 조정한다. 개인·그룹 연습 버전의 `practiceSpeedPercent`는 기존 버전에서 100으로 복원한다. 합주는 고정한 템포맵 revision과 서버 시작 시각을 사용한다.
- 프로젝트 악보의 이름 붙인 연습 버전은 서버에서 악보별로 관리한다. 리더 이상이 생성/삭제하고 구성원이 조회한다. 생성 당시의 템포맵 revision과 마디 맵(좌표·번호 보정)을 고정한다. PDF·이미지의 반주 파트를 선택했다면 그 시점의 승인 소스 ID와 일치해야 한다. 동일 악보·승인 소스의 압축 XML은 필요한 버전끼리 공유한다. 승인본 교체는 과거 버전을 보존하고 명시적 공개 해제는 보관 소스를 지워 이후에는 클릭만 재생한다. 그룹 버전은 선택한 파트 ID와 표시 이름을 고정한다. PDF·이미지 이름은 고정 승인본에서만 얻고, 공개 해제하면 이후 검색·조회에는 ID만 남긴다. 공유 버전은 개인 IndexedDB에 캐시하지 않는다. 생성·태그 수정·삭제는 역할 변경과 같은 사용자 잠금 순서를 따른다. 원본을 읽은 후에도 이전에 읽은 멤버십을 그대로 신뢰하지 않고 현재 리더 이상인지 다시 확인한다.
- 그룹 버전 저장은 선택적 `requestId`(UUIDv4)를 사용자·악보 단위로 구분한다. 동일 요청을 재전송하면 이미 저장된 버전을 반환하고 다른 설정으로 재사용하면 409다. 같은 요청 ID에 다른 내용이 이미 저장된 경우 목록을 확인한 사용자가 별도 사본 저장을 선택해야 새 ID를 발급한다. 승인 반주 원본 저장 충돌과 버전 자체의 저장 충돌은 구분한다. 파트를 선택하면 원본 MusicXML 또는 승인 반주의 본문에서 ID를 대조한다. 태그는 현재 revision과 정리한 값이 같으면 변경 없이 반환한다. 버전의 마디 기준이 확정되기 전에는 원본 필기를 수정하지 않는다.
- 그룹 PDF·이미지에는 리더 이상이 직접 검토한 동반 MusicXML을 승인할 수 있다. 서버는 UTF-8 XML을 8 MiB로 제한하고 멤버십·소유 그룹·ready 상태·현재 승인 ID를 확인한다. 파일 승인마다 새 소스 ID를 발급하고 원본 파일명과 XML을 보관한다. OMR 초안이 없어도 공유할 수 있으며 이후의 인식 완료는 초안만 갱신한다. 기존 승인본을 교체해도 저장된 그룹 버전은 당시 소스를 사용하고, 명시적 공유 해제는 그 악보의 보관 소스까지 함께 해제한다.

- 브라우저에서 partwise MusicXML의 파트 길이가 다르면, 마디가 있는 모든 파트의 고유 라벨 순서가 가장 긴 파트의 순서와 일치할 때만 누락 마디를 재생·표시용 메모리 사본에 채운다. 누락을 경고하고 해당 파트는 무음이며, 첫 파트의 빈 마디 지시는 기준 파트의 같은 마디만 참고한다. XML 원본을 보존하고, OSMD에는 선언 유무와 관계없이 검증한 Document를 넘긴다. 자동 보완은 64파트·32,000마디 슬롯을 넘기지 않는다. 정렬된 파트의 속도·이동 지시 차이는 양쪽 초안에서 같은 마디끼리 비교한다. 마디별 MusicXML은 일부 파트가 빠진 순번과 파트를 알리고, 모든 파트가 빠진 마디에서는 가져오기를 중단한다.
- 개인·프로젝트의 MusicXML/MXL 초안은 같은 마디 순서로 반복 괄호, 중첩 반복, D.C./D.S.·Fine·Coda를 전개한다. 첫 파트에서 이름이 있는 목적지를 찾고, 마디 직속 `sound`와 마디선의 Segno/Coda를 함께 읽는다. 목적지가 불분명하거나 같은 마디의 D.C.·D.S.가 충돌하거나 회차 조건이 붙은 이동은 생략하고 경고한다. 공용 악보 fixture의 마디 방문 순서와 파트 음표 순서를 검증한다.
- 표시한 PDF 내보내기는 브라우저에서 사용자가 직접 실행한다. 개인 파일은 해당 악보의 필기만, 프로젝트는 실행 시점의 서버 권한과 곡 주석 조회 결과만 사용한다. 기본은 공유 범위이고 개인 표시는 자기 것만 따로 선택해 포함한다. 내보낸 뒤 비공개 선택을 지우고 사본 이름과 다시 받기 링크에 범위를 표시한다. 실제 담은 표시 수와 배치 수, 누락한 번호를 나눠 표시한다. 페이지 좌표와 마디 앵커 투영은 화면과 같은 정규화 표면을 따르고 원본 파일은 불변이다.

- **오프라인 튜너** — 로컬 신호 수집기를 읽지 못하면 같은 입력 세대 안에서 내장 코드만 한 번 다시 로드할 수 있다. 마이크·보안 거부를 우회하거나 이미 중지한 입력을 다시 열지 않는다.
- **오프라인 오디오 재생** — 첫 예약 신호를 받기 전 오프라인 Blob 워커가 실패하면 동일한 고정 타이머를 한 번 다시 시작한다. 기기에서 저장한 악보는 오디오 시계로 울리며 정지·새 재생 뒤에는 과거 워커의 신호를 반영하지 않는다.
- **여러 마디 쉼표** — MusicXML/MXL에서 렌더러가 하나로 그린 묶음 쉼표의 실제 원본 마디를 각각 탐색하고 재생한다. 묶음의 영역을 쉼 마디별로 나눠 표시하며 원본 마디 번호와 반주의 진입 시점을 유지한다.
- **악보 렌더러 수명** — PDF.js 문서는 선택 Blob당 한 번 열고 페이지·폭·DPR 변경은 같은 문서를 재사용한다. 보기 모드에서는 현재 쪽을 그린 뒤 다음 쪽(마지막 쪽이면 앞쪽) 한 장을 최대 400만 픽셀까지 준비한다. 문서·폭·화면 배율이 일치할 때만 사용하고 비트맵을 해제한다. 페이지 전환은 이전 RenderTask를 취소하고 문서 교체·이탈은 worker를 destroy한다. 자동 추적에서는 다음 연주 마디의 매핑된 쪽을 한 장만 미리 그린다. 합주 대기 중에는 마디가 매핑된 다음 쪽을 우선하며, 예상한 쪽이 400만 픽셀을 넘으면 한도 내의 축소본을 준비한다. 표시한 축소본은 더 선명한 화면이 완성될 때 교체한다. 준비할 쪽이 바뀌어도 현재 쪽과 오디오 재생 시각은 유지한다. OSMD 2.1.2는 제거 API 없는 전역 autoResize를 끄고 앱 소유 ResizeObserver와 취소 신호로 폭 변경·clear를 관리한다. 브라우저의 MXL은 중앙 디렉터리만 먼저 조사하고 container와 선택한 악보만 비동기로 해제한다. 서버·브라우저는 container가 지정한 첫 rootfile을 읽고, container가 없으면 META-INF 밖의 첫 악보 XML을 읽는다. `.musicmxl` 별칭은 ZIP 서명으로 XML과 MXL을 구분한다. 브라우저 입력·악보 XML은 각각 50 MiB, container 64 KiB, ZIP 항목 2048개를 상한으로 둔다. 이미지 Blob URL은 render에서 만들지 않고 effect에서 생성·src 적용·revoke를 함께 소유한다.

- **반주와 위치** — 단독 악보의 선택 파트 음표는 클릭과 같은 오디오 타임라인에 예약한다. 반복·이동, 못갖춘마디, 박 단위, 템포 곡선, 페르마타와 무음 구간은 공통 코어의 마디 시계를 따른다. 합주 악보는 방의 transport만 읽는다. MusicXML은 OSMD 배치에서, PDF 인식 초안은 검증된 Audiveris sheet에서 마디 영역과 음표 열을 얻는다. 수동 매핑은 유지하고 음표 열이 없는 영역에는 현재 박의 비율을 아래쪽에 표시한다.
- **OMR 반주** — 악보별로 초안 한 건과 승인본 한 건의 압축 MusicXML을 저장한다. 8 MiB 이하 음표 XML에서 worker의 임시 파일 경로를 제거한다. 리더만 초안을 읽고 승인·공유 해제하며 멤버는 승인본만 읽는다. 교체·해제는 검토 시점 승인 ID를 검사한다. 템포맵 저장, 마디 영역 저장, 음표 승인에는 각각 사용자의 선택이 필요하다. 여러 악장으로 나뉜 후보는 첫 악장을 기존 검토·승인 경로에 두고 현재 후보의 후속 악장만 리더 전용 ZIP으로 제공한다. 책의 악장·페이지·단·마디 대응을 확인할 수 있을 때 원본의 물리 좌표를 사용한다.
- 인식 반주의 마디 끝 교정은 리더가 후보의 음별 길이를 확인한 뒤 명시적으로 승인한다. 원래 XML·박자 초안과 음표의 기보 길이를 보존한다. 교정본에서만 MusicXML의 종료 지시를 사용한다. 같은 작업에서 길이 처리만 바꿀 때 웹은 `preserveVersions=true`로 새 승인본을 요청한다. 이전 버전은 기존의 소리를 유지한다. 웹의 `review`는 마디 맵·템포맵 버전과 확인한 파트의 1부터 시작하는 순번을 기록한다. 승인 전에 맵이 바뀌면 409를 돌려준다. 명시적으로 공유를 해제하면 연결된 이전 버전에서도 반주가 제거된다.
- **그룹 반주 파일** — 리더는 PDF·이미지에 맞는 MusicXML/MXL을 브라우저에서 미리 듣고 명시적으로 공유한다. 서버는 최대 8 MiB의 XML과 승인 ID를 확인하고 파일 이름·새 식별자를 승인본에 보존한다. 앱에서 인식 원본 한 음을 교정한 파일은 `expectedDraftJobId`도 보내며, 서버는 인식 완료 처리와 같은 악보 잠금 아래 후보를 대조해 변경 시 409를 반환한다. 교체는 저장 버전의 기존 음표를 유지하며 공유 해제는 과거 버전에서도 음표를 거둔다. OMR 초안과 파일 승인은 독립적이다. 새 후보의 상태 확인에 연결 오류가 나면 같은 악보에서 이미 선택한 승인본만 유지한다. 승인 해제가 확인되면 후속 조회를 기다리지 않고 선택을 없앤다. 상태와 본문 ID가 다르면 한 번 자동 확인한 후 사용자가 두 응답을 다시 읽을 수 있다.
- 독립 악보의 유음정 반주는 기기의 튜너 A4를 초기값으로 사용한다. 악보에서 바꾼 기준은 튜너 설정과 독립적으로 적용한다. 개인·그룹 연습 버전은 생성 시 `concertAHz`(415·430·440·442·443)를 고정하며 이 값이 없는 이전 버전은 당시 재생 기준인 440 Hz를 따른다. A4는 이조 뒤의 실음 MIDI에 적용하고 타악기·클릭의 음색이나 재생 시각은 바꾸지 않는다.
- **악보 목록** — IndexedDB v5부터 개인 악보와 사용자별 원격 악보 캐시에서 곡·ID·파일명·종류·MIME·수정일과 선택 악기명을 인덱스 키로 조회한다. 원본 PDF·MusicXML·반주 첨부는 선택한 악보를 열 때 복원하고, 원격 목록 정리는 사용자·곡별 캐시 키만 조회한다. 기존 v3/v4 행과 악기명 미지정 악보도 색인한다.
- **연습 버전** — 로컬 IndexedDB는 v4부터 버전명·그룹·태그·악기·반주 파트명 색인과 개별 연습 사본을 별도 store에 원자적으로 보관한다. 정리할 때 이름·그룹·태그는 요약 store에서만 바꾸고 파일·연주 설정을 다시 기록하지 않는다. 열 때 두 store를 같은 읽기 transaction에서 조회해 요약의 분류를 사용한다. 동시 변경은 충돌한 필드별로 선택한다. 개인 버전을 다시 저장할 때 악기·악보 종류는 그 버전에서 복사하고 누락된 정보에 현재 원본을 쓰려면 확인받는다. 기존 v3의 계정별 원격 캐시를 보존한다. 이전 앱 창이 저장소 이행을 막으면 다른 창을 닫으라고 안내한다. 이행이 시작되면 실패했던 목록이 같은 요청을 다시 기다린다. 사용자가 먼저 재시도해도 색인 갱신 중에 오래된 차단 오류를 다시 쓰지 않는다. 사본에는 마디 매핑·오프셋, 템포맵, 반주 파일과 파트, 시작 마디·예비박 설정이 포함된다. 원격 템포맵 복원은 기존 revision을 보존하고 합주방은 생성 요청에서 지정한 곡의 revision을 고정한다.

- 그룹 반주 검토에서 리더는 연결된 템포맵 전체로 선택 파트의 재생 가능 여부를 확인한다. 맵이 없는 곡은 최신본 404와 빈 이력으로 확인하고, 조회가 실패하면 다시 불러온다. 단원은 현재 시작 마디·연습 범위에서 재생할 수 있는 파트를 추가하고 기존 선택을 유지할 수 있다. 파일의 첫 반주 음과 화음 수는 강약 0으로 시작한 붙임줄의 연속음을 제외한다. 뒷마디에서 직접 시작할 때 새로 울리는 음은 해당 구간에서 사용할 수 있다. 인식 파일의 파트별 범위 앞뒤로 비는 연습 마디는 발췌 여부와 함께 안내하며 인식 오류 개수에서 제외한다.

### Application UX and install surface

- 웹에서 곡을 지정하지 않은 메트로놈은 활성 구간 연습을 우선한다. 구간 연습은 새 맵 편집기와 재생 계산을 공유하며 브라우저의 `fmr.sectionPractice.v1`에 별도 저장한다. 명시적으로 선택한 개인 맵·프로젝트가 있으면 그 곡을 연다. 개인 맵 목록의 바로 재생은 검색 상태와 최근 선택, 악보 연결을 유지한다.

- **패드·데스크톱 메트로놈** — 폭 600px·높이 600px 이상 또는 폭 840px 이상은 `.metronome-page--workspace`를 쓴다. 폰 레이아웃은 폭 599px 이하 또는 600–839px·높이 599px 이하로 한정한다. 작업 공간은 최대 1280px이며 1000px부터 재생 카드/280px 설정 패널을 나눈다. 박자·시작 마디·강세·볼륨·예비박을 항상 표시하고 48px 텍스트 재생 버튼과 ±1/±5·직접 탭 조작을 제공한다. 일반 작업 공간 배경은 고정하며 fullscreen의 기존 반응은 유지한다. 1000px 이상 연습일지는 작성/기록 두 열, 설정은 테마·저장 공간/메트로놈 기본값 두 열을 쓴다. 폰 메트로놈의 크기·밝기·탭·집중·진행 배경은 유지한다. 탭 템포의 기본 입력은 20–400 BPM의 눌림 간격을 쓰고, 설정에서 예전 클릭 시각·2초 재시작 방식으로 복귀할 수 있다.
- 구간 편집기의 탭은 맵 또는 구간을 바꾸면 새 측정을 시작한다. 기본값은 포인터를 누른 간격 또는 키보드 활성화 간격의 중앙값이다. 기존 방식을 선택하면 홈과 편집기 모두 클릭 간격을 정렬해 가운데 값(짝수 개이면 큰 쪽)을 쓰고 2초를 초과해 쉬면 다시 센다.
- 시작·쉼표 뒤 재진입 예비박은 같은 오디오 frame/rAF를 따르는 비모달 팝업 카드로 표시한다. `예비박` 라벨, 기존 `--count-in` 색, 큰 카운트다운과 진입할 마디 문구를 박 시각화 영역 위에 두며 정지·메뉴 조작을 덮거나 focus를 이동하지 않는다. 본박 시작·정지 즉시 제거하고 해당 예비박이 꺼져 있으면 표시하지 않는다. 모바일 일반·집중, desktop/fullscreen, 세션·단독 악보에 같은 규칙을 적용하며 embedded score에는 세션 표시만 한 번 둔다. 모바일 팝업은 큰 숫자 영역에만 두고 하단 원형 영역의 중복 countdown과 배경 progress를 끈다. 짧은 악보 바는 높이에 맞춘 가로형 카드를 사용하고 reduced motion에서는 숫자만 바꾼다. 공용 `BeatVisualizer`의 기본 inline 표시 계약은 호환 유지한다. 예비박 팝업과 앱의 상태 문구는 4/4 한 마디에서 `3 → 2 → 1 → 0`으로 표시하며, 마지막 `0`의 한 박이 끝나면 본박으로 들어간다.
- AppShell은 방문 기록별 본문 위치를 보존한다. 같은 파트 목록 안에서 키보드 초점이 선택한 탭에 남으면 주소가 바뀌어도 본문을 맨 위로 되돌리지 않는다. 뒤로·앞으로 이동 시 늦게 도착하는 목록까지 복원하되 사용자가 먼저 조작하면 멈춘다. 화면 전환이 확정된 뒤 더보기와 운영 안내를 닫는다. 새 화면은 공통 준비 신호로 제목에 초점을 한 번 두며 `/settings#account`는 계정 영역을 우선한다.
- 설정 화면은 계정별로 분리한다. 중앙 인증을 자동으로 다시 확인하는 동안에만 편집 중인 기기 기본값을 메모리에 보관하고 같은 계정·같은 화면에서만 복원한다. 다른 탭의 명시적 로그아웃은 계정 초안과 확인창을 닫고, 중앙 세션은 사용자가 직접 재확인하기 전까지 다시 교환하지 않는다.
- 로그인한 `/practice`에서는 최근 일지와 현재 참여 중인 곡을 선택하고, 로그인하지 않으면 기기 일지를 연다. 최근 일지는 브라우저 메모리의 계정별 곡 ID를 현재 그룹 목록과 대조한다. `/dashboard`는 프로젝트 관리 화면이다.
- `/practice/local`은 로그인 상태와 무관하게 같은 기기의 개인 일지를 열고 편집한다. 로그인·곡 선택만으로 개인 기록을 전송하지 않는다. 온라인 팀 일지에서만 한 건을 선택하고 계정·그룹·프로젝트·곡과 원문을 확인한 뒤 본문과 마디만 새 일지로 복사한다. 개인 원본과 할 일은 유지하고 권한·원문·대상이 달라지거나 전송 결과가 불분명할 때는 자동으로 재시도하지 않는다.
- 일반 알림은 한국어로 한 건씩 전달하며 `F8`은 표시 중인 알림으로만 이동한다. 모달을 열면 배경 알림을 보류하고 오류는 열린 창에 표시한다. `Escape`는 현재 모달을 먼저 닫는다.
- 폭 839px 이하 AppShell은 topbar를 제거하고 하단 `더보기`에 Bonifacio 복귀·테마·설정·계정/로그인·managed SSO 운영 안내를 제공한다. 840px 이상은 topbar를 유지한다. 모바일 본문에는 `env(safe-area-inset-top)`을 보존하고 하단 내비게이션은 별도 grid row를 유지한다. Bonifacio 복귀는 브라우저 전용이며 Capacitor에서는 숨긴다.
- managed-local SSO web build는 데스크톱 topbar의 정보 버튼과 모바일 `더보기`에서 현재 운영 구성을 확인할 수 있게 하되 첫 진입에 dialog를 강제로 열지 않는다. local external volume과 중앙 SSO는 적용된 계약으로, S3는 확장 필요 시 선택, 앱 SMTP는 SSO에서 불필요, server-volume backup은 데이터 보존 수준에 따른 권장 사항, association과 OMR은 각각 signed mobile 출시·OMR 활성화 때의 조건부 작업으로 구분한다.
- 대규모 workspace는 `/groups`로 내 그룹을 확인한 뒤 멤버·프로젝트·곡을 최대 6개씩 동시에 불러온다. 하위 요청은 각각 실행 후 12초가 지나면 중단한다. 그룹 단위로 먼저 끝난 내용을 보여 주고 누락 영역과 재시도를 알린다. 계정 전환·화면 이탈·재조회 시 이전 요청을 취소한다.
- 멤버 즉시 추가는 소유자가 활성·이메일 인증 계정과 역할, 공개 범위를 확인한 뒤 상대의 별도 수락 없이 처리한다. `POST /groups/{id}/ownership`은 기존 구성원에게 소유권을 이전하고 이전 소유자를 리더로 변경한다. `DELETE /groups/{id}/membership`은 소유자 외의 본인만 쓸 수 있다. 탈퇴·제외 시 해당 그룹의 미완료 할 일만 배정을 해제한다. 그룹 소유권과 역할은 같은 트랜잭션에서 다시 확인하고 변경한다. PostgreSQL에서 담당자 변경·할 일 다시 열기는 담당자 계정과 멤버십을 할 일보다 먼저 잠그고, 대기 후 권한·수정 시각·담당자를 다시 확인한다.
- 그룹 버전 생성은 잠근 ready Score의 악기·종류를 버전에 고정한다. 미기록된 과거 행은 원본으로 소급 작성하지 않고 그룹 검색에서만 현재 원본값과 출처를 제공한다. 그룹 연습 버전 검색은 멤버십·ready 악보 범위에서 `GET /groups/{id}/practice-versions`로 조회한다. Dashboard 첫 로드에는 호출하지 않고 그룹 검색의 각 페이지·조건 변경은 요약 목록 요청 하나를 쓴다. 생성 시각과 ID 기준 최근순 25개이며 마디 매핑·악보 원본·승인 XML은 개별 버전을 열 때만 읽는다.
- 공유 버전의 분류 태그는 최대 8개, 각 32자다. 앞뒤 공백·빈 항목·중복을 정리해 입력 순서대로 저장한다. 리더 이상이 생성하거나 `PUT /scores/{scoreId}/practice-versions/{versionId}/tags`에서 `expectedTagRevision`으로 태그만 수정한다. 동시 변경은 409다. 그룹 구성원은 부분 검색과 정확한 태그 필터를 함께 쓰며 그룹 전체 ready 악보에서 많이 쓰는 태그 24개를 받는다. 태그 수정은 생성 순서와 재생 설정을 보존한다.
- Android 네이티브 `stopped` 이벤트의 `audioFocusLoss`는 합주에서 해당 기기의 재합류로 처리하고 `naturalEnd`·`mediaControl`의 정지 처리를 유지한다. 기기 정지 요청의 실패는 해당 시도에서만 알린다. 방의 정지 신호 수신 확인과 실제 기기 출력의 정지 결과를 구분하고, 정지 오류로 방 전체에 새 명령을 보내지 않는다. 세션의 ready/start/stop은 서버 roster/transport acknowledgment 또는 5초 timeout 전까지 pending으로 잠가 중복 전송을 막는다. Clipboard API가 없거나 거부되면 선택 가능한 read-only 초대 URL과 재시도를 제공한다.
- 세션은 참가자별 준비 상태와 준비 인원수를 표시한다. 작은 화면은 박자·현재 마디·준비·리더 시작/정지를 먼저 두고 참가자 목록은 sheet, 시작 마디·pass·예비박은 `재생 설정`, RTT·revision은 접는 연결 정보로 분리한다. 핵심 조작은 stage 안의 일반 문서 흐름에 두며 하단 고정 overlay로 겹치지 않게 한다.
- 세션 악보는 계정과 방이 같은 동안 `박자 크게`를 거쳐도 파트·배율을 유지한다. 같은 파트를 다시 열 때 접근·원본 조회를 생략하지 않는다. 같은 연주에 재접속할 때는 수동 페이지를 유지하고 새 연주에서만 자동 추적을 다시 켠다.
- 합주 연결 정보의 시계 차이 범위는 최신 채택 표본의 중간값에서 네트워크 왕복 지연의 절반(±RTT/2)이다. 가입 확인, 시계 표본의 통신 불확실성, 기기 간 음향 지연을 구분한다. 첫 유효 표본과 재접속 측정 전에는 범위를 표시하지 않는다. 새 소켓의 초기 시계 차이는 미확정이며, 유효한 측정값 0 ms와 구분해 진행 중인 출력 보정을 보류한다. 재접속 때 서버 시작 시각이 같으면 기존 연주를 유지한다. 다른 시작 시각이나 정지를 확인하는 즉시 이전 로컬 예약을 취소하고, 새 연주는 유효한 시계 표본으로 다시 합류한다. 이 로컬 취소는 방에 정지 명령을 보내지 않는다.
- 악보 파트 선택은 `tablist`/`tab`/`tabpanel`과 roving tab index·화살표/Home/End를 사용하고, Editor의 표 모드는 native `table`/column header/row header를 사용한다. 악보 표면의 필기·매핑은 pointer capture와 현재 `pointerId`만 처리해 stylus 입력에 다른 pointer가 섞이지 않게 한다.
- PWA manifest는 고정 `id`·scope·start URL, `ko-KR`, category, 별도의 `any`/`maskable` PNG와 180px Apple touch icon을 제공한다. 다크/라이트는 폭 839px 이하의 `더보기`, 840px 이상 topbar의 44px 이상 해·달 버튼과 설정 radiogroup에서 변경하고 `data-theme`, 고정 하단 UI, `theme-color`, Capacitor SystemBars를 함께 동기화하되 native 실패는 웹 UI를 차단하지 않는다.
- 박 시각화 canvas는 재생 중 audio-clock rAF 외에도 정지 상태의 element/viewport resize와 `data-theme` 변경에 다시 그린다. backing store는 CSS box와 device pixel ratio를 따라야 한다. 기본·비활성 박 반지름은 최대 72px, 현재 일반박은 최대 79px, 현재 다운비트는 최대 82px이고 진행 track은 최대 14px이다. 현재 박은 번호·색·크기·윤곽으로 중복 부호화한다. 진행막대가 없는 원형 박 묶음은 canvas의 가로·세로 중앙에 정렬한다. 가용 폭에 모든 박이 읽을 수 있는 크기로 들어오지 않으면 원을 계속 축소하거나 자르지 않고 현재 박을 포함한 번호 window와 양쪽 생략 표시를 그린다. 기존 beats variant의 예비박 숫자는 canvas 높이의 약 62%를 쓰되 24–160px로 clamp해 recovery canvas에서도 자르지 않는다. 공용 기본 inline 모드의 예비박은 일반 박 원 없이 카운트다운을 표시하며 기본 bar의 진행 track을 유지한다. 앱의 팝업 모드는 별도 표시 계약을 따른다. 폭 599px 이하 일반 모바일 page는 `height: 100%`로 본문 가용 높이를 채우고 stage row의 `min-content` 최소 높이를 보존하며 header·원형 박·속도·박자표·controls·상태 영역을 제외한 남는 높이를 숫자 panel에 배분한다. desktop 일반 stage는 기존 내용 기반 높이를 유지한다. 폭 599px 이하는 높이 900px까지 설정을 sheet로 옮긴다. 모바일 일반 화면의 원형 박 canvas는 숫자 panel 아래 별도 row에서 `clamp(64px, 10dvh, 92px)` 높이를 쓴다. 패드 작업 공간은 재생 카드와 인라인 설정을 사용하며, 폭 1000px부터 설정을 옆 열에 배치한다. 작업 공간은 높이 640px 이하에서 BPM과 박 canvas를 나란히 놓아 재생 조작을 보존한다. fullscreen은 높이 640px 이하에서 별도 축소하고 320px 이하에서는 겹침 대신 세로 스크롤로 모든 안전 조작에 도달하게 한다. fullscreen의 재생 반응 배경은 실제 재생 중 마디당 한 번인 다운비트와 연속 예비박 상태에만 쓰는 저채도 보조 신호이고 일반박마다 바꾸지 않으며 `prefers-reduced-motion`에서는 끈다. 원·고정 진행 track·번호·텍스트를 대체하지 않는다.
- 일반 폰 메트로놈(폭 599px 이하 또는 600–839px·높이 599px 이하)은 현재 마디와 시작 대기/예비박 상태를 단일 `.performance-context` DOM으로 상단 header 왼쪽에 표시한다. 예비박에도 `마디 1 · 예비박 3`처럼 마디를 유지하고 다음 구간이 없으면 모바일 `다음: 마지막 구간`은 생략한다. 기존 개인 연습/Section 문맥은 모바일에서 숨기되 `h1`의 접근성을 유지하며 desktop/fullscreen은 기존 stage 문맥을 유지한다. 모바일 stage는 큰 박 번호 → 원형 박 → 현재 속도 숫자와 박자표 순으로 표시한다. 속도 왼쪽에는 박 단위, 오른쪽에는 박자표를 둔다. `BPM` 글자는 숨기고 화면 읽기 이름에는 속도와 박 단위를 함께 넣는다. 속도·박자 창과 첫 탭은 화면에 보인 구간을 고정한다. 예약된 박자 변경은 적용 경계에서 표시하고 소리와 시각 보정에 필요 없는 이전 연주 순서는 해제한다. 양쪽이 같은 폭인 grid로 속도 숫자의 중심을 고정하고 오른쪽 박자표와 baseline을 맞춘다. 기존 박 원 위에 `.metronome-number`를 둔다. 큰 박 숫자 영역은 테두리·둥근 모서리와 박자표 없이 번호만 중앙에 표시한다. 실제 glyph로 계산한 기존 fit 글자 크기의 80%를 적용하며 panel 크기와 배치는 유지한다. 본박 숫자는 `1..beatCount`의 최대 실측 폭을 기준으로 글꼴 크기를 고정하고 x 중심을 유지해 박마다 크기·위치가 흔들리지 않게 한다. 모바일 큰 박 숫자는 200px 상한 없이 가용 공간으로 계산한 fit 크기의 80%를 쓴다. 같은 오디오 frame source의 rAF로 현재 본박 번호를 표시하고 예비박은 팝업 카드의 countdown, 페르마타는 고정된 해당 박 번호, 무음은 `쉼`, 예약 대기에는 숫자 영역을 비워 두고 예비박이나 본박이 시작되면 표시한다. 큰 박 숫자는 테마 text 단색을 불투명도 1로 유지하고 진행도·세분박에 따른 밝기 변화를 주지 않는다. 모바일 일반·집중 화면의 숫자 영역은 z-index 1로 진행 배경(-1)과 다른 표시 콘텐츠 위에 두며 설정 dialog와 내비게이션은 기존 계층을 유지한다. 모바일 일반 메트로놈의 진행 배경은 오디오 `frame.progress`에 따라 하단 메뉴 위까지의 앱 영역을 가장 낮은 배경 레이어에서 진한 주황 `#f47a24`, opacity 0.3으로 왼쪽에서 오른쪽으로 채운다. 600–839px 가로 화면에서는 왼쪽 rail을 제외하며 메뉴는 원래 표면을 유지한다. 큰 숫자 영역에는 별도 배경 채움을 두지 않고 숫자의 일정한 밝기와 fit 계산을 유지한다. 정지·예약 대기·예비박·무음·늘임·reduced motion에서는 채움을 비우며 route 이탈·desktop·fullscreen 전환 때 장식 레이어를 제거한다. 모바일의 기존 radial 배경 반응은 끄고 원형 canvas에도 bar를 중복하지 않는다. 기본 bar·desktop/fullscreen·다른 BeatVisualizer 사용처는 기존 bar와 reduced-motion 고정 track을 유지한다. 진행 전용 `BeatVisualizer`의 `variant="progress"`를 Page 내부에 fixed로 렌더하고 활성 `.app-shell`의 `isolation: isolate` 안에서 `z-index: -1`로 앱 표면 바탕 위·모든 콘텐츠 아래에 둔다. `pointer-events: none`·`aria-hidden`으로 장식만 제공한다. 상속된 `--mobile-nav-height`만큼 bottom을 제외하며 600–839px landscape는 `--rail-width`만큼 left를 제외하고 bottom은 0으로 둔다. 내비게이션의 기존 배경은 유지한다. fullscreen은 추가 숫자 panel 없이 기존 visualizer를 사용한다.
- 모바일 상단의 보면대 버튼은 제거하고 큰 박 번호를 누르면 인앱 집중 화면을 토글한다. 집중 화면은 메뉴를 숨기므로 진행 배경의 inset을 0으로 두되 콘텐츠 아래 레이어는 유지한다. 집중 화면에는 큰 번호·원형 박·속도/박자표·재생/정지만 남기고 상단·하단 메뉴, ±5·탭·설정을 숨긴다. 다시 큰 번호를 누르거나 입력 dialog가 닫힌 상태에서 Escape로 복귀하며 오디오 재생은 유지한다. 데스크톱의 기존 fullscreen 동작은 유지한다. 모바일 일반 화면의 세부 설정은 테두리 없는 아이콘만 표시하며 44px, coarse pointer에서는 48px의 터치 영역과 `세부 설정` 접근성 이름을 유지한다. 모바일에서는 속도 숫자를 눌러 기존 20–400 입력 dialog를 열고, 박자표를 눌러 2/4·3/4·4/4·5/4·6/8·9/8·12/8의 같은 7개 선택지를 가진 dialog를 연다. 박자표 변경 시 기존 앞 박 강세를 보존하고 초과분은 제거하며 추가 박은 보통 강세로 채운다.
- 자동 대비 검증은 다크·라이트에서 primary/secondary/muted text의 background/surface/surface-raised 조합, accent의 background/surface 조합과 `--on-accent`/accent를 4.5:1 이상으로 확인한다. `--control-border`는 surface/surface-raised 대비, 비활성 박 윤곽과 고정 progress track은 인접 surface 또는 background 대비를 3:1 이상으로 유지한다. Micro 하단 내비게이션 라벨은 11px보다 작아지지 않는다.
- 폰 레이아웃의 일반 메트로놈(fullscreen 제외)은 한 줄 중앙에 `−5 → 재생/정지 → +5`를 묶고 `탭`을 오른쪽 끝에 작고 은은한 글자로 표시한다. ±5와 탭의 네모 테두리·배경은 없애되 48px 터치 영역과 키보드 focus 표시는 유지한다. 시각·키보드 DOM 순서를 같은 `−5 → 재생/정지 → +5 → 탭`으로 유지한다. 폰의 기존 stage/조작 배치와 긴 phone의 빠른 시작 마디 field는 유지한다. 예비박 토글은 모든 폭의 메인 controls에서 제거하고 공용 `settingsControls`의 세부 설정 dialog/인라인 panel에 배치하며 기존 저장 동작을 유지한다. 패드/데스크톱 작업 공간은 재생 → −5 → −1 → 탭 템포 → +1 → +5 순서로 시각 배치와 키보드 순서를 일치시키고 시작 마디는 재생 설정에 둔다. 모바일 진입 버튼은 `탭` 글자와 `탭 템포` 접근성 이름을 유지한다. 이 버튼은 BPM을 직접 바꾸지 않고 기존 버튼 줄과 같은 크기의 탭 입력판을 그 자리에 겹쳐 표시한다. 열고 닫아도 위쪽 박 숫자·원형 박·속도·박자표의 크기와 위치는 유지한다. 입력판은 전체 화면 modal이 아니며 실제 입력판 탭만 기존 탭 템포 계산에 넣는다. 첫 탭은 기준 시각이고 열기/닫기는 탭 횟수에 포함하지 않으며 매 진입 새 측정을 시작한다. 오른쪽 세로 중앙의 작은 ×는 48px touch target을 확보하고 Escape와 함께 원래 조작으로 복귀해 탭 버튼에 focus를 복원한다. 폭 840px 이상 전환 시 입력판을 닫고 데스크톱 직접 탭으로 돌아가며 fullscreen 진입 시에도 측정을 초기화한다. 데스크톱은 `탭 템포` 버튼의 직접 측정을 유지한다. 측정 첫 입력 뒤 `다시 탭`, 이후 누적 횟수를 rAF 수명으로 잠시 표시하고 같은 feedback을 별도 polite status로 알린다. coarse pointer의 256px 모바일 조작은 간격을 줄여도 `−5·재생/정지·+5·탭`·시작 마디·상태 복구 조작의 48×48px target을 축소하지 않는다. 설정의 예비박 버튼은 이름과 `켬`/`끔` 상태를 함께 보존한다. 숨겨진 빠른 시작 마디는 설정 dialog에 동일한 number field로 제공한다. 설정 dialog가 열린 동안 viewport가 바뀌어 trigger가 숨겨지면 닫을 때 새로 보이는 인라인 시작 마디로 focus를 보내고, 사용할 수 있는 인라인 조작도 없으면 page heading으로 복구한다. BPM 단계 조작은 20/400으로 clamp하고 경계 방향 버튼을 비활성화한다. 메트로놈에서 박자표를 바꾸면 기존 강세를 앞 박부터 보존하고 새 박수에 맞춰 초과분을 잘라내거나 추가 박을 보통 강세로 채운다. 강세 접근성 이름은 내부 0/1/2가 아니라 현재 무음·보통·강박과 다음 순환 상태를 알리며, 예비박은 색과 식별자·`켬`/`끔` 글자로 중복 부호화한다. 모바일 stage는 숫자 panel → 원형 박 → 속도·박자표를 세로의 일반 흐름으로 유지한다. 숫자 panel의 204/116/52px 고정 높이와 recovery의 원형 박·BPM 병렬 배치는 사용하지 않는다. 짧은 화면이나 200% 글자 확대에서는 최소 높이와 세로 스크롤로 내용·48px 조작 target이 겹치지 않게 한다. 현재 마디·대기·예비박 문맥은 상단 header에서 유지한다. 모바일 BPM 직접 입력은 원형 박 아래 속도 숫자의 button에서 열고 기존 접근성 이름을 유지한다. dialog 종료 후 이 숫자로 focus를 복원하며 `settingsControls`에는 중복 템포 버튼을 두지 않는다. desktop/fullscreen의 큰 BPM 표시와 단위·박자표 표시는 기존대로 유지한다. 입력은 `window.prompt`가 아니라 20–400 정수 dialog와 field-linked 오류를 사용하고, 200% 확대의 256×480에서도 최초 field와 focus ring을 dialog scrollport 안에 넣으며 적용·취소·닫기 모두 trigger로 focus를 복원한다. 데스크톱 보면대 모드에서는 BPM 편집, 템포맵 편집·설정·보조 문맥과 fullscreen 뒤 AppShell topbar/sidebar/bottom navigation을 `inert`/`aria-hidden`으로 포커스에서도 제외하고 설정 panel은 grid flow에서도 제거한다. 템포맵 상태가 있으면 전용 row를 두어 stretch stage와 재생 조작을 밀거나 겹치지 않게 하며, 일반 화면의 다열 grid와 카드 모서리를 상속하지 않는 `border-radius: 0` edge-to-edge 단일 열에 재생 조작을 중앙 배치한다.

### Realtime and audio

- 무음 본박(`accent = 0`)은 화면과 재생 위치만 진행한다. 독립된 분할 클릭·예비박과 구별한다. 네이티브는 가청 클릭이 없는 batch에도 종료 시각을 전달받는다. 재생 중 교체는 새 타임라인과 마디 방문 순서를 확인한 뒤 기존 예약을 바꾼다. 예비박 중 조정은 진입할 마디와 회차를 보존한다.
- 수동 출력 보정은 계정과 설치별로 선택한 출력 장치에만 적용한다. 9회 중 첫 탭을 제외하며 누락·중단·과도한 편차가 있는 측정은 저장하지 않는다. 다시 열면 측정 대상은 현재 적용한 장치다. 화면에서 장치 목록 변경을 감지하면 자동 보정으로 복귀하고 측정할 장치 이름을 다시 받는다. 다른 설치의 기록은 사용자가 확인한 후에 연결한다. 감지한 무선 장치 후보를 현재 출력으로 단정하지 않는다.

- 튜너는 단음의 가장 가까운 음 또는 선택한 실음 개방현·A4를 기준으로 안내한다. ±3센트를 조율 범위로 사용하며 무음·대기에는 바늘을 숨긴다. 고정 목표에서 반음 이상 차이가 나면 높고 낮음을 알리고 줄과 옥타브를 먼저 확인하게 한다. 실시간 화면과 별도로 화면 읽기 상태 안내는 지속된 음·방향 변화만 전달한다. 센트 편차는 바늘 끝을 넘어도 실제 값을 보존하고 일반 텍스트로도 탐색할 수 있다. 자동 모드의 기보음 표시만 실음 MIDI에 악기별 반음 수(B♭ 클라리넷·트럼펫 +2, F호른 +7, E♭ 알토 +9, B♭ 테너 +14)를 더한다. 측정 주파수·센트·A4 기준음과 고정 현 표시는 실음 기준을 유지한다. 자동 음이름은 기본 올림표와 선택 가능한 내림표를 제공하고 두 표기 모두 실음·기보음의 화면 읽기 안내에 반영한다.
- 튜너는 주기성이 약한 옥타브 후보의 RMS 진폭이 확인 중 절반 이하로 줄면 현재 레벨에서 다시 확인한다. 단음·전환 녹음의 기준과 결과는 [오디오 벤치마크](scripts/audio_quality/README.md#저음-여음옥타브-전환-검증)에 기록한다.
- 튜너의 기준음 듣기는 자동 A4 또는 선택 개방현을 현재 기준 피치로 4초간 재생한다. 마이크 허용 없이 들을 수 있고 재생 중 기존 마이크의 트랙과 검출을 함께 일시정지한다. 끝나면 활성 마이크만 복원하고, 화면 숨김·이탈 시 기준음의 오디오 그래프를 해제한다.

- WebSocket 주소는 `/ws/rooms/{roomId}`이며 첫 frame은 반드시 access token을 담은 `JOIN_ROOM`이다. 이후 `PING`/`PONG`, `REPORT_RTT`, `READY`, `CMD_START`, `CMD_STOP`, `CMD_SEEK` envelope를 사용한다.
- production room metadata·presence·분산 lock은 필수 `FMR_REDIS_URL`의 공유 Redis에 저장한다. 인스턴스별 WebSocket은 Redis pub/sub으로 transport/roster/replacement를 fan-out하며 participant presence는 heartbeat TTL로 정리한다. transport 상태는 PostgreSQL `PracticeSession`과 Redis state를 분산 lock 안에서 갱신하고 PING마다 권위 상태를 다시 전송해 pub/sub 유실을 복구한다.
- 합주방 생성은 사용자별 요청 ID로 중복을 막는다. 재생 변경은 `expectedVersion`을, 준비와 재생 응답은 각 `requestId`를 대조한다. `ROOM_ROSTER.payload.version`은 재생 버전과 독립적으로 증가하며 참가자가 없는 동안에도 보존한다. 구형 서버가 번호 없는 명단을 발행하면 새 서버는 Redis의 현재 명단을 읽는다. `JOINED.outputReports`가 참이면 기기가 `REPORT_RTT`의 `locallyCalibrated`와 `bluetooth`로 현재 출력의 보정과 무선 지정 상태를 알려 준다. 참석 정보가 만료돼도 최신 연결의 식별자는 방이 종료될 때까지 보존해 자동 재접속이 다른 기기를 밀어내지 않도록 한다.
- 합주방 WebSocket의 `?clock=4`는 해당 연결에서 네 시각 측정을 요청한다. 서버는 참가자 검증 후 PONG에 수신·송신 시각을 정수 나노초로 보낸다. 옵션이 없는 연결에서는 송신 시각 필드를 생략하고, 새 클라이언트는 구 서버의 수신 시각만으로도 계산한다. 클라이언트는 구 서버 호환 정수 `t0`로 요청을 식별하고 실제 송수신 시각은 소수점 밀리초로 보관한다.
- 입장·재접속 시 80ms 간격으로 초기 유효 표본 10개를 모아 서버 처리 시간을 뺀 왕복 시간(RTT)이 가장 짧은 표본을 선택한다. 이후 10초마다 측정하되 최신 측정에서 지연 급증을 감지하면 300ms 뒤 한 번만 다시 잰다. 최근 8회차의 최소 RTT를 기준으로 이상치를 걸러 시계 차이를 평활한다. 재측정은 이전 회차에 포함하며 다음 정규 요청 뒤에 도착하면 버린다. 현재 연결의 미응답 PING과 일치하고 시간 관계가 유효한 PONG을 받을 때마다 32초 응답 기한을 갱신한다. 지연이 급증한 표본은 기존 시계 차이와 마지막 채택 시각을 유지하고, 실제로 측정한 최신 RTT는 참가자 목록에 보고한다. 만료·중복·잘못된 응답은 기한을 연장하지 않는다.
- 수동 출력 보정값이 없는 웹 기기는 사용 가능한 최근 출력 프레임의 오디오·기기 시각 쌍으로 클릭을 예약한다. 첫 프레임이 아직 준비되지 않은 지원 브라우저는 탭이 보이고 시작까지 충분한 여유가 있을 때만 12ms 간격으로 최대 144ms 재확인하며, 120ms 사전 예약 시간과 엔진 출력 지연을 남긴다. 재합류는 진행 중인 예비박의 도착 마디 또는 고정 타임라인에서 다음에 방문할 마디의 첫 박까지 남은 시간으로 이 여유를 계산한다. 대기 중 시작 요청이 취소되면 재생을 예약하지 않는다. 수동 측정값(저장된 0ms 포함)은 대기 없이 측정 당시의 엔진 출력 지연과 함께 적용한다. 네이티브나 유효한 출력 프레임을 얻을 수 없는 기기도 엔진의 출력 지연을 사용한다.
- 웹 합주의 사전 예약 범위는 2초, 단독 연습은 120ms다. 유효한 출력 프레임으로 시작한 웹 합주는 재생 중 새 출력 프레임과 방의 시계 오프셋으로 다음 예약을 완만하게 보정한다. 시각화와 햅틱은 같은 transport 시계를 따른다. 수동 보정과 전체 타임라인을 한 번에 보내는 네이티브 엔진은 시작 시 매핑을 유지한다.
- 브라우저 클릭은 미리 만든 `AudioBuffer`와 Worker lookahead scheduler로 예약한다. Capacitor는 같은 `AudioEngine` 계약 뒤에서 전체 결정론적 클릭 타임라인을 native batch로 넘기고 iOS `AVAudioEngine`, Android Oboe low-latency stream으로 재생한다. 재생 클릭과 beat 시각화에 `setTimeout`을 사용하지 않으며, 시각화는 audio clock 기반 `requestAnimationFrame`으로 구동한다.
- 설치 앱 이외의 합주에서 현재 계정과 출력에 유효한 보정이 없을 때만 Web Audio의 `playback` 지연 설정을 요청한다. 수동 보정 0ms를 포함한 보정 적용, 독립 연습과 반주에는 `interactive`를 유지한다. 브라우저가 실제로 선택한 장치 지연은 엔진에서 읽으며 요청값을 시간 상수로 사용하지 않는다.
- `prepareAudio()`는 사용자 제스처에서 엔진을 준비하되 클릭 예약·시각화·Keep Awake·재생 상태를 시작하지 않는다. 세션의 준비 켜기·리더 시작은 이를 기다린 뒤 명령을 전송한다. 이미 진행 중인 방에 오디오 준비 없이 들어온 사용자는 `소리 켜고 합류`를 눌러 다음 마디 경계에 합류한다. stop·unmount·identity 변경으로 취소된 준비가 뒤늦게 재생을 되살리거나 새 엔진을 정지시키지 않도록 수명을 구분한다. 합주용 Web Audio 출력이 의도치 않게 `suspended`·`interrupted`가 되면 해당 기기의 예약만 취소한다. 리더도 방 전체를 중지하지 않으며 기존 합류 버튼을 눌러 같은 시작 시각의 다음 마디에 들어간다.
- 예약 대기와 예비박은 최종 재생 anchor의 마디·pass·구간·박 수를 표시한다. `MetronomePosition`/`BeatFrame`의 optional `isWaiting`은 첫 오디오 시각 전의 시작 대기를 구분하며 현재 박 강조·접근성 announcement·반응 배경을 시작하지 않는다. 이 표시 상태는 클릭 예약 시각을 바꾸지 않는다.
- 메트로놈·세션·악보는 같은 오디오 frame으로 `페르마타`, `숨 고르기`, 재진입 예비박을 구분한다. 페르마타는 지정한 박 번호를 고정하고 쉼표의 무음에만 큰 숫자 `쉼`을 표시한다. 무음·늘임 동안 진행 배경 움직임을 멈춘다. 오디오 scheduler의 자연 종료는 마지막 클릭 시각이 아니라 페르마타·쉼표를 포함한 `totalDurationSec`를 기준으로 한다.
- 네트워크 단절 중에는 이미 시작한 로컬 오디오를 중단하지 않는다. 재접속·늦은 합류는 서버 transport anchor를 받아 다음 마디 경계에서 합류한다.
- WS close `4000`(새 연결로 교체), `4400`(잘못된 요청), `4403`(그룹 접근 종료), `4404`(없는/만료된 방)는 terminal이다. `4401`에는 `JOIN_ROOM`에서 사용한 토큰을 기준으로 같은 세션의 최신 토큰을 재사용하거나 한 번 갱신한다. 갱신 중 온라인으로 복귀해도 결과를 기다리며, 연결을 종료한 뒤 도착한 이전 갱신은 폐기한다. 갱신 후 재거부는 종료하고 네트워크·인증 서버 일시 오류는 재시도한다.
- 로컬 타임라인이 자연 종료되면 리더 client가 `CMD_STOP`을 보내 서버 transport도 `stopped`로 정리한다. route/auth identity가 바뀌면 기존 예약 오디오를 즉시 중단한다.

### Mobile boundary

- 브라우저 web은 `/feelmyrythm/` 절대 base를 유지한다. Capacitor는 Vite `mobile` 모드의 상대 base와 `apps/mobile/web` 산출물을 iOS/Android에 동기화하고, REST·WS와 초대 링크는 main/sso에서 `https://bonifacio.work`, dev/local에서는 격리된 HTTPS `FMR_MOBILE_DEV_ORIGIN`을 사용한다. 세션 초대 URL은 브라우저에서 현재 origin을 보존하고 native에서는 `__FMR_MOBILE_SERVER_ORIGIN__`에 공개 `APP_BASE`와 인코딩한 room ID를 붙여 WebView localhost가 공유되지 않게 한다.
- 웹은 공용 `nativeBridge`만 호출하며 native audio, Keep Awake, app lifecycle/deep link, haptics 같은 네이티브 세부 구현을 직접 알지 않는다. Android native audio는 `mediaPlayback` foreground service와 MediaStyle stop action을 재생 수명에 맞춰 유지하고, iOS는 `.playback` audio session과 `UIBackgroundModes/audio`를 사용한다. 앱 화면을 다시 만들 때 이전 출력을 정리한다. Android는 시작·출력·종료 판정에 같은 C++ 단조 시계를 사용한다. 포커스 시간 초과는 같은 재생에만 적용하고, 웹뷰 문서 교체 때 이전 요청 뒤에 출력 정리를 예약한다. 단순한 구독 해제로 재생을 중단하지 않는다. iOS는 브리지와 재생 인스턴스를 따로 구별하며 이전 화면의 명령과 종료된 재생의 알림으로 현재 오디오를 바꾸지 않는다.
- Android 출시 준비는 명령과 직접 Gradle 경로에서 동일한 키 저장소·서명 인증서 검사를 쓴다. 산출된 AAB·APK의 서명은 업로드 키 지문 `FMR_ANDROID_CERT_SHA256`과 대조한다. 앱 링크는 기기 설치본의 `FMR_ANDROID_APP_CERT_SHA256`을 사용한다.
- 브라우저 인증은 token+user를 단일 `fmr.auth.session.v1` envelope로 원자 저장하며, refresh 결과는 시작 auth generation이 현재와 같을 때만 반영한다. refresh endpoint의 권위 있는 401만 세션을 폐기하고 network/5xx는 현재 identity와 token을 보존한 채 재시도 가능한 오류로 전달한다. `hasPassword`가 없는 구형 user envelope는 `/users/me`로 갱신한다. native refresh token은 iOS Keychain `ThisDeviceOnly` 또는 Android Keystore로 보호하고 WebView backup·평문 저장소에 남기지 않는다.
- 기기 세션은 현재 형식부터 읽는다. 구형 저장값은 현재 항목이 없을 때만 조회한다. 일시적인 읽기 실패는 저장값을 보존하고 재시도한다. 세션 형식이나 인증된 저장값의 손상이 확인되면 구형 계정으로 복귀하지 않고 로그인 정보만 정리한 뒤 다시 로그인하도록 안내한다.
- password 가입의 첫 단계는 이름+이메일만 받고 password를 저장하지 않는다. 같은 이메일로 다시 신청하면 새 링크를 발급할 때만 미확인 표시 이름을 바꾼다. 대기 중인 요청과 가입 완료 계정의 이름은 유지한다. 발급·재발급 때마다 이전 링크를 무효화하는 만료 전용 서명 토큰을 연 사용자가 새 password+확인을 제출해야만 이메일 검증, password hash 생성, access/refresh 발급을 원자적으로 완료한다. 검증 전 login과 그룹 초대를 차단하며 legacy 미검증 hash도 완료 시 반드시 덮어쓴다.
- 가입·비밀번호 재설정 도중 다른 메일을 열거나 화면을 떠나면 이전 응답으로 새 화면이나 로그인 계정을 바꾸지 않는다. 가입 완료 응답 후 기기 저장만 실패하면 완료한 메일 인증값을 재사용하지 않는다. 새 비밀번호로 일반 로그인할 경로와 일치하는 초대를 유지하고 열려 있던 다른 계정은 명시적으로 전환한다. 기존 세션을 갱신한 뒤 저장이 실패하면 해당 세션 소유자가 그대로일 때만 한 번 더 시도하고 계속 실패하면 알린다.
- SSO mode에서는 public email enrollment와 앱 DB password bootstrap/reset을 열지 않는다. 새 사용자는 중앙 관리자에서 생성하고 첫 trusted exchange에서 storage profile과 무관하게 verified·active·SSO-only 앱 row를 provision한다. 이미 연결된 row에 password/Google credential drift가 생기면 다음 exchange가 둘 다 제거하고 auth generation·refresh session을 회전한다. SSO web bootstrap은 같은 tab에서 single-flight와 auth generation 소유권을 적용하고, 저장된 atomic app session을 먼저 `/users/me`와 필요 시 refresh로 현재 edge subject 아래 검증해 재사용하며 권위 있는 401일 때만 `/auth/sso`를 다시 교환한다. 부팅 뒤 일반 API의 refresh가 401로 거부돼도 익명 app을 노출하지 않고 현재 edge identity로 blocking rebootstrap한다. 중앙 세션 확인의 network/5xx/conflict 실패는 재시도 가능한 차단 상태로 표시한다. SSO logout은 앱 refresh revoke와 local storage 정리를 먼저 기다리되 3초 bounded abort 경계를 둔 뒤 중앙 logout으로 이동한다. SSO startup은 모든 남은 password/Google credential과 그 사용자의 refresh session, revoked/expired refresh row를 멱등 정리하되 User와 도메인 FK는 삭제하지 않는다. admin inventory는 identity 없는 aggregate count만 반환한다. admin cleanup은 `confirmPurgeActiveRefreshSessions=true`를 명시해야 남은 active refresh row까지 모두 제거하며, 현재 access JWT는 만료 전까지 유효하므로 즉시 access revoke로 과장하지 않는다.
- `bonifacio.work`의 browser production은 `FMR_SSO_ENABLED=true`, 32자 이상의 앱 전용 edge secret, edge `auth_request`를 함께 사용한다. 운영 secret은 rootless host의 `cks:cks` small regular mode-0640 file을 read-only mount하고 `FMR_SSO_EDGE_SECRET_FILE`로 읽는 계약이 우선이다. Compose는 process UID 10001을 유지하고 GID만 0으로 두며, 서버는 container에서 secret이 `root:root` mode 0640이고 effective GID가 0인지 검사한다. `FMR_SSO_EDGE_SECRET`은 개발/격리 테스트 fallback이다. `/api/auth/sso`는 proxy가 덮어쓴 non-empty `Remote-User`를 immutable unique nullable `User.sso_subject`로 먼저 찾고, 미연결 기존 계정은 unique email이 정확히 일치할 때 한 번만 연결하며, SSO mode에서 둘 다 없으면 storage profile과 무관하게 verified active 앱 사용자를 만든다. subject/email이 서로 다른 row를 가리키면 409로 닫는다. 모든 bearer HTTP API와 refresh/logout, access token을 첫 frame으로 받는 모든 WebSocket은 edge가 덮어쓴 `Remote-User`가 token 사용자의 `sso_subject`와 정확히 같고 `X-Portfolio-Edge-Secret`이 설정값과 일치해야 한다. 같은 요청의 `Remote-Groups`는 최대 1024자이며 v2에서는 ordered role prefix `user`, `user,admin`, `user,admin,chief-admin` 뒤에 `portfolio-v2`, 이어 중앙 계약 순서의 app grant subset만 허용한다. non-chief는 `access-feelmyrythm`이 있어야 하고 `chief-admin`은 grant 없이 전역 접근한다. 정확한 v1 `user`, `user,developer`, `user,developer,admin`은 전환 중에만 허용하며 각각 새 user, user, chief-admin으로 매핑한다. leading/trailing/segment whitespace, empty segment, duplicate, unknown, 재정렬·계층 위반과 chief의 explicit grant는 401이다. 역할과 grant는 app token/DB에 저장하지 않고 매 요청 다시 계산한다. aggregate 운영 inventory와 credential/session cleanup은 `admin` 이상을 요구하지만 중앙 역할은 group의 owner/leader/member 도메인 권한을 우회하지 않는다. health와 명시적 public HTTP 경로만 예외다. SSO 모드에서는 local register/login/Google/email recovery/account deletion을 모두 닫고, web logout은 앱 refresh session을 폐기한 뒤 중앙 `/sso/logout`으로 이동한다. 내부 nginx는 identity, groups와 edge-secret header를 API와 WebSocket upstream 모두에 명시 전달하고 origin port는 loopback에만 둔다.
- 비밀번호 재설정 요청은 계정 존재를 숨기고 per-email cooldown을 적용한다. 만료·1회용 reset token으로 password를 바꾸면 auth generation을 증가시키고 기존 refresh session을 전부 폐기한다. 가입·재발급·reset·탈퇴 메일은 SMTP enqueue 전에 last-attempt를 commit해 전송 실패·queue overflow도 cooldown을 유지한다. SMTP I/O는 고정 worker 수와 bounded queue를 가진 비동기 delivery manager만 수행해 요청 응답을 기다리게 하지 않으며, queue full/provider 오류 로그에는 이메일·서명 URL을 남기지 않는다.
- password login은 계정 없음·비활성·미검증·Google-only 경로에도 고정 dummy bcrypt를 수행해 계정별 시간 차를 줄이고, 프로세스 전역 bounded bcrypt verifier로 CPU 동시성을 제한한다. 앱은 임의 `X-Forwarded-For`를 신뢰하지 않으므로 client IP/CAPTCHA/provider quota 같은 외부 abuse 제한은 trusted CDN/nginx/provider 경계에서 시행한다.
- 검증된 Google 이메일이 미검증 password 선점 계정과 일치하면 같은 사용자에 Google subject를 연결하고 password/refresh session을 제거하며 auth generation을 증가시킨다. 다른 Google subject 또는 별도 기존 계정과 충돌하면 409를 반환한다.
- Capacitor WebView에서는 웹 Google 로그인 SDK를 열지 않는다. dev/local에서는 이메일 인증을 사용한다. main/sso는 시스템 브라우저에 PKCE S256 요청을 보내고 콜백의 상태와 만료를 검사한다. 중앙 기기 세션을 발급한 뒤 보호된 /users/me의 사용자 일치를 확인한다. 중앙 서비스 구현 및 서명 기기 실증 이전까지 모바일 출시는 차단한다. 운영 edge의 요청별 검사와 WebSocket 인증을 유지한다.
- 설치 앱은 새 로그인과 저장된 기기 세션 재개 모두 `/users/me`의 계정 ID와 `hasPassword=false`를 확인한 뒤 연다. 민감한 콜백과 일반 초대는 분리하고 최신 초대 한 건만 메모리에서 이어간다. 로그아웃은 기기 정보 정리와 시스템 브라우저 열기 결과를 따로 표시한다. 앱으로 돌아온 것만으로 재로그인하지 않는다.
- `DELETE /api/users/me`는 `{ email, currentPassword? | googleIdToken? | accountDeleteToken? }` 중 계정 유형에 맞는 fresh proof 하나를 요구한다. Google-only 탈퇴 확인 메일 token은 purpose/email/Google subject/auth generation에 묶고 URL fragment에서 즉시 제거해 메모리에만 보관한다. 로그아웃 또는 다른 계정 상태에서는 secret 없는 login route state로 올바른 계정 전환을 안내하고, id+정규화 email이 일치한 뒤에만 메모리 proof로 삭제 modal을 재개한다. 성공·취소·대체 재인증 때 proof를 폐기한다. 성공 시 소유 그룹을 삭제하고 다른 그룹의 membership·개인 annotation/log·calibration/session credential을 제거하며 Todo assignee를 비운 뒤 동일 User id를 `Deleted user` tombstone으로 익명화한다.
- 로컬·동기 재생은 같은 power lifecycle을 사용한다. 자연 종료, 명시적 stop, unmount 중 먼저 도착한 경계가 Browser WakeLock과 native KeepAwake를 정확히 한 번 해제한다.
- AASA와 `assetlinks.json`은 release Team ID와 기기에 설치하는 Android 앱 인증서 지문으로 만든다. 업로드 키를 자동으로 대신 쓰지 않는다. 운영 게시물은 production preflight가 app identity와 session/login/settings의 좁은 경로 범위를 확인한다.
- 무음 스위치, 백그라운드/화면 꺼짐 오디오, 기기 간 ±10 ms 기준은 시뮬레이터가 아니라 실제 iOS/Android 기기와 녹음 파형으로 최종 검증한다.

### Deployment gate

- 운영 publish/deploy는 `Validate` workflow가 성공한 정확한 commit SHA에 대해서만 시작한다. publish job은 `packages:write`, RPi deploy job은 `packages:read` 최소 권한으로 분리한다.
- Validate에는 JS/Python 전체 check, protocol 생성 일치, 일반 Playwright와 전용 PWA upgrade E2E, PostgreSQL Alembic smoke가 포함되어야 한다.
- Alembic 도입 전 운영 DB는 `b881b6589baa`가 알려진 legacy table signature를 확인한 뒤 같은 PostgreSQL transaction에서 기존 table을 격리 schema로 이동하고 새 schema로 row를 변환한다. 알 수 없는 unversioned schema는 추측해 stamp하거나 덮어쓰지 않고 배포를 거부하며, CI는 실제 legacy row 보존 upgrade를 별도 PostgreSQL DB에서 검증한다.
- 운영 승인 전 `production:preflight`로 PostgreSQL Alembic head, Redis와 public health를 항상 확인한다. public app email workflow가 열린 local-auth profile만 SMTP TLS/auth를, 선택한 storage backend가 S3일 때만 CORS/staging lifecycle을 검사하며, local backend는 runtime UID의 persistent upload root 접근성을 검사한다. S3 canary와 test mail은 명시적 opt-in에서만 외부 상태를 바꾼다. Mobile association identity는 signed mobile release 승인에서만 non-skip 검증한다.
- `managed_local_sso` preflight는 SMTP를 명시적으로 skipped로 기록하고 local upload root를 검사한다. 이것은 local volume의 off-host backup 완료나 향후 선택적인 S3 이관 완료를 의미하지 않는다.
- 제한 배포기의 첫 target preflight만 `--allow-database-behind`를 사용한다. 이 모드는 비어 있거나 unversioned인 DB, unknown/divergent revision, multi-head mismatch를 거부하고 단일 current revision이 단일 target head의 정확한 조상일 때만 pending migration을 허용한다. canary가 migration phase에 진입한 뒤 수행하는 모든 preflight는 이 flag 없이 strict head 일치를 요구한다. 제한 배포기의 `--skip-association`은 web/API infrastructure bring-up만 승인하며 mobile release 승인이 아니다. mobile release 전에는 실제 signing identity의 association JSON을 공개하고 별도 non-skip preflight를 통과한다.
- server/web Dockerfile의 Python·Node·nginx·uv base와 CI/deploy PostgreSQL은 version tag와 image digest를 함께 고정한다. 운영 server는 read-only root filesystem과 `/tmp` 전용 tmpfs로 실행한다. ARM64 runtime image를 registry에 push하기 전 그 정확한 tag를 같은 read-only 경계로 실행해 server default CMD의 Alembic migration·health·non-root 상태와 nginx SPA·header·API proxy `no-store`를 통합 smoke한다.

### 계정과 편집 상태 보존

- 이전 로그인에서 시작한 요청을 다른 로그인으로 재전송하지 않는다. 동일 클라이언트가 확인한 토큰 회전만 같은 로그인으로 취급한다.
- 다른 사람이 소유한 그룹에서는 탈퇴자의 개인 필기와 연습일지를 삭제합니다. 공유 주석과 할 일은 작성자를 익명으로 표시해 보존합니다. 탈퇴자의 일지에 달린 할 일은 곡의 독립 목록으로 옮기며, 탈퇴자에게 배정된 업무의 담당자를 비웁니다. 본인이 소유한 그룹은 하위 자료와 함께 삭제됩니다.
- 일지 전용 할 일 목록과 악보 화면의 마디 메모는 같은 사본을 공유한다. 할 일이 포함되지 않은 마디 응답은 기존 할 일을 대체하지 않는다. 로컬 일지는 탭 간 쓰기를 직렬화하고 읽지 못한 원본을 덮어쓰지 않는다. 개인 일지 쓰기 중에는 새로고침·이탈 확인을 요청한다. 비로그인 신규 메모만 저장 도중 페이지가 사라지면 탭 임시 저장소를 쓸 수 있다. 일지 갱신 시각이 같은 경우 한 번만 초안으로 불러오고 자동 저장하지 않는다.
- 탭 템포, 예비박, 볼륨, 시각 보정은 `fmr.practiceDefaults.v1`로 한 번에 저장하고 기존 키는 이전 설정을 읽을 때만 사용한다.

## 합주와 계정 삭제의 상태 확인

- 합주의 `version`은 재생 명령 순서다. 악보에 고정된 템포맵 revision과 구분한다. 서버는 `expectedVersion`을 대조하고 클라이언트는 일치하는 요청 번호로만 명령 대기를 해제한다. 늦은 응답으로 과거 연주를 복원하지 않는다. 서버가 받은 연주 길이는 리더 단절 시 종료 시점을 판단하는 보조 정보다.
- 로컬 계정 삭제 전 소유·참여 그룹을 검토한다. 검토 결과에 연결된 확인 번호는 본인 인증을 대신하지 않는다. 결과를 모르면 해당 번호로 완료 여부를 조회하고 아직 처리되지 않은 요청은 무효화한다. 서버는 계정 정보나 원문 확인 번호를 응답 조회에 포함하지 않는다. 검토·처리 결과 조회·실제 삭제는 같은 계정에서 직렬화한다. SQLite에서는 삭제 직전 쓰기 권한을 확보하고 계정 상태와 인증 세대, 최신 확인 번호와 삭제 범위를 다시 읽어 이미 취소·교체된 요청이 실행되지 않게 한다.
- IndexedDB v6에서 이전 자료의 출처를 확인하지 못한 원격 행은 폐기한다. 개인 자료임을 확인했으나 형식을 읽을 수 없는 v1·v2 행은 `legacyRecovery`에 분리하고 설정에서 내보낸다.

### 인증 및 저장소 관찰 계약

직접 전송 임시 키의 정리는 재확인 기한 이후에 **시작한** 삭제가 성공해야 완료된다. 기한 전에 보낸 삭제의 응답이 늦게 도착하면 다시 확인한다. 로컬 전송의 최종 잠금 검사와 일반 파일의 단일 삭제 경로는 유지한다.

- 로컬 인증의 메일 대상 확인은 `POST /api/auth/email-link`를 사용한다. 초대 복귀는 요청별 식별자와 같은 브라우저에서 기록한 세션 경로를 대조해 한 번만 허용한다. 테스트는 합성 메일함과 임시 데이터베이스로 진행한다.
- 업로드 만료와 유예 종료 시각은 각각 전송과 완료를 거부하는 첫 시각이다. 로컬은 게시 직전 잠금을 확인하고 S3 전송은 보호 기간까지 반복 정리한다. 관리자 전용 `GET /api/operations/storage-inventory`는 집계만 공개한다. 완료 기록 보관과 기한 초과 시 회수 방법은 docs/OPERATIONS.md에 있다.

### 구형 자료와 합주 정지

- PostgreSQL 구조 변경은 Alembic이 버전을 읽기 전에 데이터베이스 내부의 트랜잭션 잠금을 받는다. 초기 버전 검사는 열과 제약을 대조한 뒤에만 변환한다. 파일 키 중복은 격리 복구 사본에서 먼저 분리한다. 별도 파트명 복구 절차와 중단 후 재개는 docs/OPERATIONS.md를 따른다.
- 합주에서 `JOINED.stopReceipts` 지원을 알린 서버에만 `REPORT_RTT.stoppedVersion`으로 적용한 정지 버전을 알린다. 명단의 같은 버전만 수신 확인으로 표시한다. 실제 스피커에서 마지막 소리가 난 시각은 별도 계측한다.
- 서버 읽기는 일반 15초, 파일 본문 60초를 기준으로 취소한다. 전송 계층에서 분류한 연결 오류일 때만 로그인 사용자의 기기 사본을 연다. 취소와 본문 해석 실패, 응답 지연은 사본을 여는 조건에서 제외한다.

## 일지 동시 편집과 운영 확인

- 개인 일지는 IndexedDB v6의 `practiceLogs`에서 `personal:<곡 ID>`별 단일 읽기·쓰기 트랜잭션으로 합친다. 구형 `fmr.practice.<곡 ID>`가 손상된 경우 덮어쓰지 않는다. 계정별 그룹 사본과 개인 원본을 분리한다. 웹은 일지·할 일 부분 수정 시 변경 전 `expectedUpdatedAt`을 보내고 서버는 잠근 행과 다르면 409를 반환한다. 웹에서 삭제 시에도 수정 시각을 대조한다. 일지는 연결된 할 일의 ID와 수정 시각을 담은 `expectedTodos`까지 대조한다.
- 할 일의 `assigneeDisplayName`에는 곡의 그룹에서 확인한 활성 단원 이름만 담는다. 오프라인 일지에는 저장 당시의 이름임을 표시한다. 일지·할 일·곡 접근 조회로 멤버십 상실 또는 곡·상위 자료 삭제를 확인하면 해당 계정과 곡의 일지 사본만 지운다. 이전 응답으로 다른 탭의 새 사본을 덮거나 지우지 않는다.
- 운영 웹과 API는 빌드한 `FMR_SOURCE_REVISION`과 일치해야 한다. 로컬 악보 저장 공간 부족은 상태 503, 업로드 507로 알린다. S3 만료 규칙은 원본을 보호하고 늦은 전송 보호 기간을 지킨다.
- 일반 사전 검사는 JSON의 범위와 `passed=true`, 종료 코드 0을 모두 요구한다. 장애 시 `--skip-association --recovery-dependencies-only`는 격리 후보 검사 준비 여부만 판정한다. `dependenciesReady=true`여도 종료 코드 2이며 공개 검증과 엄격한 DB 버전 확인을 대체하지 않는다.

## 계정 만료와 입력 보존

- 자동 갱신 401로 사용자 사본을 숨길 때 저장 전 팀 일지 초안은 같은 탭의 같은 사용자·곡에서만 복구한다. 다른 사용자 로그인이나 명시적인 종료·삭제 시 폐기한다. 갱신 세션을 기기에 기록하지 못하면 한 번 재시도하고 실패를 알린다. 이전 저장값으로 최신 메모리 세션을 되돌리지 않는다.
- 변경한 연습 기본값의 저장·폐기·이동 취소를 분리한다. 즉시 반영된 테마는 이탈 차단 대상에서 제외한다. 반주 서버 분석을 시작하기 전에 MusicXML 전체가 전송된다는 점을 알려야 하며 그룹 공개는 별도 동작이다.

## 악보 저장과 탈퇴 영향 확인

업로드 주소 요청과 원본 전송에만 취소 신호를 전달한다. 확정 요청 이후에는 저장 여부를 확인한다. 곡의 연습일지 조회에서 403·404를 받으면 현재 곡의 악보 접근과 사본을 철회한다. 기기에 쓰기만 실패한 경우 정상 조회한 연습 메모와 표식은 유지한다.

- 로컬 계정 삭제 검토에는 소유 그룹의 삭제 규모와 참여 그룹별 개인 필기·공유 주석·연습일지·분리할 할 일 수를 함께 반환한다. 필기·일지는 본인이 작성한 항목만 센다. 자신의 일지에 붙은 다른 구성원의 할 일도 보존하므로 별도 목록으로 옮기는 수에 포함한다. 검토 후 수량이 바뀌면 삭제 전 다시 확인한다.
- `corepack pnpm test:e2e:score-commit`은 로컬 격리 서버에서 원본 전송과 확정·재조회·동시 수정, 긴 이름의 PDF·XML·압축 MXL 표시와 삭제, 시험 계정 삭제와 공유 작업 보존을 검사한다. 실제 계정이나 스토리지로 돌리지 않는다.

### 화면 이동 중 로그인과 재생 조작

이메일·브라우저 Google 로그인은 로그인 화면에서 한 번에 한 방식만 허용한다. 화면을 벗어나면 해당 시도를 취소하고, 기기 저장 중 취소된 시도는 자신의 쓰기만 되돌린다. 이전 시도의 안내나 이동으로 다른 화면을 덮지 않는다. 태블릿·데스크톱에서 긴 재생 설정은 재생 조작 아래의 여분 행까지 차지할 수 있지만 재생 버튼의 기준 높이를 늘리지 않는다.

### 로컬 계정의 오프라인 재확인

연결 복귀 이벤트가 생략될 수 있다. 인증한 요청이 통신 문제로 실패하면 같은 계정에 한해 보이는 화면에서 계정 조회를 합치고 2초부터 최대 60초까지 기다린다. 원래 변경 요청은 반복하지 않는다. 취소, 다른 로그인, 정상 HTTP 거절에는 이 통신 오류 경로를 쓰지 않는다. 세션과 사본 정리는 인증 갱신 거절로 한정한다.

### 합주 예약과 이메일 단계의 일관성

웹 합주에서 보정 변화율은 출력 관측 때와 인접한 두 클릭을 예약할 때 각각 제한한다. 후자는 두 박의 악보상 간격을 기준으로 초당 8ms다. 화면 시각과 예약 취소는 동일한 예약 시각 쌍을 쓴다. 브라우저 출력 추정과 실물 기기의 도달 시차는 별도 지표로 보고한다. 로컬 인증에서 재설정 요청과 새 비밀번호 저장은 제출값이 바뀌지 않도록 응답을 기다리는 동안 해당 필드를 잠근다. 메일 단계로 이동하거나 취소할 때 초점도 함께 이동한다.

## 악보 표시와 대화상자 초점

프로젝트 악보 변경이 403으로 거절되면 곡 접근 권한을 다시 조회한다. 일반 단원은 마디 지정에서 보기로 돌아가고, 접근 자체가 거부된 경우에는 악보를 닫고 해당 곡의 악보 사본을 무효화한다. 원격 템포맵 파일을 읽은 직후와 기존 초안을 바꾸기로 확인한 시점마다 현재 계정과 곡의 편집 권한을 검사한다.

마디 위치와 곡 전체 필기는 독립적으로 사본 없음·저장 당시 비어 있음·내용 있음을 구분한다. 마디 맵이 없는 정상 응답은 해당 악보 원본과 같은 트랜잭션에서만 빈 사본으로 기록한다. 필기 저장 시각은 같은 세대의 쓰기가 전부 성공한 뒤 확정한다. 과거 사본에 저장 시각이 없으면 추정하지 않는다.

- 고정 배치의 악보에서 좌표는 페이지 너비와 높이로 각각 정규화한다. 글자·기호·메모 점의 종횡비만 표시 시 보정하고, 손글씨 경로와 마디 영역은 원래 좌표를 유지한다. 같은 위치에 다시 누르면 필기를 추가한다. 기존 내용 수정은 목록에서 선택한 항목에만 적용한다.
- 대화상자가 겹칠 때 닫힌 창의 지연된 초점 복구가 앞의 창에서 초점을 가져오지 않게 한다. 앞 창 안에 원래 버튼이 있으면 그 버튼에 복귀한다.

### Windows 브라우저 확인

`.github/workflows/windows-web.yml`은 dev의 수동 실행 전용이다. Git Bash에서 공통 인증 해석기로 local을 확인하고 Windows의 Edge와 Chrome으로 각각 일반 화면 및 서비스 워커 검사를 실행한다. `e2e/desktop.config.ts`의 `chromium`은 다른 호스트에서도 가능한 로컬 예행연습이다. 실행 기록에는 실제 호스트와 선택한 브라우저를 구분한다. 이 절차로 배포하지 않는다.
