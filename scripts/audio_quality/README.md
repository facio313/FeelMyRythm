# Audio quality measurement tools

FeelMyRythm의 실기기 녹음을 같은 절차로 재검사하기 위한 두 개의 독립 CLI다.

- `click_intervals.py`: click onset 간격에서 jitter와 누적/선형 drift를 계산한다.
- `device_offset.py`: 한 stereo WAV의 두 채널 또는 시간축이 정렬된 두 mono WAV의 click
  onset impulse train을 cross-correlation하여 기기 간 offset을 계산한다.

두 도구 모두 성공 결과를 stdout의 JSON으로 출력한다. WAV 분석 오류는 stderr의 JSON과 종료
코드 1, 선택한 품질 기준 미달은 결과 JSON과 종료 코드 2로 나타낸다. 잘못된 CLI 문법은
`argparse` 사용 안내와 종료 코드 2를 사용한다.

## Requirements

Python 3.13 이상과 표준 라이브러리만 사용한다. `apps/server/pyproject.toml`에는 NumPy와 SciPy가
선언되어 있지 않으므로, 개발 머신의 우연한 전역 설치 여부에 의존하지 않는다. RIFF/WAVE의
uncompressed integer PCM 8/16/24/32-bit를 지원한다.

## Recording setup

간격 분석은 30분 재생 전체를 한 WAV로 녹음한다. 자동 gain control, noise suppression, 파일
중간의 편집이나 time-stretch는 끄는 것이 좋다. 녹음 peak가 clipping되지 않으면서 배경보다
충분히 큰지 먼저 짧은 샘플로 확인한다.

기기 간 offset은 두 재생음을 **공통 시간축**으로 녹음해야 의미가 있다. 권장 순서는 다음과 같다.

1. stereo recorder의 왼쪽 채널에 기준 기기, 오른쪽 채널에 대상 기기가 우세하게 들어오도록
   마이크를 배치한다.
2. 또는 같은 multichannel 녹음에서 분리한, 시작 sample이 동일한 두 mono WAV를 사용한다.
3. 서로 독립적으로 시작한 recorder의 두 파일을 그대로 비교하면 recorder 시작 차이까지
   `offsetMs`에 포함되므로 Phase 4의 기기 동기 오차 증거가 될 수 없다.

Bluetooth는 설계상 Phase 4 ±10 ms DoD 대상에서 제외한다. 캘리브레이션 후 내장/유선 출력을
같은 녹음 조건으로 반복 측정한다.

## Click interval, drift, and jitter

```bash
python3 scripts/audio_quality/click_intervals.py recording-30m.wav \
  --bpm 100 \
  --max-rms-jitter-ms 1 \
  --pretty
```

`--bpm`은 인접 click이 quarter-note인 경우에 사용한다. subdivision click이라면 실제 인접
간격을 `--expected-interval-ms`로 전달한다. 기대값을 생략하면 검출 간격의 median이 nominal
interval이 된다.

주요 JSON 필드는 다음과 같다.

- `intervals.rmsJitterMs`: 각 간격과 nominal interval 차이의 RMS.
- `intervals.standardDeviationMs`: 관측 간격 자체의 population standard deviation.
- `intervals.cumulativeDriftMs`: 첫 onset부터 마지막 onset까지의 실제 span과 nominal span 차이.
- `intervals.linearFitDriftPpm`: click index 대 onset 시각 선형 회귀의 interval drift.
- `qualityGate.passed`: `--max-rms-jitter-ms` 또는 `--max-abs-drift-ms`를 준 경우의 판정.

30분 청감 DoD에는 통계와 함께 원본 녹음의 dropout/누락 click도 확인한다. 검출 개수는 예상
click 개수와 반드시 대조한다.

## Inter-device offset

한 stereo 파일:

```bash
python3 scripts/audio_quality/device_offset.py synchronized-stereo.wav \
  --reference-channel 1 \
  --target-channel 2 \
  --max-offset-ms 10 \
  --pretty
```

시간축이 같은 두 mono 파일:

```bash
python3 scripts/audio_quality/device_offset.py reference.wav target.wav \
  --max-offset-ms 10 \
  --pretty
```

`offsetMs`가 양수이면 target click이 reference보다 늦게 도착한다. 음수이면 target이 먼저
도착한다. `peakCorrelation`, `secondPeakCorrelation`, `peakMargin`도 함께 확인한다. 주기적인
click track은 박 간격의 정수배에도 상관 peak가 생길 수 있으므로 `--max-lag-ms`는 알고 있는
최대 지연보다 약간 크게, 가능하면 click 간격의 절반보다 작게 정한다. 기본값은 250 ms다.

cross-correlation은 원본 전체 sample 배열 대신 검출한 onset을 impulse train으로 보고 수행한다.
`--bin-width-ms`는 lag 해상도, `--peak-window-ms`는 실제 녹음 jitter를 모으는 peak 폭이다.
기본값은 각각 0.25 ms와 5 ms다.

## Detection tuning

기본 검출은 첫 pass에서 전체 파일의 median magnitude와 peak를 스트리밍 집계하고, 두 번째
pass에서 자동 threshold, hysteresis, 50 ms refractory interval을 적용한다.

- click을 놓치면 파형을 확인한 뒤 `--threshold 0.1`처럼 normalized threshold를 명시한다.
- 한 click을 여러 번 세면 `--min-separation-ms`를 늘리되 실제 click 간격보다 작게 유지한다.
- stereo에서 위상 상쇄를 피하려면 채널 번호를 직접 고른다. `--channel mix`는 sample frame마다
  채널 magnitude의 최대값을 사용한다.
- 음악이나 말소리의 일반 정렬 도구가 아니라 반복 click 녹음의 품질 측정 도구다.

## Streaming and memory bounds

WAV sample은 기본 65,536 frame 블록으로 읽으며 전체 audio를 메모리에 올리지 않는다.
`click_intervals.py`가 보관하는 것은 고정 크기 level histogram과 onset 시각뿐이다.
`device_offset.py`도 두 onset 목록과 제한된 lag histogram만 보관한다.

기본 50 ms 최소 간격이면 30분 파일 한 채널의 onset은 최대 36,000개다. correlation histogram은
비정상적인 CLI 인자로 메모리가 커지지 않도록 최대 2,000,001 bin으로 제한된다. 테스트에는
헤더상 30분인 합성 WAV를 257-frame 블록으로 분석하고 Python 추적 peak가 8 MiB 미만인지
확인하는 회귀 케이스가 포함되어 있다.

요청한 block은 채널 수와 sample width를 고려해 실제 PCM block당 최대 8 MiB로 제한한다.
파일 길이와 `--min-separation-ms`로 계산한 이론상 onset 수가 250,000개를 넘는 설정도 scan 전에
거부하므로, 잘못된 인자가 전체 파일 크기에 가까운 Python 객체를 만들지 않는다.

## 브라우저 합주 출력 측정

같은 컴퓨터에서 장시간 재생 중 클릭이 실제 Web Audio 그래프에 나타나는지 확인할 수 있다. 아래 설정은 일반 앱에서 두 사람이 실제 합주방을 이용하는 절차를 사용한다.

1. 개발용 로컬 서버에 서로 다른 리더·단원 계정을 만들고 4/4·120 BPM, 분할 1, 예비 한 마디, 2,048마디의 템포맵을 준비한다. 독립된 Chromium 프로세스 두 개에서 같은 버전의 방에 입장한다.
2. 각 페이지에서 마스터 음량 노드에 `AudioWorkletNode`를 병렬 연결한다. 관측 노드 출력은 무음으로 두고, 첫 입력 채널에서 절대 진폭이 0.003을 넘은 샘플 번호(`currentFrame + i`)와 `sampleRate`를 기록한다. 클릭 하나를 여러 번 세지 않도록 150ms 동안은 다시 검출하지 않는다. 이 설정은 박 간격이 500ms인 이 시험에 사용한다.
3. 두 명 모두 준비가 끝난 뒤 리더가 시작한다. 각 브라우저에서 준비·연주·정지 상태, 감지한 클릭 개수, 각 클릭 사이의 샘플 수를 기록한다. 48,000Hz에서 정상적인 한 박은 24,000샘플이다. 30분 뒤 리더가 정지했을 때 양쪽 그래프가 함께 멈추는지도 확인한다.
4. 출력 시각을 읽을 수 있으면 같은 박을 두 프로세스에서 비교한다. `getOutputTimestamp()`가 돌려준 오디오 시각과 성능 시계 시각의 쌍을 이용해 `performance.timeOrigin + performanceTime + 1000 × (클릭 샘플 번호 / sampleRate − contextTime)`을 구한다. 오디오 샘플 자체의 간격과 이 추정 출력 시각의 차이는 따로 보고한다. [W3C Web Audio 출력 시각 변환](https://www.w3.org/TR/webaudio-1.0/#dom-audiocontext-getoutputtimestamp)

2026-12-04에는 macOS에서 독립 Chrome Headless Shell 151.0.7922.34 프로세스 두 개와 전용 loopback 서버·SQLite를 사용했다. 준비 2/2 뒤 리더가 시작해 본박 상태에서 실제 1,803.002초가 지난 뒤 정지했다. 예비박을 포함해 첫 클릭부터 마지막 클릭까지 각 약 1,805초, 각 3,610클릭을 감지했다. 리더 정지 뒤 양쪽이 대기로 바뀌었고 1.5초간 추가 클릭은 0개였다.

| 관측값                    |                  리더 |                  단원 |
| ------------------------- | --------------------: | --------------------: |
| 클릭 간격 최솟값 / 최댓값 | 500.000 / 1,000.000ms | 499.979 / 1,000.000ms |
| 500ms 기준 간격 오차 RMS  |               8.323ms |               8.323ms |
| 누락 / 중복               |                 1 / 0 |                 1 / 0 |

두 쪽 모두 첫 클릭 후 1,562.5초에 시작한 간격이 1,000ms였고, 같은 한 박은 Web Audio 예약 기록에도 없었다. 그 결과 첫 클릭에서 마지막 클릭까지의 경과를 **관측한 클릭 개수만으로** 계산하면 약 500ms가 더해진다. 빠진 박을 반영해 이상적인 박 번호와 비교하면 마지막 클릭의 샘플 시각 차이는 리더 0ms, 단원 0.021ms였다. 임의로 간격을 보간하지 않았다.

같은 박 3,610쌍의 출력 시각 추정 차이는 절댓값 95백분위 42.727ms, 최대 42.844ms였고 763쌍이 10ms를 넘었다. 리더에서 단원을 뺀 차이의 중앙값은 첫 1분 0.021ms에서 마지막 1분 42.691ms로 이동했다. 이 측정은 클릭 누락 0 및 출력 시각 차이 ±10ms 기준을 충족하지 못했다. 최초 일반 Chrome 실행은 두 번째 집계 전에 브라우저가 닫혀 위 수치에서 제외했다.

750ms 사전 예약과 출력 시계 보정을 적용한 뒤 같은 macOS 호스트와 두 독립 Chromium 프로세스에서 다시 측정했다. 120 BPM·48kHz로 1,803.005초 연주한 뒤 리더가 정지했다.

| 측정값                              |  수정 전 | 수정 후 |
| ----------------------------------- | -------: | ------: |
| 출력 클릭 수 (각 브라우저)          |    3,610 |   3,611 |
| 누락 / 중복 (각 브라우저)           |    1 / 0 |   0 / 0 |
| 두 출력 시각 차이의 절댓값 95백분위 | 42.727ms | 0.929ms |
| 두 출력 시각 차이의 절댓값 최댓값   | 42.844ms | 4.481ms |
| 10ms를 넘은 박 쌍                   |      763 |       0 |

보정 후 리더의 박 간격은 496.333–500.521ms, 단원은 495.896–500.542ms였다. 500ms 대비 간격 오차의 RMS는 각각 0.170ms와 0.191ms였다. 출력 시각 추정값은 모든 클릭에 있었고, 양쪽 모두 정지 후 추가 출력이 0개였다. 재생 중 앞으로 예약한 마지막 클릭은 정지하면서 취소되므로 예약 수 3,612개와 실제 출력 수 3,611개를 구분했다. 한 호스트에서 각 조건을 한 번씩 측정한 결과다.

이 방식은 로컬 프로그램의 예약과 렌더링을 측정한다. iOS·Android 기기 사이의 실제 스피커 오차는 앞의 공통 시간축 WAV 녹음 절차로 측정한다.

### 서로 다른 네트워크 지연과 단원 재합류

같은 컴퓨터에서 독립 Chromium 두 개를 사용하면 실제 기기 시계가 벌어지지 않은 상태에서 통신 경로가 만드는 오차를 측정할 수 있다. 2026-12-04에 전용 loopback FastAPI·SQLite와 리더·단원 계정으로 131.178초 동안 확인했다. 32마디 PDF를 매핑하고, 4/4·120 BPM·한 마디 예비박·1–32마디 네 번 반복으로 새 합주방을 만들었다. 각 페이지에서 **악보 보기**를 연 뒤 준비 2/2를 확인하고 시작했다. 위 절차와 같은 마스터 출력 AudioWorklet로 48 kHz에서 클릭을 검출했다. 스피커나 마이크는 사용하지 않았다.

| 단원 경로                                | 실제 단원 RTT 중앙값 | 단원−리더 클릭 시차 중앙값 | 클릭 시차 절댓값 95백분위 | 단원−리더 악보 마디 전환 중앙값 |
| ---------------------------------------- | -------------------: | -------------------------: | ------------------------: | ------------------------------: |
| 대칭 경로의 첫 24초                      |            110.10 ms |                   −2.18 ms |            2.29 ms (48박) |               −0.05 ms (12마디) |
| 송수신 비대칭으로 바꾼 뒤 40초           |            172.94 ms |                  −29.89 ms |           47.37 ms (81박) |              −33.25 ms (20마디) |
| 소켓 재접속 후 20초                      |            182.01 ms |                  −77.77 ms |           77.84 ms (40박) |              −83.85 ms (10마디) |
| 단원 페이지를 다시 열어 다음 마디로 합류 |           183.84 ms¹ |                  −74.70 ms |           75.58 ms (59박) |              −80.80 ms (15마디) |

¹ 마지막 행의 RTT는 합류 후의 주기 표본 2개다. 클릭 시차에는 합류 첫 박을 포함한다. 클릭은 각 프로세스의 출력 샘플을 공통 시각으로 환산한 결과이며, 마디 전환은 PDF의 현재 마디 강조가 DOM에 반영된 시각이다. 음의 물리적 도착 및 화면 패널의 실제 발광 시각은 측정하지 않았다.

**재현 절차**

1. 위 두 브라우저에 가입한 실제 테스트 사용자 세션을 넣고 탐색하기 전에 각 `BrowserContext`에 합주방 WebSocket 경로를 등록한다. `connectToServer()`로 동일한 로컬 서버에 연결한다. 프레임의 내용과 순서를 보존하면서 양쪽 방향을 별도로 지연한다. 리더는 송수신 각각 12±4 ms, 단원은 각각 58±10 ms로 시작한다. HTTP와 공동 필기 채널은 정상 연결해 둔다. [Playwright WebSocketRoute](https://playwright.dev/docs/api/class-websocketroute)
2. 리더 시작 뒤 두 브라우저가 `연주 중`이 된 것을 시간 0으로 잡는다. 24초에 단원만 송신 165±6 ms·수신 9±5 ms로 바꾼다. 64초에 단원 방 소켓 양쪽을 닫고 5.5초 동안 그 단원의 새 방 연결도 닫는다. 이때 원래 페이지와 오디오 엔진을 유지한다. 재접속 허용 뒤 리더 화면의 준비 2/2를 다시 확인한다.
3. 그 시점에서 20초 뒤 단원의 방 연결을 다시 차단하고 그 페이지만 새로 고친다. 4.5초 뒤 연결을 열고, **악보 보기 → 소리 켜고 합류**를 누른다. 리더 연주를 유지하면서 합류한 단원의 첫 출력 샘플과 실제 선택된 PDF 마디를 확인한다. 29초 후 리더가 정지하고 양쪽 대기 및 추가 클릭 유무를 확인한다.
4. 최초 예비박 클릭을 0번으로 두고 500 ms 간격의 같은 박끼리 대응시킨다. 매 4번째 클릭에서 PDF 현재 마디의 변경을 함께 기록한다. 단원 페이지를 새로 고치기 전후의 Web Audio 샘플 번호는 별도로 보존한다. 새 페이지에 진입한 뒤부터 합류를 누를 때까지의 의도된 무음은 누락으로 세지 않는다.

다음 코드에서 `profile.up`과 `profile.down`은 각각 `[기본 지연, 변동 폭]`이며 단위는 밀리초다. `profile.blocked = true` 뒤 `profile.disconnect()`하면 현재 연결과 해당 기간 중 재연결을 함께 끊을 수 있다. 송신과 수신 프레임 수가 다를 수 있으므로 각 방향에서 지터 순서를 별도로 센다.

```js
await context.routeWebSocket(/\/ws\/rooms\//, (client) => {
  if (profile.blocked) {
    client.close({ code: 1012, reason: 'test path offline' });
    return;
  }
  const server = client.connectToServer();
  let closed = false;
  profile.disconnect = () => {
    closed = true;
    client.close({ code: 1012, reason: 'test path offline' });
    server.close({ code: 1000 });
  };
  const jitter = [-1, 0.5, 0, 1, -0.5, 0.25, -0.25, 0.75];
  function forward(source, destination, direction) {
    let sequence = 0;
    let due = 0;
    source.onMessage((frame) => {
      const [base, spread] = profile[direction];
      const delay = base + spread * jitter[sequence++ % jitter.length];
      const now = performance.now();
      due = Math.max(due + 0.25, now + delay);
      setTimeout(
        () => {
          if (!closed && !profile.blocked) destination.send(frame);
        },
        Math.max(0, due - now),
      );
    });
  }
  forward(client, server, 'up');
  forward(server, client, 'down');
});
```

대칭 상태의 단원 원시 시계 오차 중앙값은 +0.71 ms였다. 비대칭으로 바꾼 직후의 네 표본은 +79.39 ms였다. 서버의 수신·송신과 브라우저의 송신·수신 시각을 쓰는 왕복 공식에서 방향별 지연 차이의 절반이 시계 차이처럼 관측된다. 이 프로필의 이론 편향은 (165−9)/2 = +78 ms다. 실제로 기록한 프로토콜 시각을 앱 필터에 다시 넣으면 +1.95 → +17.83 → +30.05 → +40.01 → +47.75 ms로 변했고, 소켓 재접속 후 10회 초기 표본으로 +80.09 ms를 얻었다. 전송된 송신 시각은 정수 ms로 반올림되므로 앱 내부 원시 타임스탬프와 최대 약 0.5 ms 차이가 있다. [NTPv4 시각차·왕복 지연 식, RFC 5905 §8](https://datatracker.ietf.org/doc/html/rfc5905#section-8)

첫 단원 페이지의 출력은 잠시 끊긴 소켓을 넘어 189박 연속이었다. 리더의 267박과 새 단원 페이지의 59박도 각 연속 재생 구간에서 누락·중복이 없었다. 새 단원의 첫 발음은 합류 버튼을 누른 뒤 615 ms에 있었고, 리더의 208번째 0 기반 클릭인 두 번째 반복의 20마디 첫 박과 대응했다. 단원 PDF는 해당 첫 박보다 9.6 ms 앞서 20마디를 표시했다. 리더 정지 뒤 양쪽 모두 대기로 복귀했고 추가 출력은 없었다. **심한 송수신 비대칭에서는 박과 마디의 순서를 유지해도 두 연주자가 10 ms 안에서 들을 수 있다는 보장은 없다.**

#### 재접속할 때 유효한 시각 표본을 기다리는지 검사

같은 FastAPI·PDF와 독립 브라우저에서 리더 송수신 지연을 각각 18 ms, 단원을 각각 35 ms로 고정했다. 양쪽 준비 2/2로 시작하고 7.5초 후 단원의 방 연결만 0.9초 동안 끊었다. 최초 차단으로부터 6.5초 동안 단원에게 가는 PONG만 버려 새 연결의 10표본 수집을 다음 요청 주기까지 늦췄다. 다른 방 메시지는 계속 전달했다. 경로의 방향별 지연과 서버 시계는 두 실행 모두 같았다.

| 재접속 처리                 | 새 JOINED부터 시각 재획득까지 | 기존 출력시차 중앙값에서 최대 이탈 | 단원 클릭 간격 최소–최대 | 리더/단원 클릭 |
| --------------------------- | ----------------------------: | ---------------------------------: | -----------------------: | -------------: |
| 초기값 0을 측정값으로 전달  |                      11.538초 |                          90.953 ms |       500.000–504.188 ms |        55 / 55 |
| 초기 표본 대기 중 보정 보류 |                      11.545초 |                           0.128 ms |       499.979–500.021 ms |        55 / 55 |

이탈은 차단 직전의 정상 재생 구간 중앙값을 기준으로, 새 JOINED부터 유효 표본 도착 후 오디오 선예약 750 ms까지의 실제 출력에서 구했다. 두 실행 모두 누락·중복은 없었다. 새 소켓이 이전 시계 표본을 초기화할 때의 0을 입력하면, 새 표본을 받는 동안에도 출력 보정이 잘못된 방향으로 누적됐다. 현재 구현은 미확정 시계 차이를 유효하지 않은 값으로 표시한다. 이미 연주 중이면 마지막으로 적용한 보정량에서 계속 연주하고, 대기 중인 새 단원은 유효 표본 뒤 실제 다음 마디를 예약한다. 새 연결에서 유효하게 측정된 0은 정상값이며 초기 표본을 다시 계산한다. 이 수정은 송수신 경로 자체의 비대칭 편향에는 영향을 주지 않는다.

새 페이지의 시작 경로도 따로 확인했다. 단원의 초기 PONG을 막은 상태로 리더를 시작하자, 단원은 소리 준비를 마쳤지만 시각 표본을 기다리는 동안 출력이 0개였다. 측정을 열어 주자 첫 발음과 PDF가 5마디 첫 박에서 시작했고 리더와 출력 시차는 +2.012 ms였다. 연주 중 단원 페이지를 새로 고치고 다시 측정을 막은 상태에서 ‘소리 켜고 합류’를 눌러도 출력은 0개였다. 새 표본 수집 뒤 첫 발음과 PDF는 13마디 첫 박으로 들어갔고 시차는 +2.075 ms였다. 이 두 수치는 송수신 지연이 같은 전용 시험 경로에서 얻었다.

## Verification

```bash
python3 -m unittest discover -s scripts/audio_quality/tests -v
python3 -m compileall -q scripts/audio_quality
uv run --project apps/server ruff check scripts/audio_quality
```

## 단음 악기 녹음으로 튜너 검증

필하모니아 오케스트라 연주자들의 공식 현악기 음원을 로컬 파일 입력으로 검증했다. 원 음원의 이용 조건은 작품에 활용하는 것을 허용하며 샘플 자체를 판매하거나 배포하는 것을 제한한다. 내려받은 원음과 변환한 WAV는 저장소에 포함하지 않는다. 각 음원의 표기 음명과 옥타브는 악단이 제공한 파일명을 따른다. [음원·이용 조건·Strings ZIP](https://philharmonia.co.uk/resources/sound-samples/)

ZIP 안의 파일명은 아래 조각을 밑줄로 연결하고 `.mp3`를 붙인다. 예를 들면 `Strings/double bass/double-bass_E1_15_mezzo-forte_arco-normal.mp3`다. 가운데 숫자 1과 15는 원본 파일명의 표기를 따른다.

| 표본      | 폴더 / 파일 접두사        | 음명(MIDI)             | 음명 뒤 조각                                                                    |
| --------- | ------------------------- | ---------------------- | ------------------------------------------------------------------------------- |
| 개발 중   | guitar / guitar           | E2(40), A2(45), E4(64) | very-long_forte_normal                                                          |
| 개발 중   | double bass / double-bass | E1(28), A1(33)         | 15_mezzo-forte_arco-normal                                                      |
| 개발 중   | cello / cello             | C2(36), A3(57)         | 15_forte_arco-normal                                                            |
| 개발 중   | violin / violin           | G3(55), A4(69), B6(95) | 각각 1_mezzo-forte_arco-normal, 1_mezzo-piano_arco-normal, 15_forte_arco-normal |
| 별도 확인 | guitar / guitar           | D3(50)                 | very-long_piano_normal                                                          |
| 별도 확인 | double bass / double-bass | G1(31)                 | 15_mezzo-forte_arco-normal                                                      |
| 별도 확인 | cello / cello             | G2(43)                 | 15_forte_arco-normal                                                            |
| 별도 확인 | violin / violin           | E5(76)                 | 1_forte_arco-normal                                                             |

원음 볼륨을 보존하고 44.1kHz·16비트 모노 PCM WAV로 변환한다. 아래 macOS 예시에서 마지막 명령에 MIDI 번호와 WAV 경로를 더 붙이면 여러 파일을 함께 측정한다.

```sh
afconvert -f WAVE -d LEI16@44100 -c 1 guitar_E2_very-long_forte_normal.mp3 guitar-e2.wav
corepack pnpm --filter @feelmyrythm/audio build
node scripts/audio_quality/tuner-benchmark.mjs 40 guitar-e2.wav
```

측정기는 음원마다 새 `TunerEngine`으로 4096샘플씩 2048샘플 간격으로 분석한다. 기준음 A4는 440Hz다. 아래 전체 결과의 분모는 제곱평균제곱근(RMS) 진폭이 0.01 이상인 창이다. 대기는 입력이 이 기준 이상이지만 화면에 음명을 표시하지 않은 경우다. 창은 서로 겹치므로 각각을 독립된 녹음으로 간주할 수 없다.

| 입력과 버전                   | 레벨 충족 창 | 음명·옥타브 일치 | 옥타브만 틀림 | 다른 음명 | 대기 |
| ----------------------------- | -----------: | ---------------: | ------------: | --------: | ---: |
| 최초 10개, 전환 확인 적용 전  |          299 |              263 |             1 |         7 |   28 |
| 같은 10개, 적용 후            |          299 |              258 |             0 |         0 |   41 |
| 개발에 쓰지 않은 4개, 적용 후 |          119 |              103 |             1 |         0 |   15 |

마지막 표본의 예외는 더블베이스 G1 파일의 1.533초 여음에서 G2를 표시한 한 창이다. 최초 10개에서 RMS가 처음 기준에 도달한 창 중심을 기점으로 200–800ms 구간을 떼면 수정 후 130창 중 115창에 음명이 표시됐고, 115창 모두 표기 음명·옥타브와 일치했다.

표기 음을 A4=440인 평균율 주파수로 바꾼 값과의 편차에는 연주 자체의 조율·비브라토가 포함된다. 이를 구분하기 위해 위 200–800ms의 각 표시 창에 Hann 창을 적용하고 65536점 FFT를 계산했다. 표기음의 1–8차 배음마다 ±50센트 안에서 가장 큰 국소 피크를 찾아 로그 진폭을 포물선으로 보간했다. 전체 최대 진폭의 5% 이상인 피크가 둘 이상인 창에서만 각 피크 주파수를 배음 차수로 나눈 뒤 진폭 가중 중앙값을 계산했다. 이 추정은 표기 음명을 전제로 하므로 독립적인 옥타브 정답 판정이나 보정된 주파수 표준이 되지 않는다.

- 더블베이스 A1은 표기 55Hz 대비 표시 중앙값이 +15.0센트, 같은 녹음의 배음 추정 중앙값이 +14.8센트였다. 창별 두 추정의 절대 차이 중앙값은 0.6센트였다.
- 바이올린 B6은 표시 중앙값 +1.7센트, 배음 추정 +11.0센트였고 창별 절대 차이 중앙값이 13.4센트였다. 이 높은 음은 2000Hz 검출 상한에 가깝고 최근 5개 검출의 중앙값은 비브라토를 즉시 따라가지 않는다. 이 녹음만으로 둘의 영향을 각각 정량화할 수 없다.

이 측정이 다루는 범위는 단음 녹음과 앱의 피치 검출·표시 전처리다. 실제 휴대전화 마이크와 주변 소음, 튜너 화면을 보면서 조율할 때의 소요 시간은 별도 실험 대상이다.

### 저음 여음·옥타브 전환 검증

비교 전 표본과 판정 기준을 고정했다. 개발 입력은 위 필하모니아 14개(이미 오류를 관찰한 더블베이스 G1 포함)다. 별도 검증 입력은 Lawrence Fritts가 녹음한 University of Iowa MIS 더블베이스 E현의 F1·G1·A1·F2·G2·A2와 첼로 C현의 C2·C3다. 각 음의 ff 아르코·피치카토를 모두 사용해 16개 녹음으로 정했다. 검증 입력은 보정값을 찾는 데 쓰지 않는다. 대학은 이 샘플의 다운로드와 사용을 자유롭게 허용한다. [MIS 이용 조건](https://theremin.music.uiowa.edu/MIS.html) · [더블베이스 개별 음원](https://theremin.music.uiowa.edu/MIS-Pitches-2012/MISDoubleBass2012.html) · [첼로 개별 음원](https://theremin.music.uiowa.edu/MIS-Pitches-2012/MISCello2012.html)

기존 검사와 같은 44.1kHz 모노 PCM, 4096샘플 창·2048샘플 간격, RMS 0.01 이상을 사용한다. MIDI 음번호를 비교하며 녹음에 표기한 음의 실제 조율 편차는 별도로 취급한다. 목표는 필하모니아 G1 여음의 잘못된 옥타브를 없애면서 14개 전체와 Iowa 별도 표본 각각에서 올바른 표시율 손실을 1%p 이내로 제한하는 것이다. 잘못된 옥타브 수와 다른 음명 오류 수도 각각 늘지 않아야 한다.

실제 음 전환은 같은 악기·주법의 위아래 옥타브 두 녹음을 이어 붙여 상행·하행을 모두 검사한다. 첫 안정 구간(RMS 0.01 이상이 된 뒤 0.25초부터)에서 0.75초씩 취해 공백 없이 연결한다. 두 번째 음의 레벨은 원본과 0.5배에서 각각 시험한다. 두 번째 음의 첫 올바른 표시 시각이 기존보다 한 홉(46.4ms) 넘게 늦어지거나, 기존에 검출한 전환이 누락되면 변경을 채택하지 않는다. 연결 녹음은 자연스럽게 이음줄을 연주한 녹음과 구분한다.

Iowa 16개를 읽은 뒤 드러난 별도 문제는 두 번째 배음이 기본음보다 강할 때의 프레임 내 옥타브 선택이다. 이 문제의 개발 신호는 48kHz에서 기본음 55Hz, 2·3배음 진폭 1과 0.125, 약한 기본음 진폭 0.01인 합성음과 실제 110Hz 정현파로 정했다. 두 주기가 설명하는 잔차가 한 주기의 절반 미만일 때만 기본음 후보를 바꾸는 방법을 시험한다. 이 단계에 쓰지 않는 새 표본으로 Iowa 더블베이스 A현 B1·D2·B2·D3와 첼로 G현 A2·B2·A3·B3의 아르코·피치카토를 고정했다. 같은 음명·전환 기준을 쓰고, 앞의 두 자료에서도 정답 표시율·오류·전환 기준을 만족해야 채택한다.

연속 음 전환의 지연을 줄이는 별도 후보는 두 창에서 음높이가 일치하고 두 번째 창이 명확하게 주기적이며 입력의 진폭이 첫 후보 창의 두 배 이상일 때 확인을 한 홉 앞당기는 것이다. 새 검증 표본은 Iowa 더블베이스 D현 E2·F2·E3·F3 및 첼로 D현 E3·F3·E4·F4의 두 주법으로 고정한다. 기존 단음 자료의 정확도·전환 지연 기준을 모두 유지하고, 새 32개 연결 조건 중 최소 4개에서 전환 직전 음과 전환 후 연속 두 창의 목표음이 모두 확인되면서 지연이 한 홉 이상 줄어야 채택한다.

#### 측정 결과

YIN은 프레임의 반복 주기로 음높이를 추정한다. 특정 배음이 지배적이면 하나의 프레임에서 선택한 주기만 시간 방향으로 부드럽게 해도 기본음을 복원하기 어렵다. pYIN 연구는 이 문제를 여러 후보와 시간 경로 선택으로 다룬다. 아래 6dB 재확인은 이 앱에서 비교한 경험적 규칙이다. [de Cheveigné·Kawahara, YIN 원논문](https://www.ee.columbia.edu/~dpwe/e6820/papers/deChevK02-yin.pdf) · [Mauch·Dixon, pYIN 원논문](https://webspace.eecs.qmul.ac.uk/s.e.dixon/pub/2014/MauchDixon-PYIN-ICASSP2014.pdf)

| 단음 녹음                         | RMS 기준 통과 창 | 표기 음명·옥타브 일치, 기존→채택 | 옥타브만 다름, 기존→채택 | 다른 음명 | 대기, 기존→채택 |
| --------------------------------- | ---------------: | -------------------------------: | -----------------------: | --------: | --------------: |
| 필하모니아 14개                   |              418 |                          361→361 |                      1→0 |         0 |           56→57 |
| Iowa 더블베이스 E현·첼로 C현 16개 |              623 |                          213→213 |                  144→144 |       213 |           53→53 |
| Iowa 더블베이스 A현·첼로 G현 16개 |              602 |                          550→550 |                      0→0 |        10 |           42→42 |
| Iowa 두 악기 D현 16개             |              512 |                          426→426 |                      0→0 |        50 |           36→36 |

필하모니아 G1에서 마지막 옥타브 후보 네 창의 RMS가 0.0260에서 0.0105로 작아졌다. 기존 검출기는 1.533초 위치에 98.44Hz(G2)를 표시했다. 채택한 보정은 마지막 후보의 주기성이 약하고 확인을 시작한 창보다 진폭이 절반 이하가 되면 현재 레벨에서 다시 확인한다. 이 창은 대기로 바뀌었고 올바르게 표시하던 창을 잃지 않았다.

Iowa 표의 기준은 파일명이다. 예를 들어 F2로 표기된 더블베이스 E현 아르코의 발음 후 0.25~0.65초를 Hann 창으로 분석하면 주요 스펙트럼 봉우리는 약 78.1·156.5·234.8Hz다. 표준 F2 87.31Hz보다 거의 두 반음 낮다. 반면 같은 현 G1 아르코에서 96.2Hz와 144.7Hz 성분은 약 48Hz의 짝수·홀수 배음과 맞고 두 번째 배음이 강하다. 따라서 표기와 다른 모든 창을 검출기 자체의 오류 수로 해석할 수 없다. 단일 저음에서 첫 검출부터 상위 배음에 머무는 사례는 여전히 해결 과제다.

96개 연결 조건 중 두 번째 표기 음을 한 번 이상 올바르게 표시한 조건은 71개, 두 창 연속으로 표시한 조건은 63개였다. 원 검출기와 채택한 보정의 조건별 첫 표시·연속 확인 시각은 전부 같았다. 전환 직전 마지막 창도 첫 음과 일치하고 전환 뒤 두 창이 연속 일치한 30개에서는 두 번째 확인까지 225~643ms였다. 약하거나 감쇠가 빠른 녹음에는 잘라 연결하기 전 이미 표시할 음이 사라진 경우도 있었다. 이 수치는 실제 연속 연주 녹음이나 마이크 전체 입력 지연을 측정한 값과 구분한다.

- 두 주기의 잔차를 추가 비교한 후보는 합성 55Hz에서 기존의 109.50Hz 대신 55.00Hz를 선택했고, 순수 110Hz도 보존했다. 첫 Iowa 16개에서 옥타브 불일치가 144→74로 줄었지만, 필하모니아 바이올린 E5에 새로운 옥타브 불일치가 생겼고 기존에 목표음을 한 번 표시한 연결 조건 두 개에서 표시가 사라졌다. 사전 기준을 충족하지 않아 제외했다.
- 증가하는 진폭을 이용한 빠른 전환 후보는 새 D현 32개에서 두 창 연속 확인이 빨라진 조건이 0개였다. 별도 분기를 추가할 근거가 없어 제외했다.

Iowa 파일명은 각각 `Bass.{arco,pizz}.ff.sul{현}.{음}.stereo.aif`, `Cello.{arco,pizz}.ff.sul{현}.{음}.stereo.aif`이다. 위 음원 링크의 AIFF 파일을 기존 명령과 같은 44.1kHz 모노 WAV로 변환한 뒤 다음처럼 측정한다. 각 옥타브 쌍에서 두 방향과 두 레벨을 모두 생성한다.

```sh
node scripts/audio_quality/tuner-benchmark.mjs 29 Bass.arco.ff.sulE.F1.stereo.wav 41 Bass.arco.ff.sulE.F2.stereo.wav
node scripts/audio_quality/tuner-benchmark.mjs --transitions 29 Bass.arco.ff.sulE.F1.stereo.wav 41 Bass.arco.ff.sulE.F2.stereo.wav
```
