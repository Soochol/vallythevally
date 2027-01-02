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

SQLite·DuckDB 데이터 파일과 로그는 각 서버 시험의 임시 경로에 둔다. 서비스 시험은 실제 저장소와 애플리케이션에 합성 transport를 주입한다.
Rust 검사는 같은 개발용 DuckDB를 사용한다.

```sh
python3 scripts/dev.py cargo clippy -p server --all-targets -- -D warnings
python3 scripts/dev.py cargo test -p server
python3 scripts/test-dev.py
```

### 계약 타입 TypeScript 생성

`web/src/api/generated/`의 `.ts` 파일은 `#[ts(export)]`가 붙은 타입을 가진 크레이트의 단위 시험이 만든다. 브라우저 계약 DTO(`crates/browser-contract/src/`)를 바꿨을 때는 `browser-contract` 시험을 돌려야 하며, `cargo test -p server`만 돌려서는 `browser-contract` 타입이 갱신되지 않는다. `contract/` 아래 타입은 `contract` 시험이, `server` 내부 모듈(조건검색·재무 등)에 남은 타입은 `server` 시험이 만든다. 커밋된 `web/src/api/generated/`와 일치 여부는 `crates/server/tests/integration/contract.rs`가 `HEAD` 기준으로 검사한다.

```sh
python3 scripts/dev.py cargo test -p browser-contract
python3 scripts/dev.py cargo test -p contract
python3 scripts/dev.py cargo test -p server --test integration -- contract
```

도구는 `--locked`와 개발용 기능 선택을 붙인다. 컴파일만 저장소 공통 잠금 안에서 수행하며, 작업 수(`CARGO_BUILD_JOBS`)는 기본으로 최대 8을 잡는다(호스트 CPU 수와 최소 4 사이로 맞춘다). 작업 수는 1 이상의 정수 환경변수 `VALLY_CARGO_BUILD_JOBS`로 바꿀 수 있다. `cargo test`는 `--no-run`으로 먼저 컴파일한 뒤 잠금 밖에서 실행한다. 이 명령에 외부 `flock`을 추가하면 같은 잠금을 이중으로 기다리므로 도구가 잠금을 관리하게 한다. 실행 단계는 환경에 `RUST_TEST_THREADS`가 없으면 8로 돌고, `RUST_TEST_THREADS=N` 또는 `-- --test-threads=N`으로 바꾼다.

`dev.py`의 Cargo 컴파일은 저장소 공통 `.git` 디렉터리의 슬롯 파일(`compile-slot-0.lock`, `compile-slot-1.lock`) 풀을 사용한다. 기본 슬롯 수는 2개이며, 환경변수 `VALLY_COMPILE_SLOTS`에 1 이상의 정수를 지정해 바꿀 수 있다(0, 음수, 공백, 숫자 외 값은 오류다). 슬롯이 2개 이상이면 비차단 `flock`으로 빈 슬롯을 차례로 시도하고 모두 사용 중일 때만 짧게 대기한 뒤 다시 시도한다. 슬롯이 1개(`VALLY_COMPILE_SLOTS=1`)이면 `compile-slot-0.lock`에서 바로 대기한다. `web.py`의 WASM 준비는 `compile.lock`을 사용한다.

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

`server`를 빌드하는 시험 단계들이 같은 `server` 산출물을 쓰도록, 단계마다 달라지는 feature를 [`crates/test-features`](../crates/test-features/Cargo.toml)에 모으고 해당 크레이트의 `[dev-dependencies]`에만 넣는다. 배포 빌드의 feature 해석에는 들어가지 않는다. 의존성을 바꾼 뒤에는 아래 검사를 돌린다. 컴파일 없이 단계별 해석만 비교하고, 어긋난 패키지와 feature를 알려 준다. `include_str!`이나 시험이 읽는 파일처럼 의존 그래프에 없는 입력은 확인하지 않으므로 손으로 적는다.

```sh
python3 -I scripts/check-test-features.py
```

시험 빌드는 합친 feature로 컴파일하므로, 크레이트의 `Cargo.toml`에 빠진 feature 선언은 시험에서 드러나지 않는다. PR CI `rust-checks` 작업의 배포 묶음별 `cargo check --lib --bins` 단계가 dev-dependency 없이 `cargo check --lib --bins`를 돌려 잡는다. 크레이트를 함께 고르면 feature가 합쳐지므로 배포 스크립트(`deploy/server-build`, `deploy/multiuser-build`, `deploy/collector-build`)의 `-p` 묶음마다 따로 돌린다. 배포 묶음을 바꾸면 `scripts/ci_rust_checks.py`(`.github/workflows/ci.yml`의 `rust-checks` 작업에서 실행)의 해당 목록도 함께 바꾼다.

## CI가 Rust 시험을 건너뛰는 때

PR과 머지 큐의 CI는 웹과 문서만 바뀌었으면 Rust 시험, clippy, 배포 묶음 검사를 건너뛴다. 모르는 경로가 하나라도 있으면 전부 돌린다. 머지 뒤 `main`의 CI는 언제나 전부 돌리고, 배포는 그 CI가 통과한 커밋만 한다. 판단은 [`scripts/ci_scope.py`](../scripts/ci_scope.py)가 한다.

Rust 코드나 시험이 `web/`이나 `docs/`의 파일을 새로 읽으면 같은 파일의 `WEB_INPUTS_OF_RUST`에 더한다. 빠뜨리면 아래 검사가 실패한다. 경로를 문자열 하나로 적은 것만 찾으므로, 조각을 이어 만들지 않는다.

```sh
python3 -I scripts/test-ci-scope.py
```

## 크레이트 층 검사

실행 파일을 가진 워크스페이스 크레이트는 다른 워크스페이스 크레이트의 normal 의존 대상이 되지 않는다. dev·build 의존은 괜찮다. 실행 파일 크레이트를 라이브러리처럼 쓰면 그 크레이트를 쓰는 모든 실행 파일이 전체를 링크하고 빌드 범위가 커지기 때문이다.

```sh
python3 -I scripts/check-crate-layers.py
```

`cargo metadata --no-deps`만 읽으므로 컴파일하지 않는다. PR CI의 `rust-checks` 작업에서 돈다. 지금 있는 위반은 [`scripts/crate-layer-allowlist.txt`](../scripts/crate-layer-allowlist.txt)에 `<쓰는 크레이트> -> <실행 파일 크레이트>` 한 줄씩, 중복 없이 정렬해 둔다. 목록은 줄어들기만 한다. 새 위반이 생기거나, 위반을 없앴는데 줄이 남아 있으면 실패하고 어느 줄을 고칠지 알려 준다. 의존을 끊은 PR은 그 줄을 같은 PR에서 지운다.

## 횟수나 정해진 시간으로 기다리는 시험 검사

시험은 백그라운드 일이 끝나기를 `for _ in 0..N` 안의 `sleep`이나 `sleep(50ms)`처럼 정해진 시간으로 기다리지 않는다. 일이 그보다 늦으면 끝나야 하는 일의 시험은 깨지고, 일어나지 않아야 하는 일의 시험은 아무것도 확인하지 못한 채 통과한다. 대신 다음을 쓴다.

- 끝나야 하는 일은 끝났다는 신호(`watch` 카운터, 채널, 세마포어, 상태)를 기다린다. `timeout`은 멈춘 것을 알리는 데만 쓴다.
- 일어나지 않아야 하는 일은 할 일이 남지 않을 때까지 기다린 뒤 확인한다. Rust는 `test_features::idle`, 서버 시험은 `Server::settled`, 웹은 `web/src/test/untilIdle.ts`를 쓴다. 런타임이나 이벤트 루프 밖에서 도는 일(SQLite 스레드, WebCrypto)은 쉬는 것으로 보이므로 `until_idle_while`이나 `untilIdle`의 인수로 이름을 댄다.
- 다음 시각까지 자는 일은 `Clock::until_someone_sleeps_until`로 그 시각까지 잠든 것을 기다린다.

```sh
python3 -I scripts/check-counted-waits.py
```

`crates/`와 `desktop/src-tauri/src`의 Rust 파일, `web/src`의 시험 파일을 읽기만 하므로 컴파일하지 않는다. PR CI의 `rust-checks` 작업에서 돈다. 멈춘 시간에서 도는 것이 보이는 시험(`start_paused`, 같은 함수의 `time::pause()`)은 세지 않는다. `std::thread::sleep`은 멈춘 시간에서도 실제로 기다리므로 센다. 끝났는지 보며 도는 `while`·`loop` 안의 대기도 세지 않는다. 기다림이 아닌 반복(가상 시간을 한 걸음씩 넘기기, 같은 자극 되풀이)은 [`scripts/counted-wait-allowlist.txt`](../scripts/counted-wait-allowlist.txt)에, 정해진 시간이 맞는 곳(하네스가 멈춘 시간, 가짜 서버의 지연, 적어도 그만큼 지나야 하는 시간)은 [`scripts/fixed-wait-allowlist.txt`](../scripts/fixed-wait-allowlist.txt)에 `<파일> <함수> <개수>`(웹은 `<파일> <개수>`) 한 줄씩, 중복 없이 정렬해 둔다. 목록은 줄어들기만 한다. 새로 생기거나, 없앴는데 줄이 남아 있으면 실패하고 어느 줄을 고칠지 알려 준다. 없앤 PR은 그 줄을 같은 PR에서 고친다.

## 성능 시험

시간 예산을 재는 시험은 기계 성능과 동시에 도는 시험에 따라 결과가 달라지므로 `#[ignore]`로 두어 `cargo test -p server`와 PR CI에 넣지 않는다. 같은 흐름의 결과 확인은 기본 실행에서 돈다. 부하가 없는 기계에서 사람이 직접 돌린다.

- `screener_run`의 전 종목 규모(4,000종목) 시간 예산. 결과 확인은 요약 쪽 크기(100종목)의 3.5배인 350종목으로 기본 실행에서 돈다.
- 업종 RRG 44계열 계산 1ms 예산. 44계열·5점 결과 확인은 기본 실행에서 돈다.

```sh
python3 scripts/dev.py cargo test -p server --test integration -- --ignored a_screen_over_4000_stocks_finishes_within_the_time_budget --nocapture
python3 scripts/dev.py cargo test -p server --test integration -- --ignored sector_rrg_44_series_computes_under_one_millisecond --nocapture
```

### 재고 비교하기

[`scripts/perf.py`](../scripts/perf.py)가 화면과 서버의 성능을 재고 기록한다. 항목과 목표는 같은 파일의 `PROBES`에 있다.

```sh
python3 scripts/perf.py run
python3 scripts/perf.py run chart-zoom journal
python3 scripts/perf.py run sweep-screen-
python3 scripts/perf.py run sweep-read-
python3 scripts/perf.py report
python3 scripts/perf.py compare origin/main HEAD chart-zoom
python3 scripts/perf.py profile chart-zoom-bars5000
```

- 항목은 이름이나 앞부분으로 고른다. 비우면 전부 잰다.
- 1분 부하가 코어 수의 4분의 1을 넘으면 재지 않고 종료 코드 75로 끝난다. `--ignore-load`를 주면 잰다. 측정은 한 번에 하나만 돌고, 다른 측정이 돌고 있을 때도 75로 끝난다.
- `run`의 기록은 `~/.local/state/vallythevally/perf/history.jsonl`(`VALLY_PERF_STATE_DIR`로 바꾼다)에 쌓인다. 서로 다른 때에 잰 값은 PC 상태에 따라 달라지므로 `report`의 "느려짐 의심"은 `compare`로 확인한다.
- 짧은 Rust 항목은 다섯 번, 화면 항목은 한 번의 실행 안에서 여러 번 재고 가운데 값을 쓴다.
- `compare`는 두 커밋을 `target/perf/`에 꺼내 A-B-B-A 순서로 번갈아 잰다. 10% 이상 달라지고, 같은 커밋끼리의 차이보다 크고, 80% 이상이 같은 방향일 때만 "빨라짐"이나 "느려짐"으로 판정한다. 항목이 많은 `sweep-read-`는 그렇게 나온 항목만 한 번 더 비교해 두 번 모두 같을 때만 판정한다. 커밋하지 않은 변경은 들어가지 않는다. 도중에 값을 받지 못한 조회는 판정에서 빼고, 나머지 판정을 보인 뒤 이름을 알리며 실패한다.
- `profile`은 화면 항목의 동작 한 번에 드는 메인 스레드 시간을 스크립트·스타일·배치·그 밖(그리기 포함)으로 나누고, 느린 함수를 함께 보인다. 나눈 시간은 함수별 측정을 켜기 전에 잰다.
- `sweep-screen-` 항목은 모든 창·페이지·휴대폰 화면을 하나씩 열어 자료가 그려질 때까지의 시간과 스크롤 한 번의 메인 스레드 시간(목표 8ms)을 잰다. 화면을 더하면 [`web/e2e/perf-screens.json`](../web/e2e/perf-screens.json)에 여는 시간 목표(`openTarget`, 처음 잰 값의 70%)와 함께 넣고 여는 방법을 `web/e2e/perf-sweep-scenes.ts`에 적는다. 재지 않을 화면은 `excluded`에, 스크롤을 재지 않을 화면은 `noScroll`에 이유를 적는다. 빠뜨리면 `web/src/test/perfScreens.test.ts`가 실패한다. `ready`에는 자료가 있어야만 나타나는 요소를 적는다. 화면 하나가 열리지 않으면 그 항목만 값 없이 실패로 알린다.
- `sweep-read-` 항목은 화면이 부르는 서버 조회를 합성 자료로 잰다. 조회마다 서버를 새로 띄워 처음 부른 시간(`-first`)과 이어서 되풀이해 부른 시간의 가운데 값(`-again`)을 재며, 목표는 200ms이고 전 종목을 요청 때 계산하는 조회(`scansMarket`)는 1,000ms다. 조회를 더하면 [`reads.json`](../crates/server/tests/perf_reads/reads.json)의 `reads`에 경로·이름·요청과 자료가 있어야 하는 자리(`data`)를 적고, 자료는 [`crates/server/tests/perf_reads`](../crates/server/tests/perf_reads/scene.rs)의 장면에서 만든다. 먼저 불러 자료가 준비되기를 기다릴 조회는 `after`에, 저장 자료가 아니라 키움에 물어야 하는 조회는 그 요청 이름을 `asksBroker`에 적는다. 재지 않을 경로는 `excluded`에 이유를 적는다. 빠뜨리면 `scripts/test-perf.py`가 실패한다. 응답이 200이 아니거나 `data` 자리가 없거나 비었거나 거짓이면 그 조회만 값 없이 실패로 알린다.
- `nightly`는 훑기 항목(`sweep-screen-`, `sweep-read-`)을 요일별로 나눠 일주일에 한 번씩, 나머지 항목은 매일 재고, 살필 것이 있을 때만 표준 출력에 쓴다. 처음 3일은 재기만 한다. 그 뒤에는 느려짐이 의심되는 항목을 `compare`로 다시 재서 확인된 것만 쓰고, 화요일과 금요일에는 목표에 못 미친 항목과 느린 함수를 쓴다. 재지 못한 항목은 언제나 쓴다.
- Rust 항목은 `scripts/perf.py`의 `RELEASE_SETTINGS`로 release 프로필과 같은 최적화를 주고, 개발 빌드와 섞이지 않게 `target/perf-optimized`에 빌드해 잰다. `compare`는 A-B-B-A를 12번 되풀이한다. 허브 항목은 스트림마다 보관하는 프레임이 가득 찬 상태에서 잰다.

## 개발 프로필 디버그 정보

개발·시험 빌드는 워크스페이스 크레이트에 줄 번호 정보만 남기고(`[profile.dev]`의 `debug = "line-tables-only"`), 외부 의존성에는 디버그 정보를 넣지 않는다(`[profile.dev.package."*"]`의 `debug = false`). worktree마다 쌓이는 `target`의 크기와 시험 실행 파일 링크 시간을 줄이려는 설정이다. 패닉 메시지와 backtrace는 워크스페이스 코드의 파일·줄 번호를 그대로 보여 준다. 디버거로 지역 변수를 볼 수 없고, 의존성 크레이트에서 컴파일된 코드에는 줄 정보가 없다. 배포용 release 프로필에는 적용되지 않는다.

## 수집 작업 회귀 시험

수집 작업의 실패 처리는 처음부터 실패하는 경우와 진행 도중 실패하는 경우를 모두 확인한다. 키움 종목 목록에 있어도 일봉을 주지 않는 종목이 있다(예: 002785 진흥기업우B). 개별 종목의 일봉 미제공은 해당 종목을 건너뛰고 기록하며 다른 종목의 처리는 계속하는지 확인한다.

## 배포용 빌드

실서버에는 일반 Cargo의 기본 `bundled-duckdb` 기능으로 빌드한 `target/release`의 `tikk-api`·`feed-hub`·`collector`를 쓴다. 개발 명령의 `target/dev/bin`과 공유 캐시는 개발·시험용이다. release 컴파일도 저장소 공통 잠금과 작업 수 4를 따른다.

```sh
flock "$(git rev-parse --path-format=absolute --git-common-dir)/compile.lock" env CARGO_BUILD_JOBS=4 cargo build --locked --release -p server -p api -p feed-hub
```

`deploy/multiuser-build`가 이 명령을 부른다. `api`가 `server` 크레이트를 기본 기능 없이 쓰므로 `-p server`를 같은 빌드에 넣어 내장 DuckDB 기능을 합친다. 수집기는 `deploy/collector-build`가 `-p collector`로 빌드한다.

DuckDB는 release 바이너리에 포함되므로 개발 캐시나 별도 `libduckdb.so`를 배포할 필요가 없다. 실제 배포 직전에 release 빌드를 검증한다. 키움 프로토콜·서비스 동작은 합성 transport와 loopback 어댑터 시험으로 확인하며 실제 키움 인증을 배포 시험에 사용하지 않는다.

### 상시 운영

실서버는 서버 PC의 `retrading.io` 정문(`tikk-api`, `tikk-feed`)과 수집기다. 개발 폴더가 아니라 배포 전용 clone `~/apps/vallythevally`의 release 빌드와 `web/dist`를 쓴다. 배포 전용 clone은 배포만 바꾸고, 빌드는 옆의 빌드 폴더 `~/apps/vallythevally-build`에서 한다. 유닛, 자료 위치, 백업은 [서버 PC 실서버 운영](server-operations.md)과 [여러 사용자 서비스 배포](multiuser-deploy.md)에 있다. `vally-server`는 개발과 프리뷰에만 쓴다([개발·프리뷰 서버 운영](dev-preview-operations.md)).

새 버전은 개발 PC에서 `python3 scripts/deploy.py`로 올린다(먼저 `--dry-run`). 조건은 PR CI 초록과 같은 커밋의 전체 e2e 통과(시험 코드만 바뀐 때의 예외는 [배포](server-operations.md#배포))이고, 단계 스크립트는 저장소의 `deploy/`(`multiuser-build`, `web-build`, `backup`, `release-copy`, `multiuser-install`, 수집기용 `collector-build`·`collector-install`·`collector-restart`)에 있다. 순서와 설정은 [서버 PC 실서버 운영](server-operations.md#배포)에 있다. `deploy/collector-install`은 전제 조건이 없는 수집기 사용자 유닛(`vally-collector.service`, `vally-collector-alert.service`, `vally-history.service`)을 아직 설치되지 않았어도 배포로 첫 설치하고(`systemctl --user mask`로 `/dev/null`을 가리키는 유닛은 건너뛰며, `vally-financials.service`·`vally-screener.service`는 이미 설치된 경우만 갱신한다), 승격 시 `systemctl --user daemon-reload` 뒤 `[Install]` 절이 있는 새 유닛을 `systemctl --user enable`한다(수집 시간 안에는 `.next`에 두었다가 마감 뒤 `collector-restart`가 승격·활성화한다). 새로 활성화된 보조 유닛(`vally-history.service` 등)은 `collector-restart`가 `vally-collector.service` 재시작 확인 직후 `systemctl --user start`로 함께 기동한다. 개발 폴더에서 실계좌 `.env`로 `vally-server`를 띄우지 않는다. `vally-server` 프로세스를 이름으로 끄지 않는다. 함께 떠 있는 다른 개발 서버도 꺼진다. 개발 중 확인은 목업 서버(`127.0.0.1:8081`, `data/mock`)로 한다.

## 공유 범위와 무효화

캐시는 `git worktree list`의 첫 번째 주 worktree 안에 있는 `target/dev-cache`를 사용한다. 같은 Git 저장소의 worktree들은 이 위치를 찾는다. 주 worktree를 지울 때 캐시도 지워질 수 있으므로 독립된 작업 폴더의 절대 경로를 `VALLY_DEV_CACHE_DIR`로 지정할 수 있다. worktree별 Cargo `target`은 계속 분리한다.

```sh
python3 scripts/dev.py status
python3 scripts/dev.py status --bin dart-smoke
```

실행 파일 캐시 키는 workspace의 `crates/` 소스·시험 자료, `Cargo.toml`, `Cargo.lock`, `.cargo/` 및 상위·사용자 Cargo 설정, 개발 도구·DuckDB 고정값, Rust·Cargo·C/C++ 도구 체인과 빌드 환경을 포함한다. 각 크레이트의 `target` 안에 생긴 SQLx 시험 DB 등 빌드 출력, UI 파일과 Git 커밋 ID는 포함하지 않는다. 같은 소스가 다른 커밋·worktree에 있어도 재사용한다. 요청한 실행 파일(`vally-server` 또는 `dart-smoke`)마다 키를 구분한다. 테스트 실행 파일은 worktree 사이에서 공유하지 않는다.

도구가 정하는 `CARGO_TARGET_DIR`, 작업 수와 C/C++ 캐시 경로는 키에서 제외한다. 개발 명령은 기본으로 각 worktree의 `target`과 작업 수 최대 8을 사용하며, 절대 경로 `VALLY_CARGO_TARGET_DIR`과 1 이상의 정수 `VALLY_CARGO_BUILD_JOBS`로 각각 바꿀 수 있다(`libduckdb.so`도 해당 target 아래 `debug`에 준비한다). `CARGO_BUILD_TARGET`, Cargo 설정의 `build.target` 등 출력 경로를 바꾸는 사용자 target 설정은 실행 파일을 복원하기 전에 거절한다. 사용자 target 빌드는 일반 Cargo 명령을 사용한다.

각 캐시 항목은 잠금 아래에서 임시 디렉터리에 준비한 뒤 완성된 상태로 게시한다. 내려받기·컴파일·복사 실패나 빌드 도중 입력 변경은 새 실행 파일 캐시를 게시하지 않는다. 기존 항목이 손상되면 체크섬을 확인해 다시 준비한다. 빌드가 실패하면 명령은 실패로 끝나며 다른 버전의 서버를 대신 실행하지 않는다.

## DuckDB 버전 갱신

현재 사전 빌드는 Linux x86_64 호스트를 지원한다. 공식 아카이브와 라이브러리의 SHA-256, 엔진 버전과 원본 커밋은 `scripts/duckdb-prebuilt.json`에 고정한다. 실행 전에 체크섬과 라이브러리의 엔진 버전을 확인한다. 한 번 받은 뒤에는 네트워크 연결 없이 재사용할 수 있다.

DuckDB를 올릴 때는 `Cargo.lock`의 `duckdb`·`libduckdb-sys` 버전과 고정 파일을 함께 갱신한다. 해당 버전의 `libduckdb-sys/.duckdb-release`가 가리키는 공식 라이브러리를 받아 원본 커밋·엔진 버전을 맞추고 체크섬을 기록한다. 다른 호스트 지원도 확인한 공식 아카이브를 고정 파일에 추가한 뒤 시험한다. 등록되지 않은 호스트는 `--bundled`로 소스 빌드를 사용한다.

공식 동작: [duckdb-rs 빌드 방식](https://github.com/duckdb/duckdb-rs#notes-on-building-duckdb-and-libduckdb-sys), [ccache의 디렉터리 간 재사용](https://ccache.dev/manual/latest.html#_compiling_in_different_directories).

## OpenDART TLS 의존성

OpenDART는 TLS 1.2의 RSA 키 교환 암호군만 수락하는 서버와도 연결해야 하므로 전용 reqwest 클라이언트에 `native-tls`를 명시한다. DART 요청은 앱 이름과 패키지 버전의 User-Agent(`vallythevally/<version>`)를 보낸다. TLS 연결 뒤에도 User-Agent가 없으면 공식 서버가 오류 페이지로 302 응답하므로 필요한 원천 호환 조건이다. 오류 페이지 redirect는 추적하지 않는다. 인증서와 호스트명은 시스템 신뢰 저장소로 검증하며, TLS 버전을 전역 제한하지 않는다. KIND와 키움 REST는 `rustls`를 명시하고, 키움 WebSocket은 기존 `rustls-tls-webpki-roots` 기능을 유지한다. reqwest 0.13.5는 `native-tls` 기능을 추가하면 기본 backend도 native로 바뀌므로 새 클라이언트를 추가할 때도 원천별 선택을 명시한다.

Linux 빌드에는 OpenSSL 개발 파일과 `pkg-config`가 필요하다(Debian/Ubuntu: `libssl-dev`, `pkg-config`). 실행 환경에도 빌드 시 연결한 OpenSSL 공유 라이브러리가 필요하다. 개발용 동적 DuckDB와 별개의 의존성이며, bundled DuckDB 배포 빌드에서도 OpenSSL 의존성은 남는다. 다른 플랫폼의 native TLS는 해당 플랫폼 구현을 사용한다. TLS 회귀 시험은 `openssl` 개발 의존성으로 로컬 CA·서버 인증서를 메모리에서 생성하고 TLS 1.2 RSA 전용 loopback 서버를 띄운다. 시험 CA는 해당 시험 클라이언트에만 추가하며 시스템 인증서나 사용자 설정은 바꾸지 않는다.

```sh
python3 scripts/dev.py cargo test -p server financials::client::tls_tests
```

## 실행별 근거

`build`와 `cargo`는 `target/dev-runs/<종류>-<고유값>/manifest.json`에 HEAD·dirty source 지문, 명령·종료 코드·시간·정제된 로그와 실제 실행 파일의 SHA-256을 기록한다. 빌드는 `direct`, 체크섬과 기존 키를 검증한 캐시 복원은 `reused`다. 준비 실패도 manifest를 남기며 이전 실행 파일을 이번 실행의 성공 산출물로 기록하지 않는다. `status`는 읽기 전용 조회다. 웹 도구가 서버를 준비하면 해당 웹 실행의 `server-build/manifest.json`으로 연결한다. 환경 전체와 키·인증 URL은 수집하지 않는다. [Chromium 진단·실원천 smoke·실행 근거](web-checks.md)를 함께 확인한다.

실행 시작과 종료의 source나 기록한 산출물 실물이 다르면 실패로 기록한다. SIGTERM·SIGINT 처리 범위와 명령별 자식 종료 코드 구분은 [실행 근거 확인](web-checks.md#실행-근거-확인)을 따른다. 실제 DART smoke는 공유 `target/dev/bin`을 직접 실행하지 않고 검증한 실행별 사본을 사용한다. E2E에는 네이티브 실행 파일이 없다.

서버 artifact의 `files`는 요청한 실행 파일만 기록한다. 기본값은 `vally-server`, `--bin dart-smoke`는 `dart-smoke`다. 동적 `libduckdb.so`는 별도 DuckDB artifact다. 이후 정상적인 라이브러리 설치를 서버 파일 변경으로 세지 않으며, 기록한 실행 파일과 라이브러리의 바이트 변경은 계속 거절한다. 웹 실행별 사본도 이 파일 목록을 유지한다.

`python3 scripts/dev.py cargo test`를 `--no-run` 없이 실행하면 `manifest.json`의 `results.tests`에 시험 집계를 기록한다. `status`(`passed` 또는 `failed`), 패키지별 `packages.<패키지>`(`passed`, `failed`, `ignored`), 전체 합계 `totals`를 남기며, 패키지를 특정할 수 없는 결과가 있을 때만 `unmapped`를 추가한다. 사전 컴파일(`--no-run`) 단계에서 사용자가 `--message-format`을 따로 지정하지 않으면 `--message-format=json-render-diagnostics`를 붙여 산출물 JSON을 표준 출력에서 수집하고, 각 시험 바이너리의 실행 파일 경로와 `Doc-tests` 대상 이름으로 패키지를 매핑한다. 바이너리 이름이 여러 패키지에 겹쳐도 실행 파일 경로로 소속 패키지를 구분하며, 산출물 JSON은 명령 로그에 남기지 않는다. 시험 바이너리가 실패하거나 요약 줄을 내기 전에 비정상 종료해 Cargo가 중단되면 그때까지 완료된 바이너리의 부분 집계와 `status: "failed"`를 기록한다.
