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

## 상태 확인

`GET /internal/v1/health`의 `storage`는 SQLite 통계(쓰기 점유율, 쓰기 대기, 묶음 수)를 담는다. 모든 값은 프로세스가 뜬 뒤의 누적이고 필드는 `crates/api`에 있다. `occupancyLastMinute`(최근 1분 점유율, 0~1)가 50%를 5분 넘게 유지하면 알린다. 번들 SQLite가 `fdatasync`를 부르는 설정은 [`.cargo/config.toml`](../.cargo/config.toml)의 `LIBSQLITE3_FLAGS`다.

## 계정 삭제

`account_closures`에 줄이 오래 남아 있으면(나눠 지우다 끊긴 삭제는 다음 기동과 만료 청소가 이어서 끝낸다) 저장소 오류 로그를 확인한다.

## 측정

`crates/api/examples/store_measure.rs`가 잰다. 부하는 프로세스 하나와 정해진 건수로만 건다. 임시 파일은 `target/tmp/store-measure`에 만들고 지운다(`--dir`로 바꾼다). 운영 DB를 열지 않는다.

### 서버 PC(M2)

장 마감 뒤 임시 파일로 돌린다. 박동은 늘 함께 돈다.

```sh
target/release/examples/store_measure paced --backends on0 --rates 117,1000 --repeat 3
```

통과선은 3회 중앙값 줄로 본다. 117/초(주문 50건/초 + 박동 67건/초)는 의도 p50 ≤ 4ms, p99 ≤ 10ms, 1,000/초는 받는 양 ≥ 990/초, 의도 p99 ≤ 50ms다. 서버 PC의 SATA SSD에서는 `fsync` 지연이 간헐적으로 늘어 1,000/초의 p99 통과선을 50ms로 둔다.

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
