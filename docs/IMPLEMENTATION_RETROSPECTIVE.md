# FeelMyRythm 구현 회고

함께 읽을 문서: [구현 기능 카탈로그](./FEATURES.md) · [아키텍처와 코드 읽기 가이드](./ARCHITECTURE_AND_CODE_GUIDE.md)

이 문서는 이전 `codex` 워크트리 재구축과 현재 `dev` 개발 과정에서 드러난 실패, 잘못된 가정, 설계상 위험과 그 교정을 기록한다. 완성된 기능 목록이나 신규 참여자를 위한 구조 설명이 아니라, **왜 현재 계약이 필요해졌는지**를 남기는 문서다.

## SwiftUI 앱의 사본 검증

Apple 앱 첫 화면에서 다이얼과 설정을 항상 보이게 하면서 멀리서 읽을 박 번호와 한 박의 진행이 작아졌다. 본박을 크게 표시하고 속도를 누를 때 다이얼을 여는 방식으로 바꿨다. 화면을 전환하는 도중 숫자 중심이 흔들리는 문제는 속도 크기와 위치를 같은 애니메이션 값으로 계산해 해결했다. 숫자에서 끌기를 마칠 때 탭까지 발생하던 문제는 끌기 동작을 먼저 판정해 해결했다.

곡 보관함 안에서만 보이던 재생 표시를 큰 메트로놈으로 옮겼다. 기존 재생 정보에는 실제 박 수만 있어서 점4분음표로 두 박을 세는 6/8 같은 박자표를 복원할 수 없었다. 각 박에 원래 박자표를 함께 전달하고, 곡 없이 연습할 때도 같은 구간 편집기와 재생 계산을 사용한다.

Apple 앱에서 작은 탭 버튼이 곧바로 박자를 기록해 모바일 화면에서 쓰던 넓은 입력판을 열 수 없었다. 재생·정지 버튼을 길게 누르면 버튼 줄이 입력판으로 바뀌도록 했다. 손을 뗄 때 재생 상태가 바뀌지 않게 하고 여는 동작과 첫 박을 분리했다. 길게 누른 뒤 짧게 눌러도 처음 누른 시각 사이의 간격으로 계산하고, 입력판 밖에서 손을 떼면 그 입력은 취소된다.

한 번의 빌드 성공만으로 파일 전달 상태를 판단할 수 없었다. 데스크톱 동기화가 Xcode 프로젝트 접근을 지연시켰고 빌드된 Mac 앱에는 나중에 Finder 메타데이터가 붙었다. 필요한 입력만 임시 경로에 복사해 빌드하고 실행본은 Xcode의 DerivedData에 둔다. 프로젝트에는 ZIP을 만들고 별도 위치에 다시 풀어 서명을 검사한다.

PDFKit은 문서가 해제된 상태에서도 크기가 있는 미리보기를 반환할 수 있었다. 그리는 동안 문서 수명을 유지하고 실제 페이지의 검은 표시와 흰 여백을 읽어 검증한다. 오디오 검사는 오프라인 출력과 앱 음량을 0으로 둔 엔진 실행을 분리했다. 두 기기에서 실제로 들리는 시차는 별도 측정이 필요하다.

중앙 서비스의 모바일 전용 경로는 요청에 성공해도 HTML을 반환했다. 독립 Apple 앱은 기존 중앙 로그인 세션 안에서 보호된 앱 페이지를 확인하고 앱 토큰과 사용자 프로필을 검증한다. 로그아웃도 HTML 수신만으로 성공 처리하지 않는다. 중앙 로그아웃 화면을 열고 보호된 페이지가 다시 로그인을 요구하는지 확인한다.

## 1. 기록 원칙

- 현재 코드와 테스트 링크는 **교정된 상태의 근거**다. 과거 결함의 소스 스냅샷이나 실행 로그를 보존했다는 뜻은 아니다.
- 작업 중 직접 재현된 실패와 설계 검토로 선제 발견한 위험을 구분한다. 정확한 발생 시각이나 책임 주체를 추정하지 않는다.
- 표에서 “실패했다·오류가 났다”는 직접 관찰한 실행 실패를, “가능했다·여지가 있었다”는 코드·설계 검토에서 확인한 위험을 뜻한다.
- 한 번의 대규모 E2E 실패가 곧 같은 수의 제품 결함을 뜻하지 않는다. 공통 fixture나 환경 오류가 여러 시나리오를 연쇄 실패시킬 수 있다.
- 로컬·CI에서 통과한 항목과 실제 기기·운영 환경에서만 닫을 수 있는 항목을 구분한다.

### 상태 표기

| 상태 | 의미 |
| --- | --- |
| **해결** | 현재 구현과 회귀 테스트가 교정 내용을 직접 확인한다. |
| **완화** | 자동화나 구조로 위험을 낮췄지만 특정 환경에서 재발 가능성이 남아 있다. |
| **외부 게이트** | 실기기, 실제 공급자, 운영 DB·RPi처럼 이 워크트리만으로 완료를 증명할 수 없다. |

## 2. 요약

웹 개인 맵 목록에서는 편집기와 검색 상태를 보존해 재생 후 같은 목록으로 돌아가도록 했다. 곡과 독립된 구간 연습은 기존 편집기의 마디 경계와 유효성 검사를 공유한다. 브라우저에서 두 구간의 박자표·BPM·박 수 전환과 수동 정지 및 완주 시 검색어 복원을 확인했다.

가장 큰 문제는 개별 컴포넌트의 문법 오류보다 **경계에 대한 초기 가정**이었다.

1. 웹과 모바일, DB와 객체 저장소, 현재 사용자와 이전 사용자, 현재 인증 세대와 이전 인증 세대를 같은 경계로 취급했다.
2. DB transaction 밖의 객체 삭제, 분리된 악보 설정 저장, 검증되지 않은 이메일에 password를 먼저 묶는 흐름처럼 중간 실패 시 복구가 어려운 방향이 있었다.
3. HMR 서버와 병렬 변경 중의 통과 결과를 최종 워크트리의 증거로 보기 쉬웠다.
4. SQLite·브라우저 에뮬레이션·시뮬레이터가 PostgreSQL 잠금, ARM64 이미지, 실제 오디오·모바일 정책까지 증명해 줄 것처럼 범위를 넓혀 생각할 위험이 있었다.

최종 방향은 다음 네 가지 원칙으로 정리됐다.

- 서버 권위 오류와 network failure를 분리한다.
- 두 저장 시스템을 한 transaction처럼 취급하지 말고 durable outbox와 멱등 작업으로 연결한다.
- 인증·캐시·비동기 결과에는 사용자와 generation 소유권을 명시한다.
- 검증은 변경이 멈춘 source tree와 실제 배포 artifact를 대상으로 한다.

## 2026-11-12 미커밋 변경 릴리스 검토

구간 rit./accel. 도중 마디 템포 지시의 방향을 판정할 때 서버와 코어의 부동소수점 연산 순서가 달랐다. 107→30 BPM을 11마디에 걸쳐 변화시키는 구간에서 10마디의 44 BPM accel.은 코어에서는 같은 값으로 거부하지만 서버는 43.99999999999999를 시작값으로 계산해 허용했다. 120→30 BPM, 10마디 구간의 8마디 rit. 57 BPM에서도 반대 방향의 반올림 차이가 재현됐다.

서버의 시작 BPM 계산을 코어와 같은 `(delta × beatOffset) / totalBeats` 순서로 맞췄다. 같은 두 입력을 서버와 코어의 회귀에 추가했으며 서버 회귀가 수정 전 실패하고 수정 후 통과했다. API 필드와 DB schema는 이 교정으로 바뀌지 않는다. 템포맵을 여러 언어에서 검증할 때 수식의 대수적 동일성뿐 아니라 경계 비교에 쓰는 실제 계산값도 함께 확인한다.

통합 CI에서 짧은 데스크톱 화면 두 조건이 추가로 실패했다. 1024×390에서는 여러 row를 차지하는 설정 패널이 왼쪽 stage를 늘렸고, 840×641에서는 축소 높이 경계 직후의 기본 간격이 재생 버튼을 viewport 아래로 밀었다. 전체 브라우저 검사의 가시성 조건을 그대로 두고, 작업 공간 stage 간격을 16px로 줄이며 폭 1000px 이상·높이 640px 이하의 stage row를 `min-content`로 고정하고 controls를 위쪽에 정렬했다. 대표 큰 화면만 통과한 결과로 짧은 화면 경계까지 통과했다고 판단하지 않는다.

## 3. 기획·문서·검증·인프라

| 증상 또는 문제 | 근본 원인 | 영향 | 교정 | 예방·교훈 | 현재 상태 및 근거 |
| --- | --- | --- | --- | --- | --- |
| 구현 계획은 Vercel/Cloudflare Pages와 Fly.io/Railway 후보를 가리키는데 실제 목표는 GHCR ARM64 이미지, RPi, 외부 `cksDB`였다. | 초기 제품 계획과 나중에 확정된 운영 토폴로지의 동기화가 늦었다. | 개발자가 잘못된 base path, DB 소유권, 이미지 빌드 위치와 배포 권한을 전제로 구현할 수 있었다. | 설계·구현 계획·에이전트 계약을 RPi 배포 구조로 맞추고, 운영 DB를 Compose가 생성하지 않도록 했다. | 운영 경로가 바뀌면 코드보다 먼저 단일 프로젝트 계약과 배포 문서를 갱신한다. | **해결** — [구현 계획](./IMPLEMENTATION_PLAN.md), [프로젝트 계약](../AGENTS.md), [운영 Compose](../docker-compose.prod.yml) |
| 병렬 작업 중 일부 게이트가 통과한 뒤 다른 변경이 유입됐고, 로컬 Playwright는 기존 HMR 서버를 재사용할 수 있었다. | 변경 중인 source tree와 mutable dev server를 검증 대상으로 삼았다. | 이미 통과한 결과가 최종 파일 집합을 증명하지 못했고, 후속 결함을 놓치거나 원인 분류가 어려워졌다. | 마지막에는 변경 유입을 멈추고 공유 서버를 종료한 뒤 전체 게이트를 다시 실행했다. CI는 fresh checkout과 새 서버를 사용한다. | 검증 전후 source fingerprint를 비교하고, 최종 게이트 동안에는 편집·생성·동기화를 병행하지 않는다. 로컬 `reuseExistingServer` 결과는 개발 피드백일 뿐 release proof가 아니다. | **완화** — 로컬 재사용 조건은 [Playwright 설정](../playwright.config.ts)에 남아 있고, CI fresh run은 [Validate workflow](../.github/workflows/ci.yml)가 담당한다. |
| 최종 표준 E2E가 한 차례 28개 중 19개 실패로 무너졌다. | IndexedDB fixture, StrictMode focus, 파트 탭 이동과 인증 mock 같은 공통 전제가 동시에 현행 계약에서 벗어났다. | 19개의 독립 제품 결함처럼 보였지만 일부는 한 fixture 오류의 연쇄 실패였고, 분류 없이 전체 재실행하면 진단 비용이 커졌다. | 실패를 DB bootstrap, 앱 셸 focus, 탭 키보드, 인증 mock 축으로 나눠 단일 spec에서 먼저 재현·교정한 뒤 전체 E2E를 다시 실행했다. | 대량 실패 시 가장 먼저 공통 setup·console/page error·첫 실패를 확인하고, 제품 결함과 harness 결함을 분리한다. | **해결** — [편집기 E2E](../e2e/editor.spec.ts), [반응형 E2E](../e2e/responsive.spec.ts), [악보 E2E](../e2e/scores.spec.ts), [세션 E2E](../e2e/session.spec.ts) |
| CPU 부하가 큰 병렬 build/E2E에서 timing-sensitive timeout과 flake가 섞였다. | 로컬 기본 E2E는 완전 병렬이고 OSMD/PDF 번들, Vite, 브라우저가 같은 자원을 경쟁했다. | 제품 회귀와 runner 포화를 혼동해 불필요한 코드 변경이나 무의미한 재실행을 할 수 있었다. | 의심 spec을 격리 재현하고 CI에서는 한 worker와 제한된 retry를 사용했다. IndexedDB의 promise 회수 오류는 아래의 결정론적 fixture 결함으로 별도 분류했다. | 같은 명령을 이유 없이 반복하지 말고, CPU·메모리·server log·page error를 먼저 분류한다. retry 성공만으로 제품 결함이 없다고 판단하지 않는다. | **완화** — CI의 `workers: 1`과 retry는 [Playwright 설정](../playwright.config.ts), 전체 실행은 [Validate workflow](../.github/workflows/ci.yml) 참고 |
| 배포가 성공한 Validate 실행의 정확한 commit과 결합되지 않거나, publish 전에 실제 runtime을 확인하지 못할 여지가 있었다. | workflow trigger, checkout SHA, artifact tag, 권한과 smoke가 하나의 불변 계약으로 묶이지 않았다. | 검증하지 않은 commit을 배포하거나, 실행 불가능한 ARM64 이미지를 registry에 게시할 수 있었다. | `workflow_run.head_sha`를 검증·checkout·tag·배포 인자로 고정하고, publish 전에 exact tag를 실행한다. publish/deploy 권한도 분리했다. | “같은 브랜치”가 아니라 “같은 40자 SHA와 같은 image tag”를 검증 단위로 삼는다. | **해결(구성)** / **외부 게이트(실배포)** — [배포 workflow](../.github/workflows/deploy.yml), [runtime smoke](../.github/scripts/smoke-runtime-images.sh) |
| runtime smoke의 public API base에 `/api`까지 넣어 앱의 base 계약과 이중 prefix가 될 수 있었고, 서버 root filesystem도 처음에는 쓰기 가능했다. | 환경변수 이름의 의미와 운영 hardening을 실제 container 동작으로 검사하지 않았다. | smoke가 잘못된 경로를 허용하거나 침해 시 쓰기 범위를 넓힐 수 있었다. | public base는 `/feelmyrythm`까지로 고치고, server는 read-only root와 `/tmp` tmpfs로 실행하며 실제 쓰기 성공·실패를 검사한다. | 설정 문자열뿐 아니라 container 내부의 effective mount, UID, CMD, migration, health를 확인한다. | **해결** — [runtime smoke](../.github/scripts/smoke-runtime-images.sh), [운영 Compose](../docker-compose.prod.yml), [서버 Dockerfile](../apps/server/Dockerfile) |
| E2E 종료 코드를 보존하는 zsh wrapper에서 `status`라는 읽기 전용 변수를 사용해 사후 source fingerprint 단계가 중단됐다. | shell별 예약 변수 차이를 고려하지 않은 임시 명령이었다. | Playwright 결과 자체와 별개로 “실행 후 source 불변” 증거가 한 번 누락됐다. | 다른 변수명으로 wrapper를 고쳐 사후 검사를 별도로 다시 수행했다. | 임시 검증 스크립트도 `set -Eeuo pipefail`과 shell 예약어를 고려하고, 테스트 결과와 wrapper 결과를 분리 기록한다. | **해결** — 저장소 코드 영향 없음 |
| 광범위 secret scan이 생성된 중첩 dependency까지 들어가 방대한 minified 출력을 만들었다. | 진단 scan 범위를 active source/config로 먼저 제한하지 않았다. | 실제 secret 판단에 도움이 되지 않는 노이즈가 커지고 검토 시간을 낭비했다. | 활성 소스·설정·workflow를 우선 검사하고 generated/dependency 결과는 별도 진단으로 분류했다. | zero-match 자체가 목표가 아니다. credential assignment와 공개 resource identifier, generated provenance를 먼저 분류한다. | **해결** — 저장소 파일 변경이나 실제 credential 발견 없음 |
| SQLite 단위 테스트만으로 PostgreSQL row lock·최초 insert 경합을 증명할 수 없고, x86 개발 환경만으로 ARM64 runtime을 증명할 수 없었다. | 편리한 로컬 대체 환경의 증명 범위를 실제 운영과 동일시할 위험이 있었다. | production에서만 나타나는 동시성·migration·아키텍처 오류가 남을 수 있었다. | PostgreSQL 전용 migration/경합 테스트와 실제 ARM64 image smoke를 별도 게이트로 만들었다. | substitute runtime의 통과는 smoke일 뿐이다. 운영 고유 의미가 있는 축은 같은 엔진·아키텍처로 검증한다. | **완화** — [PostgreSQL 테스트](../apps/server/tests/test_postgres_migration.py), [runtime smoke](../.github/scripts/smoke-runtime-images.sh); 실제 RPi는 외부 게이트 |

## 4. 인증·보안·오프라인·네이티브 경계

| 증상 또는 문제 | 근본 원인 | 영향 | 교정 | 예방·교훈 | 현재 상태 및 근거 |
| --- | --- | --- | --- | --- | --- |
| 테스트와 E2E fixture가 token과 user를 분리 저장하던 구형 형식 또는 `hasPassword`가 없는 user를 계속 사용했다. | 인증을 단일 atomic envelope로 바꾼 뒤 소비자와 fixture를 함께 이행하지 않았다. | 실제 앱과 다른 로그인 상태가 만들어지고, 설정·탈퇴 분기 실패가 제품 결함처럼 나타났다. | `fmr.auth.session.v1` envelope로 원자 저장하고 구형 완전한 pair만 이행한다. 불완전한 user는 `/users/me`로 보강하고 fixture도 현행 형식으로 맞췄다. | persistence schema 변경은 loader, migration, logout, 테스트 seed를 하나의 변경 집합으로 취급한다. | **해결** — [AuthProvider](../apps/web/src/lib/auth.tsx), [인증 저장소 테스트](../apps/web/src/lib/auth.test.tsx), [편집기 E2E](../e2e/editor.spec.ts) |
| 동시에 발생한 401이 refresh를 중복 호출하거나, 오래 걸린 이전 refresh가 다른 계정의 새 로그인을 덮을 수 있었다. 한때 network/5xx refresh 실패도 로그아웃으로 취급했다. | 비동기 결과에 시작 token generation의 소유권이 없었고 모든 refresh 실패를 인증 거부로 일반화했다. | token rotation 충돌, 다른 사용자로의 identity rollback, 일시적 장애에서 불필요한 세션 폐기가 가능했다. | 동일 token pair는 single-flight로 refresh하고 결과 적용 전 현재 pair를 다시 비교한다. refresh endpoint의 권위 있는 401만 세션을 지우며 network/5xx는 현재 identity를 보존한다. | 비동기 인증 결과는 “요청 시작 당시 상태”가 아니라 “완료 시점의 현재 generation”에 조건부 적용한다. | **해결** — [API client](../apps/web/src/lib/api.ts), [refresh race 테스트](../apps/web/src/lib/api.test.ts) |
| SSO web이 mount마다 기존 atomic session을 검증하지 않고 `/auth/sso`를 다시 호출해 새 refresh row를 만들었고, StrictMode replay·부팅 뒤 refresh 401·즉시 redirect logout도 별도 상태 전이로 다루지 않았다. 실패하면 사용할 수 없는 local login form으로 내려갈 수도 있었다. | 중앙 session 확인, app token 재사용, subject 전환, 일시적 provider 오류와 revoke 수명을 하나의 bootstrap 호출로 취급했다. | 새로고침·StrictMode에서 refresh session이 누적되고 열린 app의 중앙 계정 전환이 반영되지 않으며, network/5xx/409가 익명 화면처럼 보이거나 logout revoke가 navigation에 취소될 수 있었다. | 같은 tab bootstrap은 shared single-flight와 generation assertion을 사용한다. 저장된 session을 `/users/me`와 필요 시 refresh로 먼저 검증하고 권위 있는 401에만 stale storage를 지운 뒤 exchange한다. 일반 API refresh 401도 blocking rebootstrap하며 transient 실패는 session을 보존한다. SSO login route에서는 local form을 숨기고 logout은 revoke/storage cleanup 또는 3초 abort 경계 뒤 중앙으로 이동한다. | federated login은 “중앙 identity 확인 → 기존 app session 검증 → 필요할 때만 exchange” 상태 머신으로 다루고 transient failure, identity rejection, unmount/logout generation을 분리한다. | **해결(같은 tab app 경계)** / **외부 게이트(실제 edge session·다중 tab 조정)** — [AuthProvider](../apps/web/src/lib/auth.tsx), [로그인 화면](../apps/web/src/pages/LoginPage.tsx), [SSO web 테스트](../apps/web/src/lib/auth.test.tsx) |
| 가입 첫 단계에서 password를 받는 기존 방향은 공격자가 피해자 이메일을 먼저 등록해 hash를 심는 preclaim 위험이 있었다. | 이메일 소유권 검증 전 credential을 계정에 영구 결합했다. | 피해자가 메일 링크를 열어도 공격자가 정한 password가 남거나 계정 takeover로 이어질 수 있었다. | 첫 단계는 이름과 이메일만 저장하고 password/session은 만들지 않는다. 메일 소유자가 1회용 링크에서 새 password를 정할 때 기존 legacy hash를 반드시 덮어쓴다. 검증된 Google 이메일은 미검증 선점 계정을 안전하게 회수한다. | identity proof 전에 재사용 가능한 credential을 저장하지 않는다. verification completion이 credential 생성의 transaction 경계여야 한다. | **해결** — [인증 router](../apps/server/app/routers/auth.py), [preclaim 회귀 테스트](../apps/server/tests/test_auth.py) |
| 기존 PWA Service Worker의 `fmr-api` runtime cache가 인증 API 응답을 남길 수 있었다. 새 worker만 수정해도 구형 controller의 late write가 남을 수 있었다. | asset caching과 사용자별 authenticated response의 보안 경계를 구분하지 않았고, worker 교체를 best-effort cleanup으로 봤다. | 로그아웃·계정 전환 후 이전 사용자의 응답 노출 가능성이 생겼다. | React mount 전 민감 cache를 fail-closed로 삭제하고 safety generation이 표시된 worker의 제어권, 구형 worker 종료, 전환 후 재삭제를 확인한다. nginx와 새 worker는 API를 캐시하지 않는다. | cache migration은 정상 앱 안의 편의 기능이 아니라 앱 시작 전 보안 gate다. 실제 구형 worker의 late write까지 브라우저에서 재현한다. | **해결** — [PWA 보안 이행](../apps/web/src/lib/pwaCache.ts), [단위 테스트](../apps/web/src/lib/pwaCache.test.ts), [실제 worker upgrade E2E](../e2e/pwa-upgrade.pwa.ts), [nginx](../nginx/nginx.conf) |
| 원격 IndexedDB snapshot이 사용자 식별자 없이 저장될 수 있었다. | offline cache를 device 단위 데이터로 보고 인증 principal을 key의 일부로 만들지 않았다. | 한 브라우저에서 계정을 바꾸면 다른 사용자의 템포맵·악보·주석이 fallback으로 보일 수 있었다. | schema v3 원격 store를 `userId` 복합 키로 만들고, 소유자를 알 수 없는 구형 원격 row는 migration에서 폐기한다. 로그아웃 뒤에는 다른 identity가 그 partition을 읽지 못하며, 계정 삭제 때 해당 사용자 cache를 지운다. | 인증 데이터의 모든 client persistence는 key, migration, deletion API에 principal을 포함해야 한다. | **해결** — [IndexedDB schema](../apps/web/src/lib/localDb.ts), [인증 cache 정리 테스트](../apps/web/src/lib/auth.test.tsx) |
| cache fallback이 403·404·409·검증 오류·5xx까지 가려 오래된 악보를 정상처럼 보여 줄 수 있었다. | 모든 fetch 실패를 “오프라인”으로 한 묶음 처리했다. | 권한 회수, 삭제, revision 충돌, 서버 장애를 사용자에게 숨기고 오래된 데이터를 수정할 수 있었다. | `TypeError` 기반 실제 network failure에서만 현재 사용자의 snapshot을 읽기 전용으로 연다. 서버 권위 오류는 그대로 표시한다. | cache는 availability 보조 수단이며 authorization·existence·conflict의 대체 권위가 아니다. | **해결** — [악보 화면](../apps/web/src/pages/ScoresPage.tsx), [Editor 화면](../apps/web/src/pages/EditorPage.tsx), [악보 API 테스트](../apps/web/src/lib/scoreApi.test.ts) |
| Google-only 탈퇴 메일의 fragment proof가 URL에 남거나, 로그아웃·다른 계정 로그인에서 유실되거나 잘못 적용될 여지가 있었다. | 비밀값의 보관과 올바른 계정으로의 route 복구를 한 컴포넌트 state에 묶었다. | browser history·화면 공유에 token이 노출되거나 다른 identity에서 삭제 modal이 열릴 수 있었다. | fragment를 즉시 제거하고 proof는 runtime memory broker에만 둔다. JWT의 id/email은 routing hint로만 사용하며 현재 id와 정규화 email이 모두 맞을 때만 modal을 재개하고 서버가 서명·만료·generation을 최종 검증한다. | URL secret은 소비 즉시 제거하고, route state에는 secret 대신 의도만 전달한다. client-decoded claims를 권위 검증으로 사용하지 않는다. | **해결** — [탈퇴 challenge broker](../apps/web/src/lib/accountDeletionChallenge.ts), [설정 화면](../apps/web/src/pages/SettingsPage.tsx), [설정 테스트](../apps/web/src/pages/SettingsPage.test.tsx) |
| 웹용 localStorage 추상화만으로는 native refresh token 보호가 되지 않았고, JS plugin 선언만 있어도 실제 iOS/Android bridge 등록이 빠지면 조용히 실패할 수 있었다. | Capacitor를 단순 웹 래퍼로 보고 플랫폼 credential store와 native project 등록을 별도 public surface로 다루지 않았다. | refresh token이 backup 가능한 평문 WebView 저장소에 남거나 release app에서 plugin을 찾지 못할 수 있었다. | iOS Keychain `ThisDeviceOnly`, Android Keystore AES-GCM plugin을 구현하고 양쪽 native entry point에 등록했다. JS는 native에서 fallback 없이 secure plugin을 요구한다. Android backup 제외 규칙도 둔다. | native 보안 기능은 TypeScript mock 통과만으로 완료되지 않는다. Swift/Java 등록, entitlement/backup rule, archive와 재설치 동작을 함께 확인한다. | **해결(코드)** / **외부 게이트(서명 archive·실기기)** — [JS storage adapter](../apps/mobile/src/secureStorage.ts), [iOS plugin](../apps/mobile/ios/App/App/SecureStoragePlugin.swift), [Android plugin](../apps/mobile/android/app/src/main/java/work/bonifacio/feelmyrythm/SecureStoragePlugin.java), [단위 테스트](../apps/mobile/src/secureStorage.test.ts) |
| native WebView에서 browser용 Google GIS나 중앙 SSO cookie를 그대로 쓰는 방향은 popup/cookie·origin 경계를 충족하지 못했고, production SSO server는 local email login도 닫는다. | 웹과 native를 동일한 인증 실행 환경으로 간주했다. | main/dev mobile build가 중앙 identity도 local credential도 얻지 못해 로그인할 수 없다. | Google web SDK를 native에서 숨기고 local-auth tool build만 email flow를 쓴다. production mobile SSO는 system-browser session을 일회용 app credential로 교환하는 native callback/bridge 구현 전까지 release를 차단한다. | 공유 UI와 플랫폼별 identity proof를 분리한다. WebView cookie 공유나 production local login 재개를 보안 우회로 사용하지 않는다. | **외부 게이트가 아닌 미구현 출시 기능** — [인증 provider](../apps/web/src/lib/auth.tsx), [mobile 경계](../apps/mobile/README.md); web/API 운영에는 영향 없음 |

## 5. 실시간 동기화·오디오·서버 계약

### 연주 시작 마디와 클릭 예약

9마디에서 예비박을 시작한 뒤 속도를 바꾸면 단순히 다음 마디 번호를 찾는 방식으로는 앞 마디가 끼어들 수 있다. 전환은 원래의 진입 마디와 회차를 기준으로 한다. [예약 시험](../packages/audio/test/scheduler.test.ts)에서 한 마디·두 마디 예비박, 앞 구간의 다른 박자와 속도, 유효하지 않은 교체 요청 후 원래 예약 유지를 확인했다.

무음 본박도 화면 위치 계산에는 필요하다. 클릭·햅틱의 전송 여부를 별도로 두고, 네이티브의 빈 클릭 묶음에도 종료 시각을 보낸다. 웹에서는 25ms마다 단독 120ms, 합주 2초 앞까지 예약한다. [측정 도구](../scripts/audio_quality/README.md)는 화면 프레임 지연과 늦은 예약을 따로 센다. 두 기기의 실제 청취 시점은 같은 시계로 녹음한 소리로 검증해야 한다.

### 템포맵 저장과 회복

기기 맵을 연습 중에 조정하면 원본과 연결된 악보까지 바뀔 수 있어 처음 변경할 때 별도 사본을 만든다. 프로젝트 저장에서는 서버 승인본과 탭의 임시 초안을 분리했다. 같은 계정·곡과 편집 권한을 확인하고 기준 버전이 달라지면 충돌 비교를 거친다. [편집기 키보드 시험](../e2e/editor.spec.ts)에서는 375px 기본 글자와 320px 두 배 글자로 Tab·Shift+Tab을 눌러도 커서가 저장 막대에 가리지 않는 것을 Chrome과 WebKit에서 확인했다.

첫 저장 전의 초안에는 재생에 쓸 주소가 없어서 저장 이후에만 재생을 허용한다. [편집기 회귀 시험](../apps/web/src/pages/EditorPage.test.tsx)에서 충돌 직후, 내 초안을 최신 판에 맞춘 직후, 재저장 실패 직후의 오프라인 화면을 각각 확인했다. 세 경우 모두 승인한 158 BPM을 읽기 전용으로 보여 주고 편집 중인 126 BPM은 서버 판으로 기록하지 않았다.

320px에서 긴 구간 속 한 마디 도돌이표 두 개를 나란히 놓자 50% 축소 시 반복 횟수가 잘렸다. 가장 짧은 반복 구간과 글자 크기로 최소 폭을 정한 뒤 [실제 브라우저 시험](../e2e/editor.spec.ts)에서 두 배 글자와 축소를 함께 적용하고 각 횟수와 표의 구간 선택을 확인했다.

초기 합주방은 한 요청의 전체 왕복 시간을 반으로 나누어 편도 지연을 추정했다. 이때 서버가 참가 상태를 확인하는 데 40ms가 걸리면, 양방향 네트워크 지연이 같아도 시계 차이를 20ms 작게 계산한다. 네 시각을 협상한 소켓은 서버 수신·송신 시각으로 처리 시간을 제외한다. 초기 측정 뒤에는 10초마다 요청한다. 한 쪽이 6회 연속 응답을 보류하자 두 클라이언트의 누적 보정량이 16ms 벌어지는 사례가 있었다. 최신 측정에서 지연이 급증했을 때만 300ms 뒤 한 번 더 확인한다. 재시도가 회선 변경 판정을 앞당기지 않도록 최근 8개 회차마다 가장 짧은 RTT 한 개만 남긴다. 지연이 커진 표본을 모두 무응답으로 처리하면 서버가 계속 답하는 중에도 32초 뒤 재접속할 수 있었다. [연결 시험](../apps/web/src/lib/roomClient.test.ts)에서 왕복 시간이 20ms에서 200ms로 바뀔 때 같은 소켓을 유지하면서 시계 채택과 최근 지연 표시가 독립적으로 동작하는지 확인한다. 수동 출력 보정은 측정 당시의 엔진 지연 기준을 유지하며, 보정 기록이 없는 웹 기기는 최근 출력 프레임 시각을 이용한다. [설계와 계산식](./DESIGN.md#62-시계-동기-ntp-유사-ws-위에서)

서버 입력 검증과 실제 응답은 별도 경계다. 템포맵의 optional 값을 생략해 저장하더라도 응답 모델이 `null`로 복원하면 TypeScript의 엄격한 validator가 읽기를 거부한다. 현재 [schema](../apps/server/app/schemas.py)는 값이 없는 optional 필드를 저장 응답·최신본·revision 목록·특정 revision과 MusicXML 초안에서 공통으로 생략하며 `false`·`0`·빈 문자열은 보존한다.

표현 위치를 구간 경계로만 모델링하면 원하는 마디에 기호를 넣기 위해 구간을 불필요하게 나누게 된다. `measureExpressions`는 악보 마디 번호에 템포 변화 범위·페르마타의 박·쉼표를 직접 연결한다. 기존 section 설정은 기본값으로 남기되 마디 record가 있으면 그 마디의 페르마타·쉼표만 사용하며, 빈 record도 기본 표현을 해제하는 유효 데이터로 보존한다. 템포 변화의 방향 또한 고정 section BPM이 아니라 앞선 마디 지시와 구간 경계를 반영한 실제 시작 BPM으로 판단해야 한다.

페르마타·쉼표를 지원할 때는 **마지막 클릭과 재생 종료 시각이 다르다**는 경계도 필요하다. [코어 타임라인](../packages/core/src/timeline.ts)은 지정 본박의 늘임, 마디 뒤 무음 초, 실제 다음 연주 마디를 따르는 선택적 예비박을 모두 전개하고 [scheduler](../packages/audio/src/scheduler.ts)는 전체 길이까지 기다린다. 마지막 항목에는 재진입 예비박을 만들지 않는다. 쉼표는 정한 시간이 지나면 자동 재개하고, 페르마타는 해당 박 번호를 고정하며 쉼표의 무음에만 `쉼`을 표시한다. 표현을 같은 불변 revision에 저장하고 화면도 같은 오디오 frame을 사용해야 반복·동기화·표시가 서로 다른 시간을 계산하지 않는다.

동기 시작의 사용자 제스처와 서버 명령도 분리한다. [prepareAudio](../apps/web/src/lib/useMetronome.ts)는 엔진만 준비하고 클릭 예약·시각화·Keep Awake를 시작하지 않는다. [세션](../apps/web/src/pages/SessionPage.tsx)의 준비/시작 클릭은 이를 기다린 뒤 명령을 전송하고, 진행 중인 방의 미준비 사용자는 `소리 켜고 합류`로 다음 마디 경계에 들어온다. 취소된 준비의 완료가 새 재생 수명을 건드리지 않도록 stop·unmount와 소유권을 공유한다. 예약 대기와 예비박의 표시 anchor도 최종 시작 마디·pass·구간·박 수로 고정하고 optional `isWaiting`으로 첫 오디오 전의 강조·announcement·반응 배경을 억제한다. 이 표시 보정은 클릭 예약 시각을 변경하지 않으며 아래 실기기 오디오 게이트를 대신하지 않는다.

| 증상 또는 문제 | 근본 원인 | 영향 | 교정 | 예방·교훈 | 현재 상태 및 근거 |
| --- | --- | --- | --- | --- | --- |
| `stop()`의 `AudioContext.suspend()`가 끝나기 전에 빠르게 다시 시작하면 뒤늦은 suspend가 새 재생을 멈출 수 있었다. | start와 stop을 독립 비동기 호출로 보고 lifecycle 순서를 직렬화하지 않았다. | UI는 재생 중인데 소리가 없거나 첫 박이 누락되는 race가 생길 수 있었다. | 하나의 `lifecyclePromise`에 start/stop을 순서대로 연결해 in-flight suspend 후 반드시 resume하도록 했다. | platform lifecycle API는 현재 state 확인만으로 충분하지 않다. 이전 operation의 완료 순서까지 소유해야 한다. | **해결** — [WebAudio engine](../packages/audio/src/webAudioEngine.ts), [rapid restart 테스트](../packages/audio/test/webAudioEngine.test.ts) |
| 늦게 방에 들어온 client가 이미 지난 요청 마디의 경계에 click을 예약하거나 첫 박을 건너뛰는 문제가 있었다. | server start anchor가 과거가 됐을 때 “요청 마디 유지”와 “다음 안전 경계 합류”를 구분하지 않았다. | 참가자가 서로 다른 박에서 시작하거나 과거 시각을 현재 시각으로 clamp해 어긋날 수 있었다. | 현재 경계가 아직 schedulable한 경우만 유지하고, 아니면 타임라인의 다음 마디 경계에서 합류한다. | late join은 단순 seek가 아니다. 권위 anchor, 현재 clock, lookahead 허용 범위를 함께 테스트한다. | **해결** — [metronome hook](../apps/web/src/lib/useMetronome.ts), [late-join 테스트](../apps/web/src/lib/useMetronome.test.ts), [WS 통합 테스트](../apps/server/tests/test_websocket.py) |
| 방이 “현재 템포맵”만 참조하면 세션 도중 편집 후 참가자별로 다른 revision을 펼칠 수 있었다. | repertoire와 mutable latest map만 식별하고 session의 immutable input을 고정하지 않았다. | 결정론적 동기화의 전제가 깨져 같은 명령에도 다른 beat sequence가 생성될 수 있었다. | 방 생성 시 최신 revision 번호를 고정하고 exact `TempoMapRevision` row를 다시 검증해 room과 transport payload에 보존한다. | 동기화는 이벤트 스트림보다 입력 snapshot의 동일성이 먼저다. 세션 생성 이후 latest를 다시 읽지 않는다. | **해결** — [room manager](../apps/server/app/rooms.py), [room API](../apps/server/app/routers/rooms.py), [revision·late join 테스트](../apps/server/tests/test_websocket.py) |
| 템포맵이 JSON object라는 정도만 확인하면 구간 gap, 중복 id, 잘못된 accent 길이, revision/repertoire 불일치가 저장될 수 있었다. | Pydantic 필드 형식 검증과 음악 도메인의 의미 검증을 동일하게 봤다. | core에서만 뒤늦게 실패하거나 서버에 펼칠 수 없는 revision이 영구 저장될 수 있었다. | 서버 schema에 strict nested model과 semantic validator를 두고 모든 계약 branch를 422로 거부한다. | 생성 소비자 한 곳의 검증에 의존하지 말고, 영구 저장 경계에서 독립적으로 같은 불변식을 검사한다. | **해결** — [TempoMap schema](../apps/server/app/schemas.py), [malformed 계약 테스트](../apps/server/tests/test_permissions_revision.py), [core 검증](../packages/core/src/validation.ts) |
| 자연 종료는 UI의 `playing`만 내리고 browser WakeLock/native KeepAwake를 남길 수 있었고, stop·unmount와 겹치면 중복 해제도 가능했다. | 로컬/동기 재생과 종료 원인마다 power cleanup을 따로 처리했다. | 배터리 소모, 화면 꺼짐 정책 불일치, native plugin 중복 호출이 생길 수 있었다. | 공용 power lifecycle과 idempotent active flag를 두고 자연 종료·명시 stop·unmount 중 최초 경계가 정확히 한 번 해제한다. | 자원 획득과 해제는 같은 ownership token으로 묶고 모든 terminal path를 표로 테스트한다. | **해결** — [metronome hook](../apps/web/src/lib/useMetronome.ts), [power cleanup 테스트](../apps/web/src/lib/useMetronome.test.ts), [native bridge](../apps/mobile/src/nativeBridge.ts) |
| 이전에 발행한 참가자 명단이 새 명단을 덮거나 느린 한 연결이 다른 단원의 시작·정지를 늦출 수 있었다. | 시계 요청과 다른 서버의 알림이 교차하고 모든 수신자의 전송을 한 번에 기다렸다. | 준비 상태와 시작 시점이 달라질 수 있었다. | 참가자가 없어도 명단 번호를 유지하고 전송 대기를 연결별로 분리했다. | 실제 두 서버 사이에서 늦은 알림, 역할 변경, 연결 교체와 저장 장애를 검증한다. | [두 서버 시험](../apps/server/tests/test_room_cluster.py), [브라우저 수신 시험](../apps/web/src/lib/roomClient.test.ts) |
| WebSocket 인증 거부와 실제 network close를 같은 자동 재연결 대상으로 삼으면 만료 token으로 무한 재시도할 수 있었다. | close code의 의미와 auth generation별 refresh 한도를 구분하지 않았다. | 서버 부하, 배터리 소모, 잘못된 “연결 중” 상태가 지속될 수 있었다. | terminal close code를 분리하고 4401은 현재 auth generation에서 한 번만 refresh한다. 실제 network close만 backoff 재연결한다. | 재연결 정책은 transport error가 아니라 protocol semantic에 따라 결정한다. | **해결** — [room client](../apps/web/src/lib/roomClient.ts), [room client 테스트](../apps/web/src/lib/roomClient.test.ts), [WS 서버](../apps/server/app/ws.py) |

## 6. 악보·비동기 상태·객체 저장소

표시용 파일명을 객체 키로 사용하면 다중 바이트 이름은 저장소의 한 칸 길이를 넘을 수 있었다. 긴 이름을 앞에서 자르면 MusicXML 확장자도 잃었다. 표시 이름과 키를 분리하고 구형 XML은 서명과 문서 형식까지 대조했다. [파일 경계 시험](../apps/server/tests/test_score_upload_boundaries.py)에서 한글·이모지·확장자 경계와 실제 파일 바이트 제한을 확인했다. 서버의 쓰기와 XML 처리가 이벤트 루프에서 분리되는지도 검사한다. 합주 중 지연 시간은 부하를 재현해 별도로 측정해야 한다.

스크롤 입력을 처리할 때 화면의 대상이 이미 바뀐 경우가 있었다. 667×320 WebKit에서 악보 위로 휠을 움직였지만 이벤트는 다음 마디 버튼에 전달됐다. [악보 열람 위치 시험](../apps/web/src/lib/scoreViewport.test.ts)은 이동 전 포인터와 실제 스크롤 위치를 대조하고 도구의 가로 스크롤을 구별한다. [두 쪽 연주 시험](../e2e/page-follow.spec.ts)으로 각 브라우저의 현재 마디와 복귀 버튼을 확인한다.

마디 영역과 반주 승인본은 각각 검토한 시점에 맞춰 저장한다. 다른 사용자가 먼저 마디 맵이나 템포맵을 바꾼 경우 다시 확인한다. 원래 음 길이와 마디 끝 교정 사이에서 바꿀 때는 별도 승인본을 두어 이미 공유한 연습 버전의 반주를 보존한다.

편집기를 열 수 있다는 것만으로 구간별 연습 경로가 완성되지는 않는다. [Editor](../apps/web/src/pages/EditorPage.tsx)는 새 원격 곡의 access role과 빈 revision 이력을 확인한 뒤 owner/leader의 첫 초안을 만들고 member는 읽기 전용으로 연다. `source=local`과 명시적인 재생 map ID는 로그인 여부 때문에 로컬 대상이 원격 곡으로 해석되거나 다른 맵으로 바뀌는 것을 막는다. 저장 후 재생·악보 복귀를 제공하고 로컬 PDF·이미지도 맵 선택 또는 첫 구간 편집으로 연결한다.

[ScoresPage](../apps/web/src/pages/ScoresPage.tsx)는 독립 재생과 세션의 외부 transport를 구분한다. 세션 안에서 파트보를 열 때 route를 유지하고 방의 고정 revision·position·frame source를 받으므로 악보 전환이 별도 재생 엔진이나 최신 맵 로딩을 만들지 않는다. 악보의 마디 탐색은 화면만 움직이며 세션 시작·정지는 리더 조작에 남는다.

| 증상 또는 문제 | 근본 원인 | 영향 | 교정 | 예방·교훈 | 현재 상태 및 근거 |
| --- | --- | --- | --- | --- | --- |
| 선택한 악보나 repertoire가 바뀌는 동안 이전 요청이 늦게 완료되면 새 화면에 이전 데이터가 잠시 노출될 수 있었다. | 비동기 결과를 dependency별 요청 소유권 없이 공용 state에 반영했다. | 잘못된 파트·권한·악보를 표시하거나 후속 편집의 기준을 오염시킬 수 있었다. | dependency/reload마다 request key를 만들고 cleanup 시 이전 결과 소유권을 abort flag로 무효화한다. 현재 key와 같은 결과만 노출한다. | 모든 async loader에는 resource identity 또는 generation을 두고 로딩 전환 시 이전 data를 명시적으로 숨긴다. | **해결** — [useAsync](../apps/web/src/lib/useAsync.ts), [stale response 테스트](../apps/web/src/lib/useAsync.test.tsx) |
| IndexedDB v3 cache를 seed하는 E2E helper가 앱 migration 전에 DB를 열어 `remoteTempoMaps` store가 없는 `NotFoundError`를 냈고 evaluate promise가 회수됐다. | test가 production bootstrap과 별개로 내부 store 존재를 가정했다. | 편집기뿐 아니라 같은 browser context의 후속 시나리오까지 연쇄 실패했다. | 앱을 먼저 열어 실제 schema upgrade를 완료한 뒤 current store에 seed하고 transaction 완료를 기다리도록 fixture를 고쳤다. | migration 테스트는 object store를 흉내 내지 말고 실제 앱 bootstrap 또는 공유된 public migration 경로를 사용한다. | **해결** — [IndexedDB schema](../apps/web/src/lib/localDb.ts), [편집기 E2E seed](../e2e/editor.spec.ts) |
| 확대된 악보에서 pointer 좌표를 viewport나 보이는 이미지 기준으로 저장하면 zoom 전후 annotation과 마디 영역이 이동했다. | 좌표의 기준 surface가 계약으로 고정되지 않았다. | 필기, 마디 하이라이트, 파트 전환 재투영이 서로 다른 위치를 가리킬 수 있었다. | score page surface의 bounding rect 기준 0–1 좌표로 clamp해 저장하고 렌더링도 같은 surface를 사용한다. | 좌표 데이터는 화면 pixel이 아니라 어떤 공간의 정규화 값인지 schema·UI·테스트에 함께 명시한다. | **해결** — [악보 화면](../apps/web/src/pages/ScoresPage.tsx), [악보 E2E](../e2e/scores.spec.ts), [UI 설계](./UI_DESIGN.md) |
| Score metadata와 MeasureMap을 별도 요청으로 저장하면 하나만 성공할 수 있었고, 최초 map 생성 경합은 map row 자체를 잠글 수 없었다. | 화면의 한 번의 “정보 저장”을 두 DB transaction으로 나눴고 존재하지 않는 child row lock을 기대했다. | instrument/offset/map이 서로 다른 revision을 나타내거나 concurrent insert가 500/중복으로 끝날 수 있었다. | `/scores/{id}/settings`에서 expected map revision을 검사하고 metadata와 map을 한 transaction으로 저장한다. 최초 생성도 parent Score row를 잠그며 충돌은 409다. | UI action이 원자적이어야 한다면 API도 같은 aggregate boundary를 가져야 한다. 없는 row의 경합은 안정된 parent lock으로 직렬화한다. | **해결** — [악보 settings API](../apps/server/app/routers/scores.py), [client API 테스트](../apps/web/src/lib/scoreApi.test.ts), [PostgreSQL 경합 테스트](../apps/server/tests/test_postgres_migration.py) |
| DB row 삭제 전에 객체 저장소 파일을 먼저 지우는 방향은 DB commit 실패 시 살아 있는 Score가 없는 파일을 참조하게 만들었다. | 서로 다른 transaction system을 synchronous 순서만으로 원자화하려 했다. | 사용자 데이터가 복구 불가능하게 사라지고 재시도할 durable 기록도 남지 않는다. | DB transaction에서 관계형 row 삭제와 객체 key outbox를 함께 commit한 뒤 lease worker가 멱등 delete한다. 실패는 backoff 재시도하고 delete 후 ack 전 crash도 lease 만료 후 회수한다. | 외부 부작용은 DB commit 이전에 실행하지 않는다. at-least-once worker를 전제로 외부 연산을 멱등하게 만든다. | **해결** — [storage lifecycle](../apps/server/app/storage_lifecycle.py), [commit 실패·lease 테스트](../apps/server/tests/test_storage_lifecycle.py) |
| local 악보 저장을 곧바로 “S3 전의 임시 상태”로 표시하고 Compose-managed volume에 두면, 불필요한 provider 작업을 필수처럼 보이게 하면서 `down -v`가 파일 수명까지 소유할 수 있었다. | storage backend 선택, DB 파일 metadata, container lifecycle, off-host backup을 하나의 운영 완료 조건으로 묶었다. | 단일 서버 요구보다 복잡한 S3 이관을 서두르거나 운영 명령으로 업로드 파일을 잃을 수 있었다. | 현재 단일 서버는 사전 생성 external named volume을 사용하고 DB에는 상대 object key만 유지한다. S3는 다중 서버·off-host object storage 필요 시 선택하며 backup은 별도의 데이터 보존 결정으로 표시한다. | DB에는 host/container 경로를 저장하지 않는다. persistence, high availability, disaster recovery를 서로 다른 운영 축으로 판단한다. | **해결(구성·계약)** / **외부 게이트(선택한 보존 수준)** — [운영 Compose](../docker-compose.prod.yml), [Score 모델](../apps/server/app/models.py), [운영 절차](./OPERATIONS.md) |
| presigned upload를 final key에 바로 쓰고 Score를 즉시 보이게 하면 client가 complete하지 않거나 늦은 PUT이 도착할 때 반쪽 데이터가 남았다. | upload capability, 객체 존재, DB 가시성을 하나의 단계로 간주했다. | 목록에 다운로드 불가능한 악보가 보이거나 삭제 뒤 같은 URL로 객체가 되살아날 수 있었다. | 고유 staging key와 숨겨진 pending Score를 만들고, complete에서 잠근 row를 기준으로 staging→final promote 후 `ready`와 staging cleanup outbox를 commit한다. 만료 reaper와 late-write guard가 잔여물을 회수한다. | 외부 upload는 prepare/upload/finalize 상태 머신이어야 하며 final namespace를 capability target으로 직접 노출하지 않는다. | **해결** — [score upload API](../apps/server/app/routers/scores.py), [object storage](../apps/server/app/storage.py), [upload·reaper 테스트](../apps/server/tests/test_scores_logs_musicxml.py), [lifecycle 테스트](../apps/server/tests/test_storage_lifecycle.py) |
| 원격 악보 cache snapshot에서 MXL을 이미 정규화한 뒤 metadata만 바뀌어도 다시 unzip하려는 경로가 있었다. | blob의 실제 normalized content와 원래 filename/content type metadata를 동일한 신호로 사용했다. | offline 복원에서 정상 MusicXML을 손상된 압축 파일처럼 처리할 수 있었다. | snapshot에 정규화된 blob 의미를 유지하고 metadata 변경만으로 재압축 해제하지 않도록 했다. | 파생 artifact에는 원본 형식과 현재 payload 형식을 별도 필드로 표현한다. | **해결** — [악보 화면 테스트](../apps/web/src/pages/ScoresPage.test.ts), [MusicXML helper](../apps/web/src/lib/musicxml.ts) |

압축 이중주에서 ‘반주 중 메트로놈 클릭’을 끈 설정을 개인 버전으로 저장해 새로 고친 뒤 열었다. Chromium에서 두 예비박의 간격은 0.250초였고 첫 피아노 음은 첫 예비박 뒤 0.500초에 시작했다. 4마디 끝까지 음표 8개가 울렸고 본박 클릭은 0개였다. 피아노 선택을 해제하니 같은 악보에서 본박 클릭이 다시 들렸다. 별도 리더·단원 계정에서 PDF 반주 버전의 클릭 끔 설정과 공유 해제 뒤 클릭만 남는 상태를 확인했다.

### 공개 성악곡의 PDF 인식 측정

2026-12-04에 OpenScore Lieder의 Louise Reichardt *Frühlingslied* (lc5067312)와 Clara Schumann *Ich stand in dunklen Träumen* (lc5133602) 원본 MXL을 사용했다. Verovio 6.4.1에서 A4, 배율 55%, 자동 줄바꿈으로 각각 1쪽과 2쪽을 조판하고 Chromium으로 출력한 PDF를 Audiveris 5.11.0으로 읽었다. 측정 원본은 고정된 [OpenScore Lieder 판본](https://github.com/OpenScore/Lieder/tree/38c5db510224d9facdc4b08d741fc788cfb58ea8)이다.

| 곡 | 원본 음표 | 인식 음표 | 시작 시점·음높이 일치 | 길이까지 일치 | 피아노 시작 시점·음높이 일치 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Frühlingslied | 293 | 292 | 291 | 290 | 221 / 221 |
| Ich stand in dunklen Träumen | 935 | 931 | 898 | 893 | 817 / 849 |

파트와 인쇄 마디 번호를 맞추고 첫 번호를 0으로 정규화했다. 같은 마디 안에서 4분음표 단위의 시작점과 실제 음높이가 맞는 음을 중복 횟수까지 비교했다. 길이 비교에는 같은 조건에 음의 기보 길이까지 더했다. 두 번째 곡은 인식본의 성악 파트에서 26번째 마디가 빠졌다. 더 온전한 피아노의 마디 번호와 대조하여 총 37마디와 원본 PDF의 마디 영역 37개를 유지했다. 음표 비교 수치는 인식 직후 XML 기준이다. 촬영·손필기·다른 조판 조건과 합성음의 표현 품질은 이 두 곡의 수치로 평가할 수 없다. [OMR 평가 연구](https://doi.org/10.1007/s10032-024-00485-8)

#### 실제 오독 한 음을 교정해 다시 연주한 결과

같은 곡으로 앱 안의 **한 음의 기보음 교정**도 검증했다. 리더가 악보 순서 12마디(인쇄 번호 11), 성악 1성부·1보표에서 시작 위치 2.5의 D5를 C5로 바꿨다. 390px Chromium에서 마디 처음 네 음은 B♭4·G4·D5·C5였고, 미리듣기와 공유 후 단원 재생에서는 세 번째 음만 C5가 됐다. 그 음이 들어오는 시점은 같았다. 오디오 출력의 목표 주파수 에너지는 교정 전 D5가 C5의 21.8배, 미리듣기와 단원 재생에서 C5가 각각 D5의 22.0배, 22.4배였다. 미리듣기 중 서버 쓰기 0회, 명시적 공유 1회를 확인했다. 두 MusicXML의 요소·속성·텍스트를 대조해 이 음의 음이름만 바뀐 것을 확인했다. 원본 PDF의 바이트와 교정 전 그룹 버전에 보관된 인식 XML은 그대로였다.

같은 *Frühlingslied* PDF의 12번째 마디에서 성악 파트의 4분음표 기준 2.5 위치를 비교했다. 원본 MusicXML은 C5, Audiveris XML은 D5였다. Chromium의 리더 계정에서 **원본 음 길이 → 원본 MusicXML 다운로드**로 인식본을 받아 해당 음만 C5로 고치고 **교정한 반주 파일 선택**으로 미리 들었다. Web Audio에 예약된 주파수는 D5의 587.33 Hz에서 C5의 523.25 Hz로 바뀌었고, 같은 마디의 시작점에서 그 음까지의 간격은 유지됐다. 메트로놈 클릭을 끈 브라우저 출력에서 해당 음의 시작 후 60–140ms 구간을 보면, 교정 전에는 D5 성분의 에너지가 C5의 21.8배였고 교정 후 미리듣기에서는 C5가 D5의 21.7배였다.

격리된 서버의 두 계정으로 확인한 결과, 다운로드와 개인 미리듣기 동안 악보에 대한 쓰기 요청은 0회였고 명시적으로 공유했을 때 반주 파일 교체 요청이 한 번 발생했다. 이어서 단원 계정도 교정한 C5를 연주했다. 단원의 비공개 초안 요청은 403이었고 원본 PDF 바이트와 기존 그룹 연습 버전에 저장한 승인 XML은 유지됐다. 이 시험은 기존 Audiveris 인식 결과 한 건에 대한 것으로, 외부 편집기의 조작과 실제 스피커 출력은 측정 대상에서 제외했다.

#### 같은 악보를 이미지 PDF로 다시 인식한 결과

피아노 정밀도는 인식한 음표 중 원본과 맞은 비율이고, 재현율은 원본 음표 중 인식기가 되찾은 비율이다. 여섯 입력 모두 마디 번호·페이지가 맞고 인식 영역이 원본 오선 마디의 중심을 포함했다. 같은 100 dpi에서도 *Frühlingslied*는 원본 피아노 음표의 57.92%, *Ich stand in dunklen Träumen*은 93.17%를 되찾았다.

| 곡 | 이미지 PDF 조건 | 중심을 포함한 마디 / 원본 | 영역 겹침 중앙값 | 일치음 / 인식음 / 원본음 | 정밀도 / 재현율 | 길이까지 일치한 음 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Frühlingslied | 300 dpi | 19 / 19 | 0.9185 | 221 / 221 / 221 | 100.00% / 100.00% | 221 |
| Frühlingslied | 100 dpi | 19 / 19 | 0.9111 | 128 / 201 / 221 | 63.68% / 57.92% | 125 |
| Frühlingslied | 300 dpi, 기울기·저대비 | 19 / 19 | 0.8630 | 221 / 221 / 221 | 100.00% / 100.00% | 221 |
| Ich stand in dunklen Träumen | 300 dpi | 37 / 37 | 0.9229 | 824 / 850 / 849 | 96.94% / 97.06% | 822 |
| Ich stand in dunklen Träumen | 100 dpi | 37 / 37 | 0.9153 | 791 / 838 / 849 | 94.39% / 93.17% | 784 |
| Ich stand in dunklen Träumen | 300 dpi, 기울기·저대비 | 37 / 37 | 0.8695 | 799 / 851 / 849 | 93.89% / 94.11% | 784 |

**재현 절차**

1. 고정 판본에서 MXL의 `META-INF/container.xml`이 가리키는 MusicXML을 연다. 각 곡의 원본 `Piano` 파트가 비교 기준이다. 기준 반주를 들어 볼 때도 이 파일에서 피아노만 선택한다. 점수 계산에는 녹음 대신 기보된 음표를 사용했다. [Reichardt 원본 MXL](https://github.com/OpenScore/Lieder/blob/38c5db510224d9facdc4b08d741fc788cfb58ea8/scores/Reichardt%2C_Louise/12_Deutsche_und_Itali%C3%A4nische_Romantische_Ges%C3%A4nge/01_Fr%C3%BChlingslied/lc5067312.mxl) · [Schumann 원본 MXL](https://github.com/OpenScore/Lieder/blob/38c5db510224d9facdc4b08d741fc788cfb58ea8/scores/Schumann%2C_Clara/6_Lieder%2C_Op.13/1_Ich_stand_in_dunklen_Tr%C3%A4umen/lc5133602.mxl)
2. Verovio 6.4.1에서 `pageWidth=2100`, `pageHeight=2970`, `scale=55`, `breaks=auto`, `adjustPageHeight=false`, `svgViewBox=true`, 머리말·꼬리말 없음으로 조판한다. SVG를 페이지당 하나씩 210 × 296.8 mm로 놓고 Chromium으로 여백 없는 A4 PDF를 인쇄한다. Poppler 26.04.0의 `pdftoppm -gray -r 300 -png`와 `-r 100`으로 각 페이지를 이미지로 만든다. 각각 2479 × 3508, 827 × 1170픽셀이다. 세 번째 조건은 300 dpi 이미지를 중심 기준 반시계 1.2° 회전하고 원래 크기로 유지한다. Pillow의 bicubic 보간과 흰색 채우기를 사용한 뒤 회색값 `v`를 `round(75 + v × 160 / 255)`로 바꾼다. 각 이미지를 손실 없이 원래 PDF의 전체 페이지에 한 장씩 배치한다.
3. macOS ARM64에서 Audiveris 5.11.0에 `JAVA_TOOL_OPTIONS=-Djava.awt.headless=true`를 주고 같은 세 입력을 곡마다 앱의 `AudiverisProcessor`로 처리한다. 마디의 기준 사각형은 조판 SVG의 각 `g.measure` 안에서 성악·피아노 오선 15줄이 차지하는 범위다. 페이지 크기로 정규화하고 회전본에는 기준 사각형의 네 모서리에도 같은 회전을 적용한 뒤 바깥 사각형을 취한다. 인식된 같은 번호·페이지의 사각형이 기준 중심을 포함하는지 센다. 영역 겹침은 두 사각형의 교집합 면적을 합집합 면적으로 나눈 값(IoU)이다.
4. 각 피아노 파트의 첫 마디 번호를 0으로 맞춘다. 원본과 인식본의 **마디 번호·4분음표 단위의 시작 시점·실제 MIDI 음높이**가 모두 같은 음을 중복 횟수까지 일치로 센다. 시작 시점은 각 파트의 divisions, 화음, backup, forward를 반영해 분수로 비교한다. 쉼표와 길이가 없는 꾸밈음은 제외하고 붙임줄의 후속음은 기보된 음으로 센다. 마지막 열은 기보 길이까지 같은 경우만 센다.

클라라 슈만의 300 dpi 인식본은 4마디의 한 음을 마디 시작 후 1.2박에서 1.25박으로 옮기는 등 피아노 5개 마디에서 원본과 달랐고, 마디 끝을 넘는 음에 대한 검토 항목은 0건이었다. 기울기·저대비 조건에서도 피아노 10개 마디가 달랐고 해당 검토 항목은 0건이었다. 이 수치는 같은 조판을 래스터화한 결과다. 광원·종이 휨·촬영 흔들림이 있는 실물 악보의 인식률이나 파일을 거절할 해상도 기준은 이 실험에서 정할 수 없다.

#### 손으로 필사한 악보 한 쪽

CVC-MUSCIMA의 필사자 01, 악보 10에 해당하는 3487×1710 이진 스캔과 같은 페이지의 MUSCIMA++ v2 수작업 주석을 사용했다. 흰 종이에 검은 기보가 되도록 픽셀 밝기만 뒤집고 좌표와 해상도를 보존했다. 정답에는 오선 6개와 음표머리 240개가 있다. [스캔 원자료](https://pages.cvc.uab.es/cvcmuscima/index_database.html) · [주석 데이터와 논문](https://ufal.mff.cuni.cz/muscima)

macOS의 Audiveris 5.11.0은 3개 단의 6개 오선을 찾고 14.43초에 14마디의 MusicXML 파일을 썼다. 이후 프로세스가 종료되지 않아 시험 제한 230초에 중단했다. 아래 수치는 디스크에 남은 파일을 별도로 분석한 결과다. 앱의 백그라운드 작업 성공이나 반주 승인은 검증되지 않았다. 음높이가 있는 음표는 51개였다. 첫째 단의 2·6마디에 수작업 주석으로 표시된 채운 음표머리는 각각 4개와 17개였는데, 출력 파일의 해당 마디에는 음높이가 있는 음표가 하나도 없었다. 인식된 음표머리의 중심과 수작업 주석의 중심이 오선 간격 절반(14.5픽셀) 이내인 일대일 대응은 240개 중 38개였다. 이 수치는 그림에서의 위치 일치만 측정한다. 음높이·길이·재생 시점의 정확도는 이 비교로 알 수 없다. 이 페이지에서 내보낸 파일을 반주로 쓰려면 원본과 대조해 누락된 음을 교정해야 한다. [비교에 사용한 공식 주석 파일](https://github.com/OMR-Research/muscima-pp/blob/9a1aa68d0ebd1169aad06621524139b944378be8/v2.0/data/annotations/CVC-MUSCIMA_W-01_N-10_D-ideal.xml) 원본 이미지와 수작업 주석은 저장소에 복제하지 않았다.

같은 입력으로 종료 문제를 다시 측정했다. 기본 실행은 21.25초에 파일을 만들었고 46.45초의 JVM 스레드 기록에서 AWT 종료 대기와 Java 가상 머신 종료 대기를 확인했다. 150초에도 종료되지 않아 중단했다. 자식 JVM에 `-Djava.awt.headless=true`를 주었을 때 18.20초에 종료 코드 0을 받았다. 두 파일 모두 14마디·음높이가 있는 음표 51개였고 2·6마디의 누락은 같았다. [Audiveris 5.11.0 배치 종료 처리](https://github.com/Audiveris/audiveris/blob/5.11.0/app/src/main/java/org/audiveris/omr/Main.java) · [Audiveris 배치 실행 문서](https://audiveris.github.io/audiveris/_pages/guides/advanced/cli/)

390px Chromium에서 실제 손글씨 파일과 로컬 서버를 사용했다. 첫 작업의 제한 시간을 10초로 줄여 새로고침·중복 요청 뒤 같은 작업의 실패를 확인했다. 수동 매핑으로 이동하고 다른 MXL을 미리 듣는 동안 저장 요청은 0회였고 단원의 기존 승인본은 유지됐다. 90초 제한으로 다시 요청하니 작업이 성공했다. 페이지를 새로고침해 14개 영역을 다시 미리 봤고, 리더가 저장하거나 승인하기 전에는 마디 맵과 공유 반주에 쓰기 요청이 발생하지 않았다. 같은 성공 작업의 2마디는 4/4 기준에 비해 4분음표 두 개 길이의 쉼표만 있었고 6마디는 음표와 쉼표가 모두 비었다. 390px 화면에서 각 버튼을 누르면 해당 초안 영역이 보이고 악보 표면으로 초점이 이동했다. 마디 영역은 추정값이어서 실제 필사 마디선과의 일치 여부는 사람이 대조한다.

#### 실제 휴대전화 사진과 원본 악보 대조

Dvořák 현악 4중주 10번의 제1바이올린 첫 페이지를 촬영한 iPhone 16 사진 두 장(8064×6048, EXIF 방향 6)을 원본 MusicXML에 대조했다. 원본 입력은 Audiveris 5.11.0의 2천만 픽셀 한도를 넘었다. 앱이 첫 컬러 프레임을 긴 변 3,000px로 줄인 뒤 같은 엔진에서 아래 결과를 얻었다. 두 사진의 정답은 23마디·음표 143개·쉼표 15개다. [촬영자 설명 및 같은 인쇄물의 사진·PDF·MusicXML](https://huggingface.co/datasets/gregology/sheet-music-scanner-eval)

| 앱 입력 | 검토할 첫 악장 | 같은 마디·시작 박·음높이·음가의 음 | 음높이·음가 순서의 최소 편집 횟수 | 처리 시간 |
| --- | --- | ---: | ---: | ---: |
| 정면 사진 | 23마디, 140음, 쉼표 16개 | 132/143 | 6 | 21.35초 |
| 경사 사진 | 16마디, 90음, 쉼표 10개 | 2/143 | 76 | 15.03초 |

정면 사진을 390px 브라우저에서 열어 23마디를 저장하고 인식한 바이올린 파트를 공유했다. 다른 단원이 같은 악보에서 해당 파트를 골라 연주할 때 브라우저에서 음을 예약하는 것을 확인했다. 단원이 내려받은 JPEG는 원본 9,504,208바이트와 해시가 같았다. 경사 사진에서는 엔진이 한 쪽을 두 악장으로 나눠 첫 악장 이후 음이 빠졌다. 마디 경계 하나가 잘못되면 뒤의 음들도 위 표의 위치 일치 조건을 충족하지 못할 수 있다.

별도의 탐색에서 경사 사진의 네 종이 모서리를 사람이 지정해 바로잡으니 한 파일에 21마디·142음이 나왔다. 같은 마디·시점·음높이·음가까지 일치한 음은 38/143이었다. 이 탐색은 서로 다른 이미지 리사이저의 결과를 혼합하지 않도록 같은 방향 보정본을 기준으로 비교했다.

**베토벤 비올라 첫 쪽.** 같은 촬영자가 인쇄한 다른 곡인 현악 4중주 Op.18 No.3의 비올라보를 대조했다. Greg Clarke의 `p2-flat-01.jpg`, `p2-angle-01.jpg`의 정답은 자료 목록의 `p.musicxml`이며, 촬영자가 인쇄한 PDF는 `p2.pdf`다. 사진 두 장은 iPhone 16으로 찍은 8064×6048 JPEG였다. 앱 서버의 Audiveris 5.11.0 처리 경로가 사진을 2250×3000으로 줄여 인식했다. 같은 서버에 인쇄용 PDF도 입력했다. 촬영 자료는 CC BY 4.0, OpenScore 판본은 CC0다. [Greg Clarke, Sheet Music Scanner test set](https://huggingface.co/datasets/gregology/sheet-music-scanner-eval/blob/5fb88a39ed0ab88bf3bad31f7b640443ab908431/README.md) · [사진별 정답 목록](https://huggingface.co/datasets/gregology/sheet-music-scanner-eval/blob/5fb88a39ed0ab88bf3bad31f7b640443ab908431/photos/metadata.jsonl)

| 입력 | 첫 악장 마디 / 유음정 음표 | 첫 박자표 | 처음 음이 나는 곳 | 원본과 마디·시작·음높이·길이가 모두 같은 음 |
| --- | --- | --- | --- | --- |
| 같은 판의 MusicXML 정답 | 49 / 116 | 2/2 | 3마디 A3 온음표 | 116 |
| 인쇄용 PDF 인식 | 44 / 103 | 2/2 | 9마디 D4 4분음표 | 1 |
| 정면 사진 인식 | 52 / 103 | 2/2 | 14마디 D4 4분음표 | 1 |
| 경사 사진 인식 | 24 / 51 | 3/4 | 6마디 D4 4분음표 | 0 |

마디는 반복 전의 악보 순서, 시작과 길이는 4분음표 단위, 음높이는 반음 단위로 비교했다. 붙임줄로 이은 음표도 원본에 적힌 대로 각각 세었다. 정면 사진은 알토 음자리표와 올림표 두 개를 읽었지만 첫 두 마디 쉼을 여섯 마디 쉼으로 기록했다. 음높이 순서만 비교하면 원본 116음에서 13음을 삭제한 뒤 나머지 103음이 모두 들어맞지만, 처음 연주할 마디부터 어긋난다. 경사 사진의 후속 파일에는 10마디·45음이 별도로 들어 있었다. 앱이 제시한 첫 템포맵 초안 역시 정면 52마디·2/2, 경사 24마디·3/4였다. 이 사례의 첫 진입과 빠진 마디는 앱 안에서 한 음의 높이를 고치는 것으로 복원할 수 없다. 같은 촬영자·기기와 비올라 한 페이지에서 확인한 결과다.

Liu 등의 CPMS 자료에서 iPhone 11로 찍은 `IMG_1609`(3024×4032)는 원래 크기로 분석했다. 연구자가 표시한 오선 10줄·158음 중 앱이 제공한 첫 악장에는 61음이 있었다. 주석이 제공하는 음높이·표기 음가 순서를 맞추는 최소 삽입·삭제·치환 횟수는 103이었다. 이 자료에는 마디·쉼표·시작 위치 정답이 없어 위 표의 위치 일치 지표를 적용하지 않았다. [Liu 외 연구 논문](https://doi.org/10.3390/app13169360) · [연구자가 공개한 사진과 주석](https://github.com/itec-hust/CPMS/tree/4d091ca8a68d7a7d4a93e24dd4f6a4033b2ca7ca)

리더의 390px Chromium·WebKit에서 위 세 입력을 다시 인식하고 파트별 **파일의 첫 반주 음표**를 확인했다. 인쇄 PDF는 9마디 D4, 정면 사진은 14마디 D4, 경사 사진은 6마디 D4를 표시했다. 각 화면에서 **첫 음표 위치 보기**가 원본의 해당 인식 영역을 강조했고, 계정별 저장 요청은 0건이었다. 미승인 상태의 단원에게는 이 정보가 보이지 않았다. 이 표시는 인식기와 원본이 다른 위치를 연주자가 대조하는 수단이다.

같은 비올라 파트의 원본 MusicXML에는 1–2, 18–19, 28–30마디를 각각 하나로 인쇄하는 쉼표가 있다. 수정 전 390px Chromium과 WebKit에서는 49마디 중 45개만 탐색할 수 있었다. 수정 후 두 브라우저 모두 49개를 표시했고 2·19·29·30마디를 직접 선택했다. 28마디에서 시작하자 커서가 같은 인쇄 쉼표의 28→29→30마디를 차례로 지난 뒤 31마디 연주로 들어갔다.

#### 빈 그룹 곡에서 첫 악보·반주·합주방까지

격리된 로컬 서버의 새 곡에는 악보와 템포맵 버전이 각각 0개였다. 390×844 Chromium에서 리더가 클라라 슈만의 2쪽 PDF를 가져왔다. 실제 Audiveris로 얻은 마디 영역 37개를 확인해 저장하고, 별도로 제시된 1–37마디·3/4·100 BPM 초안을 첫 템포맵으로 저장했다. 이때 서버의 최초 조회는 404였지만 빈 버전 목록을 확인한 화면은 역할에 맞는 첫 동작을 안내했다. 저장 후에는 r1을 즉시 재생할 수 있었고 이전의 빈 곡 안내가 사라졌다. [검증한 OpenScore Lieder 원본](https://github.com/OpenScore/Lieder/blob/38c5db510224d9facdc4b08d741fc788cfb58ea8/scores/Schumann%2C_Clara/6_Lieder%2C_Op.13/1_Ich_stand_in_dunklen_Tr%C3%A4umen/lc5133602.mxl)

피아노 7마디의 B♭4는 마디 시작 후 2.5박에 들어왔고, 인식된 1박 길이를 유지하면 마디 끝을 0.5박 넘었다. 수정 전에는 리더가 원본 길이의 피아노를 미리 듣지 않고 승인하면 단원의 피아노 재생도 실패했다. 수정 후에는 선택한 파트와 연결 맵을 실제 재생과 같은 함수로 검사한다. 이 원본 피아노 선택은 승인 전에 해당 마디를 표시하고 공유를 잠갔다. 리더는 인식 원본 MusicXML 359,688바이트를 내려받을 수 있었고 같은 원본의 성악만 골라 승인할 수 있었다. 이때 공유한 XML에는 피아노도 들어 있었으므로, 단원 계정에서 피아노를 추가하려 하면 사유를 표시하고 기존 성악 선택 또는 클릭만으로 재생할 수 있는지 각각 확인했다.

리더가 시험 승인을 해제하고 **마디를 넘는 음을 끝에서 잘라 듣기**로 피아노를 다시 승인했다. 단원이 같은 악보를 다시 열어 피아노를 고르고 본박 클릭을 껐다. 브라우저의 48kHz 디지털 출력에서 0.600초 간격의 예비박 3개와 그 뒤의 피아노 신호를 확인했다. 첫 예비박에서 첫 화음까지는 1.800초였다. 화면은 1→2→3마디로 진행했고 수동 정지가 반영됐다. 리더의 버전 기록에서 r1 합주방을 열어 두 계정이 접속했고 단원의 준비가 1/2명으로 반영됐다. 음향 관측 범위는 브라우저의 디지털 출력과 초반 세 마디다.

별도의 드보르자크 23마디 경사 사진은 Audiveris가 악장을 나누어 앱에서 여는 첫 파일에 16마디가 들어 있었다. 리더가 23마디 템포맵과 비교했을 때 검토 화면은 연습 1–16마디가 파일 범위이고 17–23마디에 해당 파트의 반주가 없다고 안내했다. 파일 안에서 원본과 대조할 마디는 별도의 7건이었다. 리더·단원이 화면을 확인하는 동안 저장 요청은 0회였고, 단원에게 미승인 초안은 표시되지 않았다. 범위 정보는 악보의 의도적인 발췌 여부나 음높이 정확도를 판정하지 않는다. [촬영 원자료](https://huggingface.co/datasets/gregology/sheet-music-scanner-eval/tree/5fb88a39ed0ab88bf3bad31f7b640443ab908431)

경사 사진에서는 Audiveris가 같은 페이지의 위 7개 단을 첫 악장, 아래 2개 단을 둘째 악장으로 내보냈다. 인쇄 원본에서 아래 두 단은 21–23마디다. 리더 계정으로 받은 ZIP 1,740바이트에는 `movement-02.musicxml` 한 파일과 3마디·유음정 음표 10개·쉼표 1개가 있었다. 따라서 두 인식 파일을 합쳐도 빠진 음이나 잘못 나뉜 마디가 자동으로 복구되지는 않는다. 단원 계정의 직접 조회는 403이었고 기존 승인 반주와 원본 JPEG는 보존됐다.

첫 악장의 7개 단과 총 16마디를 책 파일에서 대조할 수 있어 마디 상자와 음표 위치 97개를 복구했다. 기존 균등 추정과 새 상자를 원본 사진의 오선과 비교했을 때, 다섯 줄 모두가 해당 영역에 들어간 단은 1/7에서 7/7로 늘었다. 모바일 폭 390px에서 리더가 원본 첫 마디를 열자 사진의 가로 20.98%, 세로 24.06% 위치가 강조됐다. 화면의 상자와 서버 좌표 차이는 정규화된 각 성분에서 0.0001 미만이었다. 영역 확인과 다운로드에서 자동 저장 요청은 발생하지 않았다.

#### 악보의 강약과 재생 시점

같은 클라라 슈만 원본의 1·13마디에서 피아노 48음과 인식본 13마디의 22음을 브라우저 오디오 그래프에서 비교했다. 종전에는 모든 음의 이득이 0.08이었다. 원본의 MusicXML 강약을 적용한 결과 1마디는 0.048889, 13마디 셋째 박은 0.071111이었다. 인식본 13마디는 0.044444에서 0.071111로 바뀌었다. 70음 모두 이전 재생과 음높이가 같았고 1µs 단위로 기록한 시작 시점이 일치했다. 이는 합성기의 출력 설정과 예약 시점 측정이다. [MusicXML 4.0 소리 강약](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/sound/)

다성부의 마디 중간 이조와 한 파트의 옥타브 중복을 Chromium 오디오 출력에서 시험했다. 이조 지시보다 이른 다른 성부의 첫 박이 본래 F4(349.23Hz)로 돌아왔고, W3C의 첼로·베이스 중복 예제에서 G2와 G1(49.00Hz)을 함께 검출했다. 공개 LilyPond 테스트 악보에서는 B♭ 클라리넷의 D5, F호른의 G5가 모두 실음 C5였다. [W3C 마디 중간 속성](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/attributes/) · [W3C 옥타브 중복 예제](https://www.w3.org/2021/06/musicxml40/musicxml-reference/examples/double-element/) · [LilyPond MusicXML 대조 악보](https://lilypond.org/doc/v2.26/input/regression/musicxml/collated-files.html)

## 7. 반응형 UX·접근성·모바일 빌드

예비박을 본박과 같은 숫자 표현만으로 보여 주면 준비 구간이라는 의미를 구분하기 어렵다. 공용 박 시각화는 시작·재진입 예비박에 라벨·구별되는 색·큰 카운트다운·진입 마디를 담은 비모달 카드를 사용한다. 표시 수명은 별도 타이머가 아니라 기존 오디오 frame/rAF를 따르며 본박 시작·정지에 맞춰 끝난다. 카드의 범위를 박 영역에 한정하고 focus와 정지·메뉴 조작을 보존해야 준비 안내가 재생 제어를 막지 않는다. 모바일 하단 원형 영역과 embedded score의 중복 표시는 억제하고, 짧은 악보 바는 가로형 카드로 맞추며 공용 기본 inline 모드는 호환 유지한다.

모바일 UI 계약은 폭 839px 이하에서 topbar를 제거하고 Bonifacio 복귀·테마·설정·계정/로그인·managed SSO 운영 안내를 하단 `더보기`로 모으는 것이다. 본문 상단 safe area는 보존하고 840px 이상에서는 topbar를 유지한다. 일반 모바일 메트로놈은 기존 박 원 위에 넓은 숫자 panel로 본박·페르마타의 박 번호와 숨 고르기 `쉼`을 표시하며 예약 대기에는 숫자 영역을 비워 두고 예비박은 같은 영역의 팝업 카드로 구분한다. 큰 박 숫자 영역은 테두리·둥근 모서리와 박자표 없이 번호만 중앙에 표시한다. 실제 glyph로 계산한 기존 fit 글자 크기의 80%를 적용하며 panel 크기와 배치는 유지한다. 200px 숫자 상한은 적용하지 않는다. 모바일 stage는 큰 박 번호 → 원형 박 → 현재 속도 숫자와 박자표 순으로 표시한다. 속도 옆 `BPM` 글자는 숨기며 박자표는 속도 숫자 옆에 둔다. 양쪽이 같은 폭인 grid로 속도 숫자의 중심을 고정하고 오른쪽 박자표와 baseline을 맞춘다. 본박 숫자는 `1..beatCount`의 최대 실측 폭을 기준으로 글꼴 크기를 고정하고 x 중심을 유지해 박마다 크기·위치가 흔들리지 않게 한다. 599px 이하 page는 본문 가용 높이에서 header·원형 박·속도·박자표·조작·상태를 뺀 남는 높이를 숫자 panel에 쓰고 숫자·원형 박·속도/박자표는 세로의 일반 흐름에 둔다. 짧은 화면·200% 확대는 최소 높이와 세로 스크롤로 조작을 보존한다. 진행막대가 없는 원형 박 묶음은 가로·세로 중앙에 정렬한다. 같은 오디오 frame의 rAF로 실제 박 번호만 갱신한다. 큰 박 숫자는 테마 text 단색을 불투명도 1로 유지하고 진행도·세분박에 따른 밝기 변화를 주지 않는다. 모바일 일반·집중 화면의 숫자 영역은 z-index 1로 진행 배경(-1)과 다른 표시 콘텐츠 위에 두며 설정 dialog와 내비게이션은 기존 계층을 유지한다. 모바일 일반 화면은 한 줄 중앙에 −5 → 재생/정지 → +5를 묶고 작고 은은한 탭 글자를 오른쪽 끝에 두며 시각·키보드 DOM 순서도 일치시킨다. 탭은 BPM을 직접 바꾸지 않고 기존 버튼 줄과 같은 크기의 입력판을 그 자리에 겹쳐 표시한다. 열고 닫아도 위쪽 박 숫자·원형 박·속도·박자표의 크기와 위치는 유지한다. 첫 실제 탭은 기준 시각이며 열기/닫기는 횟수에 포함하지 않고 매 진입 새 측정을 시작한다. 전체 화면 modal 없이 오른쪽 세로 중앙의 ×의 48px target 또는 Escape로 복귀하며 탭 버튼 focus를 복원한다. 데스크톱 직접 탭과 fullscreen 조작은 유지한다. 예비박 토글은 세부 설정 dialog/인라인 panel에서 같은 저장 동작으로 제공한다. Medium의 2열 틀과 세로 여유가 있는 화면의 빠른 시작 마디는 유지한다. 현재 마디·대기·예비박은 header 왼쪽에 모으고 개인 연습/Section 문맥은 숨기되 제목 접근성을 유지한다. 모바일 속도 숫자를 눌러 기존 20–400 dialog에서 직접 입력하며 입력 오류·속도 숫자로의 focus 복원을 유지한다. 설정에는 중복 템포 버튼을 두지 않는다. desktop/fullscreen의 기존 표시는 유지한다. 모바일 일반 메트로놈의 진행 배경은 오디오 `frame.progress`에 따라 하단 메뉴 위까지의 앱 영역을 가장 낮은 배경 레이어에서 진한 주황 `#f47a24`, opacity 0.3으로 왼쪽에서 오른쪽으로 채운다. 600–839px 가로 화면에서는 왼쪽 rail을 제외하며 메뉴는 원래 표면을 유지한다. 큰 숫자 영역에는 별도 배경 채움을 두지 않고 숫자의 일정한 밝기와 fit 계산을 유지한다. 정지·예약 대기·예비박·무음·늘임·reduced motion에서는 채움을 비우며 route 이탈·desktop·fullscreen 전환 때 장식 레이어를 제거한다. 모바일의 기존 radial 배경 반응은 끄고 원형 canvas에도 bar를 중복하지 않는다. 기본 bar·desktop/fullscreen·다른 BeatVisualizer 사용처는 기존 bar와 reduced-motion 고정 track을 유지한다. 모바일 상단의 보면대 버튼은 제거하고 큰 박 번호를 누르면 인앱 집중 화면을 토글한다. 집중 화면에는 큰 번호·원형 박·속도/박자표·재생/정지만 남기고 상단·하단 메뉴, ±5·탭·설정을 숨긴다. 다시 큰 번호를 누르거나 입력 dialog가 닫힌 상태에서 Escape로 복귀하며 오디오 재생은 유지한다. 데스크톱의 기존 fullscreen 동작은 유지한다. 모바일 일반 화면의 세부 설정은 테두리 없는 아이콘만 표시하며 44px, coarse pointer에서는 48px의 터치 영역과 `세부 설정` 접근성 이름을 유지한다. 모바일에서는 속도 숫자를 눌러 기존 20–400 입력 dialog를 열고, 박자표를 눌러 2/4·3/4·4/4·5/4·6/8·9/8·12/8의 같은 7개 선택지를 가진 dialog를 연다. 박자표 변경 시 기존 앞 박 강세를 보존하고 초과분은 제거하며 추가 박은 보통 강세로 채운다. 예비박 팝업과 앱의 상태 문구는 4/4 한 마디에서 `3 → 2 → 1 → 0`으로 표시하며, 마지막 `0`의 한 박이 끝나면 본박으로 들어간다.

세션의 작은 화면은 박자·현재 마디와 준비·리더 시작/정지를 일반 문서 흐름 안에 먼저 두고 참가자 목록은 sheet, 시작 위치는 재생 설정, RTT·revision은 접는 정보로 분리한다. 독립 재생 바가 필기 영역을 가리지 않도록 재생 중이며 보기 모드일 때만 sticky를 적용하고 정지·매핑·필기 중에는 일반 흐름에 둔다. 폭 600px 이상은 2열로 압축하고 재생 중 템포맵 연결 상세는 숨긴다. 세션 악보의 박·재생 바는 상단 sticky와 520px 이상 2열을 유지한다. 독립 compact 도구는 `top: auto`로 상단 위치를 해제해 제목을 덮지 않는 하단 overlay로 정렬하며 세션에 포함된 악보 도구는 일반 흐름에 둔다. 참가자별 준비/대기와 준비 인원수는 글자로 확인할 수 있으며 [공용 박 시각화](../packages/ui/src/BeatVisualizer.tsx)는 앱 예비박에 비모달 카드를 표시하며 기본 inline 모드의 숫자·진행 track도 호환 유지한다. [초대 경로 helper](../apps/web/src/lib/paths.ts)는 native의 WebView origin 대신 공개 서버 origin과 APP_BASE를 사용하고 브라우저의 현재 origin은 보존한다.

| 증상 또는 문제 | 근본 원인 | 영향 | 교정 | 예방·교훈 | 현재 상태 및 근거 |
| --- | --- | --- | --- | --- | --- |
| React StrictMode의 mount effect replay를 history POP처럼 오인해 첫 화면의 `h1` focus가 사라지고, 여러 viewport E2E가 같은 지점에서 실패했다. | navigation type만 보고 실제 history entry key가 바뀌었는지 확인하지 않았다. cleanup 때 초기 좌표도 복원 값처럼 기록했다. | 키보드·screen reader 사용자가 route 전환 위치를 잃고 새 페이지 scroll이 예측 불가능했다. | 이전 location key와 현재 key가 실제로 달라진 POP만 복원한다. 새 탐색은 top으로 이동하고 다음 frame에 `h1`, 복원 탐색은 main scroller에 focus한다. | StrictMode replay, PUSH, REPLACE, POP을 별도 상태 전이로 테스트한다. | **해결** — [AppShell](../apps/web/src/components/AppShell.tsx), [StrictMode·scroll 테스트](../apps/web/src/components/AppShell.test.tsx), [반응형 E2E](../e2e/responsive.spec.ts) |
| 악보 파트 탭에서 `Home`/`End`가 시각적 첫·마지막 탭을 선택하지 않거나 route 전환 후 focus가 이전 버튼에 남았다. | roving tab focus와 URL 기반 selection을 따로 갱신했고, 정렬된 DOM 배열을 단일 기준으로 쓰지 않았다. | `aria-selected`, 실제 악보, keyboard focus가 서로 달라져 키보드 탐색 계약을 위반했다. | 표시되는 `parts` 배열로 target을 결정해 route를 전환하고 target id를 보존해 새 DOM의 해당 tab으로 focus를 복원한다. | composite widget은 selection, focus, DOM order를 하나의 state machine으로 검증한다. 화살표뿐 아니라 Home/End도 E2E에 포함한다. | **해결** — [ScoresPage](../apps/web/src/pages/ScoresPage.tsx), [파트 탭 E2E](../e2e/scores.spec.ts) |
| 개인정보 처리방침의 계정 삭제 경로가 문서 아래쪽에 묻혀 있었고 inline 연락처/삭제 링크의 touch target이 44px보다 작았다. | 법적 텍스트가 존재하면 discoverability와 touch usability도 충족한다고 보았다. | 앱을 설치하지 않은 사용자가 삭제 경로를 찾기 어렵고 모바일 접근성 기준을 충족하지 못했다. | 페이지 상단에 독립 CTA를 배치하고 법적 action/link의 최소 높이를 44px로 보장했다. `/delete-account`는 로그인 전에도 절차를 설명한다. | 정책 충족은 URL 존재, 화면 내 발견 가능성, 실제 완료 흐름, touch target을 모두 확인해야 한다. | **해결** — [개인정보 화면](../apps/web/src/pages/PrivacyPage.tsx), [외부 삭제 안내](../apps/web/src/pages/AccountDeletionPage.tsx), [공용 CSS](../apps/web/src/index.css), [반응형 E2E](../e2e/responsive.spec.ts) |
| 웹의 절대 Vite base `/feelmyrythm/`와 상대 REST/WS를 그대로 Capacitor에 복사하면 asset은 WebView 안에서 잘못 해석되고 API는 `app.feelmyrythm.local`로 향했다. | 웹 subpath 배포와 native local asset origin을 동일한 origin/base 문제로 취급했다. | 설치 앱이 빈 화면이 되거나 운영 API에 전혀 연결되지 않을 수 있었다. | `mobile` Vite mode는 상대 asset base를 쓰고 PWA를 끈다. REST/WS만 `https://bonifacio.work/feelmyrythm`로 보낸다. Capacitor hostname은 앱 자산 origin으로만 쓴다. | asset base, router basename, API origin, WS origin을 플랫폼별 표로 먼저 정하고 bundle 결과를 검사한다. | **해결(빌드)** / **외부 게이트(실기기 네트워크)** — [Vite 설정](../apps/web/vite.config.ts), [경로 helper](../apps/web/src/lib/paths.ts), [Capacitor 설정](../apps/mobile/capacitor.config.ts) |
| 모바일 자산 검증기가 `index.html`이 직접 참조한 JS만 검사해, code-split된 `App` chunk의 잘못된 API origin을 놓쳤다. bootstrap 분할 후 `mobile sync`가 실제로 실패했다. | entry HTML의 정적 참조만 bundle 전체라고 가정했다. | 검증기가 통과해도 lazy/dynamic chunk에서 웹 origin이나 PWA 등록 코드가 남을 수 있었다. | emitted JS에서 상대 `.js/.mjs` 참조를 재귀 추적하고 bundle root escape를 막아 reachable chunk 전체에서 public origin과 PWA 부재를 검사한다. PDF.js의 단순 fallback filename처럼 존재하지 않는 문자열은 dependency로 오인하지 않는다. | code splitting이 있는 검증은 entry 파일이 아니라 reachable artifact graph를 대상으로 한다. | **해결** — [모바일 자산 검증기](../apps/mobile/scripts/verify-web-assets.mjs), [모바일 sync 명령](../apps/mobile/package.json), [모바일 안내](../apps/mobile/README.md) |
| 공용 input/select는 coarse pointer에서 48px 계약을 따르지 않고 일부 화면별 CSS만 커져 있었다. | touch target을 개별 버튼 문제로 보고 공용 primitive의 shared decision point에 두지 않았다. | 태블릿·펜 기기에서 form control만 작게 남고 화면별 회귀가 반복될 수 있었다. | 공용 `.fmr-input`과 핵심 target이 `--fmr-touch-target`을 사용하고 `any-pointer: coarse`에서 48px로 올라가도록 했다. | 반복되는 접근성 수치는 컴포넌트별 override가 아니라 token/primitive에 둔다. | **해결** — [UI primitive CSS](../packages/ui/src/primitives.css), [반응형 계약](./RESPONSIVE_UX.md), [반응형 E2E](../e2e/responsive.spec.ts) |
| 정지한 메트로놈 창을 좁히면 박 원이 이전 canvas 좌표로 늘어나 보였고 재생 후에만 정상화됐다. 긴 화면은 원·진행 바가 고정 크기에 머무는 동안 시각화 row가 늘어 조작 앞에 큰 공백이 생겼으며 박자 select에는 native/custom 화살표가 겹칠 수 있었다. | canvas redraw를 재생 rAF에만 맡기고 CSS box resize를 별도 입력으로 보지 않았다. 표시 크기와 drawing 크기, 높이 scaling, select indicator의 좌표계를 각각 분리하지 않았다. | split view·회전·긴 모니터에서 중앙 정렬과 시인성이 상태에 따라 달라지고 세부 설정의 완성도가 낮아졌다. 빠른 BPM에서 일반박마다 배경을 바꾸면 장식 flash가 고빈도로 올라갈 위험도 있었다. | idle `ResizeObserver`/viewport/theme redraw와 DPR backing store를 추가했다. 원·track·canvas 높이를 함께 보간하고 시각화 row의 잉여 공간을 위에서 흡수했으며, select indicator를 상대좌표 wrapper 하나로 통합했다. 배경 반응은 다운비트와 연속 예비박 상태로 제한하고 reduced motion에서는 끈다. | canvas는 animation loop뿐 아니라 크기·색 token도 렌더 입력이다. 반응형 테스트는 한 번의 viewport snapshot에 그치지 말고 같은 idle instance를 연속 resize해야 하며 장식 반응의 최대 빈도도 검토해야 한다. | **해결** — [박 시각화](../packages/ui/src/BeatVisualizer.tsx), [메트로놈 화면](../apps/web/src/pages/MetronomePage.tsx), [단위 테스트](../packages/ui/test/BeatVisualizer.test.tsx), [연속 resize E2E](../e2e/responsive.spec.ts) |
| 첫 높이 보간 뒤에도 256/320/375px에서 상태 문구가 조작과 겹치고, tall 화면의 원은 작으며 canvas 위 빈 공간이 컸다. muted/accent 텍스트와 입력·비활성 박 윤곽도 표면 대비가 부족했고 mobile CSS 재배치가 DOM focus 순서와 달랐다. | stage box와 fixed navigation만 검사해 stage 안에서 overflow한 마지막 상태 문구와 초단축 landscape에 recovery row가 추가된 상태를 놓쳤고, 크기 상한·색 token·시각 순서를 개별 미감으로 다뤘다. native `prompt`와 fullscreen의 보이는 상태만 확인해 입력 오류·확대 후 focus 경계를 검증하지 않았다. 고박자에서 모든 원을 한 줄에 계속 줄이는 방식은 좁은 폭의 번호 판독과 clipping 경계를 함께 악화시켰다. | 거치한 휴대폰과 큰 모니터에서 핵심 박을 빠르게 찾기 어렵고, 저시력·키보드 사용자는 경계와 조작 순서를 예측하기 어려웠다. | compact stage를 내용 안전 `min-height`로 바꾸고 일반 page의 `1fr` stretch를 fullscreen에만 남겼다. 기본·비활성 박 반지름은 최대 72px, 현재 다운비트는 최대 82px, track은 최대 14px로 키우고 고박자는 현재 박을 포함한 번호 window와 생략 표시로 전환했다. 초단축 recovery 상태는 canvas·보조 문맥을 더 줄이고 핵심 조작을 row 상단에 고정했다. muted/accent text의 실제 표면 조합 4.5:1, control/고정 track 3:1 token, 11px micro nav, 재생 우선 DOM 순서, 확대 시 최초 field가 보이는 bounded BPM dialog, fullscreen `inert`를 적용했다. | 레이아웃 검증은 container box가 아니라 실제 마지막 상태와 다음 조작의 사각형을 비교해야 한다. 시인성은 색·크기·윤곽·번호, 조작은 시각 순서·DOM 순서·focus 복귀를 한 계약으로 묶고 대비를 실제 사용 표면별 계산식으로 고정한다. 박 수가 많을 때는 모든 정보를 같은 크기로 축소하기보다 현재 과업에 필요한 window를 보존한다. | **해결** — [메트로놈 화면](../apps/web/src/pages/MetronomePage.tsx), [박 시각화](../packages/ui/src/BeatVisualizer.tsx), [색 token](../packages/ui/src/tokens.css), [반응형 E2E](../e2e/responsive.spec.ts), [접근성 E2E](../e2e/ux-accessibility.spec.ts) |
| 후속 휴리스틱 감사에서 390×844·768×1024의 `시작 마디`가 숨겨져 기능 자체가 사라졌고, 768×1180/1181은 1px 차이로 공백·스크롤이 크게 바뀌었다. fullscreen 뒤 AppShell 링크도 보이지 않은 채 focusable이었고 BPM 경계 버튼과 강세·예비박 상태는 결과가 모호했다. | 공간 압축, 설정 가용성, focus scope, 상태 feedback을 각각의 CSS·컴포넌트 문제로 분리해 판단했다. breakpoint 하나가 2열 전환과 설정 숨김을 동시에 맡았고 색 token을 상태 설명으로 과신했다. | 사용자가 원하는 시작 위치를 고르지 못하거나 잘못된 마디에서 재생할 수 있었고, 높이 1px 변화와 범위 끝 조작이 고장처럼 보였다. 키보드 focus는 fullscreen 뒤의 보이지 않는 내비게이션으로 빠질 수 있었다. | compact dialog에 `시작 마디`를 복원하고 Medium은 모든 높이에서 2열을 유지하되 821px부터 인라인 설정을 보인다. ±5는 범위 끝으로 clamp하고 끝 방향을 잠갔다. 강세는 현재·다음 상태 이름과 legend, 예비박은 `켬`/`끔`을 추가했다. fullscreen은 AppShell chrome까지 inert/aria-hidden으로 격리하고 idle 배경 tone을 제거했으며 예비박 숫자를 canvas 안으로 clamp했다. | 반응형 최적화는 요소를 숨겼는지만이 아니라 같은 과업의 대체 경로가 남는지 검사해야 한다. mode 전환은 보이는 subtree뿐 아니라 전체 focus scope를 닫고, 연속 breakpoint는 앞뒤 좌표 변화량까지 회귀 조건으로 둔다. | **해결** — [메트로놈 화면](../apps/web/src/pages/MetronomePage.tsx), [반응형 CSS](../apps/web/src/index.css), [박 시각화](../packages/ui/src/BeatVisualizer.tsx), [단위 테스트](../apps/web/src/pages/MetronomePage.test.tsx), [반응형·접근성 E2E](../e2e/responsive.spec.ts) |
| 200% 글자 확대에서 하단 탭 row가 120–128px까지 커져 BPM 끝을 자르거나 핵심 조작을 첫 scrollport 밖으로 밀었고, 기존 overlap 검사는 clip된 사각형을 제외해 이를 놓쳤다. | 내비게이션 `rem` 높이를 상한 없이 확대했고 grid가 이미 nav row를 예약했는데도 본문 scroll padding에 nav 높이를 다시 더했다. 테스트는 nav와 실제 target의 초기·focus 후 사각형을 직접 비교하지 않았다. | 저시력 모바일 사용자가 큰 BPM 일부 또는 재생·탭·예비박을 찾기 위해 과도하게 스크롤하고, 포커스 이동도 예상보다 크게 튈 수 있었다. | 두 줄 라벨을 유지하면서 Compact nav를 64–96px, Micro nav를 60–88px로 clamp하고 본문 하단 padding·scroll padding을 24px로 단순화했다. 6개 확대 viewport에서 BPM 최초 노출과 재생·탭·예비박 focus reveal을, `359/390 × 420` recovery에서 status·stage·controls rect를 직접 검증한다. | 고정 UI 회귀는 DOM상 겹침만이 아니라 scrollport clip, 초기 노출, focus 후 복구를 별도 상태로 측정해야 한다. grid가 영역을 이미 예약했다면 같은 크기를 padding에 중복 반영하지 않는다. | **해결** — [AppShell CSS](../apps/web/src/index.css), [반응형 E2E](../e2e/responsive.spec.ts), [반응형 계약](./RESPONSIVE_UX.md) |
| 최종 압축 UI 감사에서 예비박의 `켬`/`끔`만 남아 대상 식별자가 사라졌고, 탭 템포의 시각 feedback은 접근성 트리에 없었다. 설정 dialog를 연 채 `599→600` 또는 `900→901`로 전환하면 숨은 trigger에 focus를 돌리려다 `body`로 유실됐다. | 상태 글자 추가와 정상 viewport의 focus 복구만 확인하고, 보이는 라벨의 의미·live announcement·dialog가 열린 중간 상태의 breakpoint 전환을 함께 검사하지 않았다. | 화면을 보는 사용자는 무엇이 켜졌는지 추론해야 하고, 화면 읽기 도구 사용자는 탭 입력 인식을 알 수 없으며, 키보드 사용자는 모달 종료 뒤 맥락을 잃었다. | 압축 버튼에 `예비` 식별자를 남기고 256px에서는 두 줄로 패킹했다. 탭 feedback은 안정적인 버튼 이름과 별도 polite status를 사용한다. 닫힐 때 trigger가 숨었으면 새로 보이는 인라인 시작 마디, 없으면 page heading으로 focus를 복구한다. | 반응형 상태 검증은 정적 전후 화면뿐 아니라 modal이 열린 채 경계를 건너는 전이와 시각·접근성 feedback의 등가성까지 포함해야 한다. | **해결** — [메트로놈 화면](../apps/web/src/pages/MetronomePage.tsx), [반응형 CSS](../apps/web/src/index.css), [단위 테스트](../apps/web/src/pages/MetronomePage.test.tsx), [반응형 E2E](../e2e/responsive.spec.ts) |

## 8. 아직 닫히지 않은 외부 게이트

아래 항목은 실패를 숨긴 것이 아니라 현재 로컬 증명의 경계를 명시한 것이다. 실행 환경과 계정·장비가 준비되기 전에는 **해결**로 바꾸면 안 된다.

| 외부 게이트 | 왜 로컬 증명으로 대체할 수 없는가 | 완료 조건 | 현재 근거 |
| --- | --- | --- | --- |
| 서명된 iOS/Android archive와 설치 | TypeScript·Swift·Java compile 또는 Capacitor sync는 실제 signing, entitlement, release manifest를 증명하지 않는다. | release archive 생성, clean device 설치·재설치, secure token backup/restore 동작 확인 | [모바일 release checklist](../apps/mobile/README.md) |
| Universal Link / App Link (signed mobile 출시 시) | 실제 Team ID, release signing certificate fingerprint와 운영 `.well-known` 응답이 필요하다. Web/API만 운영하는 현재 단계의 차단 조건은 아니다. | 모바일 출시를 승인할 때 운영 AASA/assetlinks 게시 후 cold/warm launch에서 session/login/settings 링크 확인 | [association generator](../apps/mobile/scripts/association-files.mjs), [production preflight](../apps/server/scripts/production_preflight.py), [deep-link 테스트](../apps/mobile/src/deepLink.test.ts) |
| production mobile SSO 구현 | 현재 WebView에는 중앙 browser session을 app token으로 교환하는 native proof 경로가 없고 production server의 local login은 의도적으로 닫혀 있다. | system-browser login, 일회용 code exchange, native callback, secure storage, logout·account switch를 구현하고 실제 설치 앱에서 E2E | [AuthProvider](../apps/web/src/lib/auth.tsx), [mobile 안내](../apps/mobile/README.md) |
| 무음 스위치·백그라운드·화면 꺼짐·인터럽트·마이크·햅틱 | 브라우저와 simulator는 실제 오디오 세션, 전화/알림 인터럽트, 기기 권한과 진동을 재현하지 못한다. | 지원 iOS/Android 실기기 matrix에서 수동·녹화 검증 | [네이티브 audio adapter](../apps/mobile/src/nativeAudio.ts), [iOS plugin](../apps/mobile/ios/App/App/NativeAudioPlugin.swift), [Android service](../apps/mobile/android/app/src/main/java/work/bonifacio/feelmyrythm/NativeAudioPlaybackService.java) |
| 30분 오디오 안정성과 2–3대 동기 ±10ms | 2026-12-04 같은 호스트의 독립 Chromium 두 개에서 120 BPM·48kHz로 측정했다. 수정 전 각 1박 누락, 두 출력 시각 차이 p95 42.727ms였다. 보정 후 30분 3초 동안 각 3,611클릭, 누락·중복·정지 후 추가 출력 모두 0개였다. 두 출력 시각 차이는 p95 0.929ms, 최대 4.481ms였다. | 서로 다른 iOS·Android 기기의 실제 스피커 출력을 공통 녹음으로 확인 | [측정 절차·결과와 실기기 녹음 도구](../scripts/audio_quality/README.md), [설계](./DESIGN.md) |
| local-auth를 다시 열 때의 실제 SMTP·메일 deliverability·abuse 방어 | fake sender는 provider quota, spam 분류, DNS, CDN rate limit/CAPTCHA를 증명하지 않는다. 현재 SSO mode는 app SMTP를 사용하지 않는다. | FeelMyRythm이 public account email workflow를 소유할 때 운영 provider에서 발송·실패·queue saturation·enumeration/rate limit 확인 | [mailer](../apps/server/app/mailer.py), [메일 테스트](../apps/server/tests/test_mail_delivery.py) |
| S3 backend를 선택할 때의 실제 CORS·lifecycle·권한 | local storage와 mock S3는 bucket policy, CORS, lifecycle rule, transient provider failure를 증명하지 않는다. 현재 external local volume 운영의 차단 조건은 아니다. | S3로 전환할 때 운영과 동일한 bucket에서 presign→PUT→complete→delete retry 및 lifecycle 확인 | [storage](../apps/server/app/storage.py), [환경 예시](../.env.example) |
| local upload volume의 off-host backup/restore | external volume은 container 교체와 `down -v`로부터 분리되지만 host disk 장애·분실까지 복구하지는 않는다. 현재 시험 운영 기능을 막지는 않는다. | 업로드 보존을 약속하기 전에 volume snapshot을 별도 media로 복사하고 새 volume에서 DB object key와 size/hash 표본을 대조하는 restore rehearsal 수행 | [운영 Compose](../docker-compose.prod.yml), [운영 절차](./OPERATIONS.md) |
| 실제 outer SSO edge session enforcement | 저장소 내부 nginx와 직접 header를 넣는 테스트만으로는 공개 outer proxy가 cookie session을 확인하고 browser-supplied `Remote-*`를 덮어쓰는지 증명할 수 없다. | web·REST·모든 WS 경로에서 session 없음 거부, session 있음 link/provision, spoofed header overwrite, subject 전환·중앙 logout을 실제 proxy 포함 E2E로 확인 | [nginx](../nginx/nginx.conf), [SSO 경계](../apps/server/app/sso.py), [운영 절차](./OPERATIONS.md) |
| `cksDB` backup/restore와 migration | 격리 PostgreSQL은 공유 운영 DB의 백업 정책, 계정 권한, 복구 시간을 증명하지 않는다. | 사전 backup, staging restore, Alembic up/down 정책과 복구 runbook 실연 | [Alembic](../apps/server/alembic), [운영 Compose](../docker-compose.prod.yml) |
| RPi forced-command 배포·rollback | workflow와 ARM64 container smoke는 실제 SSH forced command와 서버측 deployer 상태를 증명하지 않는다. | 허용 SHA 배포, 임의 명령 거부, health 실패 rollback, 기존 DB/volume 무영향 확인 | [배포 workflow](../.github/workflows/deploy.yml), [runtime smoke](../.github/scripts/smoke-runtime-images.sh) |
| 느린 네트워크의 PDF/OSMD 성능 | production build 성공은 대형 dynamic chunk의 실제 다운로드·parse·render 시간을 증명하지 않는다. | 대표 저사양 모바일과 throttled network에서 첫 표시·페이지 이동·메모리 측정 | [악보 화면](../apps/web/src/pages/ScoresPage.tsx), [Vite 설정](../apps/web/vite.config.ts) |

## 9. 재발 방지를 위한 핵심 교훈

### 9.1 계약을 구현보다 먼저 고정한다

- 운영 URL, router basename, API·WS origin, DB 소유권, image architecture를 한 표에서 결정한다.
- mutable latest resource와 session-pinned immutable resource를 구분한다.
- “오프라인”을 HTTP 오류의 별칭으로 사용하지 않는다.

### 9.2 비동기 결과에는 소유자가 있어야 한다

- 인증 refresh에는 token generation을 둔다.
- 화면 loader에는 resource request key를 둔다.
- IndexedDB에는 user principal을 둔다.
- worker job에는 lease owner와 만료 시각을 둔다.

### 9.3 두 시스템 사이에는 실패 상태가 반드시 있다

- DB와 S3를 한 transaction처럼 보이게 하는 synchronous 순서는 원자적이지 않다.
- upload는 `pending → promote → ready`, delete는 `DB commit → outbox → leased delete → ack` 상태로 표현한다.
- retry가 있는 외부 부작용은 멱등해야 한다.

### 9.4 테스트 fixture도 public contract의 소비자다

- persistence schema를 바꾸면 E2E seed가 앱 migration을 우회하지 않는지 확인한다.
- auth fixture는 production envelope와 같은 필수 필드를 써야 한다.
- entry HTML만 보지 말고 code-split artifact graph를 검사한다.

### 9.5 통과 결과의 대상이 무엇인지 명시한다

- HMR 서버 통과, frozen source의 fresh browser 통과, exact ARM64 image 통과는 서로 다른 증거다.
- retry나 재실행 전에 product failure, fixture failure, runner contention, provider failure를 분류한다.
- 실제 기기·운영 계정이 필요한 조건은 로컬 통과 수치에 합치지 않는다.

## 10. 다음 작업용 체크리스트

### 설계·착수 전

- [ ] [프로젝트 계약](../AGENTS.md), [설계](./DESIGN.md), [구현 계획](./IMPLEMENTATION_PLAN.md), [반응형 계약](./RESPONSIVE_UX.md)이 현재 운영 목표와 일치하는가?
- [ ] 데이터의 권위, cache fallback 조건, user partition, revision/generation이 명시됐는가?
- [ ] 하나의 UI action이 여러 DB row나 외부 저장소를 바꾼다면 transaction/outbox 경계가 정해졌는가?
- [ ] 웹·PWA·Capacitor·서버의 asset base, REST origin, WS origin이 각각 정해졌는가?
- [ ] SQLite/mock/simulator로 증명할 수 없는 항목을 먼저 표시했는가?

### 구현 중

- [ ] 비동기 요청이 늦게 끝나도 현재 사용자·resource·generation을 덮지 않는가?
- [ ] migration, legacy fixture, logout/account deletion cleanup을 함께 수정했는가?
- [ ] authorization·404·409·5xx를 cache가 숨기지 않는가?
- [ ] external side effect가 DB commit 전에 실행되지 않는가?
- [ ] 실패 후 retry가 멱등이며 lease/ack crash를 복구하는가?
- [ ] 공용 접근성 규칙을 개별 화면이 아니라 token/primitive에서 해결했는가?

### 완료 선언 전

- [ ] 병렬 편집·생성 작업을 멈추고 source tree를 고정했는가?
- [ ] HMR 공유 서버가 아닌 fresh client/server에서 표준 E2E를 실행했는가?
- [ ] format, lint, typecheck, unit, server, protocol generation, build, 일반 E2E, PWA upgrade E2E를 현재 tree에서 실행했는가?
- [ ] PostgreSQL 고유 동시성과 migration을 실제 PostgreSQL에서 확인했는가?
- [ ] 게시할 exact ARM64 image tag의 default CMD, migration, health, non-root, read-only rootfs, nginx/API proxy를 실행했는가?
- [ ] 실패가 발생했다면 공통 fixture, product, runner, 외부 provider 중 어느 축인지 기록했는가?
- [ ] 위의 외부 게이트를 실제 담당자가 증명하기 전 release 완료로 표시하지 않았는가?

## 11. 회귀 증거 빠른 찾기

| 영역 | 우선 확인할 테스트·자동화 |
| --- | --- |
| 템포맵·revision·권한 | [서버 revision 테스트](../apps/server/tests/test_permissions_revision.py), [core validation 테스트](../packages/core/test/validation.test.ts) |
| 인증·메일·탈퇴 | [인증 테스트](../apps/server/tests/test_auth.py), [메일 테스트](../apps/server/tests/test_mail_delivery.py), [계정 삭제 테스트](../apps/server/tests/test_account_deletion.py), [웹 인증 테스트](../apps/web/src/lib/auth.test.tsx) |
| refresh race | [API client 테스트](../apps/web/src/lib/api.test.ts) |
| PWA cache 이행 | [PWA 단위 테스트](../apps/web/src/lib/pwaCache.test.ts), [실제 upgrade E2E](../e2e/pwa-upgrade.pwa.ts) |
| 악보·cache·좌표·키보드 | [score API 테스트](../apps/web/src/lib/scoreApi.test.ts), [악보 E2E](../e2e/scores.spec.ts), [악보 화면 테스트](../apps/web/src/pages/ScoresPage.test.ts) |
| 객체 저장소 lifecycle | [storage lifecycle 테스트](../apps/server/tests/test_storage_lifecycle.py), [upload 테스트](../apps/server/tests/test_scores_logs_musicxml.py) |
| 실시간·오디오 | [WebSocket 테스트](../apps/server/tests/test_websocket.py), [scheduler 테스트](../packages/audio/test/scheduler.test.ts), [WebAudio 테스트](../packages/audio/test/webAudioEngine.test.ts), [metronome hook 테스트](../apps/web/src/lib/useMetronome.test.ts) |
| 앱 셸·반응형·접근성 | [AppShell 테스트](../apps/web/src/components/AppShell.test.tsx), [반응형 E2E](../e2e/responsive.spec.ts), [접근성 E2E](../e2e/ux-accessibility.spec.ts) |
| 모바일 경계 | [native bridge 테스트](../apps/mobile/src/nativeBridge.test.ts), [secure storage 테스트](../apps/mobile/src/secureStorage.test.ts), [deep-link 테스트](../apps/mobile/src/deepLink.test.ts), [자산 검증기](../apps/mobile/scripts/verify-web-assets.mjs) |
| 전체 CI·배포 artifact | [Validate workflow](../.github/workflows/ci.yml), [Deploy workflow](../.github/workflows/deploy.yml), [runtime image smoke](../.github/scripts/smoke-runtime-images.sh) |

## 12. 2026-09-29 릴리스 통합 검증

첫 main 검증에서 서버·protocol·iOS·Android와 웹 단위·빌드는 통과했지만 브라우저 회귀 79개 중 8개가 실패했다. 편집기 3개는 원격 편집에 필요한 `/repertoire/{id}/access`의 leader 응답이 mock에 빠져 있었고, 작은 화면 5개는 새 11px `탭` 글자 대신 예전 아이콘 전용 0px 글자를 기대했다. 테스트에 실제 권한 조회 계약을 추가하고 사용자가 요청한 작은 탭 글자를 명시적으로 검증하도록 수정했다. 저장 충돌·오프라인 읽기·저장 실패 시 이동 차단과 화면 겹침 검사는 유지한다. UI나 접근 권한 동작을 테스트에 맞춰 되돌리지 않는다.

### 2026-10-11 넓은 화면 구성

1440×900 화면에서 큰 박 원·BPM·조작을 세로로 쌓아 설정이 화면 아래로 밀렸고, 설정의 숫자 입력과 저장 버튼도 긴 행 전체로 늘어났다. 폰의 크기 조절 규칙을 넓은 화면에 적용하는 대신 재생/설정과 작성/기록을 별도 열로 배치했다. 390×844의 기존 주요 영역 위치와 크기를 전후 비교해 보존했다. 검증 중 홈 링크가 마지막 slash를 제거해 Vite 새로고침에서 기본 경로 안내가 뜨는 것도 발견하여 router basename을 배포 기본 경로와 일치시켰다.

### 2026-11-12 라이브러리 호출 비용과 정리 경계

PDF 페이지 이동마다 파일 전체 읽기·worker 문서 생성을 반복했고 OSMD 자동 resize listener가 화면 이탈 후에도 악보를 참조할 수 있었다. 전문 렌더러를 재작성하지 않고 PDF 문서/페이지 수명을 나누고, OSMD의 앱 소유 observer·취소 신호·clear로 교정했다. 최신 문서에 있는 dispose가 설치된 2.1.2에는 없으므로 실제 타입과 배포 소스를 기준으로 구현했다.

MXL은 전체 ZIP을 동기로 풀던 경로를 목록 조사와 선택 비동기 해제로 바꾸고 입력·출력 상한을 적용했다. Markdown은 내용이 같은 경우 재파싱을 생략하며, 사용하지 않는 zustand/Radix Tabs는 제거했다. [구조 가이드의 조사 표](./ARCHITECTURE_AND_CODE_GUIDE.md#라이브러리-비용과-수명-2026-11-12)에 유지/제거 이유와 회귀 근거를 함께 기록한다. PDF.js/OSMD 최초 로딩 및 저사양 실기기의 표시 시간은 이 호출 횟수 개선과 별도의 측정 대상이다.

추가로 이미지 Blob URL을 render/useMemo에서 만들던 경로를 effect 소유의 `ScoreImage`로 옮겨 StrictMode와 악보 교체의 URL 회수를 확인했다. 로컬 Node 26에서 Vitest/jsdom의 localStorage 초기화가 실패해 CI가 고정한 Node 22.23.2로 검증 환경을 맞췄다. 병렬 전체 실행에서 발생한 Editor 테스트 5초 초과는 assertion·timeout을 바꾸지 않고 worker 수를 2로 제한해 검증한다.

### 마디 구간 재생

선택한 마디를 여러 번 연습하려고 원본 템포맵에 반복 지시를 저장하면 합주용 원곡과 개인 설정이 함께 바뀐다. 독립 악보에서 유한 구간을 전개하고 개인·그룹 연습 버전에 구간을 저장하도록 했다. 음악에 쓰인 도돌이와 연습 회차를 별도로 표시한다. 검증에는 마지막 페르마타·쉼, 범위 밖 마디 건너뛰기, 새 회차 시작 박자, 저장본마다 다른 속도를 포함한다.

### 저음 여음과 실제 음 전환

필하모니아 G1 여음의 우발적인 G2 표시 한 창을 제거했다. 14개 녹음에서 정답 창은 361/418로 유지됐다. University of Iowa 48개 녹음의 단음 표시 수와 96개 연결 조건의 전환 시각은 기존과 동일했다. 바이올린에 새 옥타브 오류를 만든 다중 주기 후보와 실제 전환을 빠르게 하지 못한 진폭 증가 후보는 제외했다. [연구 원문·표본 정의·상세 수치와 재현 방법](../scripts/audio_quality/README.md#저음-여음옥타브-전환-검증)

### 앱을 시작할 수 있는 조건과 다음 실행에 필요한 파일

기존에는 캐시 정리, 서비스 워커 활성화, 화면 파일 가져오기 중 어느 단계에서 실패해도 같은 안내가 나왔다. 실패 단계를 나누고 각 단계의 응답을 최대 15초 기다린다. 열린 창 두 곳에서 동시에 구형 캐시를 지울 때 두 번째 창이 false를 받더라도 저장소를 다시 읽어 실제로 정리됐는지 확인한다.

설치 아이콘의 재실행과 브라우저 탭의 검증은 구분한다. 임시 WebKit 프로필에서는 모든 탭을 닫고 기다린 뒤 실행 파일이 남지 않은 경우가 있었다. 저장소가 유지되는 프로필에서 같은 화면을 열 수 있었어도 실제 iPad 홈 화면의 동작을 확정할 수 없다. [설치 및 다시 열기](./USER_GUIDE.md#pwa-설치)에서 연결을 끊기 전에 앱 파일과 개인 자료를 현재 창에서 따로 확인하도록 안내한다.

로컬 인증 웹은 Chromium에서 설정의 실행 파일을 확인한 뒤 오프라인으로 전환해 튜너를 열었다. 442Hz를 선택한 다음 새로고침과 전체 탭 종료 후 같은 브라우저 저장소에서 다시 열기를 거쳐 연결 복구까지 선택값이 유지됐다. 중앙 로그인은 브라우저 저장소와 서버 응답을 모의해 이미 인증한 창에서 연결을 끊는 경우, 저장한 세션이 있는 경우와 없는 경우의 새 시작 및 새로고침, 연결 복구 후 버튼 재시도를 확인했다. 실제 중앙 로그인 서비스와 설치 아이콘을 이용한 시험은 별도다.

실기기 검증은 브라우저·운영체제별로 다음을 기록한다.

1. 일반 탭·비공개 창에서 설치 메뉴의 유무를 확인한다. 각 환경에서 온라인으로 열고 시험용 악보, 메모, 앱 파일 확인 결과를 기록한다.
2. 설치 메뉴가 있으면 아이콘으로 열어 시작 주소 `/feelmyrythm/`, 독립 창 표시, 중앙 로그인 상태와 기존 자료 접근 여부를 확인한다. 일반 탭과 같은 저장소를 사용한다고 가정하지 않는다.
3. 창을 전부 닫고 온라인 재실행, 비행기 모드 재실행, 연결 복구 후 다시 열기를 순서대로 확인한다. 시작 문서 로딩, 인증, 악보와 메모 복원 결과를 따로 기록한다.
4. 이전 창에 저장하지 않은 시험 입력을 남긴 뒤 새 버전을 열어 자동 새로고침이 없는지 확인한다. 저장 후 닫고 같은 아이콘으로 다시 열어 새 버전과 자료를 확인한다.

## 13. 악보 반주와 연습 버전

macOS WebKit의 휴대폰·태블릿 화면 설정에서 12개 시나리오를 검증했다. 비공개 컨텍스트는 IndexedDB의 Blob/File 쓰기를 거부하고 ArrayBuffer는 저장했다. 대체 저장 후 PDF와 반주·연습 버전을 다시 열었고, 중복 키로 악보 가져오기가 실패해도 기존 악보와 맵 수가 유지됐다. 일반 프로필은 원래 Blob 형식 그대로 쓴 뒤 새로고침해 악보를 열었다.

휴대폰 홈의 탭·집중 화면·예비박·정지, 합성 입력과 튜너 기준음의 상호 배제, 주입한 권한 거절 뒤 재시도를 확인했다. 막 생성한 오디오 컨텍스트의 자동 시작과 즉시 닫기가 경합하는 WebKit 동작을 재현하고, 일시정지 완료 후 닫아 종료 상태를 유지했다. 두 화면 크기에서 150 BPM 악보의 75% 연습은 예비박 1.067초 뒤 0.533초 간격으로 피아노를 예약했고, 브라우저 마스터 출력에서 A4를 확인했다. 정지 후 오디오 일시정지, 악보 이탈 후 컨텍스트 종료도 확인했다. [재현 설정](../e2e/webkit.config.ts)


직접 작성한 8마디 이중주의 PDF와 MXL을 같은 음표 기준으로 검증했다. Audiveris 5.11.0은 화면 강조를 포함한 PDF에서 파트당 6마디와 잘못된 옥타브를 반환했고, 표시층을 뺀 인쇄본에서는 각 8마디와 C4·A4 각 16개를 읽었다. 악기명은 두 파트 모두 Voice였으므로 같은 이름이 겹치면 파트 ID를 함께 제공한다. 이는 입력 한 쌍의 결과다. 다른 출판 악보의 정확도는 별도 검증이 필요하다. 개인 PDF의 반주 연결을 해제하고 브라우저를 다시 연 뒤에도 저장된 버전의 반주·시작 마디·예비박과 원래 악보 설정이 독립적으로 복원되는 것을 Chrome에서 확인했다.

375×667·667×375 화면에서 서로 높이가 다른 32마디 PDF 두 페이지를 검증했다. 재생 시 16마디에서 예비박 뒤 17마디의 두 번째 페이지로 넘어갔다. 하단 악보 도구가 이전 페이지 버튼을 덮는 문제와, 가로 모드에서 고정 바가 본문 상단 여백만큼 마디 윗부분을 가리는 문제를 수정했다. 손으로 페이지를 탐색해도 재생이 계속됐고, 고정 바의 복귀 버튼을 눌러 현재 마디를 다시 표시했다. 별도 로컬 서버에서도 375×667의 두 사용자가 16마디에서 함께 출발해 2쪽에 도달했다. 단원이 키보드로 1쪽 1마디를 훑는 동안 리더와 양쪽 박은 계속 진행했고, 상단 세션 조작에서 복귀한 뒤 리더가 양쪽을 정지시켰다. [브라우저 회귀 검증](../e2e/page-follow.spec.ts)

독립 악보에서 180→240 BPM 두 구간을 50%로 재생했다. Chromium의 오디오 시작 시각에서 두 박 예비박 1.333초, 피아노 음표 간격 0.667초와 0.500초를 확인했다. 2·3마디의 커서 전환은 해당 마디 피아노 시작 시각과 350ms 이내였다. 원속도로 되돌린 첫 박 간격은 0.333초였다. 개인 PDF 버전은 65%를 복원했다. 별도 390px 리더·멤버 브라우저에서 원곡 100 BPM의 75% 버전을 저장하고 원곡을 160 BPM으로 수정한 뒤, 멤버가 다시 연 버전은 원곡 100 BPM과 재생 75 BPM을 복원했다. 이전 PostgreSQL 행은 속도 필드를 추가한 뒤 100%로 읽혔다. [브라우저 검사](../e2e/accompaniment.spec.ts) · [기존 데이터 이행 검사](../apps/server/tests/test_postgres_migration.py)

그룹 연습 버전은 리더와 멤버용 별도 Chromium 세션에서 검증했다. 리더가 이중주의 3마디, 예비박 끔, 피아노만 선택한 버전을 저장한 뒤 원본 템포를 105 BPM으로 변경했다. 멤버는 이름으로 버전을 열고 페이지를 새로 고친 뒤에도 3마디에서 피아노(440 Hz)만 재생했고, 현재 프로젝트 악보로 돌아가 105 BPM을 확인했다. 서버 통합 검사에서 마디 영역·번호 보정 보존, 승인 교체 후의 이전 음표 조회, 명시적 공개 해제 뒤 과거 반주 접근 차단, 리더/멤버/비구성원 권한과 악보 삭제를 확인했다. 별도 390px Chromium 멤버 세션에서 승인 교체 후 PDF 버전의 440 Hz 반주, 공개 해제 후 같은 URL에서 안내와 클릭 전용 동작을 확인했다. 격리된 PostgreSQL 17에서 새 스키마와 기존 테이블의 업그레이드 및 작업자 동시 처리를 확인했다.

표시한 PDF를 실제 브라우저에서 내려받아 PDF.js로 다시 열고 Poppler로 독립 렌더링했다. 90°·270° 회전과 서로 다른 CropBox가 있는 두 페이지에서 펜, ‘손을 가볍게’, ‘마침’이 작성한 위치에 표시됐다. 공개본은 비공개 글자를 제외했고, 구성원 사본은 자신의 글자만 추가했다. 다른 파트에서 작성한 공유 마디 표시는 대상 악보의 마디 번호 보정에 따라 옮겨졌다. 내려받은 네 사본의 원본 텍스트와 페이지 경계·회전은 원본과 일치했다. 그룹에서 멤버를 제거한 뒤 다시 내보내기를 누르면 새 다운로드를 거부했다.


### 튜너와 연습 버전의 반주 기준음

입력 요청을 취소하거나 트랙이 끝나면 이전 음을 지우고, 음 분석 중에는 대기 프레임을 한 개로 제한했다. 합성 마이크를 쓰는 [고정 목표음 시험](../e2e/ux-accessibility.spec.ts)은 마이크 수신자와 처리기 준비를 확인한 뒤 소리를 입력한다. 실제 연주자의 조율 안내 이해도와 기기별 반응 시간은 별도로 측정할 항목이다.

B♭ 클라리넷 이조가 들어 있는 압축 `.musicmxl`로 리더와 단원의 별도 계정을 시험했다. 수정 전에는 두 브라우저 모두 튜너를 442 Hz로 맞춰도 기보 B4의 실음 A4가 440.000 Hz였다. 수정 후, 390px Chromium과 WebKit에서 튜너가 442 Hz인 리더의 원본은 442.000 Hz, 415 Hz인 단원의 원본은 415.000 Hz였다. 리더가 443 Hz로 저장한 그룹 연습 버전은 같은 단원의 기기에서 443.000 Hz로 연주됐다. 단원의 튜너 설정은 415 Hz를 유지했다. 이전 데이터베이스에 있던 버전은 PostgreSQL 17에서 이행한 뒤에도 440.000 Hz로 재생됐다. 수치는 48 kHz 디지털 오디오에서 단음의 양의 방향 영점 통과 간격을 측정한 값이다. 휴대전화 스피커에서 녹음한 결과는 별도로 측정해야 한다.

### PDF 페이지 전환 중 악보가 비는 시간

390×844 CSS px, 화면 배율 3, Chromium의 CPU 속도 4배 제한 조건에서 공개 클라라 슈만 악보의 원본 PDF와 동일 악보의 300dpi 스캔 PDF를 비교했다. 두 페이지를 먼저 열어 기준 영상을 얻고 각 파일에서 두 쪽 사이를 8번 왕복 방향으로 넘겼다. 매 화면 프레임의 캔버스를 75×110 회색조로 축소해, 새 페이지와의 평균 차이가 두 기준 페이지 사이 차이의 10% 이하가 된 첫 프레임을 집계했다.

| 파일 | 기존 페이지 번호 변경부터 새 악보 확인 | 인접 쪽 준비 후 | 중간에 전체가 빈 프레임 |
| --- | --- | --- | --- |
| 벡터 원본 | 50.7–97.8ms | 5.6–7.6ms | 전환당 2개에서 0개 |
| 300dpi 스캔 | 119.9–148.3ms | 5.5–7.4ms | 전환당 5–7개에서 0개 |

WebKit 26.5에서도 390×844(화면 배율 3)와 768×1024(배율 2)에서 별도로 렌더링한 PDF.js 원본과 72회 대조했다. 대상 페이지는 모두 일치했다. 미리 그린 쪽으로 넘긴 32회에서 빈 프레임은 없었고, 휴대전화 크기는 3–16ms, 태블릿 크기는 2–19ms가 걸렸다. 연속으로 빠르게 넘기거나 화면을 회전하면 임시로 비는 프레임이 있었고 새 크기의 악보로 복구됐다.

표의 수치는 미리 그릴 시간이 있었던 인접 쪽의 결과다. 실제 태블릿의 화면 출력 지연, 첫 파일 열기, 400만 픽셀을 넘는 쪽, 여러 쪽을 건너뛰는 반복은 별도 조건이다. 자동 추적이 옮기는 쪽과 사용자가 수동 탐색으로 옮기는 쪽에는 같은 PDF 표면을 사용한다.

[두 파트 합주 시험](../e2e/session-score-follow.spec.ts)에서는 마디 위치가 다른 두 악보의 클릭 예약과 해당 마디의 PDF 색상, 화면에서 가리지 않은 위치, 첫 박의 강조를 함께 검사한다. 120 BPM, 2/4 여섯 마디를 두 번 연주하면서 확대된 피아노는 3마디, 회전하는 비올라는 4마디에서 1쪽에서 3쪽으로 이동한다. 기존 400만 픽셀 제한을 넘는 피아노 악보는 Chromium과 WebKit 모두 세 번의 비인접 전환에서 잉크가 사라지는 프레임이 있었다. 이 경우 400만 픽셀 안에 들어오는 축소본을 먼저 준비하고 670만 픽셀 상세 화면은 완성된 뒤 교체하도록 바꿨다. 회전 직후 미리 그릴 시간이 부족한 경우도 마지막 완성본과 해당 쪽 이름을 유지한다. 새 쪽의 마디·필기는 그 쪽을 표시할 때만 보인다. [시험 방법 및 측정 범위](../scripts/audio_quality/README.md#파트별-첫-박에서-실제로-보이는-쪽-확인)는 브라우저 내부 시각을 사용한다. 브라우저 시험만으로 디스플레이 발광과 스피커 출력 사이의 지연을 판정할 수 없다.

같은 300dpi 2쪽 PDF에서 20–23마디를 3/4, 90 BPM, 한 마디 예비박으로 8번 연주했다. Chromium 151에서 일반 CPU와 4배 제한으로 각각 66초 동안 48kHz 디지털 오디오 출력을 기록했다. 두 조건 모두 99개 클릭과 32번의 마디 방문이 정확했고 클릭 간격은 666.646–666.688ms였다. 연주 중 화면 폭을 네 번 바꿨을 때에는 그림 복구에 각각 최대 99.6ms와 134.0ms가 걸렸다. 그동안 클릭 누락·중복은 없었다.

#### 떨어진 쪽으로 돌아가는 반복과 건너뛰기

300dpi 악보 다섯 쪽을 묶어 예비박 뒤 1→2→3→4→5→2→5쪽으로 연주했다. 같은 악보를 변경 전후 빌드와 새 브라우저 프로필에서 각 두 차례 재생했다. 기존 빌드는 물리적으로 인접한 한 쪽을 준비해 뒤로 가는 5→2와 건너뛰는 2→5에서 모두 이전 쪽 그림이 남았다. 다음 화면 프레임은 두 브라우저 모두 흰색이었다. Chromium(390×844, DPR 3)은 목표 악보가 보이기까지 49.6–80.6ms, WebKit(820×1180, DPR 2)은 98–214ms가 걸렸다.

다음 연주 마디가 매핑된 쪽을 준비한 빌드에서는 비인접 전환 8번 모두 라벨이 바뀌는 시점에 준비한 그림을 복사했다. 첫 관측 프레임부터 목표 쪽이 보였고, 빈 프레임은 0개였다. 첫 프레임까지의 경과는 Chromium 7.5–13.2ms, WebKit 15–20ms였다. 매회 2/4 예비박 두 번을 포함해 디지털 출력에서 16번의 클릭을 확인했다. 간격은 499.98–500.02ms였고 수동 정지 뒤 추가 클릭은 없었다. 같은 Mac에 설치된 두 브라우저의 결과다. 실제 디스플레이 지연과 연주자가 다음 쪽 첫 음을 읽는 시간은 현장 평가 대상이다.

### 웹 앱 설치 후 오프라인에서 처음 여는 악보

서비스 워커가 앱을 제어하는 것을 확인한 뒤 악보 화면을 열기 전에 시험 서버를 종료했다. 새 악보 화면은 열렸지만 PDF.js 및 OSMD 동적 스크립트를 받아올 수 없어 PDF와 압축 MXL의 첫 표시가 실패했다. 웹 앱 설치 단계에 두 렌더러와 PDF worker를 포함했고, 서버를 종료한 같은 조건에서 PDF의 악보 픽셀과 MXL의 조판 SVG가 각각 나타났다. 이 빌드에서는 설치하는 파일이 3개 늘었다. 비압축 약 2.86 MiB, 로컬 gzip 압축으로 약 0.79 MiB다. 악보 원본과 반주 데이터의 공유 범위는 기존 계정별 저장 규칙을 따른다. [브라우저 회귀 검사](../e2e/pwa-upgrade.pwa.ts)

macOS WebKit 일반·비공개 프로필에서는 악보를 열기 전에 원점을 종료하고 새 탭에서 PDF 잉크 픽셀과 MXL의 조판 경로 171개를 확인했다. 일반 프로필은 브라우저 프로세스를 완전히 종료한 뒤에도 두 악보의 직접 주소와 새로고침이 동작했다. 이 측정은 데스크톱 WebKit을 사용했다.

공개 클라라 슈만의 300dpi 2쪽 PDF에 같은 판본의 성악·피아노 MusicXML을 연결해 개인 버전으로 저장했다. 원점 서버를 종료하고 새 탭에서 이 버전을 열어 20–23마디를 원래 70 BPM의 절반 속도로 6회 연주했다. 독립 브라우저 프로필 두 개에서 각각 약 129초 연주했고, 두 번 모두 48kHz 디지털 출력에서 예비박 3개와 피아노 510음의 기대 주파수 성분을 검출했다. 악보에서 독립적으로 센 85음씩 6회의 시작 시각과 MIDI 음높이가 모두 일치했고, 2쪽으로 여섯 번 이동했다. 80ms 간격의 화면 표본에서 다른 쪽이나 빈 그림은 관측되지 않았다. 자연 종료와 별도 수동 정지 후 새 오프라인 탭에서도 속도·파트·예비박을 다시 열었다.

### 여러 PDF가 있는 기기에서 악보 목록 열기

390×844 화면에서 2 MiB의 유효한 PDF 40개를 기기에 저장했다. macOS WebKit 비공개 창에서는 앱이 바이트 배열로 저장해 둔 PDF를 목록 조회 한 번에 40개 모두 복원하고, 자동으로 선택한 첫 악보를 다시 복원했다. 목록은 이름·종류·악기 등만 읽고 원본은 선택한 악보를 그릴 때만 읽도록 변경했다. 목록 원본 읽기 40개에서 0개, 첫 악보 표시까지 복원한 바이트는 82 MiB에서 2 MiB로 줄었다.

세 번의 중앙값으로, 파일 탭 40개가 나타나는 시간은 같은 WebKit에서 715ms에서 412ms로 줄었다. 일반 Blob을 저장한 Chromium에서는 531ms에서 362ms로 줄었다. 기존 v4 WebKit 저장소를 v5로 올린 후에도 40개 탭과 첫 PDF의 잉크 픽셀을 확인했다. 마이그레이션은 브라우저가 기존 레코드의 메타데이터를 한 번 색인하는 비용이 든다. [저장소 이행 검사](../apps/web/src/test/practiceLibraryUpgrade.test.ts)

### 연결이 끊긴 상태에서 악보 재생 시작

macOS WebKit에서 설치한 앱의 개인 버전을 저장하고 시험 서버를 종료했다. 새 탭에서 저장본을 연 뒤 브라우저를 강제 오프라인으로 설정하고 8마디 이중주를 재생했다. 수정 전에는 악보 커서가 1–8마디로 이동했지만 클릭은 예비박 첫 소리만 예약됐고 피아노 음은 0개였다. 수정 후에는 예비박 2개를 포함해 클릭 18개와 A4 피아노 16음이 0.4초 간격으로 예약됐다. 이 검사는 브라우저 오디오 엔진으로 전달한 음과 시각을 대조했다.

서버만 중지했을 때 두 브라우저는 기존 Blob 워커를 열었다. WebKit의 오프라인 에뮬레이션까지 적용하면 첫 실행이 실패했다. 사전 캐시한 URL 워커도 같은 조건에서 실패했고, 동일한 상수 코드를 담은 data URL 워커는 응답했다. 오프라인으로 시작한 첫 워커가 첫 응답 전에 실패한 경우에만 한 번 재시도한다. 정지하거나 새 재생을 시작하면 오래된 워커의 응답은 무시한다. [악보 설치·재생 검사](../e2e/pwa-upgrade.pwa.ts)

같은 조건에서 튜너도 확인했다. 수정 전 WebKit은 기기 입력 스트림을 한 번 열고 나서 신호 수집 모듈을 로드하지 못해 마이크 오류를 표시했다. 수정 후에는 입력을 다시 요청하지 않고 측정했다. 아이오와대의 B♭ 클라리넷 B♭3, F 호른 F3, E♭ 알토색소폰 E♭4 녹음을 가상 마이크로 전달하니 기보음은 각각 C4·C4·C5였다. 음이 실제로 시작한 0.5–1.5초 뒤의 화면 판독은 Chromium 48/48, macOS WebKit 43/43에서 기보음과 일치했다. 시작점은 10ms 구간의 첫 RMS 0.01 초과로 정했다. 클라리넷 파일은 처음 0.78초에 음이 없어 파일 첫 시각 기준으로는 대기 표시도 관찰됐다. 양쪽 모두 마이크 스트림을 한 번만 요청했고 정지하면 트랙이 종료됐다. [원 녹음과 측정 절차](../scripts/audio_quality/README.md#관악기-녹음과-이조악기-음계)

### 서버를 종료한 뒤 19분간 저장한 피아노 반주 연습

클라라 슈만의 〈Ich stand in dunklen Träumen〉 원본 MXL에서 피아노만 선택했다. 튜너 442 Hz, 연습 버전 443 Hz, 원곡 70 BPM의 50%, 1–37마디 여섯 회와 3박 예비박을 저장했다. 시험 서버를 종료하고 새 탭에서 저장한 버전을 다시 열었다. 연주 길이는 19분 6.86초였다. [원본 MXL](https://github.com/OpenScore/Lieder/blob/38c5db510224d9facdc4b08d741fc788cfb58ea8/scores/Schumann%2C_Clara/6_Lieder%2C_Op.13/1_Ich_stand_in_dunklen_Tr%C3%A4umen/lc5133602.mxl)

원본의 음명·옥타브·성부별 박 위치와 붙임줄을 별도로 읽으면 피아노의 음 시작은 한 회 845개다. Chromium은 여섯 회의 5,070음을 모두 맞는 음높이와 시점에 예약했다. 클릭 669개, 화면의 222마디 방문도 악보 순서와 일치했다. 약 0.5초마다 읽은 2,255개의 디지털 출력 표본 중 2,254개에서 소리가 검출됐다. 이 측정은 소리마다 스피커 발음 시각을 잰 결과와 구분한다. Chromium은 시험 서버로의 요청에 실패했지만 이 새 탭에서 `navigator.onLine`은 참이었다.

macOS WebKit에서도 같은 버전이 5,070/5,070음, 669/669클릭, 222/222마디를 같은 순서로 마쳤다. 디지털 출력 표본은 2,249개 중 2,239개가 비무음이었다. 두 엔진 모두 늦게 예약한 피아노 음은 0개였다. WebKit은 서버가 종료된 채로 새 탭에서 악보를 연 뒤 첫 피아노 음부터 브라우저의 추가 네트워크 차단도 적용했다. 두 장시간 시험은 오프라인 워커 복구 전 번들로 측정했다. 이전 절의 8마디 시험은 수정 전후 번들 각각에서 첫 예비박 전부터 네트워크 차단을 적용했다.

### 개인 연습 버전의 목록 표시

개인 버전을 정리하면서 분류 정보와 첨부까지 매번 다시 기록하면 WebKit이 이전 Blob을 거부할 수 있다. 분류의 기준을 요약으로 정하고, 열 때는 상세와 요약을 한 번에 읽는다. 같은 이름으로 다른 탭에서 정리하면 충돌 항목을 나누어 선택한다. [기존 라이브러리 이전 시험](../e2e/library-upgrade.spec.ts)에서 WebKit의 이전 탭을 닫고, 쉼표가 포함된 태그로 65% 속도·예비박 끔 버전을 찾아 연 뒤 이름을 변경했다. 이 버전을 삭제한 뒤에도 원래 악보가 선택된 상태를 확인했다.

390×844 Chromium에서 저장된 MXL 연습 설정을 기준으로 이름·그룹·태그가 다른 개인 버전 1,000개를 넣었다. CPU 4배 제한으로 목록 열기, 1개를 찾는 검색, 전체 결과 복귀를 새 브라우저 저장소에서 세 번 측정했다. 전체 설정을 검색하고 한 페이지에 25개만 그리도록 바꾼 뒤, 목록 영역 DOM 요소가 7,052개에서 231개로 줄었다. 첫 결과를 그릴 때까지 316–337ms에서 71–92ms, 검색 해제 후에는 283–308ms에서 33–35ms로 줄었다. 색인과 파일 저장 방식은 동일한 조건에서 비교했다.

### 연습 구간과 공유 해제 뒤 재생

[연습 버전 시험](../e2e/music-library.mjs)에서 Chromium과 임시 SQLite 서버를 사용했다. 개인 원본을 총보·Viola·마디 보정 0에서 파트보·Oboe·보정 1로 바꿨다. 이전 버전을 복제한 사본은 총보·Viola·보정 0으로 열렸고 Viola로 검색됐다. 악기와 종류가 없는 옛 기록은 사용자가 확인한 뒤에만 원본의 두 값을 가져왔고, 사본의 보정 0은 유지됐다.

첫 마디가 4박을 넘는 첼로 파트는 해당 마디를 포함하면 구간 적용과 재생·저장이 차단됐다. 둘째 마디만 2회 지정한 개인 사본과 그룹 버전은 각각 493.88Hz 음을 2초 간격으로 두 번 예약했다. 리더가 공유를 해제한 뒤 단원이 같은 탭에서 다시 열거나 새로고침하거나 다른 버전을 거쳐 열면 세 경로 모두 반주 음 없이 0.5초 간격의 클릭 8개만 예약했다. 클릭과 반주의 출력 신호는 브라우저 안에서 확인했다.

한도 초과 안내를 한국어로 바꾼 뒤 연습 구간 화면은 예전 영문 문구를 찾다가 일반 오류를 표시했다. 코어가 마디 순서와 마디 방문 수, 클릭 수 오류에 개별 코드를 붙이도록 바꾸고 화면에서 해당 코드로 복구 방법을 고르게 했다.

### 메뉴와 알림 확인

격리된 Chromium 151에서 한글 116자 이름으로 폭 256~2560px의 열 가지 창과 글자 크기 100%·200%를 조합했다. 프로젝트 화면에서 가로 넘침과 상단 버튼 겹침은 없었고 곡 제목 링크의 최소 높이는 48px이었다. 80곡 중 74번째 일지를 열고 뒤로 갈 때 하위 요청을 950ms 지연시켰다. 목록을 기다리는 동안 0px이던 스크롤이 원래 9244px로 돌아왔고 본문에 초점이 남았다. 여섯 가지 화면에서 메뉴·알림 사이가 겹치지 않았으며 알림이 없을 때와 닫은 뒤 원래 조작에 초점이 유지됐다. 서버 응답은 로컬 모형을 사용했다. 실기기 화면 읽기와 실제 힌지 동작은 별도 확인 대상이다.

### 그룹 관리와 프로젝트 목록

격리된 SQLite에서 두 대상에게 동시에 소유권을 넘기는 요청 중 하나만 성공하고 소유자도 한 명임을 확인했다. 이전 소유자의 계정을 삭제한 뒤 그룹과 악보가 남고, 그룹 나가기 후 다른 그룹의 할 일은 계속 배정되어 있었다. 웹 시험에서는 완료된 그룹이 먼저 나타나고 12초를 넘긴 하위 요청만 누락으로 표시됐다. 운영 PostgreSQL의 동시 이전은 이번 시험에 포함하지 않았다.

격리한 PostgreSQL 17.9에서 같은 두 소유권 이전 요청의 응답은 200과 403이었고 이전 소유자가 탈퇴한 뒤에도 악보가 남았다. 이와 별도로 담당자 변경 중 같은 멤버를 제외할 때 서버가 서로 다른 순서로 잠금을 기다리며 교착 오류를 낸 상황을 재현했다. 담당자 계정과 멤버십을 먼저 잠그도록 맞춘 뒤에는 멤버 제외가 성공하고 이전 시각의 편집 요청은 409로 거절됐다. SQLite와 PostgreSQL 모두 1곡과 50곡에서 목록 요청당 전체 SELECT 5회, 집계 1회를 관측했다.

그룹 편집 창에서 먼저 보낸 요청 하나가 나중에 연 다른 항목의 입력까지 잠갔다. 저장 경로별로 진행 상태를 분리한 뒤 성공·403·일반 실패 세 경우 모두 다음 창의 입력값과 초점이 유지됐다. 같은 이름의 프로젝트 두 개는 번호로 구분했고 취소, 확정, 응답 대기 중 재선택을 거쳐 지정한 프로젝트에만 삭제 요청이 한 번 전송됐다. 로그인과 서버 응답을 모의한 화면 시험에서 그룹 버전의 검색 조건과 페이지, 비회원 접근 거부, 팀 일지 저장 경로를 확인했다.

### 그룹 연습 버전의 태그와 검색

추가로 격리된 SQLite와 웹 컴포넌트에서 같은 저장 요청 재전송, 태그 충돌 시 입력 유지, 저장 중 대화창 닫기, 삭제가 끝나기 전 다른 버전으로 이동하는 경로를 확인했다. 그룹 버전 화면에 보이는 마디 매핑 번호는 저장한 버전에서 읽는다. 원본 복귀 때 마디 위치와 권한을 다시 읽는 회귀 시험을 추가했다. 아래의 기존 브라우저·PostgreSQL 기록은 이전 검증이다.

PostgreSQL 17.9와 서로 다른 리더·단원 브라우저에서 리더가 바이올린 파트보로 그룹 버전을 저장한 뒤 원본을 첼로 총보로 변경해 두 번째 버전을 저장했다. 단원은 바이올린·파트보 조건으로 첫 버전만 찾았고, 첼로·총보 결과에서는 두 번째 버전과 현재 원본 기준으로 분류한 구형 버전을 구별했다. 각 결과를 열어 저장 당시의 악기·종류 또는 구형 버전의 미기록 표시를 확인했다.

리더와 단원이 별도로 로그인한 1024px·390px 브라우저에서 27개 버전을 25개와 2개로 나누어 확인했다. 태그를 고르면 첫 결과로 돌아가고, 검색어나 총보·파트보 조건과 함께 쓸 수 있었다. 다른 리더가 먼저 수정한 경우 서버가 충돌을 알렸고 최신 태그를 다시 확인해 같은 버전에 저장했다. 쉼표가 있는 태그 이름, 템포, 선택한 파트와 키보드 초점도 보존됐다.

Apple M1의 PostgreSQL 17.9에서 준비된 버전 1만 개에 태그 65종을 붙이고, 준비 중인 300개와 다른 그룹의 3천 개를 함께 배치했다. 실제 API로 10가지 조건을 32번씩 조회해 320개 응답의 ID·순서·커서·빈도순 상위 24개 태그를 별도로 계산한 값과 비교했다. 모두 일치했고 악보 파일·반주 XML·마디 좌표는 읽지 않았다. 캐시가 데워진 상태에서 요청을 한 번에 하나씩 보낸 결과, 응답 시간의 중앙값과 95백분위는 첫 페이지 28/62ms, 다음 페이지 29/48ms, 태그·검색어·종류 조합 49/73ms였다. 희귀 태그 이름을 자유어로 찾은 경우 77/106ms, 최댓값은 273ms였다. 실제 운영 장비의 동시 요청 부하는 별도 측정 대상이다.

## 연습 데이터 경합

오래된 탭의 전체 목록 저장, 업로드 완료 응답 유실, 계정 변경 직전의 요청 재전송에서 데이터가 유실되거나 다른 사용자에게 귀속될 수 있었다. 각각 저장 시점의 최신 상태 확인, 완료 악보에 대한 대기 전용 취소 차단, 로그인 범위를 벗어나는 재시도 차단으로 처리한다. 확인 범위와 남은 검증은 [감사 진행표](ai/AUDIT.csv)에서 관리한다.

### 두 탭에서 연습 사본과 기기 원본을 함께 사용한 경우

두 PDF에 연결한 100 BPM 원본을 첫 탭에서 95 BPM으로 연습하고, 둘째 탭에서 원본을 108 BPM으로 편집했다. 저장된 두 버전은 정확했지만 첫 탭에서 **원본으로 돌아가기**를 누르면 처음의 100 BPM이 나타났다. 복귀 시점에 기기의 최신 원본을 읽도록 고친 뒤 Chromium·WebKit·Firefox에서 108 BPM이 열렸다. 두 악보의 연결은 원본을 가리켰고 연습 사본은 95 BPM을 유지했다. [브라우저 회귀 시험](../e2e/tempo-integrity.spec.ts)은 새로 불러온 악보의 연결과 두 맵의 실제 저장값도 비교한다.

### 파일 복구와 연주 범위 확인

한 마디에 쉼표 하나를 넣은 18마디 시험용 MusicXML에 반복 7개를 겹쳐 연주 순서가 정확히 100,000마디가 되도록 구성했다. 이 파일은 저장한 뒤 다시 열렸고, 끝에 한 마디를 추가한 파일은 기존 악보와 맵을 바꾸지 않고 거절했다. 이미 저장된 맵에 과도한 반복이 있는 상황도 재현했다. 악보는 볼 수 있었고, 연결을 해제하면 다시 재생을 준비할 수 있었다.

못갖춘마디와 분할을 포함한 250,000개의 클릭 위치는 저장할 수 있었다. 재개 전 예비박으로 네 번을 더하고 페르마타로 세 번을 빼면 한도보다 한 번 많아 가져오기가 차단됐다. 기존에는 내부 오류 이름이나 JSON 형식 오류처럼 보이던 안내를 바꿔 용량·형식·마디·클릭 수에 맞는 이유를 제공한다. [축소한 한도의 단위 시험](../packages/core/test/timeline-limits.test.ts)에서는 초과를 확인한 뒤 개별 마디의 박 계산에 들어가지 않는지도 확인했다.

## 2026-12-30 상태 복구 시험

격리된 PostgreSQL 17에서 삭제 검토 후 범위 변경과 요청 도달 전후의 연결 단절을 나눠 확인했다. Redis를 공유하는 두 서버에서 참석 만료와 새 기기 교체를 따로 검증했다. 합주 웹 시험에서는 단순 재연결 문구 확인 이후에도 방 응답과 조작 가능 여부를 점검하도록 확장했다. 실제 기기별 결과는 진행표에 별도 기록한다.

## 같은 기기에서 열린 연습일지

Mac의 WebKit 두 탭에서 동시에 기록할 때 잠금을 얻은 뒤에도 두 번째 탭이 첫 쓰기 직후의 오래된 localStorage 값을 읽었다. 두 번 저장했지만 기록이 하나만 남았다. 최신 목록을 읽는 일과 쓰는 일을 IndexedDB 트랜잭션 하나로 묶었다. 탭 두 개가 동시에 저장하는 실험을 네 번 이어서 양쪽 목록이 2·4·6·8개로 증가하는 것을 확인했다. 구형 사본을 해석하지 못할 때는 쓰기를 막았다.

배포 검사는 격리 후보의 의존성 확인과 실제 공개 응답의 버전 대조를 구분했다. 임시 서버를 중지한 뒤 같은 파일·DB로 새 앱을 실행하고, 내려받은 악보의 내용과 삭제 후 404 응답을 확인했다. 실제 배포기와 서명 앱 검증은 따로 남아 있다.

## 2026-12-30 입력 손실과 합주 지연의 분리 검증

설정을 버린 직후 뒤로 가면 이전 이동이 다시 실행되는 Chromium 사례를 재현했다. 이동 전에 편집 상태를 먼저 정리하고 원래 목적지가 맞는지 확인했다. 같은 문구의 메모를 삭제할 때는 마디 번호로 구별하고 취소 시 초점을 복구했다. 자동 인증 만료와 명시적 로그아웃의 처리도 분리했다.

SQLite·격리 PostgreSQL·Redis를 포함한 서버 368개 시험이 통과했다. 두 번째 장시간 합주 시험에서 누락·중복은 관찰되지 않았으나 브라우저 추정 시차가 10ms를 넘은 박이 810쌍 있었다. 52번의 큰 시계 변화 중 50번은 독립적인 관찰 시계에서도 확인됐다. 실제 기기 측정이 남아 있어 보정 속도를 변경하지 않았다.

## 이동 지시의 저장과 교정한 파트의 미리듣기

네 가지 합성 MusicXML을 서버 파서로 읽어 [악보 검토 화면](../apps/web/src/pages/ScoresPage.playback.test.tsx)에 넘겼다. 검토 화면의 첫 저장 요청을 메모리 SQLite에 기록하고 새 세션에서 버전 1을 다시 읽었다. 코어의 방문 순서는 화면과 같았다. D.C. al Fine은 9마디 18초, D.S. al Coda는 10마디 10초, 중첩 도돌이는 12마디 36초, 1·2번 괄호는 6마디 6초였다. 이미지에서 기호를 인식하는 과정은 포함하지 않았다.

같은 합성 자료 33개를 웹과 서버에서 각각 읽었다. 부분 누락, 다른 번호, 반복 목적지, 부호화와 압축률을 구분해 23개는 XML·파트·진입 시각이 일치하고 10개는 같은 이유로 중단됨을 확인했다. 이 중 16개를 개인 화면에서 IndexedDB 모형에 저장하고, 프로젝트 화면의 첫 저장 요청을 메모리 SQLite에 기록한 뒤 양쪽을 다시 읽었다. 한글 제목·연주 순서·예약 시각을 대조했다. 파트별 정렬과 마디별 누락 회귀는 [웹 시험](../apps/web/src/lib/musicxml-measure-alignment.test.ts)과 [서버 시험](../apps/server/tests/test_musicxml_parser.py)에 있다.

8·80마디의 개인 악보는 PDF 그리기를 대체한 화면에서 각각 임시 64마디를 확인하고 연결했다. 마지막 두 마디를 3회·75%로 저장한 사본에서 같은 값이 돌아왔다. 80마디의 구간을 적용하고 8마디를 연결했다가 원래 맵을 다시 연결하면 이미 해제한 구간이 살아나던 문제가 있었다. [독립 악보 화면 시험](../apps/web/src/pages/ScoresPage.playback.test.tsx)에서는 이제 다시 연결해도 전체 악보 모드가 유지되고 현재 위치가 새 길이를 넘을 때 첫 마디로 이동할 수 있다.

[추가 악장 다운로드 시험](../apps/web/src/components/OmrMovementDownload.test.tsx)에서 앞 여덟 글자가 같은 세 작업으로 두 곡과 재분석 파일 이름을 확인했다. 작업 번호 전체를 사용해 이름 세 개를 구별한다. 새 작업이 마디 위치만 담은 경우와 실패한 경우, 다음에 다른 후보가 온 경우의 응답은 [서버 악장 시험](../apps/server/tests/test_omr_movement_files.py)에 있다.

[반주 승인 화면](../apps/web/src/components/RecognizedAccompaniment.test.tsx)의 파일 선택과 미리듣기 취소에는 본문 전송이 없었다. 분석 요청과 공유 요청에서 실제 클라이언트가 만든 파일 필드와 본문을 꺼내 격리된 서버 시험에 전달했다. 분석만 했을 때 단원에게 공개되지 않았고 공유 후에는 두 파트와 선택한 둘째 파트의 검토 표시가 함께 돌아왔다. [서버 승인 회귀](../apps/server/tests/test_omr_review.py)는 두 리더의 교차 수정, 원본·별도 파일·길이 교정본이 연결된 연습 버전과 전체 공유 해제를 검사한다.

[반주 교정 화면](../apps/web/src/components/RecognizedAccompaniment.test.tsx)에서 플루트만 선택한 뒤 피아노 첫 음을 A4에서 B4로 바꿨다. Chromium의 오프라인 오디오 그래프에서 첫 박에는 기존 플루트 D5와 교정한 B4가 함께 들리는 파형이 생겼다. 다음 박의 A4는 유지됐다. 다른 파트를 먼저 고른 상태에서도 피아노에만 있는 마디 길이 초과를 공유 전 표시하고 서버 쓰기 요청을 차단했다. [디지털 파형과 측정 범위](../scripts/audio_quality/README.md#교정한-반주와-무음-박의-브라우저-오프라인-출력)를 참고한다.

## 무음 설정과 실제 클릭 수

120 BPM·4/4 여덟 마디의 2·4박을 무음으로 설정했다. 예비박 넷을 포함해 18초 동안 36개 박이 화면에 전달됐다. [오프라인 파형 검사](../scripts/audio_quality/README.md#무음-박과-예비박의-오프라인-파형-검사)에서는 웹이 만든 버퍼와 Android 믹서, iOS용 재생 노드 모두 20회만 울렸다. [화면 시계 시험](../apps/web/src/lib/useMetronome.test.ts)은 마지막 마디의 무음인 4박까지 화면 위치가 맞고 진동 요청도 20회임을 확인한다.

## 출력 보정의 입력 경계와 측정 장치

오디오 시계가 5초이고 출력 지연이 25ms인 조건에서, 초 단위 예약 시각을 다시 밀리초로 환산하면서 정확히 200ms 이른 탭, 450ms 늦은 탭, 200ms의 표본 차이를 거부했다. 두 시계에 같은 대기 시간을 더하고 허용 범위를 비교할 때 시각 차이의 소수점 오차를 정리했다. 측정 화면을 다시 열 때 무선 이어폰을 적용해도 내장 스피커로 표시되던 이름도 현재 선택과 맞췄다.

[보정 화면 회귀 시험](../apps/web/src/pages/CalibrationJourney.test.tsx)은 가상 시계, 합성 출력 장치, 메모리에 만든 IndexedDB를 사용한다. 같은 목표 시각에서 자동, 내장 0ms, 무선 +45ms, 내장 복귀에 따른 첫 클릭 예약 시각은 각각 5.810초, 5.975초, 5.920초, 5.975초였다. 자동으로 돌아가면 다시 5.810초였다. 비로그인 상태에서 저장한 값과 한 계정의 서버 응답은 계정을 전환하거나 연결을 끊어도 분리됐다. 실제 스피커로 소리가 도착한 시각은 이 시험으로 측정할 수 없다.

## 실제 클릭 사이의 보정 상한

출력 시각을 관측할 때 변화량을 제한해도 두 클릭을 예약하기 전에 관측이 여러 번 발생하면 두 박 사이에 변화량이 누적됐다. 120 BPM에서 500ms 간격에 적용할 상한은 4ms인데 단위 시험에서 6ms까지 이동했다. 예약하는 순간 이전 박과의 간격을 기준으로 한 번 더 제한했다. 불균등한 분할, 이미 예약한 두 박 사이의 화면 위치, 다음 클릭만 취소하는 시험을 포함해 오디오 94건이 통과했다. 브라우저 추정 출력 시차는 별도 측정 대상이다.

### 더보기와 그룹 창을 실제 브라우저에서 확인한 결과

제목에 첫 초점을 두어도 WebKit에서는 Tab을 누를 때 템포맵부터 설정까지 건너뛰고 테마 버튼으로 갔다. 링크에 기본 탭 순서를 명시하니 세 브라우저에서 모두 순차 이동했다. 새 그룹은 React가 입력칸을 먼저 활성화해 창을 연 버튼을 기억하지 못했다. 입력칸 수동 초점 지정을 제거하고 대화상자의 첫 입력 이동을 사용했다. 배경 누르기는 실제 배경 요소가 조작 가능할 때 수행한다. Chromium·Firefox·WebKit에서 두 경로를 각 두 번 반복한 12건이 통과했다.

### 긴 악보의 좌표 오차와 창 닫기 순서

비율로 지정한 변환 기준점은 WebKit에서 기준 음표와 약 29px 어긋났다. 페이지 종횡비와 입력 y 좌표로 이동량을 직접 상쇄한 뒤 같은 절차에서 Chromium·Firefox·WebKit 모두 3px 미만이었다. 늦게 닫힌 창이 새 창의 초점을 빼앗는 경우도 재현해, 복귀 후보가 현재 창 안에 있는지 추가로 확인한다.

### 2027-01-01 악보 사본과 지연된 전송

파트 전환 시험은 첫 실행에서는 통과했지만 재실행 때 End를 누른 뒤 마지막 탭의 초점이 사라졌다. Home 처리 중 예약된 이전 화면 갱신을 End 직후로 늦추어 재현했다. 선택된 탭이 바뀐 직후 초점을 반영하도록 바꿨다. Chromium·WebKit·Firefox에서 지연 재현과 좁은 목록, 실제 악보의 키보드 전환을 함께 확인했다.

서버가 삭제를 거부해도 이전 리더의 관리 버튼이 다시 나타났다. 요청 중 버튼 이름이 달라져 단순히 버튼이 사라졌는지만 검사하면 이 문제를 놓쳤다. 지금은 접근 정보를 다시 읽고, 단원으로 확인된 경우와 열람도 거부된 경우를 구분한다. 템포맵 파일을 읽는 중과 교체 대화상자에서 기다리는 중에는 같은 계정의 역할도 바뀔 수 있어 두 시점에 모두 권한을 다시 확인한다.

빈 목록도 유효한 사본이라서 유무만으로는 내용을 설명할 수 없었다. 악보와 필기의 저장 상태를 따로 유지하고 브라우저 세 종류에서 복구를 확인했다. 삭제 응답이 늦어서 이미 지워진 임시 키가 다시 생기는 경합은 삭제를 시작한 시각을 기준으로 재확인한다. 모의 전송에서 단건 및 묶음 처리 모두 재삭제했다.
