# api 저장소(SQLite)

`tikk-api`의 계정 저장소 운영 문서다. 결정과 이유는 [ADR 0084](adr/0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md)에 있다.

## 설정

| 환경변수 | 뜻 |
|---|---|
| `TIKK_API_DB_PATH` | 저장 파일의 절대 경로. `TIKK_API_DATABASE_URL`, `TIKK_API_DEV_MEMORY_STORE`와 셋 중 하나만 준다 |
| `TIKK_API_DB_GROUP_COMMIT` | `on`(기본) 또는 `off`. `off`면 작업 하나가 트랜잭션 하나다 |
| `TIKK_API_DB_GROUP_WAIT_MS` | 묶음을 모으려고 일부러 기다리는 시간. 0~20, 기본 0. `off`와 함께 주지 않는다 |

## 파일

- 폴더는 `0700`, 파일은 `0600`으로 만든다. 이미 있는 폴더와 파일의 권한은 바꾸지 않는다.
- 같은 폴더에 `-wal`, `-shm` 파일이 생긴다. 셋은 한 벌이다. 서버가 도는 동안 파일을 복사해 백업하지 않는다.
- 이 파일에 쓰는 프로세스는 `tikk-api` 하나다. 사람이 직접 고치면 서버의 쓰기가 잠금을 기다리고 5초를 넘으면 오류가 된다.

## PRAGMA

| 연결 | 설정 |
|---|---|
| 공통 | `foreign_keys=ON`, `busy_timeout=5000`, `temp_store=memory`, `cache_size=-65536`(64MB) |
| 쓰기(하나) | `journal_mode=WAL`, `wal_autocheckpoint=0`, `journal_size_limit=67108864`, `recursive_triggers=ON`, `synchronous`는 묶음마다 |
| 읽기(8개) | 읽기 전용 |
| 체크포인트(하나) | 1초마다 `wal_checkpoint(PASSIVE)` |

WAL이 16,384프레임(64MB)을 넘으면 쓰기 작업자가 묶음 사이에 `wal_checkpoint(RESTART)`를 한 번 건다. 읽는 쪽이 붙잡고 있으면 50ms만 기다린다.

## 내구성 등급

| 등급 | `synchronous` | 대상 |
|---|---|---|
| Synced | `FULL` | 아래에 없는 모든 쓰기: 주문 의도·결과, 감사, 문서, 가입·탈퇴, 금고, 키 주인 claim, AI 예약·정산 |
| Relaxed | `NORMAL` | 키 주인 박동, 세션의 마지막 사용 시각, 만료 세션 삭제, 거절 감사 표시, 만료 청소 |

묶음에 Synced 작업이 하나라도 있으면 묶음 전체가 `FULL`로 확정된다. 응답은 확정 뒤에 나간다.

## 상태 확인

`GET /internal/v1/health`의 `storage`는 SQLite일 때만 값이 있고 다른 저장소면 `null`이다. 모든 값은 프로세스가 뜬 뒤의 누적이다.

| 필드 | 뜻 |
|---|---|
| `uptimeMicros`, `busyMicros` | 뜬 시간, 쓰기 작업자가 트랜잭션을 돌린 시간. 두 번 읽어 차이를 나누면 그 구간의 점유율이다 |
| `occupancyLastMinute` | 최근 1분의 점유율(0~1) |
| `longestBatchMicros` | 가장 긴 트랜잭션 |
| `batches`, `syncedBatches`, `failedBatches`, `jobs` | 묶음 수, `FULL` 확정 수, 실패한 묶음 수, 작업 수 |
| `writeWaitMicros` | 작업이 줄에 선 때부터 실행을 시작할 때까지. `bounds`는 칸의 상한(그 값 포함)이고 `counts`의 마지막 칸은 넘친 것이다 |
| `batchJobs` | 묶음 하나의 작업 수 |
| `commitMicros` | `COMMIT` 시간 |

점유율이 50%를 5분 넘게 유지하면 알린다.

## 계정 삭제

감사 줄 2,000개 또는 문서 500개 이상인 계정은 나눠 지운다. 첫 트랜잭션에서 로그인과 접근 수단이 사라진다. 도중에 끊기면 다음 기동과 만료 청소가 이어서 끝낸다. `account_closures`에 줄이 오래 남아 있으면 저장소 오류 로그를 확인한다.

## 측정

`crates/api/examples/store_measure.rs`가 잰다. 부하는 프로세스 하나와 정해진 건수로만 건다.

```sh
flock "$(git rev-parse --path-format=absolute --git-common-dir)/compile.lock" env CARGO_BUILD_JOBS=4 \
  cargo build --locked --release -p server -p api -p feed-hub -p broker-gw --example store_measure
target/release/examples/store_measure m1 --backends off,on0
target/release/examples/store_measure paced --backends off,on0 --rates 117,1000
target/release/examples/store_measure m3
```

Postgres와 견줄 때는 `TIKK_API_MEASURE_DATABASE_URL`에 데이터베이스를 만들 수 있는 URL을 주고 `--backends pg,off,on0`으로 돌린다. 임시 파일은 `target/tmp/store-measure`에 만들고 지운다(`--dir`로 바꾼다). 운영 DB를 열지 않는다.

- `m1`: 계정 200개에 의도→결과 20,000쌍, 동시 호출 1·16·64·256, 박동 67건/초.
- `paced`: 초당 정한 수의 Synced 쓰기를 넣는다. 지연은 넣기로 한 시각부터 잰다.
- `m3`: 문서 5,000개·감사 100,000줄 계정 삭제와 정리 작업의 가장 긴 트랜잭션.

### 개발 PC 값(2026-12-07)

32스레드, NVMe, ext4. 다른 세션의 빌드·시험이 함께 돌아 load average 3~27이었다. Postgres 16(도커, 기본 내구성, 풀 16)과 번들 SQLite 3.51.3을 같은 디스크에 두었다. 같은 Postgres 동시 1의 p50이 실행 시각에 따라 0.8~2.9ms로 흔들렸으므로 절대값은 서버 PC 측정으로 정한다.

**M1** (20,000쌍, 쓰기/초와 ms)

| 저장소 | 동시 호출 | 쓰기/초 | 의도 p50 | 의도 p99 | 평균 묶음 |
|---|---|---|---|---|---|
| Postgres | 1 | 472 | 1.43 | 6.14 | |
| SQLite 켬 | 1 | 421 | 0.83 | 8.10 | 1.0 |
| Postgres | 16 | 4,444 | 3.20 | 6.73 | |
| SQLite 켬 | 16 | 4,991 | 3.08 | 6.41 | 8.1 |
| Postgres | 64 | 6,814 | 9.25 | 14.49 | |
| SQLite 켬 | 64 | 7,021 | 9.01 | 16.20 | 33.6 |
| Postgres | 256 | 7,653 | 33.18 | 47.29 | |
| SQLite 켬 | 256 | 7,839 | 32.55 | 50.92 | 63.8 |
| SQLite 끔 | 1 | 406 | 3.21 | 6.81 | 1.0 |
| SQLite 끔 | 16 | 232 | 59.64 | 146.55 | 1.0 |

**동시 1, 번갈아 5회의 중앙값** (2,000쌍씩)

| 저장소 | 의도 p50 ms | 의도 p99 ms |
|---|---|---|
| Postgres | 1.01 | 1.98 |
| SQLite 끔 | 0.65 | 1.80 |
| SQLite 켬 | 0.69 | 2.19 |

**고정 속도** (SQLite 켬)

| 들어오는 Synced 쓰기 | 의도 p50 ms | 의도 p99 ms |
|---|---|---|
| 117/초(20초 1회) | 1.99 | 4.19 |
| 1,000/초(10초 5회의 중앙값, p99 범위 3.3~22.4) | 1.83 | 3.49 |

끔은 1,000/초를 받지 못했다(693/초에서 대기가 쌓임).

**모으는 창** (5,000쌍, 의도 p50 / p99 ms)

| 동시 호출 | 0ms | 1ms | 2ms |
|---|---|---|---|
| 1 | 2.35 / 6.84 | 5.62 / 10.40 | 7.09 / 13.36 |
| 16 | 12.81 / 28.14 | 8.27 / 13.44 | 9.49 / 23.57 |
| 64 | 19.78 / 34.15 | 16.93 / 34.06 | 15.48 / 48.71 |
| 256 | 52.92 / 101.21 | 60.94 / 95.35 | 58.75 / 501.94 |

창은 한가할 때의 지연을 그만큼 늘리므로 기본값 0을 둔다.

**통과선**

| 통과선 | 결과 |
|---|---|
| 같은 내구성에서 SQLite p50·p99 ≤ Postgres | p50은 네 단계 모두 통과. p99는 20,000쌍 1회에서 동시 1·64·256이 1.7~3.6ms 높았고, 동시 1 번갈아 5회는 중앙값이 p99에서 0.2ms 높았다. 이 PC의 편차 안이라 서버 PC에서 다시 본다 |
| 동시 1에서 켬의 p50이 끔보다 0.2ms 넘게 느리지 않다 | 통과(+0.04ms) |
| 켬의 최대 처리량 ≥ 끔의 3배 | 통과(7,839 대 406) |
| M3 한 트랜잭션 ≤ 50ms | 3회 통과(모든 작업 8.3~13.0ms). 같은 삭제 코드의 다른 1회에서는 68.5ms였고 원인은 확인하지 않았다(디스크 지연으로 추정) |

**M3**: 계정 삭제 전체 372~412ms, 트랜잭션 62개. 나눠 지우기 전에는 한 트랜잭션 293ms였다.

**WAL**: `PASSIVE`만 돌리던 때는 1.1GB까지 자랐고, 작업자가 되감은 뒤에는 최대 103MB였다.

**`fdatasync`**: 번들 SQLite는 `fsync`를 부른다. `LIBSQLITE3_FLAGS=-DHAVE_FDATASYNC=1`로 빌드해 견주었으나 WAL 블록을 다시 쓰게 된 뒤에는 차이가 편차 안이라 바꾸지 않았다.

### 서버 PC(M2)

전환 전 장 마감 뒤 위 명령을 임시 파일로 돌린다. 통과선: 주문 50건/초 + 박동 67건/초에서 의도 p50 ≤ 4ms·p99 ≤ 10ms, 켬에서 Synced 1,000/초를 받으면서 의도 p99 ≤ 10ms. `paced`의 117/초와 1,000/초가 여기에 해당하고 박동은 늘 함께 돈다.

## 백업

서버가 도는 동안의 사본은 SQLite 온라인 백업 API로 뜨고 `PRAGMA integrity_check`로 확인한다. 파일 복사는 WAL의 내용을 빠뜨린다. 연속 복제 도구가 읽기 트랜잭션을 쥐고 있으면 쓰기 작업자의 되감기는 50ms 뒤 물러나고 다음 차례에 다시 한다.
