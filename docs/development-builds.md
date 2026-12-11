# 개발 서버 빌드 재사용

로컬 개발에서는 Python 3.11 이상, Rust, `flock`과 C/C++ 컴파일러를 준비하고 저장소 루트에서 실행한다.

```sh
python3 scripts/dev.py build
```

이 명령은 앱 서버 실행 파일만 `target/dev/bin/vally-server`에 준비한다. 서버를 자동으로 실행하거나 키움에 접속하지 않는다. UI만 바뀌었거나 새 worktree의 Rust 빌드 입력이 같으면 실행 파일을 공유 캐시에서 각 worktree의 `target/dev/bin`으로 복원한다. Rust 입력이 바뀌었으면 Cargo를 실행하되 DuckDB는 준비된 라이브러리를 재사용한다. 새 worktree에서 Rust 중간 산출물이 없다면 Rust 의존성은 컴파일해야 한다. 복원 경로를 Cargo 산출물과 분리해 Cargo의 빌드 지문이 가리키는 실행 파일을 덮어쓰지 않는다.

## 자동 시험

로컬 시험은 `unshare` 없이 아래 개발 명령으로 실행한다. `scripts/check.sh`는 로컬 시험에 사용하지 않는다.

E2E는 네이티브 서버 없이 [웹 검사와 E2E 도구](web-checks.md)로 실행한다. 실제 DART를 명시적으로 확인하는 진단만 별도의 재무 서비스 실행 파일을 사용한다.

```sh
python3 scripts/dev.py build --bin dart-smoke
```

SQLite·DuckDB 데이터 파일과 로그는 각 서버 시험의 임시 경로에 둔다. 서비스 시험은 실제 저장소와 애플리케이션에 합성 transport를 주입한다. 시험 책임은 [이동 기록](testing-migration.md)을 따른다.

Rust 검사는 같은 개발용 DuckDB를 사용한다.

```sh
python3 scripts/dev.py cargo clippy -p server --all-targets -- -D warnings
python3 scripts/dev.py cargo test -p server
python3 scripts/test-dev.py
```

도구는 `--locked`와 개발용 기능 선택을 붙인다. 컴파일만 저장소 공통 잠금 안에서 수행하며, 작업 수(`CARGO_BUILD_JOBS`)는 작업자 레인 최대 8, `VALLY_COMPILE_LANE=gate` 병합 검사 레인 최대 12로 잡는다(호스트 CPU 수와 최소 4 사이로 맞춘다). `cargo test`는 `--no-run`으로 먼저 컴파일한 뒤 잠금 밖에서 실행한다. 이 명령에 외부 `flock`을 추가하면 같은 잠금을 이중으로 기다리므로 도구가 잠금을 관리하게 한다. 실행 단계는 환경에 `RUST_TEST_THREADS`가 없으면 8로 돌고, `RUST_TEST_THREADS=N` 또는 `-- --test-threads=N`으로 바꾼다.

일반 작업자 레인(`VALLY_COMPILE_LANE` 비움)에서 `dev.py`의 Cargo 컴파일은 저장소 공통 `.git` 디렉터리의 슬롯 파일(`compile-slot-0.lock`, `compile-slot-1.lock`) 풀을 사용한다. 기본 슬롯 수는 2개이며, 환경변수 `VALLY_COMPILE_SLOTS`에 1 이상의 정수를 지정해 바꿀 수 있다(0, 음수, 공백, 숫자 외 값은 오류다). 슬롯이 2개 이상이면 비차단 `flock`으로 빈 슬롯을 차례로 시도하고 모두 사용 중일 때만 짧게 대기한 뒤 다시 시도한다. 슬롯이 1개(`VALLY_COMPILE_SLOTS=1`)이면 `compile-slot-0.lock`에서 바로 대기한다. `web.py`의 WASM 준비는 일반 레인에서 기존처럼 `compile.lock`을 사용한다.

병합 검사는 작업자 컴파일 뒤에 줄 서지 않도록 환경변수 `VALLY_COMPILE_LANE=gate`로 실행한다. 이 값이면 `dev.py`와 `web.py`의 WASM 준비 모두 `compile-gate.lock`을 잡고 `dev.py`는 작업 수 최대 12로 컴파일한다. `gate` 레인은 `VALLY_COMPILE_SLOTS` 설정과 무관하게 단일 잠금을 사용하며, 병합 검사끼리는 서로 기다리고 작업자 슬롯과는 기다리지 않는다. 비어 있거나 `gate`가 아닌 값은 오류다. 병합 검사 단계 명령 예: `env VALLY_COMPILE_LANE=gate python3 scripts/dev.py cargo test -p server`.

일반 Cargo와 CI·배포 명령은 기존 bundled DuckDB가 기본이다. 사전 빌드를 사용하지 않는 개발 검사는 다음처럼 실행한다. `ccache`가 설치돼 있으면 C/C++ 컴파일에 자동으로 연결한다. `sccache`가 설치돼 있고 `VALLY_SCCACHE=0`이 아니며 `RUSTC_WRAPPER`가 비어 있으면 도구가 `RUSTC_WRAPPER=sccache`, `SCCACHE_DIR=<캐시>/sccache`, `SCCACHE_CACHE_SIZE=20G`를 자동으로 설정해 worktree 사이에서 Rust 컴파일 산출물을 공유한다. 끄려면 `VALLY_SCCACHE=0`을 지정한다. 이미 지정한 `RUSTC_WRAPPER`는 덮어쓰지 않고 `SCCACHE_*`도 설정하지 않으며, `sccache`가 설치돼 있지 않으면 오류 없이 건너뛴다.

```sh
python3 scripts/dev.py --bundled cargo check -p server
```

관리 명령을 우회해 직접 Cargo 시험을 실행한다면 컴파일만 공통 잠금 아래에서 준비하고 같은 옵션으로 잠금 밖에서 실행한다. 이 수동 절차는 `dev.py cargo test`가 자동 처리하는 단계다.

```sh
flock "$(git rev-parse --path-format=absolute --git-common-dir)/compile-slot-0.lock" env CARGO_BUILD_JOBS=8 cargo test --locked -p server --test integration --no-run
cargo test --locked -p server --test integration -- contract
```

시간에 민감한 Rust 서버 시험의 부하·타이밍 재현도 PC 전체에 부하를 걸지 않고 다음 수단으로 한다. 결정적 방법은 합성 transport의 `delay`(`crates/server/tests/support/mod.rs`, 시험에서 `fake.delay`)로 응답을 늦추고, `fake.hold`로 조건에 맞는 요청을 붙잡았다가 시험이 `arrived`를 기다린 뒤 `release`로 풀고, `VALLY_CLOCK_START`와 `clock().jump`로 시계를 옮기는 것이다. 일시정지한 tokio 시간에서 sqlx 같은 실제 입출력을 기다리면 런타임이 쉬는 틈에 시간이 자동으로 앞서가 연결 대기(30초)가 시간 초과되므로, 시계는 `Clock::frozen`으로 고정하고 DB를 읽고 쓰는 요청은 `spawn_blocking` 작업을 쥔 채 기다려 자동 진행을 막는다(`market_overview.rs`의 `ok_from_storage`). 타이머를 기다리는 요청에는 쓰지 않는다. 그 실행에만 거는 제한은 실행만 코어 몇 개에 묶는 것이다. 먼저 제한 없이 한 번 돌려 컴파일해 둔 뒤 다음처럼 돌린다. 필요하면 `RUST_TEST_THREADS`를 함께 정한다. 컴파일까지 묶으면 컴파일만 느려진다.

```sh
taskset -c 0-1 python3 scripts/dev.py cargo test -p server --test <이름>
```

같은 시험 바이너리를 여러 벌 동시에 돌리거나 무한 루프·`stress` 도구를 쓰지 않는다. 이 수단으로 재현하지 못하면 멈추고 무엇을 시도했는지 보고한다.

가짜 transport는 대본에 없는 요청을 받으면 패닉하지 않고 `unscripted`에 기록한 뒤 전송 실패로 답한다. `Server`의 `wait_for_state`·`wait_until`·`connect`·`addr`와 `Hold::arrived`는 그 기록을 보면 바로 그 메시지로 실패하고, `Server::stop`도 기록이 있으면 실패한다. 서버를 띄운 시험마다 실제 시간 300초 상한이 걸린다(`spawn_with`의 `VALLY_TEST_TIME_LIMIT_SECS`로 바꾼다). 넘으면 기다리던 도우미, 보낸 요청, 연결 상태, 서버 로그 끝을 표준 오류에 내고 서버를 멈춰 시험을 실패시킨다. 멈춘 뒤 15초 안에 시험이 끝나지 않으면 프로세스를 끝낸다. 가짜 시계는 이 상한에 영향을 주지 않는다.

## 번들 SQLite 빌드 설정

[`.cargo/config.toml`](../.cargo/config.toml)의 `[env]`가 `LIBSQLITE3_FLAGS=-DHAVE_FDATASYNC=1`을 넣어 개발·시험·배포의 모든 Cargo 빌드에서 번들 SQLite가 `fdatasync`를 부른다([api 저장소](api-store.md)). 저장소 안에서 Cargo를 실행해야 이 설정을 읽는다. 셸에 같은 이름의 환경변수가 있으면 그 값이 이긴다. 값이 바뀌면 Cargo가 `libsqlite3-sys`를 다시 컴파일하고, 개발 실행 파일 캐시 키에도 `.cargo/`와 `LIBSQLITE3_*`가 들어 있어 옛 실행 파일을 복원하지 않는다.

## 시험 feature 통합

`server`를 빌드하는 병합 검사 시험 단계들이 같은 `server` 산출물을 쓰도록, 단계마다 달라지는 feature를 [`crates/test-features`](../crates/test-features/Cargo.toml)에 모으고 해당 크레이트의 `[dev-dependencies]`에만 넣는다. 배포 빌드의 feature 해석에는 들어가지 않는다. 의존성을 바꾼 뒤에는 아래 검사를 돌린다. 컴파일 없이 단계별 해석만 비교하고, 어긋난 패키지와 feature를 알려 준다. 병합 검사는 `clippy` 단계에서 함께 돈다. 같은 검사가 Cargo를 부르는 단계마다 `paths`가 의존하는 저장소 크레이트를 모두 담는지도 확인하고, 빠진 경로를 알려 준다. `include_str!`이나 시험이 읽는 파일처럼 의존 그래프에 없는 입력은 확인하지 않으므로 손으로 적는다.

```sh
python3 -I scripts/check-test-features.py
```

시험 빌드는 합친 feature로 컴파일하므로, 크레이트의 `Cargo.toml`에 빠진 feature 선언은 시험에서 드러나지 않는다. 병합 검사의 `deploy-shape-check` 단계가 dev-dependency 없이 `cargo check --lib --bins`를 돌려 잡는다. 크레이트를 함께 고르면 feature가 합쳐지므로 배포 스크립트(`deploy/server-build`, `deploy/multiuser-build`, `deploy/collector-build`)의 `-p` 묶음마다 따로 돌린다. 배포 묶음을 바꾸면 이 단계도 함께 바꾼다.

## 서빙 프로세스(`tikk-server`) 빌드와 시험

`crates/tikk-server`는 계정·읽기(`api::serve::run`)와 시세 노드(`feed_hub::node::run`)를 한 프로세스에 조립하는 실행 파일이다. 설계는 `handoffs/serving-consolidation/design.md` 1.2~1.3이다.

```sh
python3 scripts/dev.py cargo clippy -p tikk-server --all-targets -- -D warnings
python3 scripts/dev.py cargo test -p tikk-server --no-fail-fast
```

- 시험은 합성 설정과 임시 폴더만 쓴다. 키움·서버 PC·운영 서비스는 부르지 않는다. 프로세스 시험은 `CARGO_BIN_EXE_tikk-server`를 빈 포트로 띄우므로 개발용 동적 DuckDB 경로(`dev.py`가 정한 환경)가 필요하다. `cargo test`를 직접 돌리지 말고 위 명령을 쓴다.
- 설정은 env 파일 하나(`TIKK_SERVER_ENV_FILE`)나 프로세스 env에서 읽는다. 접두사는 모듈마다 그대로다: `TIKK_API_*`는 account, `TIKK_FEED_*`는 feed, `TIKK_SERVER_*`는 조립용이다. 모르는 `TIKK_SERVER_*` 이름은 거절한다.

| 조립용 설정 | 기본 | 뜻 |
|---|---|---|
| `TIKK_SERVER_FEED` | `on` | `off`면 시세 모듈을 띄우지 않는다(따로 뜬 `feed-hub`를 쓸 때) |
| `TIKK_SERVER_EDGE` | `off` | `on`이면 edge 모듈을 띄운다 |
| `TIKK_SERVER_EDGE_BIND` | `127.0.0.1:8780` | edge 공개 리스너 |
| `TIKK_SERVER_EDGE_*` | | 나머지는 edge 모듈이 읽는다 |
| `TIKK_SERVER_FEED_THREADS` | `2` | 시세 전용 런타임 작업 스레드 수 |
| `TIKK_SERVER_BLOCKING_THREADS` | `64` | 서빙 런타임의 블로킹 스레드 상한 |
| `TIKK_SERVER_STOP_GRACE_SECS` | `10` | 모듈 하나가 멈추라는 요청 뒤 끝나기를 기다리는 시간 |
| `TIKK_SERVER_STATUS_INTERVAL_SECS` | `10` | 상태 지표를 로그와 systemd `STATUS=`로 내는 간격. 0이면 끈다 |
| `TIKK_SERVER_READY_TIMEOUT_SECS` | `60` | 모든 모듈이 HTTP 응답을 줄 때까지 기다리는 시간. 넘으면 시작 실패 |
| `TIKK_SERVER_LOG` | `info` | 로그 필터 |

`tikk-server check-config`는 env를 읽어 모든 모듈 설정과 리스너 주소 겹침만 검증하고 끝난다(종료 코드 0이나 1). 모듈 설정 오류는 비밀값 없이 이름만 말한다.

### 소켓 인계와 준비 알림

- 프로세스는 시작하자마자(스레드를 만들기 전) `LISTEN_PID`·`LISTEN_FDS`·`LISTEN_FDNAMES`를 읽는다. 소켓 유닛마다 `FileDescriptorName=`을 `account`, `feed`, `edge` 가운데 하나로 줘야 한다. 이름이 없거나 모르는 이름이거나 설정한 주소와 다르거나 꺼진 모듈의 소켓이면 시작을 거절한다. `LISTEN_FDS`가 없으면 설정한 주소에 직접 묶는다.
- 지금 인계를 받는 모듈은 `edge`뿐이다. `api::serve::run`과 `feed_hub::node::run`은 리스너를 안에서 묶어서, `account`·`feed` 소켓이 오면 이유를 적고 시작을 거절한다. 두 모듈에 리스너를 받는 진입점이 생기면 `assemble`의 `refuse_unreceivable` 한 곳을 바꾼다.
- `NOTIFY_SOCKET`이 있으면 모든 모듈이 HTTP 응답을 준 뒤 `READY=1`, 종료 신호를 받으면 `STOPPING=1`, 주기마다 `STATUS=`를 보낸다(경로·추상 소켓 모두). 없으면 건너뛴다.
- 상태 지표(M7): 런타임별 바쁜 비율, 100ms 타이머의 밀림(p50·p99·최대), RSS와 최고 RSS, 시세 연결 수·버린 프레임·시세 모듈 재기동 수. `StatusSampler`가 만들고 `spawn_status`가 `watch` 채널과 로그로 내보낸다. 서빙 런타임의 블로킹 스레드는 `TIKK_SERVER_BLOCKING_THREADS`로 막는다.
- 시험에는 `systemd-socket-activate`를 쓴다(없으면 그 시험은 건너뛴다).

## 스크리너 성능 시험

`screener_run`의 전 종목 규모(4,000종목) 시간 예산 시험은 `#[ignore]`라서 `cargo test -p server`에 들지 않는다. 같은 판정 흐름의 결과 확인은 요약 쪽 크기(100종목)의 3.5배인 350종목으로 기본 실행에서 돈다. 부하가 없는 기계에서 사람이 직접 돌린다.

```sh
python3 scripts/dev.py cargo test -p server --test integration -- --ignored a_screen_over_4000_stocks_finishes_within_the_time_budget --nocapture
```

## 개발 프로필 디버그 정보

개발·시험 빌드는 워크스페이스 크레이트에 줄 번호 정보만 남기고(`[profile.dev]`의 `debug = "line-tables-only"`), 외부 의존성에는 디버그 정보를 넣지 않는다(`[profile.dev.package."*"]`의 `debug = false`). worktree마다 쌓이는 `target`의 크기와 시험 실행 파일 링크 시간을 줄이려는 설정이다. 패닉 메시지와 backtrace는 워크스페이스 코드의 파일·줄 번호를 그대로 보여 준다. 디버거로 지역 변수를 볼 수 없고, 의존성 크레이트에서 컴파일된 코드에는 줄 정보가 없다. 배포용 release 프로필에는 적용되지 않는다.

## 수집 작업 회귀 시험

수집 작업의 실패 처리는 처음부터 실패하는 경우와 진행 도중 실패하는 경우를 모두 확인한다(#118). 키움 종목 목록에 있어도 일봉을 주지 않는 종목이 있다(예: 002785 진흥기업우B). 개별 종목의 일봉 미제공은 해당 종목을 건너뛰고 기록하며 다른 종목의 처리는 계속하는지 확인한다(#116).

## 배포용 빌드

배포용 서버는 일반 Cargo의 기본 `bundled-duckdb` 기능으로 빌드한 `target/release/vally-server`를 사용한다. 개발 명령의 `target/dev/bin`과 공유 캐시는 개발·시험용이다. release 컴파일도 저장소 공통 잠금과 작업 수 4를 따른다.

```sh
flock "$(git rev-parse --path-format=absolute --git-common-dir)/compile.lock" env CARGO_BUILD_JOBS=4 cargo build --locked --release -p server
```

DuckDB는 release 바이너리에 포함되므로 개발 캐시나 별도 `libduckdb.so`를 배포할 필요가 없다. 실제 배포 직전에 release 빌드를 검증한다. 키움 프로토콜·서비스 동작은 합성 transport와 loopback 어댑터 시험으로 확인하며 실제 키움 인증을 배포 시험에 사용하지 않는다.

### 상시 운영

실계좌 앱 서버는 systemd 사용자 서비스 [`vally-server.service`](../deploy/systemd/vally-server.service)로 돈다. 개발 폴더가 아니라 배포 전용 clone `~/apps/vallythevally`의 release 빌드와 `web/dist`를 쓴다. 배포 전용 clone은 배포만 바꾼다.

| 자리 | 경로 |
|---|---|
| 설정과 비밀값 | `~/.config/vally/server.env`(권한 600). 유닛의 `VALLY_ENV_FILE`이 가리킨다 |
| 사용자 DB, 스크리너 저장소, 재무 DB | `~/vally-data/server/`. 유닛의 `Environment=`가 절대 경로로 정한다 |
| 백업 | `~/vally-data/backups/`. 배포마다 `vally.db`를 SQLite backup API로 떠서 최근 30개를 남긴다. 재무 DB와 스크리너 저장소는 다시 만들 수 있어 백업하지 않는다 |

설치는 유닛을 `~/.config/systemd/user/`에 복사하고 `systemctl --user daemon-reload` 뒤 `systemctl --user enable --now vally-server.service`다. 로그는 `journalctl --user -u vally-server.service`로 본다.

새 버전은 orch의 `deploy run --repo vallythevally`로 올린다. chute가 머지한 커밋을 받아 release 빌드, 화면 빌드, 백업, 재시작, `http://127.0.0.1:8080/api/system/market-source` 확인을 차례로 한다. 단계 스크립트는 저장소의 `deploy/`(`server-build`, `web-build`, `backup`, `restart`, 수집기용 `collector-build`·`collector-install`·`collector-restart`)에 있고, 어느 단계를 어떤 명령으로 부를지는 orch PC의 `~/.claude/orch/deploy.json`이 정한다. `deploy/collector-install`은 전제 조건이 없는 수집기 사용자 유닛(`vally-collector.service`, `vally-collector-alert.service`, `vally-history.service`)을 아직 설치되지 않았어도 배포로 첫 설치하고(`systemctl --user mask`로 `/dev/null`을 가리키는 유닛은 건너뛰며, `vally-financials.service`·`vally-screener.service`는 이미 설치된 경우만 갱신하고, `vally-server.service`는 `deploy/server-install`이 맡아 건드리지 않는다), 승격 시 `systemctl --user daemon-reload` 뒤 `[Install]` 절이 있는 새 유닛을 `systemctl --user enable`한다(수집 시간 안에는 `.next`에 두었다가 마감 뒤 `collector-restart`가 승격·활성화한다). 새로 활성화된 보조 유닛(`vally-history.service` 등)은 `collector-restart`가 `vally-collector.service` 재시작 확인 직후 `systemctl --user start`로 함께 기동한다. 환경 변수와 설정 예는 [서버 PC 실서버 운영](server-operations.md)의 "배포(orch deploy)"에 있다. 이 PC에서는 전환 전까지 `~/.local/bin/vally-deploy-*` 래퍼가 쓰인다. 개발 폴더에서 실계좌 `.env`로 서버를 따로 띄우거나 `vally-server` 프로세스를 이름으로 끄지 않는다. 상대 경로 기본값 때문에 개발 폴더의 `data/`에 빈 DB가 생기고, 서비스의 서버도 함께 꺼진다. 개발 중 확인은 목업 서버(`127.0.0.1:8081`, `data/mock`)로 한다.

실서버를 Tailscale 망의 서버 PC에서 돌리는 구성의 준비·이전·배포·되돌리기는 [서버 PC 실서버 운영](server-operations.md)에 있다.

## 공유 범위와 무효화

캐시는 `git worktree list`의 첫 번째 주 worktree 안에 있는 `target/dev-cache`를 사용한다. 같은 Git 저장소의 worktree들은 이 위치를 찾는다. 주 worktree를 지울 때 캐시도 지워질 수 있으므로 독립된 작업 폴더의 절대 경로를 `VALLY_DEV_CACHE_DIR`로 지정할 수 있다. worktree별 Cargo `target`은 계속 분리한다.

```sh
python3 scripts/dev.py status
python3 scripts/dev.py status --bin dart-smoke
```

실행 파일 캐시 키는 workspace의 `crates/` 소스·시험 자료, `Cargo.toml`, `Cargo.lock`, `.cargo/` 및 상위·사용자 Cargo 설정, 개발 도구·DuckDB 고정값, Rust·Cargo·C/C++ 도구 체인과 빌드 환경을 포함한다. 각 크레이트의 `target` 안에 생긴 SQLx 시험 DB 등 빌드 출력, UI 파일과 Git 커밋 ID는 포함하지 않는다. 같은 소스가 다른 커밋·worktree에 있어도 재사용한다. 요청한 실행 파일(`vally-server` 또는 `dart-smoke`)마다 키를 구분한다. 테스트 실행 파일은 worktree 사이에서 공유하지 않는다.

도구가 정하는 `CARGO_TARGET_DIR`, 작업 수와 C/C++ 캐시 경로는 키에서 제외한다. 개발 명령은 각 worktree의 `target`과 작업 수 최대 8(병합 검사 레인 최대 12)을 사용한다. `CARGO_BUILD_TARGET`, Cargo 설정의 `build.target` 등 출력 경로를 바꾸는 사용자 target 설정은 실행 파일을 복원하기 전에 거절한다. 사용자 target 빌드는 일반 Cargo 명령을 사용한다.

각 캐시 항목은 잠금 아래에서 임시 디렉터리에 준비한 뒤 완성된 상태로 게시한다. 내려받기·컴파일·복사 실패나 빌드 도중 입력 변경은 새 실행 파일 캐시를 게시하지 않는다. 기존 항목이 손상되면 체크섬을 확인해 다시 준비한다. 빌드가 실패하면 명령은 실패로 끝나며 다른 버전의 서버를 대신 실행하지 않는다.

## DuckDB 버전 갱신

현재 사전 빌드는 Linux x86_64 호스트를 지원한다. 공식 아카이브와 라이브러리의 SHA-256, 엔진 버전과 원본 커밋은 `scripts/duckdb-prebuilt.json`에 고정한다. 실행 전에 체크섬과 라이브러리의 엔진 버전을 확인한다. 한 번 받은 뒤에는 네트워크 연결 없이 재사용할 수 있다.

DuckDB를 올릴 때는 `Cargo.lock`의 `duckdb`·`libduckdb-sys` 버전과 고정 파일을 함께 갱신한다. 해당 버전의 `libduckdb-sys/.duckdb-release`가 가리키는 공식 라이브러리를 받아 원본 커밋·엔진 버전을 맞추고 체크섬을 기록한다. 다른 호스트 지원도 확인한 공식 아카이브를 고정 파일에 추가한 뒤 시험한다. 등록되지 않은 호스트는 `--bundled`로 소스 빌드를 사용한다.

공식 동작: [duckdb-rs 빌드 방식](https://github.com/duckdb/duckdb-rs#notes-on-building-duckdb-and-libduckdb-sys), [ccache의 디렉터리 간 재사용](https://ccache.dev/manual/latest.html#_compiling_in_different_directories).

## OpenDART TLS 의존성

OpenDART는 TLS 1.2의 RSA 키 교환 암호군만 수락하는 서버와도 연결해야 하므로 전용 reqwest 클라이언트에 `native-tls`를 명시한다(#198). DART 요청은 앱 이름과 패키지 버전의 User-Agent(`vallythevally/<version>`)를 보낸다. TLS 연결 뒤에도 User-Agent가 없으면 공식 서버가 오류 페이지로 302 응답하므로 필요한 원천 호환 조건이다. 오류 페이지 redirect는 추적하지 않는다. 인증서와 호스트명은 시스템 신뢰 저장소로 검증하며, TLS 버전을 전역 제한하지 않는다. KIND와 키움 REST는 `rustls`를 명시하고, 키움 WebSocket은 기존 `rustls-tls-webpki-roots` 기능을 유지한다. reqwest 0.13.5는 `native-tls` 기능을 추가하면 기본 backend도 native로 바뀌므로 새 클라이언트를 추가할 때도 원천별 선택을 명시한다.

Linux 빌드에는 OpenSSL 개발 파일과 `pkg-config`가 필요하다(Debian/Ubuntu: `libssl-dev`, `pkg-config`). 실행 환경에도 빌드 시 연결한 OpenSSL 공유 라이브러리가 필요하다. 개발용 동적 DuckDB와 별개의 의존성이며, bundled DuckDB 배포 빌드에서도 OpenSSL 의존성은 남는다. 다른 플랫폼의 native TLS는 해당 플랫폼 구현을 사용한다. TLS 회귀 시험은 `openssl` 개발 의존성으로 로컬 CA·서버 인증서를 메모리에서 생성하고 TLS 1.2 RSA 전용 loopback 서버를 띄운다. 시험 CA는 해당 시험 클라이언트에만 추가하며 시스템 인증서나 사용자 설정은 바꾸지 않는다.

```sh
python3 scripts/dev.py cargo test -p server financials::client::tls_tests
```

## 실행별 근거

`build`와 `cargo`는 `target/dev-runs/<종류>-<고유값>/manifest.json`에 HEAD·dirty source 지문, 명령·종료 코드·시간·정제된 로그와 실제 실행 파일의 SHA-256을 기록한다. 빌드는 `direct`, 체크섬과 기존 키를 검증한 캐시 복원은 `reused`다. 준비 실패도 manifest를 남기며 이전 실행 파일을 이번 실행의 성공 산출물로 기록하지 않는다. `status`는 읽기 전용 조회다. 웹 도구가 서버를 준비하면 해당 웹 실행의 `server-build/manifest.json`으로 연결한다. 환경 전체와 키·인증 URL은 수집하지 않는다. [Chromium 진단·실원천 smoke·실행 근거](web-checks.md)를 함께 확인한다.

실행 시작과 종료의 source나 기록한 산출물 실물이 다르면 실패로 기록한다. SIGTERM·SIGINT 처리 범위와 명령별 자식 종료 코드 구분은 [실행 근거 확인](web-checks.md#실행-근거-확인)을 따른다. 실제 DART smoke는 공유 `target/dev/bin`을 직접 실행하지 않고 검증한 실행별 사본을 사용한다. E2E에는 네이티브 실행 파일이 없다.

서버 artifact의 `files`는 요청한 실행 파일만 기록한다. 기본값은 `vally-server`, `--bin dart-smoke`는 `dart-smoke`다. 동적 `libduckdb.so`는 별도 DuckDB artifact다. 이후 정상적인 라이브러리 설치를 서버 파일 변경으로 세지 않으며, 기록한 실행 파일과 라이브러리의 바이트 변경은 계속 거절한다. 웹 실행별 사본도 이 파일 목록을 유지한다.
