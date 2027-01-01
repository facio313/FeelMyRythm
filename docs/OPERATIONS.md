# FeelMyRythm 운영 준비 및 검증

## 독립 Apple 앱의 로컬 빌드

[빌드와 기기 실행](../apps/apple/README.md)은 웹 배포와 분리한다. `corepack pnpm test:apple`을 실행해 공용 코어가 생성한 자원과 Swift 테스트를 확인한다. `build:app`은 로컬 서명한 Mac 앱과 ZIP을 만들며 압축 해제 후 서명을 재검사한다. `build:ios`와 `build:ios:sim`은 각각 기기와 시뮬레이터용 무서명 앱을 만든다. 개발 팀 등록, 프로파일 발급, 기기 설치, 공증 및 스토어 등록은 자동 실행하지 않는다.

데스크톱 파일 동기화가 Xcode의 프로젝트 읽기를 막을 때도 빌드할 수 있도록 스크립트가 소스와 앱 자원 사본을 임시 경로에서 빌드한다. 로컬 인증 서버나 운영 자격증명은 필요하지 않다.

dev는 로컬 계정과 별도 개발 서버를 사용한다. main에서 설치용 Apple 앱을 만들 때는 로그인 설정이 sso인지 확인한다. 운영 nginx는 /feelmyrythm/apple-session.html을 인증 뒤 제공한다. 이 파일은 앱 설치 캐시와 페이지 대체 경로에서 제외한다. 미인증 요청은 중앙 로그인으로 돌아가고 승인된 계정은 연결 페이지, 앱 SSO 교환, 사용자 프로필과 그룹 조회 순으로 확인한다. 중앙 시스템의 모바일 전용 경로는 독립 Apple 앱에 필요하지 않다. 기존 Capacitor 출시 요건은 별도로 유지한다.

검증 워크플로는 SwiftUI 앱의 Swift 검사, 오프라인 파형, iPhone과 iPad 시뮬레이터 시작을 검사한다. 기기 서명과 실제 로그인, 두 기기의 출력 시차는 이 단계에서 판정하지 않는다. iOS 기기 목록은 입력이 끝날 때까지 기다리고 Android Cordova 테스트 모듈은 Kotlin BOM 1.8.22로 중복 클래스를 방지한다.

## 현재 중앙 계정·단일 서버 로컬 저장 운영

`bonifacio.work` 배포는 단일 서버 운영 자세로 `production`, `PORTFOLIO_BRANCH=main`, `PORTFOLIO_AUTH_MODE=sso`, `FMR_DEPLOYMENT_PROFILE=managed_local_sso`를 명시한다. 이 프로필은 S3·앱 SMTP를 아직 못 갖춘 임시 우회가 아니라 중앙 계정과 서버 전용 local object volume을 결합한 지원 구성이다. `scripts/portfolio-auth-mode.sh check`가 실패하거나 canonical 값이 빠진 packaged/container 실행은 중단하며 development fallback을 사용하지 않는다.

- `FMR_STORAGE_BACKEND=local`, `FMR_LOCAL_UPLOADS_DIR=/data/uploads`와 사전 생성된 external named volume `feelmyrythm-fmr-uploads`를 사용한다. runtime image가 UID/GID 10001 소유의 mount point를 제공한다. External 선언 때문에 Compose는 이 volume을 만들거나 `down -v`로 삭제하지 못하며, volume이 없으면 배포가 fail-closed한다.
- DB에는 `/data/uploads`나 Docker host의 mountpoint를 기록하지 않는다. `Score.storage_key`/`staging_key`가 backend-neutral 상대 object key를, `StorageDeletionJob`이 삭제 outbox를 맡는다. 현재 악보 파일 범위에서는 이 두 테이블이 권위 파일 관리 모델이므로 중복 `files` 테이블을 추가하지 않는다.
- 공개 register, verification resend, password reset, mail 기반 account-delete challenge는 닫는다. SMTP sender 대신 signed URL을 출력하지 않는 disabled sender를 사용한다.
- 운영 사용자 계정은 Bonifacio 관리자에서 관리하고 첫 trusted SSO exchange가 앱 row를 verified·active·SSO-only 상태로 자동 provision한다. 앱 DB에 운영 password를 seed/reset하는 bootstrap 경로는 두지 않는다.
- `bonifacio.work` browser 배포는 canonical `main/sso`에 맞춰 legacy adapter `FMR_SSO_ENABLED=true`, `VITE_FMR_SSO_ENABLED=true`, `VITE_FMR_MANAGED_LOCAL_SSO=true`도 함께 고정한다. 어느 adapter든 canonical mode와 다르면 server startup 또는 web build를 실패시킨다. `/api/auth/sso`는 stable `Remote-User` subject를 먼저 찾고, 미연결 unique email owner를 한 번 link하거나 새 중앙 identity를 storage profile과 무관하게 verified active 앱 user로 provision한다. subject와 email이 서로 다른 row를 가리키면 409로 실패한다. 웹은 같은 tab에서 SSO bootstrap을 single-flight로 실행하고, 저장된 atomic app session이 있으면 먼저 `/api/users/me`와 필요 시 refresh를 호출해 현재 edge subject 아래 검증한다. 권위 있는 401일 때만 `/api/auth/sso`를 다시 교환하며 일반 API 사용 중 refresh 401도 app을 차단한 채 현재 identity로 rebootstrap한다. network/5xx/conflict는 anonymous 앱으로 통과시키지 않고 재시도 화면에 머문다. local login·Google·email recovery·account deletion은 403으로 닫는다. logout은 앱 refresh revoke와 local storage cleanup을 기다리되 3초 bounded abort 뒤 중앙 SSO session도 끝낸다.
- 앱 전용 edge secret은 `openssl rand -hex 48` 같은 CSPRNG로 생성해 secret 본문에 trailing newline 없이 저장한다. rootless host 파일은 작은 regular file, `cks:cks`, mode 0640으로 만들고 경로만 Compose interpolation용 `FMR_SSO_EDGE_SECRET_FILE`에 둔다. Compose는 서버를 비-root UID 10001, GID 0으로 실행하며 read-only bind는 container의 `/run/secrets/fmr_sso_edge_secret`에서 `root:root` mode 0640으로 보여야 한다. 서버는 owner/group/mode와 effective GID 0을 시작 시 검증한다. secret 본문을 Compose·`.env`·nginx access log·CI output에 넣지 않는다. 환경변수 `FMR_SSO_EDGE_SECRET`은 개발/격리 테스트 fallback일 뿐 운영 기본이 아니다.
- outer trusted proxy는 client가 보낸 `Remote-*`와 `X-Portfolio-Edge-Secret`을 제거·덮어쓰고, auth_request 결과의 subject/email/name/groups와 위 파일의 앱 전용 secret을 loopback fmrWeb에 전달한다. 내부 nginx는 API와 WebSocket upstream 모두에 이 header를 명시 전달한다. 서버는 SSO exchange, 모든 bearer HTTP API, refresh, logout과 room·annotation WebSocket의 first-frame token 인증에서 secret, `Remote-User == User.sso_subject`, v2 role prefix와 app entitlement를 함께 검사한다. v2 wire 형식은 최대 1024자의 `user[,admin[,chief-admin]],portfolio-v2[,ordered access-* subset]`이며 non-chief는 `access-feelmyrythm`, chief는 explicit grant 없는 exact role+marker를 요구한다. exact v1 `user`, `user,developer`, `user,developer,admin`만 전환 호환하고 각각 user, user, chief-admin으로 축소·매핑한다. 형식 오류는 401, 유효하지만 앱 grant가 없으면 403이다. `/api/health`와 명시적 public HTTP 경로만 예외다.
- SSO startup은 password 또는 Google subject가 남은 User의 credential을 비우고 auth generation을 올린 뒤 해당 refresh row를 제거한다. revoked/expired refresh row도 멱등 제거하며 User/domain row는 보존한다. bearer와 trusted admin headers를 함께 요구하는 `GET /api/operations/auth-inventory`는 aggregate count만 반환한다. admin을 요구하는 `POST /api/admin/auth-cleanup`은 `{ "confirmPurgeActiveRefreshSessions": true }`가 있어야 credential 연관·stale row에 이어 남은 active refresh row도 모두 제거하고 처리 count만 반환한다. 기존 access JWT는 자체 만료까지 유효하고 다음 refresh부터 실패한다. 운영에서 실행 전 inventory를 기록하고 response나 log에 email, subject, token hash를 추가하지 않는다.
- target preflight는 SMTP를 명시적으로 skipped로 기록하고 local upload root의 runtime 접근성을 확인한다. 이 결과는 off-host object backup 완료를 뜻하지 않는다.
- web release는 `VITE_FMR_MANAGED_LOCAL_SSO=true`로 빌드한다. 폭 840px 이상 topbar 정보 버튼과 839px 이하 `더보기`에서 여는 `현재 운영 구성` dialog는 자동으로 열리지 않으며 적용된 local volume/SSO와 조건부 S3·backup·mobile association·OMR 범위를 구분한다. 사용자가 읽는 첫 문단은 장비 손상이나 삭제 뒤 복구 보장이 없음을 알리고 중요한 원본의 별도 보관을 권한다. 이 화면의 설명은 실시간 장애·최근 백업의 확인 결과를 대신할 수 없다.
- 운영 Compose는 `fmrRedis`에 0.75 CPU·CPU share 512·256 MiB, `fmrServer`에 1.5 CPU·CPU share 768·384 MiB, `fmrWeb`에 0.75 CPU·CPU share 512·64 MiB 상한을 둔다. `cpus`와 `mem_limit`은 실행 상한이고 `cpu_shares`는 경합 시 상대 가중치이며, RAM을 선점하는 `mem_reservation`은 설정하지 않는다. 제한을 바꿀 때는 배포 전 OOM·health probe·API 지연을 함께 검증한다.

새 운영 계정은 중앙 관리자 화면에서 만들고 trusted exchange로 앱에 투영한다. 앱 DB에 운영 비밀번호를 만들거나 비밀번호·edge secret을 채팅·CI log·shell argument로 넘기지 않는다.

첫 배포 전에 운영자 권한으로 아래 volume을 한 번만 만든다. 실제 host data-root 경로는 rootless Docker 설정에 따라 달라지므로 DB·Compose에 `/var/lib/docker/...` 같은 값을 하드코딩하지 않는다.

```sh
docker volume create feelmyrythm-fmr-uploads
docker volume inspect feelmyrythm-fmr-uploads
```

향후 다중 서버 또는 off-host object storage가 필요해 standard/S3로 전환할 때만 아래 [전환 전 최종 대조](#로컬과-s3-사이의-전환-전-최종-대조) 절차를 따른다. 쓰기 중지와 삭제 대기열 소진, DB·파일 백업, 최종 키·크기·해시 검증을 마치고 대상에서 S3 사전 검사를 통과해야 전환한다. [브라우저 전송 시험](#모의-s3-브라우저-전송-시험)과 실 저장소 검증을 구분한다. SSO를 유지한다면 앱 SMTP는 여전히 설정하지 않는다. local-auth와 public email workflow를 별도로 열기로 결정한 경우에만 SMTP domain/TLS/auth와 실제 수신 시험을 추가한다.

| 항목 | 현재 판정 | 필요해지는 시점 |
|---|---|---|
| S3 호환 저장소 | 선택·연기 가능 | 다중 server, RPi와 분리된 객체 수명, browser direct transfer가 필요할 때 |
| 앱 SMTP | SSO mode에서는 사용 금지 | FeelMyRythm이 local account 가입·reset 메일을 다시 소유할 때 |
| server-volume off-host backup | 권장, 현재 기능 비차단 | 업로드 악보를 장애 후에도 보존한다고 약속할 때 |
| AASA/`assetlinks.json` | 연기 가능 | 서명된 iOS/Android 앱의 Universal/App Link를 출시할 때 |
| Audiveris | 연기 가능 | 선택적 PDF/image OMR 초안 기능을 운영에서 활성화할 때 |

External volume은 container 교체와 Compose 삭제 명령으로부터 파일 수명을 분리하지만 host disk 자체의 고장·분실까지 복구하는 backup은 아니다. 아직 보존을 약속하지 않는 시험 운영에서는 별도 backup/restore 자동화가 기능 gate가 아니며, 악보 보존이 중요해질 때 S3 도입 여부와 별개로 snapshot·restore rehearsal을 추가한다.

활성화된 환경은 마디 영역과 함께 8 MiB 이하의 인식 MusicXML을 악보별 검토본·승인본으로 저장한다. 서버 도입 시 Alembic의 `aa4c932fd127` 테이블 생성과 기존 데이터 보존을 확인한다. 작업 관리기는 Audiveris 자식 프로세스의 기존 `JAVA_TOOL_OPTIONS`에 `-Djava.awt.headless=true`를 추가한다. macOS ARM64의 5.11.0에서 배치 작업이 파일을 쓰고도 그래픽 환경 종료를 기다리는 현상을 막는다. 제한 시간을 넘기거나 종료 코드가 0이 아니면 작업을 실패 처리한다. PDF에 마디 표시를 덧씌우면 인식 결과가 달라질 수 있어 표시 없는 원본과 비교해 승인한다. 큰 JPEG는 입력 최대 50MiB(서버 업로드 한도 이하), 8천만 픽셀·긴 변 16,384px까지 확인한다. 축소 디코드의 상한은 1,250만 픽셀, 분석 이미지의 긴 변은 3,000px다. 2천만 픽셀을 넘는 프로그레시브 JPEG는 축소 사본 사용을 안내한다. iPhone 16 정면 사진 한 장의 전처리는 Python 기준 0.99초·최고 상주 메모리 약 133MiB였고 별도 Java 작업의 메모리는 이 수치에 포함하지 않았다.

인식 작업자는 10초마다 대기·회수 후보를 최대 64개까지 다시 조회한다. 여러 인스턴스에서 처리할 때는 선점이 바뀐 작업의 이전 결과가 저장되지 않는지 함께 확인한다. 최신 분석에 실패해도 보관 중인 추가 악장이 있으면 리더는 그 작업 번호로 받을 수 있다.

프로젝트 원본 업로드는 기본 파일 한도 50 MiB를 사용한다. API 프록시의 요청 한도는 51 MiB로 두어 MusicXML 분석 요청의 파일명과 경계 정보가 포함될 여유를 둔다. 외부 프록시도 같은 여유를 두고 실제 파일의 허용 바이트는 서버에서 제한한다. 분석 요청의 파일 부분이 한도를 넘으면 서버는 413 응답에 `maxUploadBytes`를 포함한다. 서버의 허용 크기를 변경할 때는 브라우저가 읽는 MusicXML과 압축 해제한 악보 XML의 50 MiB 한도를 함께 확인한다.

로컬 전송에서는 한 앱의 저장 작업을 4개, XML 초안 분석을 2개로 제한한다. 배포 전 별도 환경에서 한글·영문 이름으로 한도 직전과 같은 크기, 1바이트 초과를 각각 비교한다. 느린 저장 장치에서 악보를 전송하는 동안 합주 시계 확인과 시작·정지 응답도 측정한다. 표시 이름은 DB에 남기고 실제 저장소에는 악보 식별자 아래 짧은 키를 쓴다. 기존 키와 백업 파일명을 일괄 변경하지 않는다.

OMR은 PDF나 사진 악보를 읽어 마디 영역의 **초안**을 만드는 Optical Music Recognition 보조 기능이다. 정확도를 보장하지 않고 사용자가 미리 본 뒤 저장해야 하며, 수동 마디 매핑은 Audiveris 없이 계속 동작한다. 현재 Compose는 `FMR_OMR_ENABLED=false`이고 runtime image에 Audiveris를 넣지 않으므로, OMR을 실제로 제공하기로 결정할 때만 실행 파일·CPU/RAM·timeout·대표 악보 정확도를 검증한다.

이 문서는 실제 계정·인증서·기기·인프라가 필요한 마지막 검증을 재현 가능한 순서로 묶는다. 저장소의 자동 테스트가 통과해도 이 절차의 결과를 대신하지는 않는다. RPi가 중단된 동안에도 1–5단계는 독립적으로 준비할 수 있다.

## 1. 서명된 모바일 출시용 연결 파일

AASA와 `assetlinks.json`은 설치된 서명 앱이 `https://bonifacio.work/feelmyrythm/...` 링크를 Universal Link/App Link로 열 때 필요하다. `main` 출시 환경에서 Team ID와 기기에 설치되는 앱의 서명 인증서 지문으로 생성한다. 업로드 키의 `FMR_ANDROID_CERT_SHA256`은 키 저장소와 Gradle이 만든 AAB 및 APK 양쪽에서 확인한다. 서명이 누락되거나 다른 인증서로 확인되면 제출을 중단한다. Android 앱 링크에는 배포본의 `FMR_ANDROID_APP_CERT_SHA256`을 사용한다. Play 앱 서명을 사용할 때는 Play의 앱 서명 인증서를 확인한다. 교체 기간에 이전 설치 인증서를 지원하려면 `FMR_ANDROID_PREVIOUS_APP_CERT_SHA256`에 이전 지문을 지정한다.

설치 앱의 중앙 로그인은 시스템 브라우저에서 시작합니다. 앱은 한 번만 사용할 수 있는 확인 코드를 받으면 중앙 서비스와 교환하고, 보호된 계정 조회에서 같은 계정으로 확인된 뒤에만 로그인 정보를 기기에 저장합니다. 중앙 서비스의 기기 세션 발급과 서명된 iOS·iPadOS·Android 앱의 계정 전환, 초대, 로그아웃, 실시간 연결 검증을 마칠 때까지 출시는 보류합니다.

```sh
FMR_IOS_DEVELOPMENT_TEAM='XXXXXXXXXX' \
FMR_ANDROID_APP_CERT_SHA256='AA:BB:CC:…' \
pnpm --filter @feelmyrythm/mobile run generate:association-files -- \
  --output-dir /safe/staging/well-known
```

운영 프록시는 생성된 파일을 다음 위치에 redirect 없이 제공해야 한다.

| URL | 파일 | 필수 응답 |
|---|---|---|
| `https://bonifacio.work/.well-known/apple-app-site-association` | `apple-app-site-association` | 200, JSON, 인증 불필요 |
| `https://bonifacio.work/.well-known/assetlinks.json` | `assetlinks.json` | 200, JSON, 인증 불필요 |

AASA 경로는 `/feelmyrythm/session/*`, 정확한 `/feelmyrythm/login`, 정확한 `/feelmyrythm/settings`만 포함한다. 사전 검사는 제외·부가 조건·중복·범위 확장과 다른 주소로의 이동을 거부하고 두 응답의 `application/json` 형식을 확인한다.

서명 앱 승인 검사에서는 iOS·Android 웹뷰의 정확한 두 원점에서 인증·사용자 확인·로컬 파일 전송의 HTTPS 사전 요청을 검사한다. S3를 쓰면 두 웹뷰 모두에서 GET과 POST 및 업로드용 Content-Type이 허용되어야 한다. `--android-cert-sha256`은 설치된 앱의 인증서 지문이다. `--skip-association`으로 웹만 점검할 때에는 모바일 전용 검사도 건너뛴다. 서명한 기기에서 실제 로그인·업로드·다운로드를 별도로 확인한다.

## 2. 선택적 S3 호환 저장소 계약

전송 중인 임시 파일은 마지막 삭제 요청을 시작한 시각이 보호 기한에 도달해야 정리 완료로 처리한다. 기한 직전 삭제가 적용되고 늦은 전송이 끝난 뒤 삭제 응답이 도착하는 순서를 `test_delayed_delete_response_cannot_acknowledge_a_later_staging_write`에서 모의 저장소로 검사한다. 기한이 지난 작업은 같은 처리 묶음 안에서도 다시 실행될 수 있다.

이 절은 S3 backend를 선택할 때만 적용된다. 현재 managed-local profile은 local upload API와 external volume만으로 동작한다. S3에서는 브라우저가 presigned POST로 staging object를 직접 올리고 presigned GET으로 악보를 읽으므로 bucket CORS에는 공개 web origin의 `POST`, `GET`, `Content-Type`이 필요하다. 예시는 다음과 같다. 실제 provider 문법과 보안 정책에 맞게 더 좁힐 수 있지만 origin을 `*`로 넓힐 이유는 없다.

```json
[
  {
    "AllowedOrigins": ["https://bonifacio.work", "capacitor://app.feelmyrythm.local", "https://app.feelmyrythm.local"],
    "AllowedMethods": ["GET", "POST"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

앱의 durable outbox worker가 정상 삭제를 책임진다. 별도로 `staging/` prefix에는 provider lifecycle expiration을 둬서 클라이언트가 complete하지 못하고 장기간 남은 객체에 대한 최종 안전망을 만든다. lifecycle 기간은 `FMR_LATE_UPLOAD_GUARD_SECONDS`보다 길어야 늦은 PUT guard와 충돌하지 않는다. 기본 guard가 1일이므로 2일 이상을 권장한다.

IAM 주체에는 전용 bucket/prefix의 presign, head, copy, get, put, delete와 bucket CORS/lifecycle 조회 권한만 준다. 다른 bucket이나 계정 전체 권한은 주지 않는다.

## 3. PostgreSQL·Redis·선택 provider·공개 URL preflight

기본 preflight는 외부 상태를 변경하지 않는다. production `.env`를 검증한 다음 아래를 확인한다.

`bonifacio.work`의 제한 배포 Compose는 host port가 없는 전용 `fmrRedis`를 내부 network에 만들고 Redis URL을 고정한다. 이 host에서는 다른 앱의 Redis를 재사용하거나 `.env`로 Redis 주소를 덮어쓰지 않는다. 일반적인 별도 배포에서만 `.env`의 `FMR_REDIS_URL`을 명시한다.

- PostgreSQL 연결 및 현재 Alembic head
- Redis 인증 `PING`
- public app email workflow가 활성화된 경우에만 SMTP TLS/인증과 `NOOP`
- S3 backend인 경우 bucket 접근, CORS, `staging/` lifecycle; local backend인 경우 runtime upload root 접근
- 공개 `/api/health`
- signed mobile release 승인인 경우 실제 identity가 들어간 AASA와 `assetlinks.json`

```sh
# 현재 web/API 운영 점검: signed mobile association은 명시적으로 제외
pnpm production:preflight -- \
  --env-file /absolute/path/to/production.env \
  --skip-association

# signed mobile release 승인 점검
pnpm production:preflight -- \
  --env-file /absolute/path/to/production.env \
  --ios-team-id XXXXXXXXXX \
  --android-cert-sha256 'AA:BB:CC:…'
```

JSON의 `scope`, `databaseMode`, `passed`와 종료 코드를 함께 확인한다. SSO에서 앱 메일이 닫혀 있으면 두 일반 검사에서 모두 `smtp`를 생략한다. 제공자 오류에서는 주소나 자격 정보를 제외하고 예외 종류만 기록한다.

| 실행 범위 | 필수 결과 |
|---|---|
| 웹 전용 `--skip-association` | `scope=web`. `mobile-cors`와 `association-files`만 추가로 생략할 수 있다. 공개 상태 검사와 저장소 검사가 필요하다. |
| 기본 웹·모바일 | `scope=web-and-mobile`. 설치 앱의 두 원점에서 CORS와 서명 앱 식별 파일을 모두 확인해야 한다. |
| 웹 장애 복구 중 의존성만 확인 | `--skip-association --recovery-dependencies-only`. `scope=recovery-dependencies`에서 공개 상태는 `deferred`다. 준비된 경우에도 `dependenciesReady=true`, `passed=false`, 종료 코드 2다. |

일반 검사 통과는 `passed=true`와 종료 코드 0이 모두 필요하다. 검사 실패는 1이다. 잘못된 인자도 2를 반환할 수 있어 코드만으로 복구 준비를 판단할 수 없다. 복구 검사는 설정·인증, PostgreSQL, Redis, 저장소를 다루며 외부 제한 배포기의 자동 처리 방식은 변경하지 않는다. 장애 시 별도 승인된 복구 절차에서 배포 잠금과 독립 백업을 확보하고 격리된 후보만 실행한다. 이행 전의 알려진 조상 허용은 아래 조건을 따른다. 이행 후에는 정확한 대상 버전의 DB와 루프백 후보를 재검증한다. 일반 공개 검사와 웹·정적 파일·API 버전 대조를 통과하기 전에는 서비스 복구 완료로 기록하지 않는다. DB 이행 이후 서버만 과거 이미지로 되돌리지 않는다.

로컬 업로드 볼륨에는 전송 4건과 확정 4건의 동시 작업을 위해 최대 파일 크기의 8배와 16MiB의 여유를 둔다. 남은 파일 개수를 제공하는 파일 시스템은 최소 48개도 필요하다. 부족하면 상태 확인은 503, 업로드 URL 발급·전송·확정은 507을 반환할 수 있다. 서버의 저장 공간을 복구한 뒤 다시 시도한다. S3에서는 활성 만료 규칙을 모두 확인한다. 전체 버킷 또는 `scores/` 원본에 적용될 수 있는 규칙은 거절한다. 모든 임시 파일은 지연 업로드 보호 기간 이후에 만료돼야 하며 조건이 없는 `staging/` 전용 규칙이 한 개 이상 필요하다.

실제 부작용은 명시적으로 요청한 경우에만 수행한다.

```sh
# 전용 preflight/ key 하나를 put → head → delete
pnpm production:preflight -- --env-file /absolute/path/to/production.env \
  --ios-team-id XXXXXXXXXX --android-cert-sha256 'AA:BB:CC:…' --exercise-s3

# 한 통의 실제 전달 테스트 메일
pnpm production:preflight -- --env-file /absolute/path/to/production.env \
  --ios-team-id XXXXXXXXXX --android-cert-sha256 'AA:BB:CC:…' \
  --send-test-email operator@example.com
```

web/API 배포 또는 association 파일을 아직 게시하기 전의 인프라 점검에서는 `--skip-association`을 쓸 수 있다. 서명 앱 출시 승인에는 모바일 두 검사를 생략할 수 없다.

RPi 제한 배포의 첫 target-image preflight는 migration을 실행하기 전에만 `--allow-database-behind`를 함께 사용한다. 이 flag는 현재 Alembic revision이 target head의 정확한 알려진 조상인 단일-head DB만 허용한다. 비어 있거나 unversioned인 DB, unknown/divergent revision, multi-head mismatch는 계속 실패한다. canary가 migration phase에 들어간 뒤의 preflight에는 이 flag를 절대 사용하지 않고 strict target-head 일치를 요구한다. RPi의 Redis DNS는 private Compose network 안에서만 해석되므로 이 검사는 host-side `pnpm`이 아니라 target `fmrServer` one-shot container에서 실행한다.

## 4. 공용 `cksDB` backup/restore rehearsal

앱 stack은 공용 DB container·network·volume을 만들거나 재시작하지 않는다. DB 운영자가 다음 순서를 별도 staging DB에서 실연한다.

1. 백업과 복구 시점을 먼저 정한다. 권한을 받은 운영자가 쓰기, 신규 파일 전송, 업로드 완료, 만료 처리와 삭제 작업을 일시 정지한다. 이미 진행 중인 전송과 대기 중인 삭제, 마감 전 서명 업로드를 따로 기록한다. 쓸 수 있는 기존 URL이 남았다면 유효기간과 전송 유예가 지난 뒤 다시 대조한다.
2. 변경이 멈춘 같은 시점의 PostgreSQL custom dump와 업로드 볼륨 스냅샷을 한 묶음으로 보존한다. DB 버전, Alembic revision, 백업 시각을 기록하고 아래 명령으로 완료된 모든 악보의 키, 크기와 파일 해시를 대조한다. 운영 비밀과 원본 CSV는 로그나 저장소에 남기지 않는다.
3. 별도 환경에서 같은 major 버전의 빈 DB와 전용 계정, 별개 업로드 **복사본**, 독립 Redis를 준비한다. 운영 DB, 운영 볼륨, S3 버킷, 운영 Redis, 메일, 중앙 계정과 네트워크를 분리한다. 운영 Compose의 외부 볼륨 설정을 그대로 쓰지 않는다. 파일 공유·심볼릭 링크·하드 링크를 사용하지 않는다.
4. 서버를 시작하기 전에 DB 이름과 접속 주소, 실제 마운트 원본과 대상, 저장소 종류·쓰기 대상, Redis 주소, 외부 발송 차단을 대조한다. 하나라도 운영 대상과 겹치거나 확인되지 않으면 시작하지 않는다. 읽기만 시험해도 서버 시작 시 만료·삭제 작업자가 자동 실행될 수 있다.
5. 별도 DB에 덤프를 복원하고 복원 DB의 CSV와 복제본을 대조한 후에만 격리 환경에서 이행과 사전 점검을 진행한다. 완료된 악보가 한 건도 없는 결과도 원본 집계와 맞는지 확인한다. 파일 크기만으로는 손상을 확인할 수 없다.
6. PDF와 이미지의 목록·실제 열기·마디 좌표·공유 주석·연습 버전을 확인한다. 완료 전, 만료, 삭제 대기 파일의 상태를 별도로 확인한다. 복구본에서 정리 작업을 연습한 뒤 원본 행과 원본 파일이 그대로인지 대조한다. 백업 이후 추가·삭제분의 반영 기준, 복구 시간과 손실 범위를 정하고 전환은 별도의 운영 승인을 받는다.
7. 저장소를 바꿀 때에도 전송과 삭제를 멈추거나 변경분을 재복제하고 미처리 삭제 기록을 기존 저장소에서 마무리한다. 새 저장소에서 같은 키를 열고 내용과 삭제 대상을 확인하기 전에는 이전 저장소를 해제하지 않는다.

### 복구 파일 대조

각 시점의 DB에서 다음 SQL로 CSV를 추출한다. 백업 전에 만든 파일은 `ready.csv`, 복원본에서 추출한 파일은 `restored.csv`로 보관한다.

```sql
COPY (SELECT storage_key, size_bytes FROM scores WHERE upload_status='ready' ORDER BY storage_key) TO STDOUT WITH CSV HEADER;
```

아래 도구는 DB와 서버를 실행하지 않고 동결된 로컬 파일 사본을 읽는다. 결과 파일은 접근을 제한하고 덤프와 함께 안전하게 보관한다. 기본 파일이 누락되거나 경로·크기·내용·덤프가 달라지면 점검이 실패한다. 전송 대기 및 삭제 대기 자료는 별도로 대조해야 한다.

```sh
python3 apps/server/scripts/verify_recovery.py --rows ready.csv --uploads frozen-copy --dump scores.dump --record recovery.json
python3 apps/server/scripts/verify_recovery.py --rows restored.csv --uploads restored-copy --dump scores.dump --compare recovery.json
```

Alembic 도입 전 운영판이 만든 DB에는 `alembic_version`이 없다. 이 경우 root migration은 알려진 legacy signature만 한 transaction에서 revision schema로 변환한다. 기존 악보 DB row의 `stored_name`은 새 `storage_key`로 그대로 유지한다. local backend를 계속 쓰면 같은 external upload volume에서 key 존재와 size/hash 표본을 대조하고, S3로 전환할 때만 각 객체를 같은 key로 bucket에 복사한다. 알 수 없는 unversioned schema, legacy 객체 누락, 예상과 다른 row count가 하나라도 있으면 운영 DB를 stamp하거나 table을 수동 삭제하지 말고 backup에서 staging rehearsal을 다시 수행한다.

운영 DB에 `alembic downgrade`를 즉흥 실행하지 않는다. schema rollback이 필요한 release는 이전 호환 app image와 명시적 forward-fix migration을 우선하며, 복구가 필요한 경우 위에서 검증한 backup을 새 instance에 restore한 뒤 전환한다.

## 5. local-auth를 선택할 때의 메일·OAuth·abuse 경계

현재 SSO mode에서는 이 절의 앱 SMTP를 적용하지 않는다. 중앙 계정 가입·복구 메일은 중앙 SSO 운영 절차에서 검증한다. 향후 FeelMyRythm이 local-auth를 다시 제공할 때만 SMTP preflight를 수행하며, auth 성공만으로 inbox 전달을 보장하지 않는다는 점을 전제로 실제 test recipient에서 가입·재발급·reset·Google-only 탈퇴 확인 메일의 도착, 링크 1회성, 만료, 반송과 spam 분류를 확인한다. SPF, DKIM, DMARC, sender domain, provider quota는 운영 provider에서 점검한다.

브라우저 Google OAuth의 authorized JavaScript origin과 redirect/credential origin에는 실제 `https://bonifacio.work`만 등록한다. server와 web build에는 같은 web client ID를 넣는다. Capacitor WebView는 이 web OAuth를 노출하지 않는다.

앱은 임의의 `X-Forwarded-For`를 신뢰하지 않는다. 외부 trusted proxy/CDN은 client가 보낸 forwarding header를 제거하고 자체 연결 정보로 다시 작성해야 한다. signup, verification resend, login, password reset, account deletion mail endpoint에 IP·ASN 기반 rate limit과 provider quota를 둔다. CAPTCHA를 도입한다면 token 검증은 trusted edge 또는 별도 서버 adapter에서 수행하고, 실패를 계정 존재 여부가 드러나는 응답으로 바꾸지 않는다.

## 6. 서명 archive와 실기기 오디오 matrix

CI는 iOS 시뮬레이터와 Android 디버그 앱을 컴파일한다. 개발 앱은 `dev/local`, `.dev` 식별자, 격리된 `FMR_MOBILE_DEV_ORIGIN`을 사용한다. 개발 원점과 웹뷰 허용 목록은 [모바일 빌드 안내](../apps/mobile/README.md)를 따른다. 출시용 번들과 아카이브는 검토한 `main/sso`에서 개발 원점 변수를 제거한 뒤에만 만든다.

CI의 설치 앱 검사는 Android 35 에뮬레이터와 iOS 시뮬레이터에서 처음 나타나는 조작(개발 앱의 재생 또는 중앙 로그인 앱의 브라우저 로그인), 설치 앱의 식별자·웹뷰 주소·중앙 인증 플러그인 등록 여부를 대조하고, 음량 0 재생, 긴 마지막 박의 자연 종료, 재시작·수동 정지를 확인하도록 구성했다. `Validate`의 PR·push 검사는 iPhone으로 고정한다. 수동 실행의 `ios_simulator`는 iPhone 또는 iPad 한 종류만 선택하며 기존 빌드와 작업 수를 유지한다. 선택한 기기를 지원하는 앱과 실행 환경이 없으면 검사에 실패한다. 워크플로가 실행되기 전에는 검증 결과가 없다. KVM을 쓸 수 없는 Android 작업은 기기 검사를 건너뛰고 작업 요약에 기록하므로 실행 로그를 확인한다. iOS의 검사 스크립트는 `FMR_NATIVE_SMOKE`가 지정된 시뮬레이터 디버그 빌드에만 넣는다. 실제 기기 검사는 최소 iOS·iPadOS 15와 Android API 24·WebView 100에서 첫 화면, 예비박, 마디 강조, 정지를 포함한다.

설치 앱의 컴파일 성공과 중앙 서비스 연동 검증을 구분한다. 아래 모바일 중앙 로그인 계약과 서명 기기 확인이 끝나기 전에는 제출하지 않는다.

```sh
FMR_IOS_DEVELOPMENT_TEAM='XXXXXXXXXX' pnpm --filter @feelmyrythm/mobile run archive:ios

FMR_ANDROID_KEYSTORE_PATH=/absolute/release.keystore \
FMR_ANDROID_KEYSTORE_PASSWORD='…' \
FMR_ANDROID_KEY_ALIAS='…' \
FMR_ANDROID_KEY_PASSWORD='…' \
FMR_ANDROID_CERT_SHA256='AA:BB:CC:…' \
pnpm --filter @feelmyrythm/mobile run bundle:android
```

clean device에 설치한 뒤 cold/warm Universal/App Link, secure session 재설치·backup 격리, iOS 무음 스위치, 화면 잠금, background, 전화·알림 interrupt, Android 제조사 절전, audio focus, notification stop, microphone 거부/허용, haptic을 확인한다.

30분 WAV와 2–3대 공통 stereo/multichannel 녹음을 [오디오 품질 도구](../scripts/audio_quality/README.md)로 분석한다. 내장/유선 출력에서 누락·중복 click이 없고 RMS jitter·장기 drift가 허용 범위이며 기기 간 offset 절댓값이 10ms 이하여야 한다. Bluetooth는 물리 지연 때문에 이 합격 기준에서 제외하고 별도 calibration UX로 관리한다.

## 7. RPi 복구 후 마지막 단계

RPi가 복구되기 전에는 여기부터 완료로 표시하지 않는다. Validate가 성공한 정확한 main commit SHA의 immutable ARM64 image만 publish한다. Validate와 deploy workflow는 checkout의 실제 source branch를 `PORTFOLIO_BRANCH`로 주입하고 resolver가 만든 mode를 이후 step에 전달한다. 2026-11-12부터 개발·로컬 실행은 `dev/local`, 운영은 `main/sso`만 사용한다. 작업 전 최신 origin/main을 받아 dev에 통합하고, CI는 dev와 main을 검증한다. 브라우저 테스트·OpenAPI 생성의 격리된 local fixture도 dev/local을 사용하고, 운영 이미지의 환경 변경 거부 시험은 dev/local로 바꾼 실행을 차단하는지 확인한다. 승인된 릴리스만 dev에서 main으로 승격하며 이미지 게시·RPi 배포는 main에 한정한다. main image build와 운영 Compose에는 `main/sso`가 모두 명시되어야 한다. 게시 전 스모크는 digest 고정 PostgreSQL과 Redis를 격리 네트워크에 띄워 준비 상태를 확인하고, 그 정확한 server/web image가 migration·Redis 연결·health·non-root/read-only 경계·nginx SPA/API proxy를 모두 만족할 때만 GHCR에 push한다. forced command가 임의 명령을 거부하는지 아래 순서를 지키는지 확인한다.

GitHub deploy job은 여러 저장소가 공유하는 host 전역 lock에서 최대 20분 대기할 수 있으므로 timeout을 40분으로 유지한다. 이 직렬화는 다른 Compose project가 동시에 변경되어 snapshot 검증이 무의미해지는 것을 막는다.

1. target server/web와 pinned Redis image를 준비하고 전용 Redis를 healthy로 만든다. Redis AOF rewrite를 위해 host의 `vm.overcommit_memory=1`을 지속 설정하며, named volume을 삭제하지 않는다.
2. FMR 이외의 모든 container name·ID를 snapshot한다.
3. target `fmrServer` one-shot container에서 `--allow-database-behind` pre-migration provider/revision preflight를 실행한다.
4. 전용 DB를 custom-format으로 backup하고 checksum을 기록한다.
5. 기존 서비스는 유지한 채 같은 env/network/default command의 target server canary를 `127.0.0.1:19175`에 기동한다. cleanup trap은 성공·실패 모두 canary를 제거한다.
6. canary health 후 strict target-head preflight를 실행하고 target server, target web 순서로 승격한다. 두 container의 실제 image ID를 요청 image와 각각 비교한다.
7. 내부·공개 health와 strict provider preflight를 다시 확인하고 비대상 container snapshot이 동일할 때만 revision을 기록한다.
8. edge SSO cookie로 `/api/auth/sso`를 교환해 기존 owner의 one-time subject link와 새 중앙 사용자의 auto-provision을 각각 확인한다. `/api/users/me`, refresh, logout과 room·annotation WebSocket join은 올바른 edge subject+secret+canonical groups에서만 성공하고 누락·오류 secret, empty/duplicate/unknown/non-prefix group, own grant 누락, chief explicit grant, 다른 subject, subject/email 충돌은 401/403/409 또는 WS `4401`로 fail-closed여야 한다. own grant가 있는 user는 admin 작업이 403, own grant가 있는 admin과 grant 없는 chief는 inventory·멱등 cleanup이 성공하는지 확인한다. exact v1 developer는 일반 앱 사용만 되고 admin 작업은 403이어야 한다. local password login과 account deletion은 403이며, client가 임의로 넣은 `Remote-*`/edge-secret header는 proxy가 덮어쓰므로 SSO cookie 없이 origin data에 도달해서는 안 된다.

제한 배포기는 web/API infrastructure 복구를 위해 세 번의 target preflight에서 association만 명시적으로 skip한다. 따라서 배포 성공 자체는 mobile release 승인이 아니다. mobile release 전에는 실제 iOS Team ID와 Android signing certificate fingerprint로 두 association JSON을 공개한 뒤, promoted target container에서 `--skip-association` 없이 별도 preflight를 통과해야 한다.

migration phase가 시작된 뒤 server health가 실패하면 이전 server image만 자동 복귀시키지 않는다. schema 호환 forward-fix가 원칙이며, DB restore는 별도 staging에서 검증한 backup과 명시적 outage·data-loss 검토가 있을 때만 수행한다. web 실패는 server를 유지한 채 web image만 이전 버전으로 복귀할 수 있다. 향후 signed mobile release나 S3/local-auth provider 전환을 승인할 때는 서버 장애를 이유로 그 선택 범위의 association·provider 검증을 생략하지 않는다.

#### 이전 웹과 새 서버의 호환성 점검

서버는 새 스키마를 유지한다. 웹만 이전 이미지로 복귀하기 전에 이전 화면이 보내는 요청과 현재 서버의 응답이 맞는지 점검한다. [격리 브라우저 시험](../e2e/web-rollback.mjs)은 검증된 이전 `dev/local` 사본의 `apps/server/app`, `apps/server/alembic`, `apps/server/alembic.ini`와 해당 사본에서 빌드한 `apps/web/dist`를 사용한다. 현재 `dev`의 개발 의존성과 Playwright 브라우저가 필요하다. 이 명령의 인자는 신뢰할 수 있는 로컬 개발 사본의 루트다. 실행할 복구 이미지와 이 사본의 버전이 다르면 그 차이를 배포 기록에 남긴다.

```bash
corepack pnpm test:e2e:rollback "$PREVIOUS_DEV_ROOT"
FMR_ROLLBACK_BROWSER=webkit corepack pnpm test:e2e:rollback "$PREVIOUS_DEV_ROOT"
```

1. [시험 서버](../apps/server/tests/browser_rollback.py)가 임시 폴더의 빈 SQLite를 이전 서버의 이행 버전까지 올린다. 루프백에만 바인딩하고 시험 계정, 원본 이미지, 템포맵과 그룹 연습 버전을 만든다. 접근 토큰과 서명값은 별도 추적 파일로 저장하지 않는다.
2. 이전 화면이 열려 있는 동안 서버를 정지하고 같은 DB에 현재 서버의 이행을 적용한다. 동일한 포트에서 새 서버를 띄우고 새 연습 버전을 만든다. 열어 둔 문서가 그대로인지 확인한 뒤 같은 시험을 빈 브라우저 프로필에서 이전 웹으로 반복한다.
3. 두 화면에서 이전·신규 설정을 대조하고 다른 창이 태그를 먼저 저장한 상황의 409 안내와 다시 저장을 확인한다. 마디·반복·속도·예비박·기준음을 포함한 기존 설정 보존, 구형 요청으로 새 버전 저장, 연결을 한 번 끊은 합주방에서 시각 응답·재생 상태·명단이 다시 도착하는지도 확인한다.
4. 이전 웹에서는 태그 충돌이 나면 입력창이 닫혀 사용자가 방금 입력한 내용을 다시 적어야 할 수 있다. 생성 요청의 새 중복 방지 키를 보내지 않는 웹은 저장 응답이 유실되면 재시도 전에 목록에서 저장 여부를 확인한다. 신규 화면에만 있는 조작은 웹 복구 중 사용할 수 없다.

두 명령은 로컬 인증·SQLite·메모리 합주방으로 웹과 서버의 동작을 대조한다. 실제 직전 운영 이미지, 중앙 로그인과 프록시, PostgreSQL·Redis, 서버 교체 전부터 진행하던 합주방의 보존은 별도 검증 대상이다. 시험 실패 시 해당 조합의 호환성을 전제로 복귀하지 않는다. DB와 서버를 유지하면서 호환되는 웹 또는 서버 수정본을 준비한다.

Validate의 JavaScript 및 브라우저 작업은 `@playwright/test`와 같은 버전의 digest 고정 Microsoft Playwright 이미지에서 실행하며, runner마다 `playwright install --with-deps`를 다시 수행하지 않는다. server·protocol job은 runtime image와 같은 Python patch를 먼저 설치하고 그 patch를 지원하는 동일한 uv 버전으로 lockfile을 동기화한다. 저장소 루트의 `.env.example`·`docker-compose.prod.yml`을 읽는 `repository_contract` 테스트는 전체 checkout을 가진 server job에서 반드시 실행한다. PostgreSQL migration gate는 fresh DB뿐 아니라 별도 임시 DB에 재현한 Alembic 이전 운영 schema의 row 보존 upgrade도 실행한다. `apps/server`만 컨텍스트로 받는 ARM64 서버 이미지의 test target은 이 두 저장소 계약만 제외하고 나머지 서버 suite를 다시 실행한다. Android·iOS job은 각 runner의 clean checkout에서 `pnpm build:workspace-libs`를 선행한 뒤 Capacitor sync와 native compile을 수행한다. Android job은 Gradle/Capacitor의 source level과 일치하는 Temurin JDK 21.0.13.1+2 및 고정 Android platform·NDK·CMake를 사용한다. main Validate가 실패하면 후속 `Build and deploy to RPi5` 실행이 `skipped`되는 것이 정상이며, 이 경우 운영 반영으로 보고하지 않는다.

브라우저의 일반 시나리오는 독립된 세 실행 환경에 나눠 모두 시험한다. 설치형 웹의 갱신 검사는 첫 번째 환경에서 한 번 실행한다. iOS에서 Capacitor 실행에 실패해도 SwiftUI 검사 결과를 별도로 수집하며 모든 검사가 통과해야 배포한다.

배포 완료 판정에는 다음 세 증거가 모두 필요하다.

1. main의 `Validate`가 정확한 대상 SHA로 성공한다.
2. 같은 SHA의 `Build and deploy to RPi5`에서 publish와 restricted deployment job이 모두 성공한다.
3. 격리한 배포 이미지에서 HTML과 모든 진입 자원, Apple 연결 페이지를 확인하고 운영에서 웹·서버의 버전과 양쪽 로그인 복귀 주소가 일치해야 한다. 로그인 후 실제 계정 화면의 확인 여부는 별도로 남긴다.

### WebKit 연습 흐름 검사

macOS의 dev 체크아웃에서 저장소 고정 Playwright 브라우저를 확인한 뒤 실행한다. 버전이 없으면 첫 명령의 설치 경로를 확인하고 별도의 빈 폴더를 PLAYWRIGHT_BROWSERS_PATH로 지정해 설치·실행한다.

```sh
corepack pnpm exec playwright install --dry-run webkit
corepack pnpm test:e2e:webkit
```

검증 환경은 Apple Silicon macOS 27.2.1, Playwright 1.62.1, WebKit 26.5 revision 2336이었다. 공식 호스트 최소 요구사항은 macOS 14다. 휴대폰·태블릿 크기로 실행하는 macOS WebKit이며 iOS Safari와 실제 마이크·스피커의 지연은 별도 기기 검증 대상이다. [호스트 요구사항](https://playwright.dev/docs/intro#system-requirements) · [WebKit 지원 범위](https://playwright.dev/docs/browsers#webkit)

### 로컬 미리보기의 홈 주소

Vite 기본 주소는 `http://127.0.0.1:5173/feelmyrythm/`이다. 웹 router basename도 마지막 `/`를 보존하므로 메뉴에서 홈으로 돌아온 뒤 새로고침해도 정상 앱이 열린다. 모바일 검토는 iframe으로 감싸지 않고 앱 주소를 직접 연 뒤 브라우저 viewport를 적용한다. 전체 문서 탐색 후 viewport override가 풀리면 다시 적용한다.

연습 반주 기준음 마이그레이션 `fa51c619d826`은 `e63a7fb2d941` 다음에 실행한다. `shared_practice_versions.concert_a_hz`를 정수로 추가한다. 기존 행과 값을 생략하는 이전 앱의 요청에는 이행 전과 같은 440 Hz가 적용된다. 악보 파일과 반주 XML은 그대로 사용할 수 있다.

그룹 악보 분류 마이그레이션 `e63a7fb2d941`은 `d7c2e91a8b54` 뒤에 nullable `kind`·`instrument` 두 열을 추가한다. 기존 버전은 NULL로 보존해 저장 당시 정보의 유실 여부를 구분한다. 새 버전은 생성 시 두 값을 기록하며 악기 미지정은 빈 문자열이다. 기존 악보·버전의 데이터 수정이나 파일 재처리는 필요하지 않다.

구간 연습 마이그레이션 `c1389aec54d7`는 공유 버전 테이블에 nullable JSON을 추가한다. 기존 버전의 NULL은 범위가 지정되지 않은 전체 악보를 뜻한다. 로컬 개인 버전은 기존 IndexedDB 객체에 선택 필드만 저장한다.

연습 속도 마이그레이션 `b86328a0c9d4`는 공유 버전에 정수 백분율을 추가하고 기존 행을 100으로 채운다. 공유 연습 버전 마이그레이션 `b718c2d90ea4`는 기존 악보·마디 맵·템포 revision을 수정하지 않고 두 테이블을 추가한다. 승인 반주가 포함된 버전은 해당 압축 XML을 악보·인식 job별로 한 번 데이터베이스에 보관하므로 DB 백업에 포함된다. 기존 원본 업로드 볼륨의 백업도 유지한다. 마이그레이션은 DB 연결 URL의 퍼센트 인코딩을 보존하므로 특수 문자가 들어간 자격 증명과 Unix 소켓 경로를 그대로 전달할 수 있다.

동반 파일 공유 마이그레이션 `e0a6b3df4281`의 직전 revision은 `c1389aec54d7`이다. `score_accompaniments`의 OMR 초안 ID와 압축 XML을 nullable로 바꿔 인식 작업을 실행하기 전에 파일을 공유할 수 있게 한다. 기존 인식 초안과 승인본의 바이트를 보존한다. 파일의 원래 이름·소스 ID·압축 XML과 연습 버전의 보관본은 DB 백업 대상이다. 이 기능에는 Audiveris 실행·객체 스토리지 변경이 필요하지 않다.

이전 revision은 OMR 초안이 없는 행 및 동반 파일 형식을 읽을 수 없다. downgrade는 이런 승인·보관본을 발견하면 중단하며 데이터를 삭제하지 않는다. 배포 장애는 기존 forward-fix 절차를 따른다. 앱에서 명시적 공유 해제를 선택하면 저장해 둔 그룹 버전의 해당 악보 반주도 함께 해제된다.

그룹 버전 마이그레이션 `f159bd680cad`는 `e0a6b3df4281`에서 올라간다. 기존 버전은 본박 클릭 켜짐(`withBeatClicks=true`)으로 시작한다. DB에 남은 승인 보관본을 한 소스씩 읽어, 그 소스를 고정한 버전의 선택 ID에 대응하는 표시 이름만 복구한다. 원본 MusicXML/MXL 파일이 객체 저장소에만 있거나, 승인 보관본이 철회됐거나, 이름을 읽을 수 없는 버전은 이전처럼 ID로 찾는다. 이행 중 외부 저장소에 접근하지 않는다.

공유 버전 태그 이행 `bc48e5c7a1d2`는 `f159bd680cad` 다음에 실행한다. `shared_practice_versions`의 기존 행과 이전 서버가 새로 쓰는 행에는 빈 태그 배열과 태그 revision 1이 적용된다. 이행은 악보 파일과 마디·반주 사본에 접근할 필요가 없다. 그다음 이행 `d7c2e91a8b54`는 기존 악보 인식 작업에 비워 둘 수 있는 바이너리 열을 추가한다. 기존 검토본·승인본은 그대로 열 수 있다. 새 후보의 추가 악장 ZIP은 악보당 현재 후보에만 제공하고 교체·악보 삭제 시 정리한다.

로컬 객체 저장소의 임시 업로드·다운로드 URL은 한글 파일명에도 동일한 서명과 만료 검사를 적용한다. 서명된 대상 키와 실제 저장 키는 UTF-8 바이트 단위로 일치해야 한다.

## 모바일 중앙 로그인 계약

이 저장소에는 시스템 브라우저 호출, 앱 복귀, 기기 인증 응답 처리, 계정 일치 확인이 들어 있다. 다음 두 경로는 외부 중앙 계정 서비스가 제공해야 한다. 서버 앱이 프록시의 사용자 식별자나 서명을 흉내 내서는 안 된다.

- 시스템 브라우저에서 `/sso/mobile/authorize`에 `client_id=feelmyrythm`, 상태값, S256 검증용 질문값을 전달한다. 등록한 복귀 주소 `work.bonifacio.feelmyrythm:/sso/callback`의 fragment로 상태값과 짧은 수명의 일회용 코드를 돌려준다. 요청자가 지정한 임의의 주소에는 돌려주지 않는다.
- `POST /sso/mobile/exchange`는 원래 계정과 앱에 묶인 코드 및 검증값을 확인하고 코드를 원자적으로 한 번만 소비해야 한다. 중앙 서비스가 기기 세션을 별도로 발급하고 해당 계정의 권한으로 앱의 `/api/auth/sso`와 교환한 `TokenPairOut`을 반환해야 한다. 앱은 이전 브라우저 쿠키를 복사하지 않는다. 일회용 코드와 인증 정보가 로그에 기록되지 않도록 한다.
- 앱의 등록된 원점에서 기기 세션을 실어 보낸 `/api/users/me`가 교환 결과와 일치해야 한다. 메일·비밀번호 방식으로 대체하거나 edge 검사를 면제하지 않는다. 쿠키 제한으로 인증이 되지 않는 기기는 차단한다. 기기별 접속, 세션 폐기, 계정 전환, 만료·취소·재시도, 방 및 주석 WebSocket의 재접속을 서명된 앱에서 확인한다.
- 기기를 새로 설치한 경우와 기존 세션이 남은 경우 모두 계정 ID와 중앙 인증 전용 상태를 확인한다. 최초 초대 열기, 취소 후 재시도, 5분 만료, 같은 방 재수신과 뒤로 가기를 서명 기기에서 확인한다. 앱은 콜백 수신 뒤 교환 및 계정 조회를 각각 15초까지 기다리며 교환 코드를 재사용하지 않는다. 로그아웃 창이 열렸다고 표시돼도 시스템 브라우저의 세션 종료는 따로 확인한다. 창이 열리지 않거나 응답이 늦은 경우에는 다시 열어 다른 계정으로 로그인할 수 있는지도 확인한다.

설계 참고 자료는 [RFC 8252의 외부 브라우저 인증](https://www.rfc-editor.org/rfc/rfc8252.html)과 [RFC 7636의 인증 코드 검증](https://www.rfc-editor.org/rfc/rfc7636.html)이다.

## 로그인하지 않고 보는 스토어 안내

정적 파일 `/feelmyrythm/legal/privacy.html`, `/feelmyrythm/legal/account-deletion.html`은 스크립트, 쿠키, 앱 API 없이 열려야 한다. 외부 중앙 게이트웨이의 소유자가 이 두 정확한 파일에 대한 GET·HEAD만 허용하고 HTML 본문 및 리디렉션 여부를 확인해야 한다. 앱 진입, 인증 및 WebSocket 경계는 유지한다. 외부 경로 확인과 등록된 개인정보 문의처의 실제 접수, 본인 확인 및 처리 결과 통지 시험 전에는 스토어 등록을 보류한다. 이용자에게 비밀번호나 토큰을 요청하지 않는다. 앱과 중앙 계정의 삭제 범위는 각각 확인한다.

## 합주와 탈퇴 검토용 데이터베이스 이행

Alembic 이행 `b18298af35e7`은 방 재생 상태에 버전과 종료 기준을 추가한다. 후속 `ac7227211d38`은 탈퇴 검토 번호의 해시와 검토 범위 확인값을 추가한다. 백업 후 전체 이행 경로와 대상 head를 확인한다. 갱신한 클라이언트로 새 방을 열고 다른 리더의 이전 명령 거절, 재접속, 리더 단절 뒤 정지를 검증한다. 로컬 계정 탈퇴 시험은 격리한 시험 데이터로만 진행하며 로그에 검토 번호나 계정 정보를 출력하지 않는다.

## 정리 작업 관찰과 복구

중앙 로그인 관리자 권한이 있는 요청에서 `GET /api/operations/storage-inventory`로 삭제 대기열을 확인한다. 파일 경로, 사용자와 작업 식별자는 응답에 포함하지 않는다.

| 표시 값 | 해석 |
| --- | --- |
| `outstanding` | 전체 미완료 건수. 경로에 따라 `pendingOriginals`와 `pendingStaging`으로 나뉜다. |
| `guardedRechecks` | 최근 오류가 없고 외부 전송의 재확인 기한이 남은 작업 |
| `retrying` | 마지막 오류 이후 아직 성공하지 못한 작업 |
| `expiredLeases` | 담당 작업자의 점유 기한이 지나 회수할 수 있는 건수 |
| `overdue` | 점유 기한이 지났거나 다음 시도 시각을 한 시간 넘긴 미처리 건수 |
| `oldestOutstandingSeconds` | 최초 등록부터 지난 초. 정상 재확인 기간도 포함한다. 대기가 없으면 null이다. |
| `lastCompletedAt` | 남아 있는 기록에서 가장 최근에 처리를 완료한 UTC 시각. 보관된 완료 기록이 없으면 null이다. |

재확인·재시도·기한 지표에는 중복이 있어 합산하지 않는다. `FMR_STORAGE_DELETE_TIMEOUT_SECONDS`의 기본값은 30초다. 작업자는 한 번에 한 건을 가져와 점유 기한의 3분의 1 간격으로 갱신한다. 중단할 수 없는 파일 드라이버가 응답하지 않으면 해당 작업자에서 추가 삭제를 시작하지 않는다. 완료 처리는 보류되고 다른 작업자가 기한 만료 후 다시 처리한다. 이때 저장소 상태와 접근 권한, 작업자 가동 여부를 확인한다. 장시간 멈춘 단일 작업자는 재시작이 필요할 수 있다.

`FMR_STORAGE_COMPLETED_RETENTION_DAYS` 기본값은 30일이다. 0은 무기한 보관이다. 완료된 기록만 매 회차 최대 `FMR_STORAGE_DELETE_BATCH_SIZE`건을 정리한다. 로컬에서는 악보 전용 하위 폴더가 비었을 때만 폴더를 지운다. 로컬 전송은 마지막 잠금 재검사를 거친다. S3 직접 전송은 만료와 유예가 끝난 뒤에도 늦게 도착할 수 있어 보호 기간까지 반복 확인한다.

`POST /api/admin/auth-cleanup`은 확인을 받은 뒤 이전 로그인 수단이 남은 사용자분(`refreshSessionsDeleted`), 그 밖의 폐기·만료분(`staleRefreshSessionsDeleted`), 남은 활성분(`activeRefreshSessionsDeleted`) 순으로 센다. `totalRefreshSessionsDeleted`는 세 수의 합이고 `remainingRefreshSessions`는 처리 후 조회한 전체 잔여 수다. 이미 발급한 접근 토큰은 자체 만료 시점까지 유효할 수 있다.

## 이전 PostgreSQL 자료 이전

운영 원본은 보존하고 격리 복구한 데이터베이스와 같은 시점의 파일 사본에서 먼저 실행한다. 검사 대상은 초기 11개 표를 갖춘 이전 PostgreSQL 형식이다. 추가 열, 누락 열, 자료형, 필수 여부, 기본 키와 외래 키, 고유 제약이 예상과 다르면 중단하고 차이를 확인한다. 일반 개발용 SQLite에는 이 절차를 적용하지 않는다.

1. 복구 환경에서 업무용 연결과 자동 정리를 끈다. dev 로컬 인증 및 격리된 PostgreSQL 접속 설정을 명시한다. 이전 객체 키가 같은 행이 있다면 빈 경로와 심볼릭 링크를 피하고 복구 파일 용량을 확인한다.
2. `apps/server`에서 `python -m scripts.prepare_legacy_files --uploads-copy /path/to/restore`로 분리 대상 수와 원본 존재를 확인한다. 쓰기 없이 끝난다. 격리 복구 사본에만 같은 명령에 `--apply-offline-copy`를 추가해 파일을 독립 복사한다. 내용과 독립된 파일 여부를 확인하고 DB 참조를 바꾼다. 중단 후에는 이전 실행의 복사본과 원본이 일치할 때만 재사용한다.
3. 출력이 0건인 것을 확인하고 기존 순서대로 이행한다. 곡명은 최대 255자, 파일 형식은 128자까지 보존한다. 같은 그룹에서 이름이 한 명과 정확히 일치하면 해당 단원을 연결한다. 동명이인과 이전 단원은 표기한 이름을 보존해 다시 지정할 수 있다. 이미 옛 이름을 폐기한 DB는 원본 백업을 대조해야 한다.
4. PostgreSQL에서 한 프로세스만 같은 시점에 구조를 이행한다. 실패하거나 연결이 끊기면 잠금이 풀린다. 파트명 복구가 진행 중일 때는 구조 변경이 끝났어도 서비스 시작 명령이 완료되기 전일 수 있다. 중단 후 같은 이행 명령을 다시 실행하면 마지막으로 확정한 묶음에서 이어간다. 완료 후 `fmr_part_name_backfill` 표가 사라졌는지 확인한다.

### 이전 할 일 담당자 재지정 검사

로컬 인증의 dev 브라우저 시험 번들과 서버 시험 의존성, Playwright를 준비한다. `apps/server/.env`가 없는 격리 사본에서 일회용 PostgreSQL 시험 인스턴스의 Unix 소켓 디렉터리 `PGHOST`, 포트 `PGPORT`, 시험 DB를 생성할 수 있는 계정 `PGUSER`를 지정한 뒤 저장소 루트에서 `PORTFOLIO_BRANCH=dev scripts/portfolio-auth-mode.sh exec -- node e2e/legacy-tasks.mjs`를 실행한다. 기본값은 Chromium이며 `FMR_SCORE_BROWSER=webkit` 또는 `firefox`로 바꿀 수 있다.

시험은 별도의 임시 DB를 생성해 구형 자료를 이행한 뒤 유일한 이름·동명이인·이전 단원·공백을 확인한다. 담당자 재지정, 온라인·오프라인 재조회, 단원 명단 조회 실패, 그룹 제외와 복귀, 담당자 해제를 검사하고 시험용 DB를 제거한다. 오프라인 검사는 앱 화면은 열 수 있는 상태에서 API 연결만 끊는다. 운영 서버와 업무용 DB, 기존 사용자 파일은 사용하지 않는다.

## 로컬과 S3 사이의 전환 전 최종 대조

로컬에서 S3로 옮기거나 다시 로컬로 돌아올 때 같은 절차를 적용한다. 삭제 대기 기록에는 저장소 종류가 없다. 전환 시점에 작업이 남아 있으면 다른 저장소에서 삭제가 실행될 수 있다. 최초 복제본만 확인하고 연결 대상을 바꾸지 않는다.

1. 원본과 복구용 백업을 유지한 채 별도 대상에 같은 키로 1차 복사한다. 복사 도중 쓰기가 있었다면 이 사본은 최종본으로 취급하지 않는다.
2. 점검 시간에는 모든 인스턴스에서 새 업로드 URL 발급과 삭제를 막는다. 계정·그룹·프로젝트·곡 삭제도 포함한다. 이미 전송 중인 요청은 완료시키고 나머지 발급 URL의 만료·유예와 늦은 쓰기 보호 기간까지 기다린다. 원본 저장소의 정리 작업자가 미완료 등록, 임시 파일, 삭제 재시도와 점유 중인 작업을 마칠 때까지 유지한다. 시간이 지났다는 이유로 작업을 강제로 완료 처리하지 않는다.
3. 남은 쓰기와 작업자를 중지하고 DB와 원본 파일을 같은 시점으로 보존한다. 아래 읽기 전용 결과를 열 이름 포함 UTF-8 CSV로 내보낸다. 마지막 차이분을 반영하기 직전의 파일은 `before.csv`, 반영하고 난 뒤 새로 조회한 파일은 `after.csv`다. 원본 키는 내부 자료로 관리하고 로그에 출력하지 않는다.

```sql
SELECT 'score' AS kind, storage_key, size_bytes, upload_status AS status FROM scores
UNION ALL
SELECT 'deletion', storage_key, NULL, status FROM storage_deletion_jobs;
```

4. 원본·대상 양쪽의 앱 전용 전체 키를 독립된 디렉터리 두 곳으로 내보낸다. S3 쪽은 실제 대상의 현재 객체를 다시 읽어 새 디렉터리에 담는다. 처음 올린 파일, 원하는 키만 골라 받은 목록, 심볼릭 링크나 기존 사본 재활용으로는 잔존 키를 검증할 수 없다. 추가된 악보와 삭제 잔존물을 대조하고 불일치는 보존한 뒤 원인을 확인한다. 승인된 전환 절차에 따라 대상 변경분을 반영하고 다시 검사한다. 버전 관리 버킷의 비현재 버전과 삭제 표시 보관 정책은 별도로 확인한다.

```bash
cd apps/server
python -m scripts.storage_cutover --writes-frozen \
  --before /safe/before.csv --after /safe/after.csv \
  --source /safe/source-export --target /safe/target-export
```

검사는 파일을 변경하지 않는다. `--writes-frozen`은 운영자가 쓰기 중지를 확인했다는 표시다. 명령 자체에 쓰기를 차단하는 기능은 없다. 두 DB 목록이 다르거나 등록·정리가 남아 있거나 키 누락·초과·크기·SHA-256 차이가 있으면 전환을 멈춘다. 대상의 사전 점검과 격리된 사용자 전송 시험을 모두 거쳐 단일 저장소로 모든 인스턴스와 작업자를 함께 전환한다. 대표 악보 재열기를 확인한 다음 쓰기를 허용한다. 쓰기 재개 뒤 되돌려야 한다면 최신 변경분을 역방향으로 다시 대조한다.

## 모의 S3 브라우저 전송 시험

일반 읽기 전용 사전 점검과 소형 객체 시험은 그대로 유지한다. 아래 시험은 개발 환경에서만 실행한다. `dev`의 로컬 인증으로 빌드한 웹 미리보기, 서버의 개발 가상환경, Playwright Chromium이 필요하다. 운영 주소나 실제 버킷을 넘기는 인자는 없다.

```bash
export PORTFOLIO_BRANCH=dev PORTFOLIO_AUTH_MODE=local
corepack pnpm build:workspace-libs
corepack pnpm --filter @feelmyrythm/web build:e2e
corepack pnpm --filter @feelmyrythm/web preview --host 127.0.0.1 --port 4173 --strictPort
```

별도 터미널에서 저장소 루트를 열어 다음 명령을 실행한다. 다른 로컬 미리보기 포트를 쓴 경우에만 `DRILL_WEB_PORT`를 변경한다.

```bash
export PORTFOLIO_BRANCH=dev PORTFOLIO_AUTH_MODE=local
export PATH="$PWD/apps/server/.venv/bin:$PATH"
(cd apps/server && python -m pytest -q tests/test_storage_cutover.py)
DRILL_WEB_PORT=4173 corepack pnpm exec playwright test --config=e2e/storage-drill.config.ts
```

전용 서버는 `127.0.0.1:46171`에서만 임시 SQLite와 메모리 객체를 사용한다. 브라우저가 다른 원점으로 직접 전송한 PNG와 다시 열어 받은 바이트를 비교하고 등록 완료·삭제 및 정리 작업을 검사한다. 복사만 실패하면 임시 객체와 미완료 행만 남아야 한다. 다운로드만 실패하면 등록된 원본은 남고 다시 시도할 수 있어야 한다. 각 시나리오의 끝에는 격리 작업자의 시계만 앞당겨 미완료 행, 임시·최종 객체와 미완료 삭제 작업이 0인지 확인한다. 이 모의 시험은 실제 서비스 제공자의 서명 검증·접근 권한·수명 규칙·운영 CORS를 증명하지 않는다. 실제 전환 승인은 별도 시험 버킷과 허용된 시험 웹 원점에서 같은 사용자 흐름을 확인한 뒤 판단한다.

## 배포 전후 웹·서버 버전 대조

배포 워크플로가 확인한 40자리 소문자 커밋 값을 `FMR_SOURCE_REVISION` 빌드 인자로 두 이미지에 전달한다. OCI 이미지의 revision, HTML의 `fmr-revision` 메타 태그와 상태 응답의 `X-FMR-Revision` 헤더를 같은 값으로 검사한다. 상태 응답 본문은 `{"ok":true}`다. `apps/server`에서 다음 명령을 쓰며 환경별로 승인된 대상에서만 실행한다.

```sh
python -m scripts.verify_release --origin "http://127.0.0.1:$CANDIDATE_PORT" --revision "$TARGET_SHA"
python -m scripts.verify_release --origin https://bonifacio.work --public-sso --revision "$TARGET_SHA"
```

웹 이미지의 TypeScript 검사는 MusicXML 타악기 번호를 서버와 같은 기준으로 검증한다. 빌드 단계에 서버의 `tests/fixtures/musicxml/basic-gm-drum-keys.json`도 같은 상대 경로로 복사한다. 최종 nginx 이미지에는 웹 빌드 결과만 넣는다.

일반 CI의 웹 빌드 직후와 격리된 nginx 이미지의 첫 응답에서 같은 시작 화면 검사를 수행한다. React가 화면을 구성하기 전에도 본문 영역에 제목, 열리는 중이라는 상태 안내와 다시 열기 링크가 있어야 한다. 격리된 이미지 검사는 첫 HTML의 모듈·스타일 파일을 실제 요청한다. 200 응답이어도 잘못된 커밋, 빈 파일, 자바스크립트 대신 돌아온 HTML, 중앙 로그인으로의 이동은 통과할 수 없다. 중앙 인증으로 접근이 제한된 경우 해당 경로를 검증하지 못한 것으로 남기고 인증 정책을 유지한다.

운영의 공개 상태 경로는 서버가 반환하는 X-FMR-Revision과 nginx가 제공하는 X-FMR-Web-Revision을 따로 확인한다. 웹 이미지는 빌드 때 HTML의 버전과 Apple 페이지 표시를 검사한다. 시작할 때 정적 파일 전체의 SHA-256 검사를 통과해야 nginx를 실행한다. 공개 검사는 두 헤더가 승인한 커밋과 일치하고 웹 첫 화면과 Apple 연결 페이지가 각각 자신의 주소를 복귀 대상으로 넣어 중앙 로그인으로 이동할 때만 통과한다. 로그인 후 HTML과 자원을 공개 요청으로 읽었다고 기록하지 않는다.

`.github/scripts/smoke-runtime-images.sh`는 일반 프로필 검사 뒤 관리형 SSO를 임시 환경에서 따로 실행한다. 전용 볼륨과 UID 10001, GID 0, 읽기 전용 테스트 키를 사용한다. `smoke-managed-api.py`는 합성 사용자로 그룹·프로젝트·곡을 만들고 악보 전송 및 확정 뒤 그 테스트 서버를 재시작한다. 내려받은 바이트와 원본을 대조하고 삭제 뒤 404를 확인한다. 이 시험은 설치된 운영 서버에 연결하지 않는다.

## 두 합주 서버의 상태 복구 검사

개발용 격리 Redis의 `FMR_REDIS_TEST_URL`을 설정하고 `apps/server`에서 `uv run pytest tests/test_room_cluster.py tests/test_redis_rooms.py`를 실행한다. Redis 주소를 설정하지 않으면 Redis가 필요한 검사는 건너뛴다. PostgreSQL 경합도 확인하려면 테스트 전용 클러스터에 임시 데이터베이스 생성·삭제가 가능한 `FMR_POSTGRES_TEST_URL`을 함께 지정한다. 실제 서비스의 접속 정보는 사용하지 않는다.

검사는 서로 다른 루프백 포트에 서버 두 개를 띄운다. 방 생성 중복, 같은 재생 버전의 명령 경합, 참석 정보 만료와 기기 교체, DB 저장 뒤 Redis 오류, 느린 연결, 만료 작업 재시작을 확인한다. 버전이 다른 서버가 섞인 동안 구형 서버에 직접 연결한 구형 클라이언트는 명단 순서를 보장할 수 없다. 순차 교체가 끝나면 새로 연결해 확인한다.

Redis 없는 개발용 메모리 방은 정상 종료할 때 해당 서버가 직접 만든 연습 기록만 마감한다. 같은 DB를 쓰는 다른 서버의 활성 기록은 보존한다. 프로세스 강제 종료로 소유 기록까지 사라진 경우 새 서버가 그 기록을 자동 마감하지 않는다.

## 공동 필기 전송과 복구 검사

`dev`의 로컬 인증 환경에서 `apps/server`로 이동해 `uv run pytest tests/test_annotation_websocket.py`를 실행한다. 검사 중 한 번은 수신자에게 보낼 필기 한 건을 지연한다. 서버가 전송을 취소하고 연결을 1011로 닫아야 한다. 다시 참여한 단원의 첫 목록에는 새 필기와 수정한 본문이 있어야 하며, 삭제하거나 개인으로 돌린 필기는 없어야 한다. 다음 실시간 수정도 도착해야 한다. 평소 전송 제한은 5초이고 해당 검사에서만 0.25초로 줄인다.

브라우저에서 재확인할 때는 시험용 두 계정으로 같은 곡을 열고 한쪽이 텍스트를 편집하는 동안 다른 쪽에서 먼저 저장한다. 충돌 후 목록을 다시 받는 중에 추가로 수정·삭제·공유 해제를 한다. 최신 내용이 화면과 오프라인 재열기에서 일치해야 한다. 멤버십이 유지되는 단순 단절에서는 허용된 사본만 읽을 수 있다. 그룹에서 제외되어 접근 거부를 받은 뒤에는 편집 도구와 원본이 닫히고 연결이 끊겨도 이전 사본이 보이지 않아야 한다.

## 로컬 악보 업로드와 계정 삭제 응답 유실 검사

업로드 주소 발급과 원본 전송을 각각 지연시킨 뒤 취소한다. 같은 파일을 다시 선택할 수 있고 취소한 파일은 정상 목록에 나타나지 않아야 한다. 저장 응답이 두 번 유실되면 저장 결과 조회, 원본 다운로드, 접근 권한 재확인 순서를 검사한다. 프록시에서 상세 없는 413을 보내면 앱은 한도를 추정하지 않는다.

`dev`의 로컬 인증과 `--mode e2e` 브라우저 번들에서 `corepack pnpm test:e2e:score-commit`을 실행한다. 시험 전용 FastAPI, 임시 SQLite와 루프백 파일 저장소에서만 동작한다. 파일 올리기 실패는 미확정 행만 정리한다. 완료 응답이 한 번 또는 두 번 유실돼도 같은 ID를 사용하며 이미 저장한 파일은 지우지 않는다. 일지에서 악보를 열고 연결이 끊겨도 완료·미완료 업무의 담당자와 기한이 유지돼야 한다. 서버에서 삭제한 업무는 다시 연결한 뒤 사라지고, 오프라인으로 돌아가도 다시 나타나지 않아야 한다. 탈퇴 확정 응답을 잃으면 확인 번호로 결과를 조회하고 삭제 명령은 반복하지 않는다. 이 시험은 운영 데이터나 외부 메일 발송을 사용하지 않는다.

`e2e/deletion-outcomes.mjs`는 확인 번호를 받은 뒤 삭제 명령이 서버에 닿기 전에 연결을 끊고, 결과 확인 중에는 재전송할 수 없는지 점검한다. 비밀번호가 달라 서버가 거절하면 본인 확인을 다시 요구해야 한다. 두 경우 모두 서버의 계정과 연습일지, 이 기기의 로그인과 일지 사본을 보존해야 한다. 결과 조회도 끊으면 새로고침과 새 탭에서 삭제 대신 결과 확인만 허용한다. 같은 기기의 기존 탭은 미확인 요청을 새 번호로 대체할 수 없다. 별도로 로그인한 다른 프로필이 새 번호를 발급받으면 기존 번호로는 결과를 알 수 없으므로 `/users/me`로 같은 계정이 유지되는지 대조한다. 본인 계정이 유지되면 이 기기의 사본을 보존한다. 결과 조회 도중 연결이 다시 끊기면 확인을 보류한다. 새 삭제가 완료되면 해당 계정의 사본과 로그인 정보를 지운다.

`e2e/score-filenames.mjs`는 같은 서버에 별도 시험 곡을 만들고 브라우저 메모리에서 한글·영문·이모지 파일명을 지정한다. 두 쪽 PDF는 UTF-8로 254·255·256바이트, 일반 XML과 압축 MXL은 각각 확장자를 포함해 179·180·181·255자로 시험한다. 새로고침 뒤 선택한 악보 탭의 이름, PDF의 각 쪽 또는 MusicXML의 마디 수, 피아노 파트의 재생 예약과 내려받은 원본 바이트를 대조한다. 삭제 응답 204 뒤 개별 조회 404와 빈 목록을 확인한다. 로컬 파일시스템의 이름 제한과 실제 객체 삭제 완료는 별도 검증 대상이다.

## Windows 브라우저 검사

`Windows browser checks`는 작업자가 dev를 선택해 수동으로 시작한다. 일반 push나 pull request에서는 실행되지 않는다. Windows에서 브라우저를 한 종류씩 분리하고, 한쪽이 실패하더라도 다른 쪽의 결과를 수집한다. 각 브라우저에서 임시 화면 빌드를 시험한 뒤 서비스 워커가 있는 일반 빌드를 새로 만들어 오프라인 복구를 확인한다. 첫 검사에서 오류가 나도 빌드 도구가 준비된 상태라면 설치형 웹 검사는 진행한다. 배포 작업, 운영 비밀, 운영 계정은 사용하지 않는다.

로컬에서는 dev 체크아웃에서 Node와 pnpm, 선택한 브라우저, MXL 악보 시험용 Python 3가 필요하다. Windows는 `python`, macOS·Linux는 `python3`로 호출한다. Windows 작업은 실제 브라우저를 열어 운영체제와 브라우저 버전, 대상 커밋을 기록한다. Windows에서는 Git Bash로 아래 명령을 실행한다. 로컬 포트 4173과 4174는 비어 있어야 한다. 같은 출력 폴더를 다시 빌드하므로 두 검사를 순서대로 실행한다.

```sh
pnpm install --frozen-lockfile
pnpm --filter @feelmyrythm/core run build
pnpm --filter @feelmyrythm/audio run build
FMR_DESKTOP_SUITE=web sh scripts/portfolio-auth-mode.sh exec -- pnpm exec playwright test --config=e2e/desktop.config.ts --project=msedge
FMR_DESKTOP_SUITE=pwa sh scripts/portfolio-auth-mode.sh exec -- pnpm exec playwright test --config=e2e/desktop.config.ts --project=msedge
```

Chrome은 두 명령 모두 `--project=chrome`으로 실행한다. 지정한 브라우저가 없으면 해당 검사가 실패한다. 호스트 OS와 브라우저 종류 및 버전, dev 커밋, 일반 화면과 오프라인 검사별 통과·실패 수를 분리해 기록한다. `--project=chromium`으로 시험 절차를 다른 호스트에서 확인할 수 있다. 이 예행연습은 Windows 실행 기록으로 집계하지 않는다. 실제 태블릿 펜, 시스템 화면 읽기, 장치 잠금과 소리 출력에는 해당 기기가 필요하다.

브라우저 설치 정보는 [GitHub Windows 실행 이미지](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-Readme.md)와 [Playwright 브라우저 채널](https://playwright.dev/docs/browsers)을 참고한다.
