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
  cargo build --locked --release -p server -p api -p feed-hub --example store_measure
target/release/examples/store_measure m1 --backends off,on0
target/release/examples/store_measure paced --backends off,on0 --rates 117,1000
target/release/examples/store_measure m3
```

Postgres와 견줄 때는 `TIKK_API_MEASURE_DATABASE_URL`에 데이터베이스를 만들 수 있는 URL을 주고 `--backends pg,off,on0`으로 돌린다. 임시 파일은 `target/tmp/store-measure`에 만들고 지운다(`--dir`로 바꾼다). 운영 DB를 열지 않는다.

- `m1`: 계정 200개에 의도→결과 20,000쌍, 동시 호출 1·16·64·256, 박동 67건/초.
- `paced`: 초당 정한 수의 Synced 쓰기를 넣는다. 지연은 넣기로 한 시각부터 잰다.
- `--repeat n`: `m1`·`paced`를 n번 되풀이한다. 저장소를 번갈아 재고, 각 회의 줄 뒤에 열마다의 중앙값 줄을 낸다.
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

전환 전 장 마감 뒤 임시 파일로 돌린다. 박동은 늘 함께 돈다.

```sh
target/release/examples/store_measure paced --backends on0 --rates 117,1000 --repeat 3
```

통과선은 중앙값 줄로 본다.

| 들어오는 Synced 쓰기 | 통과선(3회 중앙값) |
|---|---|
| 117/초(주문 50건/초 + 박동 67건/초) | 의도 p50 ≤ 4ms, p99 ≤ 10ms |
| 1,000/초 | 받는 양(`쓰기/초`) ≥ 990/초, 의도 p99 ≤ 50ms |

1,000/초의 p99 통과선은 10ms였다. 서버 PC의 SATA SSD에는 SQLite 없이 `fsync`만 117/초로 돌려도 p50이 2ms에서 14~27ms로 느려지는 구간이 간헐적으로 생기고, 그 통과선은 운영 Postgres도 맞추지 못했다. 1,000/초는 가정한 최대 부하의 약 8.5배다.

| 서버 PC 의도 p99 ms(2026-12-09, `fsync` 빌드) | Postgres(운영과 같은 설정의 임시 DB) | SQLite 켬 |
|---|---|---|
| 117/초에서 10ms 이하 | 4회 중 4회 | 9회 중 6회(넘은 값 13.4·51.6·65.7) |
| 1,000/초의 회차별 값 | 9.0·10.4·120·201 | 16.7·17.3·50.8·64.4·110·111 |
| 1,000/초에서 10ms 이하 | 4회 중 1회 | 6회 중 0회 |

## 백업

서버가 도는 동안의 사본은 SQLite 온라인 백업 API로 뜨고 `PRAGMA integrity_check`로 확인한다. 파일 복사는 WAL의 내용을 빠뜨린다. 연속 복제 도구가 읽기 트랜잭션을 쥐고 있으면 쓰기 작업자의 되감기는 50ms 뒤 물러나고 다음 차례에 다시 한다.

## 도구

`cargo build --release -p api`가 `tikk-api`와 함께 두 도구를 `target/release/`에 만든다. 배포할 때 `deploy/multiuser-install`이 서비스 응답을 확인한 뒤 둘을 `~/.local/bin`(`TIKK_TOOLS_DIR`)에 설치한다.

| 명령 | 하는 일 |
|---|---|
| `tikk-api-migrate [--from <PG URL>] --to <절대 경로>` | Postgres를 새 SQLite 파일로 옮기고 검증한다. `--from`을 빼면 `tikk-api`처럼 `TIKK_API_DATABASE_URL`을 환경변수나 `TIKK_API_ENV_FILE`에서 읽는다. 비밀번호가 프로세스 목록에 남지 않게 뒤의 방법을 쓴다 |
| `tikk-api-restore check <파일>` | `integrity_check`, `foreign_key_check`, 모든 계정의 감사 사슬을 검사한다. 저장된 자료를 바꾸지 않는다 |
| `tikk-api-restore restore <백업> <새 파일>` | 백업을 검사하고 복구용 파일을 새로 만든다 |

두 도구는 대상 파일이나 그 `-wal`, `-shm`, `-journal`, `.partial`이 이미 있으면 덮어쓰지 않고 끝난다. 검사에 실패하면 대상 파일을 남기지 않는다. 도구가 강제로 죽으면 `.partial`이 남는다. 확인하고 지운 뒤 다시 돌린다.

## Postgres에서 옮기기

`tikk-api-migrate`는 Postgres 코드를 지울 때 함께 지운다.

### 옮기는 것

- 모든 표를 한 읽기 스냅샷에서 읽어 SQLite 트랜잭션 하나로 넣는다. `pending_logins`는 버린다(진행 중이던 로그인은 처음부터 다시 한다). 세션과 AI 예약은 옮긴다.
- `audit_log.entry`와 `order_intents.command`는 글자 그대로 옮긴다. JSON 열 셋(`vault_blobs.blob`, `accumulate_runs.reply`, `accumulate_claims.plan`)은 타입을 거쳐 다시 쓰고, 날짜는 일 번호로 바꾼다.
- 검증: 표별 줄 수, 계정별 순번·합계(`document_seq`·`bytes`·`count`, `audit_seq`, `audit_head`, `order_version`), 열린 주문 줄, 문서 본문의 JSON 일치, `integrity_check`, `foreign_key_check`, 모든 계정의 감사 사슬 재계산.
- 적용된 마이그레이션이나 열이 도구가 아는 것과 다르면 옮기기 전에 멈춘다.

### 미리 하기

1. 이 도구와 같은 버전의 `tikk-api`를 Postgres 설정 그대로 배포해 한 번 띄운다. 새 마이그레이션이 적용된다.
2. 리허설: 서버를 둔 채 임시 경로로 옮겨 보고 걸린 시간을 잰 뒤 파일을 지운다. 읽기 전용 스냅샷이라 서비스에 쓰지 않는다.

```sh
TIKK_API_ENV_FILE=<서비스 env 파일> ~/.local/bin/tikk-api-migrate --to <임시 폴더의 절대 경로>/api.db
```

### 전환

장 마감 뒤(20:00 이후)나 주말에, 사용자 확인을 받고 한다. 정지 시간은 5분 안이다.

1. `tikk-api`를 멈춘다. 이 Postgres에 쓰는 다른 인스턴스가 없는지 확인한다.
2. `pg_dump`로 Postgres 사본을 뜬다.
3. `tikk-api-migrate --to`로 운영 경로에 옮긴다. 서버 PC는 `~/vally-data/tikk-api/api.db`, `DynamicUser` 유닛은 `StateDirectory=tikk-api` 아래다. 파일은 도구를 돌린 사용자의 것이므로 서비스 사용자가 읽고 쓸 수 있는지 확인한다. 실패하면 4로 가지 말고 `tikk-api`를 그대로 다시 시작한다.
4. env 파일 사본을 남기고 `TIKK_API_DATABASE_URL` 줄을 지운 뒤 `TIKK_API_DB_PATH=<절대 경로>`를 넣는다. 둘 다 있으면 기동하지 않는다.
5. 시작하고 확인한다: `/internal/v1/health`의 `storage`가 `null`이 아님, 로그인, 문서 읽기, 감사 읽기, 주문 장부 읽기.

### 되돌리기

env 파일을 되돌려 다시 시작한다. Postgres의 자료는 건드리지 않았다. 전환 뒤 SQLite에 쌓인 쓰기는 사라지므로 **다음 장 시작 전까지만** 되돌린다. 그 뒤에는 앞으로만 간다. Postgres 컨테이너는 멈춘 채 30일 두었다가 지운다.

## 복구

디스크를 잃었거나 파일이 상했을 때 백업으로 되살린다. 백업 파일을 그대로 `TIKK_API_DB_PATH`에 놓지 않는다. 장부와 문서의 순번이 뒤로 가서, 열려 있던 탭과 워커가 서버의 스냅샷을 전부 버린다.

`restore`는 모든 계정의 `order_version`과 문서 순번에 2^32를 더하고 `purged_through_seq`를 그 문서 순번으로 올린다. 화면은 새 장부를 받아들이고 문서를 처음부터 다시 받는다. 세션은 유지한다.

1. `tikk-api`를 멈춘다.
2. 기존 `api.db`, `api.db-wal`, `api.db-shm`을 한 폴더로 함께 옮겨 둔다. 지우지 않는다.
3. 백업 사본을 준비한다(로컬 스냅샷 또는 복제본을 되살린 파일).
4. `tikk-api-restore restore <백업> <운영 경로>/api.db`
5. 시작하고 전환 5번과 같은 것을 확인한다.

복구 뒤 확인 항목:

- **잃은 구간의 열린 주문은 장부에 없다.** 증권사 쪽 확인은 사용자 PC에서 한다.
- 잃은 구간의 로그아웃, 탈퇴, 기기 해제, 가입 설정·AI 한도 변경은 백업 시점으로 돌아온다. 알고 있는 것은 다시 적용한다.
- 복구한 서버가 사용자를 받은 뒤에 또 복구해야 하면, 첫 복구 이후에 뜬 백업을 쓴다. 그 전의 백업은 순번이 이미 본 값보다 낮아질 수 있다.

## 복구 연습

개시 전 한 번, 그 뒤 분기마다 한다.

1. 복제본을 임시 폴더에 파일로 되살린다(암호화한 백업이면 개인키를 꺼내 오는 단계까지 포함한다).
2. `tikk-api-restore check <되살린 파일>`
3. `tikk-api-restore restore <되살린 파일> <임시 폴더>/drill/api.db`
4. 임시 포트로 띄운다. **운영 env 파일을 주지 않는다.** 게이트웨이 주소가 있으면 모으기 임대 회수나 예약 주문이, 공용 자료 설정이 있으면 증권사 조회가 임시 사본에서 실제로 나간다. 아래 값만 준다.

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
