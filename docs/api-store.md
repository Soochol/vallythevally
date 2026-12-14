# api 저장소(SQLite)

`tikk-api`의 계정 저장소 운영 문서다. 결정과 이유는 [ADR 0084](adr/0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md)에 있다.

## 설정

| 환경변수 | 뜻 |
|---|---|
| `TIKK_API_DB_PATH` | 저장 파일의 절대 경로(필수) |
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
| Relaxed | `NORMAL` | 키 주인 박동, 세션의 마지막 사용 시각, 만료 세션 삭제, 거절 감사 표시, 만료 청소(60초 타이머) |

묶음에 Synced 작업이 하나라도 있으면 묶음 전체가 `FULL`로 확정된다. 응답은 확정 뒤에 나간다.

## 상태 확인

`GET /internal/v1/health`의 `storage`는 SQLite 통계를 담는다. 모든 값은 프로세스가 뜬 뒤의 누적이다.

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

## 문서 변경 알림

문서 변경 SSE 알림은 계정별 채널(`ChangeHub`, 용량 64)로 보낸다. 구독자가 없는 계정은 채널을 두지 않고 보내지 않는다. SSE 스트림을 열 때는 따라잡기 조회보다 먼저 구독을 등록하고, 쓰기 알림은 `COMMIT` 확정 뒤에 보낸다. 마지막 구독이 끝나면 그 계정의 채널을 지우며, 채널이 밀리면(`Lagged`) 저장소의 `changes` 조회로 이어 받는다.

## 세션 캐시와 만료 청소

`SqliteStore`는 프로세스 메모리에 최대 8,192개, 수명 10초짜리 세션 캐시(`SessionCache`)를 둔다. 없는 토큰과 탈퇴 중인 계정은 캐시하지 않고, 적중할 때도 저장된 시각으로 만료를 다시 계산한다.

- **마지막 사용 시각 갱신**: 캐시 적중은 DB를 쓰지 않으며, 항목이 10초 뒤 비워질 때 기존 `SESSION_TOUCH_SECONDS`(1시간) 규칙으로 갱신한다.
- **무효화**: 쓰기 작업자가 `COMMIT`을 확정한 뒤 응답을 돌려주기 전에 `forget`을 부른다.
- **만료 청소 타이머**: `tikk-api`가 뜰 때와 그 뒤 60초(`PURGE_EVERY`)마다 백그라운드 작업이 `purge_expired`로 만료된 `pending_logins`·세션과 중단된 계정 삭제(`finish_closures`)를 정리한다. 로그인 요청은 청소를 기다리지 않으며, 실패한 주기는 경고만 남기고 다음 주기에 다시 돈다.

| 쓰기 경로 | 무효화 범위 |
|---|---|
| `revoke_session` | 해당 세션 해시 |
| `touch_session` 만료 삭제 | 해당 세션 해시 |
| `bind_device_key` (새 키 묶음) | 해당 세션 해시 |
| `update_profile` | 해당 계정 전체 |
| `delete_account` (`begin_in`) | 해당 계정 전체 |

## 측정

`crates/api/examples/store_measure.rs`가 잰다. 부하는 프로세스 하나와 정해진 건수로만 건다.

```sh
flock "$(git rev-parse --path-format=absolute --git-common-dir)/compile.lock" env CARGO_BUILD_JOBS=4 \
  cargo build --locked --release -p server -p api -p feed-hub --example store_measure
target/release/examples/store_measure m1 --backends off,on0
target/release/examples/store_measure paced --backends off,on0 --rates 117,1000
target/release/examples/store_measure m3
```

임시 파일은 `target/tmp/store-measure`에 만들고 지운다(`--dir`로 바꾼다). 운영 DB를 열지 않는다.

- `m1`: 계정 200개에 의도→결과 20,000쌍, 동시 호출 1·16·64·256, 박동 67건/초.
- `paced`: 초당 정한 수의 Synced 쓰기를 넣는다. 지연은 넣기로 한 시각부터 잰다.
- `--repeat n`: `m1`·`paced`를 n번 되풀이한다. 저장소를 번갈아 재고, 각 회의 줄 뒤에 열마다의 중앙값 줄을 낸다.
- `m3`: 문서 5,000개·감사 100,000줄 계정 삭제와 정리 작업의 가장 긴 트랜잭션.

### 개발 PC 값(2026-12-07)

32스레드, NVMe, ext4. 다른 세션의 빌드·시험이 함께 돌아 load average 3~27이었다. 번들 SQLite 3.51.3을 측정했다.

**M1** (20,000쌍, 쓰기/초와 ms)

| 저장소 | 동시 호출 | 쓰기/초 | 의도 p50 | 의도 p99 | 평균 묶음 |
|---|---|---|---|---|---|
| SQLite 켬 | 1 | 421 | 0.83 | 8.10 | 1.0 |
| SQLite 켬 | 16 | 4,991 | 3.08 | 6.41 | 8.1 |
| SQLite 켬 | 64 | 7,021 | 9.01 | 16.20 | 33.6 |
| SQLite 켬 | 256 | 7,839 | 32.55 | 50.92 | 63.8 |
| SQLite 끔 | 1 | 406 | 3.21 | 6.81 | 1.0 |
| SQLite 끔 | 16 | 232 | 59.64 | 146.55 | 1.0 |

**동시 1, 5회 중앙값** (2,000쌍씩)

| 저장소 | 의도 p50 ms | 의도 p99 ms |
|---|---|---|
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
| 동시 1에서 켬의 p50이 끔보다 0.2ms 넘게 느리지 않다 | 통과(+0.04ms) |
| 켬의 최대 처리량 ≥ 끔의 3배 | 통과(7,839 대 406) |
| M3 한 트랜잭션 ≤ 50ms | 3회 통과(모든 작업 8.3~13.0ms). 같은 삭제 코드의 다른 1회에서는 68.5ms였고 원인은 확인하지 않았다(디스크 지연으로 추정) |

**M3**: 계정 삭제 전체 372~412ms, 트랜잭션 62개. 나눠 지우기 전에는 한 트랜잭션 293ms였다.

**WAL**: `PASSIVE`만 돌리던 때는 1.1GB까지 자랐고, 작업자가 되감은 뒤에는 최대 103MB였다.

위 표는 `fsync`를 부르던 빌드의 값이다.

### `fdatasync`

[`.cargo/config.toml`](../.cargo/config.toml)의 `LIBSQLITE3_FLAGS=-DHAVE_FDATASYNC=1`로 번들 SQLite가 `fsync` 대신 `fdatasync`를 부른다. 확정마다 WAL을 디스크에 내리는 것과 파일 크기처럼 읽는 데 필요한 메타데이터를 함께 내리는 것은 같아 내구성은 같다.

개발 PC(2026-12-09, SQLite 켬, release, 두 빌드를 번갈아 5회의 중앙값). 다른 세션의 빌드가 함께 돌아 load average 18~64였다.

| 들어오는 Synced 쓰기 | 빌드 | 받는 쓰기/초 | 의도 p50 ms | 의도 p99 ms | p99 범위 |
|---|---|---|---|---|---|
| 117/초(20초) | `fsync` | 117 | 3.77 | 12.13 | 5.2~14.3 |
| 117/초(20초) | `fdatasync` | 117 | 2.13 | 7.55 | 7.2~11.8 |
| 1,000/초(10초) | `fsync` | 999 | 2.42 | 23.42 | 5.6~115.8 |
| 1,000/초(10초) | `fdatasync` | 999 | 3.89 | 18.99 | 4.5~20.8 |

1,000/초는 회차 사이의 편차가 빌드 사이의 차이보다 커서 우열을 말하지 않는다.

### 서버 PC(M2)

장 마감 뒤 임시 파일로 돌린다. 박동은 늘 함께 돈다.

```sh
target/release/examples/store_measure paced --backends on0 --rates 117,1000 --repeat 3
```

통과선은 중앙값 줄로 본다.

| 들어오는 Synced 쓰기 | 통과선(3회 중앙값) |
|---|---|
| 117/초(주문 50건/초 + 박동 67건/초) | 의도 p50 ≤ 4ms, p99 ≤ 10ms |
| 1,000/초 | 받는 양(`쓰기/초`) ≥ 990/초, 의도 p99 ≤ 50ms |

1,000/초의 p99 통과선은 50ms다. 서버 PC의 SATA SSD에서는 SQLite 없이 `fsync`만 117/초로 돌려도 p50이 2ms에서 14~27ms로 느려지는 구간이 간헐적으로 생겨 10ms 통과선은 맞출 수 없다. `fsync` 빌드 측정에서 1,000/초 p99 중앙값은 약 58ms였다. 1,000/초는 가정한 최대 부하의 약 8.5배다.

## 백업

서버가 도는 동안의 사본은 SQLite 온라인 백업 API로 뜨고 `PRAGMA integrity_check`로 확인한다. 파일 복사는 WAL의 내용을 빠뜨린다. 연속 복제 도구가 읽기 트랜잭션을 쥐고 있으면 쓰기 작업자의 되감기는 50ms 뒤 물러나고 다음 차례에 다시 한다.

## 도구

`cargo build --release -p api`가 `tikk-api`와 함께 `tikk-api-restore`를 `target/release/`에 만든다. 배포할 때 `deploy/multiuser-install`이 서비스 응답을 확인한 뒤 `~/.local/bin`(`TIKK_TOOLS_DIR`)에 설치한다.

| 명령 | 하는 일 |
|---|---|
| `tikk-api-restore check <파일>` | `integrity_check`, `foreign_key_check`, 모든 계정의 감사 사슬을 검사한다. 저장된 자료를 바꾸지 않는다 |
| `tikk-api-restore restore <백업> <새 파일>` | 백업을 검사하고 복구용 파일을 새로 만든다 |

`tikk-api-restore`는 대상 파일이나 그 `-wal`, `-shm`, `-journal`, `.partial`이 이미 있으면 덮어쓰지 않고 끝난다. 검사에 실패하면 대상 파일을 남기지 않는다. 도구가 강제로 죽으면 `.partial`이 남는다. 확인하고 지운 뒤 다시 돌린다.

## 복구

디스크를 잃었거나 파일이 상했을 때 백업으로 되살린다. 백업 파일을 그대로 `TIKK_API_DB_PATH`에 놓지 않는다. 장부와 문서의 순번이 뒤로 가서, 열려 있던 탭과 워커가 서버의 스냅샷을 전부 버린다.

`restore`는 모든 계정의 `order_version`과 문서 순번에 2^32를 더하고 `purged_through_seq`를 그 문서 순번으로 올린다. 화면은 새 장부를 받아들이고 문서를 처음부터 다시 받는다. 세션은 유지한다.

1. `tikk-api`를 멈춘다.
2. 기존 `api.db`, `api.db-wal`, `api.db-shm`을 한 폴더로 함께 옮겨 둔다. 지우지 않는다.
3. 백업 사본을 준비한다(로컬 스냅샷 또는 복제본을 되살린 파일).
4. `tikk-api-restore restore <백업> <운영 경로>/api.db`
5. 시작하고 확인한다: `/internal/v1/health`의 `storage`가 `null`이 아님, 로그인, 문서 읽기, 감사 읽기, 주문 장부 읽기.

복구 뒤 확인 항목:

- **잃은 구간의 열린 주문은 장부에 없다.** 증권사 쪽 확인은 사용자 PC에서 한다.
- 잃은 구간의 로그아웃, 탈퇴, 기기 해제, 가입 설정·AI 한도 변경은 백업 시점으로 돌아온다. 알고 있는 것은 다시 적용한다.
- 복구한 서버가 사용자를 받은 뒤에 또 복구해야 하면, 첫 복구 이후에 뜬 백업을 쓴다. 그 전의 백업은 순번이 이미 본 값보다 낮아질 수 있다.

## 복구 연습

개시 전 한 번, 그 뒤 분기마다 한다.

1. 복제본을 임시 폴더에 파일로 되살린다(암호화한 백업이면 개인키를 꺼내 오는 단계까지 포함한다).
2. `tikk-api-restore check <되살린 파일>`
3. `tikk-api-restore restore <되살린 파일> <임시 폴더>/drill/api.db`
4. 임시 포트로 띄운다. **운영 env 파일을 주지 않는다.** 공용 자료 설정이 있으면 증권사 조회가 임시 사본에서 실제로 나간다. 아래 값만 준다.

```sh
env -i PATH="$PATH" \
  TIKK_API_DB_PATH=<임시 폴더>/drill/api.db \
  TIKK_API_BIND=127.0.0.1:18790 TIKK_API_PUBLIC_ORIGIN=http://127.0.0.1:18790 \
  TIKK_API_TICKET_SEED="$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')" \
  TIKK_API_GOOGLE_CLIENT_ID=drill TIKK_API_GOOGLE_CLIENT_SECRET=drill \
  target/release/tikk-api
```

5. `curl http://127.0.0.1:18790/internal/v1/health`의 `storage`와 `curl -i http://127.0.0.1:18790/v1/auth/google/start`의 302를 확인한다. 위 값은 가짜라 공급자 로그인까지는 가지 않는다.
6. 서버를 끄고 임시 폴더를 지운다. 사본에는 사용자 자료가 있다.
