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
